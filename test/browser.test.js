/**
 * اختبار متصفح حقيقي (Chrome) على مقاس موبايل 390×844.
 * بيتأكد من: التسجيل من الواجهة، إنشاء طلب، لوحة العميل، مفيش تمرير أفقي،
 * ومفيش حقن HTML (XSS) من بيانات الطلب.
 *
 * التشغيل: node --test test/browser.test.js
 * لو مفيش Chrome: الاختبار بيتخطى نفسه ويقول "not run" بصراحة.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { bootApp, ALLOWED_ORIGIN } from "./support/harness.js";

const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR || "/downloads/sawwiq-e2e";
const hasChrome = existsSync(CHROME);

let puppeteer = null;
if (hasChrome) {
  try { puppeteer = (await import("puppeteer-core")).default; } catch { puppeteer = null; }
}

// سيرفر الواجهة الأول (بورت حر) عشان نعرف الأصل قبل تشغيل الـAPI
let currentHtml = "<!doctype html><title>loading</title>";
const feServer = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(currentHtml);
});
feServer.listen(0, "127.0.0.1");
await once(feServer, "listening");
const FE_PORT = feServer.address().port;
const FE_ORIGIN = `http://127.0.0.1:${FE_PORT}`;

const app = await bootApp({ meta: false, env: { SAWWIQ_EXTRA_ORIGINS: FE_ORIGIN } });
test.after(async () => {
  await app.close();
  feServer.close();
});

// نسخة من index.html بعنوان API محلي (تعديل في نسخة في الذاكرة فقط، مش في الريبو)
async function serveFrontend() {
  const html = await readFile(path.resolve("index.html"), "utf8");
  const patched = html.replace(
    /const API_BASE = "[^"]*";/,
    `const API_BASE = "${app.base}";`
  );
  assert.ok(patched.includes(app.base), "لازم نستبدل API_BASE");
  currentHtml = patched;
}

const skip = !hasChrome || !puppeteer;

test("اختبار متصفح: تسجيل من الواجهة + طلب + لوحة عميل + 390px", { skip: skip ? "Chrome/puppeteer مش متاح" : false }, async () => {
  await serveFrontend();
  await mkdir(SHOTS, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });

  try {
    const page = await browser.newPage();
    await page.setDefaultTimeout(15000);
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

    const pageErrors = [];
    const dialogs = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    // أي alert/prompt لازم يتقفل، وإلا الصفحة بتتعلّق
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      try { await dialog.accept(); } catch { /* تجاهل */ }
    });

    const email = `browser${Date.now()}@example.com`;
    const password = "TestPass123";

    await page.goto(`${FE_ORIGIN}/`, { waitUntil: "domcontentloaded" });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await page.screenshot({ path: `${SHOTS}/01-home.png` });

    // تسجيل حساب من الواجهة
    await page.click("#authButton");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.type("#authNameInput", "عميل تجريبي");
    await page.type("#authEmailInput", email);
    await page.type("#authPhoneInput", "0910000000");
    await page.select("#authCountryInput", "ليبيا");
    await page.type("#authPasswordInput", password);
    await page.type("#authPassword2Input", password);
    await page.click("#authSubmit");
    await new Promise((resolve) => setTimeout(resolve, 2500));

    const afterRegister = await page.evaluate(() => ({
      authButton: document.getElementById("authButton")?.innerText || "",
      hasToken: Boolean(localStorage.getItem("sawwiq_token"))
    }));
    assert.equal(afterRegister.hasToken, true, "لازم توكن جلسة بعد التسجيل");

    // بطاقة تأكيد البريد لازم تظهر لحساب جديد
    const verifyVisible = await page.$eval("#verifyCard", (el) => getComputedStyle(el).display !== "none");
    assert.equal(verifyVisible, true, "بطاقة تأكيد البريد لازم تظهر");

    await page.click("#verifySendButton");
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const mailCode = String(app.mail.messages.at(-1).text).match(/(\d{6})/)?.[1];
    assert.ok(mailCode, "لازم كود في البريد");
    await page.type("#verifyCodeInput", mailCode);
    await page.click("#verifyForm button");
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const verifyHidden = await page.$eval("#verifyCard", (el) => getComputedStyle(el).display === "none");
    assert.equal(verifyHidden, true, "البطاقة بتختفي بعد التأكيد");

    // إنشاء طلب من الواجهة
    await page.evaluate(() => navigate("campaign"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.type("#aiCampName", "متجر تجريبي");
    await page.type("#aiCampUrl", "https://example.com");
    await page.type("#aiCampBudget", "100");
    await page.select("#aiCampCountry", "ليبيا");
    await page.select("#aiCampPackage", "growth");
    await page.evaluate(() => updateCampaignCost());
    await new Promise((resolve) => setTimeout(resolve, 400));
    const costText = await page.$eval("#campaignCost", (el) => el.innerText.replace(/\s+/g, " ").trim());
    await page.click("#campaign button[onclick='launchAICampaign()']");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const payment = await page.$$(".payment");
    const paymentBox = payment.length ? await payment[0].boundingBox() : null;
    if (paymentBox) {
      await payment[0].click();
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    await page.screenshot({ path: `${SHOTS}/02-campaign.png`, fullPage: true });

    // لوحة العميل
    await page.evaluate(() => navigate("dashboard"));
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await page.screenshot({ path: `${SHOTS}/03-dashboard.png`, fullPage: true });

    const dashboard = await page.evaluate(() => ({
      rows: document.getElementById("ordersTable")?.innerText.replace(/\s+/g, " ").slice(0, 300) || "",
      hasTotalElement: Boolean(document.getElementById("statTotal")),
      bodyHasTotalWord: /إجمالي/.test(document.body.innerText),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }));

    assert.ok(dashboard.rows.length > 0, "لازم الطلب يظهر في لوحة العميل");
    assert.equal(dashboard.hasTotalElement, false, "مفيش عنصر إجمالي للعميل");
    assert.ok(!/إجمالي/.test(costText), "صندوق التكلفة ما بيعرضش إجمالي");
    assert.ok(
      dashboard.scrollWidth <= dashboard.clientWidth + 1,
      `مفيش تمرير أفقي على 390px (${dashboard.scrollWidth} > ${dashboard.clientWidth})`
    );

    // حقن HTML من بيانات الطلب ما بيتنفذش
    const token = await page.evaluate(() => localStorage.getItem("sawwiq_token"));
    const injected = await app.api("/api/orders", {
      method: "POST",
      token,
      body: {
        activityName: '<img src=x onerror="window.__xss=1">',
        websiteUrl: "https://example.com",
        budget: 60,
        country: "LY",
        packageKey: "starter"
      }
    });
    assert.equal(injected.status, 201);

    await page.reload({ waitUntil: "domcontentloaded" });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const xss = await page.evaluate(() => ({
      fired: Boolean(window.__xss),
      imgs: document.querySelectorAll('#ordersTable img, #adminTable img').length,
      text: document.getElementById("ordersTable")?.innerText || ""
    }));
    assert.equal(xss.fired, false, "الكود المحقون ما اتنفذش");
    assert.equal(xss.imgs, 0, "مفيش عنصر HTML متزرع من بيانات الطلب");
    assert.ok(xss.text.includes("<img"), "النص بيظهر كنص عادي");
    await page.screenshot({ path: `${SHOTS}/04-xss-check.png`, fullPage: true });

    // ===== إلغاء الجلسة من السيرفر → الواجهة تخرج تلقائيًا =====
    const request = await app.api("/api/auth/request-reset", {
      method: "POST",
      body: { email }
    });
    assert.equal(request.status, 200);
    const resetCode = String(app.mail.messages.at(-1).text).match(/(\d{6})/)?.[1];
    const reset = await app.api("/api/auth/reset-password", {
      method: "POST",
      body: { email, code: resetCode, newPassword: "ChangedPass999" }
    });
    assert.equal(reset.status, 200);

    // التوكن القديم بقى ميت → أي طلب بياخد 401 → الواجهة تمسح الجلسة وتفتح الدخول
    await page.evaluate(() => navigate("dashboard"));
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const afterRevoke = await page.evaluate(() => ({
      token: localStorage.getItem("sawwiq_token"),
      modalOpen: document.getElementById("authModal")?.classList.contains("show") || false
    }));
    assert.equal(afterRevoke.token, null, "الجلسة الملغاة لازم تتمسح من المتصفح");
    assert.equal(afterRevoke.modalOpen, true, "شاشة الدخول لازم تفتح تلقائيًا");
    await page.screenshot({ path: `${SHOTS}/05-session-revoked.png` });

    // نقفل شاشة الدخول اللي فتحت تلقائيًا قبل اختبار لوحة الإدارة
    await page.evaluate(() => closeAuthModal());

    // ===== لوحة الإدارة: حساب إداري منفصل =====
    const adminUser = await app.api("/api/admin/bootstrap", {
      method: "POST",
      adminKey: "test-admin-key-1234567890",
      body: { email: "admin-ui@example.com", password: "AdminPass123", name: "مدير" }
    });
    assert.equal(adminUser.status, 201);

    await page.evaluate(() => { window.location.hash = "#admin"; });
    await new Promise((resolve) => setTimeout(resolve, 800));
    const loginCardVisible = await page.$eval("#adminLoginCard", (el) => getComputedStyle(el).display !== "none");
    assert.equal(loginCardVisible, true, "بطاقة دخول الإدارة لازم تظهر");

    await page.type("#adminEmailInput", "admin-ui@example.com");
    await page.type("#adminPasswordInput", "AdminPass123");
    await page.click("#adminLoginCard button.btn-primary");
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const adminState = await page.evaluate(() => ({
      cardHidden: getComputedStyle(document.getElementById("adminLoginCard")).display === "none",
      rows: document.getElementById("adminTable")?.innerText.replace(/\s+/g, " ").slice(0, 200) || "",
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    }));
    assert.equal(adminState.cardHidden, true, "بطاقة الدخول بتختفي بعد الدخول");
    assert.ok(adminState.rows.length > 0, "جدول الإدارة بيعرض الطلبات");
    assert.ok(adminState.overflow <= 1, `لوحة الإدارة بدون تمرير أفقي (${adminState.overflow})`);
    await page.screenshot({ path: `${SHOTS}/06-admin.png`, fullPage: true });

    assert.deepEqual(pageErrors, [], `مفيش أخطاء JavaScript في الصفحة: ${pageErrors.join(" | ")}`);
    const errorDialogs = dialogs.filter((text) => /تعذر|فشل|خطأ|غير صحيح/.test(text));
    assert.deepEqual(errorDialogs, [], `مفيش رسائل خطأ للمستخدم: ${errorDialogs.join(" | ")}`);
  } finally {
    await browser.close();
  }
});
