import { bootApp } from "./test/support/harness.js";
const app = await bootApp({ meta: false, mail: false });
const r = await app.api("/api/ai", { method: "POST", body: { message: "حلل نشاط متجر عطور في طرابلس" } });
console.log("POST /api/ai →", r.status, JSON.stringify(r.json).slice(0, 160));
const s = await app.api("/api/ai/stream", { method: "POST", body: { message: "حلل نشاط متجر عطور في طرابلس" } });
console.log("POST /api/ai/stream →", s.status, String(s.text || "").slice(0, 120));
await app.close();
