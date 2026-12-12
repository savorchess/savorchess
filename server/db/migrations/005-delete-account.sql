BEGIN;

-- Deletes an account and everything in it: sign-ins, sessions, pending sign-ins and merges, library revision,
-- studies and chapters (all by ON DELETE CASCADE). The auth role cannot read or delete libraries, so this is a
-- narrow SECURITY DEFINER function, called only with the account of the signed-in session.
CREATE FUNCTION savor.delete_account(account uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, savor AS $$
BEGIN
    IF account IS NULL THEN RAISE EXCEPTION 'delete_invalid'; END IF;
    -- Same lock names the portal uses, so deleting waits for in-flight edits and links.
    PERFORM pg_advisory_xact_lock(hashtextextended(k, 0))
        FROM unnest(ARRAY['account:' || account::text, 'library:' || account::text]) AS k;
    DELETE FROM savor.accounts WHERE id = account;
    RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION savor.delete_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savor.delete_account(uuid) TO savor_auth;

INSERT INTO savor.migrations (version) VALUES (5);

COMMIT;
