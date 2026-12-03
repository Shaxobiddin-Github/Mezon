#!/bin/sh
set -eu
umask 077

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-backup .dump or .dump.age file>"
  exit 1
fi

BACKUP_FILE="$1"
POSTGRES_HOST="${POSTGRES_HOST:-postgres}"
POSTGRES_USER="${POSTGRES_USER:-mezon_admin}"
POSTGRES_DB="${POSTGRES_DB:-mezon_cloud}"
# age private key, needed only for an encrypted (.age) backup. Put it on the server for the restore
# and remove it afterwards.
AGE_IDENTITY_FILE="${BACKUP_AGE_IDENTITY_FILE:-/backup-config/age-key.txt}"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "Error: Backup file '$BACKUP_FILE' does not exist."
  exit 1
fi

PLAIN_NAME="${BACKUP_FILE%.age}"
META_FILE="${PLAIN_NAME%.dump}.meta.json"

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Verifying backup integrity..."

# Verify SHA256 checksum (of the file as stored) if metadata exists
if [ -f "$META_FILE" ]; then
  EXPECTED_SHA=$(grep '"sha256"' "$META_FILE" | head -n1 | sed -E 's/.*"sha256": *"([^"]+)".*/\1/')
  ACTUAL_SHA=$(sha256sum "$BACKUP_FILE" | awk '{print $1}')

  if [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
    echo "FATAL: Checksum mismatch for $BACKUP_FILE!"
    echo "  Expected: $EXPECTED_SHA"
    echo "  Actual  : $ACTUAL_SHA"
    exit 2
  fi
  echo "Checksum verified: $ACTUAL_SHA (matches metadata)"
else
  echo "Warning: Metadata file '$META_FILE' not found. Skipping SHA256 verification."
fi

RESTORE_FILE="$BACKUP_FILE"
TMP_FILE=""
cleanup() {
  if [ -n "$TMP_FILE" ]; then rm -f "$TMP_FILE"; fi
}
trap cleanup EXIT

if [ "$BACKUP_FILE" != "$PLAIN_NAME" ]; then
  if [ ! -f "$AGE_IDENTITY_FILE" ]; then
    echo "FATAL: '$BACKUP_FILE' is encrypted and the age key '$AGE_IDENTITY_FILE' does not exist."
    echo "  Put the private key into deploy/backup-config/age-key.txt and run the restore again."
    exit 4
  fi
  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Decrypting..."
  TMP_FILE=$(mktemp /tmp/mezon-restore.XXXXXX)
  age -d -i "$AGE_IDENTITY_FILE" -o "$TMP_FILE" "$BACKUP_FILE"
  RESTORE_FILE="$TMP_FILE"
fi

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Restoring PostgreSQL database: $POSTGRES_DB from $BACKUP_FILE..."

PGPASSWORD="${MEZON_POSTGRES_ADMIN_PASSWORD}" pg_restore \
  -h "$POSTGRES_HOST" \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  --clean \
  --if-exists \
  --no-owner \
  "$RESTORE_FILE"

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Restore completed successfully."
