#!/usr/bin/env bash
# Dumps the database and uploads it to the private backup bucket. Run by
# t4torah-backup.service as root (MariaDB root login uses the unix socket, so
# no password is stored anywhere).
#
# Uploads with the VM's own service account via the metadata server. That
# account has only roles/storage.objectCreator on the bucket: it can add new
# backups but not read, overwrite or delete old ones. The bucket's lifecycle
# rule deletes backups after 30 days.
set -euo pipefail

BUCKET="${BACKUP_BUCKET:?Set BACKUP_BUCKET in /etc/t4torah/backup.env}"
DB="${DATABASE_NAME:-time4torah_db}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
NAME="${DB}-${STAMP}.sql.gz"
FILE="$WORK/$NAME"

mariadb-dump --single-transaction --routines --triggers --events "$DB" | gzip -9 > "$FILE"

SIZE="$(stat -c %s "$FILE")"
if [ "$SIZE" -lt 1024 ]; then
  echo "Backup looks empty ($SIZE bytes); not uploading." >&2
  exit 1
fi

TOKEN="$(curl -fsS -H 'Metadata-Flavor: Google' \
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')"

curl -fsS -X POST \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/gzip' \
  --data-binary @"$FILE" \
  "https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=mysql/${NAME}" \
  >/dev/null

echo "Uploaded gs://${BUCKET}/mysql/${NAME} (${SIZE} bytes)"
