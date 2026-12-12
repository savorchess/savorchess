BEGIN;

-- A confirmed request to merge two accounts. It exists only after the person proved, within the last
-- minutes, that they control both sign-ins (they are signed in to one and just authenticated as the other).
CREATE TABLE savor.pending_merges (
    id_hash bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32),
    account_id uuid NOT NULL REFERENCES savor.accounts ON DELETE CASCADE,
    other_account_id uuid NOT NULL REFERENCES savor.accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    CHECK (account_id <> other_account_id)
);
CREATE INDEX pending_merges_expiry ON savor.pending_merges (expires_at);
GRANT SELECT, INSERT, DELETE ON savor.pending_merges TO savor_auth;

-- The auth role cannot read libraries, so the two operations below are narrow SECURITY DEFINER functions.

-- Size of a library, for the confirmation screen and the size limits (the same ones the portal enforces).
CREATE FUNCTION savor.library_counts(account uuid)
RETURNS TABLE (studies integer, chapters integer, bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, savor AS $$
    SELECT (SELECT count(*)::integer FROM savor.studies WHERE owner_id = account),
           (SELECT count(*)::integer FROM savor.chapters c JOIN savor.studies s ON s.id = c.study_id WHERE s.owner_id = account),
           (SELECT coalesce(sum(octet_length(c.pgn)), 0)::bigint FROM savor.chapters c JOIN savor.studies s ON s.id = c.study_id WHERE s.owner_id = account)
$$;

-- Moves everything from `absorb` into `keep` and deletes `absorb`. Nothing in a library is deleted: studies
-- change owner, sign-in identities change account. The Lichess name wins when only `absorb` has Lichess.
CREATE FUNCTION savor.merge_accounts(keep uuid, absorb uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, savor AS $$
DECLARE
    keep_revision bigint;
    absorb_revision bigint;
    total_studies integer;
    total_chapters integer;
    total_bytes bigint;
    absorb_name text;
BEGIN
    IF keep IS NULL OR absorb IS NULL OR keep = absorb THEN RAISE EXCEPTION 'merge_invalid'; END IF;
    -- Same lock names the portal uses, taken in a fixed order, so merging waits for in-flight edits and links.
    PERFORM pg_advisory_xact_lock(hashtextextended(k, 0))
        FROM unnest(ARRAY['account:' || least(keep::text, absorb::text), 'account:' || greatest(keep::text, absorb::text),
                          'library:' || least(keep::text, absorb::text), 'library:' || greatest(keep::text, absorb::text)]) AS k;
    PERFORM 1 FROM savor.accounts WHERE id IN (keep, absorb) ORDER BY id FOR UPDATE;
    IF (SELECT count(*) FROM savor.accounts WHERE id IN (keep, absorb)) <> 2 THEN RAISE EXCEPTION 'merge_missing'; END IF;
    IF EXISTS (SELECT 1 FROM savor.identities a JOIN savor.identities b ON a.provider = b.provider
               WHERE a.account_id = keep AND b.account_id = absorb) THEN RAISE EXCEPTION 'merge_same_provider'; END IF;
    SELECT sum(l.studies), sum(l.chapters), sum(l.bytes) INTO total_studies, total_chapters, total_bytes
        FROM unnest(ARRAY[keep, absorb]) AS a(id), LATERAL savor.library_counts(a.id) l;
    IF total_studies > 128 OR total_chapters > 1024 OR total_bytes > 64 * 1024 * 1024 THEN RAISE EXCEPTION 'merge_too_large'; END IF;

    SELECT revision INTO keep_revision FROM savor.library_revisions WHERE owner_id = keep;
    SELECT revision INTO absorb_revision FROM savor.library_revisions WHERE owner_id = absorb;
    UPDATE savor.studies SET owner_id = keep WHERE owner_id = absorb;
    INSERT INTO savor.library_revisions (owner_id, revision)
        VALUES (keep, greatest(coalesce(keep_revision, 0), coalesce(absorb_revision, 0)) + 1)
        ON CONFLICT (owner_id) DO UPDATE SET revision = excluded.revision;

    SELECT display_name INTO absorb_name FROM savor.accounts WHERE id = absorb;
    IF EXISTS (SELECT 1 FROM savor.identities WHERE account_id = absorb AND provider = 'lichess')
       AND NOT EXISTS (SELECT 1 FROM savor.identities WHERE account_id = keep AND provider = 'lichess') THEN
        UPDATE savor.accounts SET display_name = absorb_name WHERE id = keep;
    END IF;
    UPDATE savor.identities SET account_id = keep WHERE account_id = absorb;
    UPDATE savor.accounts SET link_prompt_answered_at = coalesce(link_prompt_answered_at, now()) WHERE id = keep;
    -- Sessions, pending sign-ins and merges, and the empty revision row of `absorb` go with the account.
    DELETE FROM savor.accounts WHERE id = absorb;
END
$$;

REVOKE ALL ON FUNCTION savor.library_counts(uuid), savor.merge_accounts(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savor.library_counts(uuid), savor.merge_accounts(uuid, uuid) TO savor_auth;
-- The library role must not call them: it has no business reading or merging other accounts.

INSERT INTO savor.migrations (version) VALUES (4);
COMMIT;
