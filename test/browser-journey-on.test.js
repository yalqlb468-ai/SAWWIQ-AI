/**
 * رحلة العميل لما Meta مفتوح وفيه محفظة مضبوطة:
 * 5 خطوات، خطوة Meta أول خطوة ورقم 1، والدفع خطوة 4 وشغّال.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";
import { loadPuppeteer, hasChrome, startFrontend, readJourneyDashboard } from "./support/journey-page.js";

const puppeteer = await loadPuppeteer();
const frontend = await startFrontend();
// أرقام وهمية للاختبار فقط
const app = await bootApp({
  meta: true,
  env: {
    SAWWIQ_EXTRA_ORIGINS: frontend.origin,
    SAWWIQ_PAY_JO_WALLET: "+962700000001",
    SAWWIQ_PAY_USDT_TRC20: "TXfakeAddressForTestsOnly0000000000"
  }
});

test.after(async () => {
  await app.close();
  frontend.close();
});

test("الرحلة: Meta مفتوح ومحفظة مضبوطة → 5 خطوات والدفع شغّال", { skip: !hasChrome() || !puppeteer ? "Chrome/puppeteer مش متاح" : false }, async () => {
  const { info, pageErrors } = await readJourneyDashboard({ app, puppeteer, frontend, label: "metaon-wallet" });
  assert.deepEqual(pageErrors, [], "مفيش أخطاء JS في الصفحة");
  assert.equal(info.metaEnabled, true, "Meta لازم يبقى مفتوح");
  assert.equal(info.paymentReady, true, "فيه محفظة مضبوطة");
  assert.equal(info.metaCard, "block", "كارت Meta لازم يظهر");
  assert.equal(info.steps.length, 5, "لازم 5 خطوات مع Meta");
  assert.equal(info.steps[0].text, "1 ربط حساب Meta", "خطوة Meta أول خطوة ورقم 1");
  const payStep = info.steps.find((s) => s.text.includes("الدفع"));
  assert.equal(payStep.text, "4 الدفع", "الدفع بقى خطوة 4 من غير وصف إضافي");
  assert.ok(payStep.onclick.includes("navigate('payments')"), "خطوة الدفع بتفتح صفحة الدفع");
  assert.equal(info.stats.budget, "—", "ميزانية الإعلان تظهر «—» قبل أول طلب");
});
