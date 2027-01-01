/**
 * الإرسال المباشر عبر Brevo من داخل التطبيق (بدون جسر):
 * السقوف، الفشل المغلق، والتكامل مع مسار كود التأكيد.
 * مفيش أي اتصال حقيقي — مزوّد وهمي محلي.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createMailer, parseFrom } from "../mailer.js";
import { bootApp } from "./support/harness.js";

const DAY = () => new Date().toISOString().slice(0, 10);
const FROM = "SAWWIQ <no-reply@sawwiq.test>";

async function startFakeBrevo() {
  const state = { mails: [], statsMode: "ok", byDay: {}, lagSends: 0 };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/v3/smtp/statistics/aggregatedReport") {
      if (state.statsMode === "fail") {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ message: "down" }));
      }
      const day = url.searchParams.get("startDate");
      const reported = Math.max(0, (state.byDay[day] || 0) - state.lagSends);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ range: day, requests: reported }));
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      state.mails.push({ headers: req.headers, body: parsed });
      const day = DAY();
      state.byDay[day] = (state.byDay[day] || 0) + 1;
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ messageId: "<m@sawwiq.test>" }));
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

function mailerFor(brevo, over = {}) {
  return createMailer({
    brevoApiKey: "test-key",
    brevoUrl: brevo.url,
    statsUrl: brevo.statsUrl,
    from: FROM,
    ...over
  });
}

test("parseFrom بيفهم الصيغتين", () => {
  assert.deepEqual(parseFrom("SAWWIQ <No-Reply@Sawwiq.test>"), { name: "SAWWIQ", email: "no-reply@sawwiq.test" });
  assert.deepEqual(parseFrom("no-reply@sawwiq.test"), { email: "no-reply@sawwiq.test" });
});

test("بيبعت لـBrevo بالشكل الصح", async () => {
  const brevo = await startFakeBrevo();
  const mailer = mailerFor(brevo);
  try {
    const result = await mailer.send({ to: "User@Example.com", subject: "كود", text: "الكود: 123456" });
    assert.equal(brevo.state.mails.length, 1);
    const call = brevo.state.mails[0];
    assert.equal(call.headers["api-key"], "test-key");
    assert.deepEqual(call.body.sender, { name: "SAWWIQ", email: "no-reply@sawwiq.test" });
    assert.deepEqual(call.body.to, [{ email: "user@example.com" }]);
    assert.equal(call.body.textContent, "الكود: 123456");
    assert.equal(result.messageId, "<m@sawwiq.test>");
  } finally {
    brevo.close();
  }
});

test("فشل مغلق: لو إحصائيات Brevo مش متاحة مفيش إرسال خالص", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.statsMode = "fail";
  const mailer = mailerFor(brevo);
  try {
    await assert.rejects(() => mailer.send({ to: "a@example.com", subject: "s", text: "t" }), (error) => {
      assert.equal(error.code, "usage_unverified");
      assert.equal(error.status, 503);
      assert.equal(error.reason, "stats_500");
      return true;
    });
    assert.equal(brevo.state.mails.length, 0, "ولا رسالة وصلت للمزوّد");
  } finally {
    brevo.close();
  }
});

test("السقف اليومي من إحصائيات Brevo — وبيعيش بعد إعادة التشغيل", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.byDay[DAY()] = 2; // اتبعتوا 2 النهاردة قبل كده
  const first = mailerFor(brevo, { dailyCap: 3 });
  try {
    await first.send({ to: "a@example.com", subject: "s", text: "t" });
    await assert.rejects(() => first.send({ to: "b@example.com", subject: "s", text: "t" }), (error) => {
      assert.equal(error.code, "daily_cap_reached");
      return true;
    });
    // نسخة جديدة (إعادة تشغيل): عدّاد ذاكرتها صفر، بس الرقم جاي من Brevo
    const restarted = mailerFor(brevo, { dailyCap: 3 });
    assert.equal(restarted.sentToday(), 0);
    await assert.rejects(() => restarted.send({ to: "c@example.com", subject: "s", text: "t" }), (error) => {
      assert.equal(error.code, "daily_cap_reached");
      return true;
    });
    assert.equal(brevo.state.mails.length, 1, "رسالة واحدة بس اتبعتت");
  } finally {
    brevo.close();
  }
});

test("سقف المستلم الواحد في الساعة", async () => {
  const brevo = await startFakeBrevo();
  const mailer = mailerFor(brevo, { perRecipientPerHour: 2, dailyCap: 100 });
  try {
    await mailer.send({ to: "spam@example.com", subject: "s", text: "t" });
    await mailer.send({ to: "spam@example.com", subject: "s", text: "t" });
    await assert.rejects(() => mailer.send({ to: "spam@example.com", subject: "s", text: "t" }), (error) => {
      assert.equal(error.code, "recipient_rate_limited");
      return true;
    });
    await mailer.send({ to: "other@example.com", subject: "s", text: "t" });
  } finally {
    brevo.close();
  }
});

test("سقف الخدمة في الدقيقة", async () => {
  const brevo = await startFakeBrevo();
  const mailer = mailerFor(brevo, { globalPerMinute: 2, dailyCap: 100 });
  try {
    await mailer.send({ to: "a@example.com", subject: "s", text: "t" });
    await mailer.send({ to: "b@example.com", subject: "s", text: "t" });
    await assert.rejects(() => mailer.send({ to: "c@example.com", subject: "s", text: "t" }), (error) => {
      assert.equal(error.code, "service_rate_limited");
      return true;
    });
  } finally {
    brevo.close();
  }
});

test("طلبين متزامنين مايعدّوش آخر مكان مع بعض", async () => {
  const brevo = await startFakeBrevo();
  brevo.state.lagSends = 5; // الإحصائيات متأخرة: الذاكرة والقفل هما اللي بيحميوا
  const mailer = mailerFor(brevo, { dailyCap: 1 });
  try {
    const results = await Promise.allSettled([
      mailer.send({ to: "a@example.com", subject: "s", text: "t" }),
      mailer.send({ to: "b@example.com", subject: "s", text: "t" })
    ]);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    assert.equal(ok, 1, "واحد بس اللي بيعدي");
    assert.equal(brevo.state.mails.length, 1);
  } finally {
    brevo.close();
  }
});

test("التكامل: كود التأكيد بيطلع عبر Brevo مباشرة، ولو Brevo وقع مفيش إرسال", async () => {
  const brevo = await startFakeBrevo();
  const app = await bootApp({
    meta: false,
    mail: false,
    env: {
      BREVO_API_KEY: "test-key",
      BREVO_API_URL: brevo.url,
      BREVO_STATS_URL: brevo.statsUrl,
      SAWWIQ_MAIL_FROM: FROM,
      MAIL_DAILY_CAP: "250"
    }
  });
  try {
    const status = await app.api("/api/auth/mail-status");
    assert.equal(status.json.configured, true, "البريد متاح لما BREVO_API_KEY مضبوط");

    // 1) المسار السليم
    const user = await app.register("brevo-path@example.com");
    assert.equal(user.status, 201);
    const sent = await app.api("/api/auth/request-verify", { method: "POST", token: user.json.token });
    assert.equal(sent.status, 200, sent.text);
    assert.equal(brevo.state.mails.length, 1, "رسالة واحدة وصلت Brevo");
    const mail = brevo.state.mails[0].body;
    assert.deepEqual(mail.to, [{ email: "brevo-path@example.com" }]);
    assert.match(String(mail.textContent), /\d{6}/, "فيها كود 6 أرقام");

    // 2) نفس التطبيق، بس Brevo وقع: مفيش إرسال
    brevo.state.statsMode = "fail";
    const other = await app.register("brevo-fail@example.com");
    assert.equal(other.status, 201);
    const failed = await app.api("/api/auth/request-verify", { method: "POST", token: other.json.token });
    assert.equal(failed.status, 500, "التطبيق بيرجّع فشل واضح");
    assert.equal(brevo.state.mails.length, 1, "ومفيش أي رسالة جديدة اتبعتت");
  } finally {
    await app.close();
    brevo.close();
  }
});
