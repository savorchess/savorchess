# SavorChess

SavorChess is a web portal for studying chess games with PGN, Guess the Move, and Sorcerer's Moves, based on Bronstein's method. Studies are stored in PostgreSQL and can be exported as PGN. The portal and landing page are available in Portuguese and English.

## Run the portal locally

Use Node.js 22, npm, and the PostgreSQL 18 tools (`psql`, `initdb`, and `pg_ctl`). From the repository root, run:

```sh
npm ci
npm run build
bash scripts/start-local-portal.sh
```

Open `http://127.0.0.1:4173/landing/`. The script creates a dedicated test database and applies the migrations. To use an existing PostgreSQL instance or deploy the portal over HTTPS, follow the manual setup instructions. [Portal setup](server/db/README.md)

## Build and deployment

GitHub Actions builds the application, checks the portal and PGN round trip, and runs the PostgreSQL isolation checks. Successful builds of `main` publish a delivery package with a SHA-256 checksum. Pushing a version tag (`vX.Y.Z`) on `main` deploys that commit to the server after an approval in the `production` environment, and running the deploy workflow with an older tag rolls back. Deployments run on Node.js and PostgreSQL. [CI workflow](.github/workflows/web.yml) · [Deploy workflow](.github/workflows/deploy.yml) · [Deploy setup](deploy/README.md) · [HTTPS staging](server/db/README.md#https-staging)

## Project credits

- **Project author** — Adriano (AkDev64).
- **Development contributions** — GPT (OpenAI), including work through Codex, and Claude (Anthropic).

## License

SavorChess is licensed under [GPL-3.0-or-later](LICENSE). See the [third-party notices](THIRD-PARTY-NOTICES.md) for bundled components and assets.
