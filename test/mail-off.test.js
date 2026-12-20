/**
 * من غير خدمة بريد (SAWWIQ_MAIL_WEBHOOK_URL مش مضبوط):
 * - الحالة بتقول "غير مهيأ"
 * - استعادة كلمة المرور وتأكيد البريد بيرجّعوا 503 برسالة واضحة
 * - بوابة التحقق على الطلبات بتفتح (مش منطقي نقفل كل العملاء على حاجة مش متاحة)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(async () => { await app.close(); });

const state = {};

test("الحالة: البريد غير مهيأ", async () => {
  const res = await app.api("/api/auth/mail-status");
  assert.equal(res.status, 200);
  assert.equal(res.json.configured, false);
});

test("تسجيل حساب جديد", async () => {
  const user = await app.register("nomail@example.com");
  assert.equal(user.status, 201);
  state.token = user.json.token;
  assert.equal(user.json.user.emailVerified, false);
  assert.equal(user.json.user.verifyRequired, true);
});

test("طلب كود تأكيد من غير بريد: 503 برسالة واضحة", async () => {
  const res = await app.api("/api/auth/request-verify", { method: "POST", token: state.token });
  assert.equal(res.status, 503);
  assert.ok(res.json.error.includes("البريد"));
});

test("استعادة كلمة المرور من غير بريد: 503", async () => {
  const res = await app.api("/api/auth/request-reset", {
    method: "POST",
    body: { email: "nomail@example.com" }
  });
  assert.equal(res.status, 503);
});

test("إنشاء الطلب مسموح رغم عدم التحقق (البوابة بتفتح لو البريد مش متاح)", async () => {
  const res = await app.api("/api/orders", {
    method: "POST",
    token: state.token,
    body: {
      activityName: "متجر تجريبي",
      websiteUrl: "https://example.com",
      budget: 60,
      country: "LY",
      packageKey: "starter"
    }
  });
  assert.equal(res.status, 201);
});
