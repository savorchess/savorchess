BEGIN;

CREATE SCHEMA savor;
REVOKE ALL ON SCHEMA savor FROM PUBLIC;

-- Group roles. Grant each role to its corresponding service login.
CREATE ROLE savor_auth NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE savor_library NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA savor TO savor_auth, savor_library;

CREATE TABLE savor.migrations (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE savor.accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE savor.identities (
    provider text NOT NULL,
    subject text NOT NULL CHECK (subject <> ''),
    account_id uuid NOT NULL REFERENCES savor.accounts ON DELETE CASCADE,
    PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_account ON savor.identities (account_id);

CREATE TABLE savor.sessions (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    account_id uuid NOT NULL REFERENCES savor.accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON savor.sessions (expires_at);
CREATE INDEX sessions_account ON savor.sessions (account_id);

CREATE TABLE savor.oauth_logins (
    id_hash bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32),
    state text NOT NULL,
    verifier text NOT NULL,
    callback text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX oauth_logins_expiry ON savor.oauth_logins (expires_at);

CREATE TABLE savor.studies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES savor.accounts ON DELETE CASCADE,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX studies_library ON savor.studies (owner_id, created_at, id);

CREATE TABLE savor.chapters (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    study_id uuid NOT NULL REFERENCES savor.studies ON DELETE CASCADE,
    ordinal smallint NOT NULL CHECK (ordinal BETWEEN 1 AND 64),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    pgn text NOT NULL CHECK (btrim(pgn) <> ''),
    progress jsonb NOT NULL CHECK (jsonb_typeof(progress) = 'object'),
    format_version integer NOT NULL DEFAULT 1 CHECK (format_version > 0),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (study_id, ordinal) DEFERRABLE INITIALLY IMMEDIATE
);

ALTER TABLE savor.studies ENABLE ROW LEVEL SECURITY;
ALTER TABLE savor.chapters ENABLE ROW LEVEL SECURITY;

-- The server sets savor.account_id locally within the transaction after validating the session.
CREATE POLICY own_studies ON savor.studies TO savor_library
    USING (owner_id = nullif(current_setting('savor.account_id', true), '')::uuid)
    WITH CHECK (owner_id = nullif(current_setting('savor.account_id', true), '')::uuid);
CREATE POLICY own_chapters ON savor.chapters TO savor_library
    USING (EXISTS (SELECT 1 FROM savor.studies s WHERE s.id = study_id))
    WITH CHECK (EXISTS (SELECT 1 FROM savor.studies s WHERE s.id = study_id));

GRANT SELECT, INSERT, UPDATE ON savor.accounts TO savor_auth;
GRANT SELECT, INSERT ON savor.identities TO savor_auth;
GRANT SELECT, INSERT, DELETE ON savor.sessions, savor.oauth_logins TO savor_auth;
GRANT SELECT, INSERT, DELETE ON savor.studies, savor.chapters TO savor_library;
GRANT UPDATE (name) ON savor.studies TO savor_library;
GRANT UPDATE (ordinal, name, pgn, progress, format_version, revision, updated_at)
    ON savor.chapters TO savor_library;

INSERT INTO savor.migrations (version) VALUES (1);
COMMIT;
