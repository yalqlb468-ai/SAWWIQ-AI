/**
 * إدارة الأسعار من لوحة الإدارة: أدمن بس، تحقق من السعر، والكتالوج العام
 * بيتحدّث فورًا. التعديلات بتتخزن في ملف، فمفيش migration.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootApp } from "./support/harness.js";

const dataDir = await mkdtemp(path.join(tmpdir(), "sawwiq-catalog-"));
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_DATA_DIR: dataDir } });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;

let adminSession = null;
async function adminToken() {
  if (adminSession) return adminSession;
  const email = unique("svcadmin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  adminSession = login.json.token;
  return adminSession;
}

async function customerToken() {
  const email = unique("svccustomer");
  await app.register(email, "CustPass12345!");
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  return login.json.token;
}

const priceOf = (services, serviceKey, tierKey) =>
  services.find((s) => s.key === serviceKey).tiers.find((t) => t.key === tierKey).price;

test("العميل العادي ما يقدرش يقرأ ولا يعدل الأسعار", async () => {
  const token = await customerToken();
  const read = await app.api("/api/admin/services", { token });
  assert.ok([401, 403].includes(read.status), `مرفوض: ${read.status}`);
  const write = await app.api("/api/admin/services", { method: "PUT", token, body: { tiers: [{ serviceKey: "video", tierKey: "video15", price: 30 }] } });
  assert.ok([401, 403].includes(write.status), `مرفوض: ${write.status}`);
});

test("الأدمن يشوف الأسعار الحالية", async () => {
  const token = await adminToken();
  const res = await app.api("/api/admin/services", { token });
  assert.equal(res.status, 200, res.text);
  assert.equal(priceOf(res.json.services, "video", "video15"), 25);
});

test("تعديل السعر بيظهر فورًا في الكتالوج العام", async () => {
  const token = await adminToken();
  const put = await app.api("/api/admin/services", {
    method: "PUT",
    token,
    body: { tiers: [{ serviceKey: "video", tierKey: "video15", price: 30, delivery: "2-3 أيام عمل" }] }
  });
  assert.equal(put.status, 200, put.text);
  assert.equal(priceOf(put.json.services, "video", "video15"), 30);

  const publicCatalog = await app.api("/api/creative/services");
  assert.equal(publicCatalog.status, 200);
  assert.equal(priceOf(publicCatalog.json.services, "video", "video15"), 30, "العميل بيشوف السعر الجديد");
  assert.equal(priceOf(publicCatalog.json.services, "video", "video30"), 45, "الباقي زي ما هو");
});

test("سعر غلط أو فئة مش موجودة بيترفضوا", async () => {
  const token = await adminToken();
  for (const price of [0, -5, 20000, "abc"]) {
    const res = await app.api("/api/admin/services", { method: "PUT", token, body: { tiers: [{ serviceKey: "video", tierKey: "video30", price }] } });
    assert.equal(res.status, 400, `السعر ${price} لازم يترفض: ${res.text}`);
  }
  const unknown = await app.api("/api/admin/services", { method: "PUT", token, body: { tiers: [{ serviceKey: "nope", tierKey: "nope", price: 10 }] } });
  assert.equal(unknown.status, 400, unknown.text);
});

test("الطلب الجديد بيسجل السعر المعدّل مش القديم", async () => {
  const token = await customerToken();
  const order = await app.api("/api/creative/orders", {
    method: "POST",
    token,
    body: { serviceKey: "video", tierKey: "video15", brandName: "متجر السعر", brief: "فيديو قصير لمتجر عطور يوضح المنتج وسرعة التوصيل.", country: "ليبيا" }
  });
  assert.equal(order.status, 201, order.text);
  assert.equal(order.json.order.budget, 30, `السعر المسجل: ${order.json.order.budget}`);
});

test("قائمة العملاء: أدمن بس، وفيها الحسابات وطلباتها", async () => {
  const customer = await customerToken();
  const denied = await app.api("/api/admin/customers", { token: customer });
  assert.ok([401, 403].includes(denied.status), `مرفوض: ${denied.status}`);

  const admin = await adminToken();
  const res = await app.api("/api/admin/customers", { token: admin });
  assert.equal(res.status, 200, res.text);
  assert.ok(Array.isArray(res.json.customers), "قائمة");
  assert.ok(res.json.customers.length >= 1, "في حسابات");
  const withOrders = res.json.customers.find((c) => c.orders > 0);
  assert.ok(withOrders, "في عميل عنده طلب");
  assert.ok(withOrders.creativeOrders >= 1, "الطلب الإبداعي محسوب");
});
