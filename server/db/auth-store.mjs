import { createHash } from 'node:crypto';

const hash = (token) => createHash('sha256').update(token).digest();

export function postgresAuthStore(sql) {
  return {
    async session(id) {
      if (!id) return;
      const [account] = await sql`
        SELECT a.id, a.display_name AS username,
          ARRAY(SELECT provider FROM savor.identities WHERE account_id = a.id ORDER BY provider) AS providers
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
        SELECT state, verifier, callback, purpose, account_id AS "accountId" FROM savor.oauth_logins
        WHERE id_hash = ${hash(id)} AND expires_at > now()
      `;
      return entry;
    },
    async removeLogin(id) {
      if (!id) return false;
      const result = await sql`DELETE FROM savor.oauth_logins WHERE id_hash = ${hash(id)}`;
      return result.count === 1;
    },
    async saveLogin(id, { state, verifier, callback, purpose = 'login', accountId = null }, seconds) {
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
          INSERT INTO savor.oauth_logins (id_hash, state, verifier, callback, purpose, account_id, expires_at)
          VALUES (${hash(id)}, ${state}, ${verifier}, ${callback}, ${purpose}, ${accountId}, now() + ${seconds} * interval '1 second')
        `;
        return true;
      });
    },
    // Returns { created }: true when this sign-in opened a brand-new account.
    async saveSession(id, { id: subject, username }, seconds, provider = 'lichess') {
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${provider + ':' + subject}, 0))`;
        const [identity] = await tx`
          SELECT account_id FROM savor.identities WHERE provider = ${provider} AND subject = ${subject}
        `;
        let accountId = identity?.account_id;
        const created = !accountId;
        if (!accountId) {
          const [account] = await tx`INSERT INTO savor.accounts (display_name) VALUES (${username}) RETURNING id`;
          accountId = account.id;
          await tx`INSERT INTO savor.identities VALUES (${provider}, ${subject}, ${accountId})`;
        } else {
          // The Lichess name wins whenever the account has a Lichess sign-in.
          await tx`
            UPDATE savor.accounts SET display_name = ${username}
            WHERE id = ${accountId} AND display_name <> ${username}
              AND (${provider} = 'lichess' OR NOT EXISTS (
                SELECT 1 FROM savor.identities WHERE account_id = ${accountId} AND provider = 'lichess'))
          `;
        }
        await tx`DELETE FROM savor.sessions WHERE account_id = ${accountId} AND expires_at <= now()`;
        await tx`
          INSERT INTO savor.sessions (token_hash, account_id, expires_at)
          VALUES (${hash(id)}, ${accountId}, now() + ${seconds} * interval '1 second')
        `;
        return { created };
      });
    },
    // Adds a sign-in method to an existing account. Result: 'linked', 'already', 'conflict' (the identity
    // belongs to another account) or 'provider-taken' (the account already has a different identity there).
    async link(accountId, provider, subject, username) {
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${provider + ':' + subject}, 0))`;
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'account:' + accountId}, 0))`;
        const [owner] = await tx`SELECT account_id FROM savor.identities WHERE provider = ${provider} AND subject = ${subject}`;
        if (owner) return owner.account_id === accountId ? 'already' : 'conflict';
        const [taken] = await tx`SELECT 1 AS found FROM savor.identities WHERE account_id = ${accountId} AND provider = ${provider}`;
        if (taken) return 'provider-taken';
        await tx`INSERT INTO savor.identities VALUES (${provider}, ${subject}, ${accountId})`;
        if (provider === 'lichess') await tx`UPDATE savor.accounts SET display_name = ${username} WHERE id = ${accountId}`;
        await tx`UPDATE savor.accounts SET link_prompt_answered_at = now() WHERE id = ${accountId} AND link_prompt_answered_at IS NULL`;
        return 'linked';
      });
    },
    async answerLinkPrompt(accountId) {
      await sql`UPDATE savor.accounts SET link_prompt_answered_at = now() WHERE id = ${accountId} AND link_prompt_answered_at IS NULL`;
    },
  };
}
