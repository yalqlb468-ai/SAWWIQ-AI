/**
 * اختبارات جسر البريد — بترسل نفس شكل الطلب اللي تطبيق سَوِّق بيبعته
 * (بما فيه التوقيع والطابع الزمني)، ومزوّد Brevo بيتحاكى بسيرفر محلي.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createBridge, parseFrom, clientIp, signBody } from "../index.js";

const TOKEN = "bridge-token-1234567890";
const FROM = "SAWWIQ <no-reply@sawwiq.test>";

async function startFakeBrevo() {
  const state = { calls: [], mode: "ok" };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      state.calls.push({ headers: req.headers, body: JSON.parse(body || "{}") });
      if (state.mode === "fail") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ message: "invalid sender" }));
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ messageId: "<abc@sawwiq.test>" }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { state, url: `http://127.0.0.1:${server.address().port}/v3/smtp/email`, close: () => server.close() };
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

test("clientIp بياخد آخر عنوان في X-Forwarded-For (اللي بيضيفه Render)", () => {
  const req = { headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" }, socket: { remoteAddress: "10.0.0.1" } };
  assert.equal(clientIp(req), "5.6.7.8");
  const spoofed = { headers: { "x-forwarded-for": "9.9.9.9, 5.6.7.8" }, socket: { remoteAddress: "10.0.0.1" } };
  assert.equal(clientIp(spoofed), "5.6.7.8", "العنوان المزوّر في الأول مابيتاخدش");
  const none = { headers: {}, socket: { remoteAddress: "10.0.0.1" } };
  assert.equal(clientIp(none), "10.0.0.1");
});

test("الجسر: بيحوّل طلب سَوِّق لنداء Brevo صح", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN });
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
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN });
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
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN });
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
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN, dailyCap: 2 });
  try {
    assert.equal((await send(bridge.url, { ...mail, to: "a@example.com" })).status, 200);
    assert.equal((await send(bridge.url, { ...mail, to: "b@example.com" })).status, 200);
    const third = await send(bridge.url, { ...mail, to: "c@example.com" });
    assert.equal(third.status, 429);
    assert.equal((await third.json()).error, "daily_cap_reached");
    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.sentToday, 2);
    assert.equal(health.dailyCap, 2);
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: سقف المستلم الواحد في الساعة", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN, dailyCap: 100 });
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
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN, allowFrom: "no-reply@sawwiq.test" });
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
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN });
  const unconfigured = await startBridge({ brevoApiKey: "", brevoUrl: brevo.url, bridgeToken: TOKEN });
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
  const bridge = await startBridge({ brevoApiKey: "k", brevoUrl: "http://127.0.0.1:9/x", bridgeToken: TOKEN });
  try {
    const res = await fetch(`${bridge.url}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.configured, true);
    assert.equal(body.dailyCap > 0, true);
  } finally {
    bridge.server.close();
  }
});
