import { createServer } from "node:http";
import { readFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";
import { bootApp } from "./test/support/harness.js";
const run = promisify(execFile);
const OUT = "/downloads/e2e3";
await mkdir(OUT, { recursive: true });
const dir = await mkdtemp(path.join(tmpdir(), "shot-"));
const mp4 = path.join(dir, "promo.mp4"), png = path.join(dir, "design.png"), jpg = path.join(dir, "cover.jpg");
await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=1080x1920:rate=30:duration=2", "-pix_fmt", "yuv420p", mp4]);
await run("convert", ["-size", "1080x1350", "xc:#0f5132", png]);
await run("convert", ["-size", "1080x1350", "xc:#16a34a", jpg]);

let html = "";
const fe = createServer((q, r) => { r.writeHead(200, {"Content-Type":"text/html; charset=utf-8"}); r.end(html); });
fe.listen(0, "127.0.0.1"); await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE } });
html = (await readFile("./index.html","utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);

const adminEmail = `a${Date.now()}@example.com`;
await app.api("/api/admin/bootstrap", { method: "POST", adminKey: "test-admin-key-1234567890", body: { email: adminEmail, password: "AdminPass12345!" } });
const al = await app.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: "AdminPass12345!" } });
const email = `c${Date.now()}@example.com`;
await app.register(email, "CustPass12345!");
const cl = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
const o = await app.api("/api/creative/orders", { method: "POST", token: cl.json.token, body: { serviceKey: "video", tierKey: "video30", brandName: "متجر التحميل", brief: "فيديو 30 ثانية وتصاميم لغلاف المتجر في طرابلس مع لقطات للمنتج.", country: "ليبيا" } });
const orderId = o.json.order.id;
for (const [p, mime, name] of [[mp4,"video/mp4","فيديو سوق النهائي.mp4"],[png,"image/png","تصميم البوست.png"],[jpg,"image/jpeg","غلاف الفيديو.jpg"]]) {
  const buf = await readFile(p);
  await app.api(`/api/admin/orders/${orderId}/deliverables`, { method: "POST", token: al.json.token, raw: buf, headers: { "Content-Type": mime, "x-file-name": encodeURIComponent(name) } });
}

const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const [w,h,tag] of [[390,844,"mobile"],[1440,900,"desktop"]]) {
  const p = await b.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  p.on("dialog", async d => { await d.accept().catch(()=>{}); });
  await p.goto(FE, { waitUntil: "domcontentloaded" }); await sleep(500);
  await p.evaluate(() => openAuthModal("login")); await sleep(300);
  await p.$eval("#authEmailInput", (e,v)=>{e.value=v;}, email);
  await p.$eval("#authPasswordInput", (e,v)=>{e.value=v;}, "CustPass12345!");
  await p.click("#authSubmit"); await sleep(1600);
  await p.evaluate(() => navigate("dashboard")); await sleep(1600);
  const card = await p.$("#myFilesCard");
  await card.screenshot({ path: `${OUT}/files-${tag}.png` });
  console.log(tag, "files:", await p.$eval("#myFilesList", e => e.innerText.replace(/\s+/g," ").slice(0,140)));
  await p.close();
}
await b.close(); await app.close(); fe.close();
