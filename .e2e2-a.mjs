/**
 * إعادة التجربة الشاملة بعد الإصلاحات — الجزء الأول: رحلة العميل.
 * على الكوميت bd3fe61.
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
const app = await bootApp({ meta: false, mail: true, env: { SAWWIQ_EXTRA_ORIGINS: FE } });

const note = (m) => console.log(m);
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
const dialogs = [];
p.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept().catch(() => {}); });
const errors = [];
p.on("pageerror", (e) => errors.push(String(e.message).slice(0, 140)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const shot = async (name, full = false) => { n += 1; await p.screenshot({ path: `${OUT}/${String(n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
const set = (sel, v) => p.$eval(sel, (e, x) => { e.value = x; e.dispatchEvent(new Event("input", { bubbles: true })); }, v);
const txt = (sel) => p.$eval(sel, (e) => e.innerText.replace(/\s+/g, " ").trim()).catch(() => null);

try {
  html = (await readFile("./index.html", "utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  await p.goto(FE, { waitUntil: "domcontentloaded" });
  await sleep(700);

  /* 1) تسجيل من الواجهة */
  const email = `e2e${Date.now()}@example.com`;
  const password = "Test12345!";
  await p.evaluate(() => openAuthModal("register"));
  await sleep(400);
  await set("#authNameInput", "إسلام تجريبي");
  await set("#authEmailInput", email);
  await set("#authPhoneInput", "0912345678");
  await p.select("#authCountryInput", "ليبيا").catch(() => {});
  await set("#authPasswordInput", password);
  await set("#authPassword2Input", password);
  await p.click("#authSubmit");
  await sleep(1400);
  note(`تسجيل: ${dialogs[dialogs.length - 1]}`);

  /* 2) تأكيد البريد */
  await p.click("#verifySendButton");
  await sleep(1000);
  const mail = [...app.mail.messages].reverse().find((m) => m.to === email);
  const code = String(mail?.text || "").match(/\b(\d{6})\b/)?.[1];
  await p.type("#verifyCodeInput", code || "000000");
  await p.click("#verifyForm button");
  await sleep(900);
  note(`تأكيد البريد: ${await txt("#verifyNote")}`);
  await shot("verified");

  /* 3) طلب حملة */
  await p.evaluate(() => navigate("campaign"));
  await sleep(500);
  await set("#aiCampName", "حملة التجربة النهائية");
  await set("#aiCampUrl", "https://example.com");
  await set("#aiCampBudget", "60");
  await p.select("#aiCampCountry", "ليبيا").catch(() => {});
  await p.select("#aiCampPackage", "starter").catch(() => {});
  await p.click("#campaign button[onclick='launchAICampaign()']");
  await sleep(1500);
  note(`إنشاء الحملة: ${(dialogs[dialogs.length - 1] || "").split("\n")[0]}`);

  /* 4) اختيار دفع + تأكيد الدفع (الإصلاح الجديد) */
  await p.evaluate(() => selectPaymentMethod("Binance Pay"));
  await sleep(800);
  await p.evaluate(() => confirmPaymentAction());
  await sleep(1500);
  note(`تأكيد الدفع: ${(dialogs[dialogs.length - 1] || "").split("\n")[0]}`);
  const serverOrders = await app.api("/api/my/orders", { token: await p.evaluate(() => localStorage.getItem("sawwiq_token")) });
  note(`حالة الطلب على السيرفر بعد التأكيد: ${serverOrders.json.orders[0].status} | الدفع: ${serverOrders.json.orders[0].payment}`);

  await p.evaluate(() => navigate("dashboard"));
  await sleep(1300);
  note(`العميل شايف: ${(await txt("#ordersTable"))?.slice(0, 120)}`);
  await shot("dashboard-after-confirm", true);

  /* 5) طلب خدمة إبداعية */
  await p.evaluate(() => navigate("creative"));
  await sleep(1200);
  await p.evaluate(() => {
    const tiers = [...document.querySelectorAll("#creativeGrid .tier")];
    tiers.find((t) => t.innerText.includes("هوية بصرية كاملة")).click();
  });
  await sleep(600);
  await p.type("#creativeBrand", "متجر التجربة");
  await p.type("#creativeBrief", "متجر عطور في طرابلس، محتاج هوية بصرية كاملة بأسلوب فاخر وبسيط مع تطبيقات على البطاقة والبروفايل.");
  await set("#creativeCountry", "ليبيا");
  await p.click("#creativeSubmit");
  await sleep(1800);
  note(`طلب الخدمة: ${(dialogs[dialogs.length - 1] || "").split("\n")[0]}`);
  await p.evaluate(() => navigate("dashboard"));
  await sleep(1200);
  note(`جدول الخدمات: ${await txt("#creativeOrdersTable")}`);
  await shot("dashboard-with-creative", true);

  /* 6) الخروج ثم دخول ببريد غلط الصيغة */
  await p.click("#logoutButton");
  await sleep(700);
  await p.evaluate(() => openAuthModal("login"));
  await sleep(400);
  note(`خانة البريد بعد الخروج: "${await p.$eval("#authEmailInput", (e) => e.value)}" (لازم تبقى فاضية)`);
  await set("#authEmailInput", "not-an-email");
  await set("#authPasswordInput", "x");
  await p.click("#authSubmit");
  await sleep(800);
  note(`رسالة بريد غلط: ${await txt("#authError")}`);
  await shot("email-format-error");

  /* 7) دخول بكلمة مرور غلط ثم الصح */
  await set("#authEmailInput", email);
  await set("#authPasswordInput", "WrongPass999");
  await p.click("#authSubmit");
  await sleep(1000);
  note(`كلمة مرور غلط: ${await txt("#authError")}`);
  await set("#authPasswordInput", password);
  await p.click("#authSubmit");
  await sleep(1400);
  note(`دخول صح: اللوحة؟ ${await p.evaluate(() => document.getElementById("dashboard").classList.contains("active"))}`);

  /* 8) استعادة كلمة المرور */
  await p.evaluate(() => { logout(); openAuthModal("login"); });
  await sleep(500);
  await set("#authEmailInput", email);
  await p.evaluate(() => startPasswordReset());
  await sleep(600);
  await p.click("#resetSubmit");
  await sleep(1200);
  const resetMail = [...app.mail.messages].reverse().find((m) => m.to === email && /استعادة/.test(m.subject));
  const resetCode = String(resetMail?.text || "").match(/\b(\d{6})\b/)?.[1];
  await set("#resetCodeInput", resetCode || "000000");
  await set("#resetPasswordInput", "NewPass12345!");
  await p.click("#resetSubmit");
  await sleep(1400);
  note(`استعادة: ${(dialogs[dialogs.length - 1] || "").split("\n")[0]} | رسالة اللوحة: "${await txt("#resetError")}" (لازم تبقى فاضية)`);
  await shot("reset-done");

  /* 9) دخول بالكلمة الجديدة + تغييرها */
  await set("#authEmailInput", email);
  await set("#authPasswordInput", "NewPass12345!");
  await p.click("#authSubmit");
  await sleep(1400);
  await p.evaluate(() => navigate("dashboard"));
  await sleep(800);
  await p.type("#currentPasswordInput", "NewPass12345!");
  await p.type("#newPasswordInput", "FinalPass12345!");
  await p.click("#changePasswordButton");
  await sleep(1400);
  note(`تغيير كلمة المرور: ${await txt("#passwordNote")}`);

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
