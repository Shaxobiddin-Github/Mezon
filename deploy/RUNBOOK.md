# Guzar avariya qo'llanmasi (RUNBOOK)

Telegram'ga "Guzar MUAMMO: ..." xabari kelganda shu yerdan boshlang. Har bo'lim monitor tekshiruvi
nomi bilan atalgan (`guzar-monitor --status` da ko'rinadi). Barcha buyruqlar serverda, root bilan,
`/www/wwwroot/Guzar/app/deploy` papkasida bajariladi.

```bash
cd /www/wwwroot/Guzar/app/deploy
alias gz='docker compose -f docker-compose.yml -f docker-compose.aapanel.yml'
guzar-monitor --status          # barcha qiymatlar va hozir xato bo'lgan tekshiruvlar
```

## Ogohlantirish qoidalari

| Tekshiruv        | Qachon xato                                     | Chegara (`/etc/guzar-autodeploy.env` da o'zgartirish mumkin) |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| `site`           | `https://<domen>/` 200 emas                     | -                                                            |
| `health`         | `/health/ready` ok emas (API yoki baza)         | -                                                            |
| `container-*`    | postgres, cloud, caddy ishlamayapti             | `MONITOR_CONTAINERS`                                         |
| `disk`           | disk band foizi chegaradan yuqori               | `MONITOR_DISK_MAX_PERCENT=90`                                |
| `backup`         | oxirgi backup eski                              | `MONITOR_BACKUP_MAX_HOURS=26`                                |
| `restore-test`   | tiklash sinovi uzoq vaqt o'tmagan               | `MONITOR_RESTORE_TEST_MAX_DAYS=8`                            |
| `cert`           | SSL sertifikat tugashiga oz qolgan              | `MONITOR_CERT_MIN_DAYS=14`                                   |
| `autodeploy`     | yangi commit ishlamadi, server eski versiyada   | -                                                            |
| `sync-parked`    | kassadan kelgan hodisalar navbatda kutib qolgan | `MONITOR_PARKED_MAX=50`, `MONITOR_PARKED_MAX_AGE_MIN=60`     |
| `telegram-queue` | bot xabarlari yetkazilmayapti                   | `MONITOR_TG_FAILED_MAX_24H=5`                                |

Xabar ketma-ket 2 ta tekshiruvda (taxminan 10 daqiqa) xato bo'lgandan keyin keladi
(`MONITOR_FAIL_AFTER`). Muammo davom etsa, har 6 soatda eslatiladi (`MONITOR_REMIND_HOURS`).
Tuzalganda "Guzar tiklandi" xabari keladi.

## site / health / container-*: sayt yoki API ishlamayapti

1. Qaysi konteyner tushganini ko'ring: `gz ps`.
2. Log: `gz logs --tail=100 cloud` (yoki `caddy`, `postgres`).
3. Qayta ishga tushiring: `gz up -d`. Konteyner o'zi tiklanmasa, `gz restart cloud`.
4. `health` xato, konteynerlar ishlayapti: baza bilan aloqa yo'q. `gz logs --tail=50 postgres`, disk
   to'lmaganini tekshiring (`df -h /`).
5. Faqat `site` xato, `health` ok: muammo Guzar'dan tashqarida, aaPanel Nginx yoki OPNsense'da.
   aaPanel → Website → guzar sayti, reverse proxy `http://127.0.0.1:8130` ekanini tekshiring.
6. Yangi deploy'dan keyin boshlangan bo'lsa: `autodeploy` bo'limiga qarang.

## autodeploy: yangi versiya ishlamadi

Avto-deploy o'zi oldingi commit'ga qaytgan, sayt eski versiyada ishlayapti. Shoshilinch emas.

1. Sababini ko'ring: `tail -n 80 /www/backup/guzar/auto-deploy.log`.
2. Kod xatosi bo'lsa, GitHub'da tuzatish PR'i merge qilinadi. Yangi commit kelganda avto-deploy uni
   o'zi sinaydi va `failed` holati o'chadi.
3. Baza migratsiya qilingan bo'lsa va eski kod u bilan ishlamasa: deploy oldidan olingan backup'ni
   tiklang (pastda, "Bazani tiklash").

## disk: disk to'lyapti

1. Kim egallaganini ko'ring: `du -xh --max-depth=1 / | sort -h | tail`, `docker system df`.
2. Eski Docker build keshi: `docker builder prune -f --filter until=168h`. Bu boshqa loyihalarning
   ishlayotgan konteynerlariga tegmaydi.
3. Backup'lar o'zi 30 kundan eskisini o'chiradi (`MEZON_BACKUP_RETENTION_DAYS`).

## backup: backup eskirgan

1. Cron bormi: `crontab -l | grep backup`.
2. Qo'lda ishga tushiring va xatoni ko'ring: `gz run --rm backup`.
3. Ko'p uchraydigan sabab: disk to'lgan yoki postgres ishlamayapti.

## restore-test: tiklash sinovi o'tmagan

1. Qo'lda ishga tushiring: `guzar-verify-backup`. Xato matni Telegram'ga ham boradi.
2. "SHA256 mos emas": fayl buzilgan. Oldingi kunlik nusxani tekshiring va disk holatini ko'ring.
3. Cron bormi: `crontab -l | grep verify-backup` (har yakshanba 04:30).

## cert: SSL sertifikat tugayapti

Tashqi sertifikat `*.katdpi.uz` OPNsense'da (Let's Encrypt, DNS-01). Bu barcha katdpi saytlariga
tegishli.

1. Hozirgi sertifikat: `echo | openssl s_client -connect <domen>:443 -servername <domen> 2>/dev/null | openssl x509 -noout -subject -issuer -dates`.
2. OPNsense → Services → ACME Client → Certificates va Log Files: yangilash xatosi. Odatda DNS API
   kaliti eskirgan bo'ladi. Kalitni yangilab, "Issue/Renew" ni bosing.
3. Alohida serverga ko'chilganda sertifikatni Guzar'ning Caddy konteyneri o'zi oladi, bu bo'lim
   kerak bo'lmaydi.

## sync-parked: kassa hodisalari navbatda qolgan

Kassadan kelgan hodisa bulutda hali yo'q yozuvga (masalan, yangi mahsulotga) ishora qilsa, u
"parked" holatda kutadi va keyingi sinxronda qayta uriniladi. Ko'p yoki uzoq kutish: kassa
sinxronlashni to'xtatgan yoki ma'lumot buzilgan.

```bash
docker exec mezon-postgres psql -U mezon_admin -d mezon_cloud -c \
  "select organization_id, store_id, missing_ref_entity, count(*), max(attempts) from cloud_sync_parked where status = 'parked' group by 1,2,3 order by 4 desc limit 20;"
```

1. Bitta do'kon bo'lsa: shu do'kon kassasi internetga ulanganini va oxirgi sinxron vaqtini kabinetda
   tekshiring.
2. Hammasida bo'lsa: `gz logs --tail=200 cloud | grep -i sync`.
3. Yozuvlarni qo'lda o'chirmang: ular kassa ma'lumoti. Dasturchiga yuboring.

## telegram-queue: bot xabarlari yetkazilmayapti

```bash
docker exec mezon-postgres psql -U mezon_admin -d mezon_cloud -c \
  "select kind, status, last_error, count(*) from cloud_telegram_deliveries where updated_at_ms > (extract(epoch from now()) * 1000 - 86400000) group by 1,2,3 order by 4 desc;"
```

1. `last_error` da `401`/`Unauthorized`: bot tokeni noto'g'ri yoki bekor qilingan, `deploy/.env` dagi
   `TELEGRAM_BOT_TOKEN` ni tekshiring.
2. `403`/`blocked`: foydalanuvchi botni bloklagan, bu normal holat.
3. Tarmoq xatolari: serverdan `curl -sI https://api.telegram.org` ishlayaptimi.

## Bazani tiklash

To'liq tartib `BACKUP-RESTORE.md` da. Qisqasi:

```bash
ls -t /www/backup/guzar/*.dump* | head        # kerakli nusxani tanlang
gz stop cloud
gz run --rm --entrypoint /bin/sh backup /scripts/restore-pg.sh /backups/<fayl>
gz up -d
```

Diqqat: tiklash nusxadan keyin yozilgan ma'lumotlarni (buyurtmalar, sotuvlar) o'chiradi. Avval
kassalar sinxronlanganini tekshiring: kassada qolgan sotuvlar keyingi sinxronda qayta keladi.
Shifrlangan (`.age`) nusxa uchun maxfiy kalit kerak, u serverda saqlanmaydi.

## Server butunlay ishdan chiqsa

1. Yangi serverda Docker o'rnating va repo'ni clone qiling.
2. `deploy/.env` ni parol menejeridan tiklang (`CLOUD_DOMAIN` kerak bo'lsa yangilang).
3. `docker compose up -d --wait postgres`, keyin serverdan tashqaridagi (rclone) oxirgi nusxani
   tiklang, keyin `docker compose up -d --build`.
4. DNS'ni yangi IP'ga o'tkazing. Kassalar bulut manzilini o'zgartirmasa ham bo'ladi, agar domen
   o'zgarmagan bo'lsa.
5. Avto-deploy, monitoring va backup cron'larini `AAPANEL.md` bo'yicha qayta o'rnating.
