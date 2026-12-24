/**
 * إصلاحات التجربة الشاملة: تأكيد الدفع على السيرفر، قائمة طرق الدفع، ورسالة صيغة البريد.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;

async function customer(tag) {
  const email = unique(tag);
  const res = await app.register(email, "CustPass12345!");
  assert.equal(res.status, 201);
  return { email, token: res.json.token };
}

async function campaignOrder(token, over = {}) {
  const res = await app.api("/api/orders", {
    method: "POST",
    token,
    body: { activityName: "حملة اختبار", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter", ...over }
  });
  assert.equal(res.status, 201, res.text);
  return res.json.order;
}

test("تأكيد الدفع بيتحفظ على السيرفر مش في المتصفح", async () => {
  const user = await customer("pay");
  const order = await campaignOrder(user.token);

  const res = await app.api(`/api/orders/${order.id}`, {
    method: "PATCH",
    token: user.token,
    body: { paymentMethod: "Binance Pay", confirmPayment: true }
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.order.status, "في انتظار تأكيد التحويل عبر الواتساب 📞");
  assert.equal(res.json.order.payment, "Binance Pay");

  const mine = await app.api("/api/my/orders", { token: user.token });
  const stored = mine.json.orders.find((o) => String(o.id) === String(order.id));
  assert.equal(stored.status, "في انتظار تأكيد التحويل عبر الواتساب 📞", "الحالة محفوظة على السيرفر");
});

test("تأكيد الدفع من غير طريقة دفع: 400", async () => {
  const user = await customer("nopay");
  const order = await campaignOrder(user.token);
  const res = await app.api(`/api/orders/${order.id}`, {
    method: "PATCH",
    token: user.token,
    body: { confirmPayment: true }
  });
  assert.equal(res.status, 400);
});

test("طريقة دفع من برّه القائمة: 400 ومفيش حفظ", async () => {
  const user = await customer("badmethod");
  const order = await campaignOrder(user.token);
  const res = await app.api(`/api/orders/${order.id}`, {
    method: "PATCH",
    token: user.token,
    body: { paymentMethod: "بيتكوين مجاني" }
  });
  assert.equal(res.status, 400);
  const mine = await app.api("/api/my/orders", { token: user.token });
  const stored = mine.json.orders.find((o) => String(o.id) === String(order.id));
  assert.equal(stored.payment, null, "مفيش طريقة دفع اتخزنت");
});

test("تأكيد الدفع على طلب حد تاني: 404", async () => {
  const owner = await customer("owner");
  const other = await customer("other");
  const order = await campaignOrder(owner.token);
  const res = await app.api(`/api/orders/${order.id}`, {
    method: "PATCH",
    token: other.token,
    body: { paymentMethod: "Binance Pay", confirmPayment: true }
  });
  assert.equal(res.status, 404);
});

test("تأكيد الدفع على طلب خدمة إبداعية: 400", async () => {
  const user = await customer("crepay");
  const created = await app.api("/api/creative/orders", {
    method: "POST",
    token: user.token,
    body: {
      serviceKey: "video",
      tierKey: "video15",
      brandName: "متجر",
      brief: "محتاج فيديو قصير يوضح المنتج والجمهور المستهدف في ليبيا.",
      country: "ليبيا"
    }
  });
  assert.equal(created.status, 201);
  const res = await app.api(`/api/orders/${created.json.order.id}`, {
    method: "PATCH",
    token: user.token,
    body: { confirmPayment: true }
  });
  assert.equal(res.status, 400);
});

test("تأكيد الدفع مرتين: مفيش تكرار ولا ضرر", async () => {
  const user = await customer("twice");
  const order = await campaignOrder(user.token);
  const first = await app.api(`/api/orders/${order.id}`, {
    method: "PATCH",
    token: user.token,
    body: { paymentMethod: "USDT TRC20", confirmPayment: true }
  });
  assert.equal(first.status, 200);
  const second = await app.api(`/api/orders/${order.id}`, {
    method: "PATCH",
    token: user.token,
    body: { confirmPayment: true }
  });
  assert.equal(second.status, 200);
  assert.equal(second.json.order.status, "في انتظار تأكيد التحويل عبر الواتساب 📞");
});

test("بريد بصيغة غلط: رسالة واضحة مش (أدخل البريد وكلمة المرور)", async () => {
  const res = await app.api("/api/auth/login", { method: "POST", body: { email: "not-an-email", password: "x" } });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, "صيغة البريد الإلكتروني غير صحيحة.");
});

test("بريد فاضي فعلاً: الرسالة الأصلية", async () => {
  const res = await app.api("/api/auth/login", { method: "POST", body: { email: "", password: "" } });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, "أدخل البريد وكلمة المرور.");
});
