/**
 * الخدمات الإبداعية: الكتالوج، التسعير، الحفظ، العزل، وحالات الأدمن.
 * كل الاختبارات محلية على Supabase وهمي في الذاكرة.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;

async function customer(tag) {
  const email = unique(tag);
  const res = await app.register(email, "CustPass12345!");
  assert.equal(res.status, 201, `تسجيل ${tag}`);
  return { email, token: res.json.token, id: res.json.user.userId };
}

const creativeBody = (over = {}) => ({
  serviceKey: "video",
  tierKey: "video30",
  brandName: "متجر نور",
  brief: "متجر ملابس نسائية في طرابلس، الجمهور نساء 25-40، عايز فيديو يوضح جودة القماش وسرعة التوصيل.",
  country: "ليبيا",
  ...over
});

test("الكتالوج: 3 خدمات، وأسعار موجبة، والفئات المخفية مش بتتعرض", async () => {
  const res = await app.api("/api/creative/services");
  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.equal(res.json.services.length, 3);
  const video = res.json.services.find((s) => s.key === "video");
  assert.equal(video.tiers.length, 2, "فيديو 60 ثانية مخفية من الشراء");
  assert.ok(!video.tiers.some((t) => t.key === "video60"), "60 ثانية مش معروضة");
  for (const service of res.json.services) {
    assert.ok(service.name && service.description && service.includes.length >= 3);
    assert.ok(service.tiers.length >= 2);
    for (const tier of service.tiers) {
      assert.ok(Number(tier.price) > 0, `${service.key}/${tier.key} سعر موجب`);
      assert.ok(tier.delivery, "مدة التسليم مذكورة");
    }
  }
});

test("طلب خدمة صحيح: 201 والسعر من السيرفر والحالة (طلب جديد)", async () => {
  const user = await customer("creative");
  const res = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody() });
  assert.equal(res.status, 201, res.text);
  const order = res.json.order;
  assert.equal(order.status, "طلب جديد 🆕");
  assert.equal(Number(order.budget), 45, "سعر فيديو 30 ثانية من الكتالوج");
  assert.equal(Number(order.fee), 0);
  assert.ok(order.package.includes("فيديو"), order.package);
});

test("سعر المتصفح بيتجاهل: الطلب بيتحفظ بسعر الكتالوج", async () => {
  const user = await customer("price");
  const res = await app.api("/api/creative/orders", {
    method: "POST",
    token: user.token,
    body: { ...creativeBody({ serviceKey: "brand", tierKey: "brand_full" }), budget: 1, price: 1, fee: 1, total: 1 }
  });
  assert.equal(res.status, 201);
  assert.equal(Number(res.json.order.budget), 150, "سعر الهوية الكاملة من الكتالوج");
  assert.equal(Number(res.json.order.fee), 0);
});

test("خدمة أو فئة غير موجودة: 400", async () => {
  const user = await customer("badservice");
  const a = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ serviceKey: "nope" }) });
  assert.equal(a.status, 400);
  const b = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ tierKey: "nope" }) });
  assert.equal(b.status, 400);
});

test("تفاصيل قصيرة أو طويلة: 400", async () => {
  const user = await customer("brief");
  const short = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ brief: "قصير" }) });
  assert.equal(short.status, 400);
  const long = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ brief: "ا".repeat(901) }) });
  assert.equal(long.status, 400);
});

test("اسم نشاط ناقص: 400", async () => {
  const user = await customer("brand");
  const res = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ brandName: "ن" }) });
  assert.equal(res.status, 400);
});

test("رابط مرجعي غير صالح: 400 / صالح: 201", async () => {
  const user = await customer("ref");
  const bad = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ referenceUrl: "javascript:alert(1)" }) });
  assert.equal(bad.status, 400);
  const good = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ referenceUrl: "https://example.com/product" }) });
  assert.equal(good.status, 201);
});

test("بدون توكن: 401", async () => {
  const res = await app.api("/api/creative/orders", { method: "POST", body: creativeBody() });
  assert.equal(res.status, 401);
});

test("العزل: عميل تاني مايشوفش طلب الخدمة", async () => {
  const owner = await customer("own");
  const other = await customer("oth");
  const created = await app.api("/api/creative/orders", { method: "POST", token: owner.token, body: creativeBody() });
  assert.equal(created.status, 201);
  const orderId = created.json.order.id;

  const mine = await app.api("/api/my/orders", { token: owner.token });
  assert.ok(mine.json.orders.some((o) => String(o.id) === String(orderId)));

  const theirs = await app.api("/api/my/orders", { token: other.token });
  assert.ok(!theirs.json.orders.some((o) => String(o.id) === String(orderId)), "مايشوفش طلب غيره");
});

test("الأدمن: يشوف الطلب ويغيّر حالته لحالة إبداعية", async () => {
  const adminEmail = unique("admin");
  const boot = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: ADMIN_KEY,
    body: { email: adminEmail, password: "AdminPass12345!" }
  });
  assert.equal(boot.status, 201);
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  const adminToken = login.json.token;

  const user = await customer("adminflow");
  const created = await app.api("/api/creative/orders", { method: "POST", token: user.token, body: creativeBody({ serviceKey: "social", tierKey: "social6" }) });
  assert.equal(created.status, 201);
  const orderId = created.json.order.id;

  const list = await app.api("/api/admin/orders", { token: adminToken });
  assert.equal(list.status, 200);
  assert.ok(list.json.orders.some((o) => String(o.id) === String(orderId)));

  const updated = await app.api(`/api/admin/orders/${orderId}`, {
    method: "PATCH",
    token: adminToken,
    body: { status: "قيد التنفيذ 🎨" }
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.order.status, "قيد التنفيذ 🎨");

  const badStatus = await app.api(`/api/admin/orders/${orderId}`, {
    method: "PATCH",
    token: adminToken,
    body: { status: "حالة من تأليفي" }
  });
  assert.equal(badStatus.status, 400);

  const customerView = await app.api("/api/my/orders", { token: user.token });
  const seen = customerView.json.orders.find((o) => String(o.id) === String(orderId));
  assert.equal(seen.status, "قيد التنفيذ 🎨", "العميل يشوف الحالة الجديدة");
});

test("الحملات الإعلانية لسه شغالة زي ما هي (عدم تأثر)", async () => {
  const user = await customer("campaign");
  const res = await app.api("/api/orders", {
    method: "POST",
    token: user.token,
    body: { activityName: "حملة عادية", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.order.status, "في انتظار الدفع 💳");
  assert.equal(Number(res.json.order.fee), 12);
});
