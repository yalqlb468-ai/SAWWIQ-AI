/**
 * 1) قياس أول نص ظاهر في الواجهة مع مزوّد وهمي.
 * 2) تجربة قسم الخدمات الإبداعية من الواجهة + صور.
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { once } from "node:events";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
import { bootApp } from "./test/support/harness.js";

const OUT = "/downloads/e2e";
await mkdir(OUT, { recursive: true });
const PORT = 9977;
const mock = spawn("node", [".mock-groq.mjs", String(PORT), "400", "50", "600"], { stdio: ["ignore", "pipe", "inherit"] });
mock.stdout.on("data", (d) => console.log("MOCK:", String(d).trim()));
await new Promise((r) => setTimeout(r, 1500));

let html = "";
const fe = createServer((q, r) => { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); r.end(html); });
fe.listen(0, "127.0.0.1");
await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;

const app = await bootApp({
  meta: false,
  mail: false,
  env: {
    SAWWIQ_EXTRA_ORIGINS: FE,
    SAWWIQ_GROQ_KEY: "mock-key",
    SAWWIQ_GROQ_BASE_URL: `http://127.0.0.1:${PORT}`,
    SAWWIQ_AI_PER_MINUTE: "50",
    SAWWIQ_AI_PER_DAY: "200",
    SAWWIQ_AI_GLOBAL_PER_DAY: "500"
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
page.on("dialog", async (d) => { await d.accept().catch(() => {}); });
let aiBytes = 0;
page.on("request", (req) => { if (req.url().includes("/api/ai")) aiBytes += Buffer.byteLength(req.postData() || "", "utf8"); });

const out = {};
try {
  html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(600);

  // ---- قياس المساعد ----
  await page.evaluate(() => navigate("assistant"));
  await sleep(300);
  await page.type("#aiQuestion", "إيه أفضل ميزانية لحملة صغيرة لمتجر ملابس؟");
  const t0 = Date.now();
  await page.click("#assistant button[onclick='sendAI()']");
  let firstText = 0;
  let done = 0;
  for (let i = 0; i < 200; i += 1) {
    const state = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll("#aiMessages .msg.ai")];
      const last = nodes[nodes.length - 1];
      const text = last ? last.innerText.trim() : "";
      return { len: text.length, busy: text.includes("جاري الكتابة") };
    });
    if (!firstText && state.len > 0 && !state.busy) firstText = Date.now() - t0;
    if (firstText && !state.busy) { done = Date.now() - t0; break; }
    await sleep(100);
  }
  out.aiFirstTextMs = firstText;
  out.aiDoneMs = done;
  out.aiRequestBytes = aiBytes;
  await page.screenshot({ path: `${OUT}/a1-assistant-streaming.png` });

  // ---- الخدمات الإبداعية ----
  const email = `cre${Date.now()}@example.com`;
  await app.register(email, "CustPass12345!");
  await page.evaluate(() => openAuthModal("login"));
  await sleep(400);
  await page.$eval("#authEmailInput", (e, v) => { e.value = v; }, email);
  await page.$eval("#authPasswordInput", (e, v) => { e.value = v; }, "CustPass12345!");
  await page.click("#authSubmit");
  await sleep(1500);

  await page.evaluate(() => navigate("creative"));
  await sleep(1200);
  out.creativeCards = await page.$$eval("#creativeGrid .creative-card", (els) => els.length);
  out.creativePrices = await page.$$eval("#creativeGrid .tier .tier-price", (els) => els.map((e) => e.textContent.trim()));
  await page.screenshot({ path: `${OUT}/a2-creative-services.png`, fullPage: true });

  // اختيار فئة
  await page.evaluate(() => {
    const tiers = [...document.querySelectorAll("#creativeGrid .tier")];
    const target = tiers.find((t) => t.innerText.includes("30 ثانية"));
    target.click();
  });
  await sleep(600);
  out.summary = await page.$eval("#creativeSummary", (e) => e.innerText.replace(/\s+/g, " ").trim());
  await page.type("#creativeBrand", "متجر نور للاختبار");
  await page.type("#creativeBrief", "متجر ملابس نسائية في طرابلس، عايز فيديو 30 ثانية يوضح جودة القماش وسرعة التوصيل، الأسلوب بسيط وحديث.");
  await page.$eval("#creativeCountry", (e) => { e.value = "ليبيا"; });
  await page.screenshot({ path: `${OUT}/a3-creative-form.png`, fullPage: true });

  await page.click("#creativeSubmit");
  await sleep(1800);
  out.afterSubmitPage = await page.evaluate(() => document.querySelector(".page.active")?.id);
  await page.evaluate(() => navigate("dashboard"));
  await sleep(1200);
  out.creativeTable = await page.$eval("#creativeOrdersTable", (e) => e.innerText.replace(/\s+/g, " ").trim());
  await page.screenshot({ path: `${OUT}/a4-creative-in-dashboard.png`, fullPage: true });

  console.log(JSON.stringify(out, null, 2));
} catch (error) {
  console.log("FAIL:", error.message, JSON.stringify(out));
} finally {
  await browser.close().catch(() => {});
  await app.close();
  fe.close();
  mock.kill();
}
