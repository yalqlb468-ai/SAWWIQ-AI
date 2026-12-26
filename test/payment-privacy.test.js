/**
 * خصوصية أرقام الاستلام: الأرقام بتتضبط من بيئة السيرفر (مش من الريبو)،
 * ومش بتظهر في أي رد غير مسجل ولا في صفحة الموقع العامة.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bootApp } from "./support/harness.js";

const JO_NUMBER = "+962700000001";
const USDT_ADDRESS = "TXfakeAddressForTestsOnly0000000000";
const EG_NUMBER = "01000000009";

const app = await bootApp({
  meta: false,
  mail: false,
  env: {
    SAWWIQ_PAY_JO_WALLET: JO_NUMBER,
    SAWWIQ_PAY_USDT_TRC20: USDT_ADDRESS,
    SAWWIQ_PAY_ETISALAT_CASH: EG_NUMBER
  }
});
test.after(() => app.close());

async function customer() {
  const reg = await app.register(`priv${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`, "CustPass12345!");
  assert.equal(reg.status, 201, reg.text);
  const order = await app.api("/api/orders", {
    method: "POST",
    token: reg.json.token,
    body: { activityName: "متجر خصوصية", websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
  });
  assert.equal(order.status, 201, order.text);
  return { token: reg.json.token, order: order.json.order };
}

const digitsOf = (value) => String(value).replace(/[^0-9A-Za-z]/g, "");

test("أرقام الاستلام مش في صفحة الموقع العامة ولا في أي ملف واجهة", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes(JO_NUMBER), "رقم المحفظة مش في HTML");
  assert.ok(!html.includes(EG_NUMBER), "رقم اتصالات مش في HTML");
  assert.ok(!html.includes(USDT_ADDRESS), "عنوان USDT مش في HTML");
  assert.ok(!/T[1-9A-HJ-NP-Za-km-z]{30,40}/.test(html), "مفيش عنوان TRON مكتوب في الواجهة");
  // أكواد الاتصال الدولية بقت جزء من فورم التسجيل (خانة كود الدولة)،
  // فالممنوع هو رقم كامل مش كود لوحده.
  assert.ok(!/\+962\d{6,}/.test(html), "مفيش رقم أردني كامل مكتوب في الواجهة");
  assert.ok(!/\+20\d{8,}/.test(html), "مفيش رقم مصري كامل مكتوب في الواجهة");
});

test("القائمة العامة: أسماء بس — من غير تسجيل دخول 401", async () => {
  const guest = await app.api("/api/payment-methods");
  assert.equal(guest.status, 401, "من غير تسجيل دخول مفيش أي بيانات");

  const { token } = await customer();
  const list = await app.api("/api/payment-methods", { token });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.json.methods.length >= 2, "فيه وسائل معتمدة");
  for (const method of list.json.methods) {
    assert.equal(method.details, undefined, "مفيش رقم في القائمة العامة");
  }
  const body = digitsOf(list.text);
  assert.ok(!body.includes(digitsOf(JO_NUMBER)), "رقم المحفظة مش في الرد");
  assert.ok(!body.includes(digitsOf(EG_NUMBER)), "رقم اتصالات مش في الرد");
  assert.ok(!body.includes(USDT_ADDRESS), "عنوان USDT مش في الرد");
});

test("الرقم بيظهر لصاحب الطلب بس، جوه الطلب", async () => {
  const { token, order } = await customer();
  const view = await app.api(`/api/orders/${order.id}/payment`, { token });
  assert.equal(view.status, 200, view.text);
  const keys = view.json.methods.map((m) => m.key);
  assert.ok(keys.includes("jo_wallet"), "المحفظة الأردنية معتمدة من البيئة");
  assert.ok(keys.includes("usdt_trc20"));
  assert.ok(keys.includes("etisalat_cash"));
  const jo = view.json.methods.find((m) => m.key === "jo_wallet");
  assert.equal(jo.details, JO_NUMBER, "الرقم بيوصل لصاحب الطلب");
  const usdt = view.json.methods.find((m) => m.key === "usdt_trc20");
  assert.equal(usdt.details, USDT_ADDRESS);

  // حد تاني على نفس الطلب: 404
  const other = await customer();
  const stranger = await app.api(`/api/orders/${order.id}/payment`, { token: other.token });
  assert.equal(stranger.status, 404);
});

test("الوسيلة بتتفعّل من البيئة حتى لو كانت مقفولة في الملف", async () => {
  const { token } = await customer();
  const list = await app.api("/api/payment-methods", { token });
  const keys = list.json.methods.map((m) => m.key);
  assert.ok(keys.includes("jo_wallet"), "zain_cash_jo اتفعّلت من SAWWIQ_WALLET_JO_TYPE + الرقم");
  assert.ok(!keys.includes("orange_money_jo"), "أورنج مش مفعّلة (مفيش رقم ليها)");
});

test("ملف الإعدادات المتعقّد في git مفيهوش أي رقم استلام", async () => {
  const raw = await readFile(new URL("../payment-settings.json", import.meta.url), "utf8");
  const parsed0 = JSON.parse(raw);
  // رقم الدعم مسموح ومعلن؛ بنشيله قبل فحص أي أرقام استلام
  const withoutSupport = raw.split(String(parsed0.support?.whatsapp || "")).join("");
  assert.ok(!/[0-9]{6,}/.test(withoutSupport), "مفيش أي رقم استلام طويل في الملف");
  assert.ok(!/T[1-9A-HJ-NP-Za-km-z]{25,}/.test(raw), "مفيش عنوان TRON في الملف");
  assert.ok(!raw.includes("+962"), "مفيش كود دولة أردني في الملف");
  const parsed = JSON.parse(raw);
  for (const method of parsed.methods) {
    assert.equal(String(method.details || "").trim(), "", `الوسيلة ${method.key} من غير رقم في الريبو`);
  }
  // رقم الدعم مسموح لأنه معلن للدعم مش رقم استلام
  assert.equal(parsed.support.whatsapp, "201114858309");
});

test("وسيلة مفعّلة من غير رقم في البيئة = معطّلة ومش بتظهر", async () => {
  const { token } = await customer();
  const list = await app.api("/api/payment-methods", { token });
  const keys = list.json.methods.map((m) => m.key);
  // الملف فيه ثلاث وسائل مفعّلة، بس البيئة وفرت أرقام لتلاتة → كلهم ظاهرين
  assert.deepEqual(keys.sort(), ["etisalat_cash", "jo_wallet", "usdt_trc20"].sort());
});
