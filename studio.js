/**
 * استوديو الإنتاج: بيشغّل ماكينة الفيديو (machine/) ويحوّل الطلب لملف MP4.
 *
 * الماكينة محتاجة أدوات على نفس الجهاز اللي بيشغّل السيرفر:
 * python3 + node + chrome + ffmpeg. لو مش موجودة، الاستوديو بيقول كده
 * بوضوح بدل ما يفشل بصمت (زي على Render، اللي مفيهوش Chrome ولا FFmpeg).
 *
 * كل الشغل بيتنفذ بـexecFile (مفيش shell)، والمدخلات الوحيدة هي إعداد العميل،
 * والـslug بيتنضف قبل أي استخدام.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, stat, copyFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MACHINE_DIR = process.env.SAWWIQ_MACHINE_DIR || path.join(HERE, "machine");
const OUT_DIR = path.join(MACHINE_DIR, "out");
const JOBS = new Map();
const MAX_JOBS = 40;

export function machineDir() {
  return MACHINE_DIR;
}

function cleanSlug(value) {
  const slug = String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return slug.slice(0, 40) || `client-${randomBytes(3).toString("hex")}`;
}

async function binaryWorks(bin, args) {
  try {
    await run(bin, args, { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

export async function machineStatus() {
  const chrome = process.env.CHROME_BIN || "google-chrome";
  const [python, node, chromeOk, ffmpeg] = await Promise.all([
    binaryWorks("python3", ["-V"]),
    binaryWorks("node", ["-v"]),
    binaryWorks(chrome, ["--version"]),
    binaryWorks(process.env.FF || "ffmpeg", ["-version"])
  ]);
  const machineFiles = await stat(path.join(MACHINE_DIR, "machine.py")).then((s) => s.isFile()).catch(() => false);
  return {
    available: Boolean(python && node && chromeOk && ffmpeg && machineFiles),
    tools: { python, node, chrome: chromeOk, ffmpeg, machineFiles },
    machineDir: MACHINE_DIR
  };
}

export function listJobs() {
  return [...JOBS.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20)
    .map((job) => ({
      id: job.id,
      status: job.status,
      slug: job.slug,
      step: job.step,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
      error: job.error || null,
      output: job.output || null
    }));
}

export function getJob(id) {
  const job = JOBS.get(String(id));
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    slug: job.slug,
    step: job.step,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    error: job.error || null,
    output: job.output || null,
    log: job.log.slice(-40)
  };
}

function templateConfig(overrides) {
  return {
    slug: overrides.slug,
    lang: "ar",
    canvas: { w: 1080, h: 1920, scale: 2, fps: 30 },
    transition: { duration: 0.6, types: ["fade", "smoothleft", "fade", "smoothright", "fade"] },
    motion: { text_in: 0.35, text_hold: 0.5, zoom: 0.06 },
    colors: {
      green: overrides.colors?.green || "#22c55e",
      green6: overrides.colors?.green6 || "#16a34a",
      green7: overrides.colors?.green7 || "#15803d",
      ink: overrides.colors?.ink || "#050505",
      ink2: overrides.colors?.ink2 || "#111827",
      text: overrides.colors?.text || "#172033",
      light: overrides.colors?.light || "#f5f7fb"
    },
    font: { family: "Cairo", faces: "fonts/cairo-faces.css" },
    logo: { icon: overrides.logoIcon || "assets/logo-icon.svg" },
    brand: {
      name_ar: overrides.brandName,
      ai: overrides.brandAi || "",
      pill: overrides.pill || "SAWWIQ AI",
      tagline: overrides.tagline,
      domain: overrides.domain || "",
      note: overrides.note || ""
    },
    scenes: overrides.scenes,
    audio: {
      files: overrides.audioFiles || [],
      delays_ms: overrides.audioDelays || []
    }
  };
}

export async function startRender(input, hooks = {}) {
  const status = await machineStatus();
  if (!status.available) {
    const error = new Error("machine_unavailable");
    error.detail = status.tools;
    throw error;
  }

  const slug = cleanSlug(input.slug || input.brandName);
  let scenes = Array.isArray(input.scenes) && input.scenes.length
    ? input.scenes.slice(0, 6)
    : [
        { id: 1, kind: "hero", theme: "dark", dur: 2.2, headline: input.brandName || "علامتك", sub: input.tagline || "" },
        { id: 2, kind: "cards", theme: "light", dur: 2.4, top: 690, items_top: 1330, line_top: 2240, headline: input.headline || "خدماتنا", sub: input.sub || "", items: (input.items || []).slice(0, 5) },
        { id: 3, kind: "cta", theme: "dark", dur: 2.2, lines: input.ctaLines || ["ابدأ", "اليوم"] }
      ];

  // مدة الفيديو تتبع الباقة: 15 / 30 / 60 ثانية. بنوزّع المدة على المشاهد
  // بدل ما كل الباقات تطلع نفس الطول.
  const target = Number(input.targetSeconds) || 0;
  if (target >= 5) {
    const total = scenes.reduce((sum, scene) => sum + (Number(scene.dur) || 0), 0) || scenes.length;
    scenes = scenes.map((scene) => ({
      ...scene,
      dur: Math.round(((Number(scene.dur) || total / scenes.length) / total) * target * 10) / 10
    }));
  }

  // صوت: نغمة قصيرة من ملفات الماكينة نفسها عند بداية كل مشهد.
  // (الملفات ستة ثابتة — مفيش تعليق صوتي؛ دي موسيقى/مؤثرات)
  const stingers = ["audio/s1.wav", "audio/s2.wav", "audio/s3.wav", "audio/s4.wav", "audio/s5.wav", "audio/s6.wav"];
  const audioFiles = scenes.map((_, index) => stingers[index % stingers.length]);
  const audioDelays = [];
  let clock = 0;
  scenes.forEach((scene) => {
    audioDelays.push(Math.max(0, Math.round(clock * 1000)));
    clock += (Number(scene.dur) || 2.2) - 0.6;
  });

  const config = templateConfig({
    slug,
    brandName: input.brandName,
    tagline: input.tagline,
    pill: input.pill,
    domain: input.domain,
    note: input.note,
    colors: input.colors,
    logoIcon: input.logoIcon,
    scenes,
    audioFiles: input.mute ? [] : audioFiles,
    audioDelays: input.mute ? [] : audioDelays
  });

  const job = {
    id: randomBytes(6).toString("hex"),
    slug,
    status: "running",
    step: "config",
    createdAt: new Date().toISOString(),
    finishedAt: null,
    log: [],
    error: null,
    output: null
  };
  JOBS.set(job.id, job);
  if (JOBS.size > MAX_JOBS) {
    const oldest = [...JOBS.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0];
    if (oldest) JOBS.delete(oldest.id);
  }

  const configPath = path.join(MACHINE_DIR, "clients", `${slug}.json`);
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, JSON.stringify(config, null, 2), "utf8");

  const log = (line) => {
    job.log.push(`${new Date().toISOString()} ${line}`.slice(0, 400));
  };

  (async () => {
    try {
      job.step = "scenes";
      log("machine.py");
      const gen = await run("python3", ["machine.py", `clients/${slug}.json`], { cwd: MACHINE_DIR, timeout: 60000 });
      log(gen.stdout.trim().split("\n").slice(-1)[0] || "scenes ok");

      job.step = "render";
      log("render.js");
      const render = await run("node", ["render.js", `build/${slug}/jobs.json`], { cwd: MACHINE_DIR, timeout: 240000 });
      const rendered = render.stdout.trim().split("\n").filter((line) => line.startsWith("ok")).length;
      log(`rendered ${rendered} png`);

      job.step = "encode";
      log("build.sh");
      const build = await run("bash", [`build/${slug}/build.sh`], { cwd: MACHINE_DIR, timeout: 300000 });
      log(build.stdout.trim().split("\n").slice(-1)[0] || "encoded");

      const outputPath = path.join(OUT_DIR, `${slug}.mp4`);
      const info = await stat(outputPath);
      job.output = { path: outputPath, size: info.size, fileName: `${slug}.mp4` };
      job.status = "done";
      job.step = "done";
      job.finishedAt = new Date().toISOString();
      log(`done ${info.size} bytes`);
      if (typeof hooks.onDone === "function") {
        try {
          const extra = await hooks.onDone({ job, outputPath, size: info.size });
          if (extra) job.attached = extra;
        } catch (hookError) {
          log(`attach failed: ${String(hookError && hookError.message).slice(0, 120)}`);
        }
      }
    } catch (error) {
      job.status = "failed";
      job.step = "failed";
      job.error = String(error && (error.message || error)).slice(0, 300);
      job.finishedAt = new Date().toISOString();
      log(`failed: ${job.error}`);
    }
  })();

  return getJob(job.id);
}

export async function readJobOutput(jobId) {
  const job = JOBS.get(String(jobId));
  if (!job || job.status !== "done" || !job.output) return null;
  const buffer = await readFile(job.output.path);
  return { buffer, fileName: job.output.fileName, size: job.output.size };
}

export async function copyJobOutputTo(jobId, targetPath) {
  const job = JOBS.get(String(jobId));
  if (!job || job.status !== "done" || !job.output) return null;
  await mkdir(path.dirname(targetPath), { recursive: true });
  await copyFile(job.output.path, targetPath);
  return targetPath;
}
