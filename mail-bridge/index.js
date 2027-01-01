/**
 * جسر البريد — SAWWIQ → Brevo
 *
 * التطبيق بيبعت POST JSON: { from, to, subject, text }
 * مع هيدر: Authorization: Bearer <MAIL_BRIDGE_TOKEN>
 * ومع توقيع: x-sawwiq-timestamp + x-sawwiq-signature
 *   التوقيع = hex(HMAC-SHA256(MAIL_BRIDGE_TOKEN, "<timestamp>.<body الخام>"))
 * والجسر بيرفض أي طلب أقدم من ٥ دقايق (منع إعادة الإرسال).
 *
 * مبدأ التصميم: مفيش أي قرار في الجسر بيعتمد على ترويسة يقدر المستدعي يكتبها.
 * - مفيش تحديد لكل IP هنا خالص: عنوان الزائر مش موثوق في طبقة السيرفر-للسيرفر
 *   (الجسر بيتكلم مع تطبيقنا بس، ومفيش عميل نهائي بيوصله). الحدود كلها إما
 *   على الهوية (توكن + توقيع) أو على الخدمة كلها أو على المستلم.
 * - السقف اليومي بيتقرأ من Brevo نفسه، ولو مقدرناش نتحقق منه الطلب بيترفض.
 *
 * متغيرات البيئة المطلوبة:
 *   BREVO_API_KEY      مفتاح Brevo (سري)
 *   MAIL_BRIDGE_TOKEN  نفس قيمة SAWWIQ_MAIL_WEBHOOK_TOKEN في تطبيق سَوِّق (سري)
 * الاختيارية:
 *   PORT                 البورت (Render بيحدده)
 *   BREVO_API_URL        افتراضي https://api.brevo.com/v3/smtp/email (للاختبار)
 *   BREVO_STATS_URL      افتراضي https://api.brevo.com/v3/smtp/statistics/aggregatedReport
 *   MAIL_FROM_EMAIL      مرسل مسموح بيه بس (حماية إضافية)
 *   MAIL_DAILY_CAP       سقف الرسائل في اليوم لكل الخدمة (افتراضي 250)
 *   MAIL_GLOBAL_PER_MINUTE  سقف إجمالي في الدقيقة لكل الخدمة (افتراضي 60)
 */
import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";

const BREVO_API_KEY = (process.env.BREVO_API_KEY || "").trim();
const BRIDGE_TOKEN = (process.env.MAIL_BRIDGE_TOKEN || "").trim();
const BREVO_API_URL = (process.env.BREVO_API_URL || "https://api.brevo.com/v3/smtp/email").trim();
const BREVO_STATS_URL = (
  process.env.BREVO_STATS_URL || "https://api.brevo.com/v3/smtp/statistics/aggregatedReport"
).trim();
const MAIL_FROM_EMAIL = (process.env.MAIL_FROM_EMAIL || "").trim().toLowerCase();
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 32 * 1024;
// سقف إجمالي في الدقيقة لكل الخدمة
const GLOBAL_PER_MINUTE = Number(process.env.MAIL_GLOBAL_PER_MINUTE) || 60;
// Brevo المجاني ٣٠٠ رسالة/يوم — بنسيب ٥٠ هامش للرسائل اليدوية ولتأخير الإحصائيات
const DAILY_CAP = Number(process.env.MAIL_DAILY_CAP) || 250;
// سقف لكل مستلم في الساعة — يمنع استخدام الجسر في إغراق صندوق واحد
const PER_RECIPIENT_PER_HOUR = 5;
// أقصى فرق مسموح بين وقت التوقيع ووقت الوصول
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
// كام نستنى رد إحصائيات Brevo، وكام نكاش النتيجة لصفحة /health بس
const STATS_TIMEOUT_MS = 4000;
const STATS_CACHE_MS = 30_000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* =========================
   عدّاد اليوم
   المصدر الرسمي هو Brevo نفسه (requests لليوم UTC)، فمابيتصفّرش مع إعادة
   التشغيل وبيتشارك بين كل النسخ. عدّاد الذاكرة موجود كحد أدنى بيغطي تأخير
   الإحصائيات جوه نفس العملية.
   ولو مقدرناش نقرأ إحصائيات Brevo، الجسر مابيبعتش خالص (fail-closed) ويرجّع
   503 usage_unverified — مفيش إرسال على أمل إن الرقم صح.
   ========================= */

export function makeDailyCounter({ now = () => Date.now() } = {}) {
  let dayKey = "";
  let sent = 0;
  const dayOf = (at) => new Date(at).toISOString().slice(0, 10);
  return {
    day() {
      const key = dayOf(now());
      if (key !== dayKey) {
        dayKey = key;
        sent = 0;
      }
      return key;
    },
    value() {
      this.day();
      return sent;
    },
    bump() {
      this.day();
      sent += 1;
    }
  };
}

export function signBody(token, timestamp, rawBody) {
  return createHmac("sha256", token).update(`${timestamp}.${rawBody}`).digest("hex");
}

function signatureValid({ token, timestamp, signature, rawBody, now = Date.now() }) {
  if (!token || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  const skew = Math.abs(now - ts * 1000);
  if (skew > SIGNATURE_WINDOW_MS) return false;
  const expected = Buffer.from(signBody(token, String(timestamp), rawBody));
  const given = Buffer.from(String(signature).trim().toLowerCase());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// "SAWWIQ <no-reply@example.com>" أو "no-reply@example.com"
export function parseFrom(value) {
  const raw = String(value || "").trim();
  const angled = raw.match(/^(.*)<([^>]+)>\s*$/);
  if (angled) {
    const name = angled[1].trim().replace(/^"|"$/g, "").trim();
    return { name: name || undefined, email: angled[2].trim().toLowerCase() };
  }
  return { email: raw.toLowerCase() };
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("payload_too_large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createBridge({
  fetchImpl = fetch,
  brevoApiKey = BREVO_API_KEY,
  brevoUrl = BREVO_API_URL,
  statsUrl = BREVO_STATS_URL,
  bridgeToken = BRIDGE_TOKEN,
  allowFrom = MAIL_FROM_EMAIL,
  dailyCap = DAILY_CAP,
  globalPerMinute = GLOBAL_PER_MINUTE,
  requireSignature = true,
  now = () => Date.now(),
  statsTimeoutMs = STATS_TIMEOUT_MS,
  statsCacheMs = STATS_CACHE_MS
} = {}) {
  const daily = makeDailyCounter({ now });
  const recipientHits = new Map();
  const globalHits = [];
  let statsCache = null; // { day, value, ok, error, at } — لصفحة /health بس

  // قفل: من لحظة قراءة العدّاد لحد ما الرسالة تتبعت، طلب واحد بس بيعدي.
  // كده طلبين متزامنين ماياخدوش آخر مكان في السقف مع بعض.
  let tail = Promise.resolve();
  function withSendLock(task) {
    const run = tail.then(task, task);
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  // سقف الخدمة ككل في الدقيقة — مستقل عن أي ترويسة
  function globalLimited() {
    const at = now();
    while (globalHits.length && at - globalHits[0] >= 60_000) globalHits.shift();
    if (globalHits.length >= globalPerMinute) return true;
    globalHits.push(at);
    return false;
  }

  function recipientLimited(email) {
    const at = now();
    const recent = (recipientHits.get(email) || []).filter((t) => at - t < 3_600_000);
    if (recent.length >= PER_RECIPIENT_PER_HOUR) {
      recipientHits.set(email, recent);
      return true;
    }
    recent.push(at);
    recipientHits.set(email, recent);
    return false;
  }

  // كام رسالة اتبعتت النهاردة على حساب Brevo — المصدر الوحيد للرقم
  async function providerUsed(day) {
    if (!brevoApiKey) return { value: 0, ok: false, error: "no_key" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), statsTimeoutMs);
    try {
      const response = await fetchImpl(`${statsUrl}?startDate=${day}&endDate=${day}`, {
        headers: { "api-key": brevoApiKey, Accept: "application/json" },
        signal: controller.signal
      });
      if (!response.ok) return { value: 0, ok: false, error: `stats_${response.status}` };
      const data = await response.json().catch(() => null);
      const requests = Number(data && data.requests);
      if (!Number.isFinite(requests) || requests < 0) {
        return { value: 0, ok: false, error: "stats_unreadable" };
      }
      return { value: Math.floor(requests), ok: true, error: "" };
    } catch (error) {
      const aborted = error && (error.name === "AbortError" || error.code === "ABORT_ERR");
      return { value: 0, ok: false, error: aborted ? "stats_timeout" : "stats_unreachable" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function usageSnapshot({ fresh = false } = {}) {
    const day = daily.day();
    const cached = statsCache && statsCache.day === day && now() - statsCache.at < statsCacheMs;
    if (cached && !fresh) return statsCache;
    const result = { day, ...(await providerUsed(day)), at: now() };
    statsCache = result;
    return result;
  }

  return createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      const snap = await usageSnapshot();
      return json(res, 200, {
        ok: true,
        provider: "brevo",
        configured: Boolean(brevoApiKey && bridgeToken),
        usageVerified: snap.ok,
        dailySource: snap.ok ? "brevo" : "unverified",
        sentToday: snap.ok ? Math.max(daily.value(), snap.value) : null,
        providerRequestsToday: snap.ok ? snap.value : null,
        memorySentToday: daily.value(),
        dailyCap,
        perRecipientPerHour: PER_RECIPIENT_PER_HOUR,
        globalPerMinute,
        ...(snap.ok ? {} : { statsError: snap.error })
      });
    }

    if (req.method !== "POST" || req.url !== "/") {
      return json(res, 404, { success: false, error: "not_found" });
    }

    const auth = String(req.headers.authorization || "");
    const supplied = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    if (!tokenMatches(supplied, bridgeToken)) {
      return json(res, 401, { success: false, error: "unauthorized" });
    }

    let rawBody;
    try {
      rawBody = await readBody(req);
    } catch (error) {
      return json(res, error.status === 413 ? 413 : 400, { success: false, error: "invalid_json" });
    }

    if (requireSignature) {
      const okSignature = signatureValid({
        token: bridgeToken,
        timestamp: req.headers["x-sawwiq-timestamp"],
        signature: req.headers["x-sawwiq-signature"],
        rawBody,
        now: now()
      });
      if (!okSignature) {
        return json(res, 401, { success: false, error: "invalid_signature" });
      }
    }

    if (globalLimited()) {
      return json(res, 429, { success: false, error: "service_rate_limited", globalPerMinute });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return json(res, 400, { success: false, error: "invalid_json" });
    }

    const from = parseFrom(payload.from);
    const to = String(payload.to || "").trim().toLowerCase();
    const subject = String(payload.subject || "").slice(0, 200);
    const text = String(payload.text || "").slice(0, 20_000);

    if (!from.email || !EMAIL_RE.test(from.email) || !to || !EMAIL_RE.test(to) || !subject || !text) {
      return json(res, 400, { success: false, error: "invalid_payload" });
    }
    if (allowFrom && from.email !== allowFrom) {
      return json(res, 403, { success: false, error: "sender_not_allowed" });
    }
    if (!brevoApiKey) {
      return json(res, 503, { success: false, error: "provider_not_configured" });
    }

    return withSendLock(async () => {
      // قراءة طازة للعدّاد جوه القفل: لا كاش، ولا اعتماد على الذاكرة لوحدها
      const snap = await usageSnapshot({ fresh: true });
      if (!snap.ok) {
        return json(res, 503, {
          success: false,
          error: "usage_unverified",
          reason: snap.error,
          dailyCap
        });
      }
      const used = Math.max(daily.value(), snap.value);
      if (used >= dailyCap) {
        return json(res, 429, {
          success: false,
          error: "daily_cap_reached",
          sentToday: used,
          dailyCap,
          source: "brevo"
        });
      }
      if (recipientLimited(to)) {
        return json(res, 429, { success: false, error: "recipient_rate_limited", perRecipientPerHour: PER_RECIPIENT_PER_HOUR });
      }

      try {
        const response = await fetchImpl(brevoUrl, {
          method: "POST",
          headers: {
            "api-key": brevoApiKey,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            sender: from,
            to: [{ email: to }],
            subject,
            textContent: text
          })
        });
        if (!response.ok) {
          return json(res, 502, { success: false, error: "provider_failed", status: response.status });
        }
        daily.bump();
        const data = await response.json().catch(() => null);
        return json(res, 200, { success: true, messageId: (data && data.messageId) || null });
      } catch {
        return json(res, 502, { success: false, error: "provider_unreachable" });
      }
    });
  });
}

function tokenMatches(supplied, expectedToken) {
  if (!expectedToken || !supplied) return false;
  const expected = Buffer.from(expectedToken);
  const given = Buffer.from(supplied);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

if (process.env.NODE_ENV !== "test" && import.meta.url === `file://${process.argv[1]}`) {
  const server = createBridge();
  server.listen(PORT, () => {
    console.log(`[mail-bridge] listening on ${PORT} — configured: ${Boolean(BREVO_API_KEY && BRIDGE_TOKEN)}`);
    if (!BREVO_API_KEY || !BRIDGE_TOKEN) {
      console.error("[mail-bridge] ناقص متغير: BREVO_API_KEY أو MAIL_BRIDGE_TOKEN — الطلبات هترجع 503/401");
    }
  });
}
