BEGIN;

-- When the person answered the "link your other sign-in" step (null = not answered yet).
ALTER TABLE savor.accounts ADD COLUMN link_prompt_answered_at timestamptz;

-- A pending sign-in may be a normal login or a request to add a sign-in method to an existing account.
ALTER TABLE savor.oauth_logins
    ADD COLUMN purpose text NOT NULL DEFAULT 'login'
        CHECK (purpose IN ('login', 'link-onboarding', 'link-portal')),
    ADD COLUMN account_id uuid REFERENCES savor.accounts ON DELETE CASCADE,
    ADD CONSTRAINT oauth_logins_link_account CHECK ((purpose = 'login') = (account_id IS NULL));

INSERT INTO savor.migrations (version) VALUES (3);
COMMIT;
