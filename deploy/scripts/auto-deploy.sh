#!/usr/bin/env bash
# Pull-based automatic deployment for the aaPanel server (no inbound ports, no server secrets in GitHub).
#
# Install a COPY outside the repo (git would rewrite this file while it runs):
#   install -m 755 deploy/scripts/auto-deploy.sh /usr/local/bin/guzar-auto-deploy
# Run by cron every 5 minutes:
#   */5 * * * * /usr/local/bin/guzar-auto-deploy >> /www/backup/guzar/auto-deploy.log 2>&1
#
# What one run does:
#   1. Takes a lock, so two runs never overlap.
#   2. Fetches origin/main. No new commit: exits quietly.
#   3. A commit that already failed once is skipped until a newer commit arrives (no retry loop).
#   4. Takes a database backup, fast-forwards to origin/main, rebuilds and restarts the stack.
#   5. Waits for /health/ready. On failure: returns the code to the previous commit, rebuilds it,
#      and reports. The database is NOT restored automatically (see "Rollback limits" below).
#
# Rollback limits: migrations only move forward. If the new commit migrated the database, the old
# code runs against the new schema. Usually that works (migrations add, rarely remove), but if not,
# restore the backup taken in step 4 by hand (deploy/BACKUP-RESTORE.md). Data written after that
# backup would then be lost, which is why the script never does it on its own.
#
# Untracked files (deploy/.env, deploy/docker-compose.aapanel.yml) are never touched: the script
# only fast-forwards and resets tracked files.
#
# Optional settings in /etc/guzar-autodeploy.env (chmod 600):
#   AUTODEPLOY_TG_TOKEN=<bot token>     Telegram notice on success/failure
#   AUTODEPLOY_TG_CHAT=<chat id>
#   AUTODEPLOY_BRANCH=main
#   AUTODEPLOY_HEALTH_URL=http://127.0.0.1:8130/health/ready
#   AUTODEPLOY_HOST=guzar.katdpi.uz
set -euo pipefail

REPO_DIR="${AUTODEPLOY_REPO_DIR:-/www/wwwroot/Guzar/app}"
STATE_DIR="${AUTODEPLOY_STATE_DIR:-/var/lib/guzar-autodeploy}"
CONFIG_FILE="${AUTODEPLOY_CONFIG:-/etc/guzar-autodeploy.env}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

BRANCH="${AUTODEPLOY_BRANCH:-main}"
HEALTH_URL="${AUTODEPLOY_HEALTH_URL:-http://127.0.0.1:8130/health/ready}"
HEALTH_HOST="${AUTODEPLOY_HOST:-guzar.katdpi.uz}"
HEALTH_TIMEOUT="${AUTODEPLOY_HEALTH_TIMEOUT:-120}"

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

compose() {
  docker compose -f docker-compose.yml -f docker-compose.aapanel.yml "$@"
}

healthy() {
  local waited=0
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    if curl -sf -m 5 -H "Host: ${HEALTH_HOST}" "$HEALTH_URL" | grep -q '"status":"ok"'; then
      return 0
    fi
    sleep 5
    waited=$((waited + 5))
  done
  return 1
}

cd "$REPO_DIR"
git fetch --quiet origin "$BRANCH"

CURRENT="$(git rev-parse HEAD)"
TARGET="$(git rev-parse "origin/$BRANCH")"
[ "$CURRENT" = "$TARGET" ] && exit 0

if [ -f "$STATE_DIR/failed" ] && [ "$(cat "$STATE_DIR/failed")" = "$TARGET" ]; then
  exit 0
fi

SHORT="${TARGET:0:7}"
SUBJECT="$(git log -1 --format=%s "$TARGET")"
log "New commit $SHORT: $SUBJECT (current ${CURRENT:0:7})"

cd "$REPO_DIR/deploy"
log "Backup before deploy"
if ! compose run --rm -T backup; then
  log "Backup failed, deploy cancelled"
  echo "$TARGET" > "$STATE_DIR/failed"
  notify "Guzar: backup xato, $SHORT deploy qilinmadi. Log: /www/backup/guzar/auto-deploy.log"
  exit 1
fi

cd "$REPO_DIR"
if ! git merge --ff-only --quiet "origin/$BRANCH"; then
  log "Fast-forward impossible (local commits or changed tracked files), deploy cancelled"
  echo "$TARGET" > "$STATE_DIR/failed"
  notify "Guzar: $SHORT ni olib bo'lmadi (serverda o'zgartirilgan fayl bor). Qo'lda tekshiring."
  exit 1
fi

cd "$REPO_DIR/deploy"
log "Build and restart"
if compose up -d --build && healthy; then
  rm -f "$STATE_DIR/failed"
  log "Deploy OK: $SHORT"
  notify "Guzar: $SHORT deploy qilindi. $SUBJECT"
  exit 0
fi

log "Deploy FAILED for $SHORT, rolling back to ${CURRENT:0:7}"
compose logs --tail=40 cloud migrate || true
echo "$TARGET" > "$STATE_DIR/failed"
cd "$REPO_DIR"
git reset --hard --quiet "$CURRENT"
cd "$REPO_DIR/deploy"
if compose up -d --build && healthy; then
  log "Rollback OK: ${CURRENT:0:7} is running"
  notify "Guzar: $SHORT ishlamadi, ${CURRENT:0:7} ga qaytarildi. Baza tiklanmadi. Log: /www/backup/guzar/auto-deploy.log"
else
  log "Rollback FAILED: site may be down"
  notify "Guzar: DIQQAT! $SHORT ham, qaytarilgan ${CURRENT:0:7} ham ishlamadi. Sayt ishlamayotgan bo'lishi mumkin."
fi
exit 1
