# Portal PostgreSQL setup

For a new staging database, apply the migrations with a role authorized to create tables and group roles. If migration 001 is already applied, apply only migration 002.

```sh
psql -X --set=ON_ERROR_STOP=1 --dbname=savorchess_dev --file=server/db/migrations/001-library.sql
psql -X --set=ON_ERROR_STOP=1 --dbname=savorchess_dev --file=server/db/migrations/002-library-revision.sql
psql -X --set=ON_ERROR_STOP=1 --dbname=savorchess_dev --file=server/db/check-isolation.sql
```

Configure two connections for the portal, preferably through the service's secret manager.

| Variable | Purpose |
|---|---|
| `SAVORCHESS_AUTH_DATABASE_URL` | PostgreSQL login that inherits `savor_auth`. |
| `SAVORCHESS_LIBRARY_DATABASE_URL` | PostgreSQL login that inherits `savor_library`. |
| `SAVORCHESS_ORIGIN` | HTTPS origin with the same host forwarded by the proxy. |
| `SAVORCHESS_GOOGLE_CLIENT_ID` | Optional. Google OAuth client ID. Google sign-in stays hidden unless both Google variables are set. |
| `SAVORCHESS_GOOGLE_CLIENT_SECRET` | Optional. Google OAuth client secret. Keep it only in the server environment file. |

Both logins use the same database and are separate from the table owner. The library login must run with row-level security (RLS) active and have neither superuser privileges nor RLS bypass. The portal sets `savor.account_id` for each transaction, based on the authenticated session. The SQL check creates two test accounts, switches identities on the same connection, and rolls back. Run it with PostgreSQL in normal mode.

The portal verifies roles, cross-role permissions, and RLS using its own connections before accepting requests. Use the application logins in staging as well.

## Local staging

With PostgreSQL installed locally, build the frontend with `npm run build` and run `bash scripts/start-local-portal.sh`. The script creates and reuses a test database under `interno/portal-local/`, which Git ignores. It applies the migrations, checks isolation, and starts the portal. PostgreSQL listens only on a socket in a private directory. Open `http://127.0.0.1:4173/landing/`.

To repeat a first-login test, stop the running portal and point the launcher at a fresh directory inside the project, for example `SAVORCHESS_LOCAL_DB_DIR=interno/portal-primeiro-login bash scripts/start-local-portal.sh`. The default test library is preserved. Reusing a directory reopens its existing accounts and studies. PostgreSQL can be stopped with `pg_ctl -D interno/portal-local/data -m fast -w stop`, using the data directory for the instance you started.

After sign-in the portal sends everyone to `/presente/`. An account whose library has no chapters chooses a language and receives the welcome gift: a 25-chapter study with three tutorials and one game from each world champion, opened at the first chapter. An account that already has chapters goes straight to `/portal/`, and a signed-out visitor returns to the landing page. The same gift flow runs in local staging and in production, with no extra configuration or migration.

### Manual setup

With PostgreSQL running locally, create a test database if needed and apply the migrations above. If the installation uses the `postgres` system administrator, run `createdb` and `psql` with `sudo -u postgres`. If that user cannot read the project directory, pass each SQL file on standard input with shell redirection.

In an administrative `psql` session, create the logins after applying the migrations. Reuse the logins if they already exist.

```sql
CREATE ROLE savor_auth_dev LOGIN IN ROLE savor_auth;
CREATE ROLE savor_library_dev LOGIN IN ROLE savor_library;
\password savor_auth_dev
\password savor_library_dev
```

From the project directory, configure the two URLs and start the portal. At the prompts, use `postgresql://savor_auth_dev:PASSWORD@127.0.0.1:5432/savorchess_dev` and `postgresql://savor_library_dev:PASSWORD@127.0.0.1:5432/savorchess_dev`, respectively. Percent-encode reserved characters in each password.

```sh
read -rsp 'Authentication PostgreSQL URL: ' SAVORCHESS_AUTH_DATABASE_URL; printf '\n'
read -rsp 'Library PostgreSQL URL: ' SAVORCHESS_LIBRARY_DATABASE_URL; printf '\n'
export SAVORCHESS_AUTH_DATABASE_URL SAVORCHESS_LIBRARY_DATABASE_URL
npm run build
SAVORCHESS_LOCAL_TEST=1 npm run start:portal
```

Open `http://127.0.0.1:4173/landing/`. This mode allows HTTP over loopback and uses a real PostgreSQL database. Lichess also provides an example of local OAuth. [Lichess OAuth example](https://github.com/lichess-org/api-demo#run-it-on-your-machine)

## Local load testing

From the project root, with dependencies installed and PostgreSQL tools available, run:

```sh
bash scripts/start-local-portal.sh --quick-load-test
```

The quick profile seeds 1,000 test accounts and sessions, 5,000 studies, and 100,000 chapters of about 1 KiB. After warmup it offers 300 API operations per second for 60 seconds. Operations are split into 20% catalog reads, 60% chapter reads, and 20% chapter saves. The test portal listens on local port 4184 and uses a dedicated PostgreSQL cluster over a private socket. The benchmark calls the API directly and requires neither the frontend build nor a Lichess login.

Run `bash scripts/start-local-portal.sh --full-load-test` for the full profile. It seeds 10,000 accounts, 1,000 active sessions, 50,000 studies, and 1 million chapters of about 20 KiB. It offers 300 operations per second for 60 minutes and reports progress every minute. Reserve at least 40 GiB of free space on the project volume. The script stops the cluster on normal exit and retains data under `.carga/`, the existing load-test directory. It prints the run directory at startup.

The report includes completed and dropped operations, failures by status, p95 latency by route, and `EXPLAIN (ANALYZE, BUFFERS)` plans for representative queries under the library role. Use the plans to review index use and pages accessed. The targets are p95 latency of 300 ms for reads and 500 ms for saves, with fewer than 0.5% failed or dropped operations. The traffic generator, portal, and database share the local machine. Proxy and HTTPS performance, concurrent catalog changes, imports, and recovery still need staging measurements.

In the first quick run on a development laptop, the API completed 18,000 operations in 60 seconds, with no failures or drops. The p95 was 5.6 ms for catalog reads, 3.9 ms for chapter reads, and 6.3 ms for saves. The run used 1,000 authenticated sessions.

On November 29, 2026, the full profile also met the error and latency targets on the development laptop. PostgreSQL shut down normally. The exact metrics from the final JSON report are still pending. Repeat the benchmark on representative infrastructure before expanding the pilot.

## HTTPS staging

Install dependencies with `npm ci`, build the frontend with `npm run build`, and run `npm run start:portal` behind the HTTPS proxy. For local study, use `npm run dev`.

The Nginx example rate-limits OAuth by IP and route, limits request body size, and omits the callback query string from access logs. Set the host, certificate, and port for the deployment. If another proxy sits in front of Nginx, configure real IP handling only for that proxy's trusted addresses. [Nginx example](../../docs/nginx-savorchess.conf.example)

Initial limits are 128 studies, 1,024 chapters, and 64 MiB of PGN per account, with up to 64 chapters per study and 2 MiB per PGN. The process allows one active write per account and eight in total. Validate these limits under the full load profile.

1. Sign in with a Lichess account, create a study, import a game, add a move note, and wait for the library to report that it has been saved.
2. In a separate browser profile, sign in with the same account and verify that the game, note, and progress are present. To check isolation between users, test the API with two test identities using PostgreSQL and a simulated OAuth provider. The SQL check above independently exercises the row-level policies.
3. Edit the same chapter in two profiles, then save the first edit. The second should show a conflict and allow the draft PGN to be downloaded. In a separate test, disconnect during an edit, reconnect, and confirm that the change is saved.
4. Restart the portal during a pending login and again during an active session. Confirm that the callback can be used only once and that signing out invalidates the session.
5. Open the same study in two tabs. Save a chapter edit in the first, then try to delete that chapter or its study from the second using the stale view. The portal should report a conflict and retain the saved edit.
6. Confirm that a client exceeding the OAuth rate limit receives HTTP 429 while a client from a second IP can still sign in. Review the proxy logs using the production format.

The command `node --experimental-strip-types scripts/verify-portal-library.mjs` exercises the client, routes, and network failures with simulated OAuth and storage.

For an integrated PostgreSQL check, start local staging with `SAVORCHESS_LOCAL_DB_DIR` pointing to a dedicated temporary directory created with `mktemp -d /tmp/savorchess-staging.XXXXXX`. With the portal running, execute `node scripts/verify-postgres-isolation.mjs /tmp/savorchess-staging.XXXXXX` in another terminal, substituting the actual directory. The check invokes the API handlers in process, persists test sessions in PostgreSQL, and constrains the library pool to a single connection. It removes its test accounts and studies when it finishes.

## Messages to users (migration 006)

The app stores no e-mail address, so notices reach people through an inbox inside the portal (bell in the top bar, with the unread count). Only the administrator creates messages, as the database owner; the portal can only read an account's own messages and mark them read.

Send one message (title up to 120 characters, body up to 2,000):

```sql
INSERT INTO savor.messages (account_id, title, body)
SELECT id, 'Title', 'Body of the message.' FROM savor.accounts WHERE display_name = 'AccountName';
```

Send the same notice to every account:

```sql
INSERT INTO savor.messages (account_id, title, body)
SELECT id, 'Title', 'Body of the message.' FROM savor.accounts;
```

Run it with `sudo -n -u postgres psql -p 5433 -d savorchess` on the server. Messages are deleted together with the account. Users cannot reply in this version.
