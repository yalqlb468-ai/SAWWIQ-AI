import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import puppeteer from "puppeteer-core";
import { bootApp } from "./test/support/harness.js";
const OUT = "/downloads/journey";
let html = "";
const fe = createServer((q, r) => { r.writeHead(200, {"Content-Type":"text/html; charset=utf-8"}); r.end(html); });
fe.listen(0, "127.0.0.1"); await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE } });
html = (await readFile("./index.html","utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ae = `a${Date.now()}@example.com`;
await app.api("/api/admin/bootstrap", { method: "POST", adminKey: "test-admin-key-1234567890", body: { email: ae, password: "AdminPass12345!" } });
const al = await app.api("/api/auth/login", { method: "POST", body: { email: ae, password: "AdminPass12345!" } });
const ce = `c${Date.now()}@example.com`;
const creg = await app.register(ce, "CustPass12345!");
await app.api(`/api/admin/users/${creg.json.user.id}/role`, { method: "POST", token: al.json.token, body: { role: "owner" } });
const cl = await app.api("/api/auth/login", { method: "POST", body: { email: ce, password: "CustPass12345!" } });
const o = await app.api("/api/creative/orders", { method: "POST", token: cl.json.token, body: { serviceKey: "video", tierKey: "video15", brandName: "متجر النور", brief: "عطور أصلية في طرابلس، توصيل داخل المدينة في 24 ساعة، وأسعار واضحة للعميل.", country: "ليبيا" } });
const code = o.json.order.id;
const r = await app.api(`/api/studio/orders/${code}/render`, { method: "POST", token: cl.json.token });
console.log("render start", r.status);
for (let i=0;i<30;i++){
  await sleep(2000);
  const j = await app.api(`/api/studio/jobs/${r.json.job.id}`, { token: cl.json.token });
  if (j.json.job.status === "done") { console.log("done", j.json.job.output && j.json.job.output.size); break; }
  if (j.json.job.status === "failed") { console.log("failed", j.json.job.error); break; }
}
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox","--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage(); await p.setViewport({ width: 430, height: 932, deviceScaleFactor: 2 });
p.on("dialog", async d => { await d.accept().catch(()=>{}); });
await p.goto(FE, { waitUntil: "domcontentloaded" }); await sleep(500);
await p.evaluate(() => openAuthModal("login")); await sleep(300);
await p.$eval("#authEmailInput",(e,v)=>{e.value=v;}, ce);
await p.$eval("#authPasswordInput",(e,v)=>{e.value=v;}, "CustPass12345!");
await p.click("#authSubmit"); await sleep(1800);
await p.evaluate(() => navigate("dashboard")); await sleep(2500);
console.log("files:", await p.$eval("#myFilesList", e=>e.innerText.replace(/\s+/g," ").slice(0,60)));
// 05: صف الملف وزر التحميل ظاهر تحت الهيدر
await p.evaluate(() => { const v=document.querySelector("#myFilesList video"); if(v){ v.currentTime=3.4; } const c=document.getElementById("myFilesCard"); if(c){ window.scrollTo(0, c.getBoundingClientRect().top + window.scrollY - 215); } });
await sleep(1500);
await p.screenshot({ path: `${OUT}/05-download.png` });
// 04: المعاينة — المشغّل في نص الشاشة
await p.evaluate(() => { const v=document.querySelector("#myFilesList video"); if(v){ v.currentTime=2.2; const rect=v.getBoundingClientRect(); window.scrollBy(0, rect.top - 210); } });
await sleep(1500);
await p.screenshot({ path: `${OUT}/04-preview.png` });
await b.close(); await app.close(); fe.close();
