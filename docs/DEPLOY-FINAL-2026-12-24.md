# نسخة النشر النهائية — 24 ديسمبر 2025

**الفرع:** `fix/security-hardening` · **كوميت الكود المطلوب نشره:** `49eb382`
(أي كوميت بعده على نفس الفرع مستندات بس — زي الكوميت اللي فيه الملف ده — ومش بيغيّر أي كود.)
**الحالة:** جاهزة للنشر من ناحية الكود. **مش منشورة.** مفيش migration ومفيش تغيير إعدادات.

---

## 1) اللي في النسخة دي

| الكوميت | المحتوى |
|---|---|
| `5e556e5` | تقرير التشغيل بدون migration + إصلاح بطاقة التأكيد |
| `3e45f57` | نقل القرارات الأمنية لـ`app_metadata` + قائمة أدمن |
| `7ff878a` | تغيير كلمة المرور داخل الجلسة، خروج من السيرفر، عمر الجلسة، حدود المعدل، ترويسات أمان، إخفاء أعلام `/api/health` |
| `9d0c3dd` | ملف تعليمات النشر (مستندات فقط) |
| `49eb382` | **آخر كوميت كود:** عنوان الزائر خلف كلاودفلير + حدود على الحساب (F1)، معالج أخطاء JSON موحد وإغلاق `x-powered-by` (F3)، حد محاولات كود التأكيد وإبطال الكود (F4) |

**الاختبارات:** `npm test` = **134 ناجح / 0 فاشل** · `npm run test:browser` = **2 ناجح**.

**مفيش تغيير في قاعدة البيانات في النسخة دي.** الكود بيشتغل على نفس المخطط الحالي.

---

## 2) متغيرات البيئة على Render

**الطريقة:** Render → الخدمة `sawwiq-ai` → Environment. القيم السرية بتتجاب من مصادرها ومتتحطش في أي محادثة أو ملف.

### إلزامية
| المتغير | القيمة الوصفية | من فين |
|---|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` | Supabase → Settings → API |
| `SUPABASE_SECRET_KEY` | مفتاح سري `sb_secret_…` | Supabase → Settings → API Keys |
| `SAWWIQ_SESSION_SECRET` | سلسلة عشوائية طويلة (32 بايت على الأقل) | مولّد عشوائي |
| `SAWWIQ_ADMIN_KEY` | مفتاح إداري 16 حرف على الأقل | مولّد عشوائي |

### مطلوبة للتجربة بكرة
| المتغير | القيمة الوصفية | من فين |
|---|---|---|
| `SAWWIQ_MAIL_WEBHOOK_URL` | `https://api.resend.com/emails` | ثابت |
| `SAWWIQ_MAIL_WEBHOOK_TOKEN` | مفتاح `re_…` | Resend → API Keys |
| `SAWWIQ_MAIL_FROM` | `SAWWIQ <no-reply@الدومين-الموثّق>` | بعد توثيق الدومين |
| `SAWWIQ_ADMIN_USER_IDS` | معرّف حساب الأدمن (UUID) | Supabase → Authentication → Users |
| `SAWWIQ_ADMIN_KEY_LEGACY` | `0` **بعد** التأكد من الأدمن | — |
| `SAWWIQ_GROQ_KEY` | مفتاح `gsk_…` | Groq Console |

### اختيارية (لها قيم افتراضية)
`SAWWIQ_SESSION_TTL_DAYS` (7) · `SAWWIQ_ORDERS_PER_MINUTE` (20) · `SAWWIQ_ORDERS_PER_DAY` (100) · `SAWWIQ_AI_PER_MINUTE` (6) · `SAWWIQ_AI_PER_DAY` (40) · `SAWWIQ_AI_GLOBAL_PER_DAY` (400) · `SAWWIQ_AI_PER_USER_PER_DAY` (40) · `SAWWIQ_EXTRA_ORIGINS`

### مقفولة بقرار
`SAWWIQ_META_ENABLED=0` — وأي متغير `META_*` يفضل فاضي لحد ما Meta تتفتح.

---

## 3) خطوات النشر

### قبل النشر (محليًا)
```bash
git log --oneline -1          # لازم يطلع 49eb382 أو كوميت مستندات بعده
npm test                      # 134/0
npm run test:browser          # 2/0
```

### النشر (من عند إسلام)
1. ادفع الفرع `fix/security-hardening` لمستودع GitHub.
2. Render → الخدمة → Environment → حدّث المتغيرات اللي في القسم 2.
3. Render → Deploy → اختر الفرع/الكوميت `49eb382` (أو آخر كوميت على الفرع).
4. استنى حالة **Live**.

### فحص بعد النشر (كل خطوة بوابة)
```bash
curl -s https://sawwiq-ai.onrender.com/api/health
# المتوقع: {"status":"ok","ready":true}
```
1. `/api/health` = `ready: true`.
2. تسجيل حساب جديد من الموقع → 201.
3. دخول → 200، واللوحة بتفتح.
4. إنشاء طلب بميزانية تجريبية → 201 ويظهر في «سجل الحملات».
5. تغيير كلمة المرور من اللوحة → رسالة نجاح، والجهاز التاني يخرج.
6. الخروج → تسجيل الدخول تاني بيطلب الباسورد.
7. لوحة الإدارة بحساب الأدمن → 200 وقائمة الطلبات بتظهر.
8. لو البريد مضبوط: «أرسل كود التأكيد» → الكود يوصل.

**أي خطوة فشلت → رجوع فوري (القسم 6).**

---

## 4) البريد (Resend) — بالاسم

1. **حساب Resend** + **API Key** (`re_…`) → يتحفظ في الخزنة.
2. **إضافة الدومين:** Resend → Domains → Add Domain → اكتب الدومين اللي هيبعت منه (يفضل سب-دومين زي `mail.`).
3. **سجلات DNS** اللي Resend بيديها: **SPF** (TXT)، **DKIM** (TXT/CNAME)، ويفضل **DMARC** (`_dmarc` TXT).
4. استنى حالة الدومين **Verified**.
5. `SAWWIQ_MAIL_FROM` = `SAWWIQ <no-reply@الدومين-الموثّق>`.
6. **اختبار حقيقي:** من الموقع، «استعادة كلمة المرور» لبريد Gmail حقيقي → الكود يوصل → تغييره يشتغل → Resend → Logs → **Delivered** مش Bounced.

**قبل توثيق الدومين:** Resend بيسمح بالإرسال لعنوان صاحب الحساب بس، فكود الاستعادة للعملاء **مش هيوصل**. الحالة دي: **غير متحقق** لحد ما الدومين يتوثق.

---

## 5) الأدمن وقفل المفتاح القديم

1. أنشئ/ارفع حساب الأدمن: `POST /api/admin/bootstrap` بمفتاح `SAWWIQ_ADMIN_KEY` وبريد وكلمة مرور.
2. سجّل دخول بالحساب ده → `GET /api/admin/orders` لازم **200**.
3. اتأكد إن `app_metadata.sawwiq_role = "admin"` للحساب (Supabase → Authentication → Users → raw_app_meta_data).
4. حط `SAWWIQ_ADMIN_USER_IDS` = معرّف الحساب.
5. بعد التأكد من 1–4: `SAWWIQ_ADMIN_KEY_LEGACY=0`.
6. تحقق بعدها: جلسة الأدمن **200** · المفتاح القديم **401** · `bootstrap` **404**.

**لو أي خطوة من 1–4 فشلت: متقفلش `LEGACY`.** القفل من غير أدمن شغال = قفل تام على الإدارة (متثبت).

---

## 6) الرجوع (Rollback)

**مفيش migration في النسخة دي، فالرجوع مالهوش أي أثر على البيانات.**

1. Render → Deploys → آخر نشر ناجح قبل التغيير → **Rollback**.
   - الرجوع للنسخة الحالية (`c1bd64a`) بيرجّع السلوك القديم، ومعاه الثغرات القديمة — استخدمه بس لو النسخة الجديدة واقفة.
2. رجّع أي متغير بيئة اتغير (خصوصًا `SAWWIQ_ADMIN_KEY_LEGACY` لو قفلته).
3. الواجهة على GitHub Pages: رجّع `index.html` للكوميت السابق لو الواجهة هي اللي بايظة.
4. تحقق بعد الرجوع: `/api/health` = `ready: true` + دخول + طلب + لوحة إدارة.

---

## 7) استعلامات القراءة على Supabase (إسلام يشغّلها)

```sql
-- 1) الطلبات الخمسة
select order_code, customer_name, customer_email, customer_phone, activity_name,
       website_url, budget, fee_percent, fee_amount, total_amount, status, client_ref, created_at
from public.orders
where order_code in ('35184075','52394435','30196776','15432666','94434309')
order by created_at;

-- 2) الإجماليات
select count(*) as orders_count, coalesce(sum(budget),0) as budget_sum,
       coalesce(sum(fee_amount),0) as fee_sum, coalesce(sum(total_amount),0) as total_sum
from public.orders;

-- 3) بيانات تجريبية
select order_code, customer_email, customer_phone, website_url, created_at
from public.orders
where customer_email ilike '%example.%' or website_url ilike '%example.%'
   or customer_email ilike '%test%' or customer_name ilike '%test%' or customer_name ilike '%تجريب%'
order by created_at desc;

-- 4) طلبات يتيمة
select o.order_code, o.client_ref, o.customer_email, o.created_at
from public.orders o
left join auth.users u on u.id::text = o.client_ref
where u.id is null order by o.created_at desc;

-- 5) الصلاحيات على orders
select relname, relrowsecurity from pg_class where relname = 'orders';
select policyname, roles, cmd, qual from pg_policies where schemaname='public' and tablename='orders';
select grantee, privilege_type from information_schema.role_table_grants
where table_schema='public' and table_name='orders' and grantee in ('anon','authenticated');

-- 6) جداول Meta
select tablename from pg_tables where schemaname='public' and tablename like 'meta_%' order by tablename;
```

---

## 8) تدوير المفتاح المسرّب

الخطوات الكاملة في `docs/ROTATION-EXECUTION-2026-12-23.md`. الترتيب باختصار:
**تحقق (سر الجلسة + أدمن شغال + دوره في app_metadata) → نسخة احتياطية → مفتاح جديد مع إبقاء القديم → تحقق وظيفي → إبطال القديم → تحقق 401 → قفل LEGACY آخر خطوة.**

---

## 10) تقوية إضافية بعد اختبار الاختراق (24 ديسمبر)
مفيش أي متغير بيئة جديد مطلوب. التغييرات دي شغالة لوحدها:

- **عنوان الزائر:** ترويسة `cf-connecting-ip` بتتثق بس لو الطلب جاي من نطاق كلاودفلير فعلاً. غير كده السيرفر بيرجع لعنوان الاتصال العادي. مهم: الموقع ورا كلاودفلير، فحدود المعدل على العنوان بقت لكل زائر حقيقي مش لكل حافة.
- **حدود على الحساب نفسه:** الدخول بيتقفل بعد 10 محاولات فاشلة لنفس البريد في 15 دقيقة (رسالة 429). إنشاء الطلبات بقى محدود لكل حساب (20 في الدقيقة و100 في اليوم) بدل العنوان.
- **كود تأكيد البريد:** 10 محاولات في الدقيقة لكل زائر، و5 محاولات كود غلط بتخلي الكود يتبطل خالص ولازم كود جديد، ومهلة الدقيقة بين طلبات الكود زي ما هي.
- **الأخطاء:** كل ردود `/api` بقت JSON نضيف (404 و400 و413 و500) بدون أي تفاصيل داخلية أو stack في أي بيئة، و`x-powered-by` اتشال.

لو التجربة عملت 429 على الدخول، ده الحد الجديد: استنى 15 دقيقة أو اطلب استعادة كلمة المرور.

## 9) اللي لسه غير متحقق

- مفيش نشر حصل، فكل الفحوص فوق **مخططة** مش منفذة على الإنتاج.
- صلاحيات القاعدة الفعلية والـviews (استعلامات القسم 7).
- إعدادات Render الحالية (سر الجلسة، البريد، قائمة الأدمن).
- إرسال بريد حقيقي عبر Resend (محتاج مفتاح ودومين موثّق).
