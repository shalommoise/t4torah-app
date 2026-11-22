#!/usr/bin/env bash
# Prepares a fresh Debian 13 VM for the Time4Torah app. Run ON THE VM as root:
#   sudo BRANCH=master bash setup-server.sh
#
# Safe to rerun. It installs packages, adds swap, hardens MariaDB, creates the
# t4torah system user, clones the repo to /opt/t4torah-app, installs the
# systemd units and turns on the firewall and automatic security updates.
# It does NOT create database users, write .env or start the app: see
# docs/DEPLOY.md steps 4–6.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/shalommoise/t4torah-app.git}"
BRANCH="${BRANCH:-master}"
APP_DIR=/opt/t4torah-app
APP_USER=t4torah
NODE_MAJOR="${NODE_MAJOR:-24}"
INSTALL_CHROMIUM="${INSTALL_CHROMIUM:-no}"   # only for /calendar/export
IAP_RANGE="35.235.240.0/20"

[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)." >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "==> Packages"
apt-get update
apt-get -y full-upgrade
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg git ufw unattended-upgrades apt-listchanges \
  mariadb-server mariadb-client ffmpeg python3
if [ "$INSTALL_CHROMIUM" = "yes" ]; then
  apt-get install -y --no-install-recommends chromium fonts-noto-core
fi

echo "==> Node.js $NODE_MAJOR (NodeSource)"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh
  rm -f /tmp/nodesource_setup.sh
  apt-get install -y nodejs
fi
node -v

echo "==> 2 GB swap (e2-micro has 1 GB RAM)"
if ! swapon --show=NAME --noheadings | grep -qx /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
echo 'vm.swappiness=10' > /etc/sysctl.d/99-t4torah.conf
sysctl --system >/dev/null

echo "==> App user and code"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/t4torah --create-home --shell /usr/sbin/nologin "$APP_USER"
fi
# Code is owned by root, so the running app cannot modify itself.
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
git -C "$APP_DIR" fetch origin
git -C "$APP_DIR" checkout "$BRANCH"
git -C "$APP_DIR" pull --ff-only origin "$BRANCH"
(cd "$APP_DIR" && npm ci --omit=dev)
# The only folder inside the code the app writes to (calendar export).
install -d -o "$APP_USER" -g "$APP_USER" -m 0750 "$APP_DIR/calendar/generated"
install -d -o "$APP_USER" -g "$APP_USER" -m 0750 /var/lib/t4torah/outbox
if [ ! -f "$APP_DIR/.env" ]; then
  install -o root -g "$APP_USER" -m 0640 "$APP_DIR/deploy/env.server.example" "$APP_DIR/.env"
  echo "    Created $APP_DIR/.env from deploy/env.server.example — fill it in (step 5)."
fi
chown root:"$APP_USER" "$APP_DIR/.env"
chmod 0640 "$APP_DIR/.env"

echo "==> MariaDB: localhost only, small memory footprint"
install -m 0644 "$APP_DIR/deploy/mariadb-t4torah.cnf" /etc/mysql/mariadb.conf.d/99-t4torah.cnf
systemctl enable mariadb
systemctl restart mariadb
# Remove anonymous users and the test database (what mysql_secure_installation does).
mariadb <<'SQL'
DELETE FROM mysql.global_priv WHERE User='';
DROP DATABASE IF EXISTS test;
DELETE FROM mysql.db WHERE Db='test' OR Db='test\\_%';
FLUSH PRIVILEGES;
SQL

echo "==> systemd units"
install -m 0644 "$APP_DIR/deploy/systemd/t4torah.service" /etc/systemd/system/t4torah.service
install -m 0644 "$APP_DIR/deploy/systemd/t4torah-backup.service" /etc/systemd/system/t4torah-backup.service
install -m 0644 "$APP_DIR/deploy/systemd/t4torah-backup.timer" /etc/systemd/system/t4torah-backup.timer
install -d -m 0750 /etc/t4torah
if [ ! -f /etc/t4torah/backup.env ]; then
  printf 'BACKUP_BUCKET=\nDATABASE_NAME=time4torah_db\n' > /etc/t4torah/backup.env
  chmod 0640 /etc/t4torah/backup.env
fi
systemctl daemon-reload
systemctl enable t4torah.service   # not started until .env is filled in

echo "==> Logs: cap journal size"
install -d /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' > /etc/systemd/journald.conf.d/t4torah.conf
systemctl restart systemd-journald

echo "==> Firewall: deny all inbound except SSH from Google IAP"
ufw default deny incoming
ufw default allow outgoing
ufw allow from "$IAP_RANGE" to any port 22 proto tcp comment 'IAP SSH'
ufw --force enable

echo "==> Automatic security updates (reboot at 03:15 London if needed)"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
cat > /etc/apt/apt.conf.d/52t4torah-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:15";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF
timedatectl set-timezone Europe/London

cat <<EOF

Server prepared. Next (docs/DEPLOY.md):
  4. create the database and users, import your data
  5. fill in $APP_DIR/.env and /etc/t4torah/backup.env
  6. systemctl start t4torah && journalctl -u t4torah -f
EOF
