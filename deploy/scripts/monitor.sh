#!/usr/bin/env bash
# Guzar health monitor for the aaPanel server. Runs on the server from cron; costs nothing to run.
#
# Install a copy outside the repo and run it every 5 minutes:
#   install -m 755 deploy/scripts/monitor.sh /usr/local/bin/guzar-monitor
#   */5 * * * * /usr/local/bin/guzar-monitor >> /www/backup/guzar/monitor.log 2>&1
#
# Checks: public site, /health/ready, containers, disk space, backup age and last restore test,
# TLS certificate expiry, auto-deploy state, and the two work queues in the database (sync events
# parked on a missing reference, Telegram deliveries that failed or got stuck).
#
# Alert rules (deploy/RUNBOOK.md lists what to do for each key):
#   - A check alerts after MONITOR_FAIL_AFTER failed runs in a row (default 2 = about 10 minutes),
#     so a container restarting during a deploy does not page anyone.
#   - One Telegram message when it starts failing, a reminder every MONITOR_REMIND_HOURS (default 6)
#     while it keeps failing, and one message when it recovers.
#   - Every run writes all values to $STATE_DIR/metrics.prom (Prometheus text format) for a
#     dashboard or a quick look: `guzar-monitor --status` prints them.
#
# Uses the same /etc/guzar-autodeploy.env (AUTODEPLOY_TG_TOKEN, AUTODEPLOY_TG_CHAT) as auto-deploy.
# Optional overrides there: any MONITOR_* variable below.
set -uo pipefail

CONFIG_FILE="${MONITOR_CONFIG:-/etc/guzar-autodeploy.env}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

DOMAIN="${MONITOR_DOMAIN:-guzar.katdpi.uz}"
HEALTH_URL="${MONITOR_HEALTH_URL:-http://127.0.0.1:8130/health/ready}"
BACKUP_DIR="${MONITOR_BACKUP_DIR:-/www/backup/guzar}"
BACKUP_MAX_HOURS="${MONITOR_BACKUP_MAX_HOURS:-26}"
RESTORE_TEST_MAX_DAYS="${MONITOR_RESTORE_TEST_MAX_DAYS:-8}"
DISK_MAX_PERCENT="${MONITOR_DISK_MAX_PERCENT:-90}"
CERT_MIN_DAYS="${MONITOR_CERT_MIN_DAYS:-14}"
CONTAINERS="${MONITOR_CONTAINERS:-mezon-postgres mezon-cloud-api mezon-caddy}"
PG_CONTAINER="${MONITOR_PG_CONTAINER:-mezon-postgres}"
PG_USER="${MONITOR_PG_USER:-mezon_admin}"
PG_DB="${MONITOR_PG_DB:-mezon_cloud}"
PARKED_MAX="${MONITOR_PARKED_MAX:-50}"
PARKED_MAX_AGE_MIN="${MONITOR_PARKED_MAX_AGE_MIN:-60}"
TG_FAILED_MAX_24H="${MONITOR_TG_FAILED_MAX_24H:-5}"
FAIL_AFTER="${MONITOR_FAIL_AFTER:-2}"
REMIND_HOURS="${MONITOR_REMIND_HOURS:-6}"
STATE_DIR="${MONITOR_STATE_DIR:-/var/lib/guzar-monitor}"
AUTODEPLOY_STATE_DIR="${AUTODEPLOY_STATE_DIR:-/var/lib/guzar-autodeploy}"
METRICS_FILE="$STATE_DIR/metrics.prom"

if [ "${1:-}" = "--status" ]; then
  cat "$METRICS_FILE" 2>/dev/null || echo "no metrics yet: run guzar-monitor once"
  grep -l '^fail' "$STATE_DIR"/*.state 2>/dev/null | sed 's#.*/##; s#\.state$# FAILING#'
  exit 0
fi

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || exit 0

NOW="$(date +%s)"
METRICS_TMP="$(mktemp "$STATE_DIR/metrics.XXXXXX")"
trap 'rm -f "$METRICS_TMP"' EXIT

log() { echo "[$(date '+%F %T')] $*"; }

notify() {
  [ -n "${AUTODEPLOY_TG_TOKEN:-}" ] && [ -n "${AUTODEPLOY_TG_CHAT:-}" ] || return 0
  curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${AUTODEPLOY_TG_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${AUTODEPLOY_TG_CHAT}" \
    --data-urlencode "text=$1" || true
}

# metric <name> <value> [labels]: one line of Prometheus text format.
metric() {
  if [ -n "${3:-}" ]; then echo "guzar_$1{$3} $2" >> "$METRICS_TMP"
  else echo "guzar_$1 $2" >> "$METRICS_TMP"; fi
}

# report <key> <ok|fail> <message>
# State file: "<status> <failures in a row> <time of last alert>".
report() {
  local key="$1" status="$2" message="$3" file="$STATE_DIR/$1.state"
  local prev="ok" streak=0 alerted=0
  [ -f "$file" ] && read -r prev streak alerted < "$file"
  metric check_ok "$([ "$status" = ok ] && echo 1 || echo 0)" "check=\"$key\""

  if [ "$status" = ok ]; then
    if [ "$prev" = fail ]; then
      log "OK   $key: recovered"
      notify "Guzar tiklandi: $message"
    fi
    echo "ok 0 0" > "$file"
    return
  fi

  streak=$((streak + 1))
  if [ "$prev" = fail ]; then
    # Already alerted: remind while it keeps failing.
    if [ $((NOW - alerted)) -ge $((REMIND_HOURS * 3600)) ]; then
      log "FAIL $key (still): $message"
      notify "Guzar MUAMMO davom etyapti: $message"
      alerted="$NOW"
    fi
    echo "fail $streak $alerted" > "$file"
  elif [ "$streak" -ge "$FAIL_AFTER" ]; then
    log "FAIL $key: $message"
    notify "Guzar MUAMMO: $message"
    echo "fail $streak $NOW" > "$file"
  else
    log "warn $key ($streak/$FAIL_AFTER): $message"
    echo "pending $streak 0" > "$file"
  fi
}

psql_value() {
  docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAq -v ON_ERROR_STOP=1 -c "$1" 2>/dev/null
}

# 1. Public site through OPNsense and aaPanel
code="$(curl -s -o /dev/null -m 15 -w '%{http_code}' "https://${DOMAIN}/" || true)"
code="${code:-000}"
metric site_http_code "$code"
if [ "$code" = "200" ]; then report site ok "https://${DOMAIN} ochiladi"
else report site fail "https://${DOMAIN} javob bermayapti (HTTP $code)"; fi

# 2. API and database
start_ms="$(date +%s%3N)"
if curl -sf -m 10 -H "Host: ${DOMAIN}" "$HEALTH_URL" | grep -q '"status":"ok"'; then
  metric health_ready_ms "$(( $(date +%s%3N) - start_ms ))"
  report health ok "API va baza ishlayapti"
else
  report health fail "API yoki baza ishlamayapti (/health/ready)"
fi

# 3. Containers
for c in $CONTAINERS; do
  state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$c" 2>/dev/null || echo missing)"
  restarts="$(docker inspect -f '{{.RestartCount}}' "$c" 2>/dev/null || echo 0)"
  metric container_restarts "$restarts" "container=\"$c\""
  case "$state" in
    "running "|"running healthy") report "container-$c" ok "$c konteyneri ishlayapti" ;;
    *) report "container-$c" fail "$c konteyneri holati: $state" ;;
  esac
done

# 4. Disk space
used="$(df --output=pcent / | tail -1 | tr -dc '0-9')"
metric disk_used_percent "${used:-0}"
if [ "${used:-0}" -lt "$DISK_MAX_PERCENT" ]; then report disk ok "disk ${used}% band"
else report disk fail "disk ${used}% band (chegara ${DISK_MAX_PERCENT}%)"; fi

# 5. Backup age (plain *.dump or age-encrypted *.dump.age)
latest="$(ls -t "$BACKUP_DIR"/*.dump "$BACKUP_DIR"/*.dump.age 2>/dev/null | head -1)"
if [ -n "$latest" ]; then age_hours=$(( (NOW - $(stat -c %Y "$latest")) / 3600 )); else age_hours=9999; fi
metric backup_age_hours "$age_hours"
if [ "$age_hours" -lt "$BACKUP_MAX_HOURS" ]; then report backup ok "oxirgi backup ${age_hours} soat oldin"
else report backup fail "backup eskirgan yoki yo'q (oxirgisi ${age_hours} soat oldin)"; fi

# 6. Last restore test (written by verify-backup.sh)
if [ -f "$STATE_DIR/restore-test.ok" ]; then
  test_days=$(( (NOW - $(stat -c %Y "$STATE_DIR/restore-test.ok")) / 86400 ))
else
  test_days=9999
fi
metric restore_test_age_days "$test_days"
if [ "$test_days" -lt "$RESTORE_TEST_MAX_DAYS" ]; then report restore-test ok "backup tiklash sinovi ${test_days} kun oldin o'tgan"
else report restore-test fail "backup tiklash sinovi ${RESTORE_TEST_MAX_DAYS} kundan beri o'tmagan (verify-backup.sh)"; fi

# 7. TLS certificate
end="$(echo | openssl s_client -connect "${DOMAIN}:443" -servername "$DOMAIN" 2>/dev/null \
  | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
if [ -n "$end" ]; then
  days=$(( ($(date -d "$end" +%s) - NOW) / 86400 ))
  metric cert_days_left "$days"
  if [ "$days" -ge "$CERT_MIN_DAYS" ]; then report cert ok "SSL sertifikat ${days} kun amal qiladi"
  else report cert fail "SSL sertifikat ${days} kundan keyin tugaydi"; fi
else
  report cert fail "SSL sertifikatni o'qib bo'lmadi"
fi

# 8. Auto-deploy: a commit that failed and was rolled back
if [ -f "$AUTODEPLOY_STATE_DIR/failed" ]; then
  metric autodeploy_failed 1
  report autodeploy fail "avto-deploy ${AUTODEPLOY_STATE_DIR}/failed: $(cut -c1-7 "$AUTODEPLOY_STATE_DIR/failed") commit'i ishlamadi, server eski versiyada"
else
  metric autodeploy_failed 0
  report autodeploy ok "avto-deploy yangi versiyani ishga tushirdi"
fi

# 9. Work queues (read-only queries; the admin role sees every organization)
now_ms=$((NOW * 1000))
parked="$(psql_value "select count(*) || ' ' || coalesce(($now_ms - min(created_at_ms)) / 60000, 0) from cloud_sync_parked where status = 'parked'")"
if [ -n "$parked" ]; then
  read -r parked_count parked_age_min <<< "$parked"
  metric sync_parked "$parked_count"
  metric sync_parked_oldest_minutes "$parked_age_min"
  if [ "$parked_count" -le "$PARKED_MAX" ] && { [ "$parked_count" -eq 0 ] || [ "$parked_age_min" -lt "$PARKED_MAX_AGE_MIN" ]; }; then
    report sync-parked ok "kutilayotgan sinxron hodisalar navbati normal (${parked_count} ta)"
  else
    report sync-parked fail "sinxron navbatida ${parked_count} ta hodisa kutib qolgan, eng eskisi ${parked_age_min} daqiqa"
  fi
else
  report sync-parked fail "sinxron navbatini o'qib bo'lmadi (baza so'rovi xato)"
fi

day_ago_ms=$(( now_ms - 86400000 )); stuck_ms=$(( now_ms - 900000 ))
tg="$(psql_value "select count(*) filter (where status = 'failed' and updated_at_ms > $day_ago_ms) || ' ' || count(*) filter (where status = 'claimed' and updated_at_ms < $stuck_ms) from cloud_telegram_deliveries")"
if [ -n "$tg" ]; then
  read -r tg_failed tg_stuck <<< "$tg"
  metric telegram_failed_24h "$tg_failed"
  metric telegram_stuck "$tg_stuck"
  if [ "$tg_failed" -le "$TG_FAILED_MAX_24H" ] && [ "$tg_stuck" -eq 0 ]; then
    report telegram-queue ok "Telegram xabarlari yetkazilyapti"
  else
    report telegram-queue fail "Telegram: 24 soatda ${tg_failed} ta xabar yetkazilmadi, ${tg_stuck} ta 15 daqiqadan beri osilib qolgan"
  fi
else
  report telegram-queue fail "Telegram navbatini o'qib bo'lmadi (baza so'rovi xato)"
fi

metric monitor_last_run_seconds "$NOW"
mv "$METRICS_TMP" "$METRICS_FILE"
chmod 644 "$METRICS_FILE"
exit 0
