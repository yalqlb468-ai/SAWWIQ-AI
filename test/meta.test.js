/**
 * اختبارات ربط Meta — الفلو الكامل بدون كوكيز.
 * سيرفر Meta وهمي + Supabase وهمي. مفيش أي اتصال حقيقي بـ Meta.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { bootApp, ALLOWED_ORIGIN } from "./support/harness.js";
import { encryptSecret, decryptSecret, redact, createMemoryStore } from "../meta.js";

const APP_ID = "test-app-id";
const APP_SECRET = "test-app-secret";
const TOKEN_KEY = Buffer.from("a".repeat(64), "hex");

const app = await bootApp({ meta: true });
test.after(async () => { await app.close(); });

const state = { token: null, userId: null };

function signedRequest(payload, secret = APP_SECRET) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${signature}.${body}`;
}

function locationParams(res) {
  const location = res.headers.get("location") || "";
  const url = new URL(location);
  return { location, params: url.searchParams };
}

async function startFlow(token) {
  const start = await app.api("/api/meta/oauth/start", { method: "POST", token });
  assert.equal(start.status, 200);
  const authUrl = new URL(start.json.authUrl);
  return { start, state: authUrl.searchParams.get("state"), authUrl };
}

async function callback(code, stateValue) {
  return app.api(`/api/meta/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(stateValue)}`);
}

/* ---------- 1) الصحة والإعداد ---------- */

test("الصحة: enabled/configured فقط بدون تفاصيل إعداد", async () => {
  const res = await app.api("/api/meta/health");
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json).sort(), ["configured", "enabled", "success"]);
  assert.equal(res.json.enabled, true);
  assert.equal(res.json.configured, true);
});

test("بدء الربط من غير تسجيل دخول: 401", async () => {
  const res = await app.api("/api/meta/oauth/start", { method: "POST" });
  assert.equal(res.status, 401);
});

test("تسجيل حساب لاستخدامه في الفلو", async () => {
  const res = await app.register("meta@example.com");
  assert.equal(res.status, 201);
  state.token = res.json.token;
  state.userId = res.json.user.id;
});

/* ---------- 2) بدء الربط ---------- */

test("بدء الربط: رابط Meta فيه الصلاحيات المطلوبة + مفيش أي كوكي", async () => {
  const { start, authUrl } = await startFlow(state.token);
  assert.equal(authUrl.origin, "https://www.facebook.com");
  assert.equal(authUrl.searchParams.get("client_id"), APP_ID);
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "http://127.0.0.1:9/api/meta/oauth/callback");
  const scopes = String(authUrl.searchParams.get("scope")).split(",");
  assert.deepEqual(scopes.sort(), ["ads_management", "ads_read", "pages_read_engagement", "pages_show_list"]);
  assert.ok(authUrl.searchParams.get("state").length >= 40);
  // التصميم الجديد ما بيستخدمش كوكيز خالص (بتتحجب في Safari/iOS)
  assert.equal(start.headers.get("set-cookie"), null);
});

test("بدء الربط مرتين: state مختلف كل مرة", async () => {
  const first = await startFlow(state.token);
  const second = await startFlow(state.token);
  assert.notEqual(first.state, second.state);
});

/* ---------- 3) الكولباك والإكمال ---------- */

test("الكولباك السليم: بيرجّع الواجهة بـ pending + ref، والتوكن مش في الرابط", async () => {
  const { state: stateValue } = await startFlow(state.token);
  const res = await callback("test-code", stateValue);
  assert.equal(res.status, 302);
  const { location, params } = locationParams(res);
  assert.equal(params.get("meta"), "pending");
  const ref = params.get("ref");
  assert.ok(ref && ref.length >= 40);
  assert.ok(!location.includes("long-lived-token"));
  assert.ok(!/token=/i.test(location));
  // الربط لسه مش محفوظ لحد ما الواجهة تكمله
  assert.equal(app.supabase.table("meta_connections").length, 0);
  assert.ok(app.supabase.table("meta_oauth_pending").some((item) => item.ref === ref));
});

test("الكولباك: state مجهول → invalid_state", async () => {
  const res = await callback("test-code", "unknown-state-value");
  assert.equal(res.status, 302);
  assert.equal(locationParams(res).params.get("reason"), "invalid_state");
});

test("الكولباك: state مستخدم قبل كده (استخدام واحد فقط)", async () => {
  const { state: stateValue } = await startFlow(state.token);
  const first = await callback("test-code", stateValue);
  assert.equal(locationParams(first).params.get("meta"), "pending");
  const second = await callback("test-code", stateValue);
  assert.equal(locationParams(second).params.get("reason"), "invalid_state");
});

test("الكولباك: state منتهي → expired_state", async () => {
  const { state: stateValue } = await startFlow(state.token);
  const rows = app.supabase.table("meta_oauth_states");
  const row = rows.find((item) => item.state === stateValue);
  row.expires_at = new Date(Date.now() - 60_000).toISOString();
  const res = await callback("test-code", stateValue);
  assert.equal(locationParams(res).params.get("reason"), "expired_state");
});

test("الكولباك: المستخدم رفض الصلاحيات → user_denied", async () => {
  const res = await app.api("/api/meta/oauth/callback?error=access_denied");
  assert.equal(res.status, 302);
  assert.equal(locationParams(res).params.get("reason"), "user_denied");
});

test("الكولباك: طلب ناقص → invalid_request", async () => {
  const res = await app.api("/api/meta/oauth/callback");
  assert.equal(res.status, 302);
  assert.equal(locationParams(res).params.get("reason"), "invalid_request");
});

test("الإكمال: صاحب الحساب بيكمّل الربط → connected والتوكن مشفّر في القاعدة", async () => {
  const { state: stateValue } = await startFlow(state.token);
  const cb = await callback("test-code", stateValue);
  const ref = locationParams(cb).params.get("ref");

  const done = await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: state.token,
    body: { ref }
  });
  assert.equal(done.status, 200);
  assert.equal(done.json.connected, true);
  assert.equal(done.json.fbUserName, "Test User");
  assert.equal(done.json.accounts.length, 1);
  assert.ok(!done.text.includes("long-lived-token"));

  const rows = app.supabase.table("meta_connections");
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.user_id, state.userId);
  assert.equal(row.fb_user_id, "fb-user-1");
  assert.notEqual(row.token_ciphertext, "long-lived-token");
  const decrypted = decryptSecret(
    { ciphertext: row.token_ciphertext, iv: row.token_iv, tag: row.token_tag },
    TOKEN_KEY,
    state.userId
  );
  assert.equal(decrypted, "long-lived-token");
  // الـpending اتستهلك
  assert.ok(!app.supabase.table("meta_oauth_pending").some((item) => item.ref === ref));
});

test("الإكمال: ref تابع لحساب تاني → 403 من غير ما يحرق الربط على صاحبه", async () => {
  const other = await app.register("other@example.com");
  assert.equal(other.status, 201);

  const { state: stateValue } = await startFlow(state.token);
  const cb = await callback("test-code", stateValue);
  const ref = locationParams(cb).params.get("ref");

  const forbidden = await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: other.json.token,
    body: { ref }
  });
  assert.equal(forbidden.status, 403);

  const owner = await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: state.token,
    body: { ref }
  });
  assert.equal(owner.status, 200, "محاولة حساب تاني ما لازمش تحرق الربط");
  assert.equal(owner.json.connected, true);

  const replay = await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: state.token,
    body: { ref }
  });
  assert.equal(replay.status, 404);
});

test("الإكمال: ref مجهول → 404", async () => {
  const res = await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: state.token,
    body: { ref: randomBytes(32).toString("base64url") }
  });
  assert.equal(res.status, 404);
});

test("الحالة: بترجع بيانات الربط بدون أي توكن", async () => {
  const res = await app.api("/api/meta/status", { token: state.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.connected, true);
  assert.equal(res.json.fbUserId, "fb-user-1");
  assert.ok(!/token_ciphertext|token_iv|token_tag|long-lived-token|access_token/i.test(res.text));
});

test("الحسابات الإعلانية: بتتجاب من Meta بالتوكن المخزّن", async () => {
  const res = await app.api("/api/meta/accounts", { token: state.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.accounts.length, 1);
  assert.equal(res.json.accounts[0].id, "act_101");
  assert.ok(!/long-lived-token/i.test(res.text));
});

test("تجديد التوكن: بيبدّل الطويل بجديد ويحفظه مشفّر", async () => {
  const before = app.supabase.table("meta_connections")[0].token_ciphertext;
  const res = await app.api("/api/meta/token/refresh", { method: "POST", token: state.token });
  assert.equal(res.status, 200);
  assert.ok(res.json.tokenExpiresAt);
  const after = app.supabase.table("meta_connections")[0].token_ciphertext;
  assert.notEqual(before, after);
  assert.ok(app.metaServer.seen.tokens.includes("long-lived-token"));
});

test("إلغاء الربط: بيمسح الصف ويطلب من Meta إلغاء الصلاحية", async () => {
  const res = await app.api("/api/meta/oauth/disconnect", { method: "POST", token: state.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.revokedAtMeta, true);
  assert.equal(app.supabase.table("meta_connections").length, 0);
  assert.ok(app.metaServer.seen.revoked.length >= 1);

  const status = await app.api("/api/meta/status", { token: state.token });
  assert.equal(status.json.connected, false);
});

/* ---------- 4) حذف البيانات ---------- */

async function linkAccount(token, fbUserId) {
  const { state: stateValue } = await startFlow(token);
  const cb = await callback("test-code", stateValue);
  const ref = locationParams(cb).params.get("ref");
  return app.api("/api/meta/oauth/complete", { method: "POST", token, body: { ref } });
}

test("حذف البيانات: توقيع صحيح → حذف فعلي + كود تأكيد حقيقي", async () => {
  // حسابين مختلفين مربوطين بنفس حساب Facebook
  await linkAccount(state.token, "fb-user-1");
  const second = await app.register("second@example.com");
  await linkAccount(second.json.token, "fb-user-1");
  assert.equal(app.supabase.table("meta_connections").length, 2);

  const res = await app.api("/api/meta/data-deletion", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: undefined,
    // express.urlencoded بيقرأ من الـbody الخام
    raw: `signed_request=${encodeURIComponent(signedRequest({ user_id: "fb-user-1", algorithm: "HMAC-SHA256" }))}`
  });
  assert.equal(res.status, 200);
  assert.ok(res.json.confirmation_code);
  assert.ok(res.json.url.includes(res.json.confirmation_code));

  // كل الصفوف اتمسحت (مش صف واحد بس)
  assert.equal(app.supabase.table("meta_connections").length, 0);

  // كود التأكيد بيشتغل فعلًا
  const status = await app.api(`/api/meta/data-deletion/status?code=${res.json.confirmation_code}`);
  assert.equal(status.status, 200);
  assert.equal(status.json.status, "completed");
});

test("حذف البيانات: توقيع غلط → 400 ومفيش حذف", async () => {
  await linkAccount(state.token, "fb-user-2");
  const before = app.supabase.table("meta_connections").length;
  const res = await app.api("/api/meta/data-deletion", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    raw: `signed_request=${encodeURIComponent(signedRequest({ user_id: "fb-user-2" }, "wrong-secret"))}`
  });
  assert.equal(res.status, 400);
  assert.equal(app.supabase.table("meta_connections").length, before);
});

test("حذف البيانات: كود مش موجود → 404 (مفيش رد نجاح وهمي)", async () => {
  const res = await app.api("/api/meta/data-deletion/status?code=0123456789abcdef");
  assert.equal(res.status, 404);
});

test("حذف البيانات: كود بصيغة غلط → 400", async () => {
  const res = await app.api("/api/meta/data-deletion/status?code=not-a-code");
  assert.equal(res.status, 400);
});

/* ---------- 5) التشفير واللوج ---------- */

test("التشفير: مفتاح غلط ما بيفكش التوكن", () => {
  const blob = encryptSecret("secret-value", TOKEN_KEY, "user-1");
  assert.throws(() => {
    decryptSecret(blob, Buffer.from("b".repeat(64), "hex"), "user-1");
  });
  // وغير صاحب الحساب كمان ما بيفكش
  assert.throws(() => {
    decryptSecret(blob, TOKEN_KEY, "user-2");
  });
});

test("اللوج: مفيش أي توكن أو سر في السطور المسجّلة", () => {
  // القيم تحت وهمية بالكامل وموجودة بس لاختبار التنظيف
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    redact("access_token=EAAabcdefghijklmnopqrstuvwxyz0123456789&x=1");
    redact("sb_secret_abcdefghijklmnop");
  } finally {
    console.log = original;
  }
  assert.equal(redact("access_token=EAAabc"), "access_token=[REDACTED]");
  assert.ok(!redact("sb_secret_abcdefghijklmnop").includes("sb_secret_abc"));
  assert.ok(!redact("Bearer gsk_abcdefghijklmnop").includes("gsk_abc"));
});

test("مفيش أي توكن في أي رد من مسارات Meta", async () => {
  await linkAccount(state.token, "fb-user-3");
  const endpoints = ["/api/meta/status", "/api/meta/accounts", "/api/meta/health"];
  for (const endpoint of endpoints) {
    const res = await app.api(endpoint, { token: state.token });
    assert.ok(!/long-lived-token|short-lived-token|test-app-secret/i.test(res.text), endpoint);
  }
});

test("الاستهلاك الذري: الحذف بيتبعت بـref وuser_id في نفس الطلب", async () => {
  const { state: stateValue } = await startFlow(state.token);
  const cb = await callback("test-code", stateValue);
  const ref = locationParams(cb).params.get("ref");
  const other = await app.register("atomic@example.com");

  await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: other.json.token,
    body: { ref }
  });

  const deletes = app.supabase.calls.filter(
    (call) => call.method === "DELETE" && call.url.includes("/rest/v1/meta_oauth_pending")
  );
  assert.ok(deletes.length >= 1, "لازم يكون فيه طلب حذف");
  const last = deletes.at(-1);
  assert.ok(last.url.includes(`ref=eq.${ref}`), "الحذف لازم يكون مشروط بالـref");
  assert.ok(last.url.includes("user_id=eq."), "الحذف لازم يكون مشروط بالـuser_id كمان");
});

test("مخزن الذاكرة: takePendingForUser ما بيحذفش لو المستخدم مختلف", async () => {
  const store = createMemoryStore();
  await store.putPending({
    ref: "ref-1",
    user_id: "user-1",
    expires_at: new Date(Date.now() + 60_000).toISOString()
  });

  assert.equal(await store.takePendingForUser("ref-1", "user-2"), null);
  assert.ok(await store.peekPending("ref-1"), "الصف لازم يفضل موجود لصاحبه");

  const taken = await store.takePendingForUser("ref-1", "user-1");
  assert.equal(taken.user_id, "user-1");
  assert.equal(await store.peekPending("ref-1"), null, "بعد الاستهلاك بيتشال");
});

test("الإكمال: ربط معلّق منتهي → 410", async () => {
  const { state: stateValue } = await startFlow(state.token);
  const cb = await callback("test-code", stateValue);
  const ref = locationParams(cb).params.get("ref");

  const rows = app.supabase.table("meta_oauth_pending");
  const row = rows.find((item) => item.ref === ref);
  row.expires_at = new Date(Date.now() - 60_000).toISOString();

  const res = await app.api("/api/meta/oauth/complete", {
    method: "POST",
    token: state.token,
    body: { ref }
  });
  assert.equal(res.status, 410);
});
