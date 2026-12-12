import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { request } from 'node:http';
import { Readable } from 'node:stream';
import { createAuthRoutes } from '../server/auth.mjs';
import { createPortalServer } from '../server/portal.mjs';
import { createLibraryRoutes, saveWelcomeGift } from '../server/library.mjs';

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('.ts') && specifier.startsWith('.')) {
      return next(new URL(specifier + '.ts', context.parentURL).href, context);
    }
    return next(specifier, context);
  },
});
const { PortalLibrary } = await import('../src/storage/portal-library.ts');
const origin = 'https://savorchess.example';
const host = new URL(origin).host;
const first = { id: randomUUID(), username: 'Primeira' };
const second = { id: randomUUID(), username: 'Segunda' };
const callbacks = new Map();
const sessions = new Map();
const savedProviders = [];
const durable = {
  session: (id) => sessions.get(id),
  saveLogin: (id, data) => { callbacks.set(id, data); return true; },
  login: (id) => callbacks.get(id),
  removeLogin: (id) => callbacks.delete(id),
  saveSession: (id, profile, seconds, provider) => { sessions.set(id, profile.id === 'first' ? first : second); savedProviders.push([provider, profile]); return true; },
  removeSession: (id) => sessions.delete(id),
};
const lichess = async (url, options) => {
  if (url.pathname === '/api/account') return Response.json({ id: 'first', username: first.username });
  if (options.method === 'DELETE') return new Response(null, { status: 204 });
  return Response.json({ access_token: 'simulated_token' });
};
const auth = () => createAuthRoutes({ origin, store: durable, fetcher: lichess });

function response() {
  return {
    status: 200, headers: {}, body: '',
    setHeader(key, value) { this.headers[key] = value; },
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); return this; },
    end(body) { this.body = body ?? ''; },
  };
}
const runAuth = async (handler, path, method = 'GET', cookie, requestOrigin = origin) => {
  const res = response();
  assert.equal(await handler({ method, url: path, headers: { host: new URL(requestOrigin).host, origin: requestOrigin, cookie } }, res), true);
  return res;
};
const start = await runAuth(auth(), '/auth/lichess');
const loginCookie = start.headers['Set-Cookie'][0].split(';')[0];
const state = new URL(start.headers.Location).searchParams.get('state');
const callback = '/auth/lichess/callback?code=example&state=' + state;
const loggedIn = await runAuth(auth(), callback, 'GET', loginCookie);
assert.equal(loggedIn.headers.Location, '/presente/');
const sessionCookie = loggedIn.headers['Set-Cookie'][1].split(';')[0];
assert.equal((await runAuth(auth(), callback, 'GET', loginCookie)).headers.Location, '/landing/?auth=invalid');
assert.deepEqual(JSON.parse((await runAuth(auth(), '/auth/session', 'GET', sessionCookie)).body), { ...first, library: true });

const localOrigin = 'http://127.0.0.1:4173';
const localAuth = createAuthRoutes({ origin: localOrigin, allowLocal: true, store: durable, fetcher: lichess });
const localStart = await runAuth(localAuth, '/auth/lichess', 'GET', undefined, localOrigin);
const localLoginCookie = localStart.headers['Set-Cookie'][0].split(';')[0];
const localState = new URL(localStart.headers.Location).searchParams.get('state');
const localLogin = await runAuth(localAuth, '/auth/lichess/callback?code=example&state=' + localState, 'GET', localLoginCookie, localOrigin);
assert.equal(localLogin.headers.Location, '/presente/');
const localSessionCookie = localLogin.headers['Set-Cookie'][1].split(';')[0];
const localSignInWithSession = await runAuth(localAuth, '/auth/lichess', 'GET', localSessionCookie, localOrigin);
assert.equal(localSignInWithSession.headers.Location, '/presente/');
let servedLibrary = false;
await localAuth({
  method: 'GET', url: '/portal/',
  headers: { host: new URL(localOrigin).host, cookie: localSessionCookie },
}, response(), () => { servedLibrary = true; });
assert.equal(servedLibrary, true);

// Google sign-in: only configured when both settings exist, stores sub and name, never an e-mail.
const clientId = '123456-abc.apps.googleusercontent.com';
const idToken = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
let googleClaims = { iss: 'https://accounts.google.com', aud: clientId, exp: Math.floor(Date.now() / 1000) + 600, sub: '1234567890', name: 'Maria  Silva', email: 'maria@example.com' };
const googleRequests = [];
const googleFetch = async (url, options) => {
  googleRequests.push([String(url.href ?? url), options.body?.toString()]);
  return Response.json({ id_token: idToken(googleClaims), access_token: 'ignored' });
};
const googleAuth = (settings = { clientId, clientSecret: 'secret' }) => createAuthRoutes({ origin, store: durable, fetcher: googleFetch, google: settings });
assert.deepEqual(JSON.parse((await runAuth(googleAuth(), '/auth/providers')).body), { lichess: true, google: true });
assert.deepEqual(JSON.parse((await runAuth(auth(), '/auth/providers')).body), { lichess: true, google: false });
assert.equal((await runAuth(auth(), '/auth/google')).headers.Location, '/landing/?auth=unavailable');
assert.throws(() => googleAuth({ clientId: 'evil.example.com', clientSecret: 'secret' }));
const googleStart = await runAuth(googleAuth(), '/auth/google');
const googleUrl = new URL(googleStart.headers.Location);
assert.equal(googleUrl.origin + googleUrl.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
assert.equal(googleUrl.searchParams.get('scope'), 'openid profile');
assert.equal(googleUrl.searchParams.get('client_id'), clientId);
assert.equal(googleUrl.searchParams.get('redirect_uri'), origin + '/auth/google/callback');
assert.equal(googleUrl.searchParams.get('code_challenge_method'), 'S256');
const googleCookie = googleStart.headers['Set-Cookie'][0].split(';')[0];
const googleState = googleUrl.searchParams.get('state');
const googleCallback = '/auth/google/callback?code=4%2F0Aexample-code_1&state=' + googleState;
// A login started for Lichess cannot be finished on the Google callback.
const crossStart = await runAuth(googleAuth(), '/auth/lichess');
const crossState = new URL(crossStart.headers.Location).searchParams.get('state');
assert.equal((await runAuth(googleAuth(), '/auth/google/callback?code=abc&state=' + crossState, 'GET', crossStart.headers['Set-Cookie'][0].split(';')[0])).headers.Location, '/landing/?auth=invalid');
const googleDone = await runAuth(googleAuth(), googleCallback, 'GET', googleCookie);
assert.equal(googleDone.headers.Location, '/presente/');
assert.equal(savedProviders.at(-1)[0], 'google');
assert.deepEqual(savedProviders.at(-1)[1], { id: '1234567890', username: 'Maria Silva'.replace(' ', '  ') });
assert.ok(!JSON.stringify(savedProviders).includes('maria@example.com'));
const tokenRequest = googleRequests.at(-1);
assert.equal(tokenRequest[0], 'https://oauth2.googleapis.com/token');
assert.ok(tokenRequest[1].includes('client_secret=secret') && tokenRequest[1].includes('code_verifier='));
// Wrong audience, expired token, or odd subject are rejected.
for (const bad of [{ aud: 'other.apps.googleusercontent.com' }, { exp: 1 }, { sub: 'abc' }, { iss: 'https://evil.example' }]) {
  googleClaims = { ...googleClaims, ...bad };
  const attempt = await runAuth(googleAuth(), '/auth/google');
  const result = await runAuth(googleAuth(), '/auth/google/callback?code=abc&state=' + new URL(attempt.headers.Location).searchParams.get('state'), 'GET', attempt.headers['Set-Cookie'][0].split(';')[0]);
  assert.equal(result.headers.Location, '/landing/?auth=unavailable');
  googleClaims = { iss: 'https://accounts.google.com', aud: clientId, exp: Math.floor(Date.now() / 1000) + 600, sub: '1234567890', name: 'Maria  Silva' };
}

// Linking a second sign-in method to the signed-in account.
const linked = [];
const answered = [];
let linkResult = 'linked';
const accountSessions = new Map();
const linkStore = {
  session: (id) => accountSessions.get(id),
  saveLogin: (id, data) => { callbacks.set(id, data); return true; },
  login: (id) => callbacks.get(id),
  removeLogin: (id) => callbacks.delete(id),
  saveSession: (id, profile) => { accountSessions.set(id, { id: profile.id === 'newcomer' ? 'new-account' : 'account-1', username: profile.username, providers: ['lichess'] }); return { created: profile.id === 'newcomer' }; },
  removeSession: (id) => accountSessions.delete(id),
  link: (account, provider, subject, username) => { linked.push([account, provider, subject, username]); return linkResult; },
  answerLinkPrompt: (account) => { answered.push(account); },
  stageMerge: (account, provider, subject, mergeId) => { staged.push([account, provider, subject, mergeId]); return true; },
  discardMerge: (account) => { discarded.push(account); },
  mergePreview: (account, mergeId) => (mergeId === staged.at(-1)?.[3] && account === 'account-1' ? { keep: 'mine', name: 'Primeira', blocked: null } : undefined),
  merge: (account, mergeId, freshId) => {
    mergeCalls.push([account, mergeId, freshId]);
    if (mergeResult === 'merged') accountSessions.set(freshId, { id: 'account-1', username: 'Primeira', providers: ['google', 'lichess'] });
    return mergeResult;
  },
};
const staged = [];
const discarded = [];
const mergeCalls = [];
let mergeResult = 'merged';
const linkFetch = async (url, options) => {
  if (String(url.href ?? url) === 'https://oauth2.googleapis.com/token') return googleFetch(url, options);
  return lichess(url, options);
};
const linkAuth = (settings = { clientId, clientSecret: 'secret' }) => createAuthRoutes({ origin, store: linkStore, fetcher: linkFetch, google: settings });
accountSessions.set('A'.repeat(43), { id: 'account-1', username: 'Primeira', providers: ['lichess'] });
const sessionOf = `__Host-savorchess-session=${'A'.repeat(43)}`;
const cookieOf = (response, index = 0) => response.headers['Set-Cookie'][index].split(';')[0];
const finishLink = async (handler, start, query = 'code=4%2F0Aexample&') => {
  const state = new URL(start.headers.Location).searchParams.get('state');
  return runAuth(handler, `/auth/google/callback?${query}state=${state}`, 'GET', `${cookieOf(start)}; ${sessionOf}`);
};

assert.equal((await runAuth(linkAuth(), '/auth/link/google')).headers.Location, '/landing/');
for (const [target, purpose] of [['presente', 'link-onboarding'], ['portal', 'link-portal']]) {
  const handler = linkAuth();
  const start = await runAuth(handler, `/auth/link/google?to=${target}`, 'GET', sessionOf);
  assert.match(start.headers.Location, /^https:\/\/accounts\.google\.com\//);
  const pendingLogin = [...callbacks.values()].at(-1);
  assert.equal(pendingLogin.purpose, purpose);
  assert.equal(pendingLogin.accountId, 'account-1');
  linkResult = 'linked';
  const done = await finishLink(handler, start);
  assert.equal(done.headers.Location, target === 'portal' ? '/portal/?link=ok' : '/presente/');
  assert.deepEqual(linked.at(-1), ['account-1', 'google', '1234567890', 'Maria  Silva']);
  linkResult = 'conflict';
  const conflict = await finishLink(handler, await runAuth(handler, `/auth/link/google?to=${target}`, 'GET', sessionOf));
  assert.equal(conflict.headers.Location, `/vincular/?from=lichess&to=${target}&status=conflict`);
  linkResult = 'linked';
  const cancelled = await finishLink(handler, await runAuth(handler, `/auth/link/google?to=${target}`, 'GET', sessionOf), 'error=access_denied&');
  assert.equal(cancelled.headers.Location, target === 'portal' ? '/portal/?link=cancelled' : '/vincular/?from=lichess&to=presente&status=cancelled');
}
// A conflict stages a merge (cookie bound to the signed-in account); the preview and the merge need that cookie.
{
  const handler = linkAuth();
  const start = await runAuth(handler, '/auth/link/google?to=portal', 'GET', sessionOf);
  linkResult = 'conflict';
  const conflict = await finishLink(handler, start);
  assert.equal(conflict.headers.Location, '/vincular/?from=lichess&to=portal&status=conflict');
  const mergeCookie = conflict.headers['Set-Cookie'].map((c) => c.split(';')[0]).find((c) => c.startsWith('__Host-savorchess-merge='));
  assert.ok(mergeCookie, 'a conflict sets the merge cookie');
  assert.deepEqual(staged.at(-1).slice(0, 3), ['account-1', 'google', '1234567890']);
  assert.match(conflict.headers['Set-Cookie'].find((c) => c.startsWith('__Host-savorchess-merge=')), /HttpOnly.*Secure|Secure.*HttpOnly/);
  linkResult = 'linked';
  assert.equal((await runAuth(handler, '/auth/link/preview', 'GET', sessionOf)).status, 404);
  assert.equal((await runAuth(handler, '/auth/link/preview', 'GET', mergeCookie)).status, 404);
  const preview = await runAuth(handler, '/auth/link/preview', 'GET', `${sessionOf}; ${mergeCookie}`);
  assert.equal(preview.status, 200);
  assert.equal(JSON.parse(preview.body).name, 'Primeira');
  // Merging is POST-only, same-origin only, and needs the session.
  const mergeRequest = (path, headers) => {
    const res = response();
    return handler({ method: 'POST', url: path, headers: { host, ...headers } }, res).then(() => res);
  };
  assert.equal((await runAuth(handler, '/auth/link/merge', 'GET', `${sessionOf}; ${mergeCookie}`)).status, 405);
  assert.equal((await mergeRequest('/auth/link/merge?to=portal', { origin: 'https://evil.example', cookie: `${sessionOf}; ${mergeCookie}` })).status, 403);
  assert.equal((await mergeRequest('/auth/link/merge?to=portal', { origin, cookie: mergeCookie })).headers.Location, '/landing/');
  assert.equal(mergeCalls.length, 0, 'nothing merges without origin and session');
  mergeResult = 'same-provider';
  const refused = await mergeRequest('/auth/link/merge?to=presente', { origin, cookie: `${sessionOf}; ${mergeCookie}` });
  assert.equal(refused.headers.Location, '/vincular/?to=presente&status=same-provider');
  mergeResult = 'merged';
  const merged = await mergeRequest('/auth/link/merge?to=portal', { origin, cookie: `${sessionOf}; ${mergeCookie}` });
  assert.equal(merged.headers.Location, '/portal/?link=merged');
  assert.equal(mergeCalls.at(-1)[0], 'account-1');
  assert.equal(mergeCalls.at(-1)[1], mergeCookie.split('=')[1]);
  const newSession = merged.headers['Set-Cookie'].find((c) => c.startsWith('__Host-savorchess-session='));
  assert.ok(newSession && newSession.split(';')[0].split('=')[1] === mergeCalls.at(-1)[2], 'the merge opens a session on the surviving account');
  assert.ok(merged.headers['Set-Cookie'].some((c) => c.startsWith('__Host-savorchess-merge=;') && c.includes('Max-Age=0')));
  assert.equal(accountSessions.has('A'.repeat(43)), false, 'the old session is closed after a merge');
  accountSessions.set('A'.repeat(43), { id: 'account-1', username: 'Primeira', providers: ['lichess'] });
  // "Keep separate" discards the pending merge and clears its cookie.
  const keep = await mergeRequest('/auth/link/skip?to=portal', { origin, cookie: `${sessionOf}; ${mergeCookie}` });
  assert.equal(keep.headers.Location, '/portal/');
  assert.equal(discarded.at(-1), 'account-1');
  assert.ok(keep.headers['Set-Cookie'].some((c) => c.startsWith('__Host-savorchess-merge=;')));
}
// A link started by one account cannot be finished by another session, and a sign-in method the account already has is not restarted.
accountSessions.set('B'.repeat(43), { id: 'account-2', username: 'Segunda', providers: ['lichess'] });
const hijackStart = await runAuth(linkAuth(), '/auth/link/google?to=portal', 'GET', sessionOf);
const hijackState = new URL(hijackStart.headers.Location).searchParams.get('state');
assert.equal((await runAuth(linkAuth(), '/auth/google/callback?code=4%2F0Aexample&state=' + hijackState, 'GET', `${cookieOf(hijackStart)}; __Host-savorchess-session=${'B'.repeat(43)}`)).headers.Location, '/landing/?auth=invalid');
accountSessions.set('C'.repeat(43), { id: 'account-3', username: 'Terceira', providers: ['google', 'lichess'] });
assert.equal((await runAuth(linkAuth(), '/auth/link/google?to=portal', 'GET', `__Host-savorchess-session=${'C'.repeat(43)}`)).headers.Location, '/portal/?link=ok');
assert.equal((await runAuth(linkAuth({}), '/auth/link/google?to=portal', 'GET', sessionOf)).headers.Location, '/portal/?link=unavailable');

// Signed in with Google only, clicking "Continue with Lichess" starts a new Lichess sign-in; with a method the session already has, it just continues.
accountSessions.set('D'.repeat(43), { id: 'account-4', username: 'SoGoogle', providers: ['google'] });
const switchStart = await runAuth(linkAuth(), '/auth/lichess', 'GET', `__Host-savorchess-session=${'D'.repeat(43)}`);
assert.match(switchStart.headers.Location, /^https:\/\/lichess\.org\/oauth/);
assert.equal((await runAuth(linkAuth(), '/auth/google', 'GET', `__Host-savorchess-session=${'D'.repeat(43)}`)).headers.Location, '/presente/');

// "Not now" / "keep separate": POST only, same origin only, and it records the answer.
const skipRequest = (headers) => {
  const res = response();
  return linkAuth()({ method: 'POST', url: '/auth/link/skip?to=portal', headers: { host, ...headers } }, res).then(() => res);
};
assert.equal((await skipRequest({ origin: 'https://evil.example', cookie: sessionOf })).status, 403);
assert.equal((await skipRequest({ origin, cookie: undefined })).headers.Location, '/landing/');
const skipped = await skipRequest({ origin, cookie: sessionOf });
assert.equal(skipped.headers.Location, '/portal/');
assert.deepEqual(answered, ['account-1', 'account-1']);
assert.equal((await runAuth(linkAuth(), '/auth/link/skip', 'GET', sessionOf)).status, 405);

// A brand-new account is sent to the link step before the gift; a returning one is not.
const newcomerFetch = async (url, options) => {
  if (url.pathname === '/api/account') return Response.json({ id: 'newcomer', username: 'Novato' });
  return lichess(url, options);
};
const newcomerAuth = (settings) => createAuthRoutes({ origin, store: linkStore, fetcher: newcomerFetch, google: settings });
for (const [settings, expected] of [[{ clientId, clientSecret: 'secret' }, '/vincular/?from=lichess&to=presente'], [undefined, '/presente/']]) {
  const handler = newcomerAuth(settings);
  const start = await runAuth(handler, '/auth/lichess');
  const state = new URL(start.headers.Location).searchParams.get('state');
  assert.equal((await runAuth(handler, '/auth/lichess/callback?code=example&state=' + state, 'GET', cookieOf(start))).headers.Location, expected);
}

const catalogs = new Map();
const chapters = new Map();
const store = {
  catalog: (id) => catalogs.get(id) ?? { revision: '0', studies: [] },
  chapter: (account, id) => chapters.get(account + id),
  saveCatalog(account, data) {
    const current = this.catalog(account);
    if (current.revision !== data.revision) return { status: 409 };
    const retained = new Set(data.studies.flatMap((study) => study.chapters.map(({ id }) => id)));
    const deleted = current.studies.flatMap((study) => study.chapters).filter(({ id }) => !retained.has(id));
    if (deleted.some(({ id }) => !data.deleted?.some((entry) =>
      entry.id === id && entry.revision === this.chapter(account, id)?.revision))) return { status: 409 };
    for (const { id } of deleted) chapters.delete(account + id);
    const revision = String(Number(data.revision) + 1);
    const studies = data.studies.map(({ id, name, chapters: list }) => ({
      id, name, chapters: list.map(({ id, name, pgn }) => {
        if (pgn) chapters.set(account + id, { pgn, revision: '1' });
        return { id, name };
      }),
    }));
    catalogs.set(account, { revision, studies });
    return { status: 200, body: { revision } };
  },
  saveChapter(account, id, data) {
    const old = this.chapter(account, id);
    if (!old) return { status: 404 };
    if (old.revision !== data.revision) return { status: 409 };
    const revision = String(Number(old.revision) + 1);
    chapters.set(account + id, { pgn: data.pgn, revision });
    return { status: 200, body: { revision } };
  },
};
const routes = createLibraryRoutes({ origin, sessionFor: auth().sessionFor, store });

const portugueseGift = randomUUID();
const englishGift = randomUUID();
assert.equal(store.saveCatalog(portugueseGift, {
  revision: '0', studies: [{ id: randomUUID(), name: 'Study 1', chapters: [] }],
}).status, 200);
const firstGift = await saveWelcomeGift(store, portugueseGift, 'pt');
assert.equal(firstGift.status, 200);
const englishResults = await Promise.all([
  saveWelcomeGift(store, englishGift, 'en'), saveWelcomeGift(store, englishGift, 'en'),
]);
assert.equal(englishResults[0].status, 200);
assert.deepEqual(englishResults[0], englishResults[1]);
assert.equal(store.catalog(portugueseGift).studies.length, 1);
assert.equal(store.catalog(englishGift).studies.length, 1);
const original = store.catalog(portugueseGift).studies[0];
const secondGift = await saveWelcomeGift(store, portugueseGift, 'en');
assert.equal(secondGift.status, 200);
assert.notEqual(firstGift.studyId, secondGift.studyId);
assert.deepEqual(store.catalog(portugueseGift).studies[0], original);
assert.equal(store.catalog(portugueseGift).studies.length, 2);
assert.deepEqual(await saveWelcomeGift(store, portugueseGift, 'pt'), firstGift);
assert.deepEqual(await saveWelcomeGift(store, portugueseGift, 'en'), secondGift);
for (const [studyId, locale, studyName] of [
  [firstGift.studyId, 'A Imortal', 'Um presente do SavorChess'],
  [secondGift.studyId, 'The Immortal Game', 'A gift from SavorChess'],
]) {
  const study = store.catalog(portugueseGift).studies.find(({ id }) => id === studyId);
  assert.equal(study.name, studyName);
  assert.equal(study.chapters.length, 25);
  const [opening] = study.chapters;
  assert.ok(opening.name.includes(locale));
  assert.ok(store.chapter(portugueseGift, opening.id).pgn.includes(studyName));
}

const portal = createPortalServer(origin, { authStore: durable, libraryStore: store });
await new Promise((resolve) => portal.listen(0, '127.0.0.1', resolve));
const portalGet = (path, options = {}) => new Promise((resolve, reject) => {
  const req = request({
    host: '127.0.0.1', port: portal.address().port, path, method: options.method ?? 'GET',
    headers: { host, origin: options.origin ?? origin, ...(options.cookie ? { cookie: options.cookie } : {}) },
  }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body: Buffer.concat(chunks).toString() }));
  });
  req.on('error', reject).end();
});
const signedOut = await portalGet('/presente/');
assert.deepEqual([signedOut.status, signedOut.location], [303, '/landing/']);
assert.equal((await portalGet('/presente/pt', { method: 'POST' })).status, 303);
assert.equal((await portalGet('/presente/pt', { method: 'POST', cookie: sessionCookie, origin: 'https://other.example' })).status, 403);
catalogs.delete(first.id);
const choice = await portalGet('/presente/', { cookie: sessionCookie });
assert.equal(choice.status, 200);
assert.ok(choice.body.includes('/presente/pt') && choice.body.includes('/presente/en'));
const delivered = await portalGet('/presente/en', { method: 'POST', cookie: sessionCookie });
assert.equal(delivered.status, 303);
const target = new URL(delivered.location, origin);
assert.equal(target.pathname, '/portal/');
assert.equal(target.searchParams.get('gift-language'), 'en');
assert.equal(store.catalog(first.id).studies.find(({ id }) => id === target.searchParams.get('gift-study')).chapters.length, 25);
const returning = await portalGet('/presente/', { cookie: sessionCookie });
assert.deepEqual([returning.status, returning.location], [303, '/portal/']);
catalogs.delete(first.id);
await new Promise((resolve) => portal.close(resolve));

let cookie = sessionCookie;
let available = true;
globalThis.fetch = async (path, options = {}) => {
  if (!available) throw new Error('Network unavailable');
  const req = Readable.from(options.body ? [Buffer.from(options.body)] : []);
  Object.assign(req, {
    method: options.method ?? 'GET',
    headers: { host, origin, cookie, ...Object.fromEntries(new Headers(options.headers).entries()) },
  });
  const res = response();
  assert.equal(await routes(req, res, path), true);
  return new Response(res.body, { status: res.status, headers: res.headers });
};

function browserStorage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}
globalThis.localStorage = browserStorage();
globalThis.sessionStorage = browserStorage();
let timers = [];
globalThis.window = {
  addEventListener() {},
  clearTimeout(id) { timers[id] = undefined; },
  setTimeout(callback) { return timers.push(callback) - 1; },
};
async function settle() {
  const scheduled = timers;
  timers = [];
  for (const timer of scheduled) timer?.();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

const studyId = randomUUID();
const chapterId = randomUUID();
const chapterKey = 'gamesavor:pgn:' + chapterId;
const catalogKey = 'gamesavor:chapters';
const library = await PortalLibrary.open(first.id);
assert.deepEqual(JSON.parse(library.getItem(catalogKey)).studies, []);
library.setItem(chapterKey, '1. e4 *');
library.setItem(catalogKey, JSON.stringify({
  studies: [{ id: studyId, name: 'Study', chapters: [{ id: chapterId, name: 'Chapter', gameId: chapterId }] }],
}));
await settle();
assert.equal(store.chapter(first.id, chapterId)?.pgn, '1. e4 *');
library.setItem(chapterKey, '1. e4 {Saved annotation} *');
await settle();
sessionStorage = browserStorage();
const freshBrowser = await PortalLibrary.open(first.id);
assert.equal(freshBrowser.getItem(chapterKey), '1. e4 {Saved annotation} *');

library.setItem(chapterKey, '1. e4 {Server version} *');
await settle();
let status;
freshBrowser.onStatus((value) => { status = value; });
freshBrowser.setItem(chapterKey, '1. e4 {Rascunho em conflito} *');
await settle();
assert.equal(status, 'conflict');
assert.match(freshBrowser.getItem(chapterKey), /Rascunho em conflito/);
assert.match(store.chapter(first.id, chapterId).pgn, /Server version/);

sessionStorage = browserStorage();
const offline = await PortalLibrary.open(first.id);
offline.onStatus((value) => { status = value; });
available = false;
offline.setItem(chapterKey, '1. e4 {Rascunho offline} *');
await settle();
assert.equal(status, 'offline');
const recovered = await PortalLibrary.open(first.id);
assert.match(recovered.getItem(chapterKey), /Rascunho offline/);
available = true;
await settle();
assert.match(store.chapter(first.id, chapterId).pgn, /Rascunho offline/);

// The stale tab tries to delete the entire study after a content edit,
// while the catalog revision is still unchanged.
let deletionStatus;
library.onStatus((value) => { deletionStatus = value; });
library.setItem(catalogKey, JSON.stringify({ studies: [] }));
await settle();
assert.equal(deletionStatus, 'conflict');
assert.match(store.chapter(first.id, chapterId).pgn, /Rascunho offline/);

const otherToken = 'z'.repeat(43);
sessions.set(otherToken, second);
cookie = '__Host-savorchess-session=' + otherToken;
assert.equal((await fetch('/api/library/chapters/' + chapterId, { headers: { 'X-Savor-Account': second.id } })).status, 404);
assert.equal((await fetch('/api/library', { headers: { 'X-Savor-Account': first.id } })).status, 403);
sessionStorage = browserStorage();
assert.deepEqual(JSON.parse((await PortalLibrary.open(second.id)).getItem(catalogKey)).studies, []);

cookie = sessionCookie;
const currentBrowser = await PortalLibrary.open(first.id);
currentBrowser.setItem(catalogKey, JSON.stringify({ studies: [] }));
await settle();
assert.equal(store.chapter(first.id, chapterId), undefined);

await runAuth(auth(), '/auth/logout', 'POST', sessionCookie);
assert.equal((await runAuth(auth(), '/auth/session', 'GET', sessionCookie)).status, 401);
console.log('OK: OAuth across simulated restarts, two accounts, reopening, edit and delete conflicts, and offline drafts.');
