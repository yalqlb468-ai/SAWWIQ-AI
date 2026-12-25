/**
 * ترحيل ملفات التسليم: التحقق لازم يكون بالبصمة (sha256) مش بالحجم.
 * الاختبار بيشغّل السكربت الحقيقي على محاكي Supabase.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createMockSupabase } from "./support/mock-supabase.js";

const run = promisify(execFile);

async function seed() {
  const dir = await mkdtemp(path.join(tmpdir(), "mig-"));
  await mkdir(path.join(dir, "44020700"), { recursive: true });
  await writeFile(path.join(dir, "44020700", "meta.json"), JSON.stringify([{ id: "abc123", name: "متجر.mp4", mime: "video/mp4", size: 5 }]));
  await writeFile(path.join(dir, "44020700", "abc123.mp4"), Buffer.from("hello"));
  return dir;
}

function runMigration(dir, mock) {
  return run("node", ["scripts/migrate-deliverables.mjs"], {
    env: { ...process.env, SAWWIQ_DELIVERABLES_DIR: dir, SUPABASE_URL: mock.url, SUPABASE_DATA_KEY: "test-key" }
  });
}

test("الترحيل بيرفع الملفات ويتحقق بالبصمة", async () => {
  const mock = await createMockSupabase();
  const dir = await seed();
  const { stdout } = await runMigration(dir, mock);
  assert.match(stdout, /مطابقة/, `لازم يطبع تطابق البصمة: ${stdout}`);
  assert.match(stdout, /2 ملف/);
  assert.ok([...mock.objects.keys()].includes("deliverables/orders/44020700/abc123.mp4"));
  await mock.close();
});

test("لو المرفوع مختلف بايت واحد، الترحيل بيفشل", async () => {
  const mock = await createMockSupabase({ corruptGets: true });
  const dir = await seed();
  await assert.rejects(
    () => runMigration(dir, mock),
    (error) => /بصمة مختلفة/.test(String(error.stderr || error.message)),
    "السكربت لازم يرفض الملف لما البصمة تختلف"
  );
  await mock.close();
});
