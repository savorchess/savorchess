import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import postgres from 'postgres';

const [profile, directory] = process.argv.slice(2);
assert.ok(['--quick-load-test', '--full-load-test', '--carga-rapida', '--carga-completa'].includes(profile));
assert.equal(directory && resolve(directory, '..'), resolve('.carga'));
assert.match(directory, /\/run\.[a-zA-Z0-9]+$/);
const path = directory + '/.s.PGSQL.55432';
assert.equal(process.env.SAVORCHESS_LOCAL_PG_SOCKET, path);
assert.equal(process.env.SAVORCHESS_LOCAL_TEST, '1');
assert.equal(process.env.SAVORCHESS_PORT, '4184');
const origin = 'http://127.0.0.1:4184';
const full = profile === '--full-load-test' || profile === '--carga-completa';
const accounts = full ? 10_000 : 1_000;
const sessions = 1_000;
const payloadBytes = full ? 20 * 1024 : 1024;
const duration = full ? 3600 : 60;
const rate = 300;
const { bavail, bsize } = await statfs(directory);
assert.ok(bavail * bsize >= (full ? 40 : 2) * 1024 ** 3, 'Insufficient disk space for this load profile.');

const connect = (username) => postgres({ path, username, database: 'savorchess_dev', max: 1 });
const admin = connect('savor_setup_local');
const library = connect('savor_library_dev');
const hexId = (value) => createHash('md5').update(value).digest('hex');
const uuid = (value) => hexId(value).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
const prefix = randomBytes(29).toString('base64url');
const token = (index) => prefix + String(index).padStart(4, '0');
const payloads = Array.from({ length: 64 }, () =>
  '1. e4 {' + randomBytes(payloadBytes).toString('base64').slice(0, payloadBytes - 10) + '} *');

async function seed() {
  console.log(`Seeding ${accounts} accounts, ${accounts * 5} studies, and ${accounts * 100} chapters.`);
  await admin.begin(async (tx) => {
    const [{ empty }] = await tx`SELECT NOT EXISTS (SELECT FROM savor.accounts) AS empty`;
    assert.ok(empty, 'The test requires a dedicated, empty database.');
    await tx`
      INSERT INTO savor.accounts (id, display_name)
      SELECT md5('account:' || i)::uuid, 'Account ' || i FROM generate_series(1, ${accounts}::int) i
    `;
    await tx`
      INSERT INTO savor.sessions (token_hash, account_id, expires_at)
      SELECT sha256(convert_to(${prefix} || lpad(i::text, 4, '0'), 'UTF8')),
        md5('account:' || i)::uuid, now() + interval '3 hours' FROM generate_series(1, ${sessions}::int) i
    `;
    await tx`
      INSERT INTO savor.library_revisions (owner_id, revision) SELECT id, 1 FROM savor.accounts
    `;
    await tx`
      INSERT INTO savor.studies (id, owner_id, name)
      SELECT md5('study:' || i || ':' || s)::uuid, md5('account:' || i)::uuid, 'Study ' || s
      FROM generate_series(1, ${accounts}::int) i CROSS JOIN generate_series(1, 5) s
    `;
    await tx`
      INSERT INTO savor.chapters (id, study_id, ordinal, name, pgn, progress)
      SELECT md5('chapter:' || i || ':' || s || ':' || c)::uuid, md5('study:' || i || ':' || s)::uuid,
        c, 'Chapter ' || c, (${tx.array(payloads, 25)}::text[])[1 + (i + s + c) % 64], '{}'::jsonb
      FROM generate_series(1, ${accounts}::int) i CROSS JOIN generate_series(1, 5) s CROSS JOIN generate_series(1, 20) c
    `;
  });
  await admin`ANALYZE savor.accounts, savor.sessions, savor.studies, savor.chapters, savor.library_revisions`;
  const [{ size }] = await admin`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`;
  console.log('Database size after seeding:', size);
}

async function plans() {
  const owner = uuid('account:500');
  const chapter = uuid('chapter:500:1:1');
  for (const [label, rows] of await library.begin(async (tx) => {
    await tx`SELECT set_config('savor.account_id', ${owner}, true)`;
    return [
      ['Studies per owner', await tx`EXPLAIN (ANALYZE, BUFFERS)
        SELECT id, name FROM savor.studies WHERE owner_id = ${owner} ORDER BY created_at, id`],
      ['Chapters per study', await tx`EXPLAIN (ANALYZE, BUFFERS)
        SELECT id, name FROM savor.chapters WHERE study_id = ${uuid('study:500:1')} ORDER BY ordinal`],
      ['PGN read', await tx`EXPLAIN (ANALYZE, BUFFERS)
        SELECT c.pgn, c.revision::text FROM savor.chapters c
        JOIN savor.studies s ON s.id = c.study_id WHERE c.id = ${chapter} AND s.owner_id = ${owner}`],
    ];
  })) {
    console.log(`\n${label}\n${rows.map((row) => row['QUERY PLAN']).join('\n')}`);
  }
}

const clients = Array.from({ length: sessions }, (_, offset) => {
  const index = offset + 1;
  return {
    headers: { origin, cookie: 'savorchess-session=' + token(index), 'x-savor-account': uuid('account:' + index) },
    chapters: Array.from({ length: 100 }, (_, i) =>
      uuid(`chapter:${index}:${1 + Math.floor(i / 20)}:${1 + i % 20}`)),
    revisions: new Map(),
    writing: false,
  };
});

async function ready(child) {
  for (let attempt = 0; attempt < 50 && child.exitCode === null; attempt++) {
    try {
      const res = await fetch(origin + '/api/library', { headers: clients[0].headers, signal: AbortSignal.timeout(500) });
      if (res.ok && (await res.json()).studies.length === 5) return;
    } catch {
      // Wait for startup and database role checks.
    }
    await delay(100);
  }
  throw new Error('The load-test portal did not become ready on local port 4184.');
}

async function measure(phase, seconds, perSecond) {
  const pending = new Set();
  const durations = { catalog: [], chapter: [], save: [] };
  const failures = {};
  let skipped = 0;
  const start = performance.now();
  const count = seconds * perSecond;
  const progressInterval = 60 * perSecond;

  async function operation(client, kind, sequence, scheduled) {
    const chapter = client.chapters[Math.floor(sequence / sessions) % client.chapters.length];
    const write = kind === 'save';
    const path = kind === 'catalog' ? '/api/library' : '/api/library/chapters/' + chapter;
    if (write) client.writing = true;
    try {
      const res = await fetch(origin + path, {
        headers: write ? { ...client.headers, 'content-type': 'application/json' } : client.headers,
        method: write ? 'PUT' : 'GET',
        body: write ? JSON.stringify({
          revision: client.revisions.get(chapter) ?? '1',
          pgn: payloads[sequence % payloads.length].replace('} *', ` revision ${phase} ${sequence}} *`),
        }) : undefined,
        signal: AbortSignal.timeout(5_000),
      });
      const result = await res.json();
      if (!res.ok) {
        const key = kind + ':' + res.status;
        failures[key] = (failures[key] ?? 0) + 1;
      } else {
        if (write) client.revisions.set(chapter, result.revision);
        durations[kind].push(performance.now() - scheduled);
      }
    } catch (error) {
      const key = kind + ':' + error.name;
      failures[key] = (failures[key] ?? 0) + 1;
    } finally {
      if (write) client.writing = false;
    }
  }

  for (let sequence = 0; sequence < count; sequence++) {
    const scheduled = start + sequence * 1000 / perSecond;
    const wait = scheduled - performance.now();
    if (wait > 0) await delay(wait);
    if (sequence > 0 && sequence % progressInterval === 0) {
      const minutes = sequence / progressInterval;
      const completed = Object.values(durations).reduce((sum, values) => sum + values.length, 0);
      const failed = Object.values(failures).reduce((sum, value) => sum + value, 0);
      console.log(`Progress: ${minutes}/${seconds / 60} min, ${completed} completed, ${failed} failures, ${skipped} dropped, ${pending.size} in flight.`);
    }
    const kind = ['catalog', 'chapter', 'chapter', 'chapter', 'save'][sequence % 5];
    const client = clients[(sequence + Math.floor(sequence / sessions)) % sessions];
    if (pending.size >= sessions || (kind === 'save' && client.writing) || performance.now() - scheduled > 1000) {
      skipped++;
      continue;
    }
    const task = operation(client, kind, sequence, scheduled).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
  const elapsed = Math.max(seconds, (performance.now() - start) / 1000);
  const p95 = (values) => values.length ? +values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1].toFixed(1) : null;
  const ok = Object.values(durations).reduce((sum, values) => sum + values.length, 0);
  const metrics = {
    targetDurationSeconds: seconds, sessions: sessions, targetRatePerSecond: perSecond,
    scheduledOperations: count, completed: ok, dropped: skipped, failures,
    completedPerSecond: +(ok / elapsed).toFixed(1),
    failureRate: (count - ok) / count,
    p95Ms: Object.fromEntries(Object.entries(durations).map(([kind, values]) => [kind, p95(values)])),
  };
  console.log(JSON.stringify(metrics, null, 2));
  return metrics;
}

let child;
try {
  await seed();
  await plans();
  child = spawn(process.execPath, ['server/start.mjs'], { stdio: 'inherit' });
  await ready(child);
  console.log('\nWarmup: 5 seconds at 50 operations per second.');
  await measure('warmup', 5, 50);
  console.log(`\nMeasurement: ${duration} seconds at ${rate} operations per second.`);
  const { p95Ms, failureRate } = await measure('measurement', duration, rate);
  const passed = failureRate < 0.005 && p95Ms.catalog !== null && p95Ms.catalog <= 300 &&
    p95Ms.chapter !== null && p95Ms.chapter <= 300 &&
    p95Ms.save !== null && p95Ms.save <= 500;
  console.log(passed ? 'This local run met its error and latency targets.' : 'This local run missed at least one error or latency target.');
  if (!passed) process.exitCode = 1;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  await Promise.all([admin, library].map((sql) => sql.end({ timeout: 2 })));
}
