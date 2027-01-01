/**
 * إرسال البريد مباشرة عبر Brevo من داخل التطبيق (بدون خدمة جسر منفصلة).
 *
 * نفس حمايات الجسر، لأن الجسر هو اللي كان بيحميها قبل كده:
 * - سقف يومي لكل الخدمة، والرقم الرسمي من إحصائيات Brevo نفسها (بيعيش بعد إعادة
 *   التشغيل وبيتشارك بين النسخ)، وعدّاد الذاكرة كحد أدنى في نفس العملية.
 * - فشل مغلق: لو مقدرناش نتحقق من العدّاد، مفيش إرسال خالص (usage_unverified).
 * - سقف لكل مستلم في الساعة، وسقف إجمالي في الدقيقة للخدمة كلها.
 * - قفل واحد حوالين: قراءة العدّاد → فحص السقف → الإرسال → الزيادة، عشان طلبين
 *   متزامنين مايعدّوش آخر مكان مع بعض.
 * - مفيش أي قرار بيعتمد على ترويسة يكتبها المستدعي.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseFrom(value) {
  const raw = String(value || "").trim();
  const angled = raw.match(/^(.*)<([^>]+)>\s*$/);
  if (angled) {
    const name = angled[1].trim().replace(/^"|"$/g, "").trim();
    return { name: name || undefined, email: angled[2].trim().toLowerCase() };
  }
  return { email: raw.toLowerCase() };
}

function mailError(code, status, extra = {}) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  Object.assign(error, extra);
  return error;
}

export function createMailer({
  brevoApiKey = "",
  brevoUrl = "https://api.brevo.com/v3/smtp/email",
  statsUrl = "https://api.brevo.com/v3/smtp/statistics/aggregatedReport",
  from = "",
  dailyCap = 250,
  globalPerMinute = 60,
  perRecipientPerHour = 5,
  fetchImpl = fetch,
  now = () => Date.now(),
  statsTimeoutMs = 4000
} = {}) {
  const sender = parseFrom(from);
  const configured = Boolean(brevoApiKey && EMAIL_RE.test(sender.email));
  const globalHits = [];
  const recipientHits = new Map();
  let dayKey = "";
  let sentToday = 0;

  let tail = Promise.resolve();
  function withSendLock(task) {
    const run = tail.then(task, task);
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  function day() {
    const key = new Date(now()).toISOString().slice(0, 10);
    if (key !== dayKey) {
      dayKey = key;
      sentToday = 0;
    }
    return key;
  }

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
    if (recent.length >= perRecipientPerHour) {
      recipientHits.set(email, recent);
      return true;
    }
    recent.push(at);
    recipientHits.set(email, recent);
    return false;
  }

  // كام رسالة اتبعتت النهاردة على حساب Brevo — المصدر الوحيد للرقم
  async function providerUsed(dayKeyValue) {
    if (!brevoApiKey) return { value: 0, ok: false, error: "no_key" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), statsTimeoutMs);
    try {
      const response = await fetchImpl(`${statsUrl}?startDate=${dayKeyValue}&endDate=${dayKeyValue}`, {
        headers: { "api-key": brevoApiKey, Accept: "application/json" },
        signal: controller.signal
      });
      if (!response.ok) return { value: 0, ok: false, error: `stats_${response.status}` };
      const data = await response.json().catch(() => null);
      const requests = Number(data && data.requests);
      if (!Number.isFinite(requests) || requests < 0) return { value: 0, ok: false, error: "stats_unreadable" };
      return { value: Math.floor(requests), ok: true, error: "" };
    } catch (error) {
      const aborted = error && (error.name === "AbortError" || error.code === "ABORT_ERR");
      return { value: 0, ok: false, error: aborted ? "stats_timeout" : "stats_unreachable" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function send({ to, subject, text }) {
    if (!configured) throw mailError("mail_not_configured", 503);
    const recipient = String(to || "").trim().toLowerCase();
    if (!EMAIL_RE.test(recipient)) throw mailError("invalid_recipient", 400);
    const safeSubject = String(subject || "").slice(0, 200);
    const safeText = String(text || "").slice(0, 20_000);
    if (!safeSubject || !safeText) throw mailError("invalid_payload", 400);

    if (globalLimited()) throw mailError("service_rate_limited", 429);

    return withSendLock(async () => {
      const today = day();
      const usage = await providerUsed(today);
      if (!usage.ok) {
        throw mailError("usage_unverified", 503, { reason: usage.error });
      }
      const used = Math.max(sentToday, usage.value);
      if (used >= dailyCap) throw mailError("daily_cap_reached", 429, { sentToday: used, dailyCap });
      if (recipientLimited(recipient)) throw mailError("recipient_rate_limited", 429, { perRecipientPerHour });

      let response;
      try {
        response = await fetchImpl(brevoUrl, {
          method: "POST",
          headers: { "api-key": brevoApiKey, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            sender,
            to: [{ email: recipient }],
            subject: safeSubject,
            textContent: safeText
          })
        });
      } catch {
        throw mailError("provider_unreachable", 502);
      }
      if (!response.ok) throw mailError("provider_failed", 502, { providerStatus: response.status });
      day();
      sentToday += 1;
      const data = await response.json().catch(() => null);
      return { messageId: (data && data.messageId) || null };
    });
  }

  return {
    configured,
    send,
    limits: { dailyCap, globalPerMinute, perRecipientPerHour },
    sentToday: () => {
      day();
      return sentToday;
    }
  };
}
