#!/usr/bin/env python3
"""Collects team decisions tagged #qaror from the Telegram developer group.

Only messages that contain the #qaror tag are stored. Every other group message the
bot receives is dropped at once and never written anywhere.

Install a copy outside the repo and run it from cron:
  install -m 755 deploy/scripts/decisions.py /usr/local/bin/guzar-decisions
  */5 * * * * /usr/local/bin/guzar-decisions collect >> /www/backup/guzar/decisions.log 2>&1
  0 20 * * *  /usr/local/bin/guzar-decisions daily --send >> /www/backup/guzar/decisions.log 2>&1
  (cron runs in the server's time zone; 20:00 above assumes Asia/Tashkent.)

Commands:
  collect              Read new bot updates once, append #qaror messages, save the offset.
  daily [YYYY-MM-DD]   Print that day's decisions (default: today, Tashkent time) as a list
                       and save it to $DECISIONS_DIR/daily/<date>.md.
        --send         Also post the list to the group (nothing is sent on a day with none).

Telegram setup (once):
  - The bot must see ordinary group messages. Either make it a group admin, or in
    @BotFather run /setprivacy, choose the bot, Disable, then remove and re-add it to the group.
  - Bots never see messages from other bots.
  - This script calls getUpdates. No other program may use getUpdates or a webhook with the
    same token, or updates are split between them (Telegram answers 409 Conflict on a webhook).
    The existing auto-deploy and monitor scripts only call sendMessage, so they do not conflict.

Settings, read from /etc/guzar-autodeploy.env (KEY=VALUE lines, chmod 600):
  AUTODEPLOY_TG_TOKEN   bot token (shared with auto-deploy and monitor)
  DECISIONS_CHAT        group chat id; defaults to AUTODEPLOY_TG_CHAT
  DECISIONS_TAG         default: #qaror
  DECISIONS_DIR         default: /var/lib/guzar-decisions

Storage: $DECISIONS_DIR/decisions.jsonl, one JSON object per message (date, time, author,
message id, text). An edited #qaror message is appended again with "edited": true; the daily
list shows the latest version. The token is never printed, logged or stored outside the config.
"""
import datetime as dt
import fcntl
import json
import os
import sys
import urllib.error
import urllib.request

CONFIG_FILE = os.environ.get("DECISIONS_CONFIG", "/etc/guzar-autodeploy.env")
TASHKENT = dt.timezone(dt.timedelta(hours=5))  # Uzbekistan has no daylight saving time


def load_config(path):
    cfg = {}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip().removeprefix("export ").strip()
                cfg[key] = value.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    for key in ("AUTODEPLOY_TG_TOKEN", "AUTODEPLOY_TG_CHAT", "DECISIONS_CHAT", "DECISIONS_TAG", "DECISIONS_DIR"):
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    return cfg


CFG = load_config(CONFIG_FILE)
TOKEN = CFG.get("AUTODEPLOY_TG_TOKEN", "")
CHAT = CFG.get("DECISIONS_CHAT") or CFG.get("AUTODEPLOY_TG_CHAT", "")
TAG = CFG.get("DECISIONS_TAG", "#qaror").lower()
DATA_DIR = CFG.get("DECISIONS_DIR", "/var/lib/guzar-decisions")
LOG_FILE = os.path.join(DATA_DIR, "decisions.jsonl")
OFFSET_FILE = os.path.join(DATA_DIR, "offset")


def log(msg):
    print(f"[{dt.datetime.now(TASHKENT):%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


def scrub(text):
    return str(text).replace(TOKEN, "<token>") if TOKEN else str(text)


class ApiError(Exception):
    pass


def api(method, payload, timeout=30):
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{TOKEN}/{method}",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.load(resp)
    except urllib.error.HTTPError as e:
        try:
            desc = json.load(e).get("description", "")
        except Exception:
            desc = ""
        raise ApiError(scrub(f"{method}: HTTP {e.code} {desc}")) from None
    except Exception as e:  # network errors; never let the URL (with token) reach the log
        raise ApiError(scrub(f"{method}: {type(e).__name__}: {e}")) from None
    if not body.get("ok"):
        raise ApiError(scrub(f"{method}: {body.get('description', 'not ok')}"))
    return body["result"]


def read_offset():
    try:
        with open(OFFSET_FILE) as f:
            return int(f.read().strip() or 0)
    except (FileNotFoundError, ValueError):
        return 0


def write_offset(value):
    tmp = OFFSET_FILE + ".tmp"
    with open(tmp, "w") as f:
        f.write(str(value))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, OFFSET_FILE)


def author_of(msg):
    user = msg.get("from") or {}
    if msg.get("sender_chat"):  # anonymous admin or channel post
        return msg["sender_chat"].get("title", "anonim")
    name = " ".join(p for p in (user.get("first_name"), user.get("last_name")) if p) or "?"
    if user.get("username"):
        name += f" (@{user['username']})"
    return name


def record_for(msg, edited):
    text = msg.get("text") or msg.get("caption") or ""
    if TAG not in text.lower():
        return None
    when = dt.datetime.fromtimestamp(msg.get("edit_date") if edited else msg["date"], TASHKENT)
    rec = {
        "date": when.strftime("%Y-%m-%d"),
        "time": when.strftime("%H:%M"),
        "author": author_of(msg),
        "message_id": msg["message_id"],
        "text": text,
    }
    if edited:
        rec["edited"] = True
    return rec


def collect():
    if not TOKEN or not CHAT:
        log("AUTODEPLOY_TG_TOKEN or DECISIONS_CHAT/AUTODEPLOY_TG_CHAT not set; nothing to do")
        return 1
    offset = read_offset()
    saved = 0
    while True:
        updates = api("getUpdates", {
            "offset": offset, "timeout": 0, "limit": 100,
            "allowed_updates": ["message", "edited_message"],
        })
        if not updates:
            break
        records = []
        for upd in updates:
            edited = "edited_message" in upd
            msg = upd.get("edited_message") or upd.get("message")
            if not msg:
                continue
            chat_id = str(msg.get("chat", {}).get("id"))
            if msg.get("migrate_to_chat_id") and chat_id == CHAT:
                log(f"Group became a supergroup; set DECISIONS_CHAT={msg['migrate_to_chat_id']}")
            if chat_id != CHAT:
                continue
            rec = record_for(msg, edited)
            if rec:
                records.append((rec, chat_id))
        if records:
            with open(LOG_FILE, "a", encoding="utf-8") as f:
                for rec, _ in records:
                    f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                f.flush()
                os.fsync(f.fileno())
        # Offset is saved only after the records are on disk: a crash repeats, never loses.
        offset = updates[-1]["update_id"] + 1
        write_offset(offset)
        for rec, chat_id in records:
            saved += 1
            try:  # a 👍 on the message tells the team it was recorded
                api("setMessageReaction", {
                    "chat_id": chat_id, "message_id": rec["message_id"],
                    "reaction": [{"type": "emoji", "emoji": "👍"}],
                }, timeout=10)
            except ApiError as e:
                log(f"reaction skipped: {e}")
    if saved:
        log(f"saved {saved} decision(s)")
    return 0


def daily(day, send):
    latest = {}
    try:
        with open(LOG_FILE, encoding="utf-8") as f:
            for line in f:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                first = latest.get(rec["message_id"])
                if first:  # an edit: keep its text, but list it under the original day
                    rec = {**rec, "date": first["date"], "time": first["time"]}
                latest[rec["message_id"]] = rec
    except FileNotFoundError:
        pass
    items = sorted((r for r in latest.values() if r.get("date") == day),
                   key=lambda r: r["message_id"])
    if not items:
        log(f"no decisions for {day}")
        return 0
    lines = [f"Qarorlar, {day} ({len(items)} ta):", ""]
    for i, r in enumerate(items, 1):
        text = " ".join(r["text"].split())
        lines.append(f"{i}. [{r['time']}] {r['author']}: {text}")
    report = "\n".join(lines)
    os.makedirs(os.path.join(DATA_DIR, "daily"), exist_ok=True)
    with open(os.path.join(DATA_DIR, "daily", f"{day}.md"), "w", encoding="utf-8") as f:
        f.write(report + "\n")
    print(report)
    if send and TOKEN and CHAT:
        for start in range(0, len(report), 4000):  # Telegram message limit is 4096
            api("sendMessage", {"chat_id": CHAT, "text": report[start:start + 4000]})
    return 0


def main(argv):
    if len(argv) < 2 or argv[1] not in ("collect", "daily"):
        print(__doc__)
        return 2
    os.makedirs(DATA_DIR, mode=0o700, exist_ok=True)
    lock = open(os.path.join(DATA_DIR, "lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0
    try:
        if argv[1] == "collect":
            return collect()
        args = [a for a in argv[2:] if a != "--send"]
        day = args[0] if args else dt.datetime.now(TASHKENT).strftime("%Y-%m-%d")
        return daily(day, "--send" in argv)
    except ApiError as e:
        log(f"error: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
