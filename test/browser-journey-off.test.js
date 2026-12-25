/**
 * رحلة العميل لما Meta مقفول ومفيش محفظة مضبوطة:
 * 4 خطوات، مفيش خطوة Meta، وخطوة الدفع مقفولة ومكتوب عليها «هيتفتح قريبًا».
 * وكمان الأرقام المالية بتظهر «—» قبل أول طلب.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";
import { loadPuppeteer, hasChrome, startFrontend, readJourneyDashboard } from "./support/journey-page.js";

const puppeteer = await loadPuppeteer();
const frontend = await startFrontend();
const app = await bootApp({ meta: false, env: { SAWWIQ_EXTRA_ORIGINS: frontend.origin } });

test.after(async () => {
  await app.close();
  frontend.close();
});

test("الرحلة: Meta مقفول ومفيش محفظة → 4 خطوات والدفع مقفول", { skip: !hasChrome() || !puppeteer ? "Chrome/puppeteer مش متاح" : false }, async () => {
  const { info, pageErrors } = await readJourneyDashboard({ app, puppeteer, frontend, label: "metaoff-nowallet" });
  assert.deepEqual(pageErrors, [], "مفيش أخطاء JS في الصفحة");
  assert.equal(info.metaEnabled, false, "Meta لازم يبقى مقفول");
  assert.equal(info.paymentReady, false, "مفيش محفظة مضبوطة");
  assert.equal(info.metaCard, "none", "كارت Meta لازم يبقى مخفي");
  assert.equal(info.steps.length, 4, "لازم 4 خطوات من غير Meta");
  assert.ok(!info.steps.some((s) => s.text.includes("Meta")), "مفيش خطوة Meta");
  assert.equal(info.steps[0].text, "1 تحليل النشاط", "الترقيم يبدأ من 1 من غير Meta");
  assert.equal(info.steps[3].text, "4 تجهيز الحملة ومتابعتها", "آخر خطوة رقم 4");
  const payStep = info.steps.find((s) => s.text.includes("الدفع"));
  assert.ok(payStep, "خطوة الدفع موجودة");
  assert.ok(payStep.text.includes("هيتفتح قريبًا"), "خطوة الدفع بتوضّح إنها لسه مقفولة");
  assert.equal(payStep.onclick, "", "خطوة الدفع مش قابلة للضغط وهي مقفولة");
  assert.equal(info.stats.budget, "—", "ميزانية الإعلان تظهر «—» قبل أول طلب");
  assert.equal(info.stats.fees, "—", "عمولة سَوِّق تظهر «—» قبل أول طلب");
  assert.equal(info.stats.orders, "0", "عدد الحملات صفر بشكل صريح");
});
