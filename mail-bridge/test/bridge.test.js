/**
 * اختبارات جسر البريد — بترسل نفس شكل الطلب اللي تطبيق سَوِّق بيبعته
 * (بما فيه التوقيع والطابع الزمني)، ومزوّد Brevo بيتحاكى بسيرفر محلي.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import { createBridge, parseFrom, clientIp, signBody, makeDailyCounter } from "../index.js";

const TOKEN = "bridge-token-1234567890";
const FROM = "SAWWIQ <no-reply@sawwiq.test>";
const DAY = () => new Date().toISOString().slice(0, 10);

async function startFakeBrevo() {
  const state = { calls: [], mode: "ok", statsMode: "ok", byDay: {} };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    // إحصائيات Brevo: عدد الرسائل النهاردة (المصدر الدائم للعدّاد)
    if (url.pathname === "/v3/smtp/statistics/aggregatedReport") {
      if (state.statsMode === "fail") {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ message: "boom" }));
      }
      const day = url.searchParams.get("startDate");
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ range: day, requests: state.byDay[day] || 0 }));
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

/**
 * محاكاة الحافة اللي قدام الجسر: Cloudflare → Render.
 * - mode "reject": لو العميل بعت cf-connecting-ip بنفسه → 403 (زي كلاودفلير بالظبط)
 * - mode "overwrite": بيمسح القيمة الجاية ويحط عنوان العميل الحقيقي
 * وفي الحالتين بيضيف عنوان العميل في آخر X-Forwarded-For (كلاودفلير بيضيف مش بيستبدل).
 */
async function startEdge({ target, mode = "reject", clientIp: edgeClientIp = "203.0.113.7" }) {
  const seen = [];
  const server = createServer((req, res) => {
    const supplied = req.headers["cf-connecting-ip"];
    if (mode === "reject" && supplied) {
      seen.push({ path: req.url, rejected: true, supplied });
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("error code: 1000");
    }
    const incoming = String(req.headers["x-forwarded-for"] || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    // وضع "append-self": الحافة بتحط عنوان نفسها في آخر السلسلة كمان
    // (يعني آخر عنوان في XFF = عنوان الحافة المشترك، مش العميل)
    const who = mode === "append-self" ? String(req.headers["x-test-client"] || edgeClientIp) : edgeClientIp;
    const chain = mode === "append-self" ? [...incoming, who, "10.0.0.5"] : [...incoming, who];
    const headers = {
      ...req.headers,
      "cf-connecting-ip": who,
      "x-forwarded-for": chain.join(", ")
    };
    seen.push({ path: req.url, rejected: false, forwardedFor: headers["x-forwarded-for"] });
    const proxied = httpRequest(target + req.url, { method: req.method, headers }, (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    });
    proxied.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(proxied);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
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

test("clientIp: cf-connecting-ip هي المصدر، وX-Forwarded-For مش موثوق", () => {
  // كلاودفلير كتب العنوان الحقيقي، والعميل حطّ عنوان في XFF — بناخد بتاع كلاودفلير
  const viaCloudflare = {
    headers: { "cf-connecting-ip": "198.51.100.9", "x-forwarded-for": "9.9.9.9, 8.8.8.8" },
    socket: { remoteAddress: "10.0.0.1" }
  };
  assert.equal(clientIp(viaCloudflare), "198.51.100.9");

  // ترويسة كلاودفلير بقيمة مش IP → بتترمي، ونرجع لآخر عنوان في XFF
  const bogus = {
    headers: { "cf-connecting-ip": "not-an-ip", "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
    socket: { remoteAddress: "10.0.0.1" }
  };
  assert.equal(clientIp(bogus), "5.6.7.8");

  // مفيش أي ترويسة → عنوان الاتصال
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: "10.0.0.1" } }), "10.0.0.1");
  // IPv6 mapped بيتظبط
  assert.equal(clientIp({ headers: { "cf-connecting-ip": "::ffff:203.0.113.5" }, socket: {} }), "203.0.113.5");
});

test("clientIp: تزوير X-Forwarded-For مش بيغيّر العنوان اللي الحد بيحسب عليه", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, perMinute: 3
  });
  // حافة بتحط عنوان العميل الحقيقي في cf-connecting-ip وبتضيفه آخر XFF
  const edge = await startEdge({ target: bridge.url, mode: "overwrite", clientIp: "203.0.113.7" });
  try {
    // كل طلب بيدّعي عنوان مختلف في XFF — لو الحد بيقرا XFF كان كل طلب خد سلّة جديدة
    for (let i = 1; i <= 3; i += 1) {
      const res = await send(edge.url, { ...mail, to: `user${i}@example.com` }, {
        extraHeaders: { "x-forwarded-for": `10.10.10.${i}, 172.16.0.${i}` }
      });
      assert.equal(res.status, 200, `الطلب ${i} المفروض يعدي`);
    }
    const blocked = await send(edge.url, { ...mail, to: "user4@example.com" }, {
      extraHeaders: { "x-forwarded-for": "10.10.10.99" }
    });
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error, "too_many_requests", "نفس السلّة رغم تغيير العنوان المزوّر");
  } finally {
    bridge.server.close();
    edge.close();
    brevo.close();
  }
});

test("لو آخر عنوان في XFF بقى عنوان الحافة المشترك: كل عميل ليه سلّته", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, perMinute: 3
  });
  const edge = await startEdge({ target: bridge.url, mode: "append-self" });
  try {
    // العميل الأول بيستهلك سلّته بالكامل
    for (let i = 0; i < 3; i += 1) {
      const res = await send(edge.url, { ...mail, to: `c1-${i}@example.com` }, {
        extraHeaders: { "x-test-client": "203.0.113.7" }
      });
      assert.equal(res.status, 200);
    }
    const sameClient = await send(edge.url, { ...mail, to: "c1-x@example.com" }, {
      extraHeaders: { "x-test-client": "203.0.113.7" }
    });
    assert.equal(sameClient.status, 429, "نفس العميل اتقفل");
    // عميل تاني من نفس الحافة لازم يعدي — لو كنا بنقرا آخر عنوان في XFF
    // كان اتحسب على عنوان الحافة المشترك واتقفل ظلم
    const otherClient = await send(edge.url, { ...mail, to: "c2@example.com" }, {
      extraHeaders: { "x-test-client": "198.51.100.20" }
    });
    assert.equal(otherClient.status, 200, "عميل تاني ليه سلّة لوحده");
  } finally {
    bridge.server.close();
    edge.close();
    brevo.close();
  }
});

test("تزوير cf-connecting-ip نفسه بيترفض عند الحافة (403) ومابيوصلش الجسر", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN
  });
  const edge = await startEdge({ target: bridge.url, mode: "reject" });
  try {
    const forged = await send(edge.url, mail, { extraHeaders: { "cf-connecting-ip": "1.2.3.4" } });
    assert.equal(forged.status, 403);
    assert.equal(brevo.state.calls.length, 0, "الطلب المزوّر ماوصلش Brevo");
    assert.equal(edge.seen[0].rejected, true);
    // من غير تزوير بيعدي عادي
    const clean = await send(edge.url, mail);
    assert.equal(clean.status, 200);
  } finally {
    bridge.server.close();
    edge.close();
    brevo.close();
  }
});

test("سقف الخدمة في الدقيقة بيشتغل حتى لو العنوان بيتغيّر مع كل طلب", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN,
    perMinute: 100, globalPerMinute: 3, dailyCap: 100
  });
  try {
    for (let i = 1; i <= 3; i += 1) {
      const res = await send(bridge.url, { ...mail, to: `g${i}@example.com` }, {
        extraHeaders: { "cf-connecting-ip": `198.51.100.${i}` }
      });
      assert.equal(res.status, 200);
    }
    const blocked = await send(bridge.url, { ...mail, to: "g4@example.com" }, {
      extraHeaders: { "cf-connecting-ip": "198.51.100.99" }
    });
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error, "service_rate_limited");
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

test("لو إحصائيات Brevo وقعت: بنكمل بعدّاد الذاكرة وبنقولها في /health", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.statsMode = "fail";
  const bridge = await startBridge({
    brevoApiKey: "test-key", brevoUrl: brevo.url, statsUrl: brevo.statsUrl, bridgeToken: TOKEN, dailyCap: 1
  });
  try {
    assert.equal((await send(bridge.url, { ...mail, to: "a@example.com" })).status, 200);
    const blocked = await send(bridge.url, { ...mail, to: "b@example.com" });
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).source, "memory");
    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.dailySource, "memory");
    assert.equal(health.statsError, "stats_500");
    assert.equal(health.sentToday, 1);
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
    assert.equal(body.ipHeader, "cf-connecting-ip");
    assert.equal(body.globalPerMinute > 0, true);
  } finally {
    bridge.server.close();
  }
});
