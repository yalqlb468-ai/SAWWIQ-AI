/**
 * ملفات التسليم (Deliverables) — تخزين محلي مؤقت للتطوير والاختبار.
 *
 * ⚠️ مهم: القرص في Render مؤقت. الملفات بتفضل موجودة لحد أول إعادة نشر أو
 * إعادة تشغيل. التخزين الدائم محتاج bucket على Supabase Storage أو جدول
 * مخصص — الاتنين محتاجين موافقة. الوحدة دي مكتوبة بمشغّل (driver) منفصل
 * عشان يتغير لـSupabase Storage بعدين من غير ما نلمس المسارات أو الواجهة.
 */
import { mkdir, writeFile, readFile, stat, unlink } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";

const ROOT = process.env.SAWWIQ_DELIVERABLES_DIR || path.join(process.cwd(), "deliverables");

const ALLOWED_TYPES = new Map([
  ["video/mp4", ".mp4"],
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["application/pdf", ".pdf"],
  ["application/zip", ".zip"]
]);

const MAX_BYTES = Number(process.env.SAWWIQ_DELIVERABLE_MAX_BYTES) || 25 * 1024 * 1024;

export function allowedTypes() {
  return [...ALLOWED_TYPES.keys()];
}

function safeCode(code) {
  return String(code || "").replace(/[^0-9A-Za-z_-]/g, "");
}

function orderDir(code) {
  return path.join(ROOT, safeCode(code));
}

function metaPath(code) {
  return path.join(orderDir(code), "meta.json");
}

async function readMeta(code) {
  try {
    const raw = await readFile(metaPath(code), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeMeta(code, entries) {
  await mkdir(orderDir(code), { recursive: true });
  await writeFile(metaPath(code), JSON.stringify(entries, null, 2), "utf8");
}

export function cleanFileName(name, mime) {
  const ext = ALLOWED_TYPES.get(mime) || "";
  const base = String(name || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const withoutExt = base.replace(/\.(mp4|png|jpg|jpeg|pdf|zip)$/i, "");
  return `${withoutExt || "ملف"}${ext}`;
}

export async function listDeliverables(code) {
  const entries = await readMeta(code);
  return entries.map((entry) => ({
    id: entry.id,
    name: entry.name,
    mime: entry.mime,
    size: entry.size,
    sha256: entry.sha256,
    createdAt: entry.createdAt
  }));
}

export async function saveDeliverable(code, { name, mime, buffer }) {
  const type = String(mime || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_TYPES.has(type)) {
    const error = new Error("unsupported_type");
    error.code = "unsupported_type";
    throw error;
  }
  if (!buffer || !buffer.length) {
    const error = new Error("empty_file");
    error.code = "empty_file";
    throw error;
  }
  if (buffer.length > MAX_BYTES) {
    const error = new Error("too_large");
    error.code = "too_large";
    throw error;
  }

  const id = randomBytes(8).toString("hex");
  const fileName = cleanFileName(name, type);
  const storedName = `${id}${path.extname(fileName) || ALLOWED_TYPES.get(type)}`;

  await mkdir(orderDir(code), { recursive: true });
  await writeFile(path.join(orderDir(code), storedName), buffer);

  const entry = {
    id,
    name: fileName,
    mime: type,
    size: buffer.length,
    storedName,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    createdAt: new Date().toISOString()
  };

  const entries = await readMeta(code);
  entries.push(entry);
  await writeMeta(code, entries);
  return { id: entry.id, name: entry.name, mime: entry.mime, size: entry.size, sha256: entry.sha256, createdAt: entry.createdAt };
}

export async function openDeliverable(code, id) {
  const entries = await readMeta(code);
  const entry = entries.find((item) => item.id === String(id));
  if (!entry) return null;
  const filePath = path.join(orderDir(code), entry.storedName);
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }
  return { entry, filePath, stream: () => createReadStream(filePath) };
}

export async function deleteDeliverable(code, id) {
  const entries = await readMeta(code);
  const entry = entries.find((item) => item.id === String(id));
  if (!entry) return false;
  try {
    await unlink(path.join(orderDir(code), entry.storedName));
  } catch {}
  await writeMeta(code, entries.filter((item) => item.id !== entry.id));
  return true;
}

/* ---------- التعديل الواحد ----------
 * التعديل بيتخزن جنب ملفات الطلب في revision.json (نفس مشغّل التخزين)،
 * عشان ما يحتاجش أي تغيير في قاعدة البيانات.
 */
function revisionPath(code) {
  return path.join(orderDir(code), "revision.json");
}

export async function readRevision(code) {
  try {
    const raw = await readFile(revisionPath(code), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function writeRevision(code, data) {
  await mkdir(orderDir(code), { recursive: true });
  await writeFile(revisionPath(code), JSON.stringify(data, null, 2), "utf8");
  return data;
}
