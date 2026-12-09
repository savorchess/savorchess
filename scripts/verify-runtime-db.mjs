// Runs the portal's startup database check against a real PostgreSQL,
// with the same low-privilege roles used in production.
import postgres from 'postgres';
import { checkRuntimeDatabase } from '../server/db/check-runtime.mjs';

const { SAVORCHESS_AUTH_DATABASE_URL: authUrl, SAVORCHESS_LIBRARY_DATABASE_URL: libraryUrl,
  SAVORCHESS_LOCAL_PG_SOCKET: socket } = process.env;
if (!authUrl || !libraryUrl) throw new Error('Set SAVORCHESS_AUTH_DATABASE_URL and SAVORCHESS_LIBRARY_DATABASE_URL.');
const options = { connect_timeout: 5, max: 2, ...(socket ? { path: socket } : {}) };
const authSql = postgres(authUrl, options);
const librarySql = postgres(libraryUrl, options);
try {
  await checkRuntimeDatabase(authSql, librarySql);
  console.log('OK: the portal startup database check passed.');
} finally {
  await Promise.all([authSql.end({ timeout: 1 }), librarySql.end({ timeout: 1 })]);
}
