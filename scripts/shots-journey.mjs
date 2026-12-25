/**
 * تحقق بصري لرحلة العميل في حالتين: Meta مقفول/مفتوح، ومحفظة مضبوطة/مش مضبوطة.
 * التشغيل: STATE=off-nowallet node scripts/shots-journey.mjs
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { bootApp } from "../test/support/harness.js";

const STATE = process.env.STATE || "off-wallet";
const META_ON = STATE.startsWith("on");
const WALLET = STATE.endsWith("wallet") && !STATE.endsWith("nowallet");
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const OUT = "/downloads/journey";
if (!existsSync(CHROME)) { console.log("no chrome"); process.exit(1); }

let currentHtml = "<!doctype html><title>loading</title>";
const feServer = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(currentHtml);
});
feServer.listen(0, "127.0.0.1");
await once(feServer, "listening");
const FE_ORIGIN = `http://127.0.0.1:${feServer.address().port}`;

const env = { SAWWIQ_EXTRA_ORIGINS: FE_ORIGIN };
if (WALLET) {
  env.SAWWIQ_PAY_JO_WALLET = "+962700000001";
  env.SAWWIQ_PAY_USDT_TRC20 = "TXfakeAddressForTestsOnly0000000000";
}
const app = await bootApp({ meta: META_ON, mail: false, env });
await mkdir(OUT, { recursive: true });
currentHtml = (await readFile(path.resolve("index.html"), "utf8"))
  .replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);

const email = `journey${STATE}${Date.now()}@example.com`;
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
  await new Promise((r) => setTimeout(r, 1600));
  await page.evaluate(() => navigate("dashboard"));
  await new Promise((r) => setTimeout(r, 1400));

  const info = await page.evaluate(() => ({
    metaEnabled: META_ENABLED,
    paymentReady,
    metaCard: document.getElementById("metaCard") ? getComputedStyle(document.getElementById("metaCard")).display : "missing",
    journey: [...document.querySelectorAll("#journeySteps .journey-step")].map((el) => el.innerText.replace(/\s+/g, " ").trim()),
    stats: {
      orders: document.getElementById("statOrders")?.innerText || "",
      budget: document.getElementById("statBudget")?.innerText || "",
      fees: document.getElementById("statFees")?.innerText || ""
    },
    paymentStepClickable: [...document.querySelectorAll("#journeySteps .journey-step")].some((el) => el.innerText.includes("الدفع") && !!el.getAttribute("onclick"))
  }));
  console.log(`STATE ${STATE}`, JSON.stringify(info), "| errors:", errors.length);
  await page.screenshot({ path: `${OUT}/${STATE}-dashboard.png`, fullPage: true });
  const card = await page.$("#journeySteps");
  if (card) {
    const parent = await card.evaluateHandle((el) => el.closest(".card") || el.parentElement);
    try { await parent.asElement().screenshot({ path: `${OUT}/${STATE}-journey.png` }); } catch (error) { console.log("card shot failed:", error.message); }
  }
} finally {
  await browser.close();
  await app.close();
  feServer.close();
}
