-- Transactional check for a development database with migrations 001 and 002.
BEGIN;

INSERT INTO savor.accounts (id, display_name) VALUES
    ('aaaa0000-0000-4000-8000-000000000001', 'Test account A'),
    ('bbbb0000-0000-4000-8000-000000000002', 'Test account B');

SET LOCAL ROLE savor_library;
SET LOCAL savor.account_id = 'aaaa0000-0000-4000-8000-000000000001';

INSERT INTO savor.studies (id, owner_id, name) VALUES
    ('aaaa0000-0000-4000-8000-000000000010', 'aaaa0000-0000-4000-8000-000000000001', 'Study A');
INSERT INTO savor.library_revisions VALUES ('aaaa0000-0000-4000-8000-000000000001', 1);
INSERT INTO savor.chapters (study_id, ordinal, name, pgn, progress)
    SELECT 'aaaa0000-0000-4000-8000-000000000010', n, 'Chapter ' || n, '*', '{}'::jsonb
    FROM generate_series(1, 64) n;

DO $$
BEGIN
    IF (SELECT count(*) FROM savor.chapters) <> 64 THEN
        RAISE EXCEPTION 'Account A should see its 64 chapters';
    END IF;
    BEGIN
        INSERT INTO savor.chapters (study_id, ordinal, name, pgn, progress)
        VALUES ('aaaa0000-0000-4000-8000-000000000010', 65, 'Out of range', '*', '{}');
        RAISE EXCEPTION 'Position 65 was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO savor.chapters (study_id, ordinal, name, pgn, progress)
        VALUES ('aaaa0000-0000-4000-8000-000000000010', 64, 'Duplicate', '*', '{}');
        RAISE EXCEPTION 'Two chapters used the same position';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
END
$$;

SET LOCAL savor.account_id = 'bbbb0000-0000-4000-8000-000000000002';

DO $$
BEGIN
    IF NOT row_security_active('savor.studies') OR NOT row_security_active('savor.chapters')
       OR NOT row_security_active('savor.library_revisions') THEN
        RAISE EXCEPTION 'The check requires PostgreSQL in normal mode with RLS active for savor_library';
    END IF;
    IF EXISTS (SELECT FROM savor.studies) OR EXISTS (SELECT FROM savor.chapters)
       OR EXISTS (SELECT FROM savor.library_revisions) THEN
        RAISE EXCEPTION 'Another account read account A''s library';
    END IF;
    UPDATE savor.chapters SET pgn = '1. e4 *';
    IF FOUND THEN RAISE EXCEPTION 'Another account updated a chapter'; END IF;
    UPDATE savor.library_revisions SET revision = 2;
    IF FOUND THEN RAISE EXCEPTION 'Another account updated the library revision'; END IF;
    DELETE FROM savor.studies;
    IF FOUND THEN RAISE EXCEPTION 'Another account deleted a study'; END IF;
    BEGIN
        INSERT INTO savor.chapters (study_id, ordinal, name, pgn, progress)
        VALUES ('aaaa0000-0000-4000-8000-000000000010', 1, 'Cross-account chapter', '*', '{}');
        RAISE EXCEPTION 'Another account inserted a chapter in study A';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END
$$;

ROLLBACK;
