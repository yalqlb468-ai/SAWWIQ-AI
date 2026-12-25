/**
 * انحدار: خطوة الدفع في «رحلتك مع سَوِّق» لازم تكون صح من أول لحظة بعد تسجيل الدخول،
 * من غير ما العميل يزور صفحة الدفع الأول.
 * (قبل الإصلاح كانت بتقول «الدفع — هيتفتح قريبًا» لحد ما يفتح صفحة الدفع.)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { bootApp } from "./support/harness.js";
import { loadPuppeteer, hasChrome, startFrontend } from "./support/journey-page.js";

const puppeteer = await loadPuppeteer();
const frontend = await startFrontend();
// أرقام وهمية للاختبار فقط — بتخلي وسائل الدفع موجودة
const app = await bootApp({
  meta: false,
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

test("الرحلة بعد دخول حقيقي: «الدفع» من أول لحظة من غير زيارة صفحة الدفع", { skip: !hasChrome() || !puppeteer ? "Chrome/puppeteer مش متاح" : false }, async () => {
  const html = await readFile(path.resolve("index.html"), "utf8");
  const patched = html.replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  assert.ok(patched.includes(app.base), "لازم نستبدل API_BASE");
  frontend.setHtml(patched);

  const email = `journeylogin${Date.now()}@example.com`;
  const password = "CustPass12345!";
  const reg = await app.register(email, password);
  assert.ok(reg.status === 201 || reg.status === 200, "التسجيل لازم ينجح: " + reg.status);

  const browser = await puppeteer.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: "new",
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });
  try {
    const page = await browser.newPage();
    await page.setDefaultTimeout(20000);
    await page.setViewport({ width: 390, height: 844 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("dialog", async (dialog) => { try { await dialog.accept(); } catch { /* تجاهل */ } });

    // زائر جديد: مفيش توكن في التخزين
    await page.goto(`${frontend.origin}/`, { waitUntil: "domcontentloaded" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const anon = await page.evaluate(() => ({
      hasToken: Boolean(localStorage.getItem("sawwiq_token")),
      steps: [...document.querySelectorAll("#journeySteps .journey-step")].map((el) => el.innerText.replace(/\s+/g, " ").trim())
    }));
    assert.equal(anon.hasToken, false, "الزائر مفيش معاه توكن");
    assert.equal(anon.steps.length, 4, "الزائر بيشوف 4 خطوات (Meta مقفولة)");
    assert.deepEqual(pageErrors, [], "مفيش أخطاء JS قبل الدخول");

    // دخول من الواجهة نفسها
    await page.evaluate(() => openAuthModal("login"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.type("#authEmailInput", email);
    await page.type("#authPasswordInput", password);
    await page.click("#authSubmit");
    await new Promise((resolve) => setTimeout(resolve, 2500));

    const afterLogin = await page.evaluate(() => ({
      hasToken: Boolean(localStorage.getItem("sawwiq_token")),
      steps: [...document.querySelectorAll("#journeySteps .journey-step")].map((el) => ({
        text: el.innerText.replace(/\s+/g, " ").trim(),
        onclick: el.getAttribute("onclick") || ""
      }))
    }));
    assert.equal(afterLogin.hasToken, true, "الدخول لازم ينجح");
    const pay = afterLogin.steps.find((step) => step.text.includes("الدفع"));
    assert.ok(pay, "خطوة الدفع موجودة");
    assert.equal(pay.text, "3 الدفع", "خطوة الدفع لازم تكون «الدفع» مش «هيتفتح قريبًا»");
    assert.ok(pay.onclick.includes("navigate('payments')"), "خطوة الدفع قابلة للضغط");

    // صفحة الدفع نفسها لسه شغالة
    await page.evaluate(() => navigate("payments"));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const methods = await page.evaluate(() => document.getElementById("paymentMethodsList")?.innerText.replace(/\s+/g, " ") || "");
    assert.ok(methods.includes("محفظة أردنية"), "صفحة الدفع بتعرض المحفظة الأردنية");
    assert.ok(methods.includes("USDT"), "صفحة الدفع بتعرض USDT");
    assert.deepEqual(pageErrors, [], "مفيش أخطاء JS بعد الدخول");
  } finally {
    await browser.close();
  }
});
