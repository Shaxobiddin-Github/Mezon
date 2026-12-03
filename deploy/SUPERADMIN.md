# Guzar platforma superadmini

Superadmin butun platformani boshqaradi: barcha tashkilotlar va do'konlar, bloklash, litsenziya va hisob-fakturalar, egalar parolini tiklash, istalgan tashkilot kabinetiga kirish. Shuning uchun u oddiy kabinet foydalanuvchisidan butunlay ajratilgan.

## Qanday himoyalangan

| Narsa            | Qanday                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hisob            | Faqat serverda, CLI orqali yaratiladi. Veb-panelda ro'yxatdan o'tish ham, superadmin qo'shish ham yo'q.                                                             |
| Kirish           | Parol (Argon2id) va 6 xonali kod (TOTP: Google Authenticator, Aegis, 1Password). Kod bir marta qabul qilinadi.                                                      |
| Qulflash         | 5 ta xato urinishdan keyin 15 daqiqa.                                                                                                                               |
| Sessiya          | Token 10 daqiqa yashaydi, sessiya 8 soatdan keyin tugaydi. Har bir so'rovda sessiya bazadan tekshiriladi: chiqish yoki o'chirish darhol kuchga kiradi.              |
| Token            | Alohida sir (`PLATFORM_JWT_SECRET`) va alohida auditoriya. Kabinet tokeni panelda, panel tokeni kabinetda ishlamaydi.                                               |
| Baza             | Alohida `mezon_platform` roli va alohida ulanish. Kabinet ishlatadigan `mezon_app` roli `platform_*` jadvallarini umuman ko'ra olmaydi.                             |
| Audit jurnali    | Har bir harakat (va xato kirish urinishlari) `platform_audit_log` ga yoziladi: kim, qachon, qaysi IP, nima, sabab. Yozuvni o'zgartirib ham, o'chirib ham bo'lmaydi. |
| IP ro'yxati      | Ixtiyoriy: `PLATFORM_ALLOWED_IPS` berilsa, panel faqat shu manzillardan ochiladi.                                                                                   |
| O'chirib qo'yish | `.env` da sozlamalar bo'lmasa, panel API'si umuman mavjud emas (404).                                                                                               |

## Yoqish (bir marta)

Buyruqlar `deploy/` papkasida bajariladi.

1. `.env` ga ikkita qiymat qo'shing. Ikkalasini ham serverda yarating, hech kimga yubormang:

   ```bash
   echo "MEZON_PLATFORM_DB_PASSWORD=$(openssl rand -hex 24)" >> .env
   echo "PLATFORM_JWT_SECRET=$(openssl rand -hex 32)" >> .env
   ```

   `PLATFORM_JWT_SECRET` hech qachon `JWT_SECRET` bilan bir xil bo'lmasin (bir xil bo'lsa, server ishga tushmaydi).

2. Yangi versiyani ko'taring:

   ```bash
   docker compose up -d --build
   ```

   Qo'lda SQL yozish kerak emas. Migratsiya qadami `mezon_platform` rolini yaratadi va har safar `mezon_app` hamda `mezon_platform` parollarini `.env` dagi qiymatlarga tenglashtiradi. Keyinchalik `.env` da parolni o'zgartirsangiz, yana shu buyruqning o'zi kifoya: baza o'zi moslashadi.

3. Birinchi superadminni yarating:

   ```bash
   docker compose exec cloud node apps/cloud/dist/cli/superadmin.js create --login suxrob --name "Suxrob"
   ```

   Buyruq parolni, autentifikator sirini va `otpauth://` havolasini **bir marta** ko'rsatadi. Ikkalasini darhol parol menejeriga saqlang, sirni autentifikator ilovasiga qo'shing.

## Panelga kirish

Panel shu domenning `/admin` manzilida. Kirish sahifasi butun sayt uchun bitta: login va parolni odatdagi kirish sahifasiga yozasiz, tizim sizni platforma xodimi deb tanisa, autentifikator ilovasidagi 6 xonali kodni so'raydi va panelni ochadi. Kodsiz sessiya berilmaydi.

Tekshirish: `docker compose logs cloud | grep -i platform`. "Platform panel is OFF" degan qator chiqsa, `.env` dagi `MEZON_PLATFORM_DB_PASSWORD` bo'sh yoki migratsiya qadami ishlamagan (`docker compose logs migrate`). Bu holatda kassalar va kabinet odatdagidek ishlayveradi, faqat panel o'chiq bo'ladi.

## Superadminlarni boshqarish

Birinchi superadmin faqat server buyrug'i bilan yaratiladi. Keyingi xodimlarni panelning **Xodimlar** bo'limidan qo'shish, parol va kodini yangilash, o'chirish va yoqish mumkin: har bir amal sabab va yangi 6 xonali kod so'raydi, jurnalga yoziladi, parol va QR kod faqat bir marta ko'rsatiladi. O'z hisobingizni paneldan o'zgartirib bo'lmaydi. Quyidagi buyruqlar zaxira yo'l bo'lib qoladi (masalan, hech kim kira olmay qolsa):

Har bir xodimning roli bor, uni qo'shishda tanlaysiz va keyin **Xodimlar** bo'limida o'zgartirasiz (rol o'zgarsa, o'sha xodimning ochiq sessiyalari yopiladi):

- **Kuzatuvchi**: hammasini ko'radi, hech narsani o'zgartira olmaydi.
- **Operator**: hammasini ko'radi, murojaat yozadi, foydalanuvchi parolini yangilaydi, foydalanuvchi va kassani bloklaydi yoki ochadi.
- **Superadmin**: hamma narsa, jumladan sozlamalar, xodimlar, litsenziya, hisob-fakturalar, tashkilotni bloklash va uning kabinetiga kirish.

Huquq serverda tekshiriladi: roli yetmagan so'rov `403 ROLE_FORBIDDEN` bilan rad etiladi va jurnalga "Ruxsatsiz amalga urinish" deb yoziladi. Server buyrug'i bilan yaratilgan hisob har doim superadmin bo'ladi.

```bash
docker compose exec cloud node apps/cloud/dist/cli/superadmin.js list
docker compose exec cloud node apps/cloud/dist/cli/superadmin.js reset   --login suxrob   # yangi parol va yangi kod siri
docker compose exec cloud node apps/cloud/dist/cli/superadmin.js disable --login suxrob   # barcha sessiyalari yopiladi
docker compose exec cloud node apps/cloud/dist/cli/superadmin.js enable  --login suxrob
```

Telefon yo'qolsa yoki parol unutilsa: `superadmin reset`. Xodim ketganda: `superadmin disable`.

## Muhim eslatmalar

- **`PLATFORM_JWT_SECRET` ni o'zgartirsangiz**, saqlangan kod sirlari ochilmay qoladi va hech kim kira olmaydi. Keyin har bir superadmin uchun `superadmin reset` qiling.
- **Tashkilotni bloklash** kabinetga kirishni, ochiq kabinetlarni, onlayn do'konni va kassalarning bulut bilan almashinuvini to'xtatadi. Kassa oflayn rejimda sotishda davom etadi; blokdan chiqarilgach, to'plangan ma'lumot o'zi yuboriladi.
- **Tashkilotga kirish** 30 daqiqalik, yangilanmaydigan kabinet tokenini beradi. Superadmin shu vaqt ichida egasi ko'radigan hamma narsani ko'radi va o'zgartira oladi. Har bir kirish sababi bilan jurnalga yoziladi.
- **IP manzil.** Jurnaldagi IP va `PLATFORM_ALLOWED_IPS` serverga yetib kelgan mijoz manzilidan olinadi. Server proksi ortida tursa va haqiqiy mijoz manzili uzatilmasa, jurnalda proksi manzili ko'rinadi, IP ro'yxati esa hammani rad etadi (xavfsiz tomonga xato).
- Parol va kod siri hech qachon log yoki jurnalga yozilmaydi; egasi uchun yaratilgan vaqtinchalik parol ham faqat bir marta, superadminning ekranida ko'rinadi.
