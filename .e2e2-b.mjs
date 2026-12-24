/**
 * إعادة التجربة الشاملة — الجزء الثاني: الأدمن، العزل، وتفريغ اللوحة بعد الخروج.
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { once } from "node:events";
import puppeteer from "puppeteer-core";
import { bootApp } from "./test/support/harness.js";

const OUT = "/downloads/e2e2";
await mkdir(OUT, { recursive: true });
let html = "";
const fe = createServer((q, r) => { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); r.end(html); });
fe.listen(0, "127.0.0.1");
await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE } });
const note = (m) => console.log(m);
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
const dialogs = [];
p.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept().catch(() => {}); });
const errors = [];
p.on("pageerror", (e) => errors.push(String(e.message).slice(0, 140)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 20;
const shot = async (name, full = false) => { n += 1; await p.screenshot({ path: `${OUT}/${String(n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
const set = (sel, v) => p.$eval(sel, (e, x) => { e.value = x; e.dispatchEvent(new Event("input", { bubbles: true })); }, v);
const txt = (sel) => p.$eval(sel, (e) => e.innerText.replace(/\s+/g, " ").trim()).catch(() => null);

async function customer(tag, orderName) {
  const email = `${tag}${Date.now()}${Math.random().toString(16).slice(2, 5)}@example.com`;
  await app.register(email, "CustPass12345!");
  const stored = [...app.supabase.users.values()].find((u) => u.email.toLowerCase() === email.toLowerCase());
  stored.app_metadata = { ...(stored.app_metadata || {}), email_verified_by_app: true };
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  const order = await app.api("/api/orders", {
    method: "POST",
    token: login.json.token,
    body: { activityName: orderName, websiteUrl: "https://example.com", budget: 60, country: "ليبيا", packageKey: "starter" }
  });
  return { email, token: login.json.token, orderId: order.json?.order?.id };
}

try {
  html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);

  const adminEmail = `admin${Date.now()}@example.com`;
  const adminPass = "AdminPass12345!";
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: "test-admin-key-1234567890", body: { email: adminEmail, password: adminPass } });
  const a = await customer("isoA", "حملة العميل أ");
  const c = await customer("isoB", "حملة العميل ب");

  await p.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(700);

  /* 1) لوحة الأدمن */
  await p.evaluate(() => openAdmin());
  await sleep(800);
  await set("#adminEmailInput", adminEmail);
  await set("#adminPasswordInput", adminPass);
  await p.click("#adminLoginCard button.btn-primary");
  await sleep(1600);
  const adminTable = await txt("#adminTable");
  note(`الأدمن شايف ${(adminTable || "").split("#").length - 1} طلبات`);
  note(`إجمالي أول صف: ${(adminTable || "").match(/\$[\d.]+/g)?.slice(0, 4).join(" | ")}`);
  await shot("admin-orders", true);

  /* 2) تغيير حالة + الحفاظ على الإجمالي */
  await p.evaluate(() => {
    const select = document.querySelector("#adminTable select.status-select");
    select.value = "تم تأكيد الدفع ✅";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await sleep(1500);
  const afterStatus = await txt("#adminTable");
  note(`بعد تغيير الحالة: ${(afterStatus || "").slice(0, 150)}`);
  await shot("admin-status-changed");

  /* 3) فلترة */
  await p.select("#adminFilter", "تم تأكيد الدفع ✅");
  await sleep(700);
  note(`فلتر "تم تأكيد الدفع": ${(await txt("#adminTable"))?.slice(0, 80)}`);
  await p.select("#adminFilter", "all");
  await sleep(500);

  /* 4) خروج الأدمن ثم فتح اللوحة: لازم تبقى فاضية */
  await p.evaluate(() => logout());
  await sleep(700);
  await p.evaluate(() => openAdmin());
  await sleep(1000);
  note(`بعد خروج الأدمن — الجدول: "${(await txt("#adminTable"))?.slice(0, 70)}"`);
  note(`الأرقام: طلبات=${await txt("#adminOrders")} ميزانية=${await txt("#adminBudget")} عمولات=${await txt("#adminFees")}`);
  await shot("admin-after-logout", true);

  /* 5) العميل أ: يشوف طلبه بس */
  await p.evaluate(() => { closeAuthModal(); openAuthModal("login"); });
  await sleep(400);
  await set("#authEmailInput", a.email);
  await set("#authPasswordInput", "CustPass12345!");
  await p.click("#authSubmit");
  await sleep(1500);
  await p.evaluate(() => navigate("dashboard"));
  await sleep(1200);
  const tableA = await txt("#ordersTable");
  note(`العميل أ: يشوف طلبه؟ ${tableA?.includes(String(a.orderId))} | يشوف طلب ب؟ ${tableA?.includes(String(c.orderId))}`);

  /* 6) تغيير كلمة المرور بالكامل */
  await p.type("#currentPasswordInput", "CustPass12345!");
  await p.type("#newPasswordInput", "NewPass12345!");
  await p.type("#newPassword2Input", "NewPass12345!");
  await p.click("#changePasswordButton");
  await sleep(1500);
  note(`تغيير كلمة المرور: ${await txt("#passwordNote")}`);
  await shot("change-password-ok");

  /* 7) Meta مقفول */
  await p.evaluate(() => navigate("dashboard"));
  await sleep(600);
  note(`Meta: ${await txt("#metaStatus")} | ${await txt("#metaNote")}`);
  await p.evaluate(() => connectMeta());
  await sleep(1200);
  note(`محاولة الربط: ${(dialogs[dialogs.length - 1] || "").split("\n")[0]}`);

  note(`أخطاء صفحة: ${errors.length} ${errors.slice(0, 2).join(" // ")}`);
} catch (error) {
  note(`فشل: ${error.message}`);
  await shot("failure");
} finally {
  await b.close().catch(() => {});
  await app.close();
  fe.close();
}
console.log("---DONE---");
