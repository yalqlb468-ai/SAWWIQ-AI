# سَوِّق | SAWWIQ AI

منصة عربية لإدارة وتحليل الحملات الإعلانية على Meta لأصحاب المشاريع الصغيرة.

- الواجهة: `index.html` (صفحة واحدة، عربي RTL) — منشورة على GitHub Pages.
- السيرفر: `server.js` (Node + Express) — منشور على Render.
- قاعدة البيانات: Postgres على Supabase.

## الملفات

| الملف | الوظيفة |
| --- | --- |
| `index.html` | كل الواجهة (عميل + مساعد + لوحة إدارة) |
| `server.js` | API: حسابات، طلبات، إدارة، ذكاء اصطناعي |
| `schema.sql` | مخطط مرجعي لجدول `orders` (الجدول موجود على Supabase ومش محتاج تشغيل) |
| `.github/workflows/validate.yml` | فحص صياغة الكود قبل الدمج |

## متغيرات البيئة على Render

| المتغير | إلزامي | الوصف |
| --- | --- | --- |
| `SUPABASE_URL` | نعم | رابط المشروع، مثل `https://xxxx.supabase.co` (من غير `/` في الآخر) |
| `SUPABASE_SECRET_KEY` | نعم | مفتاح Supabase السري (`sb_secret_...` أو `service_role` القديم) |
| `SAWWIQ_ADMIN_KEY` | نعم | المفتاح الذي تفتح به لوحة الإدارة |
| `SAWWIQ_SESSION_SECRET` | مستحسن | نص طويل عشوائي لتوقيع جلسات الدخول (بدونه الجلسات تنتهي مع كل إعادة تشغيل) |
| `GROQ_API_KEY` أو `SAWWIQ_GROQ_KEY` | نعم للذكاء الاصطناعي | مفتاح Groq |
| `SAWWIQ_MAIL_WEBHOOK_URL` | اختياري | خدمة إرسال البريد (تأكيد الإيميل واستعادة كلمة المرور) |
| `SAWWIQ_MAIL_WEBHOOK_TOKEN` | اختياري | توكن الخدمة |
| `SAWWIQ_MAIL_FROM` | اختياري | اسم المرسل |
| `SAWWIQ_EXTRA_ORIGINS` | اختياري | أصول إضافية للتجربة المحلية فقط (مفصولة بفاصلة) |

## الحسابات وقاعدة البيانات

- الحسابات بتستخدم **Supabase Auth** المدمج (`auth.users`): كلمة المرور مشفّرة بـ bcrypt من Supabase، والاسم/الهاتف/الدولة في `user_metadata`. مفيش جدول `users` مخصص ومفيش SQL مطلوب.
- الطلبات في جدول `public.orders` (موجود بالفعل). كل طلب مربوط بـ `client_ref` = معرّف المستخدم.
- السيرفر بيستخدم مفتاح `sb_secret_` على REST وAuth API، وRLS مقفول على الجداول.

## واجهات الـAPI

| المسار | الوصف |
| --- | --- |
| `GET /api/health` | حالة الخدمة (`orderStorageConfigured` / `adminConfigured`) |
| `POST /api/auth/register` | إنشاء حساب عبر Supabase Auth (الاسم، البريد، الهاتف، الدولة، كلمة المرور) |
| `POST /api/auth/login` | تسجيل الدخول → توكن |
| `GET /api/auth/me` | بيانات الحساب الحالي |
| `POST /api/auth/request-reset` / `reset-password` | استعادة كلمة المرور بكود على البريد |
| `POST /api/auth/request-verify` / `verify-email` | تأكيد البريد بكود |
| `POST /api/orders` | إنشاء طلب (يتطلب تسجيل دخول) |
| `GET /api/my/orders` | طلبات الحساب الحالي |
| `PATCH /api/orders/:orderCode` | تحديد طريقة الدفع للطلب |
| `GET /api/admin/orders` | كل الطلبات (يتطلب `x-sawwiq-admin-key`) |
| `PATCH /api/admin/orders/:orderCode` | تغيير حالة الطلب (إدارة) |
| `POST /api/ai` | المساعد الذكي (Groq) |

## قاعدة المبالغ

- **ميزانية الإعلان** يدفعها العميل إلى Meta مباشرة، ولا تمر على سَوِّق.
- **عمولة سَوِّق** (20% / 15% / 10% حسب الباقة) هي وحدها المستحقة للمنصة.
- الواجهة لا تعرض أي "إجمالي" للعميل. الإجمالي الداخلي (ميزانية + عمولة) محفوظ في قاعدة البيانات ويظهر في لوحة الإدارة فقط.

## لوحة الإدارة

من الواجهة: زر الإدارة → أدخل `SAWWIQ_ADMIN_KEY`.
تسمح بعرض الطلبات وتغيير حالتها. **لا يوجد حذف للطلبات** (مقصود: حماية لسجلات العملاء).

## تعديل رقم الدعم

في `index.html` يوجد ثابت واحد:

```js
const SUPPORT_WHATSAPP = ""; // اكتب الرقم بدون + مثل "2189xxxxxxxx"
```

وهو فارغ حاليًا، أي أن كل روابط واتساب مخفية وتظهر رسالة "قناة الدعم هتتوفر قريبًا".

## التشغيل المحلي

```bash
npm install
SUPABASE_URL=... SUPABASE_SECRET_KEY=... SAWWIQ_ADMIN_KEY=... PORT=3000 node server.js
```

## الأمان والاختبارات

- `npm test` — 65 اختبارًا (حسابات، طلبات، عزل بيانات، إدارة، مساعد ذكي، ربط Meta) على مخدمات وهمية بالكامل.
- `npm run test:browser` — اختبار متصفح حقيقي على مقاس 390×844 (تسجيل، طلب، لوحة عميل، فحص XSS).

تفاصيل: `docs/SECURITY-REPORT-2026-12-21.md` و`docs/TEST-REPORT-2026-12-21.md` و`docs/RUN-LOCAL.md`.
خطة تدوير مفتاح Supabase: `docs/ROTATION-SUPABASE-KEY.md` و`docs/ROTATION-PLAN-2026-12-21.md`.
ليه محتاجين الـmigration: `docs/MIGRATION-WHY.md`.
مراجعة الجولة الثانية (بريد، جلسات، إدارة، رحلة العميل، API): `docs/REVIEW-ROUND2-2026-12-21.md`.
خطة النشر والاسترجاع: `docs/DEPLOY-ROLLBACK-PLAN.md`.

### ملفات إضافية

| الملف | الوظيفة |
| --- | --- |
| `meta.js` | راوتر ربط Meta (مقفول بفلاج `SAWWIQ_META_ENABLED`) |
| `meta-schema.sql` | جداول ربط Meta (للتركيب من الصفر) |
| `migrations/` | migration تقوية Meta + ملف rollback |
| `test/` | الاختبارات الآلية والمخدمات الوهمية |
| `docs/ORDER-DATA-CHECK.sql` | استعلامات فحص الطلبات التجريبية (للمراجعة فقط) |
| `docs/` | التقارير وخطوات التشغيل والتدوير |

## الرجوع لنسخة سابقة

```bash
git log --oneline                 # اختر النسخة
git checkout <commit>             # للعرض فقط
```
نسخة ما قبل إصلاحات أول عميل محفوظة في الوسم `v1.0-baseline-2026-12-18`.
