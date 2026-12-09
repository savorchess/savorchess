#!/usr/bin/env bash
# One-time (and repeatable) install of the deploy tooling on the kxia2 server.
# Run it as the admin user (deploykxia, which has sudo):
#   bash bootstrap.sh <reviewed-commit-sha> '<public key of the GitHub deploy key>'
# It downloads the two scripts from GitHub at that exact commit and installs them as root.
# It also creates the dedicated deploy user "savordeploy": no password, no general sudo,
# only the right to run /usr/local/sbin/savorchess-deploy. The GitHub deploy key is
# authorized for that user alone, with a forced command. The admin user is not touched.
set -euo pipefail

DEPLOY_USER=savordeploy

sha=${1:?usage: bootstrap.sh <commit-sha> '<ssh-ed25519 public key>'}
pubkey=${2:?usage: bootstrap.sh <commit-sha> '<ssh-ed25519 public key>'}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid commit." >&2; exit 64; }
[[ $pubkey =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [^[:space:]]+)?$ ]] || { echo "Invalid public key." >&2; exit 64; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
base="https://raw.githubusercontent.com/savorchess/savorchess/$sha/deploy/kxia2"
for file in savorchess-deploy savorchess-deploy-entry; do
  curl -fsSL "$base/$file" -o "$work/$file"
  bash -n "$work/$file"
  sha256sum "$work/$file"
done

sudo install -o root -g root -m 0755 "$work/savorchess-deploy" /usr/local/sbin/savorchess-deploy
sudo install -o root -g root -m 0755 "$work/savorchess-deploy-entry" /usr/local/bin/savorchess-deploy-entry

# Dedicated deploy user: locked password, ordinary shell (the forced command needs one).
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  sudo useradd --create-home --shell /bin/bash --comment "SavorChess GitHub deploy" "$DEPLOY_USER"
  sudo passwd -l "$DEPLOY_USER" >/dev/null
  echo "Created user $DEPLOY_USER."
fi

# sudo: this one command, nothing else. Validate before installing.
sudoers_tmp=$work/savorchess-deploy.sudoers
printf '%s ALL=(root) NOPASSWD: /usr/local/sbin/savorchess-deploy\n' "$DEPLOY_USER" > "$sudoers_tmp"
sudo visudo -cf "$sudoers_tmp" >/dev/null
sudo install -o root -g root -m 0440 "$sudoers_tmp" /etc/sudoers.d/savorchess-deploy

# sshd: allow the user to log in (AllowUsers is a closed list on this server).
if ! sudo sshd -T -C user="$DEPLOY_USER",host=localhost,addr=127.0.0.1 2>/dev/null | grep -q "^allowusers .*\b$DEPLOY_USER\b"; then
  dropin=/etc/ssh/sshd_config.d/20-savordeploy.conf
  printf 'AllowUsers %s\n' "$DEPLOY_USER" | sudo tee "$dropin" >/dev/null
  if ! sudo sshd -t; then sudo rm -f "$dropin"; echo "sshd rejected the change; reverted." >&2; exit 1; fi
  sudo systemctl reload ssh
  echo "sshd now allows $DEPLOY_USER (kept the existing AllowUsers)."
fi
sudo sshd -T -C user="$DEPLOY_USER",host=localhost,addr=127.0.0.1 2>/dev/null | grep -q "^allowusers .*\b$DEPLOY_USER\b" \
  || { echo "sshd still does not allow $DEPLOY_USER." >&2; exit 1; }

# The GitHub deploy key, restricted to the forced command, for this user only.
key_type=${pubkey%% *}
key_blob=$(cut -d' ' -f2 <<<"$pubkey")
keyline="restrict,command=\"/usr/local/bin/savorchess-deploy-entry\" $key_type $key_blob savorchess-github-deploy"
ssh_dir=$(getent passwd "$DEPLOY_USER" | cut -d: -f6)/.ssh
authorized=$ssh_dir/authorized_keys
sudo install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 0700 "$ssh_dir"
sudo touch "$authorized"
sudo chown "$DEPLOY_USER:$DEPLOY_USER" "$authorized"
sudo chmod 0600 "$authorized"
if sudo grep -qF "$key_blob" "$authorized"; then
  echo "Key already authorized for $DEPLOY_USER; leaving authorized_keys as it is."
else
  printf '%s\n' "$keyline" | sudo tee -a "$authorized" >/dev/null
  echo "Deploy key authorized for $DEPLOY_USER with a forced command."
fi
echo "Installed. Current state:"
sudo /usr/local/sbin/savorchess-deploy --status
