#!/usr/bin/env bash
# Weekly backup restore test for the aaPanel server. Proves that backups can actually be restored,
# not only that a file exists.
#
#   install -m 755 deploy/scripts/verify-backup.sh /usr/local/bin/guzar-verify-backup
#   30 4 * * 0 /usr/local/bin/guzar-verify-backup >> /www/backup/guzar/verify-backup.log 2>&1
#
# Steps:
#   1. Newest dump in the backup folder: its SHA256 must match its .meta.json.
#   2. Restore into a throwaway PostgreSQL container with no network:
#        - a plain *.dump is restored from the file itself;
#        - an age-encrypted *.dump.age cannot be opened here (the private key is kept off this
#          server on purpose), so a fresh dump of the live database is restored instead. That still
#          proves the backup procedure produces a restorable dump; the stored file is covered by
#          the checksum in step 1.
#   3. The restored copy must have the same number of tables and row-level security policies as the
#      live database.
#   4. On success the time is written to /var/lib/guzar-monitor/restore-test.ok (monitor.sh alerts
#      when that gets older than 8 days). The result goes to Telegram either way.
#
# The live database is only read (pg_dump). The test container is removed at the end.
set -uo pipefail

CONFIG_FILE="${MONITOR_CONFIG:-/etc/guzar-autodeploy.env}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

BACKUP_DIR="${MONITOR_BACKUP_DIR:-/www/backup/guzar}"
PG_CONTAINER="${MONITOR_PG_CONTAINER:-mezon-postgres}"
PG_USER="${MONITOR_PG_USER:-mezon_admin}"
PG_DB="${MONITOR_PG_DB:-mezon_cloud}"
PG_IMAGE="${VERIFY_PG_IMAGE:-postgres:18-alpine}"
STATE_DIR="${MONITOR_STATE_DIR:-/var/lib/guzar-monitor}"
TEST_CONTAINER="guzar-restore-test"

log() { echo "[$(date '+%F %T')] $*"; }

notify() {
  [ -n "${AUTODEPLOY_TG_TOKEN:-}" ] && [ -n "${AUTODEPLOY_TG_CHAT:-}" ] || return 0
  curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${AUTODEPLOY_TG_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${AUTODEPLOY_TG_CHAT}" \
    --data-urlencode "text=$1" || true
}

fail() {
  log "FAIL: $1"
  notify "Guzar backup tiklash sinovi XATO: $1"
  exit 1
}

cleanup() { docker rm -f "$TEST_CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

live() { docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAq -v ON_ERROR_STOP=1 -c "$1"; }
test_db() { docker exec "$TEST_CONTAINER" psql -U postgres -d restore -tAq -v ON_ERROR_STOP=1 -c "$1"; }

COUNT_SQL="select (select count(*) from pg_tables where schemaname = 'public') || ' ' || (select count(*) from pg_policies where schemaname = 'public')"

mkdir -p "$STATE_DIR"

# 1. Newest dump and its checksum
latest="$(ls -t "$BACKUP_DIR"/*.dump "$BACKUP_DIR"/*.dump.age 2>/dev/null | head -1)"
[ -n "$latest" ] || fail "papkada backup yo'q ($BACKUP_DIR)"
name="$(basename "$latest")"
meta="${latest%.dump.age}"; meta="${meta%.dump}.meta.json"
[ -f "$meta" ] || fail "$name uchun .meta.json yo'q"
expected="$(grep '"sha256"' "$meta" | head -1 | sed -E 's/.*"sha256": *"([^"]+)".*/\1/')"
actual="$(sha256sum "$latest" | awk '{print $1}')"
[ "$expected" = "$actual" ] || fail "$name SHA256 mos emas: fayl buzilgan yoki o'zgartirilgan"
log "Checksum OK: $name"

# 2. Throwaway PostgreSQL without network
cleanup
docker run -d --name "$TEST_CONTAINER" --network none \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=restore "$PG_IMAGE" >/dev/null \
  || fail "sinov konteyneri ishga tushmadi"
for _ in $(seq 1 30); do
  docker exec "$TEST_CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d restore >/dev/null 2>&1 && break
  sleep 2
done
docker exec "$TEST_CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d restore >/dev/null 2>&1 \
  || fail "sinov bazasi tayyor bo'lmadi"

# Roles are not part of a dump; the policies and grants refer to them.
for role in $(live "select rolname from pg_roles where rolname like 'mezon\_%'"); do
  test_db "create role \"$role\" nologin" >/dev/null || fail "rol yaratilmadi: $role"
done

if [ "${latest%.age}" = "$latest" ]; then
  source_label="$name"
  docker exec -i "$TEST_CONTAINER" pg_restore -U postgres -d restore --no-owner --exit-on-error < "$latest" \
    || fail "$name tiklanmadi (pg_restore xato)"
else
  source_label="yangi dump ($name shifrlangan, kalit serverda yo'q)"
  docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc \
    | docker exec -i "$TEST_CONTAINER" pg_restore -U postgres -d restore --no-owner --exit-on-error \
    || fail "yangi dump tiklanmadi (pg_dump yoki pg_restore xato)"
fi

# 3. Same shape as the live database
live_counts="$(live "$COUNT_SQL")" || fail "jonli bazadan sanab bo'lmadi"
test_counts="$(test_db "$COUNT_SQL")" || fail "tiklangan bazadan sanab bo'lmadi"
read -r live_tables live_policies <<< "$live_counts"
read -r test_tables test_policies <<< "$test_counts"
[ "${test_tables:-0}" -gt 0 ] && [ "${test_policies:-0}" -gt 0 ] \
  || fail "tiklangan baza bo'sh: $test_tables jadval, $test_policies policy"
note=""
if [ "$test_tables" != "$live_tables" ] || [ "$test_policies" != "$live_policies" ]; then
  # Expected when a deploy migrated the database after this backup was taken (auto-deploy backs up
  # right before it migrates). A fresh dump must always match.
  [ "${latest%.age}" = "$latest" ] \
    || fail "yangi dumpda jadval/policy soni boshqacha: $test_tables/$test_policies, jonli: $live_tables/$live_policies"
  note=" Jonli bazada $live_tables/$live_policies: backup oxirgi migratsiyadan oldin olingan."
fi

touch "$STATE_DIR/restore-test.ok"
log "Restore test OK: $source_label, $test_tables tables, $test_policies RLS policies.$note"
notify "Guzar backup tiklash sinovi o'tdi: $source_label, ${test_tables} jadval, ${test_policies} RLS policy.$note"
exit 0
