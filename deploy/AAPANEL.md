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
