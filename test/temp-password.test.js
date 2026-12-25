/**
 * استعادة كلمة السر عن طريق الأدمن (بديل مؤقت من غير إيميل):
 * كلمة سر مؤقتة تُغيَّر أول دخول، والجلسات القديمة تتقفل، والعمليات تتسجل.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;

let adminSession = null;
async function adminToken() {
  if (adminSession) return adminSession;
  const email = unique("tpadmin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  adminSession = { token: login.json.token, id: login.json.user.id };
  return adminSession;
}

async function newCustomer(tag) {
  const email = unique(tag);
  const reg = await app.register(email, "CustPass12345!");
  assert.equal(reg.status, 201, reg.text);
  return { email, id: reg.json.user.id };
}

test("العميل العادي ما يقدرش يعمل كلمة سر مؤقتة", async () => {
  const admin = await adminToken();
  const customer = await newCustomer("tpdenied");
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: customer.email, password: "CustPass12345!" } });
  const res = await app.api(`/api/admin/users/${customer.id}/temp-password`, { method: "POST", token: login.json.token });
  assert.ok([401, 403].includes(res.status), `مرفوض: ${res.status}`);
  assert.ok(admin.token);
});

test("الأدمن يعمل كلمة سر مؤقتة، والعميل يغيّرها قبل أي طلب", async () => {
  const admin = await adminToken();
  const customer = await newCustomer("tpflow");

  const made = await app.api(`/api/admin/users/${customer.id}/temp-password`, { method: "POST", token: admin.token });
  assert.equal(made.status, 200, made.text);
  assert.equal(made.json.mustChangeOnLogin, true);
  assert.ok(made.json.tempPassword && made.json.tempPassword.length >= 12, "كلمة سر مؤقتة قوية");
  assert.equal(made.json.email, customer.email);

  // الدخول بكلمة السر المؤقتة يشتغل، والعلامة ظاهرة
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: customer.email, password: made.json.tempPassword } });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.json.user.mustChangeLogin, true);

  // ممنوع يعمل طلب قبل التغيير
  const blocked = await app.api("/api/orders", {
    method: "POST",
    token: login.json.token,
    body: { activityName: "حملة", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  assert.equal(blocked.status, 403, blocked.text);
  assert.equal(blocked.json.code, "force_password_change");

  // يغيّر كلمة السر
  const changed = await app.api("/api/auth/change-password", {
    method: "POST",
    token: login.json.token,
    body: { currentPassword: made.json.tempPassword, newPassword: "NewPass12345!" }
  });
  assert.equal(changed.status, 200, changed.text);
  assert.equal(changed.json.user.mustChangeLogin, false);

  // بعد التغيير الطلب بيمشي
  const ok = await app.api("/api/orders", {
    method: "POST",
    token: changed.json.token,
    body: { activityName: "حملة بعد التغيير", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  assert.notEqual(ok.status, 403, ok.text);
});

test("الجلسة القديمة بتتقفل بعد ما الأدمن يعمل كلمة سر مؤقتة", async () => {
  const admin = await adminToken();
  const customer = await newCustomer("tpsession");
  const old = await app.api("/api/auth/login", { method: "POST", body: { email: customer.email, password: "CustPass12345!" } });
  assert.equal(old.status, 200);

  await app.api(`/api/admin/users/${customer.id}/temp-password`, { method: "POST", token: admin.token });

  const me = await app.api("/api/auth/me", { token: old.json.token });
  assert.equal(me.status, 401, `الجلسة القديمة لازم تنتهي: ${me.status}`);
});

test("ما ينفعش كلمة سر مؤقتة لحساب إدارة", async () => {
  const admin = await adminToken();
  const res = await app.api(`/api/admin/users/${admin.id}/temp-password`, { method: "POST", token: admin.token });
  assert.equal(res.status, 400, res.text);
});

test("حساب مش موجود: 404", async () => {
  const admin = await adminToken();
  const res = await app.api("/api/admin/users/00000000-0000-0000-0000-000000000000/temp-password", { method: "POST", token: admin.token });
  assert.equal(res.status, 404, res.text);
});
