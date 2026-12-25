/**
 * الدفع: وسائل التحويل من إعدادات الأدمن + رفع إثبات + تأكيد موثّق + قفل التشغيل.
 * كل الاختبارات محلية على محاكي — مفيش أي بيانات أو أموال حقيقية.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
  // التسجيل بيرجع توكن جاهز — مش محتاجين تسجيل دخول تاني (حد المحاولات 20/دقيقة)
  const registered = await app.register(email, "CustPass12345!");
  assert.equal(registered.status, 201, registered.text);
  const login = { json: { token: registered.json.token } };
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
// جلسة عميل واحدة تتشارك بين الاختبارات (حد الدخول 20/دقيقة لكل حساب)
let sharedCustomer = null;
async function sharedSession() {
  if (!sharedCustomer) sharedCustomer = await customerWithCampaign();
  return sharedCustomer;
}
async function newOrderFor(session) {
  const order = await app.api("/api/orders", {
    method: "POST",
    token: session.token,
    body: { activityName: "متجر إضافي", websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
  });
  assert.equal(order.status, 201, order.text);
  return order.json.order;
}

let walletReady = false;
// المحافظ: النوع في الكود، والرقم من إعدادات الأدمن — الاختبار بيضبط رقم تجريبي مش حقيقي
async function ensureWallet() {
  if (walletReady) return;
  const admin = await adminToken();
  const saved = await setMethods(admin, [
    { key: "etisalat_cash", label: "اتصالات كاش", details: "0111-TEST-WALLET", enabled: true },
    { key: "zain_cash", label: "زين كاش", details: "", enabled: true },
    { key: "usdt_trc20", label: "Binance USDT (TRC20)", details: "", enabled: false }
  ]);
  assert.equal(saved.status, 200, saved.text);
  walletReady = true;
}

// مرجع التحويل: العميل بيقول حوّل وبيكتب مرجع — مفيش أي ملف بيترفع
const declareTransfer = async (token, code, reference = "TRX-TEST-1234", method = "etisalat_cash") => {
  await ensureWallet();
  return app.api(`/api/orders/${code}/payment/transfer`, {
    method: "POST",
    token,
    body: { method, reference }
  });
};

test("الأدمن يضبط وسائل التحويل، والعميل يشوف المبلغ والوسائل", async () => {
  const admin = await adminToken();
  const saved = await setMethods(admin, [
    { key: "usdt_trc20", label: "Binance USDT — شبكة TRC20", details: "TXYZ-test-address", enabled: true },
    { key: "zain_cash", label: "زين كاش", details: "0799-test", enabled: false }
  ]);
  assert.equal(saved.status, 200, saved.text);

  const customer = await customerWithCampaign();
  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.status, 200, view.text);
  assert.equal(view.json.amount, customer.order.fee, "المبلغ المعروض = العمولة بس");
  assert.equal(view.json.amount, 15, "عمولة 15% على 100");
  assert.equal(view.json.status, "none");
  assert.equal(view.json.methods.length, 1, "الوسيلة المعطّلة مش ظاهرة");
  assert.equal(view.json.methods[0].key, "usdt_trc20");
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

  const proof = await declareTransfer(customer.token, customer.order.id);
  assert.equal(proof.status, 201, proof.text);

  const afterProof = await getPayment(customer.token, customer.order.id);
  assert.equal(afterProof.json.status, "pending_review", "التحويل متسجل بس مش مؤكد");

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
  await declareTransfer(customer.token, customer.order.id);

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
  await declareTransfer(customer.token, customer.order.id);

  const reject = await app.api(`/api/admin/orders/${customer.order.id}/payment/reject`, {
    method: "POST",
    token: admin,
    body: { note: "المبلغ مش مطابق" }
  });
  assert.equal(reject.status, 200, reject.text);

  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.json.status, "rejected");
  assert.equal(view.json.note, "المبلغ مش مطابق");

  const retry = await declareTransfer(customer.token, customer.order.id);
  assert.equal(retry.status, 201, "يقدر يرفع إثبات جديد بعد الرفض");
});

test("التأكيد محتاج إثبات الأول، والعميل ما يقدرش يأكد بنفسه", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();

  const early = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: admin });
  assert.equal(early.status, 409, "مفيش إثبات لسه");

  await declareTransfer(customer.token, customer.order.id);
  const self = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: customer.token });
  assert.ok([401, 403].includes(self.status), `العميل ما يأكدش: ${self.status}`);
});

test("التحويل محتاج مرجع ووسيلة معتمدة — ومفيش أي ملف", async () => {
  const customer = await customerWithCampaign();
  await ensureWallet();

  const noRef = await app.api(`/api/orders/${customer.order.id}/payment/transfer`, {
    method: "POST",
    token: customer.token,
    body: { method: "etisalat_cash", reference: "" }
  });
  assert.equal(noRef.status, 400, noRef.text);
  assert.equal(noRef.json.code, "reference_required");

  const badMethod = await app.api(`/api/orders/${customer.order.id}/payment/transfer`, {
    method: "POST",
    token: customer.token,
    body: { method: "made_up_wallet", reference: "TRX-1" }
  });
  assert.equal(badMethod.status, 400, badMethod.text);
  assert.equal(badMethod.json.code, "method_not_available");

  // endpoint الملف القديم اتشال خالص
  const oldProof = await app.api(`/api/orders/${customer.order.id}/payment-proof`, {
    method: "POST",
    token: customer.token,
    raw: PNG,
    headers: { "Content-Type": "image/png" }
  });
  assert.equal(oldProof.status, 404, "مسار رفع الملفات اتشال");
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
  await setMethods(admin, [{ key: "usdt_trc20", label: "Binance USDT — TRC20", details: "TXYZ", enabled: true }]);
  const customer = await customerWithCampaign();

  const guest = await app.api("/api/payment-methods");
  assert.equal(guest.status, 401, "من غير تسجيل دخول مفيش وسائل");

  const res = await app.api("/api/payment-methods", { token: customer.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.methods.length, 1);
  assert.equal(res.json.methods[0].key, "usdt_trc20");
  assert.equal(res.json.methods[0].details, undefined, "أرقام المحافظ مش بتظهر في القائمة العامة");
});

test("وسيلة من غير رقم استلام مش بتظهر للعميل خالص", async () => {
  const admin = await adminToken();
  const saved = await setMethods(admin, [
    { key: "etisalat_cash", label: "اتصالات كاش", details: "0111-TEST-WALLET", enabled: true },
    { key: "zain_cash", label: "زين كاش", details: "", enabled: true },
    { key: "usdt_trc20", label: "Binance USDT (TRC20)", details: "   ", enabled: true }
  ]);
  assert.equal(saved.status, 200, saved.text);

  const customer = await customerWithCampaign();
  const list = await app.api("/api/payment-methods", { token: customer.token });
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.json.methods.map((m) => m.key), ["etisalat_cash"], "اللي من غير رقم مش موجود");

  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.status, 200, view.text);
  assert.deepEqual(view.json.methods.map((m) => m.key), ["etisalat_cash"]);
  assert.equal(view.json.methods[0].details, "0111-TEST-WALLET");
});

test("رقم المحفظة لصاحب الطلب بس، وبعد تأكيد الطلب", async () => {
  const admin = await adminToken();
  await ensureWallet();
  const customer = await sharedSession();

  // الأدمن مش صاحب الطلب — برضه مبيشوفش بيانات التحويل من المسار ده
  const stranger = await getPayment(admin, customer.order.id);
  assert.equal(stranger.status, 404, "حد تاني مش بيشوف بيانات الطلب");

  const ok = await getPayment(customer.token, customer.order.id);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.methods.length, 1);

  const cancelled = await app.api(`/api/admin/orders/${customer.order.id}`, {
    method: "PATCH",
    token: admin,
    body: { status: "ملغي ❌" }
  });
  assert.equal(cancelled.status, 200, cancelled.text);

  const blocked = await getPayment(customer.token, customer.order.id);
  assert.equal(blocked.status, 403, "طلب ملغي مش بيوري أرقام تحويل");
  assert.equal(blocked.json.code, "order_not_confirmed");
  assert.equal(blocked.json.methods, undefined);
});

test("أيقونة الدعم: مفيش رقم مكتوب في الواجهة، واللينك بيتبني من الإعدادات", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes("201114858309"), "رقم الدعم مش مكتوب في الواجهة");
  assert.ok(!/wa\.me\/\d+/.test(html), "مفيش لينك واتساب ثابت في الواجهة");
  assert.ok(html.includes('id="supportWhatsappIcon"'), "فيه أيقونة دعم في الصفحة");
  assert.ok(html.includes("applySupportWhatsapp"), "الأيقونة بتتظبط من إعدادات الإدارة");
});

// كتابة مباشرة على محاكي قاعدة البيانات — لتمثيل صفوف قديمة أو حالة بعد restart
async function rawPatchOrder(code, patch) {
  const response = await fetch(`${app.supabase.url}/rest/v1/orders?order_code=eq.${encodeURIComponent(code)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", apikey: "test-secret-key", Authorization: "Bearer test-secret-key" },
    body: JSON.stringify(patch)
  });
  assert.ok(response.ok, `patch ${response.status}`);
}

test("طلبات قديمة (payment_method نص عادي) بتتعامل صح وتظهر في التقارير", async () => {
  const customer = await customerWithCampaign();
  // صف قديم: العمود فيه اسم وسيلة الدفع كنص، مش JSON
  await rawPatchOrder(customer.order.id, { payment_method: "Binance Pay" });

  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.status, 200, view.text);
  assert.equal(view.json.status, "none", "الصيغة القديمة مش حالة دفع");
  assert.equal(view.json.legacyMethod, "Binance Pay");

  const mine = await app.api("/api/my/orders", { token: customer.token });
  const row = mine.json.orders.find((o) => o.id === customer.order.id);
  assert.equal(row.payment, "Binance Pay", "التقرير بيعرض اسم الوسيلة مش JSON");
  assert.equal(row.paymentStatus, "none");

  const admin = await adminToken();
  const list = await app.api("/api/admin/orders", { token: admin });
  const adminRow = list.json.orders.find((o) => o.id === customer.order.id);
  assert.equal(adminRow.payment, "Binance Pay");
  assert.equal(adminRow.paymentStatus, "none");

  // الطلب القديم مش بيتقفل: لسه يقدر يعلن تحويل
  await ensureWallet();
  const declared = await declareTransfer(customer.token, customer.order.id, "TRX-LEGACY-1");
  assert.equal(declared.status, 201, declared.text);
});

test("إعلان التحويل مش بيأكد الدفع أبدًا — التأكيد للأدمن بس", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();

  const declared = await declareTransfer(customer.token, customer.order.id, "TRX-NO-AUTO");
  assert.equal(declared.status, 201, declared.text);
  assert.equal(declared.json.payment.status, "pending_review", "الحالة pending_review بس");

  const view = await getPayment(customer.token, customer.order.id);
  assert.equal(view.json.status, "pending_review");
  assert.equal(view.json.confirmedAt, null, "مفيش تأكيد تلقائي");
  assert.equal(view.json.reference, "TRX-NO-AUTO");

  // العميل مش يقدر يأكد بنفسه
  const self = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: customer.token });
  assert.ok([401, 403].includes(self.status));

  // والتشغيل لسه مقفول
  const blocked = await app.api(`/api/admin/orders/${customer.order.id}`, {
    method: "PATCH",
    token: admin,
    body: { status: "جاري التنفيذ 🚀" }
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, "payment_not_confirmed");

  const confirmed = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: admin, body: {} });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.payment.status, "confirmed");
});

test("حالة الدفع في قاعدة البيانات: بعد مسح كل الملفات المحلية الطلب المؤكد يفضل قابل للتشغيل", async () => {
  const admin = await adminToken();
  const customer = await customerWithCampaign();
  await declareTransfer(customer.token, customer.order.id, "TRX-RESTART-1");

  const confirmed = await app.api(`/api/admin/orders/${customer.order.id}/payment/confirm`, { method: "POST", token: admin, body: {} });
  assert.equal(confirmed.status, 200, confirmed.text);

  // تمثيل إعادة تشغيل: كل الملفات المحلية بتتمسح (القرص المؤقت في Render)
  const dataDir = process.env.SAWWIQ_DATA_DIR;
  const { readdir, rm } = await import("node:fs/promises");
  const path = await import("node:path");
  for (const name of await readdir(dataDir).catch(() => [])) {
    await rm(path.join(dataDir, name), { recursive: true, force: true });
  }
  const deliverablesDir = process.env.SAWWIQ_DELIVERABLES_DIR || path.join(process.cwd(), "deliverables");
  await rm(deliverablesDir, { recursive: true, force: true }).catch(() => null);

  // قفل التشغيل بيقرأ من قاعدة البيانات — لازم يفتح
  const run = await app.api(`/api/admin/orders/${customer.order.id}`, {
    method: "PATCH",
    token: admin,
    body: { status: "جاري التنفيذ 🚀" }
  });
  assert.equal(run.status, 200, `بعد مسح الملفات: ${run.text}`);

  // الحالة لسه مقروءة من قاعدة البيانات بعد مسح الملفات
  const mine = await app.api("/api/my/orders", { token: customer.token });
  const row = mine.json.orders.find((o) => o.id === customer.order.id);
  assert.equal(row.paymentStatus, "confirmed", "الحالة لسه في قاعدة البيانات");
  assert.equal(row.status, "جاري التنفيذ 🚀");
});

test("رقم الهاتف بيتحقق منه وقت التسجيل", async () => {
  const bad = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: "عميل", email: `phone${Date.now()}@example.com`, phone: "abc", country: "ليبيا", password: "CustPass12345!" }
  });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.json.code, "invalid_phone");

  const short = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: "عميل", email: `phone2${Date.now()}@example.com`, phone: "123", country: "ليبيا", password: "CustPass12345!" }
  });
  assert.equal(short.status, 400, short.text);

  const good = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: "عميل", email: `phone3${Date.now()}@example.com`, phone: "+201234567890", country: "ليبيا", password: "CustPass12345!" }
  });
  assert.equal(good.status, 201, good.text);
});
