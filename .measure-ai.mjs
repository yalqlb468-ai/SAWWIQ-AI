/**
 * قياس زمن المساعد: الرد العادي مقابل الرد المتدفق، على مستوى الـAPI وعلى مستوى الواجهة.
 * المزوّد وهمي بزمن ثابت: TTFT=400ms وسرعة 50 رمز/ثانية و600 رمز.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
import { bootApp } from "./test/support/harness.js";

const PORT = 9993;
const mock = spawn("node", [".mock-groq.mjs", String(PORT), "400", "50", "600"], { stdio: ["ignore", "pipe", "inherit"] });
await once(mock.stdout, "data");
await new Promise((r) => setTimeout(r, 900));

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

const ORIGIN = "http://127.0.0.1:8080";
const out = {};

try {
  // 1) الرد العادي: الزمن كله لحد ما الرد يكتمل
  const t1 = Date.now();
  const plain = await fetch(app.base + "/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ message: "إيه أفضل ميزانية لحملة صغيرة؟" })
  });
  const plainJson = await plain.json();
  out.nonStreamTotalMs = Date.now() - t1;
  out.nonStreamReplyChars = String(plainJson.reply || "").length;

  // 2) الرد المتدفق: زمن أول جزء + الزمن الكلي
  const t2 = Date.now();
  const streamed = await fetch(app.base + "/api/ai/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ message: "إيه أفضل ميزانية لحملة صغيرة؟" })
  });
  const reader = streamed.body.getReader();
  const decoder = new TextDecoder();
  let firstDeltaAt = 0;
  let text = "";
  let frames = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    for (const line of chunk.split("\n\n")) {
      if (!line.startsWith("data:")) continue;
      let payload = null;
      try { payload = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (payload.delta) {
        frames += 1;
        if (!firstDeltaAt) firstDeltaAt = Date.now() - t2;
        text += payload.delta;
      }
    }
  }
  out.streamFirstDeltaMs = firstDeltaAt;
  out.streamTotalMs = Date.now() - t2;
  out.streamFrames = frames;
  out.streamChars = text.length;

  // 3) الواجهة: أول نص ظاهر للعميل + وقت الاكتمال
  html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);

  const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  page.on("dialog", async (d) => { await d.accept().catch(() => {}); });
  let requestBytes = 0;
  page.on("request", (req) => {
    if (req.url().includes("/api/ai")) requestBytes += Buffer.byteLength(req.postData() || "", "utf8");
  });

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 400));
  await page.evaluate(() => navigate("assistant"));
  await page.type("#aiQuestion", "إيه أفضل ميزانية لحملة صغيرة لمتجر ملابس؟");
  const t3 = Date.now();
  await page.click("#assistant button[onclick='sendAI()']");

  let firstVisible = 0;
  let doneAt = 0;
  for (let i = 0; i < 300; i += 1) {
    const state = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll("#aiMessages .msg.ai")];
      const last = nodes[nodes.length - 1];
      const text = last ? last.innerText.trim() : "";
      const busy = document.body.innerText.includes("جاري الكتابة");
      return { len: text.length, busy };
    });
    if (!firstVisible && state.len > 0 && !state.busy) firstVisible = Date.now() - t3;
    if (!firstVisible && state.len > 20) firstVisible = Date.now() - t3;
    if (!state.busy && state.len > 20) { doneAt = Date.now() - t3; break; }
    await new Promise((r) => setTimeout(r, 100));
  }
  out.uiFirstTextMs = firstVisible;
  out.uiDoneMs = doneAt;
  out.uiRequestBytes = requestBytes;

  await browser.close();
  console.log(JSON.stringify(out, null, 2));
} catch (error) {
  console.log("FAIL:", error.message, JSON.stringify(out));
} finally {
  await app.close();
  mock.kill();
}
