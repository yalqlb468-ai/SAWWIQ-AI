# جسر البريد — سَوِّق → Brevo

التطبيق بيبعت البريد على **webhook** (`SAWWIQ_MAIL_WEBHOOK_URL`) بشكل:

```json
{ "from": "SAWWIQ <no-reply@example.com>", "to": "user@example.com", "subject": "...", "text": "..." }
```

الجسر ده بياخد الطلب ويتحقق من التوكن ويحوّله لـ**Brevo** (خطة مجانية، بدون كارت).

## المتغيرات

**على الجسر (خدمة مستقلة):**

| المتغير | إجباري | إيه هو |
|---|---|---|
| `BREVO_API_KEY` | ✅ | مفتاح Brevo → SMTP & API → API Keys → v3 |
| `MAIL_BRIDGE_TOKEN` | ✅ | نص عشوائي طويل — **نفس** قيمة `SAWWIQ_MAIL_WEBHOOK_TOKEN` في التطبيق |
| `MAIL_FROM_EMAIL` | مستحسن | المرسل المسموح بيه بس (مثال `no-reply@yourdomain.com`) — أي مرسل تاني بيترفض 403 |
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
npm test            # 6 اختبارات، مفيش أي اتصال حقيقي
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

- الجسر مالوش أي تخزين: بيستقبل ويبعت وخلاص، ومش بيسجّل أي محتوى بريد في اللوج.
- الحد: 30 طلب/دقيقة لكل IP، وجسم الطلب 32 كيلوبايت كحد أقصى.
- الأخطاء: 401 توكن غلط · 400 بيانات ناقصة · 403 مرسل غير مسموح · 429 حد المعدل · 502 فشل المزوّد · 503 مفيش مفتاح.
