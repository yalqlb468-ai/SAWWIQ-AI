/**
 * جسر البريد — SAWWIQ → Brevo
 *
 * التطبيق بيبعت POST JSON: { from, to, subject, text }
 * مع هيدر: Authorization: Bearer <MAIL_BRIDGE_TOKEN>
 * والجسر بيحوّله لنداء Brevo (POST /v3/smtp/email).
 *
 * متغيرات البيئة المطلوبة:
 *   BREVO_API_KEY      مفتاح Brevo (سري)
 *   MAIL_BRIDGE_TOKEN  نفس قيمة SAWWIQ_MAIL_WEBHOOK_TOKEN في تطبيق سَوِّق (سري)
 * الاختيارية:
 *   PORT               البورت (Render بيحدده)
 *   BREVO_API_URL      افتراضي https://api.brevo.com/v3/smtp/email (للاختبار)
 *   MAIL_FROM_EMAIL    مرسل مسموح بيه بس (حماية إضافية)
 */
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";

const BREVO_API_KEY = (process.env.BREVO_API_KEY || "").trim();
const BRIDGE_TOKEN = (process.env.MAIL_BRIDGE_TOKEN || "").trim();
const BREVO_API_URL = (process.env.BREVO_API_URL || "https://api.brevo.com/v3/smtp/email").trim();
const MAIL_FROM_EMAIL = (process.env.MAIL_FROM_EMAIL || "").trim().toLowerCase();
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 32 * 1024;
const PER_MINUTE = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// حد بسيط لكل IP عشان الجسر مايتحولش لسبام
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= PER_MINUTE) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  return false;
}

function tokenMatches(supplied, expectedToken) {
  if (!expectedToken || !supplied) return false;
  const expected = Buffer.from(expectedToken);
  const given = Buffer.from(supplied);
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

export function createBridge({ fetchImpl = fetch, brevoApiKey = BREVO_API_KEY, brevoUrl = BREVO_API_URL, bridgeToken = BRIDGE_TOKEN, allowFrom = MAIL_FROM_EMAIL } = {}) {
  return createServer(async (req, res) => {
    const ip = req.socket.remoteAddress || "unknown";

    if (req.method === "GET" && req.url === "/health") {
      return json(res, 200, { ok: true, provider: "brevo", configured: Boolean(brevoApiKey && bridgeToken) });
    }

    if (req.method !== "POST" || req.url !== "/") {
      return json(res, 404, { success: false, error: "not_found" });
    }

    if (rateLimited(ip)) {
      return json(res, 429, { success: false, error: "too_many_requests" });
    }

    const auth = String(req.headers.authorization || "");
    const supplied = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    if (!tokenMatches(supplied, bridgeToken)) {
      return json(res, 401, { success: false, error: "unauthorized" });
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch (error) {
      return json(res, error.status === 413 ? 413 : 400, { success: false, error: "invalid_json" });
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
      const data = await response.json().catch(() => null);
      return json(res, 200, { success: true, messageId: (data && data.messageId) || null });
    } catch {
      return json(res, 502, { success: false, error: "provider_unreachable" });
    }
  });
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
