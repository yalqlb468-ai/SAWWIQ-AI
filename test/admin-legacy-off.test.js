/**
 * المفتاح القديم مقفول (SAWWIQ_ADMIN_KEY_LEGACY=0):
 * الإدارة لازم تشتغل بحساب إداري بس، والمفتاح ما يفتحش أي باب — ولا حتى bootstrap.
 * (الوصول بحساب إداري متغطي في test/api.test.js.)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const ADMIN_KEY = "test-admin-key-1234567890";
const app = await bootApp({ meta: false, env: { SAWWIQ_ADMIN_KEY_LEGACY: "0" } });
test.after(async () => { await app.close(); });

const state = {};

test("تسجيل حساب عادي للاختبار", async () => {
  const user = await app.register("normal@example.com");
  assert.equal(user.status, 201);
  state.token = user.json.token;
});

test("المفتاح القديم مقفول: 401 على مسارات الإدارة", async () => {
  const withKey = await app.api("/api/admin/orders", { adminKey: ADMIN_KEY });
  assert.equal(withKey.status, 401, "المفتاح القديم ما لازمش يفتح");
});

test("حساب عميل ما بيفتحش الإدارة", async () => {
  const withCustomer = await app.api("/api/admin/orders", { token: state.token });
  assert.equal(withCustomer.status, 401);
});

test("bootstrap مقفول كمان لما المفتاح يتقفل (مفيش باب خلفي)", async () => {
  const res = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: ADMIN_KEY,
    body: { email: "newadmin@example.com", password: "AdminPass123" }
  });
  assert.equal(res.status, 404);
});
