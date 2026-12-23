/**
 * اختبارات تمنع رجوع ثغرة user_metadata:
 * القرارات الأمنية لازم تيجي من app_metadata (المستخدم مايقدرش يعدّله)،
 * وأي تعديل من المستخدم على user_metadata مايأثرش على أي قرار.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: true });
test.after(() => app.close());

const SECURITY_FIELDS = [
  "sawwiq_role",
  "session_epoch",
  "verify_required",
  "email_verified_by_app",
  "verify_code_hash",
  "verify_code_expires",
  "verify_attempts",
  "verify_sent_at",
  "reset_code_hash",
  "reset_code_expires",
  "reset_attempts"
];

async function newCustomer(tag) {
  const email = `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;
  const reg = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: tag, email, phone: "0910000000", country: "LY", password: "Passw0rd123" }
  });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "Passw0rd123" } });
  return { id: reg.json.user.id, email, token: login.json.token, raw: app.supabase.users.get(reg.json.user.id) };
}

const orderBody = {
  activityName: "طلب اختبار",
  websiteUrl: "https://example.com",
  budget: 60,
  country: "ليبيا",
  packageKey: "starter",
  paymentMethod: "واتساب"
};

test("فحص ساكن: مفيش أي قرار أمني بيُقرأ من user_metadata", async () => {
  const source = await readFile(path.resolve("server.js"), "utf8");
  for (const field of SECURITY_FIELDS) {
    const bad = new RegExp(`user_metadata[^\\n]{0,60}${field}`);
    assert.equal(bad.test(source), false, `الحقل ${field} بيتقرأ من user_metadata`);
  }
  assert.match(source, /function securityMeta\(user\)/, "لازم تكون فيه دالة securityMeta");
  assert.match(source, /const raw = \(user && user\.app_metadata\) \|\| \{\};/, "securityMeta لازم تقرأ app_metadata");
});

test("user_metadata مايقدرش يفعّل تأكيد البريد، وapp_metadata يقدر", async () => {
  const user = await newCustomer("ver");
  const blocked = await app.api("/api/orders", { method: "POST", token: user.token, body: orderBody });
  assert.equal(blocked.status, 403);

  // اللي المستخدم يقدر يعمله: يكتب في user_metadata بتاعه
  user.raw.user_metadata = { ...user.raw.user_metadata, email_verified_by_app: true, verify_required: false };
  const stillBlocked = await app.api("/api/orders", { method: "POST", token: user.token, body: orderBody });
  assert.equal(stillBlocked.status, 403, "user_metadata ممنوع يتجاوز بوابة التأكيد");

  // اللي المستخدم مايقدرش يعمله: يكتب في app_metadata
  user.raw.app_metadata = { ...user.raw.app_metadata, email_verified_by_app: true };
  const allowed = await app.api("/api/orders", { method: "POST", token: user.token, body: orderBody });
  assert.equal(allowed.status, 201, "app_metadata هو المصدر الموثوق");
});

test("user_metadata مايقدرش يعطي دور أدمن، وapp_metadata يقدر", async () => {
  const user = await newCustomer("role");
  const before = await app.api("/api/admin/orders", { token: user.token });
  assert.equal(before.status, 401);

  user.raw.user_metadata = { ...user.raw.user_metadata, sawwiq_role: "admin" };
  const afterUserMeta = await app.api("/api/admin/orders", { token: user.token });
  assert.equal(afterUserMeta.status, 401, "user_metadata ممنوع يرقّي لدmin");

  user.raw.app_metadata = { ...user.raw.app_metadata, sawwiq_role: "admin" };
  const afterAppMeta = await app.api("/api/admin/orders", { token: user.token });
  assert.equal(afterAppMeta.status, 200, "app_metadata هو المصدر الموثوق للدور");
});

test("إبطال الجلسات: رفع النسخة في app_metadata بيبطل، وuser_metadata مايقدرش يرجّعها", async () => {
  const user = await newCustomer("epoch");
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 200);

  user.raw.app_metadata = { ...user.raw.app_metadata, session_epoch: 1 };
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 401, "التوكن القديم لازم يبطل");

  // المستخدم يحاول يرجّع النسخة القديمة من مكانه
  user.raw.user_metadata = { ...user.raw.user_metadata, session_epoch: 0 };
  assert.equal((await app.api("/api/auth/me", { token: user.token })).status, 401, "user_metadata ممنوع يحيي جلسة ملغية");

  const relogin = await app.api("/api/auth/login", { method: "POST", body: { email: user.email, password: "Passw0rd123" } });
  assert.equal(relogin.status, 200);
  assert.equal((await app.api("/api/auth/me", { token: relogin.json.token })).status, 200);
});

test("عدّاد محاولات الاستعادة في app_metadata بيقفل، وuser_metadata مايفتحهوش", async () => {
  const user = await newCustomer("attempts");
  await app.api("/api/auth/request-reset", { method: "POST", body: { email: user.email } });

  for (let i = 0; i < 5; i += 1) {
    const attempt = await app.api("/api/auth/reset-password", {
      method: "POST",
      body: { email: user.email, code: "000000", newPassword: "NewPass123" }
    });
    assert.equal(attempt.status, 400, `محاولة ${i + 1} المفروض 400`);
  }
  const locked = await app.api("/api/auth/reset-password", {
    method: "POST",
    body: { email: user.email, code: "000000", newPassword: "NewPass123" }
  });
  assert.equal(locked.status, 429, "بعد 5 محاولات لازم يقفل");

  user.raw.user_metadata = { ...user.raw.user_metadata, reset_attempts: 0 };
  const stillLocked = await app.api("/api/auth/reset-password", {
    method: "POST",
    body: { email: user.email, code: "000000", newPassword: "NewPass123" }
  });
  assert.equal(stillLocked.status, 429, "user_metadata ممنوع يصفّر العدّاد");

  user.raw.app_metadata = { ...user.raw.app_metadata, reset_attempts: 0 };
  const unlocked = await app.api("/api/auth/reset-password", {
    method: "POST",
    body: { email: user.email, code: "000000", newPassword: "NewPass123" }
  });
  assert.equal(unlocked.status, 400, "بعد تصفير app_metadata يرجع 400 مش 429");
});

test("الحساب الجديد بيتسجل بميتاداتا أمنية في app_metadata مش في user_metadata", async () => {
  const user = await newCustomer("fresh");
  assert.equal(user.raw.user_metadata.session_epoch, undefined, "ممنوع نسخة الجلسة في user_metadata");
  assert.equal(user.raw.user_metadata.verify_required, undefined);
  assert.equal(Number(user.raw.app_metadata.session_epoch), 0);
  assert.equal(user.raw.app_metadata.verify_required, true);
});

test("bootstrap بيكتب الدور في app_metadata", async () => {
  const boot = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: "test-admin-key-1234567890",
    body: { email: `boss${Date.now()}@example.com`, password: "BossPass123" }
  });
  assert.ok([200, 201].includes(boot.status));
  const created = app.supabase.users.get(boot.json.userId);
  assert.equal(created.app_metadata.sawwiq_role, "admin");
  assert.equal(created.user_metadata.sawwiq_role, undefined, "الدور ممنوع في user_metadata");
});
