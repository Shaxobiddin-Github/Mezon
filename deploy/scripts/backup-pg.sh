#!/bin/sh
# Daily backup (deploy/BACKUP-RESTORE.md): the cloud PostgreSQL database and every cloud kassa
# (SQLite) mounted under KASSA_DATA_ROOT. Optional: encryption with age, a copy to another place
# with rclone. Runs in the compose `backup` service.
set -eu
# Dumps hold customers' phone numbers: nobody but the owner of the directory may read them.
umask 077

BACKUP_DIR="${BACKUP_DIR:-/backups}"
POSTGRES_HOST="${POSTGRES_HOST:-postgres}"
POSTGRES_USER="${POSTGRES_USER:-mezon_admin}"
POSTGRES_DB="${POSTGRES_DB:-mezon_cloud}"
RETENTION_DAYS="${RETENTION_DAYS:-29}"
# age public key (age1...). The private key is NOT on this server, so a stolen dump is unreadable.
AGE_RECIPIENT="${BACKUP_AGE_RECIPIENT:-}"
# rclone destination, e.g. "offsite:guzar-backups" (remote "offsite" from rclone.conf).
RCLONE_REMOTE="${BACKUP_RCLONE_REMOTE:-}"
# One directory per cloud kassa, each with its hub.db (docker-compose.kassa.yml mounts them).
KASSA_DATA_ROOT="${KASSA_DATA_ROOT:-/kassa-data}"

log() {
  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] $*"
}

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

TIMESTAMP=$(date -u +"%Y%m%d_%H%M%SZ")

if [ -z "$AGE_RECIPIENT" ]; then
  log "WARNING: BACKUP_AGE_RECIPIENT is empty, backups are NOT encrypted."
fi

# seal <plain file> <base name without extension> <source label>
# Encrypts the file when a recipient is set, then writes <base>.meta.json with the checksum of the
# file as it is stored.
seal() {
  plain="$1"
  base="$2"
  source_label="$3"
  stored="$plain"
  encrypted=false
  if [ -n "$AGE_RECIPIENT" ]; then
    age -r "$AGE_RECIPIENT" -o "${plain}.age.partial" "$plain"
    mv "${plain}.age.partial" "${plain}.age"
    rm -f "$plain"
    stored="${plain}.age"
    encrypted=true
  fi
  sha256=$(sha256sum "$stored" | awk '{print $1}')
  size=$(wc -c <"$stored" | tr -d ' ')
  cat <<EOF >"${base}.meta.json"
{
  "backupFile": "$(basename "$stored")",
  "database": "$source_label",
  "timestamp": "$TIMESTAMP",
  "encrypted": $encrypted,
  "sha256": "$sha256",
  "sizeBytes": $size
}
EOF
  log "Saved $(basename "$stored") ($size bytes, SHA256 $sha256)"
}

# --- PostgreSQL ---------------------------------------------------------------------------------
PG_BASE="${BACKUP_DIR}/mezon_cloud_${TIMESTAMP}"
log "Starting PostgreSQL backup: ${PG_BASE}.dump"
# Custom compressed format (-Fc). Written under a temporary name: a dump that stopped half way is
# never taken for a good one.
PGPASSWORD="${MEZON_POSTGRES_ADMIN_PASSWORD}" pg_dump \
  -h "$POSTGRES_HOST" \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  -Fc \
  -f "${PG_BASE}.dump.partial"
mv "${PG_BASE}.dump.partial" "${PG_BASE}.dump"
seal "${PG_BASE}.dump" "$PG_BASE" "$POSTGRES_DB"

# --- Cloud kassas (SQLite) ----------------------------------------------------------------------
# sqlite3 .backup copies a consistent snapshot while the kassa keeps working (plain `cp` of a live
# database can produce a broken file).
if [ -d "$KASSA_DATA_ROOT" ]; then
  for dir in "$KASSA_DATA_ROOT"/*/; do
    db="${dir}hub.db"
    [ -f "$db" ] || continue
    name=$(basename "$dir")
    KASSA_BASE="${BACKUP_DIR}/kassa_${name}_${TIMESTAMP}"
    log "Starting kassa backup: $name"
    sqlite3 "$db" ".timeout 30000" ".backup '${KASSA_BASE}.sqlite.partial'"
    check=$(sqlite3 "${KASSA_BASE}.sqlite.partial" "PRAGMA integrity_check;")
    if [ "$check" != "ok" ]; then
      log "FATAL: kassa $name backup failed the integrity check: $check"
      rm -f "${KASSA_BASE}.sqlite.partial"
      exit 3
    fi
    mv "${KASSA_BASE}.sqlite.partial" "${KASSA_BASE}.sqlite"
    seal "${KASSA_BASE}.sqlite" "$KASSA_BASE" "kassa:$name"
  done
fi

# --- Cleanup ------------------------------------------------------------------------------------
log "Cleaning up backups older than $RETENTION_DAYS days..."
find "$BACKUP_DIR" -type f \
  \( -name "*.dump" -o -name "*.dump.age" -o -name "*.sqlite" -o -name "*.sqlite.age" \
  -o -name "*.meta.json" -o -name "*.partial" \) \
  -mtime +"$RETENTION_DAYS" -exec rm -f {} +

# --- Copy to another place ----------------------------------------------------------------------
# `copy` never deletes at the destination: an emptied local directory cannot wipe the other copy.
# Old files there are removed by age with the same retention.
#
# Only encrypted files leave this server. The dumps hold customers' phone numbers, and the backup
# directory may also hold older unencrypted dumps or logs: none of that is sent to somebody else's
# storage. Without a recipient nothing is copied and the run fails, so the gap is noticed.
if [ -n "$RCLONE_REMOTE" ] && [ -z "$AGE_RECIPIENT" ]; then
  log "ERROR: BACKUP_RCLONE_REMOTE is set but BACKUP_AGE_RECIPIENT is empty."
  log "ERROR: the backup is saved on this server, but NOT copied to $RCLONE_REMOTE (unencrypted)."
  exit 3
elif [ -n "$RCLONE_REMOTE" ]; then
  log "Copying encrypted backups to $RCLONE_REMOTE..."
  rclone copy "$BACKUP_DIR" "$RCLONE_REMOTE" --include "*.age" --include "*.meta.json"
  rclone delete "$RCLONE_REMOTE" --min-age "$((RETENTION_DAYS + 1))d"
  log "Offsite copy finished."
else
  log "WARNING: BACKUP_RCLONE_REMOTE is empty, backups stay on this server only."
fi

log "Backup completed successfully."
