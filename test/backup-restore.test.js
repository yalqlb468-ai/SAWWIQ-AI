/**
 * تدريب استرجاع محلي: تصدير بيانات الطلبات من المحاكي، مسحها، إعادة تحميلها،
 * والتأكد إن التطبيق بيقرأ نفس البيانات. مفيش أي اتصال بقاعدة إنتاج.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const SB = () => ({
  "Content-Type": "application/json",
  apikey: "test-secret-key",
  Authorization: "Bearer test-secret-key",
  Prefer: "return=representation"
});

async function sb(method, path, body) {
  const response = await fetch(`${app.supabase.url}/rest/v1/${path}`, {
    method,
    headers: SB(),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

test("تصدير ← مسح ← استرجاع: نفس الطلبات بنفس الأرقام والحالات", async () => {
  const email = `restore${Date.now()}@example.com`;
  const reg = await app.register(email, "CustPass12345!");
  assert.equal(reg.status, 201, reg.text);
  const token = reg.json.token;

  for (const name of ["متجر أ", "متجر ب"]) {
    const order = await app.api("/api/orders", {
      method: "POST",
      token,
      body: { activityName: name, websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
    });
    assert.equal(order.status, 201, order.text);
  }

  const before = await app.api("/api/my/orders", { token });
  const beforeRows = before.json.orders.map((o) => ({ id: o.id, status: o.status, fee: o.fee }));
  assert.equal(beforeRows.length, 2);

  // 1) التصدير
  const exported = await sb("GET", "orders?select=*");
  assert.equal(exported.status, 200);
  assert.equal(exported.json.length, 2, "النسخة فيها الطلبين");

  // 2) المسح (تمثيل قاعدة فاضية قبل الاسترجاع)
  const wiped = await sb("DELETE", "orders?order_code=neq.__none__");
  assert.ok([200, 204].includes(wiped.status), `wipe ${wiped.status}`);
  const empty = await app.api("/api/my/orders", { token });
  assert.equal(empty.json.orders.length, 0, "القاعدة فاضية بعد المسح");

  // 3) الاسترجاع
  const restored = await sb("POST", "orders", exported.json);
  assert.ok([200, 201].includes(restored.status), `restore ${restored.status}`);

  const after = await app.api("/api/my/orders", { token });
  const afterRows = after.json.orders.map((o) => ({ id: o.id, status: o.status, fee: o.fee }));
  assert.deepEqual(afterRows, beforeRows, "نفس الأرقام والحالات والأرقام المالية بعد الاسترجاع");
});

test("النسخة بتحافظ على حالة الدفع JSON ومرجع التحويل", async () => {
  const email = `restorepay${Date.now()}@example.com`;
  const reg = await app.register(email, "CustPass12345!");
  const token = reg.json.token;
  const order = await app.api("/api/orders", {
    method: "POST",
    token,
    body: { activityName: "متجر دفع", websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
  });
  assert.equal(order.status, 201, order.text);
  const code = order.json.order.id;

  const state = { v: 1, status: "pending_review", method: "etisalat_cash", amount: 15, reference: "TRX-BACKUP-9" };
  const patched = await sb("PATCH", `orders?order_code=eq.${encodeURIComponent(code)}`, { payment_method: JSON.stringify(state) });
  assert.equal(patched.status, 200);

  const exported = await sb("GET", `orders?order_code=eq.${encodeURIComponent(code)}&select=*`);
  const saved = JSON.parse(exported.json[0].payment_method);
  assert.equal(saved.reference, "TRX-BACKUP-9", "المرجع محفوظ في النسخة");
  assert.equal(saved.status, "pending_review");

  const view = await app.api(`/api/orders/${code}/payment`, { token });
  assert.equal(view.json.reference, "TRX-BACKUP-9", "التطبيق بيقرأ المرجع من القاعدة");
  assert.equal(view.json.status, "pending_review");
});
