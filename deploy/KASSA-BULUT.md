# Bulut kassa (kompyutersiz rejim) — serverga o'rnatish

Do'kon kompyuterisiz ishlaydi: kassa serveri (hub) shu serverda, telefon unga internet orqali
ulanadi. Har bir do'kon uchun alohida konteyner, alohida baza (volume) va alohida domen.

## 1. Sozlamalar (`deploy/.env`, repoga hech qachon tushmaydi)

```
KASSA1_DOMAIN=non.guzar.uz
KASSA1_DATA_KEY=<openssl rand -base64 32 natijasi>
```

`KASSA1_DATA_KEY` bazadagi maxfiy ma'lumotlarni shifrlaydi. Uni yo'qotsangiz, telefonlarni qayta
ulash kerak bo'ladi; zaxira nusxasini xavfsiz joyda saqlang.

## 2. Ishga tushirish

```
docker compose -f docker-compose.yml -f docker-compose.tunnel.yml -f docker-compose.kassa.yml up -d --build kassa-1
```

Cloudflare'da yangi public hostname: `KASSA1_DOMAIN` → `http://kassa-1:47821`.

Tekshirish: `https://<KASSA1_DOMAIN>/lan/hello` javobida
`"fingerprint256":"origin:https://<KASSA1_DOMAIN>"` bo'lishi kerak.

> **Diqqat: `--remove-orphans` ishlatmang.** Bulutning boshqa buyruqlari (masalan PG zaxirasi)
> `docker-compose.kassa.yml` siz ishlaydi va "orphan container mezon-kassa-1" deb ogohlantiradi.
> Bu zararsiz, lekin `--remove-orphans` qo'shilsa kassa konteyneri o'chadi. Baza volumda qoladi,
> ammo telefonlar ulanolmay qoladi.

## 2b. Kabinetdan boshqarish (tavsiya: egasi server buyrug'isiz ishlaydi)

Shunda egasi kassani kabinetning o'zida ochadi: **Kompyutersiz kassa → ism va PIN → "Kassani
ochish"**. Kassa egasi yaratiladi, kabinetga ulanadi va telefon uchun kod chiqadi. Keyingi
telefonlar uchun kod ham shu yerdan, PIN bilan olinadi. 3–5-bo'limlar kerak bo'lmaydi.

`deploy/.env` ga qo'shing:

```
KASSA1_CONTROL_TOKEN=<openssl rand -hex 32 natijasi>
CLOUD_KASSA_URL=http://kassa-1:47822
CLOUD_KASSA_ORG_ID=<kassa egasining tashkilot ID si>
```

Tashkilot ID sini shu buyruq bilan bilib olasiz. Kerakli qatorni nomidan tanlang:

```
docker exec mezon-postgres psql -U mezon_admin -d mezon_cloud -c "SELECT id, name FROM cloud_organizations"
```

Keyin kassani va bulutni qayta ishga tushiring:

```
docker compose -f docker-compose.yml -f docker-compose.tunnel.yml -f docker-compose.kassa.yml up -d kassa-1 cloud
docker logs --tail=5 mezon-kassa-1
docker logs --tail=20 mezon-cloud-api
```

- Kassa logida `cabinet control on :47822` chiqishi kerak.
- Uchta qiymat birga beriladi. Bittasi bo'sh qolsa, bulut ishga tushmaydi va logda
  `must be set together` xatosi chiqadi.
- 47822 port faqat ichki Docker tarmog'ida turadi. Unga Cloudflare'da public hostname
  **bermang**. Cloudflare'da faqat `KASSA1_DOMAIN` → `http://kassa-1:47821` bo'ladi.
- Bu kanalda ham egasining PIN i so'raladi. Kassani faqat bir marta ochish mumkin, shuning uchun
  token bilan mavjud kassani egallab bo'lmaydi.

## 3. Egasini yaratish (bir marta)

PIN buyruq qatoriga yozilmaydi, muhit o'zgaruvchisi bilan beriladi:

```
docker exec -it -e HUB_OWNER_NAME="Ism Familiya" -e HUB_OWNER_USERNAME=owner -e HUB_OWNER_PIN mezon-kassa-1 \
  node dist/cloud-kassa-admin.js setup
```

(`-e HUB_OWNER_PIN` qiymatsiz yozilsa, Docker uni sizning terminalingizdagi o'zgaruvchidan oladi:
oldin `read -s HUB_OWNER_PIN; export HUB_OWNER_PIN`.)

## 4. Telefonni ulash

```
docker exec -it -e HUB_ADMIN_USERNAME=owner -e HUB_ADMIN_PIN mezon-kassa-1 \
  node dist/cloud-kassa-admin.js pairing-code
```

Chiqqan kod 10 daqiqa amal qiladi. Telefonda Guzar Kassa → "Bulut kassa (internet)" → manzil
(`non.guzar.uz`), kod va telefon nomi. Har bir telefon uchun yangi kod oling.

## 5. Bulut kabinetga bog'lash

Telefonda egasi sifatida kirib, Sozlamalar → Ulanishlar → "Bulut" orqali kabinet bilan
bog'lanadi (kompyuterdagi kassa bilan bir xil).

## 6. Zaxira

Baza kassa volumida (`/data/hub.db`; compose loyihasi nomi bilan, masalan
`mezon_mezon_kassa1_data`). Kassa serverining o'z zaxira xizmati izchil nusxani `/data/backups` ga
yozadi va oxirgi 10 tasini saqlaydi:

```
docker exec -e HUB_ADMIN_USERNAME=owner -e HUB_ADMIN_PIN mezon-kassa-1   node dist/cloud-kassa-admin.js backup
```

Kunlik (cron) ishga tushirish uchun:

- PIN'ni alohida faylda saqlang: faqat egasi o'qiy olsin (`chmod 600`). Docker guruhidagi
  foydalanuvchi amalda root'ga teng, shuning uchun bu faylni shu foydalanuvchida saqlash yetarli.
- PIN'ni `docker exec` ga muhit o'zgaruvchisi bilan bering, buyruq qatorida emas.
- Kassa 5 ta noto'g'ri kirishdan keyin akkauntni bloklaydi. Shuning uchun skript birinchi
  xatodan keyin to'xtasin va keyingi ishga tushishlarni o'tkazib yuborsin (masalan, `FAILED`
  belgi-fayli bilan). Sababi tuzatilgach, belgini qo'lda o'chiring.
- Nusxalarni `docker cp mezon-kassa-1:/data/backups ...` bilan serverga, keyin **serverdan
  tashqariga** ham ko'chiring (S3, rsync yoki rclone). Faqat shu serverda turgan nusxa server
  buzilsa yordam bermaydi.
- `KASSA1_DATA_KEY` ning nusxasini parol menejerida saqlang: kalitsiz zaxiradagi maxfiy
  ma'lumotlar ochilmaydi.
