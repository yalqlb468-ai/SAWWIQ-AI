/**
 * اختبارات جسر البريد — بترسل نفس شكل الطلب اللي تطبيق سَوِّق بيبعته،
 * ومزوّد Brevo بيتحاكى بسيرفر محلي (مفيش أي اتصال حقيقي ولا مفتاح).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createBridge, parseFrom } from "../index.js";

const TOKEN = "bridge-token-1234567890";
const FROM = "SAWWIQ <no-reply@sawwiq.test>";

// مزوّد وهمي: بيسجّل الطلب الأخير ويرد زي Brevo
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

const send = (url, body, token = TOKEN) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });

test("parseFrom بيفهم الصيغتين", () => {
  assert.deepEqual(parseFrom("SAWWIQ <No-Reply@Sawwiq.test>"), { name: "SAWWIQ", email: "no-reply@sawwiq.test" });
  assert.deepEqual(parseFrom("no-reply@sawwiq.test"), { email: "no-reply@sawwiq.test" });
});

test("الجسر: بيحوّل طلب سَوِّق لنداء Brevo صح", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN });
  try {
    const res = await send(bridge.url, { from: FROM, to: "user@example.com", subject: "كود تأكيد", text: "الكود: 123456" });
    assert.equal(res.status, 200);
    assert.equal(brevo.state.calls.length, 1);
    const call = brevo.state.calls[0];
    assert.equal(call.headers["api-key"], "test-key", "المفتاح بيتبعت في هيدر api-key");
    assert.deepEqual(call.body.sender, { name: "SAWWIQ", email: "no-reply@sawwiq.test" });
    assert.deepEqual(call.body.to, [{ email: "user@example.com" }]);
    assert.equal(call.body.subject, "كود تأكيد");
    assert.equal(call.body.textContent, "الكود: 123456");
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.messageId, "<abc@sawwiq.test>");
  } finally {
    bridge.server.close();
    brevo.close();
  }
});

test("الجسر: من غير توكن 401، وتوكن غلط 401", async () => {
  const brevo = await startFakeBrevo();
  const bridge = await startBridge({ brevoApiKey: "test-key", brevoUrl: brevo.url, bridgeToken: TOKEN });
  try {
    const body = { from: FROM, to: "user@example.com", subject: "s", text: "t" };
    assert.equal((await send(bridge.url, body, "")).status, 401);
    assert.equal((await send(bridge.url, body, "wrong-token")).status, 401);
    assert.equal(brevo.state.calls.length, 0, "مفيش أي نداء للمزوّد");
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
    const failed = await send(bridge.url, { from: FROM, to: "user@example.com", subject: "s", text: "t" });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, "provider_failed");

    const missing = await send(unconfigured.url, { from: FROM, to: "user@example.com", subject: "s", text: "t" });
    assert.equal(missing.status, 503);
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
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.configured, true);
  } finally {
    bridge.server.close();
  }
});
