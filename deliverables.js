/**
 * ملفات التسليم (Deliverables) — تخزين محلي مؤقت للتطوير والاختبار.
 *
 * ⚠️ مهم: القرص في Render مؤقت. الملفات بتفضل موجودة لحد أول إعادة نشر أو
 * إعادة تشغيل. التخزين الدائم محتاج bucket على Supabase Storage أو جدول
 * مخصص — الاتنين محتاجين موافقة. الوحدة دي مكتوبة بمشغّل (driver) منفصل
 * عشان يتغير لـSupabase Storage بعدين من غير ما نلمس المسارات أو الواجهة.
 */
import { mkdir, writeFile, readFile, readdir, stat, unlink } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";

const ROOT = process.env.SAWWIQ_DELIVERABLES_DIR || path.join(process.cwd(), "deliverables");

/* =========================
   مشغّل التخزين (Storage driver)
   local    → قرص السيرفر (الافتراضي، وبيفضل شغال زي ما هو)
   supabase → bucket خاص على Supabase Storage (دائم، مش بيضيع مع النشر)
   الاتنين بنفس الواجهة: put / get / remove / list
========================= */
const DRIVER = String(process.env.SAWWIQ_DELIVERABLES_DRIVER || "local").toLowerCase();
const SB_URL = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SB_KEY = String(process.env.SUPABASE_DATA_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_KEY || "");
const SB_BUCKET = String(process.env.SAWWIQ_DELIVERABLES_BUCKET || "deliverables");

function supabaseReady() {
  return Boolean(SB_URL && SB_KEY);
}

function sbHeaders(extra = {}) {
  return {
    apikey: SB_KEY,
    Authorization: `Bearer ${SB_KEY}`,
    ...extra
  };
}

const supabaseStore = {
  async put(key, buffer, contentType = "application/octet-stream") {
    const response = await fetch(`${SB_URL}/storage/v1/object/${SB_BUCKET}/${key}`, {
      method: "POST",
      headers: sbHeaders({ "Content-Type": contentType, "x-upsert": "true" }),
      body: buffer
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      const error = new Error("storage_put_failed");
      error.detail = detail.slice(0, 200);
      throw error;
    }
    return true;
  },
  async get(key) {
    const response = await fetch(`${SB_URL}/storage/v1/object/${SB_BUCKET}/${key}`, {
      headers: sbHeaders()
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("storage_get_failed");
    return Buffer.from(await response.arrayBuffer());
  },
  async remove(key) {
    const response = await fetch(`${SB_URL}/storage/v1/object/${SB_BUCKET}/${key}`, {
      method: "DELETE",
      headers: sbHeaders()
    });
    return response.ok;
  },
  async list(prefix) {
    const response = await fetch(`${SB_URL}/storage/v1/object/list/${SB_BUCKET}`, {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: "name", order: "asc" } })
    });
    if (!response.ok) throw new Error("storage_list_failed");
    const rows = await response.json();
    return Array.isArray(rows) ? rows.map((row) => String(row.name || "")).filter(Boolean) : [];
  }
};

const localStore = {
  async put(key, buffer) {
    const target = path.join(ROOT, key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, buffer);
    return true;
  },
  async get(key) {
    try {
      return await readFile(path.join(ROOT, key));
    } catch {
      // توافق خلفي: ملفات اتحفظت قبل ما المسار يبقى orders/<code>/...
      const legacy = String(key).replace(/^orders\//, "");
      try {
        return await readFile(path.join(ROOT, legacy));
      } catch {
        return null;
      }
    }
  },
  async remove(key) {
    try {
      await unlink(path.join(ROOT, key));
      return true;
    } catch {
      return false;
    }
  },
  async list(prefix) {
    try {
      const entries = await readdir(path.join(ROOT, prefix));
      return entries;
    } catch {
      return [];
    }
  }
};

const store = DRIVER === "supabase" ? supabaseStore : localStore;
export const storageDriver = DRIVER;
export function storageReady() {
  return DRIVER !== "supabase" || supabaseReady();
}

// المسار الموحد في المخزن: orders/<رقم الطلب>/<اسم الملف>
function metaKey(code) {
  return `orders/${safeCode(code)}/meta.json`;
}
function revisionKey(code) {
  return `orders/${safeCode(code)}/revision.json`;
}
function objectKey(code, storedName) {
  return `orders/${safeCode(code)}/${storedName}`;
}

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
    const raw = await store.get(metaKey(code));
    if (!raw) return [];
    const parsed = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeMeta(code, entries) {
  await store.put(metaKey(code), Buffer.from(JSON.stringify(entries, null, 2), "utf8"), "application/json");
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

  await store.put(objectKey(code, storedName), buffer, type);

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
  if (DRIVER === "supabase") {
    const buffer = await store.get(objectKey(code, entry.storedName));
    if (!buffer) return null;
    return { entry, buffer, filePath: null, stream: () => Readable.from(buffer) };
  }
  // المسار الجديد orders/<code>/<file>، ولو مش موجود نجرّب المسار القديم
  let filePath = path.join(ROOT, objectKey(code, entry.storedName));
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return null;
  } catch {
    const legacy = path.join(orderDir(code), entry.storedName);
    try {
      const info = await stat(legacy);
      if (!info.isFile()) return null;
      filePath = legacy;
    } catch {
      return null;
    }
  }
  return { entry, filePath, stream: () => createReadStream(filePath) };
}

export async function deleteDeliverable(code, id) {
  const entries = await readMeta(code);
  const entry = entries.find((item) => item.id === String(id));
  if (!entry) return false;
  try {
    await store.remove(objectKey(code, entry.storedName));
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
    const raw = await store.get(revisionKey(code));
    if (!raw) return null;
    const parsed = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function writeRevision(code, data) {
  await store.put(revisionKey(code), Buffer.from(JSON.stringify(data, null, 2), "utf8"), "application/json");
  return data;
}

/* واجهة عامة للتخزين — بيستخدمها أي إعداد محتاج يفضل بعد النشر (زي أسعار الخدمات) */
export async function storageGet(key) {
  const raw = await store.get(String(key));
  return raw ? Buffer.from(raw) : null;
}

export async function storagePut(key, buffer, contentType = "application/json") {
  return store.put(String(key), Buffer.from(buffer), contentType);
}
