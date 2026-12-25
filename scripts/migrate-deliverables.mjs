/**
 * ترحيل ملفات التسليم من قرص السيرفر إلى Supabase Storage.
 *
 * بيقرأ مجلد الملفات المحلي (SAWWIQ_DELIVERABLES_DIR أو ./deliverables)،
 * ويرفع كل ملف على المسار الموحد orders/<رقم الطلب>/<اسم الملف>، وبعد كل ملف
 * بينزّله تاني ويحسب بصمة sha256 للنسختين — الملف ما يتعدّش ناجح غير لو البصمتين
 * متطابقتين. الحجم لوحده مش دليل.
 *
 * الاستخدام:
 *   SAWWIQ_DELIVERABLES_DRIVER=supabase SUPABASE_URL=... SUPABASE_DATA_KEY=... \
 *     node scripts/migrate-deliverables.mjs            # تنفيذ حقيقي
 *   ... node scripts/migrate-deliverables.mjs --dry-run # عرض من غير رفع
 *
 * آمن: مش بيمسح أي ملف محلي. لو حصلت مشكلة، الملفات الأصلية زي ما هي.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

// بصمة الملف: هي اللي بتحكم إن الرفع نجح، مش الحجم
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

const DRY = process.argv.includes("--dry-run");
const ROOT = process.env.SAWWIQ_DELIVERABLES_DIR || path.join(process.cwd(), "deliverables");
const SB_URL = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SB_KEY = String(process.env.SUPABASE_DATA_KEY || process.env.SUPABASE_SERVICE_KEY || "");
const BUCKET = String(process.env.SAWWIQ_DELIVERABLES_BUCKET || "deliverables");

const META_FILES = new Set(["meta.json", "revision.json"]);

function headers(extra = {}) {
  return { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, ...extra };
}

async function putObject(key, buffer, contentType) {
  const response = await fetch(`${SB_URL}/storage/v1/object/${BUCKET}/${key}`, {
    method: "POST",
    headers: headers({ "Content-Type": contentType || "application/octet-stream", "x-upsert": "true" }),
    body: buffer
  });
  if (!response.ok) throw new Error(`put ${key} → ${response.status} ${await response.text().catch(() => "")}`.slice(0, 300));
}

async function getObject(key) {
  const response = await fetch(`${SB_URL}/storage/v1/object/${BUCKET}/${key}`, { headers: headers() });
  if (!response.ok) return null;
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  if (!DRY && (!SB_URL || !SB_KEY)) {
    console.error("لازم SUPABASE_URL وSUPABASE_DATA_KEY. استخدم --dry-run للمعاينة بس.");
    process.exit(1);
  }
  const orders = await readdir(ROOT, { withFileTypes: true }).catch(() => []);
  const dirs = orders.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (!dirs.length) {
    console.log(`مفيش ملفات في ${ROOT}`);
    return;
  }

  let files = 0;
  let bytes = 0;
  let failed = 0;

  for (const code of dirs) {
    const dir = path.join(ROOT, code);
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      const source = path.join(dir, name);
      const info = await stat(source).catch(() => null);
      if (!info || !info.isFile()) continue;
      const buffer = await readFile(source);
      const key = `orders/${code}/${name}`;
      if (DRY) {
        console.log(`[dry] ${key} (${Math.round(buffer.length / 1024)} كيلو · ${sha256(buffer).slice(0, 12)}…)`);
        files += 1;
        bytes += buffer.length;
        continue;
      }
      try {
        const localHash = sha256(buffer);
        await putObject(key, buffer, META_FILES.has(name) ? "application/json" : undefined);
        const check = await getObject(key);
        if (!check) {
          throw new Error(`الملف مش موجود بعد الرفع: ${key}`);
        }
        const remoteHash = sha256(check);
        if (remoteHash !== localHash) {
          throw new Error(`بصمة مختلفة: ${key} (محلي ${localHash.slice(0, 12)}… · مرفوع ${remoteHash.slice(0, 12)}…)`);
        }
        files += 1;
        bytes += buffer.length;
        console.log(`✓ ${key} — ${Math.round(buffer.length / 1024)} كيلو · ${localHash.slice(0, 12)}… مطابقة`);
      } catch (error) {
        failed += 1;
        console.error(`✗ ${key}: ${error.message}`);
      }
    }
  }

  console.log(`\nالخلاصة: ${files} ملف (${Math.round(bytes / 1024)} كيلو)${DRY ? " — معاينة بس" : " اترفعوا واتحققوا بالبصمة"}${failed ? ` · ${failed} فشل` : ""}`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error("فشل الترحيل:", error.message);
  process.exit(1);
});
