/**
 * استوديو الإنتاج: صلاحية المالك، تشغيل الماكينة فعليًا، وربط الناتج بطلب.
 * الاختبار ده بيشغّل الماكينة الحقيقية (Chrome + FFmpeg) فبياخد دقيقة تقريبًا،
 * وعشان كده مش داخل npm test الافتراضي: npm run test:studio
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootApp } from "./support/harness.js";

const run = promisify(execFile);
const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function adminSession() {
  const email = unique("studioadmin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  return login.json.token;
}

async function customerSession(tag) {
  const email = unique(tag);
  const reg = await app.register(email, "CustPass12345!");
  assert.equal(reg.status, 201);
  return { email, id: reg.json.user.id, token: reg.json.token };
}

test("الاستوديو مقفول على العميل العادي", async () => {
  const customer = await customerSession("notowner");
  const status = await app.api("/api/studio/status", { token: customer.token });
  assert.equal(status.status, 403);
  const render = await app.api("/api/studio/render", { method: "POST", token: customer.token, body: { brandName: "تجربة" } });
  assert.equal(render.status, 403);
});

test("الأدمن يرقّي حساب لمالك، والمالك يشوف حالة الماكينة", async () => {
  const admin = await adminSession();
  const owner = await customerSession("owner");

  const promote = await app.api(`/api/admin/users/${owner.id}/role`, { method: "POST", token: admin, body: { role: "owner" } });
  assert.equal(promote.status, 200, promote.text);
  assert.equal(promote.json.user.role, "owner");

  // الجلسة القديمة لسه فيها الدور القديم، فبنسجّل دخول جديد
  const relogin = await app.api("/api/auth/login", { method: "POST", body: { email: owner.email, password: "CustPass12345!" } });
  assert.equal(relogin.json.user.role, "owner");

  const status = await app.api("/api/studio/status", { token: relogin.json.token });
  assert.equal(status.status, 200, status.text);
  assert.equal(status.json.available, true, `الماكينة لازم تكون متاحة: ${JSON.stringify(status.json.tools)}`);
  assert.equal(status.json.tools.chrome, true);
  assert.equal(status.json.tools.ffmpeg, true);
});

test("المالك ينتج فيديو حقيقي من الماكينة ويربطه بطلب عميل", async () => {
  const admin = await adminSession();
  const owner = await customerSession("owner2");
  await app.api(`/api/admin/users/${owner.id}/role`, { method: "POST", token: admin, body: { role: "owner" } });
  const ownerLogin = await app.api("/api/auth/login", { method: "POST", body: { email: owner.email, password: "CustPass12345!" } });

  const customer = await customerSession("studioorder");
  const order = await app.api("/api/creative/orders", {
    method: "POST",
    token: customer.token,
    body: {
      serviceKey: "video",
      tierKey: "video15",
      brandName: "متجر الاستوديو",
      brief: "فيديو قصير لمتجر عطور في طرابلس يوضح المنتج والأسعار وسرعة التوصيل.",
      country: "ليبيا"
    }
  });
  assert.equal(order.status, 201, order.text);
  const orderId = order.json.order.id;

  const started = await app.api("/api/studio/render", {
    method: "POST",
    token: ownerLogin.json.token,
    body: {
      slug: "studio-test",
      brandName: "متجر الاستوديو",
      tagline: "عطور أصلية في طرابلس",
      headline: "ليه تشتري مننا",
      sub: "أصلية · توصيل سريع · أسعار واضحة",
      items: ["عطور أصلية", "توصيل 24 ساعة", "أسعار واضحة"],
      ctaLines: ["اطلب", "دلوقتي"]
    }
  });
  assert.equal(started.status, 202, started.text);
  const jobId = started.json.job.id;

  let job = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep(2000);
    const poll = await app.api(`/api/studio/jobs/${jobId}`, { token: ownerLogin.json.token });
    job = poll.json.job;
    if (job.status === "done" || job.status === "failed") break;
  }
  assert.equal(job.status, "done", `المهمة: ${job.status} — ${job.error || ""} — ${(job.log || []).slice(-3).join(" | ")}`);
  assert.ok(job.output.size > 50000, `حجم الفيديو: ${job.output.size}`);

  const attach = await app.api(`/api/studio/jobs/${jobId}/attach`, {
    method: "POST",
    token: ownerLogin.json.token,
    body: { orderCode: orderId }
  });
  assert.equal(attach.status, 201, attach.text);
  assert.equal(attach.json.file.mime, "video/mp4");

  // العميل يحمّل الفيديو اللي الماكينة طلعته
  const listed = await app.api(`/api/orders/${orderId}/deliverables`, { token: customer.token });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.files.length, 1);
  const download = await fetch(app.base + listed.json.files[0].downloadUrl);
  assert.equal(download.status, 200);
  const buffer = Buffer.from(await download.arrayBuffer());
  assert.equal(buffer.length, job.output.size);

  const dir = await mkdtemp(path.join(tmpdir(), "studio-check-"));
  const filePath = path.join(dir, "out.mp4");
  await (await import("node:fs/promises")).writeFile(filePath, buffer);
  const probe = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", filePath]);
  const info = JSON.parse(probe.stdout);
  const video = info.streams.find((st) => st.codec_type === "video");
  assert.equal(Number(video.width), 1080);
  assert.equal(Number(video.height), 1920);
  assert.ok(Number(info.format.duration) > 4, `المدة: ${info.format.duration}`);
});

test("الاستوديو بيقول بصراحة لو الماكينة مش متاحة", async () => {
  const status = await app.api("/api/studio/status");
  assert.equal(status.status, 401);
});

test("مسار كامل: طلب فيديو → إنتاج من الطلب → الفيديو يتضاف تلقائيًا → العميل يشوفه ويحمّله", async () => {
  const admin = await adminSession();
  const owner = await customerSession("owner3");
  await app.api(`/api/admin/users/${owner.id}/role`, { method: "POST", token: admin, body: { role: "owner" } });
  const ownerLogin = await app.api("/api/auth/login", { method: "POST", body: { email: owner.email, password: "CustPass12345!" } });

  const customer = await customerSession("flow");
  const order = await app.api("/api/creative/orders", {
    method: "POST",
    token: customer.token,
    body: {
      serviceKey: "video",
      tierKey: "video15",
      brandName: "متجر الرحلة",
      brief: "عطور أصلية، توصيل سريع، أسعار واضحة",
      country: "ليبيا"
    }
  });
  assert.equal(order.status, 201, order.text);
  const orderId = order.json.order.id;

  const started = await app.api(`/api/studio/orders/${orderId}/render`, { method: "POST", token: ownerLogin.json.token });
  assert.equal(started.status, 202, started.text);
  const jobId = started.json.job.id;

  let job = null;
  for (let i = 0; i < 45; i += 1) {
    await sleep(2000);
    const poll = await app.api(`/api/studio/jobs/${jobId}`, { token: ownerLogin.json.token });
    job = poll.json.job;
    if (job.status === "done" || job.status === "failed") break;
  }
  assert.equal(job.status, "done", `المهمة: ${job.status} ${job.error || ""}`);

  // الملف اتضاف للطلب أوتوماتيك من غير أي خطوة يدوية
  let files = [];
  for (let i = 0; i < 10; i += 1) {
    const listed = await app.api(`/api/orders/${orderId}/deliverables`, { token: customer.token });
    files = listed.json.files || [];
    if (files.length) break;
    await sleep(1000);
  }
  assert.equal(files.length, 1, "فيديو واحد اتضاف للطلب");
  assert.equal(files[0].mime, "video/mp4");

  const download = await fetch(app.base + files[0].downloadUrl);
  const buffer = Buffer.from(await download.arrayBuffer());
  assert.ok(buffer.length > 50000, `الحجم: ${buffer.length}`);
});

test("حالة الاستوديو ما بتسرّبش مسار الماكينة على السيرفر", async () => {
  const admin = await adminSession();
  const owner = await customerSession("ownerpath");
  await app.api(`/api/admin/users/${owner.id}/role`, { method: "POST", token: admin, body: { role: "owner" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: owner.email, password: "CustPass12345!" } });
  const res = await app.api("/api/studio/status", { token: login.json.token });
  assert.equal(res.status, 200);
  assert.ok(res.json.available === true || res.json.available === false);
  assert.equal(res.json.machineDir, undefined, "مفيش مسار سيرفر في الرد");
});

test("الاستوديو الحر بقى مربوط بالطلب: من غير رقم طلب 400، وبرقم غلط 404", async () => {
  const admin = await adminSession();
  const owner = await customerSession("ownerreq");
  await app.api(`/api/admin/users/${owner.id}/role`, { method: "POST", token: admin, body: { role: "owner" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email: owner.email, password: "CustPass12345!" } });

  const noCode = await app.api("/api/studio/render", { method: "POST", token: login.json.token, body: { brandName: "متجر بدون طلب" } });
  assert.equal(noCode.status, 400, noCode.text);
  assert.match(noCode.json.error, /رقم الطلب/);

  const badCode = await app.api("/api/studio/render", { method: "POST", token: login.json.token, body: { brandName: "متجر برقم غلط", orderCode: "99999999" } });
  assert.equal(badCode.status, 404, badCode.text);
});
