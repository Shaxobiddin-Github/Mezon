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

Baza `mezon_kassa1_data` volumida (`/data/hub.db`). Kassa serverining o'z zaxira xizmati izchil
nusxani `/data/backups` ga yozadi:

```
docker exec -e HUB_ADMIN_USERNAME=owner -e HUB_ADMIN_PIN mezon-kassa-1   node dist/cloud-kassa-admin.js backup
```

Buni har kuni (cron) ishga tushiring va `/data/backups` papkasini serverdan tashqariga ham
ko'chiring.
