# جسر البريد — سَوِّق → Brevo

التطبيق بيبعت البريد على **webhook** (`SAWWIQ_MAIL_WEBHOOK_URL`) بشكل:

```json
{ "from": "SAWWIQ <no-reply@example.com>", "to": "user@example.com", "subject": "...", "text": "..." }
```
مع هيدرز: `Authorization: Bearer <MAIL_BRIDGE_TOKEN>` و`x-sawwiq-timestamp` و`x-sawwiq-signature`
(التوقيع = `hex(HMAC-SHA256(TOKEN, "<timestamp>.<body>"))`، ومقبول خلال ٥ دقايق بس).

الجسر ده بياخد الطلب ويتحقق من التوكن والتوقيع ويحوّله لـ**Brevo** (خطة مجانية، بدون كارت).

## المتغيرات

**على الجسر (خدمة مستقلة):**

| المتغير | إجباري | إيه هو |
|---|---|---|
| `BREVO_API_KEY` | ✅ | مفتاح Brevo → SMTP & API → API Keys → v3 |
| `MAIL_BRIDGE_TOKEN` | ✅ | نص عشوائي طويل — **نفس** قيمة `SAWWIQ_MAIL_WEBHOOK_TOKEN` في التطبيق |
| `MAIL_FROM_EMAIL` | مستحسن | المرسل المسموح بيه بس (مثال `no-reply@yourdomain.com`) — أي مرسل تاني بيترفض 403 |
| `MAIL_DAILY_CAP` | لا | سقف الرسائل في اليوم لكل الخدمة (افتراضي **250**) — العدّاد من إحصائيات Brevo، فبيعيش بعد إعادة التشغيل وبيتشارك بين النسخ |
| `MAIL_GLOBAL_PER_MINUTE` | لا | سقف إجمالي في الدقيقة لكل الخدمة (افتراضي **60**) — مش معتمد على عنوان الزائر |
| `BREVO_STATS_URL` | لا | افتراضي `https://api.brevo.com/v3/smtp/statistics/aggregatedReport` (للتجربة المحلية) |
| `PORT` | لا | Render بيحدده |

**على تطبيق سَوِّق (Render → `sawwiq-ai`):**

| المتغير | القيمة |
|---|---|
| `SAWWIQ_MAIL_WEBHOOK_URL` | رابط الجسر، مثال `https://sawwiq-mail.onrender.com` |
| `SAWWIQ_MAIL_WEBHOOK_TOKEN` | نفس `MAIL_BRIDGE_TOKEN` بالحرف |
| `SAWWIQ_MAIL_FROM` | نفس `MAIL_FROM_EMAIL` بالشكل `SAWWIQ <no-reply@yourdomain.com>` |

## تشغيل محلي

```bash
cd mail-bridge
npm test            # 16 اختبار، مفيش أي اتصال حقيقي
BREVO_API_KEY=x MAIL_BRIDGE_TOKEN=y PORT=3100 npm start
curl -s localhost:3100/health
```

## النشر على Render (بدون تكلفة)

1. Render → **New → Web Service** → نفس الريبو `SAWWIQ-AI`.
2. **Root Directory**: `mail-bridge` · **Branch**: `main` · **Runtime**: Node.
3. Build: `npm install` (مفيش أي اعتماديات) · Start: `npm start`.
4. أضف `BREVO_API_KEY` و`MAIL_BRIDGE_TOKEN` و`MAIL_FROM_EMAIL`.
5. بعد النشر: `curl https://<الجسر>/health` لازم يرجّع `{"ok":true,"configured":true}`.

## في Brevo

1. أنشئ حساب مجاني (بدون كارت).
2. **Senders, Domains & Dedicated IPs → Senders → Add a sender** وأكّد الإيميل.
3. **SMTP & API → API Keys** → أنشئ مفتاح v3 → ده `BREVO_API_KEY`.
4. `MAIL_FROM_EMAIL` لازم يكون **نفس الإيميل المأكد**، وإلا Brevo هيرفض الإرسال.

## ملاحظات

- الجسر مالوش أي تخزين محلي: بيستقبل ويبعت وخلاص، ومش بيسجّل أي محتوى بريد في اللوج.
- **مفيش أي قرار في الجسر بيعتمد على ترويسة يكتبها المستدعي.** مفيش حد لكل IP هنا خالص:
  الجسر بيتكلم مع تطبيقنا بس (سيرفر-لسيرفر)، وعنوان الزائر في الطبقة دي مش موثوق —
  فأي حد بيتبني عليه كان بيتزوّر بترويسة. الحدود كلها على الهوية (توكن + توقيع) أو على
  الخدمة كلها أو على المستلم. حد العميل الحقيقي مكانه التطبيق، ومربوط بالحساب المسجّل
  (كولداون دقيقة لكل حساب في `request-verify`، مخزّن في `app_metadata`).
- **عدّاد اليوم مش في الذاكرة**: الرقم الرسمي هو `requests` بتاع النهاردة (UTC) من إحصائيات
  Brevo، وبيتقرأ طازة مع كل إرسال جوه قفل واحد — فالسقف بيفضل صح بعد أي إعادة تشغيل،
  وبيتشارك بين النسخ، وطلبين متزامنين مايعدّوش آخر مكان مع بعض.
- **fail-closed**: لو مقدرناش نقرأ إحصائيات Brevo (شبكة، مهلة، 4xx/5xx، رد مش مفهوم)
  الجسر **مابيبعتش** ويرجّع `503 usage_unverified` مع `reason` بتقول السبب.
  يعني لو Brevo واقع، البريد بيقف لحد ما يرجع — ده مقصود، مش عطل.
- الحدود: 60 طلب/دقيقة للخدمة كلها · 5 رسائل/ساعة لكل مستلم · 250 رسالة/يوم لكل الخدمة
  (سقف Brevo المجاني 300، والهامش 50 بيغطي تأخير الإحصائيات) · جسم الطلب 32 كيلوبايت.
- `/health` بيرجّع `usageVerified` و`dailySource` (`brevo` أو `unverified`) و`sentToday`
  و`providerRequestsToday` و`memorySentToday` و`dailyCap` و`perRecipientPerHour`
  و`globalPerMinute`، و`statsError` لما التحقق يفشل.
- الأخطاء: 401 توكن أو توقيع غلط/قديم · 400 بيانات ناقصة · 403 مرسل غير مسموح · 413 جسم كبير ·
  429 (`service_rate_limited` / `daily_cap_reached` / `recipient_rate_limited`) ·
  502 فشل المزوّد · 503 (`provider_not_configured` / `usage_unverified`).
