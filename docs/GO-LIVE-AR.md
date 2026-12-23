# سَوِّق — حزمة التنفيذ للنشر (اقرأ من فوق لتحت)

> **تحديث 24 ديسمبر 2025:** `/api/health` بقى يرجّع `status` و`ready` بس، ومابيكشفش أي أعلام إعداد. أي ذكر للأعلام القديمة (`orderStorageConfigured` وغيره) تحت ملغي.


**آخر تحديث:** 22 ديسمبر 2026 — الفرع `fix/security-hardening`، كوميت `3635df3`.
**الحالة:** الكود جاهز ومختبر. مفيش حاجة اتنشرت. مفيش migration اتشغلت. مفيش مفتاح اتغير.

---

## 1) الخلاصة في 5 سطور

1. الكود جاهز: 82 اختبار كلهم ناجحين، والحزمة نفسها اتشغلت من جوه الـZIP.
2. اللي فاضل مش برمجة — خطوات نشر ومفاتيح وموافقات.
3. **عائق واحد حقيقي لأول عميل:** خدمة البريد مش مضبوطة، ومعناها مفيش تأكيد بريد ومفيش استعادة كلمة مرور.
4. الكود لسه على جهاز التطوير، مش على GitHub — ومحتاج خطوة واحدة منك (تحط توكن GitHub في الخزنة، أو ترفع الملفات بنفسك).
5. كل الخطوات تحت مكتوبة للموبايل، وكل خطوة ليها "إزاي تتأكد".

---

## 2) قبل ما تبدأ

- خد نسخة من الحاجات الحالية: في Render → Environment → صوّر الشاشة (أسماء المتغيرات بس، مش القيم).
- تأكد إنك عارف مفتاح Supabase السري (`sb_secret_...`) — موجود في الخزنة.
- متعملش أي خطوة قبل اللي قبلها.

---

## 3) الخطوة الأولى: الكود يوصل GitHub

الكود موجود على فرع محلي اسمه `fix/security-hardening`، وفيه 4 كوميتات فوق النسخة الحية:

```
3635df3  جولة الاستقرار (تغطية + إغلاق باب خلفي + خروج تلقائي)
dd087c9  إصلاح استهلاك ربط Meta (ذرّي ومرتبط بالمالك)
9470cca  تحقق البريد + إلغاء الجلسات + حسابات إدارية
1c5f7b3  تقوية أمنية (CORS + Meta بدون كوكيز + حذف بيانات فعلي + حدود المساعد)
```

**فيه مسارين — اختار واحد:**

### المسار (أ) الأسرع — توكن GitHub
1. اعمل توكن جديد: GitHub → Settings → Developer settings → Personal access tokens → Fine-grained → "Only select repositories" → اختر `SAWWIQ-AI` → صلاحية `Contents: Read and write`.
2. حطّه في الخزنة (مش في أي محادثة) باسم واضح.
3. قولّي إنه جاهز → أنا أرفع الفرع وأفتح Pull Request.
4. إنت تدوس **Merge** من الموبايل (GitHub بيفتح عادي على الموبايل).
5. Merge على `main` = Render ينشر تلقائي + GitHub Pages ينشر تلقائي.

### المسار (ب) بدون توكن — رفع من المتصفح
1. نزّل الـZIP على الموبايل وفك ضغطه (تطبيق Files).
2. GitHub → الريبو → `Add file` → `Upload files`.
3. ارفع الدفعة الأولى: `index.html`، `server.js`، `meta.js`، `meta-schema.sql`، `package.json`، `README.md`، `.env.example`.
4. اعمل Commit على فرع جديد اسمه `release-1` (مش على main مباشرة).
5. كرر الرفع للمجلدات: `docs/`، `migrations/`، `test/`.
6. افتح Pull Request من `release-1` → `main` → Merge.

> **مهم:** مترفعش `node_modules` ولا أي ملف `.env`.

---

## 4) الخطوة الثانية: متغيرات Render

Render → الخدمة `sawwiq-ai` → Environment.

**إلزامي (لازم يكون موجود):**

1. `SUPABASE_URL` = `https://bzxajnzbyryaxjdwulfy.supabase.co` — رابط فقط، من غير `/` في الآخر. **لو فيه مفتاح، السيرفر هيعطّل التخزين ويقولك في اللوج.**
2. `SUPABASE_SECRET_KEY` = المفتاح السري `sb_secret_...` (من Supabase → Settings → API Keys).
3. `SAWWIQ_ADMIN_KEY` = المفتاح الحالي بتاعك (سيبه زي ما هو — هيتقفل بعد ما تعمل حساب إداري).
4. `SAWWIQ_SESSION_SECRET` = نص عشوائي طويل (64 حرف). **بدونه كل المستخدمين يخرجوا مع كل إعادة تشغيل.** لو مش موجود، اعمل واحد جديد.
5. `GROQ_API_KEY` = مفتاح Groq (للذكاء الاصطناعي).

**اختياري بس مهم:**

6. `SAWWIQ_MAIL_WEBHOOK_URL` = رابط خدمة البريد (Resend/Brevo/أي مزوّد بيقبل JSON).
7. `SAWWIQ_MAIL_WEBHOOK_TOKEN` = توكن الخدمة (لو محتاجة).
8. `SAWWIQ_MAIL_FROM` = مثال: `SAWWIQ <no-reply@yourdomain.com>`.
9. `SAWWIQ_ADMIN_KEY_LEGACY` = `0` **بعد** ما تعمل حساب الإدارة (بيقفل المفتاح القديم).

**بتوع Meta — سيبهم فاضيين أو `0` لحد ما تقرر:**

10. `SAWWIQ_META_ENABLED` = `0`
11. `META_APP_ID` / `META_APP_SECRET` / `META_REDIRECT_URI` / `SAWWIQ_META_TOKEN_KEY` — تتفعّل بس لما تقرر تشغيل Meta.
12. `META_RATE_PER_MIN` = `20` (اختياري).

**إعدادات البيلد والستارت:**

- Build Command: `npm install --omit=dev`
- Start Command: `npm start`
- Health Check Path: `/api/health`
- Node: أي إصدار 20 أو أحدث (مكتوب في `package.json`).

**إزاي تتأكد:** بعد النشر، افتح في المتصفح:
`https://sawwiq-ai.onrender.com/api/health`
لازم تشوف: `orderStorageConfigured: true` و`adminConfigured: true` و`accountsConfigured: true` و`metaEnabled: false`.

---

## 5) الخطوة الثالثة: الواجهة (GitHub Pages)

- لو مشيت على المسار (أ) أو (ب)، الصفحة بتنشر تلقائيًا من `main`.
- **إزاي تتأكد:** افتح `https://yalqlb468-ai.github.io/SAWWIQ-AI/` من الموبايل → لازم تشوف زرار "حسابي" وشكل الصفحة الجديد، ومفيش رقم واتساب.
- لو الصفحة لسه قديمة: GitHub → Actions → تأكد إن النشر خلص (دقيقة أو دقيقتين).

---

## 6) الخطوة الرابعة: Migration (Supabase)

**إمتى:** قبل ما تفعّل Meta. لو Meta هتفضل مقفولة، مش مستعجل — بس آمن إنه يتشغل في أي وقت.

**الصق ده في Supabase → SQL Editor → New query:**

```sql
begin;

create table if not exists public.meta_oauth_pending (
  ref text primary key,
  user_id uuid not null,
  fb_user_id text,
  fb_user_name text,
  token_ciphertext text not null,
  token_iv text not null,
  token_tag text not null,
  token_expires_at timestamptz,
  scopes text[] not null default '{}',
  accounts jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists meta_oauth_pending_user_idx on public.meta_oauth_pending (user_id);
create index if not exists meta_oauth_pending_expires_idx on public.meta_oauth_pending (expires_at);

create table if not exists public.meta_deletion_requests (
  code text primary key,
  fb_user_id text not null,
  deleted_rows integer not null default 0,
  status text not null default 'completed',
  created_at timestamptz not null default now()
);
create index if not exists meta_deletion_requests_fb_user_idx on public.meta_deletion_requests (fb_user_id);

alter table public.meta_oauth_states alter column nonce_hash drop not null;

alter table public.meta_oauth_pending enable row level security;
alter table public.meta_deletion_requests enable row level security;
revoke all on public.meta_oauth_pending from anon, authenticated;
revoke all on public.meta_deletion_requests from anon, authenticated;
grant all on public.meta_oauth_pending to service_role;
grant all on public.meta_deletion_requests to service_role;

commit;
```

**إزاي تتأكد إنه نجح:** الصق ده:

```sql
select table_name from information_schema.tables
where table_schema = 'public' and table_name in ('meta_oauth_pending','meta_deletion_requests');
```

لازم يرجع صفّين.

**لو حصل خطأ — التراجع (الصق ده):**

```sql
begin;
drop table if exists public.meta_deletion_requests;
drop table if exists public.meta_oauth_pending;
alter table public.meta_oauth_states alter column nonce_hash set not null;
commit;
```

> ملاحظة: سطر `set not null` ممكن يفشل لو فيه صفوف جديدة اتكتبت من غير `nonce_hash` — في الحالة دي سيبها، الجدولين هما المهم.

---

## 7) الخطوة الخامسة: حساب الإدارة

**الطريقة الأسهل من الموبايل (بدون أوامر):**

1. سجّل حساب عادي على الموقع بالبريد اللي عايزه للإدارة.
2. Supabase → SQL Editor → الصق (بدّل البريد):

```sql
update auth.users
set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || '{"sawwiq_role":"admin"}'::jsonb
where email = 'YOUR-EMAIL@example.com';
```

3. افتح الموقع → `#admin` في آخر الرابط → شاشة دخول الإدارة → بريدك وكلمة المرور.
4. **إزاي تتأكد:** تشوف جدول الطلبات. ولو حاولت تدخل بحساب عميل عادي، بيترفض.

**بعد ما تتأكد إن الدخول شغال:** حط `SAWWIQ_ADMIN_KEY_LEGACY = 0` في Render → المفتاح القديم بيقفّل تمامًا.

---

## 8) قائمة الفحص بعد النشر (10 فحوص)

1. **`/api/health`** → الأعلام الثلاثة `true` و`metaEnabled: false`.
2. **فتح الموقع من الموبايل** → الصفحة بتظهر، مفيش رقم واتساب، مفيش تمرير أفقي.
3. **تسجيل حساب جديد** → رسالة نجاح، ويدخل على لوحة العميل.
4. **بطاقة "تأكيد البريد"** → بتظهر للحساب الجديد (لو البريد مضبوط).
5. **إنشاء طلب قبل التأكيد** → رسالة "أكد بريدك الأول" (لو البريد مضبوط). لو البريد مش مضبوط، الطلب بيمشي عادي — وده متوقع.
6. **بعد التأكيد: إنشاء طلب** → الطلب بيظهر في "سجل الحملات" برقم، وميزانية الإعلان وعمولة سَوِّق منفصلين، ومفيش كلمة "إجمالي".
7. **`/api/admin/orders` من غير مفتاح** → 401.
8. **دخول الإدارة من الشاشة** → الطلبات بتظهر.
9. **تغيير حالة طلب** → بتتغير وتظهر في اللوحة.
10. **لوج Render (آخر 10 دقايق)** → مفيش أي `sb_secret_` ولا `gsk_` ولا توكن.

---

## 9) خطة الرجوع

**ارجع فورًا لو:**

- `/api/health` بيرجّع `false` في أي علم.
- تسجيل الدخول أو إنشاء طلب بيرجّع 500 لكل المستخدمين.
- العملاء بيقولوا "طلباتي فاضية".
- ظهر أي مفتاح في اللوج.

**إزاي ترجع:**

1. **السيرفر:** Render → Deploys → اختار آخر نشر ناجح قبل التغيير → `Rollback`. (دقيقة تقريبًا)
2. **الواجهة:** GitHub → `index.html` → History → النسخة القديمة → أعدها (أو `Revert` للـcommit).
3. **قاعدة البيانات:** ملف التراجع اللي فوق (بس لو الـmigration هي المشكلة).
4. **الإدارة:** رجّع `SAWWIQ_ADMIN_KEY_LEGACY = 1` لو المفتاح القديم اتقفل وعايز ترجعله.

**ملاحظة:** الرجوع بيرجّع الكود، مش البيانات. مفيش أي خطوة هنا بتمسح بيانات.

---

## 10) إيه اللي يمنع استقبال أول عميل حقيقي دلوقتي

1. **خدمة البريد مش مضبوطة** — ده العائق الحقيقي. من غيرها: مفيش تأكيد بريد (فبوابة التحقق بتفتح)، ومفيش استعادة كلمة مرور. أي عميل ينسى كلمة مروره مش هيقدر يرجع.
2. **الكود مش على GitHub** — محتاج خطوة الرفع (القسم 3).
3. **مفتاح Supabase لسه ما اتدورش** — اتسجل في لوج Render يوم 18 ديسمبر. التدوير محتاج موافقتك (خطة في `ROTATION-PLAN-2026-12-21.md`).
4. **5 طلبات تجريبية** في قاعدة الإنتاج، هتظهر في لوحة الإدارة كأنها طلبات حقيقية. قرارك: تسيبها أو تمسحها (الاستعلامات في `ORDER-DATA-CHECK.sql`).
5. **Meta مقفولة** — مش عائق لاستقبال طلبات، بس ربط الحملات مش هيشتغل لحد ما تتفعّل.

**أقل حاجة تخليك تستقبل أول عميل:** خدمة بريد مضبوطة + نشر السيرفر والواجهة + حساب إدارة.

---

## 11) اللي اتنفذ في آخر جولة

- مراجعة كاملة للفرع، والاختبارات اتشغلت 3 مرات متتالية: 81/81 كل مرة، والمتصفح 3 مرات.
- الحزمة اتفكت في مجلد نضيف، اتعملها `npm install`، واتشغلت منها 81/81 — يعني الحزمة تشتغل لوحدها.
- أوامر النشر الحقيقية اتجربت: `npm install --omit=dev` ثم `npm start` → السيرفر اشتغل و`/api/health` رجّع الأعلام صح.
- اتأكدت إن الإنتاج ما اتلمسش: `/api/health` على Render لسه بالشكل القديم، و`main` على GitHub لسه `c1bd64a`.

---

## 12) الملفات اللي هتحتاجها

- `migrations/2026-12-21_meta_oauth_hardening.sql` و`_rollback.sql`
- `docs/ROTATION-PLAN-2026-12-21.md` — تدوير المفتاح خطوة بخطوة
- `docs/ORDER-DATA-CHECK.sql` — فحص الطلبات التجريبية (مش تنفيذ)
- `docs/SECURITY-REPORT-2026-12-21.md` — كل الإصلاحات والمخاطر الباقية
- `docs/TEST-REPORT-2026-12-21.md` — نتائج كل اختبار
- `docs/RUN-LOCAL.md` — تشغيل محلي
