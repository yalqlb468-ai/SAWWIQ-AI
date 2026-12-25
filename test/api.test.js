/**
 * اختبارات الـAPI والحسابات والطلبات والإدارة والمساعد الذكي.
 * كل الاختبارات على سيرفر محلي + Supabase وهمي + بريد وهمي. مفيش أي بيانات حقيقية.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp, ALLOWED_ORIGIN } from "./support/harness.js";

const app = await bootApp({ meta: false });
test.after(async () => { await app.close(); });

const ADMIN_KEY = "test-admin-key-1234567890";
const state = { userA: null, userB: null, orderA: null, orderB: null };

// تأكيد بريد حساب بكود حقيقي من البريد الوهمي
async function verifyEmail(token) {
  const request = await app.api("/api/auth/request-verify", { method: "POST", token });
  assert.equal(request.status, 200, "طلب كود التأكيد");
  const code = String(app.mail.messages.at(-1).text).match(/(\d{6})/)?.[1];
  assert.ok(code, "لازم كود 6 أرقام");
  const verified = await app.api("/api/auth/verify-email", { method: "POST", token, body: { code } });
  assert.equal(verified.status, 200, "تأكيد البريد");
  return verified.json;
}

test("الصحة: كل الأنظمة مضبوطة وMeta مقفولة", async () => {
  const res = await app.api("/api/health");
  assert.equal(res.status, 200);
  assert.equal(res.json.status, "ok");
  assert.equal(res.json.ready, true);
  // ممنوع أي تفاصيل عن أي نظام مظبوط ولا لأ
  assert.equal(res.json.orderStorageConfigured, undefined);
  assert.equal(res.json.adminConfigured, undefined);
  assert.equal(res.json.metaEnabled, undefined);
  assert.equal(res.json.metaConfigured, undefined);
});

test("تسجيل حساب جديد: 201 + توكن + بيانات صحيحة", async () => {
  const res = await app.register("a@example.com");
  assert.equal(res.status, 201);
  assert.equal(res.json.success, true);
  assert.ok(res.json.token);
  assert.equal(res.json.user.email, "a@example.com");
  assert.equal(res.json.user.name, "مستخدم تجريبي");
  // ممنوع أي كلمة مرور أو هاش في الرد
  assert.ok(!JSON.stringify(res.json).includes("Test12345"));
  assert.ok(!/password/i.test(res.text));
  state.userA = res.json;
});

test("إنشاء طلب قبل تأكيد البريد: 403 (الحسابات الجديدة لازم تأكد بريدها)", async () => {
  const res = await app.api("/api/orders", {
    method: "POST",
    token: state.userA.token,
    body: {
      activityName: "متجر تجريبي",
      websiteUrl: "https://example.com",
      budget: 60,
      country: "LY",
      packageKey: "starter"
    }
  });
  assert.equal(res.status, 403);
  assert.equal(res.json.code, "email_not_verified");
});

test("تأكيد البريد بكود حقيقي بيفتح إنشاء الطلبات", async () => {
  await app.api("/api/auth/request-verify", { method: "POST", token: state.userA.token });
  const wrong = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: state.userA.token,
    body: { code: "000000" }
  });
  assert.equal(wrong.status, 400);

  const code = String(app.mail.messages.at(-1).text).match(/(\d{6})/)?.[1];
  const ok = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: state.userA.token,
    body: { code }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.emailVerified, true);
});

test("تسجيل بنفس البريد: 409", async () => {
  const res = await app.register("a@example.com");
  assert.equal(res.status, 409);
});

test("تسجيل بكلمة مرور قصيرة: 400", async () => {
  const res = await app.register("short@example.com", "123");
  assert.equal(res.status, 400);
});

test("تسجيل ببريد غير صالح: 400", async () => {
  const res = await app.register("not-an-email");
  assert.equal(res.status, 400);
});

test("دخول بكلمة مرور صحيحة: 200، وخاطئة: 401", async () => {
  const ok = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "a@example.com", password: "Test12345" }
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.token);

  const bad = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "a@example.com", password: "WrongPass1" }
  });
  assert.equal(bad.status, 401);
});

test("الجلسة: توكن صالح 200، بدون توكن 401، توكن مزوّر 401", async () => {
  const me = await app.api("/api/auth/me", { token: state.userA.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, "a@example.com");

  const none = await app.api("/api/auth/me");
  assert.equal(none.status, 401);

  const forged = await app.api("/api/auth/me", { token: "eyJzdWIiOiJmYWtlIn0=.forged-signature" });
  assert.equal(forged.status, 401);
});

test("إنشاء طلب: 201 + عمولة صحيحة + مفيش إجمالي للعميل", async () => {
  const res = await app.api("/api/orders", {
    method: "POST",
    token: state.userA.token,
    body: {
      activityName: "متجر تجريبي",
      websiteUrl: "https://example.com",
      budget: 60,
      country: "LY",
      packageKey: "starter"
    }
  });
  assert.equal(res.status, 201);
  const order = res.json.order;
  assert.equal(order.budget, 60);
  assert.equal(order.fee, 12);                       // 20% من 60
  assert.equal(order.payableToSawwiq, 12);           // المستحق لسَوِّق = العمولة فقط
  assert.equal(order.totalInternal, undefined);      // العميل مش بيشوف الإجمالي
  assert.equal(order.status, "في انتظار الدفع 💳");
  state.orderA = order;
});

test("إنشاء طلب بميزانية أقل من حد الباقة: 400", async () => {
  const res = await app.api("/api/orders", {
    method: "POST",
    token: state.userA.token,
    body: {
      activityName: "متجر",
      websiteUrl: "https://example.com",
      budget: 40,
      country: "LY",
      packageKey: "starter"
    }
  });
  assert.equal(res.status, 400);
});

test("إنشاء طلب من غير تسجيل دخول: 401", async () => {
  const res = await app.api("/api/orders", {
    method: "POST",
    body: { activityName: "x", websiteUrl: "https://example.com", budget: 60, country: "LY", packageKey: "starter" }
  });
  assert.equal(res.status, 401);
});

test("بيانات العميل بتتأخد من الحساب مش من الطلب", async () => {
  const order = state.orderA;
  assert.equal(order.email, "a@example.com");
  assert.equal(order.name, "متجر تجريبي");
});

test("عزل البيانات: كل حساب بيشوف طلباته بس", async () => {
  const b = await app.register("b@example.com");
  assert.equal(b.status, 201);
  state.userB = b.json;
  await verifyEmail(state.userB.token);

  const created = await app.api("/api/orders", {
    method: "POST",
    token: state.userB.token,
    body: {
      activityName: "متجر ب",
      websiteUrl: "https://example.org",
      budget: 150,
      country: "EG",
      packageKey: "growth"
    }
  });
  assert.equal(created.status, 201);
  state.orderB = created.json.order;

  const mineA = await app.api("/api/my/orders", { token: state.userA.token });
  assert.equal(mineA.status, 200);
  assert.equal(mineA.json.orders.length, 1);
  assert.equal(mineA.json.orders[0].id, state.orderA.id);

  const mineB = await app.api("/api/my/orders", { token: state.userB.token });
  assert.equal(mineB.status, 200);
  assert.equal(mineB.json.orders.length, 1);
  assert.equal(mineB.json.orders[0].id, state.orderB.id);

  // مفيش أي تسريب لبيانات حساب تاني
  assert.ok(!mineB.text.includes("a@example.com"));
  assert.ok(!mineA.text.includes("b@example.com"));
});

test("حساب تاني مش قادر يعدّل طلب مش بتاعه: 404", async () => {
  const res = await app.api(`/api/orders/${state.orderA.id}`, {
    method: "PATCH",
    token: state.userB.token,
    body: { paymentMethod: "Binance Pay" }
  });
  assert.equal(res.status, 404);

  const own = await app.api(`/api/orders/${state.orderA.id}`, {
    method: "PATCH",
    token: state.userA.token,
    body: { paymentMethod: "Binance Pay" }
  });
  assert.equal(own.status, 200);
  assert.equal(own.json.order.payment, "Binance Pay");
});

test("الإدارة: من غير مفتاح 401، بمفتاح غلط 401، بمفتاح صحيح 200", async () => {
  const none = await app.api("/api/admin/orders");
  assert.equal(none.status, 401);

  const wrong = await app.api("/api/admin/orders", { adminKey: "wrong-key-0000000000" });
  assert.equal(wrong.status, 401);

  const ok = await app.api("/api/admin/orders", { adminKey: ADMIN_KEY });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.orders.length, 2);
  // الإجمالي الداخلي للإدارة فقط
  const first = ok.json.orders.find((order) => order.id === state.orderA.id);
  assert.equal(first.totalInternal, 72);   // 60 + 12
  assert.equal(first.payableToSawwiq, 12);
});

test("الإدارة: تغيير حالة الطلب — حالة غير صالحة 400، صالحة 200", async () => {
  const bad = await app.api(`/api/admin/orders/${state.orderA.id}`, {
    method: "PATCH",
    adminKey: ADMIN_KEY,
    body: { status: "حالة مخترعة" }
  });
  assert.equal(bad.status, 400);

  const ok = await app.api(`/api/admin/orders/${state.orderA.id}`, {
    method: "PATCH",
    adminKey: ADMIN_KEY,
    body: { status: "تم تأكيد الدفع ✅" }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.order.status, "تم تأكيد الدفع ✅");
});

test("الإدارة: مفيش أي مفتاح إدارة في ردود العملاء", async () => {
  const me = await app.api("/api/auth/me", { token: state.userA.token });
  const orders = await app.api("/api/my/orders", { token: state.userA.token });
  assert.ok(!me.text.includes(ADMIN_KEY));
  assert.ok(!orders.text.includes(ADMIN_KEY));
});

test("المساعد الذكي: طلب من غير أصل مسموح → 403", async () => {
  const res = await app.api("/api/ai", { method: "POST", body: { message: "اختبار" } });
  assert.equal(res.status, 403);
});

test("المساعد الذكي: أصل مسموح + مسجل → بيمر من الحماية (ويرجّع خطأ الإعداد مش 403)", async () => {
  const res = await app.api("/api/ai", {
    method: "POST",
    origin: ALLOWED_ORIGIN,
    token: state.userA.token,
    body: { message: "اختبار" }
  });
  // مفيش مفتاح Groq في بيئة الاختبار: لازم يوصل لخطوة التنفيذ ويرجّع 500 مش 403
  assert.equal(res.status, 500);
  assert.notEqual(res.status, 403);
});

test("المساعد الذكي: زائر غير مسجل → 401", async () => {
  const res = await app.api("/api/ai", { method: "POST", origin: ALLOWED_ORIGIN, body: { message: "اختبار" } });
  assert.equal(res.status, 401, res.text);
});

test("المساعد الذكي: حد المعدل بيمنع الاستهلاك المتكرر (429)", async () => {
  let last = null;
  for (let i = 0; i < 7; i += 1) {
    last = await app.api("/api/ai", {
      method: "POST",
      origin: ALLOWED_ORIGIN,
      token: state.userA.token,
      body: { message: `طلب ${i}` }
    });
  }
  assert.equal(last.status, 429);
});

test("CORS: الطلب المسبق بيرجّع credentials=true للأصل المسموح", async () => {
  const res = await fetch(`${app.base}/api/meta/oauth/start`, {
    method: "OPTIONS",
    headers: {
      Origin: ALLOWED_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type"
    }
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
  assert.equal(res.headers.get("access-control-allow-credentials"), "true");
  const allowed = (res.headers.get("access-control-allow-headers") || "").toLowerCase();
  assert.ok(allowed.includes("authorization"));
  assert.ok(allowed.includes("x-sawwiq-admin-key"));
});

test("CORS: أصل غير مسموح ما بياخدش تصريح وصول", async () => {
  const res = await fetch(`${app.base}/api/health`, {
    headers: { Origin: "https://evil.example.com" }
  });
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("استعادة كلمة المرور: كود حقيقي عبر البريد، وكود غلط مرفوض", async () => {
  const request = await app.api("/api/auth/request-reset", {
    method: "POST",
    body: { email: "a@example.com" }
  });
  assert.equal(request.status, 200);

  const mail = app.mail.messages.at(-1);
  assert.ok(mail, "لازم رسالة بريد تتبعت");
  const code = String(mail.text).match(/(\d{6})/)?.[1];
  assert.ok(code, "لازم يكون في كود 6 أرقام");

  const wrong = await app.api("/api/auth/reset-password", {
    method: "POST",
    body: { email: "a@example.com", code: "000000", newPassword: "NewPass123" }
  });
  assert.equal(wrong.status, 400);

  const ok = await app.api("/api/auth/reset-password", {
    method: "POST",
    body: { email: "a@example.com", code, newPassword: "NewPass123" }
  });
  assert.equal(ok.status, 200);

  const login = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "a@example.com", password: "NewPass123" }
  });
  assert.equal(login.status, 200);
  // تغيير كلمة المرور أبطل التوكن القديم، فبنستخدم الجديد في الاختبارات اللي بعده
  state.userA.token = login.json.token;
});

test("تأكيد البريد: كود صحيح بيأكد الحساب + إعادة الإرسال بسرعة ممنوعة", async () => {
  const fresh = await app.register("verify2@example.com");
  assert.equal(fresh.status, 201);

  const result = await verifyEmail(fresh.json.token);
  assert.equal(result.user.emailVerified, true);

  const again = await app.api("/api/auth/request-verify", { method: "POST", token: fresh.json.token });
  assert.equal(again.status, 429);
});

test("إلغاء الجلسات القديمة عند تغيير كلمة المرور", async () => {
  const user = await app.register("revoke@example.com", "OldPass123");
  assert.equal(user.status, 201);
  const oldToken = user.json.token;

  const before = await app.api("/api/auth/me", { token: oldToken });
  assert.equal(before.status, 200);

  const request = await app.api("/api/auth/request-reset", {
    method: "POST",
    body: { email: "revoke@example.com" }
  });
  assert.equal(request.status, 200);
  const code = String(app.mail.messages.at(-1).text).match(/(\d{6})/)?.[1];
  const reset = await app.api("/api/auth/reset-password", {
    method: "POST",
    body: { email: "revoke@example.com", code, newPassword: "NewPass456" }
  });
  assert.equal(reset.status, 200);

  const after = await app.api("/api/auth/me", { token: oldToken });
  assert.equal(after.status, 401);

  const login = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "revoke@example.com", password: "NewPass456" }
  });
  assert.equal(login.status, 200);
  const fresh = await app.api("/api/auth/me", { token: login.json.token });
  assert.equal(fresh.status, 200);
});

test("حساب إداري منفصل: إنشاء أول أدمن بالمفتاح ثم دخول ووصول للطلبات", async () => {
  const created = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: ADMIN_KEY,
    body: { email: "admin@example.com", password: "AdminPass123", name: "مدير" }
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.created, true);

  const login = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "admin@example.com", password: "AdminPass123" }
  });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.role, "admin");

  const orders = await app.api("/api/admin/orders", { token: login.json.token });
  assert.equal(orders.status, 200);
  assert.ok(orders.json.orders.length >= 1);

  // التشغيل مقفول لحد تأكيد استلام العمولة
  const blocked = await app.api(`/api/admin/orders/${state.orderA.id}`, {
    method: "PATCH",
    token: login.json.token,
    body: { status: "جاري التنفيذ 🚀" }
  });
  assert.equal(blocked.status, 409, blocked.text);
  assert.equal(blocked.json.code, "payment_not_confirmed");
});

test("حساب عميل عادي مش قادر يدخل مسارات الإدارة", async () => {
  const res = await app.api("/api/admin/orders", { token: state.userB.token });
  assert.equal(res.status, 401);
});

test("bootstrap من غير المفتاح: 401", async () => {
  const res = await app.api("/api/admin/bootstrap", {
    method: "POST",
    body: { email: "hacker@example.com", password: "Hacker12345" }
  });
  assert.equal(res.status, 401);
});

test("حساب العمولة صح على كل الباقات (الحد الأدنى والأقصى)", async () => {
  const packages = [
    { key: "starter", fee: 20, min: 50, max: 90 },
    { key: "growth", fee: 15, min: 100, max: 400 },
    { key: "pro", fee: 10, min: 500, max: 1000 }
  ];
  for (const pkg of packages) {
    for (const budget of [pkg.min, pkg.max]) {
      const res = await app.api("/api/orders", {
        method: "POST",
        token: state.userA.token,
        body: {
          activityName: `اختبار ${pkg.key}`,
          websiteUrl: "https://example.com",
          budget,
          country: "LY",
          packageKey: pkg.key
        }
      });
      assert.equal(res.status, 201, `${pkg.key} بميزانية ${budget}`);
      const expectedFee = Number((budget * pkg.fee / 100).toFixed(2));
      assert.equal(res.json.order.fee, expectedFee, `عمولة ${pkg.key} على ${budget}`);
      assert.equal(res.json.order.payableToSawwiq, expectedFee);
      assert.equal(res.json.order.totalInternal, undefined);
    }
    for (const budget of [pkg.min - 1, pkg.max + 1]) {
      const bad = await app.api("/api/orders", {
        method: "POST",
        token: state.userA.token,
        body: {
          activityName: "خارج الحد",
          websiteUrl: "https://example.com",
          budget,
          country: "LY",
          packageKey: pkg.key
        }
      });
      assert.equal(bad.status, 400, `${pkg.key} بميزانية ${budget} لازم تترفض`);
    }
  }
});

test("حد محاولات كود تأكيد البريد: 5 محاولات وبعدها 429", async () => {
  const user = await app.register("attempts@example.com");
  assert.equal(user.status, 201);
  const token = user.json.token;
  await app.api("/api/auth/request-verify", { method: "POST", token });

  for (let i = 0; i < 5; i += 1) {
    const wrong = await app.api("/api/auth/verify-email", {
      method: "POST",
      token,
      body: { code: "000000" }
    });
    assert.equal(wrong.status, 400, `محاولة ${i + 1}`);
  }
  const blocked = await app.api("/api/auth/verify-email", {
    method: "POST",
    token,
    body: { code: "000000" }
  });
  assert.equal(blocked.status, 429);
});

test("bootstrap: تكرار نفس البريد بيرقّي مش بينشئ حساب جديد", async () => {
  const again = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: ADMIN_KEY,
    body: { email: "admin@example.com", password: "AnotherPass123" }
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.created, false);
});

test("bootstrap: كلمة مرور قصيرة مرفوضة", async () => {
  const bad = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: ADMIN_KEY,
    body: { email: "short-admin@example.com", password: "123" }
  });
  assert.equal(bad.status, 400);
});
