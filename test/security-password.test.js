/**
 * تغيير كلمة المرور وإنت داخل الجلسة (P0-5).
 * كل الاختبارات محلية: Supabase وهمي في الذاكرة.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

async function customer(tag, password = "OldPass123") {
  const email = `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;
  await app.api("/api/auth/register", {
    method: "POST",
    body: { name: tag, email, phone: "0910000000", country: "LY", password }
  });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password } });
  return { email, password, token: login.json.token };
}

const change = (token, body) => app.api("/api/auth/change-password", { method: "POST", token, body });

test("تغيير صحيح: 200 وتوكن جديد شغال", async () => {
  const user = await customer("ok");
  const res = await change(user.token, { currentPassword: user.password, newPassword: "NewPass123" });
  assert.equal(res.status, 200);
  assert.ok(res.json.token);
  assert.equal(res.json.user.email, user.email);
  const me = await app.api("/api/auth/me", { token: res.json.token });
  assert.equal(me.status, 200);
});

test("كلمة المرور الحالية غلط: 400 والباسورد مايتغيرش والجلسة تفضل", async () => {
  const user = await customer("wrong");
  const res = await change(user.token, { currentPassword: "NotMyPass123", newPassword: "NewPass123" });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, "wrong_password");
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 200, "الجلسة لازم تفضل سليمة");
  const stillOld = await app.api("/api/auth/login", { method: "POST", body: { email: user.email, password: user.password } });
  assert.equal(stillOld.status, 200);
});

test("كلمة مرور جديدة قصيرة: 400", async () => {
  const user = await customer("short");
  const res = await change(user.token, { currentPassword: user.password, newPassword: "short" });
  assert.equal(res.status, 400);
});

test("كلمة المرور الجديدة نفس الحالية: 400", async () => {
  const user = await customer("same");
  const res = await change(user.token, { currentPassword: user.password, newPassword: user.password });
  assert.equal(res.status, 400);
});

test("من غير توكن: 401", async () => {
  const res = await app.api("/api/auth/change-password", {
    method: "POST",
    body: { currentPassword: "x", newPassword: "NewPass123" }
  });
  assert.equal(res.status, 401);
});

test("خمس محاولات غلط: 429 بعدها", async () => {
  const user = await customer("lock");
  for (let i = 0; i < 5; i += 1) {
    const attempt = await change(user.token, { currentPassword: `Bad${i}Pass123`, newPassword: "NewPass123" });
    assert.equal(attempt.status, 400, `محاولة ${i + 1}`);
  }
  const blocked = await change(user.token, { currentPassword: user.password, newPassword: "NewPass123" });
  assert.equal(blocked.status, 429);
});

test("التوكن القديم بعد التغيير: 401 (الأجهزة التانية بتخرج)", async () => {
  const user = await customer("revoke");
  const res = await change(user.token, { currentPassword: user.password, newPassword: "NewPass123" });
  assert.equal(res.status, 200);
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 401);
  assert.equal((await app.api("/api/my/orders", { token: user.token })).status, 401);
  assert.equal((await app.api("/api/auth/me", { token: res.json.token })).status, 200);
});

test("الدخول بالجديدة 200 وبالقديمة 401", async () => {
  const user = await customer("login");
  await change(user.token, { currentPassword: user.password, newPassword: "NewPass123" });
  const withNew = await app.api("/api/auth/login", { method: "POST", body: { email: user.email, password: "NewPass123" } });
  assert.equal(withNew.status, 200);
  const withOld = await app.api("/api/auth/login", { method: "POST", body: { email: user.email, password: user.password } });
  assert.equal(withOld.status, 401);
});
