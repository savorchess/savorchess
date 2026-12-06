import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const LICHESS = 'https://lichess.org';
const LOGIN_SECONDS = 600;
const SESSION_SECONDS = 12 * 60 * 60;
const MAX_PENDING = 1000;
const MAX_SESSIONS = 5000;
const CALLBACK = '/auth/lichess/callback';
const PORTAL = '/portal/';
const LANDING = '/landing/';

const randomId = () => randomBytes(32).toString('base64url');

function cookieValue(req, name) {
  const prefix = `${name}=`;
  const value = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
  return /^[\w-]{43}$/.test(value ?? '') ? value : undefined;
}

function cookie(name, value, seconds, secure) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function redirect(res, location, cookies = []) {
  res.writeHead(303, { Location: location, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  res.end();
}

function matchState(expected, actual) {
  return /^[\w-]{43}$/.test(actual ?? '') && timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

function activeEntry(entries, id) {
  const entry = entries.get(id);
  if (entry?.expires > Date.now()) return entry;
  entries.delete(id);
}

function store(entries, max, id, data, seconds) {
  if (entries.size >= max) {
    const now = Date.now();
    for (const [key, entry] of entries) if (entry.expires <= now) entries.delete(key);
  }
  if (entries.size >= max) return false;
  entries.set(id, { ...data, expires: Date.now() + seconds * 1000 });
  return true;
}

function localOrigin(host) {
  if (!/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host ?? '')) return undefined;
  try { return new URL(`http://${host}`); } catch { return undefined; }
}

export function createAuthRoutes({ origin, allowLocal = false, fetcher = fetch, store: durable } = {}) {
  const publicOrigin = origin ? new URL(origin) : undefined;
  const local = allowLocal && publicOrigin?.protocol === 'http:' && localOrigin(publicOrigin.host);
  if (publicOrigin && ((publicOrigin.protocol !== 'https:' && !local) || publicOrigin.origin !== origin)) {
    throw new Error('SAVORCHESS_ORIGIN must be an HTTPS origin without a path or trailing slash.');
  }
  const secure = publicOrigin?.protocol === 'https:';
  const afterLogin = local ? '/presente/' : PORTAL;
  const loginCookie = secure ? '__Host-savorchess-oauth' : 'savorchess-oauth';
  const sessionCookie = secure ? '__Host-savorchess-session' : 'savorchess-session';
  const logins = new Map();
  const sessions = new Map();

  const storage = durable ?? {
    session: (id) => activeEntry(sessions, id)?.account,
    login: (id) => activeEntry(logins, id),
    removeSession: (id) => sessions.delete(id),
    removeLogin: (id) => logins.delete(id),
    saveLogin: (id, data, seconds) => store(logins, MAX_PENDING, id, data, seconds),
    saveSession: (id, account, seconds) => store(sessions, MAX_SESSIONS, id, { account }, seconds),
  };
  const sessionFor = (req) => storage.session(cookieValue(req, sessionCookie));

  function lichess(path, options) {
    return fetcher(new URL(path, LICHESS), {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': publicOrigin?.origin ?? 'SavorChess (local development)', Accept: 'application/json', ...options.headers },
    });
  }

  async function auth(req, res, servePortal) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const isPortal = path === PORTAL || path === '/portal';
    if (!isPortal && !path.startsWith('/auth/')) return false;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', isPortal ? 'strict-origin-when-cross-origin' : 'no-referrer');
    const base = publicOrigin ?? localOrigin(req.headers.host);
    if (!base || (publicOrigin && req.headers.host !== publicOrigin.host)) {
      res.writeHead(400).end('SavorChess: endereço inválido. / Invalid address.');
      return true;
    }
    const expectedMethod = path === '/auth/logout' ? 'POST' : 'GET';
    if (req.method !== expectedMethod && !(isPortal && req.method === 'HEAD')) {
      res.writeHead(405, { Allow: expectedMethod }).end();
      return true;
    }

    const sessionId = cookieValue(req, sessionCookie);
    const session = await storage.session(sessionId);
    const loginId = cookieValue(req, loginCookie);
    const callback = new URL(CALLBACK, base).href;
    const clientId = secure ? base.host : `savorchess-${base.host}`;
    if (isPortal) {
      if (!session) redirect(res, LANDING);
      else if (path !== PORTAL) redirect(res, PORTAL);
      else await servePortal();
    } else if (path === '/auth/session') {
      res.writeHead(session ? 200 : 401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(session ? { ...session, library: Boolean(durable) } : null));
    } else if (path === '/auth/logout') {
      if (req.headers.origin !== base.origin) res.writeHead(403).end();
      else {
        await storage.removeSession(sessionId);
        await storage.removeLogin(loginId);
        redirect(res, LANDING, [cookie(sessionCookie, '', 0, secure), cookie(loginCookie, '', 0, secure)]);
      }
    } else if (path === '/auth/lichess') {
      if (session) {
        redirect(res, afterLogin);
        return true;
      }
      await storage.removeLogin(loginId);
      const id = randomId();
      const verifier = randomId();
      const state = randomId();
      if (!await storage.saveLogin(id, { verifier, state, callback }, LOGIN_SECONDS)) {
        redirect(res, `${LANDING}?auth=unavailable`);
        return true;
      }
      const authorization = new URL('/oauth', LICHESS);
      authorization.search = new URLSearchParams({
        response_type: 'code', client_id: clientId, redirect_uri: callback, state,
        code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }).toString();
      redirect(res, authorization.href, [cookie(loginCookie, id, LOGIN_SECONDS, secure)]);
    } else if (path === CALLBACK) {
      const login = await storage.login(loginId);
      const returnedState = url.searchParams.get('state');
      if (login?.callback !== callback || !matchState(login.state, returnedState)) {
        redirect(res, `${LANDING}?auth=invalid`);
        return true;
      }
      if (!await storage.removeLogin(loginId)) {
        redirect(res, `${LANDING}?auth=invalid`);
        return true;
      }
      const cookies = [cookie(loginCookie, '', 0, secure)];
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      if (error || !/^[\w]{1,4096}$/.test(code ?? '')) {
        redirect(res, `${LANDING}?auth=${error === 'access_denied' ? 'cancelled' : 'invalid'}`, cookies);
        return true;
      }
      try {
        const response = await lichess('/api/token', {
          method: 'POST',
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback, code_verifier: login.verifier, code }),
        });
        if (!response.ok) throw new Error('Token exchange failed');
        const { access_token: token } = await response.json();
        if (typeof token !== 'string' || !/^[\w]{1,4096}$/.test(token)) throw new Error('Invalid token');
        const headers = { Authorization: `Bearer ${token}` };
        let profile;
        try {
          const account = await lichess('/api/account', { headers });
          if (!account.ok) throw new Error('Account request failed');
          profile = await account.json();
        } finally {
          // Use the token only to verify identity for this sign-in.
          void lichess('/api/token', { method: 'DELETE', headers }).catch(() => {});
        }
        const { id, username } = profile;
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || typeof username !== 'string' || !username || username.length > 64) {
          throw new Error('Invalid account');
        }
        await storage.removeSession(sessionId);
        const freshId = randomId();
        if (!await storage.saveSession(freshId, { id, username }, SESSION_SECONDS)) throw new Error('Session limit');
        redirect(res, afterLogin, [...cookies, cookie(sessionCookie, freshId, SESSION_SECONDS, secure)]);
      } catch {
        redirect(res, `${LANDING}?auth=unavailable`, cookies);
      }
    } else res.writeHead(404).end();
    return true;
  }
  auth.sessionFor = sessionFor;
  return auth;
}
