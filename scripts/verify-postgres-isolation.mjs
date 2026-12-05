import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import postgres from 'postgres';
import { createAuthRoutes } from '../server/auth.mjs';
import { postgresAuthStore } from '../server/db/auth-store.mjs';
import { checkRuntimeDatabase } from '../server/db/check-runtime.mjs';
import { postgresLibraryStore } from '../server/db/library-store.mjs';
import { createLibraryRoutes } from '../server/library.mjs';

const directory = process.argv[2] ?? '';
assert.match(directory, /^\/tmp\/savorchess-(?:staging|homologacao)\.[a-zA-Z0-9]+$/, 'Supply the temporary staging directory.');
const path = directory + '/.s.PGSQL.55432';
assert.ok((await stat(path)).isSocket(), 'The staging PostgreSQL instance must be running.');

const connect = (username) => postgres({
  username, database: 'savorchess_dev', path, max: 1, connect_timeout: 3,
});
const admin = connect('savor_setup_local');
const authSql = connect('savor_auth_dev');
const librarySql = connect('savor_library_dev');
const origin = 'http://127.0.0.1:4173';
const authStore = postgresAuthStore(authSql);
const { sessionFor } = createAuthRoutes({ origin, allowLocal: true, store: authStore });
const routes = createLibraryRoutes({ origin, sessionFor, store: postgresLibraryStore(librarySql) });
const subjects = [randomUUID(), randomUUID()].map((id) => 'homologacao-' + id);

async function testAccount(subject, username) {
  const token = randomBytes(32).toString('base64url');
  await authStore.saveSession(token, { id: subject, username }, 300);
  const account = await authStore.session(token);
  return { id: account.id, token };
}

async function request(account, url, data) {
  const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
  Object.assign(req, {
    method: data ? 'PUT' : 'GET',
    headers: {
      host: new URL(origin).host,
      origin,
      cookie: 'savorchess-session=' + account.token,
      'content-type': 'application/json',
      'x-savor-account': account.id,
    },
  });
  const res = {
    setHeader() {},
    writeHead(status) { this.status = status; },
    end(body) { this.body = JSON.parse(body); },
  };
  assert.equal(await routes(req, res, url), true);
  return { status: res.status, body: res.body };
}

async function createStudy(account, name) {
  const study = { id: randomUUID(), name, chapters: [{ id: randomUUID(), name, pgn: '1. e4 *' }] };
  const { status, body } = await request(account, '/api/library', { revision: '0', studies: [study] });
  assert.equal(status, 200, 'The account should be able to create its study.');
  return { study, revision: body.revision, chapterPath: '/api/library/chapters/' + study.chapters[0].id };
}

let fixturesStarted = false;
try {
  await checkRuntimeDatabase(authSql, librarySql);
  fixturesStarted = true;
  const first = await testAccount(subjects[0], 'Staging A');
  const second = await testAccount(subjects[1], 'Staging B');
  const a = await createStudy(first, 'Study A');
  const b = await createStudy(second, 'Study B');

  for (const [account, own, other] of [[first, a, b], [second, b, a]]) {
    const catalog = await request(account, '/api/library');
    assert.equal(catalog.status, 200);
    assert.deepEqual(catalog.body.studies.map(({ id }) => id), [own.study.id]);
    assert.equal((await request(account, other.chapterPath)).status, 404);
    assert.equal((await request(account, other.chapterPath, { revision: '1', pgn: '1. d4 *' })).status, 404);
    assert.equal((await request(account, own.chapterPath)).body.pgn, '1. e4 *');
  }

  const ownEdit = await request(first, a.chapterPath, { revision: '1', pgn: '1. c4 *' });
  assert.equal(ownEdit.status, 200);
  const deletion = await request(second, '/api/library', {
    revision: b.revision, studies: [], deleted: [{ id: b.study.chapters[0].id, revision: '1' }],
  });
  assert.equal(deletion.status, 200);
  assert.equal((await request(second, b.chapterPath)).status, 404);
  assert.equal((await request(first, a.chapterPath)).body.pgn, '1. c4 *');
} finally {
  try {
    if (fixturesStarted) await admin`
      DELETE FROM savor.accounts
      WHERE id IN (
        SELECT account_id FROM savor.identities
        WHERE provider = 'lichess' AND subject IN ${admin(subjects)}
      )
    `;
  } finally {
    await Promise.all([admin, authSql, librarySql].map((sql) => sql.end({ timeout: 2 })));
  }
}

console.log('OK: PostgreSQL roles, catalogs, reads, updates, and deletes are isolated between two accounts on one connection.');
