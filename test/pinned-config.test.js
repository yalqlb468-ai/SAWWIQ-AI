/**
 * تثبيت الأسعار ووسائل الدفع في النسخة (الريبو) — القيم دي هي المعتمدة،
 * وتعديلات لوحة الإدارة مؤقتة ومش بتعيش بعد restart على الخطة المجانية.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

test("الأسعار المعتمدة: 15ث=30$ و30ث=45$ و60ث مخفية ومش قابلة للطلب", async () => {
  const catalog = await app.api("/api/creative/services");
  assert.equal(catalog.status, 200, catalog.text);
  const video = catalog.json.services.find((s) => s.key === "video");
  const byKey = Object.fromEntries(video.tiers.map((t) => [t.key, t.price]));
  assert.equal(byKey.video15, 30);
  assert.equal(byKey.video30, 45);
  assert.equal(byKey.video60, undefined, "باقة 60 ثانية مش معروضة للشراء");

  const reg = await app.register(`pinned${Date.now()}@example.com`, "CustPass12345!");
  const hidden = await app.api("/api/creative/orders", {
    method: "POST",
    token: reg.json.token,
    body: { serviceKey: "video", tierKey: "video60", brandName: "متجر", brief: "وصف طويل كفاية للطلب عشان يعدي التحقق المطلوب.", country: "ليبيا" }
  });
  assert.equal(hidden.status, 400, "الطلب المباشر لباقة 60 ثانية بيترفض");
});

test("وسائل الدفع النهائية مثبتة في ملف الإعدادات اللي بيتنشر", async () => {
  const raw = await readFile(new URL("../payment-settings.json", import.meta.url), "utf8");
  const settings = JSON.parse(raw);
  const byKey = Object.fromEntries(settings.methods.map((m) => [m.key, m]));

  assert.equal(byKey.etisalat_cash.enabled, true, "اتصالات كاش مفعّلة");
  assert.equal(byKey.etisalat_cash.details, "", "ومن غير رقم لحد ما يوصل");
  assert.equal(byKey.jo_wallet.enabled, true);
  assert.equal(byKey.usdt_trc20.enabled, true, "USDT مفعّلة كوسيلة (والرقم يتحدد من الإعدادات)");
  assert.equal(byKey.usdt_trc20.details, "", "ومفيش عنوان في الريبو");
  assert.equal(byKey.vodafone_cash, undefined, "فودافون مش في القايمة");
  assert.equal(settings.support.whatsapp, "201114858309");

  // والقايمة اللي في الكود مطابقة
  const adminEmail = `pinnedadmin${Date.now()}@example.com`;
  const admin = await app.api("/api/admin/bootstrap", {
    method: "POST",
    adminKey: "test-admin-key-1234567890",
    body: { email: adminEmail, password: "AdminPass12345!" }
  });
  assert.ok([200, 201].includes(admin.status), admin.text);
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: "AdminPass12345!" } });
  assert.equal(login.status, 200, login.text);
  const settingsApi = await app.api("/api/admin/payment-settings", { token: login.json.token });
  assert.deepEqual(settingsApi.json.types.map((t) => t.key), ["etisalat_cash", "jo_wallet", "usdt_trc20"]);
  assert.deepEqual(settingsApi.json.soon.map((s) => s.key), ["bank_transfer", "card_payment"]);
});

test("وعود كارت الفيديو مطابقة للي بيتسلم فعلًا — مفيش تعليق صوتي ولا مشاهد AI", async () => {
  const catalog = await app.api("/api/creative/services");
  assert.equal(catalog.status, 200, catalog.text);
  const video = catalog.json.services.find((s) => s.key === "video");
  const allText = [video.name, video.tagline, video.description, ...(video.includes || [])].join(" | ");

  assert.ok(!/تعليق صوتي|صوت عربي|TTS/i.test(allText), "مفيش وعد بتعليق صوتي");
  assert.ok(!/ذكاء اصطناعي|AI|مولّدة|نولّد/i.test(allText), "مفيش وعد بمشاهد مولّدة بالAI");
  assert.ok(!/نسخت|نسخ تجربة|أفقي|16:9|1:1/i.test(allText), "مفيش وعد بنسخ متعددة أو مقاسات تانية");

  assert.deepEqual(video.includes, [
    "نص إعلاني على الشاشة",
    "مونتاج وانتقالات",
    "مؤثرات صوتية",
    "ملف MP4 عمودي 1080×1920"
  ]);
  assert.ok(/1080×1920/.test(video.tagline), "المقاس الحقيقي مذكور");
});
