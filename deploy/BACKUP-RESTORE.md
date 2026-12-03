# Guzar Cloud Zaxiralash va Qayta Tiklash Qo‘llanmasi

Ushbu qo‘llanma Guzar bulut serveridagi PostgreSQL 18 ma’lumotlar bazasini va bulut kassalar (SQLite) bazasini avtomatik zaxiralash, shifrlash, boshqa joyga ko‘chirish, yaxlitlikni tekshirish va favqulodda vaziyatda qayta tiklash tartibini belgilaydi.

---

## 1. Zaxiralash (Backup)

Zaxiralash skripti: `deploy/scripts/backup-pg.sh`.

### Asosiy xususiyatlari:

1. `pg_dump -Fc`: PostgreSQL siqilgan custom formatida to‘liq nusxa olinadi.
2. **SHA256 tekshiruv yig‘indisi**: Har bir nusxa uchun alohida `.meta.json` fayl yaratilib, fayl nomi, sanasi, hajmi va SHA256 xeshi saqlanadi.
3. **Avtomatik rotatsiya**: Belgilangan saqlash muddatidan eski zaxira fayllari avtomatik tozalanadi.
4. **Bulut kassalar**: har bir bulut kassaning `hub.db` bazasidan `sqlite3 .backup` bilan izchil nusxa olinadi (kassa ishlab turganda ham) va `PRAGMA integrity_check` bilan tekshiriladi.
5. **Shifrlash** (ixtiyoriy, tavsiya etiladi): nusxalar [age](https://age-encryption.org) ochiq kaliti bilan shifrlanadi; yopiq kalit serverda turmaydi (1.1-bo‘lim).
6. **Boshqa joyga nusxa** (ixtiyoriy, tavsiya etiladi): `rclone` orqali S3, SFTP, Google Drive va boshqalarga (1.2-bo‘lim).
7. Fayllar faqat egasi o‘qiy oladigan qilib yoziladi (`umask 077`): nusxa ichida mijozlarning telefon raqamlari bor.

Zaxira compose'dagi `backup` xizmati bilan olinadi. Bu bir martalik konteyner: u ishlayotgan bazaga ulanadi va `up` bilan ishga tushmaydi. Nusxalar `deploy/backups/` papkasiga tushadi (u gitignore'da; boshqa joy kerak bo'lsa, `.env` da `MEZON_BACKUP_DIR` ni o'zgartiring). Standart holatda oxirgi 30 kunlik nusxa saqlanadi (`MEZON_BACKUP_RETENTION_DAYS=29`).

Quyidagi buyruqlar `deploy/` papkasida bajariladi. Cloudflare Tunnel variantida har bir `docker compose` dan keyin `-f docker-compose.yml -f docker-compose.tunnel.yml` ni yozing. Bulut kassa ishlatilsa, `-f docker-compose.kassa.yml` ni ham qo‘shing: shunda kassa bazasi ham nusxaga kiradi (har bir kassa uchun `docker-compose.kassa.yml` dagi `backup` xizmatiga bitta qator).

### 1.1. Shifrlash (age)

Kalit juftini **o‘z kompyuteringizda** yarating (serverda emas). `age` o‘rnatilmagan bo‘lsa, serverdagi zaxira obrazidan foydalanish mumkin, lekin chiqqan yopiq kalitni serverda qoldirmang:

```bash
docker compose run --rm --entrypoint age-keygen backup
```

Natijada ikki qator chiqadi: `# public key: age1...` (ochiq kalit) va `AGE-SECRET-KEY-1...` (yopiq kalit). Yopiq kalitni parol menejeriga va qog‘ozga yozib, serverdan tashqarida saqlang: usiz shifrlangan nusxani hech kim, shu jumladan siz ham ocholmaysiz. Ochiq kalitni `deploy/.env` ga yozing:

```bash
deploy/scripts/env-sync.sh --set MEZON_BACKUP_AGE_RECIPIENT=age1...
```

Skript yopiq kalitni (`AGE-SECRET-KEY-...`) qabul qilmaydi, qiymatni ekranga chiqarmaydi.

Shundan keyin nusxalar `mezon_cloud_<sana>.dump.age` va `kassa_<nom>_<sana>.sqlite.age` ko‘rinishida saqlanadi. Kalit berilmasa, skript har safar `backups are NOT encrypted` deb ogohlantiradi.

### 1.2. Boshqa joyga nusxa (rclone)

`deploy/backup-config/rclone.conf` faylini yarating (papka gitignore'da). Sozlash uchun:

```bash
mkdir -p backup-config
docker run --rm -it -v "$PWD/backup-config:/config/rclone" rclone/rclone config
```

Masalan `offsite` nomli remote yarating, keyin `deploy/.env` ga:

```
MEZON_BACKUP_RCLONE_REMOTE=offsite:guzar-backups
```

Har zaxiradan keyin yangi fayllar o‘sha joyga ko‘chiriladi (`rclone copy`: u yerda hech narsa o‘chirilmaydi, faqat saqlash muddatidan eski fayllar tozalanadi). Sozlanmasa, skript `backups stay on this server only` deb ogohlantiradi. Tashqariga faqat shifrlangan fayllar (`*.age`) va ularning `*.meta.json` fayllari ko‘chiriladi: papkadagi eski shifrsiz nusxalar va jurnallar serverda qoladi. Shifrlash kaliti berilmagan bo‘lsa, skript nusxani serverda saqlaydi, tashqariga hech narsa yubormaydi va xato bilan tugaydi (kod 3).

### Qo‘lda ishga tushirish:

```bash
docker compose run --rm backup
```

### Cron orqali har kuni avtomatik ishga tushirish (Toshkent vaqti bilan 03:00, server UTC bo'lsa):

```crontab
0 22 * * * cd /home/<user>/guzar/deploy && docker compose run --rm -T backup >> /home/<user>/mezon-backup.log 2>&1
```

---

## 2. Qayta tiklash (Restore)

Qayta tiklash skripti: `deploy/scripts/restore-pg.sh`.

### Asosiy xususiyatlari:

1. **Yaxlitlik kafolati**: Faylni tiklashdan oldin `.meta.json` ichidagi SHA256 bilan faylning haqiqiy xeshi solishtiriladi. Agar fayl shikastlangan yoki o‘zgartirilgan bo‘lsa, tiklash darhol to‘xtatiladi.
2. `--clean --if-exists`: Mavjud jadvallarni xavfsiz tozalab, zaxiradagi holatga to‘liq qaytaradi.

### Muhim: rollar zaxirada bo'lmaydi

`pg_dump` faqat bazani saqlaydi. Rollar (`mezon_app`, `mezon_auth_owner` va boshqalar) server darajasida turadi va nusxaga kirmaydi. Ularni `init-db/01-init-roles.sh` PostgreSQL **birinchi marta** ishga tushganda yaratadi. Shuning uchun yangi serverda tartib quyidagicha:

```bash
docker compose up -d --wait postgres     # 1. rollar yaratiladi
docker compose run --rm --entrypoint /bin/sh backup /scripts/restore-pg.sh /backups/mezon_cloud_20261114_030000Z.dump   # 2. tiklash
docker compose up -d                     # 3. qolgan xizmatlar (migrate bo'sh o'tadi)
```

Ishlab turgan serverda tiklash uchun faqat 2-qadam bajariladi, keyin `docker compose restart cloud`.

### Shifrlangan nusxani tiklash

Yopiq kalitni vaqtincha `deploy/backup-config/age-key.txt` ga yozing (`chmod 600`), tiklash buyrug‘ida `.dump.age` faylni ko‘rsating va tugagach kalitni serverdan o‘chiring:

```bash
docker compose run --rm --entrypoint /bin/sh backup /scripts/restore-pg.sh /backups/mezon_cloud_20261114_030000Z.dump.age
rm backup-config/age-key.txt
```

### Bulut kassani tiklash

Kassa bazasi bitta fayl: `hub.db`. Kassani to‘xtating, nusxani (shifrlangan bo‘lsa, avval ochib) volumga qo‘ying va kassani qayta ishga tushiring:

```bash
docker compose -f docker-compose.yml -f docker-compose.kassa.yml stop kassa-1
docker compose -f docker-compose.yml -f docker-compose.kassa.yml run --rm --entrypoint /bin/sh backup -c '
  set -eu
  f=/backups/kassa_kassa-1_20261114_030000Z.sqlite
  [ -f "$f.age" ] && age -d -i /backup-config/age-key.txt -o /tmp/hub.db "$f.age" || cp "$f" /tmp/hub.db
  rm -f /kassa-data/kassa-1/hub.db-wal /kassa-data/kassa-1/hub.db-shm
  cp /tmp/hub.db /kassa-data/kassa-1/hub.db && chown 1000:1000 /kassa-data/kassa-1/hub.db'
docker compose -f docker-compose.yml -f docker-compose.kassa.yml start kassa-1
```

`KASSA1_DATA_KEY` o‘zgarmagan bo‘lishi kerak: bazadagi maxfiy maydonlar shu kalit bilan shifrlangan.

Bu tartibni CI har PR'da tekshiradi (`deploy-images.yml`). U migratsiya qilingan bazadan zaxira oladi, yangi serverga tiklaydi va jadvallar hamda RLS policy'lar soni o'zgarmaganini, API qayta ishga tushishini tasdiqlaydi.

---

## 3. Xavfsizlik qoidalari

- Parollar va maxfiy kalitlar skriptlarga qattiq yozilmaydi, faqat muhit o‘zgaruvchilaridan (`MEZON_POSTGRES_ADMIN_PASSWORD`) olinadi.
- Zaxira nusxalari serverdan tashqaridagi alohida xavfsiz xotiraga muntazam ko'chirilishi **kerak** (1.2-bo‘lim): server diski buzilsa, shu serverdagi nusxalar ham yo'qoladi.
- Nusxalarni shifrlang (1.1-bo‘lim): ichida mijozlarning shaxsiy ma'lumotlari bor. Yopiq kalit serverda saqlanmaydi.
- Oyiga bir marta tiklashni sinab ko‘ring: sinalmagan zaxira zaxira emas.

---

## 4. Migratsiyalarni qo‘llash (Database Migrations)

- Migratsiyalar ilova runtime konteynerida (`cloud`) EMAS, bir martalik alohida `migrate` konteynerida `DATABASE_ADMIN_URL` orqali bajariladi:
  ```bash
  docker compose run --rm migrate
  ```
  yoki ishlab chiqish/avtonom muhitda:
  ```bash
  pnpm --filter @mezon/cloud db:migrate
  ```
- `cloud` servisi runtime'da faqat cheklangan huquqli `mezon_app` (`DATABASE_URL`) roli bilan ulanadi va unga hech qachon superuser/admin URL berilmaydi.
