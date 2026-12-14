BEGIN;

-- In-app messages from the administrator to one account (the app stores no e-mail address).
-- Only the administrator inserts rows (psql as the database owner). The library role can read its own
-- messages and mark them read; it cannot create, rewrite or delete them.
CREATE TABLE savor.messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES savor.accounts ON DELETE CASCADE,
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
    body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz
);
CREATE INDEX messages_inbox ON savor.messages (account_id, created_at DESC, id);

ALTER TABLE savor.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_messages_read ON savor.messages FOR SELECT TO savor_library
    USING (account_id = nullif(current_setting('savor.account_id', true), '')::uuid);
CREATE POLICY own_messages_mark ON savor.messages FOR UPDATE TO savor_library
    USING (account_id = nullif(current_setting('savor.account_id', true), '')::uuid)
    WITH CHECK (account_id = nullif(current_setting('savor.account_id', true), '')::uuid);

GRANT SELECT ON savor.messages TO savor_library;
GRANT UPDATE (read_at) ON savor.messages TO savor_library;

INSERT INTO savor.migrations (version) VALUES (6);
COMMIT;
