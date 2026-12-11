import { createHash } from 'node:crypto';

const hash = (token) => createHash('sha256').update(token).digest();

export function postgresAuthStore(sql) {
  return {
    async session(id) {
      if (!id) return;
      const [account] = await sql`
        SELECT a.id, a.display_name AS username
        FROM savor.sessions s JOIN savor.accounts a ON a.id = s.account_id
        WHERE s.token_hash = ${hash(id)} AND s.expires_at > now()
      `;
      return account;
    },
    async removeSession(id) {
      if (id) await sql`DELETE FROM savor.sessions WHERE token_hash = ${hash(id)}`;
    },
    async login(id) {
      if (!id) return;
      const [entry] = await sql`
        SELECT state, verifier, callback FROM savor.oauth_logins
        WHERE id_hash = ${hash(id)} AND expires_at > now()
      `;
      return entry;
    },
    async removeLogin(id) {
      if (!id) return false;
      const result = await sql`DELETE FROM savor.oauth_logins WHERE id_hash = ${hash(id)}`;
      return result.count === 1;
    },
    async saveLogin(id, { state, verifier, callback }, seconds) {
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(91325761)`;
        await tx`
          DELETE FROM savor.oauth_logins WHERE id_hash IN (
            SELECT id_hash FROM savor.oauth_logins WHERE expires_at <= now() ORDER BY expires_at LIMIT 100
          )
        `;
        const [{ total }] = await tx`SELECT count(*)::integer AS total FROM savor.oauth_logins WHERE expires_at > now()`;
        if (total >= 1000) return false;
        await tx`
          INSERT INTO savor.oauth_logins (id_hash, state, verifier, callback, expires_at)
          VALUES (${hash(id)}, ${state}, ${verifier}, ${callback}, now() + ${seconds} * interval '1 second')
        `;
        return true;
      });
    },
    async saveSession(id, { id: subject, username }, seconds, provider = 'lichess') {
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${provider + ':' + subject}, 0))`;
        const [identity] = await tx`
          SELECT account_id FROM savor.identities WHERE provider = ${provider} AND subject = ${subject}
        `;
        let accountId = identity?.account_id;
        if (!accountId) {
          const [account] = await tx`INSERT INTO savor.accounts (display_name) VALUES (${username}) RETURNING id`;
          accountId = account.id;
          await tx`INSERT INTO savor.identities VALUES (${provider}, ${subject}, ${accountId})`;
        } else {
          await tx`UPDATE savor.accounts SET display_name = ${username} WHERE id = ${accountId} AND display_name <> ${username}`;
        }
        await tx`DELETE FROM savor.sessions WHERE account_id = ${accountId} AND expires_at <= now()`;
        await tx`
          INSERT INTO savor.sessions (token_hash, account_id, expires_at)
          VALUES (${hash(id)}, ${accountId}, now() + ${seconds} * interval '1 second')
        `;
      });
      return true;
    },
  };
}
