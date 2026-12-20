/**
 * ربط حساب Meta — سَوِّق | SAWWIQ AI
 * ------------------------------------------------------------
 * تصميم الربط هنا مبني على "الحالة + تسليم من الواجهة" (state + frontend completion)
 * بدل الكوكيز، لأن كوكي الطرف التالت بيتحجب في Safari وFirefox وiOS
 * (ومعاه الربط بيفشل في متصفحات كتير).
 *
 * الفلو:
 *  1) POST /api/meta/oauth/start   (بتوكن المستخدم)
 *     → بنعمل state عشوائي مربوط بمعرّف المستخدم + صلاحية 10 دقايق، وبنرجّع رابط Meta.
 *  2) المستخدم يوافق على صفحة Meta الرسمية → Meta ترجّعه لـ GET /api/meta/oauth/callback
 *  3) الكولباك بيستهلك الـ state (مرة واحدة)، بيبدّل الكود بتوكن طويل، بيتأكد إن التوكن
 *     تابع لتطبيقنا، وبيخزّن التوكن **مشفّر** في صف "معلّق" بمعرّف عشوائي (ref) لمدة 10 دقايق،
 *     وبعدين بيرجّع المتصفح للواجهة بـ ?meta=pending&ref=...
 *  4) الواجهة بتنادي POST /api/meta/oauth/complete بـ ref + توكن المستخدم.
 *     لو صاحب الـ ref مش نفس المستخدم المسجّل → 403. ده اللي بيمنع هجوم ربط حساب
 *     (مهاجم يبدأ الفلو بحسابه ويخلي الضحية تكمله بحسابها).
 *
 * مفيش كوكي في أي خطوة، فالفلو بيشتغل على كل المتصفحات.
 */

import express from "express";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv
} from "node:crypto";

export const DEFAULT_SCOPES = [
  "ads_read",
  "ads_management",
  "pages_show_list",
  "pages_read_engagement"
];

const STATE_TTL_MS = 10 * 60 * 1000;              // صلاحية رابط البدء
const PENDING_TTL_MS = 10 * 60 * 1000;            // صلاحية الربط المعلّق قبل ما الواجهة تكمله
const REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // نجدّد التوكن لو باقي له أقل من 7 أيام

/* =========================
   1) الإعدادات
========================= */

export function metaConfigFromEnv(env = process.env) {
  const clean = (value) => String(value || "").trim();
  const graphVersion = clean(env.META_GRAPH_VERSION) || "v27.0";
  const scopes = (clean(env.META_SCOPES) || DEFAULT_SCOPES.join(","))
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const tokenKeyRaw = clean(env.SAWWIQ_META_TOKEN_KEY);
  let tokenKey = null;
  if (tokenKeyRaw) {
    const asBuffer = /^[0-9a-fA-F]{64}$/.test(tokenKeyRaw)
      ? Buffer.from(tokenKeyRaw, "hex")
      : Buffer.from(tokenKeyRaw, "base64");
    if (asBuffer.length === 32) tokenKey = asBuffer;
  }

  return {
    enabled: clean(env.SAWWIQ_META_ENABLED) === "1",
    appId: clean(env.META_APP_ID),
    appSecret: clean(env.META_APP_SECRET),
    redirectUri: clean(env.META_REDIRECT_URI),
    graphVersion,
    graphBase: (clean(env.META_GRAPH_BASE) || `https://graph.facebook.com/${graphVersion}`).replace(/\/+$/, ""),
    dialogBase: clean(env.META_DIALOG_BASE) || `https://www.facebook.com/${graphVersion}/dialog/oauth`,
    postConnectUrl: clean(env.META_POST_CONNECT_URL) || "https://yalqlb468-ai.github.io/SAWWIQ-AI/",
    scopes,
    loginConfigId: clean(env.META_LOGIN_CONFIG_ID),
    tokenKey,
    storeMode: clean(env.SAWWIQ_META_STORE) || "supabase",
    supabaseUrl: clean(env.SUPABASE_URL).replace(/\/+$/, ""),
    supabaseKey: clean(env.SUPABASE_SECRET_KEY) || clean(env.SUPABASE_SERVICE_ROLE_KEY),
    ratePerMinute: Number(clean(env.META_RATE_PER_MIN)) || 20,
    stateTtlMs: STATE_TTL_MS,
    pendingTtlMs: PENDING_TTL_MS,
    refreshWindowMs: REFRESH_WINDOW_MS,
    publicBaseUrl: (clean(env.SAWWIQ_PUBLIC_BASE_URL) || "https://sawwiq-ai.onrender.com").replace(/\/+$/, "")
  };
}

export function metaConfigured(cfg) {
  if (!cfg) return false;
  if (!cfg.appId || !cfg.appSecret || !cfg.redirectUri || !cfg.tokenKey) return false;
  if (cfg.storeMode === "supabase" && !(cfg.supabaseUrl && cfg.supabaseKey)) return false;
  return true;
}

// معلومات عامة بسيطة فقط — مفيش صلاحيات ولا إصدار Graph ولا أي تفاصيل إعداد.
export function metaHealth(cfg) {
  return {
    enabled: Boolean(cfg && cfg.enabled),
    configured: metaConfigured(cfg)
  };
}

/* =========================
   2) التشفير (AES-256-GCM)
========================= */

export function encryptSecret(plaintext, key, aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64")
  };
}

export function decryptSecret(blob, key, aad) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.iv, "base64"));
  if (aad) decipher.setAAD(Buffer.from(String(aad), "utf8"));
  decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, "base64")),
    decipher.final()
  ]).toString("utf8");
}

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

/* =========================
   3) تنظيف اللوج من أي سر
========================= */

export function redact(value) {
  return String(value == null ? "" : value)
    .replace(/(access_token=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(input_token=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(fb_exchange_token=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(client_secret=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(appsecret_proof=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/sb_publishable_[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "[REDACTED]")
    .replace(/\bEAA[A-Za-z0-9]{20,}/g, "[REDACTED]")
    .replace(/\bgsk_[A-Za-z0-9]{10,}/g, "[REDACTED]");
}

function makeLogger(sink) {
  const write = sink || ((line) => console.log(line));
  return (event, fields) => {
    const safe = {};
    for (const [key, value] of Object.entries(fields || {})) {
      if (value === undefined || value === null) continue;
      safe[key] = typeof value === "string" ? redact(value).slice(0, 200) : value;
    }
    write(`[meta] ${redact(event)} ${JSON.stringify(safe)}`);
  };
}

/* =========================
   4) المخزن: ذاكرة (للاختبار) أو Supabase (للإنتاج)
========================= */

export function createMemoryStore() {
  const connections = new Map();   // user_id → row
  const states = new Map();        // state → row
  const pendings = new Map();      // ref → row
  const deletions = new Map();     // code → row
  return {
    kind: "memory",
    async getConnection(userId) { return connections.get(userId) || null; },
    async saveConnection(record) { connections.set(record.user_id, { ...record }); return record; },
    async deleteConnection(userId) {
      const had = connections.delete(userId);
      return had;
    },
    async findConnectionsByFbUser(fbUserId) {
      return [...connections.values()].filter((row) => String(row.fb_user_id) === String(fbUserId));
    },
    async deleteConnectionsByFbUser(fbUserId) {
      let deleted = 0;
      for (const [key, row] of [...connections]) {
        if (String(row.fb_user_id) === String(fbUserId)) { connections.delete(key); deleted += 1; }
      }
      return deleted;
    },
    async putState(record) { states.set(record.state, { ...record }); },
    async takeState(state) {
      const row = states.get(state) || null;
      if (row) states.delete(state);
      return row;
    },
    async deleteStatesForUser(userId) {
      for (const [key, row] of [...states]) if (row.user_id === userId) states.delete(key);
    },
    async putPending(record) { pendings.set(record.ref, { ...record }); },
    // استهلاك ذري مشروط: بيحذف بس لو الـref والمستخدم متطابقين مع بعض
    async takePendingForUser(ref, userId) {
      const row = pendings.get(ref);
      if (!row || String(row.user_id) !== String(userId)) return null;
      pendings.delete(ref);
      return row;
    },
    // قراءة بدون حذف (عشان نفرّق بين "مش موجود" و"بتاع حساب تاني")
    async peekPending(ref) { return pendings.get(ref) || null; },
    async deletePendingsForUser(userId) {
      for (const [key, row] of [...pendings]) if (row.user_id === userId) pendings.delete(key);
    },
    async putDeletionRequest(record) { deletions.set(record.code, { ...record }); return record; },
    async getDeletionRequest(code) { return deletions.get(code) || null; },
    // أدوات للاختبار فقط
    _dump() { return { connections, states, pendings, deletions }; }
  };
}

export function createSupabaseStore(cfg, fetchImpl = fetch) {
  const table = (name) => `${cfg.supabaseUrl}/rest/v1/${name}`;
  const headers = (extra = {}) => ({
    apikey: cfg.supabaseKey,
    Authorization: `Bearer ${cfg.supabaseKey}`,
    "Content-Type": "application/json",
    ...extra
  });

  async function call(url, options) {
    const response = await fetchImpl(url, { ...options, headers: headers(options && options.headers) });
    const raw = await response.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
    if (!response.ok) {
      const error = new Error("meta_store_failed");
      error.status = response.status;
      error.code = (data && (data.code || data.message)) || null;
      throw error;
    }
    return data;
  }

  return {
    kind: "supabase",
    async getConnection(userId) {
      const rows = await call(`${table("meta_connections")}?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },
    async saveConnection(record) {
      const rows = await call(`${table("meta_connections")}?on_conflict=user_id`, {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify(record)
      });
      return Array.isArray(rows) && rows[0] ? rows[0] : record;
    },
    async deleteConnection(userId) {
      const rows = await call(`${table("meta_connections")}?user_id=eq.${encodeURIComponent(userId)}`, {
        method: "DELETE",
        headers: { Prefer: "return=representation" }
      });
      return Array.isArray(rows) && rows.length > 0;
    },
    // كل الصفوف المرتبطة بحساب Facebook واحد (ممكن يكون أكتر من صف)
    async findConnectionsByFbUser(fbUserId) {
      const rows = await call(`${table("meta_connections")}?fb_user_id=eq.${encodeURIComponent(fbUserId)}&select=user_id,fb_user_id`);
      return Array.isArray(rows) ? rows : [];
    },
    async deleteConnectionsByFbUser(fbUserId) {
      const rows = await call(`${table("meta_connections")}?fb_user_id=eq.${encodeURIComponent(fbUserId)}`, {
        method: "DELETE",
        headers: { Prefer: "return=representation" }
      });
      return Array.isArray(rows) ? rows.length : 0;
    },
    async putState(record) {
      await call(table("meta_oauth_states"), { method: "POST", body: JSON.stringify(record) });
    },
    async takeState(state) {
      // DELETE ... return=representation = استخدام واحد فقط، ذري
      const rows = await call(`${table("meta_oauth_states")}?state=eq.${encodeURIComponent(state)}`, {
        method: "DELETE",
        headers: { Prefer: "return=representation" }
      });
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },
    async deleteStatesForUser(userId) {
      await call(`${table("meta_oauth_states")}?user_id=eq.${encodeURIComponent(userId)}`, { method: "DELETE" });
    },
    async putPending(record) {
      await call(table("meta_oauth_pending"), { method: "POST", body: JSON.stringify(record) });
    },
    // استهلاك ذري مشروط: DELETE … WHERE ref = ? AND user_id = ?
    // يعني الحذف والتحقق من الملكية في نفس العملية — مفيش نافذة بينهم.
    async takePendingForUser(ref, userId) {
      const rows = await call(
        `${table("meta_oauth_pending")}?ref=eq.${encodeURIComponent(ref)}&user_id=eq.${encodeURIComponent(userId)}`,
        { method: "DELETE", headers: { Prefer: "return=representation" } }
      );
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },
    async peekPending(ref) {
      const rows = await call(`${table("meta_oauth_pending")}?ref=eq.${encodeURIComponent(ref)}&select=ref,user_id,expires_at&limit=1`);
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },
    async deletePendingsForUser(userId) {
      await call(`${table("meta_oauth_pending")}?user_id=eq.${encodeURIComponent(userId)}`, { method: "DELETE" });
    },
    async putDeletionRequest(record) {
      const rows = await call(table("meta_deletion_requests"), {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(record)
      });
      return Array.isArray(rows) && rows[0] ? rows[0] : record;
    },
    async getDeletionRequest(code) {
      const rows = await call(`${table("meta_deletion_requests")}?code=eq.${encodeURIComponent(code)}&select=*&limit=1`);
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    }
  };
}

/* =========================
   5) عميل Meta (Graph API)
   التوكن بيتبعت في الهيدر بدل الـquery string (مفيش توكن في أي URL).
========================= */

function createMetaClient(cfg, fetchImpl = fetch) {
  const appToken = `${cfg.appId}|${cfg.appSecret}`;
  const appSecretProof = (token) =>
    createHmac("sha256", cfg.appSecret).update(String(token)).digest("hex");

  async function getJson(url, token) {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    if (!response.ok || !data || data.error) {
      const error = new Error("meta_api_failed");
      error.status = response.status;
      error.code = (data && data.error && (data.error.code || data.error.type)) || null;
      // رسالة Meta ممكن تحتوي بيانات المستخدم — بنمرّرها على redact قبل أي لوج.
      error.detail = (data && data.error && data.error.message) || null;
      throw error;
    }
    return data;
  }

  return {
    async exchangeCode(code) {
      const url = new URL(`${cfg.graphBase}/oauth/access_token`);
      url.searchParams.set("client_id", cfg.appId);
      url.searchParams.set("redirect_uri", cfg.redirectUri);
      url.searchParams.set("code", code);
      // السر في الهيدر مش في الرابط
      const response = await fetchImpl(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_secret: cfg.appSecret }).toString()
      });
      const raw = await response.text();
      let data = null;
      try { data = JSON.parse(raw); } catch { data = null; }
      if (!response.ok || !data || !data.access_token) {
        const error = new Error("meta_api_failed");
        error.status = response.status;
        error.code = (data && data.error && (data.error.code || data.error.type)) || "no_token";
        error.detail = (data && data.error && data.error.message) || null;
        throw error;
      }
      return { token: data.access_token, expiresIn: Number(data.expires_in) || 0 };
    },

    async exchangeLongLived(token) {
      const url = new URL(`${cfg.graphBase}/oauth/access_token`);
      url.searchParams.set("grant_type", "fb_exchange_token");
      url.searchParams.set("client_id", cfg.appId);
      const response = await fetchImpl(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_secret: cfg.appSecret,
          fb_exchange_token: token
        }).toString()
      });
      const raw = await response.text();
      let data = null;
      try { data = JSON.parse(raw); } catch { data = null; }
      if (!response.ok || !data || !data.access_token) {
        const error = new Error("meta_api_failed");
        error.status = response.status;
        error.code = (data && data.error && (data.error.code || data.error.type)) || "no_token";
        error.detail = (data && data.error && data.error.message) || null;
        throw error;
      }
      return { token: data.access_token, expiresIn: Number(data.expires_in) || 0 };
    },

    async debugToken(token) {
      const url = new URL(`${cfg.graphBase}/debug_token`);
      url.searchParams.set("input_token", token);
      const data = await getJson(url.toString(), appToken);
      return (data && data.data) || null;
    },

    async me(token) {
      const url = new URL(`${cfg.graphBase}/me`);
      url.searchParams.set("fields", "id,name");
      url.searchParams.set("appsecret_proof", appSecretProof(token));
      return getJson(url.toString(), token);
    },

    async adAccounts(token) {
      const url = new URL(`${cfg.graphBase}/me/adaccounts`);
      url.searchParams.set("fields", "id,name,account_status,currency,timezone_name");
      url.searchParams.set("limit", "100");
      url.searchParams.set("appsecret_proof", appSecretProof(token));
      const data = await getJson(url.toString(), token);
      return Array.isArray(data && data.data) ? data.data : [];
    },

    async revoke(token) {
      const url = new URL(`${cfg.graphBase}/me/permissions`);
      url.searchParams.set("appsecret_proof", appSecretProof(token));
      const response = await fetchImpl(url.toString(), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` }
      });
      return response.ok;
    }
  };
}

/* =========================
   6) أدوات مساعدة
========================= */

function parseSignedRequest(signedRequest, appSecret) {
  // الشكل: <signature>.<payload> — توقيع HMAC-SHA256 على نص الـpayload بسر التطبيق
  const parts = String(signedRequest || "").split(".");
  if (parts.length !== 2) return null;
  const expected = createHmac("sha256", appSecret).update(parts[1]).digest();
  const supplied = Buffer.from(parts[0], "base64url");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function tokenColumns(secret, key, userId) {
  const blob = encryptSecret(secret, key, userId);
  return { token_ciphertext: blob.ciphertext, token_iv: blob.iv, token_tag: blob.tag };
}

function expiresInToDate(expiresIn) {
  const seconds = Number(expiresIn) || 0;
  return seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null;
}

function publicConnection(row) {
  if (!row) return { connected: false };
  return {
    connected: row.status !== "needs_reconnect",
    needsReconnect: row.status === "needs_reconnect",
    fbUserId: row.fb_user_id || "",
    fbUserName: row.fb_user_name || "",
    scopes: Array.isArray(row.scopes) ? row.scopes : String(row.scopes || "").split(",").filter(Boolean),
    accounts: Array.isArray(row.accounts) ? row.accounts : [],
    connectedAt: row.connected_at || null,
    updatedAt: row.updated_at || null,
    tokenExpiresAt: row.token_expires_at || null
  };
}

/* =========================
   7) الراوتر
========================= */

export function createMetaRouter(cfg, options = {}) {
  const router = express.Router();
  const requireAuth = options.requireAuth || ((req, res, next) => {
    if (!req.user || !req.user.id) return res.status(401).json({ success: false, error: "مطلوب تسجيل الدخول." });
    return next();
  });
  const store = options.store || (cfg.storeMode === "memory" ? createMemoryStore() : createSupabaseStore(cfg, options.fetchImpl || fetch));
  const log = makeLogger(options.logSink);
  const client = createMetaClient(cfg, options.fetchImpl || fetch);
  const ready = () => cfg.enabled && metaConfigured(cfg);

  // حد بسيط للطلبات على مسارات الربط (لكل IP)
  const hits = new Map();
  const WINDOW_MS = 60 * 1000;
  const PER_WINDOW = Number(cfg.ratePerMinute) || 20;
  function limited(req, res, next) {
    const ip = req.ip || "unknown";
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
    if (recent.length >= PER_WINDOW) {
      hits.set(ip, recent);
      return res.status(429).json({ success: false, error: "محاولات كثيرة، حاول بعد دقيقة." });
    }
    recent.push(now);
    hits.set(ip, recent);
    next();
  }

  function noStore(res) {
    res.set("Cache-Control", "no-store");
    return res;
  }

  function unavailable(res) {
    noStore(res);
    return res.status(503).json({
      success: false,
      enabled: Boolean(cfg.enabled),
      error: "ربط Meta غير مفعّل حاليًا."
    });
  }

  function redirectBack(res, outcome, reason, extra) {
    let target;
    try { target = new URL(cfg.postConnectUrl); } catch { target = new URL("https://yalqlb468-ai.github.io/SAWWIQ-AI/"); }
    target.searchParams.set("meta", outcome);
    if (reason) target.searchParams.set("reason", reason);
    for (const [key, value] of Object.entries(extra || {})) {
      if (value) target.searchParams.set(key, String(value));
    }
    res.set("Cache-Control", "no-store");
    return res.redirect(302, target.toString());
  }

  async function validToken(row) {
    if (!row || !row.token_ciphertext) return null;
    const token = decryptSecret(
      { ciphertext: row.token_ciphertext, iv: row.token_iv, tag: row.token_tag },
      cfg.tokenKey,
      row.user_id
    );
    const expiresAt = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;
    if (expiresAt && expiresAt - Date.now() > cfg.refreshWindowMs) return token;
    try {
      const fresh = await client.exchangeLongLived(token);
      await store.saveConnection({
        ...row,
        ...tokenColumns(fresh.token, cfg.tokenKey, row.user_id),
        token_expires_at: expiresInToDate(fresh.expiresIn),
        last_refresh_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        status: "connected"
      });
      log("token_refreshed_lazily", { userId: row.user_id });
      return fresh.token;
    } catch (error) {
      // التوكن فشل تجديده: الحالة بتتحول لـ needs_reconnect بدل ما نرجّع توكن ميت بصمت
      log("token_refresh_failed", { userId: row.user_id, code: error && error.code });
      try {
        await store.saveConnection({ ...row, status: "needs_reconnect", updated_at: new Date().toISOString() });
      } catch { /* تجاهل */ }
      return null;
    }
  }

  router.get("/health", (req, res) => noStore(res).json({ success: true, ...metaHealth(cfg) }));

  router.get("/status", requireAuth, async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    try {
      const row = await store.getConnection(req.user.id);
      return res.json({ success: true, ...publicConnection(row) });
    } catch (error) {
      log("status_failed", { userId: req.user.id, code: error && error.code });
      return res.status(500).json({ success: false, error: "تعذر قراءة حالة الربط." });
    }
  });

  router.post("/oauth/start", requireAuth, limited, async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    try {
      const state = randomBytes(32).toString("base64url");
      await store.putState({
        state,
        user_id: req.user.id,
        expires_at: new Date(Date.now() + cfg.stateTtlMs).toISOString(),
        created_at: new Date().toISOString()
      });
      const url = new URL(cfg.dialogBase);
      url.searchParams.set("client_id", cfg.appId);
      url.searchParams.set("redirect_uri", cfg.redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("response_type", "code");
      if (cfg.loginConfigId) {
        url.searchParams.set("config_id", cfg.loginConfigId);
      } else {
        url.searchParams.set("scope", cfg.scopes.join(","));
      }
      log("oauth_start", { userId: req.user.id });
      return res.json({ success: true, authUrl: url.toString() });
    } catch (error) {
      log("oauth_start_failed", { userId: req.user.id, code: error && error.code });
      return res.status(500).json({ success: false, error: "تعذر بدء الربط حاليًا." });
    }
  });

  // Meta بترجّع المتصفح هنا. مفيش كوكي ولا جلسة: الأمان من الـstate + خطوة الإكمال في الواجهة.
  router.get("/oauth/callback", limited, async (req, res) => {
    if (!ready()) return unavailable(res);
    const query = req.query || {};
    if (query.error) {
      log("oauth_denied", { reason: String(query.error) });
      return redirectBack(res, "error", "user_denied");
    }
    if (!query.state || !query.code) {
      log("oauth_bad_request", {});
      return redirectBack(res, "error", "invalid_request");
    }

    let record;
    try {
      record = await store.takeState(String(query.state));
    } catch (error) {
      log("oauth_state_lookup_failed", { code: error && error.code });
      return redirectBack(res, "error", "state_unavailable");
    }
    if (!record) {
      log("oauth_state_unknown", {});
      return redirectBack(res, "error", "invalid_state");
    }
    if (!record.expires_at || Date.now() > Date.parse(record.expires_at)) {
      log("oauth_state_expired", { userId: record.user_id });
      return redirectBack(res, "error", "expired_state");
    }

    try {
      const shortLived = await client.exchangeCode(String(query.code));
      const longLived = await client.exchangeLongLived(shortLived.token);

      // تأكيد إن التوكن بتاع تطبيقنا فعلًا
      const debug = await client.debugToken(longLived.token);
      if (debug && debug.is_valid === false) throw Object.assign(new Error("meta_api_failed"), { code: "invalid_token" });
      if (debug && debug.app_id && String(debug.app_id) !== String(cfg.appId)) {
        throw Object.assign(new Error("meta_api_failed"), { code: "wrong_app" });
      }

      const profile = await client.me(longLived.token);
      const accounts = await client.adAccounts(longLived.token);
      const grantedScopes = (debug && Array.isArray(debug.scopes) && debug.scopes.length)
        ? debug.scopes
        : cfg.scopes;

      // بنخزّن الربط "معلّق" لحد ما الواجهة تكمله بتوكن صاحب الحساب نفسه.
      const ref = randomBytes(32).toString("base64url");
      const fbUserId = String(profile.id || (debug && debug.user_id) || "");
      await store.putPending({
        ref,
        user_id: record.user_id,
        fb_user_id: fbUserId,
        fb_user_name: String(profile.name || ""),
        ...tokenColumns(longLived.token, cfg.tokenKey, record.user_id),
        token_expires_at: expiresInToDate(longLived.expiresIn || (debug && debug.expires_at ? debug.expires_at - Math.floor(Date.now() / 1000) : 0)),
        scopes: grantedScopes,
        accounts: accounts.map((account) => ({
          id: account.id,
          name: account.name,
          status: account.account_status,
          currency: account.currency,
          timezone: account.timezone_name
        })),
        expires_at: new Date(Date.now() + cfg.pendingTtlMs).toISOString(),
        created_at: new Date().toISOString()
      });
      log("oauth_authorized", { userId: record.user_id, accounts: accounts.length });
      return redirectBack(res, "pending", null, { ref });
    } catch (error) {
      log("oauth_exchange_failed", { userId: record.user_id, code: error && error.code, detail: error && error.detail });
      return redirectBack(res, "error", "exchange_failed");
    }
  });

  // الإكمال: لازم المستخدم المسجّل هو نفسه صاحب الـstate الأصلي.
  router.post("/oauth/complete", requireAuth, limited, async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    const ref = String((req.body && req.body.ref) || "").trim();
    if (!ref || ref.length > 200) {
      return res.status(400).json({ success: false, error: "طلب ربط غير صالح." });
    }
    try {
      // الاستهلاك بيحصل فقط لو الـref تابع لنفس المستخدم، في نفس العملية.
      // كده محاولة حساب تاني ما بتحرقش الربط على صاحبه.
      const pending = await store.takePendingForUser(ref, req.user.id);
      if (!pending) {
        const foreign = await store.peekPending(ref);
        if (foreign) {
          log("oauth_complete_wrong_user", { userId: req.user.id });
          return res.status(403).json({ success: false, error: "هذا الربط مش تابع لحسابك." });
        }
        return res.status(404).json({ success: false, error: "انتهت صلاحية الربط. ابدأ من جديد." });
      }
      if (!pending.expires_at || Date.now() > Date.parse(pending.expires_at)) {
        return res.status(410).json({ success: false, error: "انتهت صلاحية الربط. ابدأ من جديد." });
      }
      await store.saveConnection({
        user_id: req.user.id,
        fb_user_id: pending.fb_user_id || "",
        fb_user_name: pending.fb_user_name || "",
        token_ciphertext: pending.token_ciphertext,
        token_iv: pending.token_iv,
        token_tag: pending.token_tag,
        token_expires_at: pending.token_expires_at,
        scopes: pending.scopes || [],
        accounts: pending.accounts || [],
        status: "connected",
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_refresh_at: new Date().toISOString()
      });
      log("oauth_connected", { userId: req.user.id, accounts: (pending.accounts || []).length });
      const row = await store.getConnection(req.user.id);
      return res.json({ success: true, ...publicConnection(row) });
    } catch (error) {
      log("oauth_complete_failed", { userId: req.user.id, code: error && error.code });
      return res.status(500).json({ success: false, error: "تعذر إكمال الربط حاليًا." });
    }
  });

  router.post("/oauth/disconnect", requireAuth, limited, async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    try {
      const row = await store.getConnection(req.user.id);
      let revoked = false;
      if (row && row.token_ciphertext) {
        try {
          const token = decryptSecret(
            { ciphertext: row.token_ciphertext, iv: row.token_iv, tag: row.token_tag },
            cfg.tokenKey,
            row.user_id
          );
          revoked = await client.revoke(token);
        } catch (error) {
          log("oauth_revoke_failed", { userId: req.user.id, code: error && error.code });
        }
      }
      await store.deleteConnection(req.user.id);
      await store.deleteStatesForUser(req.user.id);
      await store.deletePendingsForUser(req.user.id);
      log("oauth_disconnected", { userId: req.user.id, revoked });
      return res.json({ success: true, revokedAtMeta: revoked });
    } catch (error) {
      log("oauth_disconnect_failed", { userId: req.user.id, code: error && error.code });
      return res.status(500).json({ success: false, error: "تعذر إلغاء الربط حاليًا." });
    }
  });

  router.post("/token/refresh", requireAuth, limited, async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    try {
      const row = await store.getConnection(req.user.id);
      if (!row || !row.token_ciphertext) {
        return res.status(404).json({ success: false, error: "مفيش ربط محفوظ لهذا الحساب." });
      }
      const current = decryptSecret(
        { ciphertext: row.token_ciphertext, iv: row.token_iv, tag: row.token_tag },
        cfg.tokenKey,
        row.user_id
      );
      const fresh = await client.exchangeLongLived(current);
      await store.saveConnection({
        ...row,
        ...tokenColumns(fresh.token, cfg.tokenKey, row.user_id),
        token_expires_at: expiresInToDate(fresh.expiresIn),
        status: "connected",
        updated_at: new Date().toISOString(),
        last_refresh_at: new Date().toISOString()
      });
      log("token_refreshed", { userId: req.user.id });
      return res.json({ success: true, tokenExpiresAt: expiresInToDate(fresh.expiresIn) });
    } catch (error) {
      log("token_refresh_failed", { userId: req.user.id, code: error && error.code });
      try {
        const row = await store.getConnection(req.user.id);
        if (row) await store.saveConnection({ ...row, status: "needs_reconnect", updated_at: new Date().toISOString() });
      } catch { /* تجاهل */ }
      return res.status(409).json({ success: false, needsReconnect: true, error: "انتهت صلاحية الربط. أعد الربط من جديد." });
    }
  });

  router.get("/accounts", requireAuth, limited, async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    try {
      const row = await store.getConnection(req.user.id);
      if (!row) return res.status(404).json({ success: false, error: "مفيش ربط محفوظ لهذا الحساب." });
      const token = await validToken(row);
      if (!token) return res.status(409).json({ success: false, needsReconnect: true, error: "أعد الربط من جديد." });
      const accounts = await client.adAccounts(token);
      return res.json({
        success: true,
        accounts: accounts.map((account) => ({
          id: account.id,
          name: account.name,
          status: account.account_status,
          currency: account.currency,
          timezone: account.timezone_name
        }))
      });
    } catch (error) {
      log("accounts_failed", { userId: req.user.id, code: error && error.code });
      return res.status(502).json({ success: false, error: "تعذر تحميل الحسابات الإعلانية من Meta." });
    }
  });

  // Meta بتبعت هنا طلب حذف بيانات (signed_request موقّع بسر التطبيق).
  // الحذف فعلي: كل صفوف الربط لنفس حساب Facebook + الحالات المعلّقة + الحالات المؤقتة.
  router.post("/data-deletion", express.urlencoded({ extended: false, limit: "16kb" }), async (req, res) => {
    if (!ready()) return unavailable(res);
    const payload = parseSignedRequest(req.body && req.body.signed_request, cfg.appSecret);
    if (!payload || !payload.user_id) {
      return res.status(400).json({ success: false, error: "طلب غير صالح." });
    }
    const fbUserId = String(payload.user_id);
    const confirmation = randomBytes(8).toString("hex");
    try {
      const rows = await store.findConnectionsByFbUser(fbUserId);
      let deleted = 0;
      for (const row of rows) {
        if (row && row.user_id) {
          await store.deleteStatesForUser(row.user_id);
          await store.deletePendingsForUser(row.user_id);
        }
      }
      deleted = await store.deleteConnectionsByFbUser(fbUserId);
      await store.putDeletionRequest({
        code: confirmation,
        fb_user_id: fbUserId,
        deleted_rows: Number(deleted) || 0,
        status: "completed",
        created_at: new Date().toISOString()
      });
      log("data_deletion_completed", { fbUserId, rows: Number(deleted) || 0 });
    } catch (error) {
      log("data_deletion_failed", { fbUserId, code: error && error.code });
      return res.status(500).json({ success: false, error: "تعذر تنفيذ الحذف حاليًا." });
    }
    return res.json({
      url: `${cfg.publicBaseUrl}/api/meta/data-deletion/status?code=${confirmation}`,
      confirmation_code: confirmation
    });
  });

  // حالة حقيقية لطلب حقيقي: كود مش موجود = 404 (مفيش رد "تم" وهمي).
  router.get("/data-deletion/status", async (req, res) => {
    noStore(res);
    if (!ready()) return unavailable(res);
    const code = String((req.query && req.query.code) || "").slice(0, 40);
    if (!/^[0-9a-f]{16}$/.test(code)) {
      return res.status(400).json({ success: false, error: "رقم تأكيد غير صالح." });
    }
    try {
      const row = await store.getDeletionRequest(code);
      if (!row) {
        return res.status(404).json({ success: false, error: "مفيش طلب حذف بهذا الرقم." });
      }
      return res.json({
        success: true,
        confirmationCode: code,
        status: row.status || "completed",
        deletedAt: row.created_at || null,
        message: "تم حذف بيانات الربط الخاصة بهذا الحساب من سَوِّق."
      });
    } catch (error) {
      log("data_deletion_status_failed", { code: error && error.code });
      return res.status(500).json({ success: false, error: "تعذر قراءة حالة الطلب." });
    }
  });

  return router;
}
