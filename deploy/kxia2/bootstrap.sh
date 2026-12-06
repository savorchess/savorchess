#!/usr/bin/env bash
# One-time (and repeatable) install of the deploy tooling on the kxia2 server.
# Run it as the deploykxia user:
#   bash bootstrap.sh <reviewed-commit-sha> '<public key of the GitHub deploy key>'
# It downloads the two scripts from GitHub at that exact commit, installs them as root,
# and authorizes the key with a forced command. Nothing else on the server changes.
set -euo pipefail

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

key_type=${pubkey%% *}
key_blob=$(cut -d' ' -f2 <<<"$pubkey")
keyline="restrict,command=\"/usr/local/bin/savorchess-deploy-entry\" $key_type $key_blob savorchess-github-deploy"
authorized=$HOME/.ssh/authorized_keys
if grep -qF "$key_blob" "$authorized"; then
  echo "Key already authorized; leaving authorized_keys as it is."
else
  printf '%s\n' "$keyline" >> "$authorized"
  echo "Deploy key authorized with a forced command."
fi
echo "Installed. Current state:"
sudo /usr/local/sbin/savorchess-deploy --status
