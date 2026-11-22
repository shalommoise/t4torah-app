#!/usr/bin/env bash
# Deploys the latest code. Run ON THE VM as root:
#   sudo bash /opt/t4torah-app/deploy/update.sh            # current branch
#   sudo BRANCH=master bash /opt/t4torah-app/deploy/update.sh
# Avoid running it around 21:00 or 04:30 London, when the scheduler sends.
set -euo pipefail

APP_DIR=/opt/t4torah-app
cd "$APP_DIR"
BRANCH="${BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"

BEFORE="$(git rev-parse --short HEAD)"
git fetch origin
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"
AFTER="$(git rev-parse --short HEAD)"

npm ci --omit=dev

# Pick up any changes to the unit files.
for unit in t4torah.service t4torah-backup.service t4torah-backup.timer; do
  install -m 0644 "deploy/systemd/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl restart t4torah

echo "Deployed $BRANCH: $BEFORE -> $AFTER"
if [ -n "$(ls db/migrations 2>/dev/null)" ]; then
  echo "Check db/migrations for new files and apply any new ones by hand (docs/DEPLOY.md, step 4)."
fi
sleep 3
systemctl --no-pager --lines=15 status t4torah
