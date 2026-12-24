import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { once } from "node:events";
import puppeteer from "puppeteer-core";
import { bootApp } from "./test/support/harness.js";
const OUT = "/downloads/journey"; await mkdir(OUT, { recursive: true });
let html = "";
const fe = createServer((q, r) => { r.writeHead(200, {"Content-Type":"text/html; charset=utf-8"}); r.end(html); });
fe.listen(0, "127.0.0.1"); await once(fe, "listening");
const FE = `http://127.0.0.1:${fe.address().port}`;
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_EXTRA_ORIGINS: FE } });
html = (await readFile("./index.html","utf8")).replace(/const API_BASE = "[^"]*";/, `const API_BASE = "${app.base}";`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ae = `a${Date.now()}@example.com`;
await app.api("/api/admin/bootstrap", { method: "POST", adminKey: "test-admin-key-1234567890", body: { email: ae, password: "AdminPass12345!" } });
const ce = `c${Date.now()}@example.com`;
const creg = await app.register(ce, "CustPass12345!");
const cl = await app.api("/api/auth/login", { method: "POST", body: { email: ce, password: "CustPass12345!" } });
const o = await app.api("/api/creative/orders", { method: "POST", token: cl.json.token, body: { serviceKey: "video", tierKey: "video15", brandName: "متجر النور", brief: "عطور أصلية في طرابلس، توصيل داخل المدينة في 24 ساعة، وأسعار واضحة للعميل.", country: "ليبيا" } });
const code = o.json.order.id;
console.log("order", code);

const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox","--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage(); await p.setViewport({ width: 430, height: 932, deviceScaleFactor: 2 });
p.on("dialog", async d => { await d.accept().catch(()=>{}); });
async function login(email, pass){
  await p.evaluate(() => openAuthModal("login")); await sleep(300);
  await p.$eval("#authEmailInput",(e,v)=>{e.value=v;}, email);
  await p.$eval("#authPasswordInput",(e,v)=>{e.value=v;}, pass);
  await p.click("#authSubmit"); await sleep(1600);
}
await p.goto(FE, { waitUntil: "domcontentloaded" }); await sleep(500);
await login(ce, "CustPass12345!");
await p.evaluate(() => navigate("creative")); await sleep(1200);
await p.evaluate(() => window.scrollTo(0,0)); await sleep(300);
await p.screenshot({ path: `${OUT}/01-video-type.png` }); console.log("01 ok");
await p.evaluate(() => { selectCreativeTier("video","video15"); }); await sleep(900);
await p.evaluate(() => {
  document.getElementById("creativeBrand").value = "متجر النور";
  document.getElementById("creativeBrief").value = "فيديو إعلاني قصير لمتجر عطور في طرابلس: المنتج، التوصيل في 24 ساعة، والسعر الواضح. الأسلوب نظيف وسريع.";
  document.getElementById("creativeCountry").value = "ليبيا";
});
await sleep(400);
await p.screenshot({ path: `${OUT}/02-video-details.png` }); console.log("02 ok");

// دخول الأدمن عبر واجهة الإدارة
await p.evaluate(() => logout()); await sleep(600);
await p.evaluate(() => openAdmin()); await sleep(600);
await p.$eval("#adminEmailInput",(e,v)=>{e.value=v;}, ae);
await p.$eval("#adminPasswordInput",(e,v)=>{e.value=v;}, "AdminPass12345!");
await p.click("#adminLoginCard button.btn-primary"); await sleep(1500);

// الإنتاج من صفحة الاستوديو
await p.evaluate(() => navigate("studio")); await sleep(1200);
await p.evaluate(() => {
  document.getElementById("studioBrand").value = "متجر النور";
  document.getElementById("studioTagline").value = "عطور أصلية في طرابلس";
  document.getElementById("studioHeadline").value = "ليه تشتري مننا";
  document.getElementById("studioSub").value = "أصلية · توصيل 24 ساعة · أسعار واضحة";
  document.getElementById("studioItems").value = "عطور أصلية, توصيل 24 ساعة, أسعار واضحة";
  document.getElementById("studioCta").value = "اطلب, دلوقتي";
});
await p.evaluate(() => startStudioRender());
await sleep(6000);
await p.evaluate(() => { document.getElementById("studioJobCard").scrollIntoView({ block: "center" }); });
await sleep(400);
await p.screenshot({ path: `${OUT}/03-rendering.png` }); console.log("03 ok", await p.$eval("#studioJobStatus", e=>e.textContent.trim()));

let done = false;
for (let i=0;i<26;i++){
  await sleep(2000);
  const txt = await p.$eval("#studioJobStatus", e=>e.textContent.trim());
  if (txt.includes("خلص")) { done = true; console.log("render done:", txt); break; }
  if (txt.includes("فشل")) { console.log("render failed:", txt); break; }
}
await p.evaluate((code) => { document.getElementById("studioOrderCode").value = code; attachStudioJob(); }, code);
await sleep(1500);
console.log("attach:", await p.$eval("#studioNote", e=>e.textContent.trim()));

// العميل: ملفاته
await p.evaluate(() => logout()); await sleep(600);
await login(ce, "CustPass12345!");
await p.evaluate(() => navigate("dashboard")); await sleep(2000);
const has = await p.$("#myFilesList video");
console.log("player:", Boolean(has));
await p.evaluate(() => { const v=document.querySelector("#myFilesList video"); if(v){v.currentTime=2.0;} const c=document.getElementById("myFilesCard"); if(c) c.scrollIntoView({block:"start"}); });
await sleep(1500);
await p.screenshot({ path: `${OUT}/04-preview.png` }); console.log("04 ok");
await p.evaluate(() => { const v=document.querySelector("#myFilesList video"); if(v){ const r=v.getBoundingClientRect(); window.scrollBy(0, r.bottom - window.innerHeight + 190); } });
await sleep(700);
await p.screenshot({ path: `${OUT}/05-download.png` }); console.log("05 ok");
await b.close(); await app.close(); fe.close();
