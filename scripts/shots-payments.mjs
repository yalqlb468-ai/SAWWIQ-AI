/**
 * سكرين شوتس للتحقق البصري من وسائل التحويل (محلي بالكامل على المحاكي).
 * التشغيل: node scripts/shots-payments.mjs
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { bootApp } from "../test/support/harness.js";

const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const OUT = "/downloads/pay2";
if (!existsSync(CHROME)) { console.log("no chrome"); process.exit(1); }

let currentHtml = "<!doctype html><title>loading</title>";
const feServer = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(currentHtml);
});
feServer.listen(0, "127.0.0.1");
await once(feServer, "listening");
const FE_ORIGIN = `http://127.0.0.1:${feServer.address().port}`;

const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE_ORIGIN } });
await mkdir(OUT, { recursive: true });

const html = await readFile(path.resolve("index.html"), "utf8");
currentHtml = html.replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);

// أدمن
const adminEmail = `shotadmin${Date.now()}@example.com`;
await app.api("/api/admin/bootstrap", { method: "POST", adminKey: "test-admin-key-1234567890", body: { email: adminEmail, password: "AdminPass12345!" } });
const adminLogin = await app.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: "AdminPass12345!" } });
const adminToken = adminLogin.json.token;

const save = await app.api("/api/admin/payment-settings", {
  method: "PUT",
  token: adminToken,
  body: {
    methods: [
      { key: "etisalat_cash", label: "اتصالات كاش", details: "0111-TEST-WALLET", enabled: true },
      { key: "zain_cash", label: "زين كاش", details: "", enabled: false },
      { key: "usdt_trc20", label: "Binance USDT (TRC20)", details: "", enabled: false }
    ],
    support: { whatsapp: "+201114858309" }
  }
});
console.log("settings:", save.status, JSON.stringify(save.json && save.json.methods));

// عميل + طلب
const custEmail = `shotcust${Date.now()}@example.com`;
const reg = await app.register(custEmail, "CustPass12345!");
const custToken = reg.json.token;
const order = await app.api("/api/orders", {
  method: "POST",
  token: custToken,
  body: { activityName: "متجر العطور", websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
});
console.log("order:", order.status, order.text.slice(0,200));
const orderId = order.json.order.id;

const transfer = await app.api(`/api/orders/${orderId}/payment/transfer`, {
  method: "POST",
  token: custToken,
  body: { method: "etisalat_cash", reference: "TRX-2026-7788" }
});
console.log("transfer:", transfer.status, JSON.stringify(transfer.json && transfer.json.payment));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${FE_ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.evaluate((token, email) => {
    localStorage.setItem("sawwiq_token", token);
    localStorage.setItem("sawwiq_user", JSON.stringify({ email, role: "admin" }));
  }, adminToken, adminEmail);
  await page.reload({ waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 1200));
  await page.evaluate(() => openAdmin());
  await new Promise((r) => setTimeout(r, 2500));
  const dbg = await page.evaluate(() => ({
    role: (currentUser || {}).role || null,
    hasToken: Boolean(localStorage.getItem("sawwiq_token")),
    note: (document.getElementById("adminNote") || {}).innerText || "",
    list: (document.getElementById("adminPaymentsList") || {}).innerText || ""
  }));
  console.log("debug:", JSON.stringify(dbg));
  const cardVisible = await page.$eval("#adminPaymentsCard", (el) => getComputedStyle(el).display !== "none").catch(() => false);
  console.log("admin card visible:", cardVisible);
  const card = await page.$("#adminPaymentsCard");
  if (card && cardVisible) await card.screenshot({ path: `${OUT}/01-ادارة-وسائل-التحويل.png` });
  await page.screenshot({ path: `${OUT}/02-لوحة-الادارة-كاملة.png`, fullPage: true });

  // عميل: كارت الدفع جوه الطلب
  await page.evaluate((token, email) => {
    localStorage.setItem("sawwiq_token", token);
    localStorage.setItem("sawwiq_user", JSON.stringify({ email, role: "customer" }));
  }, custToken, custEmail);
  await page.reload({ waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 1200));
  await page.evaluate(() => navigate("dashboard"));
  await new Promise((r) => setTimeout(r, 1200));
  await page.evaluate((id) => openPayCard(id), orderId);
  await new Promise((r) => setTimeout(r, 1800));
  const payText = await page.$eval("#payBody", (el) => el.innerText.replace(/\s+/g, " "));
  console.log("payBody:", payText.slice(0, 400));
  try {
    const payCard = await page.$("#payCard");
    if (payCard) await payCard.screenshot({ path: `${OUT}/03-كارت-الدفع-جوه-الطلب.png` });
  } catch (error) { console.log("payCard shot failed:", error.message); }

  // صفحة الدفع العامة: أسماء بس من غير أرقام
  await page.evaluate(() => navigate("payments"));
  await new Promise((r) => setTimeout(r, 1500));
  const publicText = await page.$eval("#payments", (el) => el.innerText.replace(/\s+/g, " "));
  console.log("payments page has wallet number?", /01000000002|0790000001/.test(publicText));
  console.log("payments page text:", publicText.slice(0, 600));
  const btnText = await page.$eval("#paymentsPrimaryAction", (el) => el.innerText.trim());
  const supportShown = await page.$eval("#paymentsSupportLink", (el) => getComputedStyle(el).display !== "none").catch(() => false);
  const iconInfo = await page.evaluate(() => {
    const icon = document.getElementById("supportWhatsappIcon");
    const body = document.body.innerText;
    return {
      visible: icon ? getComputedStyle(icon).display !== "none" : false,
      href: icon ? icon.getAttribute("href") : "(none)",
      numberInText: /201114858309|01114858309/.test(body),
      iconText: icon ? icon.innerText.trim() : "",
      hasSvg: icon ? Boolean(icon.querySelector("svg")) : false
    };
  });
  console.log("icon:", JSON.stringify(iconInfo), "| button:", btnText, "| oldSupportLink:", supportShown);
  await page.screenshot({ path: `${OUT}/04-صفحة-الدفع-العامة.png`, fullPage: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await new Promise((r) => setTimeout(r, 600));
  await page.screenshot({ path: `${OUT}/05-ايقونة-الدعم.png` });
} finally {
  await browser.close();
  await app.close();
  feServer.close();
}
