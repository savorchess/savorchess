import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { Readable } from 'node:stream';
import { createAuthRoutes } from '../server/auth.mjs';
import { createLibraryRoutes } from '../server/library.mjs';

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
const durable = {
  session: (id) => sessions.get(id),
  saveLogin: (id, data) => { callbacks.set(id, data); return true; },
  login: (id) => callbacks.get(id),
  removeLogin: (id) => callbacks.delete(id),
  saveSession: (id, profile) => { sessions.set(id, profile.id === 'first' ? first : second); return true; },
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
const runAuth = async (handler, path, method = 'GET', cookie) => {
  const res = response();
  assert.equal(await handler({ method, url: path, headers: { host, origin, cookie } }, res), true);
  return res;
};
const start = await runAuth(auth(), '/auth/lichess');
const loginCookie = start.headers['Set-Cookie'][0].split(';')[0];
const state = new URL(start.headers.Location).searchParams.get('state');
const callback = '/auth/lichess/callback?code=example&state=' + state;
const loggedIn = await runAuth(auth(), callback, 'GET', loginCookie);
const sessionCookie = loggedIn.headers['Set-Cookie'][1].split(';')[0];
assert.equal((await runAuth(auth(), callback, 'GET', loginCookie)).headers.Location, '/landing/?auth=invalid');
assert.deepEqual(JSON.parse((await runAuth(auth(), '/auth/session', 'GET', sessionCookie)).body), { ...first, library: true });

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
