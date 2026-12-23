/**
 * جولة تانية من التقوية الأمنية (F1, F3, F4) — كل الاختبارات محلية:
 * Supabase وبريد وهمي في الذاكرة، مفيش أي اتصال خارجي.
 *
 * F1: عنوان الزائر الحقيقي خلف كلاودفلير + حدود على الحساب نفسه.
 * F3: معالجة أخطاء موحدة (JSON نضيف، بدون تفاصيل داخلية) وإغلاق x-powered-by.
 * F4: حد محاولات كود تأكيد البريد وإبطال الكود بعد استنفاد المحاولات.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: true });
const { isCloudflareIp } = await import("../server.js");
test.after(() => app.close());

const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;
const loginBody = (email) => ({ email, password: "WrongPass123" });

function userByEmail(email) {
  for (const user of app.supabase.users.values()) {
    if (String(user.email).toLowerCase() === email.toLowerCase()) return user;
  }
  return null;
}

async function makeUser(tag) {
  const email = unique(tag);
  const res = await app.register(email);
  assert.equal(res.status, 201);
  // بنعتبر البريد متأكد عشان بوابات التأكيد ماتعطّلش اختبارات تانية
  const stored = userByEmail(email);
  stored.app_metadata = { ...(stored.app_metadata || {}), email_verified_by_app: true };
  const login = await app.api("/api/auth/login", {
    method: "POST",
    body: { email, password: "Test12345" },
    headers: { "X-Forwarded-For": "198.51.100.200" }
  });
  assert.equal(login.status, 200);
  return { email, token: login.json.token, id: res.json.user.userId };
}

function lastCodeFor(to) {
  const message = [...app.mail.messages].reverse().find((m) => m.to === to);
  const match = String(message?.text || "").match(/\b(\d{6})\b/);
  return match ? match[1] : null;
}

/* ===================== F1 ===================== */

test("F1: التعرف على نطاقات كلاودفلير", () => {
  assert.equal(isCloudflareIp("104.16.0.1"), true);
  assert.equal(isCloudflareIp("::ffff:104.16.0.1"), true);
  assert.equal(isCloudflareIp("172.64.1.1"), true);
  assert.equal(isCloudflareIp("2606:4700::1"), true);
  assert.equal(isCloudflareIp("2a06:98c0::1"), true);
  assert.equal(isCloudflareIp("8.8.8.8"), false);
  assert.equal(isCloudflareIp("192.168.1.1"), false);
  assert.equal(isCloudflareIp("not-an-ip"), false);
  assert.equal(isCloudflareIp(""), false);
});

test("F1: ترويسة كلاودفلير بتفصل زائرين ورا نفس الحافة", async () => {
  // الحافة = 104.16.0.1 (نطاق كلاودفلير)، والزائر الحقيقي في الترويسة
  const edge = "104.16.0.1";
  let last = null;
  for (let i = 0; i < 20; i += 1) {
    last = await app.api("/api/auth/login", {
      method: "POST",
      body: loginBody(unique(`cf${i}`)),
      headers: { "X-Forwarded-For": edge, "cf-connecting-ip": "203.0.113.10" }
    });
  }
  assert.notEqual(last.status, 429, "العشرين محاولة لازم تعدي");
  const blocked = await app.api("/api/auth/login", {
    method: "POST",
    body: loginBody(unique("cfblocked")),
    headers: { "X-Forwarded-For": edge, "cf-connecting-ip": "203.0.113.10" }
  });
  assert.equal(blocked.status, 429, "نفس الزائر لازم يتوقف");

  const other = await app.api("/api/auth/login", {
    method: "POST",
    body: loginBody(unique("cfother")),
    headers: { "X-Forwarded-For": edge, "cf-connecting-ip": "203.0.113.11" }
  });
  assert.equal(other.status, 401, "زائر تاني ورا نفس الحافة لازم يبقى حر");
});

test("F1: ترويسة كلاودفلير بتتجاهل لو الطلب مش جاي من كلاودفلير", async () => {
  const plain = "198.51.100.9";
  for (let i = 0; i < 20; i += 1) {
    await app.api("/api/auth/login", {
      method: "POST",
      body: loginBody(unique(`spoof${i}`)),
      headers: { "X-Forwarded-For": plain, "cf-connecting-ip": `203.0.113.${100 + i}` }
    });
  }
  const blocked = await app.api("/api/auth/login", {
    method: "POST",
    body: loginBody(unique("spoofblocked")),
    headers: { "X-Forwarded-For": plain, "cf-connecting-ip": "203.0.113.250" }
  });
  assert.equal(blocked.status, 429, "تزوير الترويسة مايفتحش حد جديد");
});

test("F1: ترويسة كلاودفلير بقيمة غلط مش بتكسر الطلب", async () => {
  const res = await app.api("/api/auth/login", {
    method: "POST",
    body: loginBody(unique("badheader")),
    headers: { "X-Forwarded-For": "104.16.0.1", "cf-connecting-ip": "not-an-ip" }
  });
  assert.equal(res.status, 401);
});

test("F1: حد محاولات الدخول على الحساب نفسه (مش على العنوان)", async () => {
  const email = unique("lockme");
  for (let i = 0; i < 10; i += 1) {
    const res = await app.api("/api/auth/login", {
      method: "POST",
      body: loginBody(email),
      headers: { "X-Forwarded-For": `192.0.2.${10 + i}` }
    });
    assert.equal(res.status, 401, `محاولة ${i + 1} لازم ترفض عادي`);
  }
  const blocked = await app.api("/api/auth/login", {
    method: "POST",
    body: loginBody(email),
    headers: { "X-Forwarded-For": "192.0.2.99" }
  });
  assert.equal(blocked.status, 429, "الحساب لازم يتقفل بعد 10 محاولات");

  const otherEmail = await app.api("/api/auth/login", {
    method: "POST",
    body: loginBody(unique("freelock")),
    headers: { "X-Forwarded-For": "192.0.2.99" }
  });
  assert.equal(otherEmail.status, 401, "حساب تاني من نفس العنوان لازم يفضل حر");
});

test("F1: حد إنشاء الطلبات بقى لكل حساب", async () => {
  const userA = await makeUser("ordersa");
  const order = (name) => ({
    activityName: name,
    websiteUrl: "https://example.com",
    budget: 60,
    country: "ليبيا",
    packageKey: "starter",
    paymentMethod: "واتساب"
  });

  let last = null;
  for (let i = 0; i < 20; i += 1) {
    last = await app.api("/api/orders", {
      method: "POST",
      token: userA.token,
      body: order(`حملة ${i}`),
      headers: { "X-Forwarded-For": `203.0.113.${i + 1}` }
    });
    assert.equal(last.status, 201, `طلب ${i + 1} لازم ينجح`);
  }
  const blocked = await app.api("/api/orders", {
    method: "POST",
    token: userA.token,
    body: order("زيادة"),
    headers: { "X-Forwarded-For": "203.0.113.200" }
  });
  assert.equal(blocked.status, 429, "الحساب اللي عدى حده لازم يتوقف");

  const userB = await makeUser("ordersb");
  const fine = await app.api("/api/orders", {
    method: "POST",
    token: userB.token,
    body: order("حملة تانية"),
    headers: { "X-Forwarded-For": "203.0.113.200" }
  });
  assert.equal(fine.status, 201, "حساب تاني لازم يفضل شغال");
});

/* ===================== F3 ===================== */

test("F3: مفيش x-powered-by في الردود", async () => {
  const res = await app.api("/api/health");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-powered-by"), null);
});

test("F3: مسار API غير موجود بيرجع JSON نضيف", async () => {
  const res = await app.api("/api/does-not-exist");
  assert.equal(res.status, 404);
  assert.equal(res.json.success, false);
  assert.equal(typeof res.json.error, "string");
  assert.ok(!res.text.includes("<!DOCTYPE"), "مفيش صفحة HTML");
  assert.ok(!res.text.includes("Cannot GET"), "مفيش رسالة Express");
});

test("F3: JSON بايظ بيرجع 400 من غير أي تفاصيل داخلية", async () => {
  const res = await app.api("/api/auth/login", {
    method: "POST",
    raw: "{bad json",
    headers: { "Content-Type": "application/json" }
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.success, false);
  assert.ok(!res.text.includes("SyntaxError"), "مفيش اسم خطأ داخلي");
  assert.ok(!res.text.includes("node_modules"), "مفيش مسار ملفات");
  assert.ok(!res.text.includes("server.js"), "مفيش اسم ملف");
  assert.ok(!/\bat\s+\w+\s*\(/.test(res.text), "مفيش stack trace");
});

test("F3: جسم كبير بيرجع 413 JSON من غير تفاصيل", async () => {
  const res = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "a@b.co", password: "x".repeat(200000) }
  });
  assert.equal(res.status, 413);
  assert.equal(res.json.success, false);
  assert.ok(!res.text.includes("entity.too.large"), "مفيش نوع الخطأ الداخلي");
  assert.ok(!res.text.includes("<!DOCTYPE"), "مفيش صفحة HTML");
});

test("F3: مسار غير API بيرجع 404 بسيط من غير تفاصيل", async () => {
  const res = await app.api("/anything-else");
  assert.equal(res.status, 404);
  assert.ok(res.text.includes("404") || res.text.includes("غير موجود"));
  assert.ok(!res.text.includes("Cannot GET"));
  assert.ok(!res.text.toLowerCase().includes("express"));
});

/* ===================== F4 ===================== */

test("F4: الكود الصحيح بيأكد البريد (الحالة الإيجابية)", async () => {
  const user = await makeUser("verifyok");
  const requested = await app.api("/api/auth/request-verify", { method: "POST", token: user.token });
  assert.equal(requested.status, 200);
  const code = lastCodeFor(user.email);
  assert.ok(code, "الكود لازم يكون وصل في البريد");

  const verified = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: user.token,
    body: { code }
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.user.emailVerified, true);
});

test("F4: بعد 5 محاولات غلط الكود بيتبطل ولازم كود جديد", async () => {
  const user = await makeUser("verifyblock");
  await app.api("/api/auth/request-verify", { method: "POST", token: user.token });
  const oldCode = lastCodeFor(user.email);
  assert.ok(oldCode);

  for (let i = 0; i < 5; i += 1) {
    const wrong = await app.api("/api/auth/verify-email", {
      method: "POST",
      token: user.token,
      body: { code: "000001" }
    });
    assert.equal(wrong.status, 400, `محاولة ${i + 1}`);
  }
  const blocked = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: user.token,
    body: { code: "000001" }
  });
  assert.equal(blocked.status, 429, "بعد الحد لازم 429");

  // الكود القديم نفسه بقى مرفوض (الكود اتبطل)
  const oldCodeNow = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: user.token,
    body: { code: oldCode }
  });
  assert.equal(oldCodeNow.status, 429, "الكود القديم مايفتحش بعد استنفاد المحاولات");

  // كود جديد بيرجّع المحاولات لصفر (بنعدّي مهلة الدقيقة بين الطلبات)
  const stored = userByEmail(user.email);
  stored.app_metadata = {
    ...(stored.app_metadata || {}),
    verify_sent_at: new Date(Date.now() - 120000).toISOString()
  };
  const again = await app.api("/api/auth/request-verify", { method: "POST", token: user.token });
  assert.equal(again.status, 200);
  const freshCode = lastCodeFor(user.email);
  const okNow = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: user.token,
    body: { code: freshCode }
  });
  assert.equal(okNow.status, 200, "الكود الجديد لازم يشتغل");
});

test("F4: كود منتهي بيرجع نفس الرسالة العامة", async () => {
  const user = await makeUser("verifyexpired");
  await app.api("/api/auth/request-verify", { method: "POST", token: user.token });
  const code = lastCodeFor(user.email);

  const stored = userByEmail(user.email);
  stored.app_metadata = {
    ...(stored.app_metadata || {}),
    verify_code_expires: new Date(Date.now() - 60000).toISOString()
  };

  const res = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: user.token,
    body: { code }
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, "الكود غير صحيح أو منتهي. اطلب كود جديد.");
});

test("F4: حد محاولات على المسار نفسه لكل زائر", async () => {
  const user = await makeUser("verifyrate");
  let last = null;
  for (let i = 0; i < 10; i += 1) {
    last = await app.api("/api/auth/verify-email", {
      method: "POST",
      token: user.token,
      body: { code: "000002" },
      headers: { "X-Forwarded-For": "198.51.100.44" }
    });
  }
  assert.notEqual(last.status, 429, "العشر محاولات لازم تعدي لحد المعدل");
  const blocked = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: user.token,
    body: { code: "000002" },
    headers: { "X-Forwarded-For": "198.51.100.44" }
  });
  assert.equal(blocked.status, 429);
});

test("F4: استعادة كلمة المرور مش بتكشف إذا كان البريد مسجّل", async () => {
  const existing = await makeUser("enumexist");
  const a = await app.api("/api/auth/request-reset", {
    method: "POST",
    body: { email: existing.email },
    headers: { "X-Forwarded-For": "198.51.100.71" }
  });
  const b = await app.api("/api/auth/request-reset", {
    method: "POST",
    body: { email: unique("enummissing") },
    headers: { "X-Forwarded-For": "198.51.100.72" }
  });
  assert.equal(a.status, b.status);
  assert.equal(a.json.message, b.json.message);
});
