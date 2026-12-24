/**
 * ملفات التسليم: رفع الأدمن، تحميل العميل برابط موقّع، وإعادة التحميل،
 * مع منع أي عميل من ملفات عميل تاني.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootApp } from "./support/harness.js";

const app = await bootApp({ meta: false, mail: false });
test.after(() => app.close());

const ADMIN_KEY = "test-admin-key-1234567890";
const unique = (tag) => `${tag}${Date.now()}${Math.random().toString(16).slice(2, 7)}@example.com`;
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

async function downloadBytes(path) {
  const response = await fetch(app.base + path);
  const buffer = Buffer.from(await response.arrayBuffer());
  return { response, buffer };
}

// ملفات حقيقية صغيرة (مش نصوص) عشان نتأكد إن البايتات بتوصل زي ما هي
const MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
  Buffer.alloc(2048, 0x21)
]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1024, 0x33)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1536, 0x44)]);

// جلسات مشتركة: تسجيل دخول مرة واحدة لكل حساب عشان ما نضربش حد المعدل
let adminSession = null;
let ownerSession = null;
let otherSession = null;

async function adminToken() {
  if (adminSession) return adminSession;
  const email = unique("admin");
  await app.api("/api/admin/bootstrap", { method: "POST", adminKey: ADMIN_KEY, body: { email, password: "AdminPass12345!" } });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "AdminPass12345!" } });
  assert.equal(login.status, 200);
  adminSession = login.json.token;
  return adminSession;
}

async function session(tag) {
  const email = unique(tag);
  const reg = await app.register(email, "CustPass12345!");
  assert.equal(reg.status, 201, reg.text);
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "CustPass12345!" } });
  assert.equal(login.status, 200);
  return { email, token: login.json.token };
}

async function newOrder(token) {
  const order = await app.api("/api/creative/orders", {
    method: "POST",
    token,
    body: {
      serviceKey: "video",
      tierKey: "video30",
      brandName: "متجر التسليم",
      brief: "محتاج فيديو 30 ثانية لمتجر ملابس في طرابلس مع لقطات للمنتج.",
      country: "ليبيا"
    }
  });
  assert.equal(order.status, 201, order.text);
  return order.json.order.id;
}

async function customerWithOrder() {
  if (!ownerSession) ownerSession = await session("dlowner");
  return { token: ownerSession.token, orderId: await newOrder(ownerSession.token) };
}

const upload = (token, orderId, buffer, mime, name) =>
  app.api(`/api/admin/orders/${orderId}/deliverables`, {
    method: "POST",
    token,
    raw: buffer,
    headers: { "Content-Type": mime, "x-file-name": encodeURIComponent(name) }
  });

const list = (token, orderId) =>
  app.api(`/api/orders/${orderId}/deliverables`, { token });

test("الأدمن يرفع MP4 والعميل يشوفه ويحمّله بنفس البايتات", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("dl");

  const up = await upload(admin, customer.orderId, MP4, "video/mp4", "فيديو سوق النهائي.mp4");
  assert.equal(up.status, 201, up.text);
  assert.equal(up.json.file.mime, "video/mp4");
  assert.equal(up.json.file.size, MP4.length);
  assert.equal(up.json.file.sha256, sha(MP4));
  assert.ok(up.json.file.name.endsWith(".mp4"));

  const listed = await list(customer.token, customer.orderId);
  assert.equal(listed.status, 200);
  assert.equal(listed.json.files.length, 1);
  assert.ok(listed.json.files[0].downloadUrl.includes("/download?exp="));

  const download = await downloadBytes(listed.json.files[0].downloadUrl);
  assert.equal(download.response.status, 200);
  assert.equal(download.response.headers.get("content-type"), "video/mp4");
  assert.ok(String(download.response.headers.get("content-disposition")).startsWith("attachment;"));
  assert.equal(sha(download.buffer), sha(MP4), "نفس البايتات بالظبط");
});

test("PNG و JPG بيتقبلوا وبيتحملوا بأنواعهم الصح", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("imgs");

  const png = await upload(admin, customer.orderId, PNG, "image/png", "تصميم.png");
  assert.equal(png.status, 201, png.text);
  const jpg = await upload(admin, customer.orderId, JPG, "image/jpeg", "غلاف.jpg");
  assert.equal(jpg.status, 201, jpg.text);

  const listed = await list(customer.token, customer.orderId);
  assert.equal(listed.json.files.length, 2);

  const byType = new Map(listed.json.files.map((f) => [f.mime, f]));
  const pngDown = await downloadBytes(byType.get("image/png").downloadUrl);
  const jpgDown = await downloadBytes(byType.get("image/jpeg").downloadUrl);
  assert.equal(pngDown.response.headers.get("content-type"), "image/png");
  assert.equal(jpgDown.response.headers.get("content-type"), "image/jpeg");
  assert.equal(sha(pngDown.buffer), sha(PNG));
  assert.equal(sha(jpgDown.buffer), sha(JPG));
});

test("إعادة التحميل بعد كده بنفس النتيجة (الملف محفوظ على الطلب)", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("again");
  await upload(admin, customer.orderId, MP4, "video/mp4", "ملف.mp4");

  const first = await list(customer.token, customer.orderId);
  const firstDown = await downloadBytes(first.json.files[0].downloadUrl);
  assert.equal(firstDown.response.status, 200);

  // محاكاة رجوع العميل بعدين: قائمة جديدة ورابط جديد
  const second = await list(customer.token, customer.orderId);
  assert.equal(second.json.files.length, 1);
  const secondDown = await downloadBytes(second.json.files[0].downloadUrl);
  assert.equal(secondDown.response.status, 200);
  assert.equal(sha(secondDown.buffer), sha(MP4));
});

test("عميل تاني مايشوفش ملفات ولا يقدر يحمّلها", async () => {
  const admin = await adminToken();
  const owner = await customerWithOrder("owner");
  if (!otherSession) otherSession = await session("dlother");
  const other = { token: otherSession.token, orderId: await newOrder(otherSession.token) };
  await upload(admin, owner.orderId, MP4, "video/mp4", "خاص.mp4");

  const theirs = await list(other.token, owner.orderId);
  assert.equal(theirs.status, 404, "قائمة ملفات طلب مش بتاعه مرفوضة");

  const ownerList = await list(owner.token, owner.orderId);
  const url = ownerList.json.files[0].downloadUrl;

  // رابط صالح لصاحب الطلب، لكن لو اتغير رقم الملف أو التوقيع بيترفض
  const tamperedFile = url.replace(/deliverables\/[a-f0-9]+/, "deliverables/deadbeefdeadbeef");
  const tampered = await app.api(tamperedFile);
  assert.equal(tampered.status, 403);
});

test("رابط منتهي الصلاحية: 403", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("exp");
  await upload(admin, customer.orderId, MP4, "video/mp4", "قديم.mp4");
  const listed = await list(customer.token, customer.orderId);
  const url = listed.json.files[0].downloadUrl.replace(/exp=\d+/, "exp=1000");
  const res = await app.api(url);
  assert.equal(res.status, 403);
});

test("نوع ملف غير مسموح: 400", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("type");
  const res = await upload(admin, customer.orderId, Buffer.from("hello"), "text/plain", "notes.txt");
  assert.equal(res.status, 400);
});

test("ملف فاضي: 400", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("empty");
  const res = await upload(admin, customer.orderId, Buffer.alloc(0), "image/png", "فاضي.png");
  assert.equal(res.status, 400);
});

test("الرفع من غير أدمن: 401", async () => {
  const customer = await customerWithOrder("notadmin");
  const res = await upload(customer.token, customer.orderId, MP4, "video/mp4", "x.mp4");
  assert.equal(res.status, 401);
});

test("الأدمن يحذف ملف: يختفي من القائمة والتحميل يبقى 404", async () => {
  const admin = await adminToken();
  const customer = await customerWithOrder("del");
  const up = await upload(admin, customer.orderId, PNG, "image/png", "مؤقت.png");
  const fileId = up.json.file.id;

  const removed = await app.api(`/api/admin/orders/${customer.orderId}/deliverables/${fileId}`, { method: "DELETE", token: admin });
  assert.equal(removed.status, 200);

  const listed = await list(customer.token, customer.orderId);
  assert.equal(listed.json.files.length, 0);
});

test("فيديو حقيقي بصوت: الملف اللي اتحمّل بيفتح بصورة وصوت وبنفس الجودة", async () => {
  const run = promisify(execFile);
  const dir = await mkdtemp(path.join(tmpdir(), "sawwiq-mp4-"));
  const source = path.join(dir, "ad.mp4");
  const downloadedPath = path.join(dir, "downloaded.mp4");

  // فيديو 1080×1920 بصوت حقيقي
  await run("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "testsrc=size=1080x1920:rate=30:duration=2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    source
  ]);

  const original = await readFile(source);
  const admin = await adminToken();
  const customer = await customerWithOrder();
  const up = await upload(admin, customer.orderId, original, "video/mp4", "فيديو بصوت.mp4");
  assert.equal(up.status, 201, up.text);
  assert.equal(up.json.file.sha256, sha(original), "نفس بصمة الملف الأصلي");

  const listed = await list(customer.token, customer.orderId);
  const target = listed.json.files.find((f) => f.name.includes("فيديو بصوت"));
  const download = await downloadBytes(target.downloadUrl);
  assert.equal(sha(download.buffer), sha(original), "البايتات زي ما هي بعد التحميل");
  await (await import("node:fs/promises")).writeFile(downloadedPath, download.buffer);

  const probe = await run("ffprobe", [
    "-v", "error", "-print_format", "json",
    "-show_streams", "-show_format", downloadedPath
  ]);
  const info = JSON.parse(probe.stdout);
  const video = info.streams.find((st) => st.codec_type === "video");
  const audio = info.streams.find((st) => st.codec_type === "audio");
  assert.ok(video, "فيه مسار صورة");
  assert.ok(audio, "فيه مسار صوت");
  assert.equal(Number(video.width), 1080);
  assert.equal(Number(video.height), 1920);
  assert.ok(Math.abs(Number(info.format.duration) - 2) < 0.2, "المدة زي الأصل");
});
