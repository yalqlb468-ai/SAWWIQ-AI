/**
 * اختبارات جسر البريد — بترسل نفس شكل الطلب اللي تطبيق سَوِّق بيبعته
 * (بما فيه التوقيع والطابع الزمني)، ومزوّد Brevo بيتحاكى بسيرفر محلي.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createBridge, parseFrom, signBody, makeDailyCounter } from "../index.js";

const TOKEN = "bridge-token-1234567890";
const FROM = "SAWWIQ <no-reply@sawwiq.test>";
const DAY = () => new Date().toISOString().slice(0, 10);
const HERE = path.dirname(fileURLToPath(import.meta.url));

async function startFakeBrevo() {
  // lagSends: بيحاكي تأخير إحصائيات Brevo — العدد اللي بيرجعه أقل من الحقيقة
  const state = { calls: [], mode: "ok", statsMode: "ok", byDay: {}, lagSends: 0 };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/v3/smtp/statistics/aggregatedReport") {
      if (state.statsMode === "fail") {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ message: "boom" }));
      }
      const day = url.searchParams.get("startDate");
      const reported = Math.max(0, (state.byDay[day] || 0) - state.lagSends);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ range: day, requests: reported }));
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      state.calls.push({ headers: req.headers, body: JSON.parse(body || "{}") });
      if (state.mode === "fail") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ message: "invalid sender" }));
      }
      const day = DAY();
      state.byDay[day] = (state.byDay[day] || 0) + 1;
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ messageId: "<abc@sawwiq.test>" }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    state,
    url: `${base}/v3/smtp/email`,
    statsUrl: `${base}/v3/smtp/statistics/aggregatedReport`,
    close: () => server.close()
  };
}

async function startBridge(options) {
  const server = createBridge(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

// نفس اللي التطبيق بيعمله: توكن + توقيع + طابع زمني
function send(url, body, { token = TOKEN, timestamp, signature, extraHeaders = {} } = {}) {
  const raw = JSON.stringify(body);
  const ts = timestamp === undefined ? String(Math.floor(Date.now() / 1000)) : String(timestamp);
  const sig = signature === undefined ? signBody(token, ts, raw) : signature;
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "x-sawwiq-timestamp": ts,
      "x-sawwiq-signature": sig,
      ...extraHeaders
    },
    body: raw
  });
}

const mail = { from: FROM, to: "user@example.com", subject: "كود تأكيد", text: "الكود: 123456" };

test("parseFrom بيفهم الصيغتين", () => {
  assert.deepEqual(parseFrom("SAWWIQ <No-Reply@Sawwiq.test>"), { name: "SAWWIQ", email: "no-reply@sawwiq.test" });
  assert.deepEqual(parseFrom("no-reply@sawwiq.test"), { email: "no-reply@sawwiq.test" });
});

test("مفيش أي ترويسة يكتبها المستدعي بتأثر على قرار الجسر (ثابت في الكود)", async () => {
  const source = await readFile(path.join(HERE, "..", "index.js"), "utf8");
  const code = source
    .split("\n")
    .filter((line) => !line.trim().startsWith("*") && !line.trim().startsWith("//"))
    .join("\n");
  for (const header of ["x-forwarded-for", "cf-connecting-ip", "x-real-ip", "x-client-ip"]) {
    assert.equal(code.toLowerCase().includes(header), false, `الكود مابيقراش ${header}`);
  }
  assert.equal(/clientIp/.test(code), false, "مفيش أي منطق بيبني على عنوان الزائر");
  assert.equal(/req\.socket/.test(code), false, "ولا على عنوان الاتصال");
});

test("تبديل ترويسات الهوية ما بيغيّرش النتيجة: السقف الإجمالي هو اللي بيحدد", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN,
    globalPerMinute: 2, dailyCap: 100
  });
  try {
    const identities = [
      { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1" },
      { "cf-connecting-ip": "198.51.100.9", "x-forwarded-for": "2.2.2.2, 3.3.3.3" },
      { "cf-connecting-ip": "192.0.2.44", "x-real-ip": "4.4.4.4" }
    ];
    assert.equal((await send(bridge.url, { ...mail, to: "a@example.com" }, { extraHeaders: identities[0] })).status, 200);
    assert.equal((await send(bridge.url, { ...mail, to: "b@example.com" }, { extraHeaders: identities[1] })).status, 200);
    const third = await send(bridge.url, { ...mail, to: "c@example.com" }, { extraHeaders: identities[2] });
    assert.equal(third.status, 429, "تغيير الترويسات مابيفتحش سلّة جديدة");
    assert.equal((await third.json()).error, "service_rate_limited");
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("عدّاد اليوم بيتصفّر مع منتصف الليل UTC", () => {
  let at = Date.parse("2027-01-01T23:59:00Z");
  const counter = makeDailyCounter({ now: () => at });
  counter.bump();
  counter.bump();
  assert.equal(counter.value(), 2);
  at = Date.parse("2027-01-02T00:00:30Z");
  assert.equal(counter.value(), 0, "يوم جديد = عدّاد من أول وجديد");
});

test("الجسر: بيحوّل طلب سَوِّق لنداء Brevo صح", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN
  });
  try {
    const res = await send(bridge.url, mail);
    assert.equal(res.status, 200);
    assert.equal(brevo.state.calls.length, 1);
    const call = brevo.state.calls[0];
    assert.equal(call.headers["api-key"], "test-key");
    assert.deepEqual(call.body.sender, { name: "SAWWIQ", email: "no-reply@sawwiq.test" });
    assert.deepEqual(call.body.to, [{ email: "user@example.com" }]);
    assert.equal(call.body.subject, "كود تأكيد");
    assert.equal(call.body.textContent, "الكود: 123456");
    assert.equal((await res.json()).messageId, "<abc@sawwiq.test>");
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: توكن ناقص أو غلط → 401 من غير أي نداء للمزوّد", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN
  });
  try {
    assert.equal((await send(bridge.url, mail, { token: "" })).status, 401);
    assert.equal((await send(bridge.url, mail, { token: "wrong-token" })).status, 401);
    assert.equal(brevo.state.calls.length, 0);
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: توقيع ناقص أو غلط → 401، وطابع زمني قديم → 401", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN
  });
  try {
    assert.equal((await send(bridge.url, mail, { signature: "" })).status, 401);
    assert.equal((await send(bridge.url, mail, { signature: "deadbeef" })).status, 401);
    const old = Math.floor(Date.now() / 1000) - 600; // ١٠ دقايق
    const stale = await send(bridge.url, mail, { timestamp: old });
    assert.equal(stale.status, 401);
    assert.equal((await stale.json()).error, "invalid_signature");
    assert.equal(brevo.state.calls.length, 0, "مفيش أي نداء للمزوّد في كل الحالات");
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: السقف اليومي بيقفل الإرسال وبيبان في /health", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 2
  });
  try {
    assert.equal((await send(bridge.url, { ...mail, to: "a@example.com" })).status, 200);
    assert.equal((await send(bridge.url, { ...mail, to: "b@example.com" })).status, 200);
    const third = await send(bridge.url, { ...mail, to: "c@example.com" });
    assert.equal(third.status, 429);
    const body = await third.json();
    assert.equal(body.error, "daily_cap_reached");
    assert.equal(body.source, "brevo");
    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.sentToday, 2);
    assert.equal(health.dailyCap, 2);
    assert.equal(health.dailySource, "brevo");
    assert.equal(health.usageVerified, true);
    assert.equal(health.providerRequestsToday, 2);
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("السقف اليومي بيعيش بعد إعادة التشغيل وبيتشارك بين نسختين", async () => {
  const brevo = await startFakeBrevo();
  const options = {
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 3
  };
  const first = await startBridge(options);
  const second = await startBridge(options); // نسخة تانية بنفس الإعدادات (عدّاد ذاكرة منفصل)
  try {
    assert.equal((await send(first.url, { ...mail, to: "a@example.com" })).status, 200);
    assert.equal((await send(first.url, { ...mail, to: "b@example.com" })).status, 200);
    assert.equal((await send(second.url, { ...mail, to: "c@example.com" })).status, 200, "النسخة التانية شايفة اللي اتبعت");
    const overSecond = await send(second.url, { ...mail, to: "d@example.com" });
    assert.equal(overSecond.status, 429, "النسخة التانية عارفة إن السقف اتوصله");

    // إعادة تشغيل: نسخة جديدة تمامًا، عدّاد الذاكرة بتاعها صفر
    const restarted = await startBridge(options);
    try {
      const health = await (await fetch(`${restarted.url}/health`)).json();
      assert.equal(health.memorySentToday, 0, "الذاكرة اتصفّرت زي أي إعادة تشغيل");
      assert.equal(health.sentToday, 3, "بس العدّاد رجع من Brevo");
      assert.equal(health.dailySource, "brevo");
      assert.equal((await send(restarted.url, { ...mail, to: "e@example.com" })).status, 429);
    } finally {
      restarted.server.close();
    }
  } finally {
    first.server.close();
    second.server.close();
    brevo.close();
  }
});

test("لو Brevo مش متاح: الجسر مابيبعتش خالص (503 usage_unverified)", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.statsMode = "fail";
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 250
  });
  try {
    const refused = await send(bridge.url, mail);
    assert.equal(refused.status, 503, "مفيش إرسال على أمل إن الرقم صح");
    const body = await refused.json();
    assert.equal(body.error, "usage_unverified");
    assert.equal(body.reason, "stats_500");
    assert.equal(brevo.state.calls.length, 0, "ولا رسالة واحدة وصلت للمزوّد");
    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.usageVerified, false);
    assert.equal(health.dailySource, "unverified");
    assert.equal(health.sentToday, null);
    assert.equal(health.statsError, "stats_500");
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("لو إحصائيات Brevo بترجع تأخير: عدّاد الذاكرة بيسدّ الفجوة في نفس العملية", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.lagSends = 5; // المزوّد بيقول 0 دايمًا
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 2
  });
  try {
    assert.equal((await send(bridge.url, { ...mail, to: "a@example.com" })).status, 200);
    assert.equal((await send(bridge.url, { ...mail, to: "b@example.com" })).status, 200);
    const third = await send(bridge.url, { ...mail, to: "c@example.com" });
    assert.equal(third.status, 429, "التأخير مش بيفتح إرسال زيادة");
    assert.equal(brevo.state.calls.length, 2);
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("طلبين متزامنين مايعدّوش آخر مكان في السقف مع بعض", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.lagSends = 5; // الإحصائيات متأخرة، فالذاكرة والقفل هما اللي بيحميوا
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 1
  });
  try {
    const [first, second] = await Promise.all([
      send(bridge.url, { ...mail, to: "a@example.com" }),
      send(bridge.url, { ...mail, to: "b@example.com" })
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 429], "واحد بس اللي بيعدي");
    assert.equal(brevo.state.calls.length, 1, "رسالة واحدة بس وصلت للمزوّد");
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: سقف المستلم الواحد في الساعة", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 100
  });
  try {
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await send(bridge.url, { ...mail, to: "spam@example.com" })).status, 200);
    }
    const blocked = await send(bridge.url, { ...mail, to: "spam@example.com" });
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error, "recipient_rate_limited");
    // مستلم تاني لسه بيعدي
    assert.equal((await send(bridge.url, { ...mail, to: "other@example.com" })).status, 200);
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: بيانات ناقصة 400، ومرسل غير مسموح 403", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN,
    allowFrom: "no-reply@sawwiq.test"
  });
  try {
    assert.equal((await send(bridge.url, { from: FROM, to: "user@example.com", subject: "s" })).status, 400);
    assert.equal((await send(bridge.url, { from: FROM, to: "not-an-email", subject: "s", text: "t" })).status, 400);
    assert.equal((await send(bridge.url, { from: "other@evil.test", to: "user@example.com", subject: "s", text: "t" })).status, 403);
    assert.equal(brevo.state.calls.length, 0);
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: فشل المزوّد 502، ومفيش مفتاح 503", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN
  });
  const unconfigured = await startBridge({
    brevoApiKey: "", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN
  });
  try {
    brevo.state.mode = "fail";
    const failed = await send(bridge.url, mail);
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, "provider_failed");
    assert.equal((await send(unconfigured.url, mail)).status, 503);
  } finally {
    bridge.server.close();
    unconfigured.server.close();
    brevo.close();
  }
});

test("الجسر: /health بيرد من غير توكن", async () => {
  const bridge = await startBridge({
    brevoApiKey: "k", brevoUrl: "http://127.0.0.1:9/x", statsUrl: "http://127.0.0.1:9/s", bridgeToken: TOKEN
  });
  try {
    const res = await fetch(`${bridge.url}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.configured, true);
    assert.equal(body.dailyCap > 0, true);
    assert.equal(body.globalPerMinute > 0, true);
    assert.equal(body.usageVerified, false, "المزوّد مش متاح فالحالة بتقول كده");
  } finally {
    bridge.server.close();
  }
});
