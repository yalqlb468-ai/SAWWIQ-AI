/**
 * تحقق بصري: زر الدفع متوقف لما مفيش وسيلة، وكارت Meta مخفي لما الفيتشر مقفول.
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { bootApp } from "../test/support/harness.js";

const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const OUT = "/downloads/phase1";
if (!existsSync(CHROME)) { console.log("no chrome"); process.exit(1); }

let currentHtml = "<!doctype html><title>loading</title>";
const feServer = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(currentHtml);
});
feServer.listen(0, "127.0.0.1");
await once(feServer, "listening");
const FE_ORIGIN = `http://127.0.0.1:${feServer.address().port}`;

// أرقام وهمية للتصوير فقط — مفيش أي رقم حقيقي في السكربت
const app = await bootApp({
  meta: false,
  mail: false,
  env: {
    SAWWIQ_EXTRA_ORIGINS: FE_ORIGIN,
    SAWWIQ_PAY_JO_WALLET: "+962700000001",
    SAWWIQ_PAY_USDT_TRC20: "TXfakeAddressForTestsOnly0000000000",
    SAWWIQ_PAY_ETISALAT_CASH: "01000000009"
  }
});
await mkdir(OUT, { recursive: true });
currentHtml = (await readFile(path.resolve("index.html"), "utf8"))
  .replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);

const email = `phase1${Date.now()}@example.com`;
const reg = await app.register(email, "CustPass12345!");
const token = reg.json.token;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${FE_ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.evaluate((t, e) => {
    localStorage.setItem("sawwiq_token", t);
    localStorage.setItem("sawwiq_user", JSON.stringify({ email: e, role: "customer" }));
  }, token, email);
  await page.reload({ waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 1500));

  const order = await app.api("/api/orders", {
    method: "POST",
    token,
    body: { activityName: "متجر الصور", websiteUrl: "https://example.com", budget: 100, country: "ليبيا", packageKey: "growth" }
  });
  console.log("order:", order.status);

  await page.evaluate(() => navigate("payments"));
  await new Promise((r) => setTimeout(r, 1500));
  const cta = await page.$eval("#paymentsPrimaryAction", (el) => ({ text: el.innerText.trim(), disabled: el.disabled }));
  const metaCard = await page.$eval("#metaCard", (el) => getComputedStyle(el).display).catch(() => "missing");
  console.log("CTA:", JSON.stringify(cta), "| metaCard:", metaCard, "| errors:", errors.length);
  await page.screenshot({ path: `${OUT}/01-payments-disabled.png`, fullPage: true });

  await page.evaluate(() => navigate("dashboard"));
  await new Promise((r) => setTimeout(r, 1200));
  await page.evaluate((id) => openPayCard(id), order.json.order.id);
  await new Promise((r) => setTimeout(r, 1500));
  const payText = await page.$eval("#payBody", (el) => el.innerText.replace(/\s+/g, " ").slice(0, 400));
  console.log("payBody:", payText);
  await page.screenshot({ path: `${OUT}/04-paycard-wallets.png`, fullPage: true });
  try {
    const card = await page.$("#payCard");
    if (card) await card.screenshot({ path: `${OUT}/05-paycard-element.png` });
  } catch (error) { console.log("card shot failed:", error.message); }

  await page.evaluate(() => navigate("creative"));
  await new Promise((r) => setTimeout(r, 1800));
  const introText = await page.$eval("#creative .section-title", (el) => el.innerText.replace(/\s+/g, " ").trim());
  console.log("intro:", introText);
  const cardText = await page.$eval("#creativeGrid", (el) => el.innerText.replace(/\s+/g, " ").slice(0, 400));
  console.log("card:", cardText);
  await page.screenshot({ path: `${OUT}/03-creative-cards.png`, fullPage: true });

  await page.evaluate(() => navigate("dashboard"));
  await new Promise((r) => setTimeout(r, 1500));
  const dashMeta = await page.$eval("#metaCard", (el) => getComputedStyle(el).display).catch(() => "missing");
  const journey = await page.$eval("#journeySteps", (el) => el.innerText.replace(/\s+/g, " ").trim());
  const stats = await page.evaluate(() => ({
    budget: document.getElementById("statBudget")?.innerText || "",
    fees: document.getElementById("statFees")?.innerText || "",
    orders: document.getElementById("statOrders")?.innerText || ""
  }));
  console.log("dashboard metaCard:", dashMeta, "| journey:", journey, "| stats:", JSON.stringify(stats));
  await page.screenshot({ path: `${OUT}/02-dashboard-no-meta.png`, fullPage: true });
} finally {
  await browser.close();
  await app.close();
  feServer.close();
}
