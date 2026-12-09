#!/usr/bin/env bash
# Guzar health monitor for the aaPanel server. Runs on the server from cron; costs nothing to run.
#
# Install a copy outside the repo and run it every 5 minutes:
#   install -m 755 deploy/scripts/monitor.sh /usr/local/bin/guzar-monitor
#   */5 * * * * /usr/local/bin/guzar-monitor >> /www/backup/guzar/monitor.log 2>&1
#
# Checks: public site, /health/ready, containers, disk space, backup age, TLS certificate expiry.
# Telegram only on a change: one message when a check starts failing, one when it recovers.
# Uses the same /etc/guzar-autodeploy.env (AUTODEPLOY_TG_TOKEN, AUTODEPLOY_TG_CHAT) as auto-deploy.
set -uo pipefail

CONFIG_FILE="${MONITOR_CONFIG:-/etc/guzar-autodeploy.env}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

DOMAIN="${MONITOR_DOMAIN:-guzar.katdpi.uz}"
HEALTH_URL="${MONITOR_HEALTH_URL:-http://127.0.0.1:8130/health/ready}"
BACKUP_DIR="${MONITOR_BACKUP_DIR:-/www/backup/guzar}"
BACKUP_MAX_HOURS="${MONITOR_BACKUP_MAX_HOURS:-26}"
DISK_MAX_PERCENT="${MONITOR_DISK_MAX_PERCENT:-90}"
CERT_MIN_DAYS="${MONITOR_CERT_MIN_DAYS:-14}"
CONTAINERS="${MONITOR_CONTAINERS:-mezon-postgres mezon-cloud-api mezon-caddy}"
STATE_DIR="${MONITOR_STATE_DIR:-/var/lib/guzar-monitor}"

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || exit 0

log() { echo "[$(date '+%F %T')] $*"; }

notify() {
  [ -n "${AUTODEPLOY_TG_TOKEN:-}" ] && [ -n "${AUTODEPLOY_TG_CHAT:-}" ] || return 0
  curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${AUTODEPLOY_TG_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${AUTODEPLOY_TG_CHAT}" \
    --data-urlencode "text=$1" || true
}

# report <key> <ok|fail> <message>: remembers the last state and notifies only when it changes.
report() {
  local key="$1" status="$2" message="$3" file="$STATE_DIR/$1" previous="ok"
  [ -f "$file" ] && previous="$(cat "$file")"
  if [ "$status" != "$previous" ]; then
    echo "$status" > "$file"
    if [ "$status" = "fail" ]; then
      log "FAIL $key: $message"
      notify "Guzar MUAMMO: $message"
    else
      log "OK   $key: recovered"
      notify "Guzar tiklandi: $message"
    fi
  fi
}

# 1. Public site through OPNsense and aaPanel
code="$(curl -s -o /dev/null -m 15 -w '%{http_code}' "https://${DOMAIN}/" || echo 000)"
if [ "$code" = "200" ]; then report site ok "https://${DOMAIN} ochiladi"
else report site fail "https://${DOMAIN} javob bermayapti (HTTP $code)"; fi

# 2. API and database
if curl -sf -m 10 -H "Host: ${DOMAIN}" "$HEALTH_URL" | grep -q '"status":"ok"'; then
  report health ok "API va baza ishlayapti"
else
  report health fail "API yoki baza ishlamayapti (/health/ready)"
fi

# 3. Containers
for c in $CONTAINERS; do
  state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$c" 2>/dev/null || echo missing)"
  case "$state" in
    "running "|"running healthy") report "container-$c" ok "$c konteyneri ishlayapti" ;;
    *) report "container-$c" fail "$c konteyneri holati: $state" ;;
  esac
done

# 4. Disk space
used="$(df --output=pcent / | tail -1 | tr -dc '0-9')"
if [ "${used:-0}" -lt "$DISK_MAX_PERCENT" ]; then report disk ok "disk ${used}% band"
else report disk fail "disk ${used}% band (chegara ${DISK_MAX_PERCENT}%)"; fi

# 5. Backup age
# Plain (*.dump) or age-encrypted (*.dump.age) PostgreSQL dumps.
latest="$(ls -t "$BACKUP_DIR"/*.dump "$BACKUP_DIR"/*.dump.age 2>/dev/null | head -1)"
if [ -n "$latest" ]; then
  age_hours=$(( ($(date +%s) - $(stat -c %Y "$latest")) / 3600 ))
else
  age_hours=9999
fi
if [ "$age_hours" -lt "$BACKUP_MAX_HOURS" ]; then report backup ok "oxirgi backup ${age_hours} soat oldin"
else report backup fail "backup eskirgan yoki yo'q (oxirgisi ${age_hours} soat oldin)"; fi

# 6. TLS certificate
end="$(echo | openssl s_client -connect "${DOMAIN}:443" -servername "$DOMAIN" 2>/dev/null \
  | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
if [ -n "$end" ]; then
  days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
  if [ "$days" -ge "$CERT_MIN_DAYS" ]; then report cert ok "SSL sertifikat ${days} kun amal qiladi"
  else report cert fail "SSL sertifikat ${days} kundan keyin tugaydi"; fi
else
  report cert fail "SSL sertifikatni o'qib bo'lmadi"
fi
exit 0
