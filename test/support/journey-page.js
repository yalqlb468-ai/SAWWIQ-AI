/**
 * أدوات مشتركة لاختبارات رحلة العميل في المتصفح.
 * كل ملف اختبار بيشغّل نسخة سيرفر واحدة، عشان server.js بيتحمّل مرة واحدة في العملية.
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";

export const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
export const SHOTS = process.env.SHOTS_DIR || "/downloads/journey";

export function hasChrome() { return existsSync(CHROME); }

export async function loadPuppeteer() {
  if (!hasChrome()) return null;
  try { return (await import("puppeteer-core")).default; } catch { return null; }
}

// سيرفر واجهة بسيط بيقدّم نسخة index.html بعنوان API محلي
export async function startFrontend() {
  let html = "<!doctype html><title>loading</title>";
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    setHtml(next) { html = next; },
    close() { server.close(); }
  };
}

export async function readJourneyDashboard({ app, puppeteer, frontend, label }) {
  const html = await readFile(path.resolve("index.html"), "utf8");
  const patched = html.replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  if (!patched.includes(app.base)) throw new Error("لازم نستبدل API_BASE");
  frontend.setHtml(patched);

  const email = `journey${label}${Date.now()}@example.com`;
  const reg = await app.register(email, "CustPass12345!");
  if (reg.status !== 201 && reg.status !== 200) throw new Error("التسجيل فشل: " + reg.status + " " + reg.text.slice(0, 200));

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
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("dialog", async (dialog) => { try { await dialog.accept(); } catch { /* تجاهل */ } });

    await page.goto(`${frontend.origin}/`, { waitUntil: "domcontentloaded" });
    await page.evaluate((t, e) => {
      localStorage.setItem("sawwiq_token", t);
      localStorage.setItem("sawwiq_user", JSON.stringify({ email: e, role: "customer" }));
    }, reg.json.token, email);
    await page.reload({ waitUntil: "domcontentloaded" });
    await new Promise((resolve) => setTimeout(resolve, 1600));
    await page.evaluate(() => navigate("dashboard"));
    await new Promise((resolve) => setTimeout(resolve, 1400));

    const info = await page.evaluate(() => ({
      metaEnabled: META_ENABLED,
      paymentReady,
      metaCard: document.getElementById("metaCard") ? getComputedStyle(document.getElementById("metaCard")).display : "missing",
      steps: [...document.querySelectorAll("#journeySteps .journey-step")].map((el) => ({
        text: el.innerText.replace(/\s+/g, " ").trim(),
        onclick: el.getAttribute("onclick") || ""
      })),
      stats: {
        orders: document.getElementById("statOrders")?.innerText || "",
        budget: document.getElementById("statBudget")?.innerText || "",
        fees: document.getElementById("statFees")?.innerText || ""
      }
    }));
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/test-${label}-dashboard.png`, fullPage: true });
    const journey = await page.$("#journeySteps");
    if (journey) {
      const card = await journey.evaluateHandle((el) => el.closest(".card") || el.parentElement);
      await card.asElement().screenshot({ path: `${SHOTS}/test-${label}-journey.png` });
    }
    return { info, pageErrors };
  } finally {
    await browser.close();
  }
}
