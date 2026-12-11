import postgres from 'postgres';
import { createPortalServer } from './portal.mjs';
import { postgresAuthStore } from './db/auth-store.mjs';
import { postgresLibraryStore } from './db/library-store.mjs';
import { checkRuntimeDatabase } from './db/check-runtime.mjs';

const port = Number(process.env.SAVORCHESS_PORT || 4173);
const authUrl = process.env.SAVORCHESS_AUTH_DATABASE_URL;
const libraryUrl = process.env.SAVORCHESS_LIBRARY_DATABASE_URL;
const missing = [
  !authUrl && 'SAVORCHESS_AUTH_DATABASE_URL',
  !libraryUrl && 'SAVORCHESS_LIBRARY_DATABASE_URL',
].filter(Boolean);
if (missing.length) {
  console.error(`Missing PostgreSQL connection settings: ${missing.join(', ')}. See server/db/README.md.`);
  process.exit(1);
}
const allowLocal = process.env.SAVORCHESS_LOCAL_TEST === '1';
const origin = allowLocal ? `http://127.0.0.1:${port}` : process.env.SAVORCHESS_ORIGIN;
const localSocket = allowLocal ? process.env.SAVORCHESS_LOCAL_PG_SOCKET : undefined;
const options = { connect_timeout: 5, ...(localSocket ? { path: localSocket } : {}) };
const authSql = postgres(authUrl, { ...options, max: 8 });
const librarySql = postgres(libraryUrl, { ...options, max: 12 });
const server = createPortalServer(origin, {
  authStore: postgresAuthStore(authSql), libraryStore: postgresLibraryStore(librarySql),
  allowLocal,
  google: { clientId: process.env.SAVORCHESS_GOOGLE_CLIENT_ID, clientSecret: process.env.SAVORCHESS_GOOGLE_CLIENT_SECRET },
});
try {
  await checkRuntimeDatabase(authSql, librarySql);
  server.listen(port, '127.0.0.1', () => console.log(`SavorChess listening on local port ${port}.`));
} catch {
  console.error('PostgreSQL checks failed. Verify connections, migrations, roles, and RLS. See server/db/README.md.');
  await Promise.all([authSql.end({ timeout: 1 }), librarySql.end({ timeout: 1 })]);
  process.exitCode = 1;
}
