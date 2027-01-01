/**
 * فورم التسجيل: كود الدولة بيتحط لوحده حسب البلد، والعميل بيكتب الأرقام بس،
 * والتحقق بيقبل الأرقام ويرفض القصير برسالة مفهومة.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { bootApp } from "./support/harness.js";
import { loadPuppeteer, hasChrome, startFrontend } from "./support/journey-page.js";

const puppeteer = await loadPuppeteer();
const frontend = await startFrontend();
const app = await bootApp({ meta: false, env: { SAWWIQ_EXTRA_ORIGINS: frontend.origin } });

test.after(async () => {
  await app.close();
  frontend.close();
});

test("التسجيل: كود الدولة تلقائي + أرقام بس + رسالة خطأ واضحة", { skip: !hasChrome() || !puppeteer ? "Chrome/puppeteer مش متاح" : false }, async () => {
  const html = await readFile(path.resolve("index.html"), "utf8");
  const patched = html.replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  assert.ok(patched.includes(app.base), "لازم نستبدل API_BASE");
  frontend.setHtml(patched);

  const browser = await puppeteer.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: "new",
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });
  try {
    const page = await browser.newPage();
    await page.setDefaultTimeout(20000);
    await page.setViewport({ width: 390, height: 844 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("dialog", async (dialog) => { try { await dialog.accept(); } catch { /* تجاهل */ } });
    await page.goto(`${frontend.origin}/`, { waitUntil: "domcontentloaded" });
    await new Promise((r) => setTimeout(r, 1000));
    await page.evaluate(() => openAuthModal("register"));
    await new Promise((r) => setTimeout(r, 400));

    // 1) كود الدولة بيتغير مع البلد
    const codes = {};
    for (const country of ["مصر", "ليبيا", "الأردن"]) {
      codes[country] = await page.evaluate((c) => {
        const sel = document.getElementById("authCountryInput");
        sel.value = c;
        sel.dispatchEvent(new Event("change"));
        return document.getElementById("authPhoneCodeInput").value;
      }, country);
    }
    assert.equal(codes["مصر"], "+20", "مصر = +20");
    assert.equal(codes["ليبيا"], "+218", "ليبيا = +218");
    assert.equal(codes["الأردن"], "+962", "الأردن = +962");

    // 2) رقم قصير → رسالة خطأ مفهومة
    const shortResult = await page.evaluate(async () => {
      const set = (id, v) => { document.getElementById(id).value = v; };
      set("authNameInput", "فحص الرقم");
      set("authEmailInput", `short${Date.now()}@example.com`);
      set("authPasswordInput", "TestPass123!");
      set("authPassword2Input", "TestPass123!");
      const sel = document.getElementById("authCountryInput");
      sel.value = "مصر"; sel.dispatchEvent(new Event("change"));
      set("authPhoneInput", "123");
      await handleLogin();
      return document.getElementById("authError").innerText.trim();
    });
    assert.ok(shortResult.includes("6 و12 رقم"), "رسالة الخطأ توضح الطول المطلوب: " + shortResult);

    // 3) أرقام بس → الرقم بيتبعت دولي كامل
    const email = `phoneok${Date.now()}@example.com`;
    const okResult = await page.evaluate(async (mail) => {
      const set = (id, v) => { document.getElementById(id).value = v; };
      set("authEmailInput", mail);
      set("authPhoneInput", "911234567");
      await handleLogin();
      const stored = JSON.parse(localStorage.getItem("sawwiq_user") || "null");
      return { phone: stored && stored.phone, token: Boolean(localStorage.getItem("sawwiq_token")) };
    }, email);
    assert.equal(okResult.token, true, "التسجيل لازم ينجح بالأرقام بس");
    assert.equal(okResult.phone, "+20911234567", "الرقم لازم يتجمّع بكود الدولة: " + okResult.phone);

    // 4) لو كتب الكود بنفسه، ميتكررش
    const doubled = await page.evaluate(async () => {
      localStorage.removeItem("sawwiq_token");
      localStorage.removeItem("sawwiq_user");
      await openAuthModal("register");
      document.getElementById("authNameInput").value = "فحص التكرار";
      document.getElementById("authEmailInput").value = `nodouble${Date.now()}@example.com`;
      document.getElementById("authPasswordInput").value = "TestPass123!";
      document.getElementById("authPassword2Input").value = "TestPass123!";
      const sel = document.getElementById("authCountryInput");
      sel.value = "مصر"; sel.dispatchEvent(new Event("change"));
      document.getElementById("authPhoneInput").value = "+201234567890";
      await handleLogin();
      const stored = JSON.parse(localStorage.getItem("sawwiq_user") || "null");
      return stored && stored.phone;
    });
    assert.equal(doubled, "+201234567890", "الكود مايتكررش: " + doubled);

    // 5) الصفر المحلي في أول الرقم بيتشال — مصر (+20) وليبيا (+218)
    const leadingZero = await page.evaluate(async () => {
      const out = {};
      const cases = [["مصر", "0100000123"], ["ليبيا", "0910000123"]];
      for (const [country, typed] of cases) {
        localStorage.removeItem("sawwiq_token");
        localStorage.removeItem("sawwiq_user");
        await openAuthModal("register");
        document.getElementById("authNameInput").value = "فحص الصفر";
        document.getElementById("authEmailInput").value =
          `zero${country === "مصر" ? "eg" : "ly"}${Date.now()}@example.com`;
        document.getElementById("authPasswordInput").value = "TestPass123!";
        document.getElementById("authPassword2Input").value = "TestPass123!";
        const sel = document.getElementById("authCountryInput");
        sel.value = country; sel.dispatchEvent(new Event("change"));
        document.getElementById("authPhoneInput").value = typed;
        await handleLogin();
        const stored = JSON.parse(localStorage.getItem("sawwiq_user") || "null");
        out[country] = stored && stored.phone;
      }
      return out;
    });
    assert.equal(leadingZero["مصر"], "+20100000123", "صفر مصر لازم يتشال: " + leadingZero["مصر"]);
    assert.equal(leadingZero["ليبيا"], "+218910000123", "صفر ليبيا لازم يتشال: " + leadingZero["ليبيا"]);

    assert.deepEqual(pageErrors, [], "مفيش أخطاء JS في الصفحة");
  } finally {
    await browser.close();
  }
});
