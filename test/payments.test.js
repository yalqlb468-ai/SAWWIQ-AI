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

const uploadProof = async (token, code, body = PNG, mime = "image/png") => {
  await ensureWallet();
  return app.api(`/api/orders/${code}/payment-proof`, {
    method: "POST",
    token,
    raw: body,
    headers: { "Content-Type": mime, "x-file-name": encodeURIComponent("إثبات-التحويل.png"), "x-payment-method": "etisalat_cash" }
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

test("رفع إثبات بوسيلة مش معتمدة أو من غير وسيلة بيترفض", async () => {
  const session = await sharedSession();
  const customer = { token: session.token, order: await newOrderFor(session) };
  const bad = await app.api(`/api/orders/${customer.order.id}/payment-proof`, {
    method: "POST",
    token: customer.token,
    raw: PNG,
    headers: { "Content-Type": "image/png", "x-file-name": "proof.png", "x-payment-method": "made_up_wallet" }
  });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.json.code, "method_not_available");

  const none = await app.api(`/api/orders/${customer.order.id}/payment-proof`, {
    method: "POST",
    token: customer.token,
    raw: PNG,
    headers: { "Content-Type": "image/png", "x-file-name": "proof.png" }
  });
  assert.equal(none.status, 400, none.text);
  assert.equal(none.json.code, "method_not_available");
});

test("رقم الدعم اختياري: بيتحفظ من الإعدادات، ولو مش موجود مفيش لينك دعم", async () => {
  const admin = await adminToken();
  const customer = await sharedSession();

  const empty = await app.api("/api/admin/payment-settings", {
    method: "PUT",
    token: admin,
    body: { methods: [{ key: "etisalat_cash", details: "0111-TEST-WALLET", enabled: true }], support: { whatsapp: "" } }
  });
  assert.equal(empty.status, 200, empty.text);
  const none = await app.api("/api/payment-methods", { token: customer.token });
  assert.equal(none.json.support.whatsapp, "", "من غير رقم دعم مفيش لينك");

  const saved = await app.api("/api/admin/payment-settings", {
    method: "PUT",
    token: admin,
    body: { methods: [{ key: "etisalat_cash", details: "0111-TEST-WALLET", enabled: true }], support: { whatsapp: "+20 100 000 0000" } }
  });
  assert.equal(saved.status, 200, saved.text);
  const withSupport = await app.api("/api/payment-methods", { token: customer.token });
  assert.equal(withSupport.json.support.whatsapp, "201000000000", "بنخزن أرقام بس");
  assert.equal(withSupport.json.methods[0].details, undefined, "رقم المحفظة لسه مش في القائمة العامة");

  const bad = await app.api("/api/admin/payment-settings", {
    method: "PUT",
    token: admin,
    body: { methods: [{ key: "etisalat_cash", details: "0111-TEST-WALLET", enabled: true }], support: { whatsapp: "call me" } }
  });
  assert.equal(bad.status, 400, "رقم دعم غير صالح بيترفض");
});

test("قايمة الوسائل النهائية: فودافون مش موجودة، والبنك والبطاقة «قريبًا» ومش قابلة للاختيار", async () => {
  const admin = await adminToken();
  const customer = await sharedSession();

  const settings = await app.api("/api/admin/payment-settings", { token: admin });
  const keys = settings.json.types.map((t) => t.key);
  assert.deepEqual(keys, ["etisalat_cash", "zain_cash", "usdt_trc20"], "اتصالات وزين وUSDT بس");
  assert.ok(!keys.includes("vodafone_cash"), "فودافون اتشالت من القايمة");
  assert.deepEqual(settings.json.soon.map((s) => s.key), ["bank_transfer", "card_payment"]);

  const rejected = await setMethods(admin, [{ key: "vodafone_cash", label: "فودافون كاش", details: "0100", enabled: true }]);
  assert.equal(rejected.status, 400, "مينفعش تضيف وسيلة مش في القايمة");
  assert.equal(rejected.json.code, "unknown_method");

  await setMethods(admin, [
    { key: "etisalat_cash", label: "اتصالات كاش", details: "", enabled: true },
    { key: "zain_cash", label: "زين كاش", details: "", enabled: false },
    { key: "usdt_trc20", label: "Binance USDT (TRC20)", details: "", enabled: false }
  ]);
  const list = await app.api("/api/payment-methods", { token: customer.token });
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.json.methods, [], "مفيش وسيلة بأرقام لسه");
  assert.deepEqual(list.json.soon.map((s) => s.key), ["bank_transfer", "card_payment"]);
  assert.ok(!JSON.stringify(list.json).includes("فودافون"), "اسم فودافون مش موجود في أي رد");
  assert.equal(list.json.support.whatsapp, "201000000000", "رقم الدعم اللي اتحفظ في الاختبار اللي قبله");

  const freshOrder = await newOrderFor(customer);
  const view = await getPayment(customer.token, freshOrder.id);
  assert.equal(view.status, 200, view.text);
  assert.deepEqual(view.json.methods, [], "مفيش أرقام محافظ للعميل");
  assert.deepEqual(view.json.soon.map((s) => s.key), ["bank_transfer", "card_payment"], "البنك والبطاقة معلنة قريبًا بس");
});

test("أيقونة الدعم: مفيش رقم مكتوب في الواجهة، واللينك بيتبني من الإعدادات", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes("201114858309"), "رقم الدعم مش مكتوب في الواجهة");
  assert.ok(!/wa\.me\/\d+/.test(html), "مفيش لينك واتساب ثابت في الواجهة");
  assert.ok(html.includes('id="supportWhatsappIcon"'), "فيه أيقونة دعم في الصفحة");
  assert.ok(html.includes("applySupportWhatsapp"), "الأيقونة بتتظبط من إعدادات الإدارة");
});
