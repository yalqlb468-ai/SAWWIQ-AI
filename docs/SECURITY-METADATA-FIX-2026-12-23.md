# إصلاح ثغرة user_metadata — تقرير التنفيذ

**التاريخ:** 2026-12-23
**الفرع:** `fix/security-hardening` (محلي فقط — مفيش push ولا نشر)
**الكوميت قبل الإصلاح:** `5e556e5` · **النسخة الاحتياطية:** `~/backups/sawwiq-20261223-pre-appmetadata.tar.gz`

---

## 1) الثغرة اللي اتصلحت

السيرفر كان بياخد قرارات أمنية من `user_metadata` بتاع Supabase، والمستخدم نفسه يقدر يعدّل الحقل ده.
النتيجة: أي مستخدم عادي يقدر يرقّي نفسه أدمن، ويتجاوز تأكيد البريد، ويحيي جلسة ملغية.

الحقول اللي كانت بتتقرأ من `user_metadata`:

| الحقل | القرار اللي كان بيتأثر |
|---|---|
| `sawwiq_role` | دخول لوحة الإدارة |
| `session_epoch` | إبطال الجلسات |
| `email_verified_by_app` / `verify_required` | بوابة تأكيد البريد قبل الطلب |
| `verify_attempts` / `reset_attempts` | حدود محاولات الأكواد |
| `verify_code_hash` / `verify_code_expires` / `verify_sent_at` | أكواد التأكيد |
| `reset_code_hash` / `reset_code_expires` | أكواد الاستعادة |

---

## 2) الإصلاح

### المصدر الموثوق: `app_metadata`
- اتضافت دالة `securityMeta(user)` في `server.js` بتقرأ **11 حقل أمني** من `app_metadata` بس.
- اتضافت دالة `profileMeta(user)` لبيانات العرض (الاسم/التليفون/الدولة) اللي بتفضل في `user_metadata` — ومش بتتحكم في أي قرار.
- `patchAuthMetadata` اتشالت واتبدلت بـ`patchSecurityMetadata` اللي بتكتب في `app_metadata`.
- كل مسارات التأكيد والاستعادة والجلسات والإدارة بقت بتقرأ وتكتب من `app_metadata`.

### طبقة تانية: قائمة أدمن من متغير بيئة
- `SAWWIQ_ADMIN_USER_IDS` (IDs مفصولة بفواصل). لو متحدد، العضوية **إلزامية** فوق الدور.
- لو مش متحدد، السلوك زي قبل كده (الدور من `app_metadata` بس).

### الملفات المعدلة
| الملف | التغيير |
|---|---|
| `server.js` | `SECURITY_FIELDS` + `securityMeta` + `profileMeta`، تحويل 11 موضع قراءة/كتابة، قائمة الأدمن |
| `test/support/mock-supabase.js` | دعم `app_metadata` في الإنشاء والترقيع والرد (زي Supabase) |
| `test/security-metadata.test.js` | **جديد** — 7 اختبارات تمنع رجوع الثغرة |
| `test/admin-allowlist.test.js` | **جديد** — 3 اختبارات لقائمة الأدمن |
| `package.json` | إضافة الملفين الجديدين لتشغيل الاختبارات |

---

## 3) إثبات الإغلاق: نفس الاختبار قبل وبعد

`/tmp/review/poc-escalation.mjs` — بيشتغل على كودين مختلفين بنفس الخطوات:

| الخطوة | قبل الإصلاح (`5e556e5`) | بعد الإصلاح |
|---|---|---|
| عميل عادي على `/api/admin/orders` | 401 | 401 |
| بعد `user_metadata.sawwiq_role = "admin"` | **200 ← الثغرة شغالة** | **401 ← محمي** |
| طلب قبل تأكيد البريد | 403 | 403 |
| بعد `user_metadata.email_verified_by_app = true` | **201 ← تجاوز** | **403 ← محمي** |
| إبطال الجلسة ثم `user_metadata.session_epoch = 0` | **200 ← الجلسة رجعت** | **401 ← محمي** |

أمر التشغيل:
```bash
REPO=/tmp/old-code node /tmp/review/poc-escalation.mjs   # الكود القديم
REPO=/home/sandbox/sawwiq node /tmp/review/poc-escalation.mjs  # بعد الإصلاح
```

---

## 4) الاختبارات

| الأمر | النتيجة |
|---|---|
| `npm test` | **103 ناجح / 0 فاشل** |
| `npm run test:browser` | **2 ناجح / 0 فاشل** |

الجديد في `test/security-metadata.test.js`:
1. فحص ساكن: مفيش حقل أمني بيتقرأ من `user_metadata`.
2. `user_metadata` مايفعّلش تأكيد البريد، و`app_metadata` بيفعّل.
3. `user_metadata` مايديش دور أدمن، و`app_metadata` بيدي.
4. رفع النسخة في `app_metadata` بيبطل الجلسة، و`user_metadata` مايرجّعهاش.
5. عدّاد محاولات الاستعادة بيقفل من `app_metadata`، و`user_metadata` مايفتحهوش.
6. الحساب الجديد بيتسجل بميتاداتا أمنية في `app_metadata` بس.
7. `bootstrap` بيكتب الدور في `app_metadata`.

---

## 5) اللي محتاج خطوة تشغيل واحدة بعد النشر

الحساب الإداري الحالي عند إسلام دوره في `user_metadata` (من النسخة القديمة).
بعد النشر لازم يتحدد `app_metadata.sawwiq_role = "admin"` لحسابه مرة واحدة بمفتاح الخدمة (خطوة في تقرير التدوير)،
وإلا هيفقد الوصول للإدارة. الحل الآمن بالترتيب:
1. انشر النسخة الجديدة.
2. حدّد `app_metadata` لحساب الأدمن (طلب واحد بمفتاح الخدمة).
3. اتأكد إنه بيدخل (`GET /api/admin/orders` بتوكنه = 200).
4. بعدها بس، اقفل `SAWWIQ_ADMIN_KEY_LEGACY=0`.

---

## 6) مشاكل متبقية (خارج نطاق الإصلاح ده)

1. **مفتاح service role المسرّب لسه ما اتدورش** — أخطر بند مفتوح.
2. مفيش تغيير كلمة مرور وإنت داخل الجلسة.
3. خدمة البريد مش مضبوطة.
4. حدود المعدل وقفل الإدارة في الذاكرة.
5. `SAWWIQ_ADMIN_USER_IDS` محتاج يتحدد على Render بعد ما يبقى فيه أدمن.

---

## 7) تأكيد

- مفيش أي اتصال بأي خدمة حقيقية من الاختبارات (Supabase وهمي في الذاكرة).
- مفيش push، مفيش نشر، مفيش migration، مفيش أي كتابة في قاعدة البيانات أو إعدادات Render/Supabase.
- النسخة الحية على Render لسه عند `c1bd64a` زي ما هي.
