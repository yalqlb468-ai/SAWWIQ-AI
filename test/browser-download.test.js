/**
 * تحميل ملفات التسليم من الواجهة نفسها — موبايل 390px وديسكتوب 1440px.
 * بيتأكد إن الملف اللي اتحمّل بنفس بايتات الأصل (مش بس إن الزرار موجود).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";
import { bootApp } from "./support/harness.js";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

const workDir = await mkdtemp(path.join(tmpdir(), "sawwiq-dl-"));
const mp4Path = path.join(workDir, "promo.mp4");
const pngPath = path.join(workDir, "design.png");
const jpgPath = path.join(workDir, "cover.jpg");

await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=1", "-pix_fmt", "yuv420p", mp4Path]);
await run("convert", ["-size", "320x240", "xc:#0f5132", pngPath]);
await run("convert", ["-size", "320x240", "xc:#16a34a", jpgPath]);

const mp4 = await readFile(mp4Path);
const png = await readFile(pngPath);
const jpg = await readFile(jpgPath);

let html = "";
const fe = createServer((q, r) => { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); r.end(html); });
fe.listen(0, "127.0.0.1");
await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;

const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE } });
html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
const ADMIN_KEY = "test-admin-key-1234567890";

const adminEmail = `dladmin${Date.now()}@example.com`;
await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email: adminEmail, password: "AdminPass12345!" } });
const adminLogin = await app.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: "AdminPass12345!" } });
const adminToken = adminLogin.json.token;

const email = `dlcust${Date.now()}@example.com`;
await app.register(email, "CustPass12345!");
const custLogin = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
const custToken = custLogin.json.token;
const order = await app.api("/api/creative/orders", {
  method: "POST",
  token: custToken,
  body: {
    serviceKey: "video",
    tierKey: "video30",
    brandName: "متجر التحميل",
    brief: "محتاج فيديو 30 ثانية وتصاميم لغلاف المتجر في طرابلس.",
    country: "ليبيا"
  }
});
assert.equal(order.status, 201);
const orderId = order.json.order.id;

for (const [buffer, mime, name] of [[mp4, "video/mp4", "فيديو سوق.mp4"], [png, "image/png", "تصميم.png"], [jpg, "image/jpeg", "غلاف.jpg"]]) {
  const res = await app.api(`/api/admin/orders/${orderId}/deliverables`, {
    method: "POST",
    token: adminToken,
    raw: buffer,
    headers: { "Content-Type": mime, "x-file-name": encodeURIComponent(name) }
  });
  assert.equal(res.status, 201, res.text);
}

const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });

async function runAt(width, height, label) {
  const downloadDir = await mkdtemp(path.join(tmpdir(), `sawwiq-dl-${label}-`));
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  page.on("dialog", async (d) => { await d.accept().catch(() => {}); });
  const client = await page.target().createCDPSession();
  await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(500);
  await page.evaluate(() => openAuthModal("login"));
  await sleep(300);
  await page.$eval("#authEmailInput", (e, v) => { e.value = v; }, email);
  await page.$eval("#authPasswordInput", (e, v) => { e.value = v; }, "CustPass12345!");
  await page.click("#authSubmit");
  await sleep(1500);
  await page.evaluate(() => navigate("dashboard"));
  await sleep(1500);

  const listed = await page.$eval("#myFilesList", (e) => e.innerText.replace(/\s+/g, " ").trim());
  assert.ok(listed.includes("فيديو سوق"), `قائمة الملفات على ${label}: ${listed}`);
  assert.ok(listed.includes("تصميم"), `تصميم ظاهر على ${label}`);

  const links = await page.$$eval("#myFilesList a", (els) => els.map((a) => a.textContent.trim()));
  assert.ok(links.length >= 3, `روابط التحميل على ${label}: ${links.length}`);

  // نحمّل أول ملف (الفيديو) من الزرار نفسه
  const buttons = await page.$$("#myFilesList a");
  await buttons[0].click();
  await sleep(2500);

  const files = (await readdir(downloadDir)).filter((f) => !f.endsWith(".crdownload"));
  assert.ok(files.length >= 1, `ملف اتحمّل على ${label}: ${files.join(",")}`);

  const downloaded = await readFile(path.join(downloadDir, files[0]));
  const info = await stat(path.join(downloadDir, files[0]));
  await page.close();
  return { files, sha: sha(downloaded), size: info.size };
}

test("موبايل 390px: التحميل من اللوحة بنفس بايتات الملف الأصلي", async () => {
  const result = await runAt(390, 844, "mobile");
  assert.equal(result.sha, sha(mp4), "الفيديو اللي اتحمّل هو نفسه الملف الأصلي");
  assert.equal(result.size, mp4.length, "الحجم الأصلي بالظبط");
});

test("ديسكتوب 1440px: التحميل من اللوحة بنفس بايتات الملف الأصلي", async () => {
  const result = await runAt(1440, 900, "desktop");
  assert.equal(result.sha, sha(mp4));
  assert.equal(result.size, mp4.length);
});

test("بعد إعادة تسجيل الدخول الملفات لسه موجودة وقابلة للتحميل", async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  page.on("dialog", async (d) => { await d.accept().catch(() => {}); });
  const downloadDir = await mkdtemp(path.join(tmpdir(), "sawwiq-dl-again-"));
  const client = await page.target().createCDPSession();
  await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(500);
  await page.evaluate(() => openAuthModal("login"));
  await sleep(300);
  await page.$eval("#authEmailInput", (e, v) => { e.value = v; }, email);
  await page.$eval("#authPasswordInput", (e, v) => { e.value = v; }, "CustPass12345!");
  await page.click("#authSubmit");
  await sleep(1500);
  await page.evaluate(() => navigate("dashboard"));
  await sleep(1500);

  const listed = await page.$eval("#myFilesList", (e) => e.innerText);
  assert.ok(listed.includes("فيديو سوق"), "الملفات لسه ظاهرة بعد جلسة جديدة");

  const buttons = await page.$$("#myFilesList a");
  await buttons[0].click();
  await sleep(2500);
  const files = (await readdir(downloadDir)).filter((f) => !f.endsWith(".crdownload"));
  assert.ok(files.length >= 1);
  const downloaded = await readFile(path.join(downloadDir, files[0]));
  assert.equal(sha(downloaded), sha(mp4));
  await page.close();
});

test.after(async () => {
  await browser.close().catch(() => {});
  await app.close();
  fe.close();
});
