// Exercises sign-in linking against a real PostgreSQL with the production-style auth role.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresAuthStore } from '../server/db/auth-store.mjs';

const { SAVORCHESS_AUTH_DATABASE_URL: url, SAVORCHESS_LIBRARY_DATABASE_URL: libraryUrl, SAVORCHESS_LOCAL_PG_SOCKET: socket } = process.env;
if (!url || !libraryUrl) throw new Error('Set SAVORCHESS_AUTH_DATABASE_URL and SAVORCHESS_LIBRARY_DATABASE_URL.');
const sql = postgres(url, { connect_timeout: 5, max: 6, ...(socket ? { path: socket } : {}) });
const librarySql = postgres(libraryUrl, { connect_timeout: 5, max: 2, ...(socket ? { path: socket } : {}) });
const store = postgresAuthStore(sql);
const token = () => randomBytes(32).toString('base64url');
const unique = () => randomUUID().replaceAll('-', '').slice(0, 12);
const names = () => sql`SELECT 1`; // keeps the pool warm for the timing-sensitive concurrent block

const seed = (account, studies, chapters = 2) => librarySql.begin(async (tx) => {
  await tx`SELECT set_config('savor.account_id', ${account}, true)`;
  for (let i = 0; i < studies; i++) {
    const [{ id }] = await tx`INSERT INTO savor.studies (owner_id, name) VALUES (${account}, ${'Estudo ' + i}) RETURNING id`;
    for (let c = 1; c <= chapters; c++) {
      await tx`INSERT INTO savor.chapters (study_id, ordinal, name, pgn, progress) VALUES (${id}, ${c}, ${'Cap ' + c}, '1. e4 *', '{}'::jsonb)`;
    }
  }
});
const libraryOf = (account) => librarySql.begin(async (tx) => {
  await tx`SELECT set_config('savor.account_id', ${account}, true)`;
  const [row] = await tx`SELECT (SELECT count(*)::int FROM savor.studies) AS studies, (SELECT count(*)::int FROM savor.chapters) AS chapters`;
  return row;
});
async function person(provider, name, ageDays = 0) {
  const sessionToken = token();
  const subject = (provider === 'google' ? '7' : 'li') + unique().replace(/\D/g, '').padEnd(10, '9') + unique();
  await store.saveSession(sessionToken, { id: subject, username: name }, 300, provider);
  const account = await store.session(sessionToken);
  if (ageDays) await sql`UPDATE savor.accounts SET created_at = now() - ${ageDays} * interval '1 day' WHERE id = ${account.id}`;
  return { ...account, subject, sessionToken, provider };
}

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

  // ---- Merging accounts ----
  // Older Lichess account with a library, newer Google account with a gift study: the older one survives.
  const old = await person('lichess', 'VelhaConta', 30);
  const young = await person('google', 'Nome Real Google', 1);
  await seed(old.id, 3);
  await seed(young.id, 1);
  const stage = async (account, other, seconds = 300) => {
    const id = token();
    assert.equal(await store.stageMerge(account.id, other.provider, other.subject, id, seconds), true);
    return id;
  };
  assert.equal(await store.stageMerge(young.id, 'lichess', old.subject, token(), 300), true);
  assert.equal(await store.stageMerge(young.id, 'lichess', young.subject, token(), 300), false, 'own identity cannot be staged');
  const pendingId = await stage(young, old);
  assert.equal(await store.mergePreview(old.id, pendingId), undefined, 'another account cannot read the pending merge');
  const preview = await store.mergePreview(young.id, pendingId);
  assert.equal(preview.keep, 'other');
  assert.equal(preview.name, 'VelhaConta');
  assert.equal(preview.blocked, null);
  assert.deepEqual([preview.mine.studies, preview.mine.chapters, preview.other.studies, preview.other.chapters], [1, 2, 3, 6]);
  // The library role cannot call the merge functions.
  await assert.rejects(librarySql`SELECT savor.merge_accounts(${old.id}, ${young.id})`, /permission denied/);
  await assert.rejects(librarySql`SELECT * FROM savor.library_counts(${old.id})`, /permission denied/);
  // The wrong account, an expired request and a missing cookie do nothing.
  assert.equal(await store.merge(old.id, pendingId, token(), 300), 'gone');
  assert.equal(await store.merge(young.id, undefined, token(), 300), 'gone');
  const expired = await stage(young, old, 0);
  assert.equal(await store.merge(young.id, expired, token(), 300), 'gone');
  // Staging again replaces an earlier request of the same account. Two simultaneous confirmations: exactly one merges.
  assert.equal(await store.merge(young.id, pendingId, token(), 300), 'gone');
  const raceId = await stage(young, old);
  const freshA = token();
  const freshB = token();
  const raced = await Promise.all([store.merge(young.id, raceId, freshA, 300), store.merge(young.id, raceId, freshB, 300)]);
  assert.deepEqual([...raced].sort(), ['gone', 'merged']);
  const winner = raced[0] === 'merged' ? freshA : freshB;
  const survivor = await store.session(winner);
  assert.equal(survivor.id, old.id);
  assert.equal(survivor.username, 'VelhaConta');
  assert.deepEqual(survivor.providers, ['google', 'lichess']);
  assert.deepEqual(await libraryOf(old.id), { studies: 4, chapters: 8 });
  assert.equal(await store.session(young.sessionToken), undefined, 'the absorbed account has no sessions left');
  assert.equal((await sql`SELECT 1 FROM savor.accounts WHERE id = ${young.id}`).length, 0);
  assert.equal((await store.session((await (async () => { const t = token(); await store.saveSession(t, { id: young.subject, username: 'Outro Nome' }, 300, 'google'); return t; })()))).id, old.id, 'the Google sign-in now opens the surviving account');

  // The Lichess name wins even when the Lichess identity was on the newer account.
  const olderGoogle = await person('google', 'Nome Google Antigo', 20);
  const newerLichess = await person('lichess', 'NovoLichess', 2);
  await store.stageMerge(newerLichess.id, 'google', olderGoogle.subject, 'x'.repeat(43), 300);
  const swap = await store.mergePreview(newerLichess.id, 'x'.repeat(43));
  assert.equal(swap.keep, 'other');
  assert.equal(swap.name, 'NovoLichess');
  const swapSession = token();
  assert.equal(await store.merge(newerLichess.id, 'x'.repeat(43), swapSession, 300), 'merged');
  assert.equal((await store.session(swapSession)).username, 'NovoLichess');
  assert.equal((await store.session(swapSession)).id, olderGoogle.id);

  // Two accounts that both have a Google sign-in cannot be merged, and nothing changes.
  const lonely = await person('google', 'SoGoogle', 5);
  const both = await person('lichess', 'LichessEGoogle', 6);
  assert.equal(await store.link(both.id, 'google', '8' + unique().replace(/\D/g, '').padEnd(10, '4'), 'Segundo Google'), 'linked');
  const blockedId = token();
  assert.equal(await store.stageMerge(lonely.id, 'lichess', both.subject, blockedId, 300), true);
  assert.equal((await store.mergePreview(lonely.id, blockedId)).blocked, 'same-provider');
  assert.equal(await store.merge(lonely.id, blockedId, token(), 300), 'same-provider');
  assert.ok(await store.session(lonely.sessionToken));
  assert.ok(await store.session(both.sessionToken));

  // Libraries that together exceed the portal limits cannot be merged, and nothing changes.
  const big = await person('lichess', 'Grande', 9);
  const bigger = await person('google', 'MaisGrande', 8);
  await seed(big.id, 100, 1);
  await seed(bigger.id, 40, 1);
  const bigId = token();
  assert.equal(await store.stageMerge(bigger.id, 'lichess', big.subject, bigId, 300), true);
  assert.equal((await store.mergePreview(bigger.id, bigId)).blocked, 'too-large');
  assert.equal(await store.merge(bigger.id, bigId, token(), 300), 'too-large');
  assert.deepEqual(await libraryOf(big.id), { studies: 100, chapters: 100 });
  assert.deepEqual(await libraryOf(bigger.id), { studies: 40, chapters: 40 });
  await store.discardMerge(bigger.id);
  assert.equal(await store.mergePreview(bigger.id, bigId), undefined);

  // Deleting an account removes its sign-ins, sessions, library and revision, and touches no other account.
  const doomed = await person('lichess', 'Excluida', 5);
  const bystander = await person('google', 'Vizinha', 4);
  await store.link(doomed.id, 'google', '5' + unique().replace(/\D/g, '').padEnd(10, '3'), 'Excluida G');
  await seed(doomed.id, 3, 2);
  await seed(bystander.id, 2, 2);
  assert.deepEqual(await libraryOf(doomed.id), { studies: 3, chapters: 6 });
  assert.equal(await store.deleteAccount(doomed.id), true);
  assert.equal(await store.session(doomed.sessionToken), undefined);
  assert.deepEqual(await libraryOf(doomed.id), { studies: 0, chapters: 0 });
  const [{ left }] = await sql`SELECT (SELECT count(*)::int FROM savor.identities WHERE account_id = ${doomed.id}) AS left`;
  assert.equal(left, 0);
  assert.equal(await store.deleteAccount(doomed.id), false, 'a second delete finds nothing');
  assert.deepEqual(await libraryOf(bystander.id), { studies: 2, chapters: 4 });
  assert.ok(await store.session(bystander.sessionToken));
  await assert.rejects(librarySql`SELECT savor.delete_account(${bystander.id})`, /permission denied/);

  console.log('OK: sign-in linking, merging and deleting accounts, account names, conflicts and pending sign-ins on PostgreSQL.');
} finally {
  await Promise.all([sql.end({ timeout: 1 }), librarySql.end({ timeout: 1 })]);
}
