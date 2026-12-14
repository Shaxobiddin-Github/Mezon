# O'zbekiston do'konlariga aslida nima kerak — o'rganish (2026-11-22)

Manba: ochiq internet (rasmiy sahifalar, yangiliklar, bozor tadqiqotlari). Do'kon egalari bilan
to'g'ridan-to'g'ri so'rov yo'q, shuning uchun "og'riqlar" qismi qisman bilvosita xulosa.

## 1. Bozor qanday

- Chakana savdoning ~82% kichik va mikro korxonalarda. Yirik korxonalar atigi 424 ta.
- Zamonaviy tarmoqlar (Korzinka, Makro, Havas, OLMA) bozorning ~12–20% qismini egallaydi.
  Qolgani bozorlar, mahalladagi do'konlar va an'anaviy savdo.
- Oziq-ovqat do'konlari ~15 ming ta. Shundan tarmoqlarga atigi ~1300 tasi tegishli.
- Mahalla do'konlari har bir shahardagi eng katta toifa: barcha savdo nuqtalarining uchdan biridan ko'pi.
- Tarmoqlar mahallaga kirib kelmoqda ("Korzinka Mahalla", OLMA 350+ do'kon).
  Prezident viloyatlarga Migros ochishni taklif qildi (2026-11-20).
  **Xulosa:** kichik do'konga raqobatda turish uchun arzon va oddiy raqamli vosita kerak.

**Bizning mijoz:** mahalla do'koni, minimarket, 1–3 filialli kichik tarmoq.
Bu bozorning eng katta qismi.

## 2. Davlat talablari (majburiy, rad qilib bo'lmaydi)

| Talab | Qachondan | Do'konga ta'siri |
|---|---|---|
| Onlayn-NKM / virtual kassa, fiskal chek QR bilan | amalda | Fiskal modulsiz sotish mumkin emas |
| Muddati o'tgan tovar kassada bloklanadi (DataMatrix → Asl Belgisi) | 2026-03-01 | Markirovkali tovar skaner qilinishi shart |
| Ba'zi MXIK kodlar faqat naqdsiz (~28 ming pozitsiya, ~7%) | 2026-04-01 | Aralash savatda 2 ta chek |
| Yagona UzQR bilan to'lov qabul qilish majburiy (yuridik shaxslar uchun) | 2026-07-01 | Komissiya 0,65%; 265 ming+ tadbirkor ulangan |
| YaTT va o'zini o'zi band qilganlar uchun aylanma soliq 1% (1 mlrd gacha) va QR majburiyati | 2026-01-01 | Kichiklar ham raqamlashmoqda |
| Soddalashtirilgan QQS 6% (savdo, ixtiyoriy) | 2026-06-01 | Soliq sozlamasi moslashuvchan bo'lishi kerak |
| Markirovka kengaymoqda: suv/ichimlik, kosmetika, yog' (2027), zargarlik (loyiha) | bosqichma-bosqich | Skaner va Asl Belgisi bilan ishlash muhim bo'lib boradi |

## 3. Do'kon egalarining asosiy og'riqlari

1. **Soliq/kassa talablariga ulgurish.** Qoidalar har yarim yilda o'zgaradi. Kassa avtomatik
   moslashishi kerak: taqiqlangan MXIK, muddati o'tgan tovar, ikki chek.
2. **Nasiya (qarz daftari).** Mahalla do'konining yuragi. Alohida ilovalar bor (pDaftar, Javon),
   ya'ni talab bor. Kerak bo'lgani: kimga, qancha, qachon qaytaradi, SMS/Telegram eslatma.
3. **Kassir/sotuvchi o'g'irligi va kamomad.** Chekisiz sotish, almashtirib sotish.
   Supermarketlarda bir do'kon oyiga ~6,6 mln so'm yo'qotadi. Ega do'konda bo'lmaganida
   telefondan nazorat qilishni xohlaydi.
4. **Qoldiq va buyurtma.** Tugayotgan tovarni bilish, yetkazib beruvchiga buyurtma berish,
   yetkazib beruvchiga qarz.
5. **To'lov turlari ko'p:** naqd, Uzcard/Humo terminal, Click/Payme/Uzum QR, UzQR.
   Kunlik kassa bilan solishtirish og'ir.
6. **Onlayn savdo Telegram orqali.** Telegramdan 70%+ aholi foydalanadi. Kichik do'kon Uzum/Ozon'ga
   chiqmaydi, lekin Telegram bot yoki mini-app orqali buyurtma oladi.
7. **Internet va svet uziladi.** Kassa oflayn ishlashi shart.
8. **Narx.** Kichik do'kon katta oylik obunaga pul to'lamaydi (bozorda 199 ming so'mlik "bir martalik" dasturlar sotiladi).

## 4. Guzar'da nima bor, nima yo'q

| Ehtiyoj | Guzar holati |
|---|---|
| Oflayn ishlaydigan kassa | ✅ bor (hub + SQLite, bulutga keyin sync) |
| Nasiya, qarz limiti | ✅ bor (`debtBalance`, `creditLimit`). Eslatma yuborish yo'q |
| Yetkazib beruvchilar, qoldiq, min. qoldiq | ✅ bor (supplier, stock, `minStock`) |
| Muddati (expiry) nazorati | ✅ bor (`expiryDateMs`, ogohlantirish) |
| Tarozi tovarlari (kg) | ✅ bor |
| Egasi uchun telefondan nazorat | ✅ kabinet + Telegram hisobot (bot token kutilmoqda) |
| Audit (kim nima qildi) | ✅ bor |
| Telefon kassa (APK) | ✅ PR #45 |
| **Fiskal modul / virtual kassa drayveri** | ⚠️ navbat va servis bor, haqiqiy drayver v2 |
| **Asl Belgisi markirovka (haqiqiy ulanish)** | ⚠️ servis skeleti bor, ulanish v2 |
| **Taqiqlangan MXIK → faqat naqdsiz / 2 chek** | ❌ yo'q |
| **UzQR / Click / Payme / Uzum QR** | ❌ yo'q (faqat to'lov turi sifatida qayd) |
| **Telegram do'kon / web-shop (F5)** | ❌ yo'q |
| **Nasiya bo'yicha mijozga SMS/Telegram eslatma** | ❌ yo'q |

## 5. Tavsiya: ustuvorlik tartibi

1. **Pilot (hozir):** bor narsani 2–3 mahalla do'konida sinash (#42–#46 merge qilingandan keyin).
   Egalarga beriladigan 5 ta savol pastda.
2. **Qonuniylik (v2 boshida, eng muhimi):** fiskal modul yoki virtual kassa provayderi bilan
   rasmiy integratsiya, taqiqlangan MXIK ro'yxati va ikki chek, Asl Belgisi.
   Bularsiz do'kon Guzar'ni asosiy kassa sifatida ishlata olmaydi.
   API'larni o'ylab topmaymiz: provayderning rasmiy hujjati va shartnomasi kerak.
3. **UzQR to'lov:** endi majburiy. Kassada summa bilan QR chiqarish va to'lov holatini olish.
   Bank yoki provayder hujjati kerak.
4. **Nasiya eslatmalari Telegram orqali.** Bot allaqachon rejada, arzon va mijozga katta foyda.
5. **Telegram mini-app do'kon (F5 o'rniga yoki uning birinchi qadami):** web-shopdan ko'ra
   O'zbekistonga mos. Kassadagi tovarlar va qoldiqdan avtomatik.
6. **Kassir nazorati:** chek bekor qilish, chegirma va qaytarishlar haqida egaga darhol Telegram xabari.

## 6. Pilotda do'kon egalariga beriladigan savollar

1. Hozir qaysi kassa yoki dastur, qaysi fiskal provayder ishlatasiz? Oyiga qancha to'laysiz?
2. Nasiya daftaringizda nechta odam bor? Qanday eslatasiz?
3. Kamomad yoki sotuvchi bilan muammo bo'lganmi? Qanday bilib qoldingiz?
4. To'lovlarning taxminan qancha qismi naqd, qancha qismi karta va QR?
5. Telegram orqali buyurtma olasizmi? Qancha?

## Manbalar

- Onlayn-NKM 2026 talablari: https://buxgalter.uz/oz/publish/doc/text214454_2026_yil_1_apreldan_boshlab_yangi_talablar_buyicha_onlayn-nkt_bilan_qanday_ishlash_kerak
- Onlayn NKM texnik talablari: https://lex.uz/acts/-4603329
- Muddati o'tgan tovar bloki: https://gov.uz/ru/soliq/news/view/93824
- Faqat naqdsiz MXIK: https://gov.uz/ru/soliq/news/view/149988 , https://24.kg/ekonomika/368472_s1aprelya_chast_platejey_vuzbekistane_stala_tolko_beznalichnoy/
- UzQR: https://kun.uz/ru/news/2026/07/03/v-uzbekistane-zapushchen-uzqr-otvety-na-glavnyye-voprosy-ce5d99 , https://uz.kursiv.media/2026-06-23/komissii-dlya-pokupatelej-ne-budet-czb-raskryl-usloviya-raboty-uzqr/
- Soliq 1% va QR (YaTT): https://anhor.uz/news/s-2026/ ; QQS 6%: https://bes.media/news/uproshenniy-nds-po-stavke-6-vvedut-dlya-kafe-torgovli-i-uslug-v-uzbekistane/
- Markirovka: https://everyday.uz/business/18406-post.html , https://www.spot.uz/ru/2026/02/16/marking-international , https://www.gazeta.uz/ru/2026/07/09/gold/
- Bozor tuzilishi: https://nuz.uz/2026/09/02/deficzit-uzbekistanu-ne-grozit-torgovlya-czvetet-i-pahnet/ , https://getrelog.com/ru/blog/issledovanie-relog-b2b-dostavka-fmcg-produkcii-na-posledney-mile-v-uzbekistane-20242025-godah , https://spark.ru/startup/planogramma/blog/358881/rinki-ritejla-kazahstana-i-uzbekistana-dva-puti-rosta , https://gazeta.uz/ru/2026/11/20/migros
- Kassadagi o'g'irlik: https://www.gazeta.uz/ru/2023/10/04/soft-business-group/
- Raqobatchilar: BILLZ (TBC Uzbekistan sotib oldi) https://www.marketscreener.com/quote/stock/TBC-BANK-GROUP-PLC-30519069/news/TBC-Bank-acquires-majority-stake-in-BILLZ-Uzbekistan-s-leading-retail-management-SaaS-platform-50352381/
- Nasiya ilovalari: https://apps.apple.com/py/app/pdaftar-business-and-finance/id6511237681 , https://apps.apple.com/mx/app/javon/id6737464513
- Telegram auditoriyasi: https://www.trade.gov/country-commercial-guides/uzbekistan-ecommerce
