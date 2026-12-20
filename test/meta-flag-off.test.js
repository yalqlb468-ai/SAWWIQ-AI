/**
 * الفلاج مقفول: كل مسارات Meta لازم ترجّع 503، والسلوك القديم ما بيتغيرش.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false });
test.after(async () => { await app.close(); });

const state = { token: null };

test("تسجيل حساب للاختبار", async () => {
  const res = await app.register("flagoff@example.com");
  assert.equal(res.status, 201);
  state.token = res.json.token;
});

test("الصحة: metaEnabled=false و metaConfigured=false", async () => {
  const res = await app.api("/api/health");
  assert.equal(res.status, 200);
  assert.equal(res.json.metaEnabled, false);
  assert.equal(res.json.metaConfigured, false);
});

test("مسار /api/meta/health بيفضل يرد (بس من غير تفاصيل إعداد)", async () => {
  const res = await app.api("/api/meta/health");
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json).sort(), ["configured", "enabled", "success"]);
  assert.equal(res.json.enabled, false);
});

test("كل مسارات Meta بترجّع 503 والفلاج مقفول", async () => {
  const calls = [
    ["/api/meta/status", { token: state.token }],
    ["/api/meta/accounts", { token: state.token }],
    ["/api/meta/oauth/start", { method: "POST", token: state.token }],
    ["/api/meta/oauth/complete", { method: "POST", token: state.token, body: { ref: "x" } }],
    ["/api/meta/oauth/disconnect", { method: "POST", token: state.token }],
    ["/api/meta/token/refresh", { method: "POST", token: state.token }],
    ["/api/meta/data-deletion/status?code=0123456789abcdef", {}],
    ["/api/meta/data-deletion", { method: "POST", raw: "signed_request=x", headers: { "Content-Type": "application/x-www-form-urlencoded" } }]
  ];
  for (const [path, options] of calls) {
    const res = await app.api(path, options);
    assert.equal(res.status, 503, `${path} لازم 503`);
  }
});

test("الكولباك كمان مقفول والفلاج مقفول", async () => {
  const res = await app.api("/api/meta/oauth/callback?code=x&state=y");
  assert.equal(res.status, 503);
});

test("مفيش أي صفوف Meta اتكتبت والفلاج مقفول", () => {
  assert.equal(app.supabase.table("meta_connections").length, 0);
  assert.equal(app.supabase.table("meta_oauth_states").length, 0);
  assert.equal(app.supabase.table("meta_oauth_pending").length, 0);
});
