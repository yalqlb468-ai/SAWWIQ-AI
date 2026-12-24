/**
 * التعديل الواحد على الطلبات الإبداعية:
 * طلب تعديل واحد بس لكل طلب، بيتقفل تلقائيًا أول ما النسخة الجديدة تتنزّل،
 * وعميل تاني ما يقدرش يطلب تعديل على طلب مش بتاعه.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;
const MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
  Buffer.alloc(2048, 0x21)
]);

let adminSession = null;
async function adminToken() {
  if (adminSession) return adminSession;
  const email = unique("revadmin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  adminSession = login.json.token;
  return adminSession;
}

async function session(tag) {
  const email = unique(tag);
  const reg = await app.register(email, "CustPass12345!");
  assert.equal(reg.status, 201, reg.text);
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  assert.equal(login.status, 200);
  return login.json.token;
}

async function creativeOrder(token, brand = "متجر التعديل") {
  const order = await app.api("/api/creative/orders", {
    method: "POST",
    token,
    body: {
      serviceKey: "video",
      tierKey: "video15",
      brandName: brand,
      brief: "فيديو قصير لمتجر عطور في طرابلس يوضح المنتج وسرعة التوصيل.",
      country: "ليبيا"
    }
  });
  assert.equal(order.status, 201, order.text);
  return order.json.order.id;
}

function upload(token, orderId, name = "النسخة-الأولى.mp4") {
  return app.api(`/api/admin/orders/${orderId}/deliverables`, {
    method: "POST",
    token,
    raw: MP4,
    headers: { "Content-Type": "video/mp4", "x-file-name": encodeURIComponent(name) }
  });
}

const list = (token, orderId) => app.api(`/api/orders/${orderId}/deliverables`, { token });
const requestRevision = (token, orderId, notes) =>
  app.api(`/api/orders/${orderId}/revision`, { method: "POST", token, body: { notes } });

test("من غير نسخة جاهزة مفيش تعديل", async () => {
  const token = await session("revnone");
  const orderId = await creativeOrder(token);
  const res = await requestRevision(token, orderId, "عايز العنوان أكبر شوية والنص أوضح");
  assert.equal(res.status, 409, res.text);
  assert.match(res.json.error, /نسخة/);
});

test("طلب تعديل واحد: يتسجل، يمنع التاني، ويتقفل بالنسخة الجديدة", async () => {
  const admin = await adminToken();
  const token = await session("revone");
  const orderId = await creativeOrder(token);

  const first = await upload(admin, orderId);
  assert.equal(first.status, 201, first.text);

  const before = await list(token, orderId);
  assert.equal(before.json.revision.used, false);
  assert.equal(before.json.revision.available, true);

  const asked = await requestRevision(token, orderId, "عايز العنوان أكبر والنص العربي أوضح شوية");
  assert.equal(asked.status, 201, asked.text);
  assert.equal(asked.json.revision.status, "requested");

  const afterAsk = await list(token, orderId);
  assert.equal(afterAsk.json.revision.used, true);
  assert.equal(afterAsk.json.revision.status, "requested");

  const second = await requestRevision(token, orderId, "وكمان غيّر اللون الأخضر لتاني");
  assert.equal(second.status, 409, second.text);

  // الأدمن بينزّل النسخة المعدّلة → التعديل بيتقفل لوحده
  const fixed = await upload(admin, orderId, "النسخة-المعدلة.mp4");
  assert.equal(fixed.status, 201, fixed.text);

  const afterFix = await list(token, orderId);
  assert.equal(afterFix.json.files.length, 2, "النسختين موجودين للعميل");
  assert.equal(afterFix.json.revision.status, "done");
  assert.ok(afterFix.json.revision.doneAt);

  const third = await requestRevision(token, orderId, "عايز تعديل تاني بعد التعديل الأول");
  assert.equal(third.status, 409, third.text);
  assert.match(third.json.error, /تعديل واحد/);
});

test("عميل تاني ما يقدرش يطلب تعديل على طلب مش بتاعه", async () => {
  const admin = await adminToken();
  const owner = await session("revowner");
  const stranger = await session("revstranger");
  const orderId = await creativeOrder(owner);
  await upload(admin, orderId);

  const res = await requestRevision(stranger, orderId, "عايز أعدل حاجة في الطلب ده");
  assert.equal(res.status, 404, res.text);
});

test("طلب حملة عادي (مش إبداعي) ما بياخدش تعديل", async () => {
  const token = await session("revcampaign");
  const order = await app.api("/api/orders", {
    method: "POST",
    token,
    body: { activityName: "حملة عادية", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  assert.equal(order.status, 201, order.text);
  const res = await requestRevision(token, order.json.order.id, "عايز أعدل الفيديو بتاع الحملة");
  assert.equal(res.status, 400, res.text);
});

test("الملاحظات لازم تكون واضحة: قصيرة جدًا أو طويلة جدًا بترجع 400", async () => {
  const admin = await adminToken();
  const token = await session("revnotes");
  const orderId = await creativeOrder(token);
  await upload(admin, orderId);

  const short = await requestRevision(token, orderId, "عدل");
  assert.equal(short.status, 400, short.text);

  const long = await requestRevision(token, orderId, "ا".repeat(601));
  assert.equal(long.status, 400, long.text);

  const ok = await requestRevision(token, orderId, "النص العربي محتاج يكون أكبر وأوضح في المشهد التاني");
  assert.equal(ok.status, 201, ok.text);
});
