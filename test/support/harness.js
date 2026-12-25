/**
 * تشغيل السيرفر محليًا للاختبارات: Supabase وهمي + Meta وهمي + بريد وهمي.
 * مفيش أي اتصال بالإنترنت ولا بأي خدمة حقيقية.
 */
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMockSupabase } from "./mock-supabase.js";
import { createMockMeta } from "./mock-meta.js";
import { createMockMail } from "./mock-mail.js";

export const ALLOWED_ORIGIN = "http://127.0.0.1:8080";

export async function bootApp({ meta = false, mail: withMail = true, metaOptions = {}, supabaseOptions = {}, env = {} } = {}) {
  const supabase = await createMockSupabase(supabaseOptions);
  const metaServer = meta ? await createMockMeta(metaOptions) : null;
  const mail = await createMockMail();

  // كل اختبار بيكتب في مجلد بيانات مؤقت — عشان مايلوثش payment-settings.json في الريبو
  const dataDir = await mkdtemp(path.join(tmpdir(), "sawwiq-data-"));
  process.env.SAWWIQ_DATA_DIR = dataDir;
  process.env.SAWWIQ_DELIVERABLES_DIR = path.join(dataDir, "deliverables");

  process.env.SUPABASE_URL = supabase.url;
  process.env.SUPABASE_SECRET_KEY = "test-secret-key";
  process.env.SAWWIQ_ADMIN_KEY = "test-admin-key-1234567890";
  process.env.SAWWIQ_SESSION_SECRET = "test-session-secret-0123456789abcdef";
  process.env.SAWWIQ_EXTRA_ORIGINS = ALLOWED_ORIGIN;
  if (withMail) process.env.SAWWIQ_MAIL_WEBHOOK_URL = mail.url;
  else delete process.env.SAWWIQ_MAIL_WEBHOOK_URL;
  process.env.SAWWIQ_META_ENABLED = meta ? "1" : "0";
  if (meta) {
    process.env.META_APP_ID = "test-app-id";
    process.env.META_APP_SECRET = "test-app-secret";
    process.env.META_REDIRECT_URI = "http://127.0.0.1:9/api/meta/oauth/callback";
    process.env.SAWWIQ_META_TOKEN_KEY = "a".repeat(64);
    process.env.META_GRAPH_BASE = `${metaServer.url}/v27.0`;
    process.env.META_DIALOG_BASE = "https://www.facebook.com/v27.0/dialog/oauth";
    process.env.META_POST_CONNECT_URL = `${ALLOWED_ORIGIN}/?meta=connected`;
    process.env.SAWWIQ_PUBLIC_BASE_URL = "http://127.0.0.1:9";
    process.env.SAWWIQ_META_STORE = "supabase";
    process.env.META_RATE_PER_MIN = "500";
  }
  Object.assign(process.env, env);

  const mod = await import("../../server.js");
  const server = mod.default.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  async function api(path, { method = "GET", body, raw, token, adminKey, origin, headers = {} } = {}) {
    const finalHeaders = { ...headers };
    let payload;
    if (raw !== undefined) {
      payload = raw;
    } else if (body !== undefined) {
      finalHeaders["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    if (token) finalHeaders.Authorization = `Bearer ${token}`;
    if (adminKey) finalHeaders["x-sawwiq-admin-key"] = adminKey;
    if (origin) finalHeaders.Origin = origin;
    const response = await fetch(base + path, {
      method,
      headers: finalHeaders,
      body: payload,
      redirect: "manual"
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: response.status, json, text, headers: response.headers };
  }

  async function register(email, password = "Test12345", extra = {}) {
    const result = await api("/api/auth/register", {
      method: "POST",
      body: { name: extra.name || "مستخدم تجريبي", email, phone: "0000000000", country: "LY", password }
    });
    return result;
  }

  return {
    api,
    register,
    base,
    supabase,
    metaServer,
    mail,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await supabase.close();
      if (metaServer) await metaServer.close();
      await mail.close();
    }
  };
}
