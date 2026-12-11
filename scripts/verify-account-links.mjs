// Exercises sign-in linking against a real PostgreSQL with the production-style auth role.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresAuthStore } from '../server/db/auth-store.mjs';

const { SAVORCHESS_AUTH_DATABASE_URL: url, SAVORCHESS_LOCAL_PG_SOCKET: socket } = process.env;
if (!url) throw new Error('Set SAVORCHESS_AUTH_DATABASE_URL.');
const sql = postgres(url, { connect_timeout: 5, max: 4, ...(socket ? { path: socket } : {}) });
const store = postgresAuthStore(sql);
const token = () => randomBytes(32).toString('base64url');
const unique = () => randomUUID().replaceAll('-', '').slice(0, 12);
const names = () => sql`SELECT 1`; // keeps the pool warm for the timing-sensitive concurrent block

try {
  await names();
  // A new Lichess account: created, one provider, Lichess name.
  const lichessSubject = 'lichess' + unique();
  const first = token();
  assert.deepEqual(await store.saveSession(first, { id: lichessSubject, username: 'Magnus' }, 300, 'lichess'), { created: true });
  let account = await store.session(first);
  assert.equal(account.username, 'Magnus');
  assert.deepEqual(account.providers, ['lichess']);
  // Signing in again does not create another account.
  const again = token();
  assert.deepEqual(await store.saveSession(again, { id: lichessSubject, username: 'Magnus' }, 300, 'lichess'), { created: false });
  assert.equal((await store.session(again)).id, account.id);

  // Linking a new Google identity adds it to the same account and answers the prompt.
  const googleSubject = '1' + unique().replace(/\D/g, '').padEnd(10, '7');
  assert.equal(await store.link(account.id, 'google', googleSubject, 'Maria da Silva'), 'linked');
  assert.equal(await store.link(account.id, 'google', googleSubject, 'Maria da Silva'), 'already');
  account = await store.session(first);
  assert.deepEqual(account.providers, ['google', 'lichess']);
  assert.equal(account.username, 'Magnus', 'the Google name must not replace the Lichess name');
  const [{ answered }] = await sql`SELECT link_prompt_answered_at IS NOT NULL AS answered FROM savor.accounts WHERE id = ${account.id}`;
  assert.equal(answered, true);

  // Signing in with Google now opens the same account and keeps the Lichess name, even if the Google name changes.
  const viaGoogle = token();
  assert.deepEqual(await store.saveSession(viaGoogle, { id: googleSubject, username: 'Maria Souza' }, 300, 'google'), { created: false });
  const merged = await store.session(viaGoogle);
  assert.equal(merged.id, account.id);
  assert.equal(merged.username, 'Magnus');

  // A Lichess rename still propagates.
  await store.saveSession(token(), { id: lichessSubject, username: 'MagnusC' }, 300, 'lichess');
  assert.equal((await store.session(viaGoogle)).username, 'MagnusC');

  // A Google-only account takes the Google name, then the Lichess name once Lichess is linked.
  const soloGoogle = '2' + unique().replace(/\D/g, '').padEnd(10, '3');
  const soloToken = token();
  assert.deepEqual(await store.saveSession(soloToken, { id: soloGoogle, username: 'Ana Costa' }, 300, 'google'), { created: true });
  const solo = await store.session(soloToken);
  assert.equal(solo.username, 'Ana Costa');
  assert.deepEqual(solo.providers, ['google']);
  await store.saveSession(token(), { id: soloGoogle, username: 'Ana C. Costa' }, 300, 'google');
  assert.equal((await store.session(soloToken)).username, 'Ana C. Costa');
  assert.equal(await store.link(solo.id, 'lichess', 'lichess' + unique(), 'AnaXadrez'), 'linked');
  assert.equal((await store.session(soloToken)).username, 'AnaXadrez');

  // Conflict: an identity that belongs to another account is never moved.
  assert.equal(await store.link(solo.id, 'google', googleSubject, 'Maria'), 'conflict');
  const third = token();
  await store.saveSession(third, { id: 'lichess' + unique(), username: 'Terceiro' }, 300, 'lichess');
  const thirdAccount = await store.session(third);
  assert.equal(await store.link(thirdAccount.id, 'google', googleSubject, 'Maria'), 'conflict');
  assert.deepEqual((await store.session(third)).providers, ['lichess']);
  assert.equal((await store.session(viaGoogle)).id, account.id);
  // An account keeps at most one identity per provider.
  assert.equal(await store.link(account.id, 'google', '9' + unique().replace(/\D/g, '').padEnd(10, '1'), 'Outra'), 'provider-taken');

  // Concurrent links of the same new identity: exactly one wins.
  const racerA = token();
  const racerB = token();
  await store.saveSession(racerA, { id: 'lichess' + unique(), username: 'CorredorA' }, 300, 'lichess');
  await store.saveSession(racerB, { id: 'lichess' + unique(), username: 'CorredorB' }, 300, 'lichess');
  const [a, b] = await Promise.all([store.session(racerA), store.session(racerB)]);
  const shared = '3' + unique().replace(/\D/g, '').padEnd(10, '5');
  const results = await Promise.all([store.link(a.id, 'google', shared, 'X'), store.link(b.id, 'google', shared, 'X')]);
  assert.deepEqual(results.sort(), ['conflict', 'linked']);

  // The prompt can be answered without linking, and answering is idempotent.
  const lone = token();
  await store.saveSession(lone, { id: 'lichess' + unique(), username: 'Solitario' }, 300, 'lichess');
  const loneAccount = await store.session(lone);
  await store.answerLinkPrompt(loneAccount.id);
  await store.answerLinkPrompt(loneAccount.id);
  const [{ at }] = await sql`SELECT link_prompt_answered_at AS at FROM savor.accounts WHERE id = ${loneAccount.id}`;
  assert.ok(at);

  // Pending sign-ins record their purpose and account, and the table rejects inconsistent rows.
  const pending = token();
  assert.equal(await store.saveLogin(pending, { state: 's', verifier: 'v', callback: 'https://x.example/cb', purpose: 'link-portal', accountId: loneAccount.id }, 60), true);
  assert.deepEqual(await store.login(pending), { state: 's', verifier: 'v', callback: 'https://x.example/cb', purpose: 'link-portal', accountId: loneAccount.id });
  assert.equal(await store.removeLogin(pending), true);
  await assert.rejects(store.saveLogin(token(), { state: 's', verifier: 'v', callback: 'c', purpose: 'link-portal' }, 60));
  await assert.rejects(store.saveLogin(token(), { state: 's', verifier: 'v', callback: 'c', purpose: 'login', accountId: loneAccount.id }, 60));
  const plain = token();
  await store.saveLogin(plain, { state: 's', verifier: 'v', callback: 'c' }, 60);
  assert.equal((await store.login(plain)).purpose, 'login');
  console.log('OK: sign-in linking, account names, conflicts and pending sign-ins on PostgreSQL.');
} finally {
  await sql.end({ timeout: 1 });
}
