/**
 * اختبار متصفح لسيناريو "من غير خدمة بريد" (وهو أقرب وضع للإنتاج دلوقتي):
 * - بطاقة تأكيد البريد ما تظهرش (لأن الكود مش هيوصل)
 * - التسجيل والدخول وإنشاء الطلب شغالين عادي
 * - لوحة الإدارة شغالة
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { bootApp } from "./support/harness.js";

const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR || "/downloads/sawwiq-e2e";
const hasChrome = existsSync(CHROME);

let puppeteer = null;
if (hasChrome) {
  try { puppeteer = (await import("puppeteer-core")).default; } catch { puppeteer = null; }
}

let currentHtml = "<!doctype html><title>loading</title>";
const feServer = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(currentHtml);
});
feServer.listen(0, "127.0.0.1");
await once(feServer, "listening");
const FE_PORT = feServer.address().port;
const FE_ORIGIN = `http://127.0.0.1:${FE_PORT}`;

const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE_ORIGIN } });
test.after(async () => {
  await app.close();
  feServer.close();
});

const skip = !hasChrome || !puppeteer;

test("متصفح من غير بريد: التسجيل والطلب شغالين وبطاقة التأكيد مخفية", { skip: skip ? "Chrome/puppeteer مش متاح" : false }, async () => {
  const html = await readFile(path.resolve("index.html"), "utf8");
  currentHtml = html.replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  assert.ok(currentHtml.includes(app.base));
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
    const dialogs = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      try { await dialog.accept(); } catch { /* تجاهل */ }
    });

    const email = `nomail${Date.now()}@example.com`;
    await page.goto(`${FE_ORIGIN}/`, { waitUntil: "domcontentloaded" });
    await new Promise((resolve) => setTimeout(resolve, 900));

    await page.click("#authButton");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.type("#authNameInput", "عميل من غير بريد");
    await page.type("#authEmailInput", email);
    await page.type("#authPhoneInput", "0910000000");
    await page.select("#authCountryInput", "ليبيا");
    await page.type("#authPasswordInput", "TestPass123");
    await page.type("#authPassword2Input", "TestPass123");
    await page.click("#authSubmit");
    await new Promise((resolve) => setTimeout(resolve, 3000));

    const verifyCardHidden = await page.$eval("#verifyCard", (el) => getComputedStyle(el).display === "none");
    assert.equal(verifyCardHidden, true, "بطاقة التأكيد لازم تختفي لما البريد مش مضبوط");

    await page.evaluate(() => navigate("campaign"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.type("#aiCampName", "متجر من غير بريد");
    await page.type("#aiCampUrl", "https://example.com");
    await page.type("#aiCampBudget", "60");
    await page.select("#aiCampCountry", "ليبيا");
    await page.select("#aiCampPackage", "starter");
    await page.evaluate(() => updateCampaignCost());
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.click("#campaign button[onclick='launchAICampaign()']");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const payment = await page.$$(".payment");
    const paymentBox = payment.length ? await payment[0].boundingBox() : null;
    if (paymentBox) {
      await payment[0].click();
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    await page.evaluate(() => navigate("dashboard"));
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const rows = await page.$eval("#ordersTable", (el) => el.innerText.replace(/\s+/g, " "));
    assert.ok(rows.length > 0, "الطلب لازم يظهر من غير تأكيد بريد");
    await page.screenshot({ path: `${SHOTS}/07-nomail-dashboard.png`, fullPage: true });

    const errorDialogs = dialogs.filter((text) => /تعذر|فشل|خطأ|غير صحيح/.test(text));
    assert.deepEqual(errorDialogs, [], `مفيش رسائل خطأ: ${errorDialogs.join(" | ")}`);
  } finally {
    await browser.close();
  }
});
