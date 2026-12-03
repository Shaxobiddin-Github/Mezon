# Jamoa uchun yo'riqnoma

Guzar ustida 4 kishi ishlaydi. Har kim o'z yo'nalishida, o'z papkalarida ishlaydi va
o'zgarishni faqat Pull Request (PR) orqali qo'shadi. To'liq talablar — "Guzar savdo
ekotizimi — Texnik topshiriq" (TZ-GUZAR-01), 4-bo'lim.

## Kim nimaga javob beradi

| Yo'nalish                   | Mas'ul       | GitHub                | Asosiy papkalar                                                                        | Issue belgisi    |
| --------------------------- | ------------ | --------------------- | -------------------------------------------------------------------------------------- | ---------------- |
| 1. Onlayn do'kon (ekranlar) | Diyorbek     | `@diyorb3k`           | `apps/admin/src/components/shop`, `PublicShopPage.tsx`, `OnlineShopView.tsx`           | `1-onlayn-dokon` |
| 2. Guzar APK (ekranlar)     | Javohir      | `@jsm020`             | `apps/guzar-app` (yangi)                                                               | `2-guzar-apk`    |
| 3. POS kassa                | Loyiha egasi | `@Shaxobiddin-Github` | `apps/desktop`, `apps/hub`, `apps/pos`, `apps/android`                                 | `3-pos-kassa`    |
| 4. Domen, server va backend | Suxrob       | `@SuxrobUzb`          | `apps/cloud` (shu jumladan `src/delivery`), `packages/db-cloud`, `deploy/`, `.github/` | `4-domen-server` |

**Backend qoidasi:** bulut serverining hamma kodi (`apps/cloud`, `packages/db-cloud`) Suxrobda.
Diyorbek va Javohir ekranlarni yozadi va API'ni chaqiradi; yangi API kerak bo'lsa,
issue ochib Suxrobga yozadi. API tayyor bo'lguncha ekran sinov ma'lumoti bilan yoziladi.
Kassa hub'i (`apps/hub`) loyiha egasida qoladi.

Papkalar egasi `.github/CODEOWNERS` faylida yozilgan. Boshqa yo'nalish papkasiga
tegsangiz, PR avtomatik o'sha egaga ko'rib chiqishga boradi.

## Birinchi marta sozlash (bir marta)

1. GitHub'dagi taklifni qabul qiling (emailga keladi yoki github.com/notifications).
2. O'rnating: [Node.js 24](https://nodejs.org) (`.nvmrc` dagi versiya), Git, Docker
   Desktop (bulut testlari uchun PostgreSQL shu orqali ishlaydi).
3. pnpm ni yoqing va kodni oling:

   ```powershell
   corepack enable
   git clone https://github.com/Shaxobiddin-Github/Mezon.git
   cd Mezon
   pnpm install
   pnpm verify
   ```

   `pnpm verify` oxirigacha yashil o'tsa, hammasi tayyor.

## Har bir vazifa uchun ish tartibi

1. **Vazifani oling.** GitHub → Issues → o'z belgingiz (masalan, `1-onlayn-dokon`).
   Issue sizga biriktirilgan bo'ladi.
2. **Yangi tarmoq oching** — har doim yangilangan `main` dan:

   ```powershell
   git checkout main
   git pull
   git checkout -b diyorbek/bozor-bosh-sahifa
   ```

   Nom: `<ismingiz>/<qisqa-nom>`.

3. **Ishlang va tez-tez commit qiling.** Commit xabari o'zbekcha, nima qilinganini aytadi.
4. **Yuborishdan oldin tekshiring:** `pnpm verify`. Qizil bo'lsa, tuzating.
5. **Yuboring va PR oching:**

   ```powershell
   git push -u origin diyorbek/bozor-bosh-sahifa
   ```

   GitHub'da "Compare & pull request" tugmasi chiqadi. PR shablonini to'ldiring,
   tavsifga `Closes #<issue raqami>` yozing.

6. **CI va ko'rib chiqish.** CI 15–25 daqiqada tekshiradi. Yashil bo'lsa va ko'rib
   chiquvchi tasdiqlasa, PR `main` ga qo'shiladi (squash). Izoh qoldirilsa — tuzatib,
   shu tarmoqqa yana push qiling, PR o'zi yangilanadi.

`main` ga to'g'ridan-to'g'ri push qilib bo'lmaydi: faqat PR, faqat yashil CI va
kamida bitta tasdiq bilan.

## Qoidalar (buzilsa PR qabul qilinmaydi)

- **Pul** faqat tiyinda butun son (`bigint` yoki raqamli satr). `float` yo'q.
- **Matn** kodda yozilmaydi: hammasi `packages/i18n` da, 3 tilda (uz-Latn, uz-Cyrl, ru).
- **Maxfiy narsa yo'q:** token, parol, kalit, `.env` fayli hech qachon commit
  qilinmaydi. Repo ochiq — hamma ko'radi.
- **API o'zgarishi** `packages/contracts` da. Bu fayl hamma uchun umumiy: o'zgartirishdan
  oldin issue'da kelishib oling.
- **Test:** yangi funksiyaga test. Pul, ombor va sinxron kodi testsiz qabul qilinmaydi.
- **Bitta PR — bitta vazifa.** Katta ishni bir necha PR ga bo'ling.

## Savol bo'lsa

Issue ichida izoh yozing yoki loyiha egasiga murojaat qiling. Boshqa yo'nalish bilan
bog'liq savol — o'sha yo'nalish issue'siga izoh, egasini `@login` bilan belgilang.
