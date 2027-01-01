/**
 * لوحة الإدارة في الواجهة:
 * 1) زرار «الإدارة» بيظهر لحساب الأدمن بس (ومش للعميل).
 * 2) جدول طلبات الأدمن بيعرض كل الطلبات — طلبات العميل ماتمسحهوش.
 * 3) طلبات العميل في لوحته بتفضل بتاعته هو بس.
 * 4) الدور بيتحدّث من /api/auth/me عند التحميل من غير إعادة دخول.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { bootApp } from "./support/harness.js";
import { loadPuppeteer, hasChrome, startFrontend } from "./support/journey-page.js";

const puppeteer = await loadPuppeteer();
const frontend = await startFrontend();
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: frontend.origin } });
test.after(async () => {
  await app.close();
  frontend.close();
});

const ADMIN_ID = "22222222-2222-2222-2222-222222222222";
const PASSWORD = "Passw0rd123";

async function makeCustomer(tag) {
  const email = `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;
  const reg = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: tag, email, phone: "0910000000", country: "LY", password: PASSWORD }
  });
  assert.ok([200, 201].includes(reg.status), "التسجيل: " + reg.status);
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: PASSWORD } });
  assert.equal(login.status, 200);
  return { email, token: login.json.token, user: login.json.user };
}

async function makeOrder(token, name) {
  const created = await app.api("/api/orders", {
    method: "POST",
    token,
    body: { activityName: name, websiteUrl: "https://example.com", budget: 60, country: "LY", packageKey: "starter" }
  });
  assert.equal(created.status, 201, "إنشاء طلب: " + created.status + " " + created.text.slice(0, 120));
  const order = created.json.order || created.json;
  return String(order.orderCode || order.code || order.id);
}

test("لوحة الإدارة: الزرار للأدمن بس + الجدول بيعرض كل الطلبات + طلبات العميل لوحدها",
  { skip: !hasChrome() || !puppeteer ? "Chrome/puppeteer مش متاح" : false }, async () => {
  const html = await readFile(path.resolve("index.html"), "utf8");
  const patched = html.replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
  assert.ok(patched.includes(app.base), "لازم نستبدل API_BASE");
  frontend.setHtml(patched);

  const customer = await makeCustomer("adminnav");
  const other = await makeCustomer("other");
  const mineA = await makeOrder(customer.token, "طلب أول");
  const mineB = await makeOrder(customer.token, "طلب تاني");
  const theirs = await makeOrder(other.token, "طلب حد تاني");

  const mineList = await app.api("/api/my/orders", { token: customer.token });
  assert.equal(mineList.status, 200);
  assert.equal((mineList.json.orders || []).length, 2, "طلبات العميل عبر الـAPI: " + mineList.text.slice(0, 160));

  // حساب أدمن (زي اللي على السيرفر: الدور في app_metadata) — من غير طلبات شخصية
  app.supabase.users.set(ADMIN_ID, {
    id: ADMIN_ID,
    email: `boss${Date.now()}@example.com`,
    password: PASSWORD,
    user_metadata: { name: "مدير" },
    app_metadata: { sawwiq_role: "admin", email_verified_by_app: true, session_epoch: 0 },
    created_at: new Date().toISOString()
  });
  const adminLogin = await app.api("/api/auth/login", {
    method: "POST",
    body: { email: app.supabase.users.get(ADMIN_ID).email, password: PASSWORD }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.token;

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

    const seed = async (token, user, tag) => {
      await page.goto(`${frontend.origin}/?${tag}=1`, { waitUntil: "domcontentloaded" });
      await new Promise((r) => setTimeout(r, 600));
      await page.evaluate((t, u) => {
        localStorage.setItem("sawwiq_token", t);
        localStorage.setItem("sawwiq_user", JSON.stringify(u));
      }, token, user);
      await page.goto(`${frontend.origin}/?${tag}=2`, { waitUntil: "domcontentloaded" });
      await new Promise((r) => setTimeout(r, 2000));
    };

    // (1) العميل: مفيش زرار إدارة
    await seed(customer.token, customer.user, "cust");
    const customerNav = await page.$eval("#adminNav", (el) => getComputedStyle(el).display !== "none");
    assert.equal(customerNav, false, "زرار الإدارة مايظهرش للعميل");

    // (4) أدمن بيبدأ بدور قديم في المتصفح → /api/auth/me بيصحّحه
    await seed(adminToken, { ...customer.user, id: ADMIN_ID, name: "مدير", role: "customer" }, "adm");
    const adminNav = await page.$eval("#adminNav", (el) => getComputedStyle(el).display !== "none");
    assert.equal(adminNav, true, "زرار الإدارة لازم يظهر للأدمن بعد تحديث الدور");

    // (2) الزرار بيفتح اللوحة، والجدول فيه كل الطلبات (٣) رغم إن الأدمن ماعندوش طلبات
    await page.click("#adminNav");
    await new Promise((r) => setTimeout(r, 2500));
    const adminView = await page.evaluate(() => ({
      active: document.getElementById("admin")?.classList.contains("active"),
      count: document.getElementById("adminOrders")?.innerText.trim(),
      table: document.getElementById("adminTable")?.innerText || "",
      loginCard: (() => { const c = document.getElementById("adminLoginCard"); return c ? getComputedStyle(c).display !== "none" : null; })()
    }));
    assert.equal(adminView.active, true, "صفحة الإدارة لازم تفتح");
    assert.equal(adminView.loginCard, false, "مفيش كارت دخول لحساب أدمن");
    assert.equal(adminView.count, "3", "الجدول لازم يعرض ٣ طلبات: " + adminView.count);
    for (const code of [mineA, mineB, theirs]) {
      assert.ok(adminView.table.includes(code), `الطلب ${code} لازم يظهر في جدول الأدمن`);
    }

    // (3) العميل: طلباته هو بس، ومفيش أثر لطلبات غيره
    await seed(customer.token, customer.user, "cust2");
    await page.evaluate(() => navigate("dashboard"));
    let dash = "";
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500));
      dash = await page.evaluate(() => document.getElementById("ordersTable")?.innerText || "");
      if (dash.includes(mineA)) break;
    }

    assert.ok(dash.includes(mineA) && dash.includes(mineB), "طلبات العميل لازم تظهر في لوحته: " + dash.replace(/\s+/g, " ").slice(0, 200));
    assert.ok(!dash.includes(theirs), "طلب عميل تاني مايظهرش عند العميل");

    assert.deepEqual(pageErrors, [], "مفيش أخطاء JS في الصفحة");
  } finally {
    await browser.close();
  }
});
