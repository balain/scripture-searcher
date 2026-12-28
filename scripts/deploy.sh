#!/bin/bash
# Installed outside the checkout so switching versions cannot change a running deploy.
set -euo pipefail
cd "$HOME/www"
exec 9>"$HOME/.reader-deploy.lock"
flock -n 9 || exit 0
export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=10'
git fetch -q --tags origin refs/heads/main:refs/remotes/origin/main refs/heads/production:refs/remotes/origin/production
old=$(git rev-parse HEAD)
target=$(git rev-parse origin/production)
failed="$HOME/.reader-deploy-failed"
if [[ "$old" == "$target" || "$(cat "$failed" 2>/dev/null || true)" == "$target" ]]; then exit 0; fi
git merge-base --is-ancestor "$old" "$target"
git merge-base --is-ancestor "$target" origin/main
git diff --quiet HEAD --
version=$(git show "$target:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).version')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$(git rev-parse "refs/tags/v$version^{commit}")" == "$target" ]]
echo "$(date -u) Deploying v$version ($target) from $old"
git checkout --quiet --detach "$target"
if sudo -n systemctl restart myapp; then
  for attempt in {1..30}; do
    if html=$(curl -fs --max-time 3 http://127.0.0.1:3000/) &&
       [[ $(grep -Fc "data-app-version>v$version</small>" <<<"$html") -eq 2 ]]; then
      echo "$(date -u) Healthy v$version"
      exit 0
    fi
    sleep 2
  done
fi
echo "$target" > "$failed"
echo "$(date -u) Health check failed. Restoring $old" >&2
git checkout --quiet --detach "$old"
sudo -n systemctl restart myapp
exit 1
