/**
 * اختبارات واجهة لإصلاحات التجربة: تفريغ الفورم، وتفريغ لوحة الإدارة بعد الخروج،
 * والحفاظ على عمود الإجمالي بعد تغيير الحالة.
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
const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;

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

test("فتح فورم الدخول بيفرّغ البريد القديم", async () => {
  html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(600);

  await page.evaluate(() => openAuthModal("login"));
  await page.type("#authEmailInput", "old@example.com");
  await page.evaluate(() => closeAuthModal());
  await sleep(200);

  await page.evaluate(() => openAuthModal("login"));
  await sleep(300);
  const value = await page.$eval("#authEmailInput", (e) => e.value);
  assert.equal(value, "", "خانة البريد بتتفرغ عند فتح الفورم");
});

test("بعد خروج الأدمن مفيش أي بيانات طلبات في لوحة الإدارة", async () => {
  const adminEmail = unique("adm");
  const adminPassword = "AdminPass12345!";
  const boot = await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email: adminEmail, password: adminPassword } });
  assert.equal(boot.status, 201);

  const custEmail = unique("cus");
  await app.register(custEmail, "CustPass12345!");
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: custEmail, password: "CustPass12345!" } });
  const created = await app.api("/api/orders", {
    method: "POST",
    token: login.json.token,
    body: { activityName: "حملة سرية", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  assert.equal(created.status, 201);

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(500);

  // دخول الأدمن
  await page.evaluate(() => openAdmin());
  await sleep(600);
  await page.$eval("#adminEmailInput", (e, v) => { e.value = v; }, adminEmail);
  await page.$eval("#adminPasswordInput", (e, v) => { e.value = v; }, adminPassword);
  await page.click("#adminLoginCard button.btn-primary");
  await sleep(1500);
  const beforeLogout = await page.$eval("#adminTable", (e) => e.innerText.replace(/\s+/g, " "));
  assert.ok(beforeLogout.includes("حملة سرية"), "الأدمن شايف الطلبات");

  // خروج ثم فتح لوحة الإدارة من جديد
  await page.evaluate(() => logout());
  await sleep(500);
  await page.evaluate(() => openAdmin());
  await sleep(900);

  const table = await page.$eval("#adminTable", (e) => e.innerText.replace(/\s+/g, " "));
  assert.ok(!table.includes("حملة سرية"), `مفيش أسماء أو بيانات عملاء: ${table}`);
  assert.ok(!table.includes(custEmail), "مفيش بريد عميل");
  const stats = await page.evaluate(() => ({
    orders: document.getElementById("adminOrders").textContent.trim(),
    budget: document.getElementById("adminBudget").textContent.trim(),
    fees: document.getElementById("adminFees").textContent.trim()
  }));
  assert.deepEqual(stats, { orders: "0", budget: "$0.00", fees: "$0.00" }, "الأرقام اتصفّرت");
});

test("عمود الإجمالي في لوحة الأدمن بيفضل صح بعد تغيير الحالة", async () => {
  const adminEmail = unique("adm2");
  const adminPassword = "AdminPass12345!";
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email: adminEmail, password: adminPassword } });
  const custEmail = unique("cus2");
  await app.register(custEmail, "CustPass12345!");
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: custEmail, password: "CustPass12345!" } });
  const created = await app.api("/api/orders", {
    method: "POST",
    token: login.json.token,
    body: { activityName: "حملة الإجمالي", websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  assert.equal(created.status, 201);

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(500);
  await page.evaluate(() => openAdmin());
  await sleep(600);
  await page.$eval("#adminEmailInput", (e, v) => { e.value = v; }, adminEmail);
  await page.$eval("#adminPasswordInput", (e, v) => { e.value = v; }, adminPassword);
  await page.click("#adminLoginCard button.btn-primary");
  await sleep(1500);

  const before = await page.$eval("#adminTable", (e) => e.innerText.replace(/\s+/g, " "));
  assert.ok(before.includes("$72.00"), `الإجمالي قبل التغيير: ${before}`);

  await page.evaluate(() => {
    const select = document.querySelector("#adminTable select.status-select");
    select.value = "تم تأكيد الدفع ✅";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await sleep(1500);

  const after = await page.$eval("#adminTable", (e) => e.innerText.replace(/\s+/g, " "));
  assert.ok(after.includes("تم تأكيد الدفع"), "الحالة اتغيرت");
  assert.ok(after.includes("$72.00"), `الإجمالي فضل صح بعد التغيير: ${after}`);
});

test("بطاقة Meta بتقول الحقيقة: غير متاح حاليًا ومفيش تحويل ولا وعد", async () => {
  const email = unique("meta");
  const password = "CustPass12345!";
  await app.register(email, password);
  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(700);
  await page.evaluate(() => openAuthModal("login"));
  await sleep(300);
  await page.$eval("#authEmailInput", (e, v) => { e.value = v; }, email);
  await page.$eval("#authPasswordInput", (e, v) => { e.value = v; }, password);
  await page.click("#authSubmit");
  await sleep(1800);

  const pill = await page.$eval("#metaStatus", (e) => e.textContent.trim());
  assert.equal(pill, "غير متاح حاليًا", `الحالة لازم تقول الحقيقة: ${pill}`);

  const before = page.url();
  await page.evaluate(() => document.querySelector('.meta-card button.btn-primary').click());
  await sleep(400);
  const note = await page.$eval("#metaNote", (e) => e.textContent.trim());
  assert.ok(note.includes("مش مفعّل"), `ملاحظة صريحة: ${note}`);
  assert.equal(page.url(), before, "مفيش تحويل لمكان تاني");
});

test("صفحة الاستوديو بتفحص الماكينة وتقول حالتها صريح", async () => {
  const adminEmail = unique("adm3");
  const adminPassword = "AdminPass12345!";
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email: adminEmail, password: adminPassword } });
  const ownerEmail = unique("own");
  const reg = await app.register(ownerEmail, "CustPass12345!");
  const adminLogin = await app.api("/api/auth/login", { method: "POST", body: { email: adminEmail, password: adminPassword } });
  await app.api(`/api/admin/users/${reg.json.user.id}/role`, { method: "POST", token: adminLogin.json.token, body: { role: "owner" } });

  await page.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(700);
  await page.evaluate(() => openAuthModal("login"));
  await sleep(300);
  await page.$eval("#authEmailInput", (e, v) => { e.value = v; }, ownerEmail);
  await page.$eval("#authPasswordInput", (e, v) => { e.value = v; }, "CustPass12345!");
  await page.click("#authSubmit");
  await sleep(1800);

  await page.evaluate(() => navigate("studio"));
  await sleep(1200);
  const text = await page.$eval("#studioMachineStatus", (e) => e.textContent.trim());
  assert.ok(/الماكينة متاحة|الماكينة مش متاحة/.test(text), `الحالة اتقرأت من السيرفر: ${text}`);
  assert.ok(!text.includes("جارٍ فحص"), "الفحص خلص مش واقف");
});
