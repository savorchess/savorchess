# Deploying to the server

Development happens in this repository, changes reach `main` through a pull request, and a version tag deploys `main` to the server.

## Releasing

1. Merge the pull request after the `Verify and package application` check passes.
2. Tag the merged commit and push the tag: `git tag vX.Y.Z origin/main && git push origin vX.Y.Z`. Tags matching `v*` cannot be moved or deleted.
3. The **Deploy to kxia2** workflow checks that the tag is on `main` and that CI passed for that commit, then waits for approval in the `production` environment.
4. After approval it connects over SSH and runs the server script, which fetches the tag from GitHub, compares the commit with the one the workflow verified, runs `npm ci --ignore-scripts` and `npm run build`, restarts the service, and checks the site. If a check fails, it returns to the previous commit by itself.

To roll back, run **Deploy to kxia2** manually from the Actions tab and give an older tag.

The script refuses to deploy when database migrations differ between the running version and the new one. Apply those by hand first (see [server/db/README.md](../server/db/README.md)).

## What runs on the server

| File | Installed as | Role |
|---|---|---|
| `kxia2/savorchess-deploy` | `/usr/local/sbin/savorchess-deploy` (root) | Fetch, build, restart, check, roll back. Log in `/var/log/savorchess-deploy.log`. |
| `kxia2/savorchess-deploy-entry` | `/usr/local/bin/savorchess-deploy-entry` | Forced command of the deploy key. Accepts only `deploy vX.Y.Z <sha>` and `status`. |

The deploy runs as its own user, `savordeploy`: no password, no general `sudo`, only the right to run `/usr/local/sbin/savorchess-deploy` as root (`/etc/sudoers.d/savorchess-deploy`). The admin user (`deploykxia`) is for people and is not used by GitHub. Dependencies are installed with `--ignore-scripts`, so no install script from a third-party package runs as root.

The deploy key is an ed25519 key whose public half sits in the deploy user's `authorized_keys` with `restrict,command="/usr/local/bin/savorchess-deploy-entry"`. It cannot open a shell, forward ports, or run anything else.

## GitHub settings

- Environment `production`: required reviewer, and deployments only from `v*` tags.
- Environment secret `DEPLOY_SSH_KEY`: the private half of the deploy key.
- Environment variables: `DEPLOY_HOST`, `DEPLOY_USER`, and `DEPLOY_HOST_KEY` (the server's `ssh-ed25519` host key line, so the runner never trusts an unknown host).

## Installing or updating the server scripts

The scripts live outside the repository checkout on purpose, so a change to them needs a deliberate install. Run this as the deploy user on the server, using the commit that was reviewed:

```sh
curl -fsSL https://raw.githubusercontent.com/savorchess/savorchess/<commit>/deploy/kxia2/bootstrap.sh -o bootstrap.sh
bash bootstrap.sh <commit> '<ssh-ed25519 public key of the deploy key>'
```

It downloads the two scripts from GitHub at that commit, checks their syntax, installs them, and authorizes the key. Running it again is safe.

## Rotating the deploy key

1. Generate a new key: `ssh-keygen -t ed25519 -N '' -C savorchess-github-deploy -f new_key`.
2. As the admin user on the server, run `bootstrap.sh <commit> "$(cat new_key.pub)"`: it adds the new key to `savordeploy` next to the old one.
3. Prove it from a shell: `ssh -i new_key savordeploy@<host> status` must print the running version.
4. Replace the `DEPLOY_SSH_KEY` secret of the `production` environment with the content of `new_key`, then run **Deploy to kxia2** manually with the running tag (it only checks health).
5. Remove the old line from `~savordeploy/.ssh/authorized_keys`, and shred `new_key`.

Rotate at least once a year, and right away if the key may have leaked.
