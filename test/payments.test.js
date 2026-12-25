/**
 * الدفع: وسائل التحويل من إعدادات الأدمن + رفع إثبات + تأكيد موثّق + قفل التشغيل.
 * كل الاختبارات محلية على محاكي — مفيش أي بيانات أو أموال حقيقية.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(512, 0x33)]);

let adminSession = null;
async function adminToken() {
  if (adminSession) return adminSession;
  const email = unique("payadmin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  adminSession = login.json.token;
  return adminSession;
}

async function customerWithCampaign() {
  const email = unique("paycustomer");
  await app.register(email, "CustPass12345!");
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  const order = await app.api("/api/orders", {
    method: "POST",
    token: login.json.token,
    body: { activityName: "متجر الدفع", websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
  });
  assert.equal(order.status, 201, order.text);
  return { token: login.json.token, order: order.json.order };
}

const setMethods = (token, methods) => app.api("/api/admin/payment-settings", { method: "PUT", token, body: { methods } });
const getPayment = (token, code) => app.api(`/api/orders/${code}/payment`, { token });
const uploadProof = (token, code, body = PNG, mime = "image/png") =>
  app.api(`/api/orders/${code}/payment-proof`, {
    method: "POST",
    token,
    raw: body,
    headers: { "Content-Type": mime, "x-file-name": encodeURIComponent("إثبات-التحويل.png"), "x-payment-method": "usdt" }
  });

test("الأدمن يضبط وسائل التحويل، والعميل يشوف المبلغ والوسائل", async () => {
  const admin = await adminToken();
  const saved = await setMethods(admin, [
    { key: "usdt", label: "USDT — شبكة TRC20", details: "TXYZ-test-address", enabled: true },
    { key: "vodafone", label: "فودافون كاش", details: "0100-test", enabled: false }
  ]);
  assert.equal(saved.status, 200, saved.text);

  const customer = await customerWithCampaign();
  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.status, 200, view.text);
  assert.equal(view.json.amount, customer.order.fee, "المبلغ المعروض = العمولة بس");
  assert.equal(view.json.amount, 15, "عمولة 15% على 100");
  assert.equal(view.json.status, "none");
  assert.equal(view.json.methods.length, 1, "الوسيلة المعطّلة مش ظاهرة");
  assert.equal(view.json.methods[0].key, "usdt");
  assert.equal(view.json.methods[0].details, "TXYZ-test-address");
});

test("رفع الإثبات مش تأكيد دفع، والتشغيل مقفول لحد التأكيد", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();

  const before = await app.api(`/api/admin/orders/${customer.order.id}`, {
    method: "PATCH",
    token: admin,
    body: { status: "جاري التنفيذ 🚀" }
  });
  assert.equal(before.status, 409, "ممنوع التشغيل قبل التأكيد");
  assert.equal(before.json.code, "payment_not_confirmed");

  const proof = await uploadProof(customer.token, customer.order.id);
  assert.equal(proof.status, 201, proof.text);

  const afterProof = await getPayment(customer.token, customer.order.id);
  assert.equal(afterProof.json.status, "proof_uploaded", "الإثبات متسجل بس مش مؤكد");

  const stillBlocked = await app.api(`/api/admin/orders/${customer.order.id}`, {
    method: "PATCH",
    token: admin,
    body: { status: "جاري التنفيذ 🚀" }
  });
  assert.equal(stillBlocked.status, 409, "الإثبات لوحده مش كفاية");
});

test("الأدمن يأكد بعد المراجعة: بيتسجل مين وإمتى والمبلغ، والعميل يشوف التأكيد", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();
  await uploadProof(customer.token, customer.order.id);

  const confirm = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: admin });
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.json.payment.status, "confirmed");
  assert.equal(confirm.json.payment.amount, 15);
  assert.ok(confirm.json.payment.confirmedAt);

  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.json.status, "confirmed");
  assert.ok(view.json.confirmedAt, "العميل شايف وقت التأكيد");

  const orders = await app.api("/api/my/orders", { token: customer.token });
  const mine = orders.json.orders.find((o) => o.id === customer.order.id);
  assert.equal(mine.status, "تم تأكيد الدفع ✅", "حالة الطلب اتغيرت للعميل");

  const run = await app.api(`/api/admin/orders/${customer.order.id}`, {
    method: "PATCH",
    token: admin,
    body: { status: "جاري التنفيذ 🚀" }
  });
  assert.equal(run.status, 200, "بعد التأكيد التشغيل مسموح");
});

test("رفض الإثبات: العميل يشوف السبب ويقدر يرفع تاني", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();
  await uploadProof(customer.token, customer.order.id);

  const reject = await app.api(`/api/admin/orders/${customer.order.id}/payment/reject`, {
    method: "POST",
    token: admin,
    body: { note: "المبلغ مش مطابق" }
  });
  assert.equal(reject.status, 200, reject.text);

  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.json.status, "rejected");
  assert.equal(view.json.note, "المبلغ مش مطابق");

  const retry = await uploadProof(customer.token, customer.order.id);
  assert.equal(retry.status, 201, "يقدر يرفع إثبات جديد بعد الرفض");
});

test("التأكيد محتاج إثبات الأول، والعميل ما يقدرش يأكد بنفسه", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();

  const early = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: admin });
  assert.equal(early.status, 409, "مفيش إثبات لسه");

  await uploadProof(customer.token, customer.order.id);
  const self = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: customer.token });
  assert.ok([401, 403].includes(self.status), `العميل ما يأكدش: ${self.status}`);
});

test("إثبات بنوع ملف غلط بيترفض", async () => {
  const customer = await customerWithCampaign();
  const bad = await app.api(`/api/orders/${customer.order.id}/payment-proof`, {
    method: "POST",
    token: customer.token,
    raw: Buffer.from("not-an-image"),
    headers: { "Content-Type": "text/plain", "x-file-name": "x.txt" }
  });
  assert.equal(bad.status, 400, bad.text);
});

test("إعدادات الدفع للأدمن بس", async () => {
  const customer = await customerWithCampaign();
  const read = await app.api("/api/admin/payment-settings", { token: customer.token });
  assert.ok([401, 403].includes(read.status));
  const write = await setMethods(customer.token, [{ key: "x", label: "y" }]);
  assert.ok([401, 403].includes(write.status));
});

test("وسائل التحويل المعتمدة متاحة لأي مستخدم مسجل، ومن غير تسجيل دخول 401", async () => {
  const admin = await adminToken();
  await setMethods(admin, [{ key: "usdt", label: "USDT — TRC20", details: "TXYZ", enabled: true }]);
  const customer = await customerWithCampaign();

  const guest = await app.api("/api/payment-methods");
  assert.equal(guest.status, 401, "من غير تسجيل دخول مفيش وسائل");

  const res = await app.api("/api/payment-methods", { token: customer.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.methods.length, 1);
  assert.equal(res.json.methods[0].key, "usdt");
});
