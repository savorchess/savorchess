const libraryTables = ['savor.studies', 'savor.chapters', 'savor.library_revisions', 'savor.messages'];
const authTables = ['savor.accounts', 'savor.identities', 'savor.sessions', 'savor.oauth_logins', 'savor.pending_merges'];

async function checkRole(sql, expected, forbidden, ownTables, otherTables, library) {
  const [role] = await sql`
    SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
      AND current_user = session_user
      AND pg_has_role(current_user, ${expected}, 'USAGE')
      AND NOT pg_has_role(current_user, ${forbidden}, 'MEMBER') AS safe
    FROM pg_roles WHERE rolname = current_user
  `;
  if (!role?.safe) throw new Error('Unsuitable runtime role.');
  const [access] = await sql`
    SELECT
      (SELECT bool_and(has_table_privilege(name, 'SELECT')
        AND NOT pg_has_role(relowner, 'MEMBER')
        AND NOT has_table_privilege(name, 'TRUNCATE')
        AND (NOT ${library} OR row_security_active(name::regclass)))
       FROM unnest(${ownTables}::text[]) AS t(name)
       JOIN pg_class ON oid = name::regclass) AS own_access,
      (SELECT bool_or(has_any_column_privilege(name, 'SELECT, INSERT, UPDATE, REFERENCES')
        OR has_table_privilege(name, 'DELETE, TRUNCATE, TRIGGER'))
       FROM unnest(${otherTables}::text[]) AS t(name)) AS cross_access
  `;
  if (!access?.own_access || access.cross_access) throw new Error('Incompatible portal runtime permissions or RLS settings.');
}

export async function checkRuntimeDatabase(authSql, librarySql) {
  await Promise.all([
    checkRole(authSql, 'savor_auth', 'savor_library', authTables, libraryTables, false),
    checkRole(librarySql, 'savor_library', 'savor_auth', libraryTables, authTables, true),
  ]);
}
