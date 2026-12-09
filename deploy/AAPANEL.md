# aaPanel serverida Guzar

Bulut qismi (API, kabinet, onlayn do'kon) aaPanel boshqaradigan serverda Docker Compose bilan ishlaydi.
Serverning 80/443 portlarini aaPanel Nginx egallagan, shuning uchun Caddy konteyneri faqat
`127.0.0.1:8130` da oddiy HTTP tinglaydi. HTTPS ni oldingi proksi beradi (OPNsense Caddy va aaPanel
sayti). Domen faqat `deploy/.env` dagi `CLOUD_DOMAIN` da turadi.

Hozirgi o'rnatish (2026-12-03): repo `/www/wwwroot/Guzar/app`, domen `guzar.katdpi.uz`.

## Serverda turadigan, repo'ga kirmaydigan fayllar

- `deploy/.env`: parollar va kalitlar (chmod 600).
- `deploy/docker-compose.aapanel.yml`: aaPanel varianti. Repo'ga qo'shilmagan, chunki serverdagi
  kuzatilmaydigan nusxa `git merge` ni to'xtatib qo'yadi va avto-deploy ishlamay qoladi.

```yaml
services:
  caddy:
    ports: !override
      - '127.0.0.1:${GUZAR_HTTP_PORT:-8130}:80'
    environment:
      CLOUD_DOMAIN: http://${CLOUD_DOMAIN}
```

- `/etc/guzar-autodeploy.env`: Telegram uchun `AUTODEPLOY_TG_TOKEN` va `AUTODEPLOY_TG_CHAT` (chmod 600).

Barcha `docker compose` buyruqlari `deploy/` papkasida, ikkala fayl bilan:

```bash
docker compose -f docker-compose.yml -f docker-compose.aapanel.yml up -d --build
```

aaPanel saytida reverse proxy `http://127.0.0.1:8130` ga, "Sent domain" = `$host`.

## Avtomatik deploy: `scripts/auto-deploy.sh`

Har 5 daqiqada `origin/main` ni tekshiradi. Yangi commit bo'lsa: backup, `git merge --ff-only`,
`up -d --build`, `/health/ready` tekshiruvi. Tekshiruv o'tmasa, oldingi commit'ga qaytaradi va shu
commit'ni keyingi yangi commit kelguncha qayta urinmaydi. Natija Telegram'ga yuboriladi.

Baza avtomatik tiklanmaydi: migratsiya qilingan bo'lsa, eski kod yangi sxema bilan ishlaydi. Kerak
bo'lsa, deploy oldidan olingan nusxani qo'lda tiklang (`BACKUP-RESTORE.md`).

Skript ishlayotganda `git` uni o'zgartirmasligi uchun nusxasi repo tashqarisiga o'rnatiladi:

```bash
install -m 755 deploy/scripts/auto-deploy.sh /usr/local/bin/guzar-auto-deploy
(crontab -l; echo "*/5 * * * * /usr/local/bin/guzar-auto-deploy >> /www/backup/guzar/auto-deploy.log 2>&1") | crontab -
```

Skript o'zgarsa, `install` buyrug'ini qayta bajaring.

## Monitoring: `scripts/monitor.sh`

Har 5 daqiqada: sayt, `/health/ready`, konteynerlar, disk, backup yoshi, tiklash sinovi, SSL
sertifikat, avto-deploy holati va bazadagi ikki navbat (sinxron "parked" hodisalar, Telegram
yetkazish). Ogohlantirish qoidalari va har bir xabarda nima qilish kerakligi: `RUNBOOK.md`.
Qiymatlar `/var/lib/guzar-monitor/metrics.prom` ga yoziladi, `guzar-monitor --status` ko'rsatadi.

```bash
install -m 755 deploy/scripts/monitor.sh /usr/local/bin/guzar-monitor
(crontab -l; echo "*/5 * * * * /usr/local/bin/guzar-monitor >> /www/backup/guzar/monitor.log 2>&1") | crontab -
```

## Backup tiklash sinovi: `scripts/verify-backup.sh`

Har yakshanba 04:30: oxirgi nusxaning SHA256 ni tekshiradi va uni tarmoqsiz vaqtinchalik
PostgreSQL konteyneriga tiklaydi. Shifrlangan nusxani ochish kaliti serverda yo'q, shuning uchun
u holda jonli bazaning yangi dump'i tiklanadi. Natija Telegram'ga boradi.

```bash
install -m 755 deploy/scripts/verify-backup.sh /usr/local/bin/guzar-verify-backup
guzar-verify-backup     # birinchi marta qo'lda
(crontab -l; echo "30 4 * * 0 /usr/local/bin/guzar-verify-backup >> /www/backup/guzar/verify-backup.log 2>&1") | crontab -
```

## Kunlik backup

```crontab
0 3 * * * cd /www/wwwroot/Guzar/app/deploy && docker compose -f docker-compose.yml -f docker-compose.aapanel.yml run --rm -T backup >> /www/backup/guzar/backup.log 2>&1
```

Server vaqti +05. Shifrlash va tashqi nusxa: `BACKUP-RESTORE.md`.

Holat (2026-12-04): shifrlash yoqilgan (`MEZON_BACKUP_AGE_RECIPIENT` `.env` da, yopiq kalit parol
menejerida). Tashqi nusxa hozircha o'chiq, shuning uchun backup log'ida
`BACKUP_RCLONE_REMOTE is empty` ogohlantirishi chiqadi. Bu xato emas.

## Tashqi nusxani keyin yoqish

Nusxa serverda ham qoladi, tashqariga faqat shifrlangan `*.age` va `*.meta.json` ko'chiriladi.
Sozlash `deploy/backup-config/rclone.conf` ga yoziladi (gitignore'da, kalitlar repo'ga tushmaydi).
Remote nomi hamma variantda `offsite`. Buyruqlar `deploy/` papkasida.

Sozlash oynasi (barcha variantlar uchun bir xil):

```bash
mkdir -p backup-config && chmod 700 backup-config
docker run --rm -it -v "$PWD/backup-config:/backup-config" -e RCLONE_CONFIG=/backup-config/rclone.conf rclone/rclone config
```

`n` (new remote), nomi `offsite`, keyin turini tanlang:

- **Cloudflare R2** (tavsiya: 10 GB bepul, brauzer kerak emas). Avval Cloudflare → R2 da
  `guzar-backups` bucket va faqat shu bucket uchun "Object Read & Write" API token yarating.
  `rclone config` da: turi `s3`, provider `Cloudflare`, `access_key_id` va `secret_access_key`
  tokendan, endpoint `https://<account_id>.r2.cloudflarestorage.com`. Kalitlarni chatga yozmang.
  Manzil: `offsite:guzar-backups`.
- **Google Drive** (15 GB bepul). Turi `drive`, scope `drive.file`. "Use web browser" savoliga `n`:
  rclone `rclone authorize "drive" "..."` buyrug'ini beradi. Uni brauzer bor kompyuterda bajaring
  (Windows: `winget install Rclone.Rclone`) va chiqqan tokenni serverdagi oynaga qo'ying.
  Manzil: `offsite:guzar-backups`.
- **Boshqa server (SFTP)**. Avval kalit: `ssh-keygen -t ed25519 -N '' -f backup-config/id_ed25519`,
  ochiq kalitni (`.pub`) u serverdagi foydalanuvchining `authorized_keys` ga qo'shing. Turi `sftp`,
  host, user, `key_file` = `/backup-config/id_ed25519`. Manzil: `offsite:/papka/guzar-backups`.

Tekshirish, yoqish va birinchi nusxa:

```bash
docker run --rm -v "$PWD/backup-config:/backup-config" -e RCLONE_CONFIG=/backup-config/rclone.conf rclone/rclone lsd offsite:
./scripts/env-sync.sh --set MEZON_BACKUP_RCLONE_REMOTE=offsite:guzar-backups
docker compose -f docker-compose.yml -f docker-compose.aapanel.yml run --rm -T backup
```

Log'da `Copying encrypted backups to offsite:...` chiqsa, tayyor. Keyin kunlik cron o'zi
ko'chiradi. O'chirish: `.env` dagi `MEZON_BACKUP_RCLONE_REMOTE` qatorini o'chiring (`sed -i '/^MEZON_BACKUP_RCLONE_REMOTE=/d' .env`).
