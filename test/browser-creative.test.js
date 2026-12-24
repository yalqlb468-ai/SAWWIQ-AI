/**
 * تجربة قسم الخدمات الإبداعية من الواجهة: اختيار فئة، تعبئة الطلب،
 * والتأكد إنه اتحفظ وظهر في حساب العميل.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import puppeteer from "puppeteer-core";
import { bootApp } from "./support/harness.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let html = "";
const fe = createServer((q, r) => { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); r.end(html); });
fe.listen(0, "127.0.0.1");
await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;

const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE } });

const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
const dialogs = [];
page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept().catch(() => {}); });

test.after(async () => {
  await browser.close().catch(() => {});
  await app.close();
  fe.close();
});

test("العميل يطلب خدمة إبداعية من الواجهة وتظهر في حسابه", async () => {
  html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  const email = `uicreative${Date.now()}@example.com`;
  await app.register(email, "CustPass12345!");

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(600);

  // دخول من الواجهة
  await page.evaluate(() => openAuthModal("login"));
  await sleep(400);
  await page.$eval("#authEmailInput", (e, v) => { e.value = v; }, email);
  await page.$eval("#authPasswordInput", (e, v) => { e.value = v; }, "CustPass12345!");
  await page.click("#authSubmit");
  await sleep(1400);

  // صفحة الخدمات
  await page.evaluate(() => navigate("creative"));
  await sleep(1200);
  const cards = await page.$$eval("#creativeGrid .creative-card", (els) => els.length);
  assert.equal(cards, 3, "3 خدمات ظاهرة");

  const prices = await page.$$eval("#creativeGrid .tier .tier-price", (els) => els.map((e) => e.textContent.trim()));
  assert.ok(prices.includes("$45"), "سعر فيديو 30 ثانية ظاهر من السيرفر");

  await page.evaluate(() => {
    const tiers = [...document.querySelectorAll("#creativeGrid .tier")];
    tiers.find((t) => t.innerText.includes("30 ثانية")).click();
  });
  await sleep(500);
  const summary = await page.$eval("#creativeSummary", (e) => e.innerText.replace(/\s+/g, " "));
  assert.ok(summary.includes("$45.00"), "الملخص بيعرض السعر الصح");

  await page.type("#creativeBrand", "متجر اختبار الواجهة");
  await page.type("#creativeBrief", "متجر ملابس نسائية في طرابلس، محتاج فيديو 30 ثانية يوضح جودة القماش وسرعة التوصيل بأسلوب بسيط.");
  await page.$eval("#creativeCountry", (e) => { e.value = "ليبيا"; });

  await page.click("#creativeSubmit");
  await sleep(1800);
  assert.ok(dialogs.some((d) => d.includes("تم إرسال طلبك")), `تنبيه النجاح: ${dialogs.join(" | ")}`);

  await page.evaluate(() => navigate("dashboard"));
  await sleep(1200);
  const table = await page.$eval("#creativeOrdersTable", (e) => e.innerText.replace(/\s+/g, " "));
  assert.ok(table.includes("فيديو إعلاني"), `الطلب في الحساب: ${table}`);
  assert.ok(table.includes("$45.00"), "السعر في الحساب");
  assert.ok(table.includes("طلب جديد"), "حالة الطلب الجديدة");

  // الطلب موجود فعلًا على السيرفر ومربوط بالحساب
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  const mine = await app.api("/api/my/orders", { token: login.json.token });
  const creative = mine.json.orders.filter((o) => String(o.packageKey || "").startsWith("creative:"));
  assert.equal(creative.length, 1);
  assert.equal(Number(creative[0].budget), 45);
  assert.equal(creative[0].status, "طلب جديد 🆕");
});
