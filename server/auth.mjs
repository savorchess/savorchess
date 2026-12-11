import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const LICHESS = 'https://lichess.org';
const LOGIN_SECONDS = 600;
const SESSION_SECONDS = 12 * 60 * 60;
const MAX_PENDING = 1000;
const MAX_SESSIONS = 5000;
const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const GOOGLE_CLIENT_ID = /^[\w-]{1,128}\.apps\.googleusercontent\.com$/;
const START_PATHS = new Map([['/auth/lichess', 'lichess'], ['/auth/google', 'google']]);
const CALLBACK_PATHS = new Map([['/auth/lichess/callback', 'lichess'], ['/auth/google/callback', 'google']]);
const CODE_PATTERN = { lichess: /^\w{1,4096}$/, google: /^[\w./~-]{1,4096}$/ };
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

export function createAuthRoutes({ origin, allowLocal = false, fetcher = fetch, store: durable, google: googleSettings } = {}) {
  const publicOrigin = origin ? new URL(origin) : undefined;
  const local = allowLocal && publicOrigin?.protocol === 'http:' && localOrigin(publicOrigin.host);
  if (publicOrigin && ((publicOrigin.protocol !== 'https:' && !local) || publicOrigin.origin !== origin)) {
    throw new Error('SAVORCHESS_ORIGIN must be an HTTPS origin without a path or trailing slash.');
  }
  const google = googleSettings?.clientId && googleSettings?.clientSecret ? googleSettings : undefined;
  if (google && !GOOGLE_CLIENT_ID.test(google.clientId)) throw new Error('The Google client ID is not valid.');
  const secure = publicOrigin?.protocol === 'https:';
  const afterLogin = '/presente/';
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
    saveSession: (id, account, seconds, provider = 'lichess') => store(sessions, MAX_SESSIONS, id, {
      account: provider === 'lichess' ? account : { ...account, id: `${provider}:${account.id}` },
    }, seconds),
  };
  const sessionFor = (req) => storage.session(cookieValue(req, sessionCookie));

  function remote(url, options) {
    return fetcher(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': publicOrigin?.origin ?? 'SavorChess (local development)', Accept: 'application/json', ...options.headers },
    });
  }
  const lichess = (path, options) => remote(new URL(path, LICHESS), options);

  async function lichessIdentity(code, login, clientId) {
    const response = await lichess('/api/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: login.callback, code_verifier: login.verifier, code }),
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
    return { id, username };
  }

  // The ID token comes straight from Google's token endpoint over TLS, so its claims are checked
  // here without verifying the signature (OpenID Connect Core, section 3.1.3.7). Only the stable
  // account number (sub) and the display name are kept; no e-mail address is requested or stored.
  async function googleIdentity(code, login) {
    const response = await remote(GOOGLE_TOKEN, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, client_id: google.clientId, client_secret: google.clientSecret,
        redirect_uri: login.callback, code_verifier: login.verifier,
      }),
    });
    if (!response.ok) throw new Error('Token exchange failed');
    const { id_token: token } = await response.json();
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) throw new Error('Invalid token');
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (!GOOGLE_ISSUERS.has(claims.iss) || claims.aud !== google.clientId || !(claims.exp * 1000 > Date.now()) ||
        typeof claims.sub !== 'string' || !/^\d{1,32}$/.test(claims.sub)) throw new Error('Invalid account');
    const name = typeof claims.name === 'string' ? claims.name.replace(/\p{C}/gu, '').trim().slice(0, 64) : '';
    return { id: claims.sub, username: name || 'Google' };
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
    const startProvider = START_PATHS.get(path);
    const callbackProvider = CALLBACK_PATHS.get(path);
    const provider = startProvider ?? callbackProvider;
    const callback = provider && new URL(`/auth/${provider}/callback`, base).href;
    const clientId = secure ? base.host : `savorchess-${base.host}`;
    if (isPortal) {
      if (!session) redirect(res, LANDING);
      else if (path !== PORTAL) redirect(res, PORTAL);
      else await servePortal();
    } else if (path === '/auth/providers') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ lichess: true, google: Boolean(google) }));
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
    } else if (startProvider) {
      if (session) {
        redirect(res, afterLogin);
        return true;
      }
      if (startProvider === 'google' && !google) {
        redirect(res, `${LANDING}?auth=unavailable`);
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
      const authorization = new URL(startProvider === 'google' ? GOOGLE_AUTHORIZE : '/oauth', LICHESS);
      authorization.search = new URLSearchParams({
        response_type: 'code', client_id: startProvider === 'google' ? google.clientId : clientId, redirect_uri: callback, state,
        code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        ...(startProvider === 'google' ? { scope: 'openid profile', prompt: 'select_account' } : {}),
      }).toString();
      redirect(res, authorization.href, [cookie(loginCookie, id, LOGIN_SECONDS, secure)]);
    } else if (callbackProvider) {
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
      if (error || !CODE_PATTERN[callbackProvider].test(code ?? '') || (callbackProvider === 'google' && !google)) {
        redirect(res, `${LANDING}?auth=${error === 'access_denied' ? 'cancelled' : 'invalid'}`, cookies);
        return true;
      }
      try {
        const account = callbackProvider === 'google' ? await googleIdentity(code, login) : await lichessIdentity(code, login, clientId);
        await storage.removeSession(sessionId);
        const freshId = randomId();
        if (!await storage.saveSession(freshId, account, SESSION_SECONDS, callbackProvider)) throw new Error('Session limit');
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
