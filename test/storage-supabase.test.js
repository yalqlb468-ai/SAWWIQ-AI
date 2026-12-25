/**
 * تخزين الملفات على Supabase Storage (bucket) بدل قرص السيرفر.
 * الاختبارات بتشتغل على محاكي Storage محلي — مفيش أي اتصال بـSupabase حقيقي.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bootApp } from "./support/harness.js";

const app = await bootApp({
  meta: false,
  mail: false,
  env: { SAWWIQ_DELIVERABLES_DRIVER: "supabase" }
});
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

const MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
  Buffer.alloc(4096, 0x21)
]);
const BIG = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]), Buffer.alloc(6 * 1024 * 1024, 0x44)]);

let adminSession = null;
async function adminToken() {
  if (adminSession) return adminSession;
  const email = unique("stadmin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  adminSession = login.json.token;
  return adminSession;
}

async function customerWithOrder(tag) {
  const email = unique(tag);
  const reg = await app.register(email, "CustPass12345!");
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  const order = await app.api("/api/creative/orders", {
    method: "POST",
    token: login.json.token,
    body: { serviceKey: "video", tierKey: "video15", brandName: "متجر التخزين", brief: "فيديو قصير لمتجر عطور يوضح المنتج وسرعة التوصيل.", country: "ليبيا" }
  });
  assert.equal(order.status, 201, order.text);
  return { token: login.json.token, orderId: order.json.order.id };
}

const upload = (token, orderId, buffer, name) =>
  app.api(`/api/admin/orders/${orderId}/deliverables`, {
    method: "POST",
    token,
    raw: buffer,
    headers: { "Content-Type": "video/mp4", "x-file-name": encodeURIComponent(name) }
  });

const list = (token, orderId) => app.api(`/api/orders/${orderId}/deliverables`, { token });

async function download(url) {
  const response = await fetch(app.base + url);
  return { status: response.status, buffer: Buffer.from(await response.arrayBuffer()) };
}

test("الملف بيتخزن على الـbucket مش على القرص، والعميل بيحمّله بنفس البايتات", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("stbasic");

  const up = await upload(admin, customer.orderId, MP4, "فيديو التخزين.mp4");
  assert.equal(up.status, 201, up.text);
  assert.equal(up.json.file.sha256, sha(MP4));

  const listed = await list(customer.token, customer.orderId);
  assert.equal(listed.status, 200);
  assert.equal(listed.json.files.length, 1);

  const got = await download(listed.json.files[0].downloadUrl);
  assert.equal(got.status, 200);
  assert.equal(sha(got.buffer), sha(MP4), "البايتات زي ما هي");
});

test("الحذف بيشيل الملف من الـbucket", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("stdel");
  const up = await upload(admin, customer.orderId, MP4, "للحذف.mp4");
  assert.equal(up.status, 201);

  const removed = await app.api(`/api/admin/orders/${customer.orderId}/deliverables/${up.json.file.id}`, { method: "DELETE", token: admin });
  assert.equal(removed.status, 200);

  const listed = await list(customer.token, customer.orderId);
  assert.equal(listed.json.files.length, 0);
});

test("ملف كبير (6 ميجا) بيتخزن ويتحمّل صح", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("stbig");
  const up = await upload(admin, customer.orderId, BIG, "كبير.mp4");
  assert.equal(up.status, 201, up.text);

  const listed = await list(customer.token, customer.orderId);
  const got = await download(listed.json.files[0].downloadUrl);
  assert.equal(got.status, 200);
  assert.equal(got.buffer.length, BIG.length);
  assert.equal(sha(got.buffer), sha(BIG));
});

test("طلبين مختلفين: ملفات كل طلب منفصلة", async () => {
  const admin = await adminToken();
  const one = await customerWithOrder("stiso1");
  const two = await customerWithOrder("stiso2");
  await upload(admin, one.orderId, MP4, "طلب-واحد.mp4");
  await upload(admin, two.orderId, BIG, "طلب-اتنين.mp4");

  const first = await list(one.token, one.orderId);
  const second = await list(two.token, two.orderId);
  assert.equal(first.json.files.length, 1);
  assert.equal(second.json.files.length, 1);
  assert.equal(first.json.files[0].size, MP4.length);
  assert.equal(second.json.files[0].size, BIG.length);
});

test("الأسعار بتفضل بعد إعادة تشغيل السيرفر (نفس المخزن)", async () => {
  const { createMockSupabase } = await import("./support/mock-supabase.js");
  const shared = await createMockSupabase();
  const env = {
    SUPABASE_URL: shared.url,
    SUPABASE_DATA_KEY: "test-key",
    SAWWIQ_DELIVERABLES_DRIVER: "supabase"
  };
  const first = await bootApp({ meta: false, mail: false, env });
  const adminEmail = unique("persist");
  await first.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email: adminEmail, password: "AdminPass12345!" } });
  const login = await first.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: "AdminPass12345!" } });
  const saved = await first.api("/api/admin/services", {
    method: "PUT",
    token: login.json.token,
    body: { tiers: [{ serviceKey: "video", tierKey: "video15", price: 30 }] }
  });
  assert.equal(saved.status, 200, saved.text);
  await first.close();

  // "إعادة تشغيل": تطبيق جديد على نفس المخزن
  const second = await bootApp({ meta: false, mail: false, env });
  const catalog = await second.api("/api/creative/services");
  const price = catalog.json.services.find((s) => s.key === "video").tiers.find((t) => t.key === "video15").price;
  assert.equal(price, 30, "السعر فضل بعد إعادة التشغيل");
  await second.close();
  await shared.close();
});
