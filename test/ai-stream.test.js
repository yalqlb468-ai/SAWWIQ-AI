/**
 * المساعد الذكي: الرد العادي، الرد المتدفق، وحدود التحقق.
 * المزوّد وهمي محلي (بيحاكي Groq) عشان القياس يبقى ثابت وقابل للتكرار.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { bootApp } from "./support/harness.js";

const seen = [];
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body || "{}");
  seen.push(payload);

  const lastUser = String(payload.messages?.[payload.messages.length - 1]?.content || "");
  if (lastUser.includes("FAIL_PROVIDER")) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "provider_down" } }));
    return;
  }

  const text = "نصيحة سريعة: ابدأ بميزانية صغيرة واختبر ثلاث صور إعلانية.";

  if (payload.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const word of text.split(" ")) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word + " " } }] })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    choices: [{ message: { role: "assistant", content: text } }],
    usage: { prompt_tokens: 10, completion_tokens: 20 }
  }));
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");

const ORIGIN = "http://127.0.0.1:8080";
const app = await bootApp({
  meta: false,
  mail: false,
  env: {
    SAWWIQ_GROQ_KEY: "mock-key",
    SAWWIQ_GROQ_BASE_URL: `http://127.0.0.1:${provider.address().port}`,
    SAWWIQ_AI_MAX_TOKENS: "777",
    SAWWIQ_AI_PER_MINUTE: "100",
    SAWWIQ_AI_PER_DAY: "100",
    SAWWIQ_AI_GLOBAL_PER_DAY: "1000"
  }
});

test.after(async () => {
  await app.close();
  await new Promise((resolve) => provider.close(resolve));
});

// المساعد للمسجلين بس — بنسجل عميل مرة واحدة ونستخدم توكنه
let sessionToken = null;
async function session() {
  if (sessionToken) return sessionToken;
  const reg = await app.register(`ai${Date.now()}@example.com`, "CustPass12345!");
  assert.equal(reg.status, 201, reg.text);
  sessionToken = reg.json.token;
  return sessionToken;
}

const ask = async (body, origin = ORIGIN) => app.api("/api/ai", { method: "POST", body, origin, token: await session() });

const askStream = async (body, origin = ORIGIN) => app.api("/api/ai/stream", { method: "POST", body, origin, token: await session() });

test("الرد العادي: 200 ونص الرد", async () => {
  const res = await ask({ message: "أفكار إعلانية لمتجر ملابس" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.success, true);
  assert.ok(res.json.reply.includes("نصيحة"));
});

test("الرسالة بتوصل للمزوّد زي ما هي — بدون أي برومبت مكرر من المتصفح", async () => {
  const question = "أفكار إعلانية لمتجر ملابس";
  await ask({ message: question });
  const last = seen[seen.length - 1];
  assert.equal(last.messages.length, 2, "رسالة نظام + رسالة مستخدم");
  assert.equal(last.messages[0].role, "system");
  assert.equal(last.messages[1].role, "user");
  assert.equal(last.messages[1].content, question, "مفيش نص إضافي ملزوق في رسالة العميل");
});

test("حد الرموز والموديل بيقبلوا الضبط من البيئة", async () => {
  await ask({ message: "اختبار الإعدادات" });
  const last = seen[seen.length - 1];
  assert.equal(last.max_tokens, 777);
  assert.equal(last.model, "openai/gpt-oss-120b");
});

test("الرد المتدفق: نوع الرد SSE وبيرجّع أجزاء نصية", async () => {
  const res = await askStream({ message: "أفكار إعلانية لمتجر ملابس" });
  assert.equal(res.status, 200);
  assert.ok(String(res.headers.get("content-type")).includes("text/event-stream"));

  const frames = res.text.split("\n\n").filter((f) => f.startsWith("data:"));
  const deltas = frames
    .map((f) => { try { return JSON.parse(f.slice(5).trim()); } catch { return null; } })
    .filter((p) => p && p.delta)
    .map((p) => p.delta);
  assert.ok(deltas.length > 3, "أجزاء متعددة");
  const joined = deltas.join("");
  assert.ok(joined.includes("نصيحة سريعة"));
  assert.ok(res.text.includes('"done":true'), "إشارة انتهاء الرد");
});

test("المزوّد بيستلم stream:true في مسار التدفق", async () => {
  await askStream({ message: "اختبار التدفق" });
  const last = seen[seen.length - 1];
  assert.equal(last.stream, true);
  assert.equal(last.max_tokens, 777);
});

test("رسالة فاضية: 400", async () => {
  const res = await ask({ message: "   " });
  assert.equal(res.status, 400);
});

test("رسالة طويلة جدًا: 400", async () => {
  const res = await ask({ message: "ا".repeat(6001) });
  assert.equal(res.status, 400);
});

test("بدون Origin مسموح: 403 (نفس الحماية القديمة)", async () => {
  const res = await app.api("/api/ai/stream", { method: "POST", body: { message: "اختبار" } });
  assert.equal(res.status, 403);
});

test("فشل المزوّد في التدفق: رسالة خطأ نظيفة بدون انهيار", async () => {
  const res = await app.api("/api/ai/stream", {
    method: "POST",
    origin: ORIGIN,
    token: await session(),
    body: { message: "FAIL_PROVIDER اختبار فشل المزوّد" }
  });
  assert.equal(res.status, 200);
  assert.ok(res.text.includes("error"), res.text.slice(0, 200));
  assert.ok(!res.text.includes("provider_down"), "مفيش تفاصيل داخلية للمزوّد");
});

test("زائر غير مسجل: المساعد مقفول 401 — مش بيستهلك Groq", async () => {
  const before = seen.length;
  const plain = await app.api("/api/ai", { method: "POST", origin: ORIGIN, body: { message: "أفكار إعلانية" } });
  assert.equal(plain.status, 401, plain.text);
  const stream = await app.api("/api/ai/stream", { method: "POST", origin: ORIGIN, body: { message: "أفكار إعلانية" } });
  assert.equal(stream.status, 401, stream.text);
  assert.equal(seen.length, before, "مفيش أي طلب وصل لمزوّد الذكاء الاصطناعي");
});

test("عميل مسجل: المساعد شغال عادي (200)", async () => {
  const res = await ask({ message: "أفكار إعلانية لمتجر ملابس" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.success, true);
});
