/**
 * P1: عمر الجلسة، الخروج من السيرفر، حدود المعدل القابلة للضبط، ترويسات الأمان،
 * وإخفاء أعلام الإعداد من /api/health.
 * محلي بالكامل: Supabase وهمي في الذاكرة.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({
  meta: false,
  mail: false,
  env: {
    SAWWIQ_SESSION_TTL_DAYS: "2",
    SAWWIQ_ORDERS_PER_MINUTE: "2",
    SAWWIQ_ORDERS_PER_DAY: "50"
  }
});
test.after(() => app.close());

async function customer(tag) {
  const email = `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;
  const reg = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: tag, email, phone: "0910000000", country: "LY", password: "Passw0rd123" }
  });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "Passw0rd123" } });
  return { email, token: login.json.token, regToken: reg.json.token };
}

function payload(token) {
  return JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
}

test("عمر الجلسة بياخد قيمته من متغير البيئة (2 يوم)", async () => {
  const user = await customer("ttl");
  const exp = payload(user.token).exp;
  const days = (exp - Date.now()) / (24 * 60 * 60 * 1000);
  assert.ok(days > 1.9 && days < 2.1, `المتوقع يومين، طلع ${days.toFixed(2)}`);
});

test("تسجيل الخروج من السيرفر بيبطل التوكن", async () => {
  const user = await customer("logout");
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 200);
  const out = await app.api("/api/auth/logout", { method: "POST", token: user.token });
  assert.equal(out.status, 200);
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 401);
});

test("الخروج من جهاز بيبطل باقي الأجهزة (كل التوكنات)", async () => {
  const user = await customer("logoutall");
  const second = await app.api("/api/auth/login", { method: "POST", body: { email: user.email, password: "Passw0rd123" } });
  assert.equal((await app.api("/api/auth/me", { token: second.json.token })).status, 200);
  await app.api("/api/auth/logout", { method: "POST", token: user.token });
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 401);
  assert.equal((await app.api("/api/auth/me", { token: second.json.token })).status, 401);
});

test("الخروج من غير توكن: 401", async () => {
  assert.equal((await app.api("/api/auth/logout", { method: "POST" })).status, 401);
});

test("ترويسات الأمان موجودة على كل رد", async () => {
  const res = await app.api("/api/health");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
  assert.match(res.headers.get("strict-transport-security") || "", /max-age=/);
});

test("/api/health مابيكشفش أي إعداد", async () => {
  const res = await app.api("/api/health");
  assert.deepEqual(Object.keys(res.json).sort(), ["ready", "status"]);
});

test("حد الطلبات بياخد قيمته من متغير البيئة (2 في الدقيقة)", async () => {
  const user = await customer("ratelimit");
  const body = { activityName: "حد", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter", paymentMethod: "واتساب" };
  const first = await app.api("/api/orders", { method: "POST", token: user.token, body });
  const second = await app.api("/api/orders", { method: "POST", token: user.token, body });
  const third = await app.api("/api/orders", { method: "POST", token: user.token, body });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(third.status, 429, "التالت لازم يترفض بالحد المضبوط");
});
