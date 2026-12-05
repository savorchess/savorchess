BEGIN;

CREATE TABLE savor.library_revisions (
    owner_id uuid PRIMARY KEY REFERENCES savor.accounts ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision > 0)
);
ALTER TABLE savor.library_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_library_revision ON savor.library_revisions TO savor_library
    USING (owner_id = nullif(current_setting('savor.account_id', true), '')::uuid)
    WITH CHECK (owner_id = nullif(current_setting('savor.account_id', true), '')::uuid);
GRANT SELECT, INSERT ON savor.library_revisions TO savor_library;
GRANT UPDATE (revision) ON savor.library_revisions TO savor_library;

INSERT INTO savor.migrations (version) VALUES (2);
COMMIT;
