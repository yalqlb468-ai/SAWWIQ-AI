/**
 * حالات فشل ربط Meta: فشل تبادل الكود، توكن تابع لتطبيق تاني، وانتهاء التوكن.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: true, metaOptions: { failExchange: true } });
test.after(async () => { await app.close(); });

const state = { token: null };

function paramsOf(res) {
  const url = new URL(res.headers.get("location") || "http://x/");
  return url.searchParams;
}

async function startState() {
  const start = await app.api("/api/meta/oauth/start", { method: "POST", token: state.token });
  assert.equal(start.status, 200);
  return new URL(start.json.authUrl).searchParams.get("state");
}

test("تسجيل حساب للاختبار", async () => {
  const res = await app.register("failures@example.com");
  assert.equal(res.status, 201);
  state.token = res.json.token;
});

test("فشل تبادل الكود عند Meta: مفيش تخزين ولا ربط معلّق", async () => {
  const stateValue = await startState();
  const res = await app.api(`/api/meta/oauth/callback?code=bad&state=${encodeURIComponent(stateValue)}`);
  assert.equal(res.status, 302);
  assert.equal(paramsOf(res).get("reason"), "exchange_failed");
  assert.equal(app.supabase.table("meta_oauth_pending").length, 0);
  assert.equal(app.supabase.table("meta_connections").length, 0);
});

test("توكن تابع لتطبيق تاني: مرفوض", async () => {
  app.metaServer.config.failExchange = false;
  app.metaServer.config.debugAppId = "another-app-id";
  const stateValue = await startState();
  const res = await app.api(`/api/meta/oauth/callback?code=ok&state=${encodeURIComponent(stateValue)}`);
  assert.equal(res.status, 302);
  assert.equal(paramsOf(res).get("reason"), "exchange_failed");
  assert.equal(app.supabase.table("meta_oauth_pending").length, 0);
});

test("فلو سليم بعد إصلاح الإعداد", async () => {
  app.metaServer.config.debugAppId = "test-app-id";
  const stateValue = await startState();
  const cb = await app.api(`/api/meta/oauth/callback?code=ok&state=${encodeURIComponent(stateValue)}`);
  assert.equal(paramsOf(cb).get("meta"), "pending");
  const ref = paramsOf(cb).get("ref");
  const done = await app.api("/api/meta/oauth/complete", { method: "POST", token: state.token, body: { ref } });
  assert.equal(done.status, 200);
  assert.equal(done.json.connected, true);
});

test("فشل التجديد: الحالة تتحول لـ needs_reconnect بدل توكن ميت بصمت", async () => {
  // نخلي التوكن قريب من الانتهاء ونخلي Meta تفشل في التجديد
  const rows = app.supabase.table("meta_connections");
  rows[0].token_expires_at = new Date(Date.now() + 1000).toISOString();
  app.metaServer.config.failExchange = true;

  const accounts = await app.api("/api/meta/accounts", { token: state.token });
  assert.equal(accounts.status, 409);
  assert.equal(accounts.json.needsReconnect, true);

  const status = await app.api("/api/meta/status", { token: state.token });
  assert.equal(status.status, 200);
  assert.equal(status.json.needsReconnect, true);
  assert.equal(status.json.connected, false);
});
