/**
 * السؤال الأهم: النسخة تشتغل كاملة من غير الـmigration؟
 *
 * الاختبار ده بيشغّل السيرفر على قاعدة **ناقصة** (مفيش meta_oauth_pending
 * ولا meta_deletion_requests — أي طلب عليهم بيرجع نفس خطأ Postgres الحقيقي 42P01)،
 * و META_ENABLED=0، وبيمشي المسار الكامل:
 *
 *   تسجيل → تأكيد بريد → دخول → إنشاء طلب → متابعة من لوحة العميل →
 *   حساب إدارة → عرض الطلبات → تغيير حالة → العميل يشوف الحالة الجديدة
 *
 * وأي لمحة للجدولين الناقصين بتفشل الطلب فورًا وتكشف نفسها.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const MISSING = ["meta_oauth_pending", "meta_deletion_requests"];

const app = await bootApp({
  meta: false,
  supabaseOptions: { missingTables: MISSING }
});
test.after(async () => { await app.close(); });

const state = {};
const ADMIN_KEY = "test-admin-key-1234567890";

function metaTableCalls() {
  return app.supabase.calls.filter(
    (call) => call.url.includes("meta_oauth_pending") || call.url.includes("meta_deletion_requests")
  );
}

test("القاعدة ناقصة فعلًا: الجدولين بيرجعوا 42P01", async () => {
  for (const name of MISSING) {
    const res = await fetch(`${app.supabase.url}/rest/v1/${name}?select=*`, {
      headers: { apikey: "test-secret-key" }
    });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.code, "42P01");
  }
});

test("١) تسجيل حساب جديد", async () => {
  const res = await app.register("first@example.com");
  assert.equal(res.status, 201);
  assert.equal(res.json.user.emailVerified, false);
  state.token = res.json.token;
  state.userId = res.json.user.id;
});

test("٢) تأكيد البريد بكود حقيقي", async () => {
  const request = await app.api("/api/auth/request-verify", { method: "POST", token: state.token });
  assert.equal(request.status, 200);
  const code = String(app.mail.messages.at(-1).text).match(/(\d{6})/)?.[1];
  assert.ok(code);
  const verified = await app.api("/api/auth/verify-email", {
    method: "POST",
    token: state.token,
    body: { code }
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.user.emailVerified, true);
});

test("٣) تسجيل دخول من جديد", async () => {
  const res = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "first@example.com", password: "Test12345" }
  });
  assert.equal(res.status, 200);
  state.token = res.json.token;
});

test("٤) إنشاء طلب", async () => {
  const res = await app.api("/api/orders", {
    method: "POST",
    token: state.token,
    body: {
      activityName: "متجر أول عميل",
      websiteUrl: "https://example.com",
      budget: 150,
      country: "LY",
      packageKey: "growth"
    }
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.order.fee, 22.5);          // 15% من 150
  assert.equal(res.json.order.payableToSawwiq, 22.5);
  assert.equal(res.json.order.totalInternal, undefined);
  state.order = res.json.order;
});

test("٥) متابعة الطلب من لوحة العميل", async () => {
  const res = await app.api("/api/my/orders", { token: state.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.orders.length, 1);
  assert.equal(res.json.orders[0].id, state.order.id);
  assert.equal(res.json.orders[0].status, "في انتظار الدفع 💳");
});

test("٦) دخول الإدارة بحساب إداري", async () => {
  const created = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: ADMIN_KEY,
    body: { email: "owner@example.com", password: "OwnerPass123", name: "صاحب المشروع" }
  });
  assert.equal(created.status, 201);

  const login = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: "owner@example.com", password: "OwnerPass123" }
  });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.role, "admin");
  state.adminToken = login.json.token;
});

test("٧) لوحة الإدارة بتعرض الطلبات", async () => {
  const res = await app.api("/api/admin/orders", { token: state.adminToken });
  assert.equal(res.status, 200);
  assert.equal(res.json.orders.length, 1);
  assert.equal(res.json.orders[0].totalInternal, 172.5);   // 150 + 22.5
});

test("٨) تغيير حالة الطلب من الإدارة", async () => {
  const res = await app.api(`/api/admin/orders/${state.order.id}`, {
    method: "PATCH",
    token: state.adminToken,
    body: { status: "تم تأكيد الدفع ✅" }
  });
  assert.equal(res.status, 200);
});

test("٩) العميل بيشوف الحالة الجديدة", async () => {
  const res = await app.api("/api/my/orders", { token: state.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.orders[0].status, "تم تأكيد الدفع ✅");
});

test("١٠) مسارات Meta كلها مقفولة (503) والفلاج مقفول", async () => {
  const paths = [
    ["/api/meta/status", { token: state.token }],
    ["/api/meta/accounts", { token: state.token }],
    ["/api/meta/oauth/start", { method: "POST", token: state.token }],
    ["/api/meta/oauth/complete", { method: "POST", token: state.token, body: { ref: "x" } }],
    ["/api/meta/oauth/disconnect", { method: "POST", token: state.token }],
    ["/api/meta/token/refresh", { method: "POST", token: state.token }],
    ["/api/meta/data-deletion/status?code=0123456789abcdef", {}],
    ["/api/meta/oauth/callback?code=x&state=y", {}]
  ];
  for (const [path, options] of paths) {
    const res = await app.api(path, options);
    assert.equal(res.status, 503, path);
  }
});

test("الحكم النهائي: ولا طلب واحد لمس الجدولين الناقصين", () => {
  const touched = metaTableCalls();
  assert.deepEqual(touched, [], `فيه مسار لمس جدول ناقص: ${JSON.stringify(touched)}`);
});
