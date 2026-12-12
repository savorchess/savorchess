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
    // Remembers that `accountId` just proved control of the identity that belongs to another account.
    // Returns false when the identity no longer belongs to a different account.
    async stageMerge(accountId, provider, subject, mergeId, seconds) {
      return sql.begin(async (tx) => {
        await tx`DELETE FROM savor.pending_merges WHERE expires_at <= now() OR account_id = ${accountId}`;
        const [owner] = await tx`SELECT account_id FROM savor.identities WHERE provider = ${provider} AND subject = ${subject}`;
        if (!owner || owner.account_id === accountId) return false;
        await tx`
          INSERT INTO savor.pending_merges (id_hash, account_id, other_account_id, expires_at)
          VALUES (${hash(mergeId)}, ${accountId}, ${owner.account_id}, now() + ${seconds} * interval '1 second')
        `;
        return true;
      });
    },
    async discardMerge(accountId) {
      await sql`DELETE FROM savor.pending_merges WHERE account_id = ${accountId}`;
    },
    // What the confirmation screen shows. `keep` is the older account; the other one is absorbed into it.
    async mergePreview(accountId, mergeId) {
      if (!mergeId) return;
      const [pending] = await sql`
        SELECT other_account_id FROM savor.pending_merges
        WHERE id_hash = ${hash(mergeId)} AND account_id = ${accountId} AND expires_at > now()
      `;
      if (!pending) return;
      const describe = async (id) => {
        const [account] = await sql`
          SELECT display_name AS name, created_at,
            ARRAY(SELECT provider FROM savor.identities WHERE account_id = ${id} ORDER BY provider) AS providers
          FROM savor.accounts WHERE id = ${id}
        `;
        const [counts] = await sql`SELECT * FROM savor.library_counts(${id})`;
        return account && { id, ...account, studies: counts.studies, chapters: counts.chapters, bytes: Number(counts.bytes) };
      };
      const [mine, other] = await Promise.all([describe(accountId), describe(pending.other_account_id)]);
      if (!mine || !other) return;
      const keepMine = mine.created_at < other.created_at || (+mine.created_at === +other.created_at && mine.id < other.id);
      const [kept, absorbed] = keepMine ? [mine, other] : [other, mine];
      const sameProvider = kept.providers.some((provider) => absorbed.providers.includes(provider));
      const tooLarge = kept.studies + absorbed.studies > 128 || kept.chapters + absorbed.chapters > 1024 ||
        kept.bytes + absorbed.bytes > 64 * 1024 * 1024;
      const lichessName = [kept, absorbed].find((account) => account.providers.includes('lichess'))?.name;
      return {
        mine: { name: mine.name, providers: mine.providers, studies: mine.studies, chapters: mine.chapters },
        other: { name: other.name, providers: other.providers, studies: other.studies, chapters: other.chapters },
        keep: keepMine ? 'mine' : 'other',
        name: lichessName ?? kept.name,
        blocked: sameProvider ? 'same-provider' : tooLarge ? 'too-large' : null,
      };
    },
    // Merges the two accounts and opens a session on the surviving one. Result: 'merged', 'gone',
    // 'same-provider' or 'too-large'. Nothing changes unless the whole transaction succeeds.
    async merge(accountId, mergeId, newSessionId, seconds) {
      if (!mergeId) return 'gone';
      try {
        return await sql.begin(async (tx) => {
          const [pending] = await tx`
            DELETE FROM savor.pending_merges
            WHERE id_hash = ${hash(mergeId)} AND account_id = ${accountId} AND expires_at > now()
            RETURNING other_account_id
          `;
          if (!pending) return 'gone';
          const [{ keep, absorb }] = await tx`
            SELECT CASE WHEN (a.created_at, a.id) <= (b.created_at, b.id) THEN a.id ELSE b.id END AS keep,
                   CASE WHEN (a.created_at, a.id) <= (b.created_at, b.id) THEN b.id ELSE a.id END AS absorb
            FROM savor.accounts a, savor.accounts b WHERE a.id = ${accountId} AND b.id = ${pending.other_account_id}
          `;
          await tx`SELECT savor.merge_accounts(${keep}, ${absorb})`;
          await tx`
            INSERT INTO savor.sessions (token_hash, account_id, expires_at)
            VALUES (${hash(newSessionId)}, ${keep}, now() + ${seconds} * interval '1 second')
          `;
          return 'merged';
        });
      } catch (error) {
        const reason = /merge_(same_provider|too_large|missing|invalid)/.exec(error?.message ?? '')?.[1];
        if (reason === 'same_provider') return 'same-provider';
        if (reason === 'too_large') return 'too-large';
        if (reason) return 'gone';
        throw error;
      }
    },
    async deleteAccount(accountId) {
      const [{ deleted }] = await sql`SELECT savor.delete_account(${accountId}) AS deleted`;
      return Boolean(deleted);
    },
    async answerLinkPrompt(accountId) {
      await sql`UPDATE savor.accounts SET link_prompt_answered_at = now() WHERE id = ${accountId} AND link_prompt_answered_at IS NULL`;
    },
  };
}
