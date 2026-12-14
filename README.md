# SavorChess

SavorChess is a web portal for studying chess games with PGN, Guess the Move, and Sorcerer's Moves, based on Bronstein's method. Studies are stored in PostgreSQL and can be exported as PGN. The portal and landing page are available in Portuguese and English.

## Run the portal locally

Requirements: Node.js 22, npm, and the PostgreSQL 18 tools (`psql`, `initdb`, and `pg_ctl`). The local test uses about 1 GB of RAM and a few hundred MB of disk; `npm ci` and the build take a few minutes on a small machine.

| System | Install PostgreSQL 18 |
|---|---|
| Ubuntu / Debian | `sudo apt-get install -y postgresql-18`, then `export PATH=/usr/lib/postgresql/18/bin:$PATH` (`initdb` and `pg_ctl` are not on the default `PATH`) |
| Fedora | `sudo dnf install -y postgresql-server` (the three tools are already on the `PATH`; no need to initialize or start the system service) |

The Ubuntu/Debian package also starts a system PostgreSQL service on port 5432. It does not interfere: the script uses its own cluster on port 55432, through a Unix socket in a private directory.

From the repository root, run:

```sh
npm ci
npm run build
bash scripts/start-local-portal.sh
```

Open `http://127.0.0.1:4173/landing/`. The script creates a dedicated test database and applies the migrations. To use an existing PostgreSQL instance or deploy the portal over HTTPS, follow the manual setup instructions. [Portal setup](server/db/README.md)

The portal listens only on `127.0.0.1`. To open it from another computer (for example, when it runs in a virtual machine), forward the same port over SSH: `ssh -L 4173:127.0.0.1:4173 user@host`. Keep local port 4173: the Lichess OAuth client id includes the port, so another local port can break the login return.

To test without Lichess or Google, create a throwaway local account (the script only touches the disposable local database):

```bash
scripts/conta-de-teste.sh criar [Name]   # prints a line to paste in the browser console
scripts/conta-de-teste.sh listar
scripts/conta-de-teste.sh apagar [Name]
```

If Firefox shows "Secure Connection Failed", the portal is not at fault: it speaks plain `http://` locally. Type `http://127.0.0.1:4173/landing/` in full, or use a private window, because the browser may be completing the address as `https://`.

## Build and deployment

GitHub Actions builds the application, checks the portal and PGN round trip, and runs the PostgreSQL isolation checks. Successful builds of `main` publish a delivery package with a SHA-256 checksum. Pushing a version tag (`vX.Y.Z`) on `main` deploys that commit to the server after an approval in the `production` environment, and running the deploy workflow with an older tag rolls back. Deployments run on Node.js and PostgreSQL. [CI workflow](.github/workflows/web.yml) · [Deploy workflow](.github/workflows/deploy.yml) · [Deploy setup](deploy/README.md) · [HTTPS staging](server/db/README.md#https-staging)

## Project credits

- **Project author** — Adriano (AkDev64).
- **Development contributions** — GPT (OpenAI), including work through Codex, and Claude (Anthropic).

## License

SavorChess is licensed under [GPL-3.0-or-later](LICENSE). See the [third-party notices](THIRD-PARTY-NOTICES.md) for bundled components and assets.
