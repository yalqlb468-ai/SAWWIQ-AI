# تشغيل واختبار النسخة محليًا — SAWWIQ AI

> **تحديث 24 ديسمبر 2025:** `/api/health` بقى يرجّع `status` و`ready` بس، ومابيكشفش أي أعلام إعداد. أي ذكر للأعلام القديمة (`orderStorageConfigured` وغيره) تحت ملغي.


الفرع: `fix/security-hardening` (مبني على `c1bd64a`). مش مدموج ومش منشور.

## 1) المتطلبات

- Node.js 22+
- (للاختبار في المتصفح) Chrome أو Chromium. لو المسار مش `/usr/bin/google-chrome`، اضبط `CHROME_PATH`.

## 2) التثبيت

```bash
npm install
```

## 3) تشغيل السيرفر

المشروع مش بيستخدم dotenv. استخدم `--env-file`:

```bash
cp .env.example .env      # املأ القيم
node --env-file=.env server.js
```

أو صدّر المتغيرات في الشِل مباشرة. الحد الأدنى للتشغيل الكامل:

```bash
SUPABASE_URL=https://xxx.supabase.co \
SUPABASE_SECRET_KEY=sb_secret_xxx \
SAWWIQ_ADMIN_KEY=مفتاح-طويل-عشوائي \
SAWWIQ_SESSION_SECRET=نص-عشوائي-طويل \
GROQ_API_KEY=gsk_xxx \
PORT=3000 node server.js
```

ثم:

```bash
curl -s localhost:3000/api/health
```

المتوقع: `orderStorageConfigured` و`adminConfigured` و`accountsConfigured` كلها `true`.

## 4) تشغيل الاختبارات

```bash
npm test              # 59 اختبار: API + حسابات + طلبات + إدارة + مساعد + Meta
npm run test:browser  # اختبار متصفح حقيقي 390×844
npm run test:all      # الاتنين مع بعض
```

الاختبارات **مستقلة تمامًا**: بتشغّل سيرفرات وهمية (Supabase / Meta / بريد) على بورتات عشوائية في الذاكرة. مفيش شبكة، ومفيش قاعدة بيانات، ومفيش مفاتيح حقيقية، ومفيش بيانات عملاء.

السكرين شوتس بتتكتب في `/downloads/sawwiq-e2e/` (أو `SHOTS_DIR`).

## 5) هيكل الاختبارات

```
test/
├── api.test.js               الحسابات، الجلسة، الطلبات، العزل، الإدارة، المساعد، CORS، البريد
├── meta.test.js              ربط Meta: الفلو الكامل، الحالات، الحذف، التشفير
├── meta-flag-off.test.js     الفلاج مقفول = 503 في كل المسارات
├── meta-failures.test.js     فشل التبديل، تطبيق تاني، فشل التجديد
├── browser.test.js           متصفح حقيقي 390px + فحص XSS
└── support/
    ├── harness.js            تشغيل السيرفر على بورت حر + عميل HTTP
    ├── mock-supabase.js      Auth Admin + PostgREST في الذاكرة
    ├── mock-meta.js          Graph API وهمي
    └── mock-mail.js          Webhook بريد وهمي
```

## 6) تشغيل الواجهة محليًا

`index.html` ملف واحد، وفيه:

```js
const API_BASE = "https://sawwiq-ai.onrender.com";
```

غيّرها إلى `http://localhost:3000`، وأضف أصل الواجهة إلى `SAWWIQ_EXTRA_ORIGINS`:

```bash
SAWWIQ_EXTRA_ORIGINS=http://localhost:8080
python3 -m http.server 8080
```

## 7) تفعيل ربط Meta محليًا

1. شغّل الـmigration على قاعدة **تجريبية** (مش الإنتاج):
   `migrations/2026-12-21_meta_oauth_hardening.sql`
2. متغيرات إضافية:

```bash
SAWWIQ_META_ENABLED=1
META_APP_ID=...
META_APP_SECRET=...
META_REDIRECT_URI=https://<host>/api/meta/oauth/callback
SAWWIQ_META_TOKEN_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
```

3. في `index.html` غيّر `const META_ENABLED = false;` إلى `true`.
4. `GET /api/meta/health` لازم يرجّع `{"enabled":true,"configured":true}`.

> الفلو محتاج الواجهة تشتغل من أصل موجود في `ALLOWED_ORIGINS` أو `SAWWIQ_EXTRA_ORIGINS`.

## 8) ملاحظات إنتاج

- على Render: `npm install --omit=dev` كفاية (الـ`devDependencies` للاختبار بس).
- `SAWWIQ_SESSION_SECRET` إلزامي عمليًا: بدونه كل الجلسات تنتهي مع كل إعادة تشغيل.
- لو `SAWWIQ_MAIL_WEBHOOK_URL` مش مضبوط: استعادة كلمة المرور وتأكيد البريد هيقولوا "غير مفعّل" (مش هيفشلوا بصمت).
