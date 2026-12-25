/**
 * سيرفر Supabase وهمي للاختبارات المحلية فقط.
 * بيحاكي الجزء اللي السيرفر بيستخدمه: Auth Admin API + PostgREST (جداول بسيطة في الذاكرة).
 * مش بيلمس أي قاعدة بيانات حقيقية.
 */
import express from "express";
import { randomUUID } from "node:crypto";

export async function createMockSupabase(options = {}) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // جداول مش موجودة في القاعدة (بتحاكي قاعدة اتعملها migration ناقص)
  const missingTables = new Set(options.missingTables || []);

  const users = new Map();     // id -> { id, email, password, user_metadata, app_metadata, created_at }
  const tables = new Map();    // name -> rows[]
  const calls = [];            // سجل النداءات (للاختبار)

  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };

  // زي PostgREST بالظبط لما الجدول مش موجود
  app.use("/rest/v1", (req, res, next) => {
    const name = String(req.path || "").replace(/^\//, "").split("?")[0];
    if (missingTables.has(name)) {
      return res.status(404).json({
        code: "42P01",
        details: null,
        hint: null,
        message: `relation "public.${name}" does not exist`
      });
    }
    next();
  });

  const findUserByEmail = (email) =>
    [...users.values()].find((u) => u.email.toLowerCase() === String(email).toLowerCase()) || null;

  const publicUser = (u) => ({
    id: u.id,
    email: u.email,
    user_metadata: u.user_metadata || {},
    app_metadata: u.app_metadata || {},
    created_at: u.created_at,
    email_confirmed_at: u.email_confirmed_at || u.created_at
  });

  app.use((req, res, next) => {
    calls.push({ method: req.method, url: req.originalUrl });
    next();
  });

  /* ---------- Auth ---------- */

  app.post("/auth/v1/admin/users", (req, res) => {
    const { email, password, user_metadata, app_metadata } = req.body || {};
    if (!email || !password) return res.status(400).json({ code: "validation_failed" });
    if (findUserByEmail(email)) {
      return res.status(422).json({ code: "email_exists", message: "A user with this email address has already been registered" });
    }
    const user = {
      id: randomUUID(),
      email: String(email).toLowerCase(),
      password: String(password),
      user_metadata: user_metadata || {},
      app_metadata: app_metadata || {},
      created_at: new Date().toISOString()
    };
    users.set(user.id, user);
    return res.status(201).json(publicUser(user));
  });

  app.get("/auth/v1/admin/users", (req, res) => {
    const perPage = Number(req.query.per_page) || 50;
    const list = [...users.values()].slice(0, perPage).map(publicUser);
    return res.json({ users: list, aud: "authenticated" });
  });

  app.get("/auth/v1/admin/users/:id", (req, res) => {
    const user = users.get(req.params.id);
    if (!user) return res.status(404).json({ code: "user_not_found" });
    return res.json(publicUser(user));
  });

  app.put("/auth/v1/admin/users/:id", (req, res) => {
    const user = users.get(req.params.id);
    if (!user) return res.status(404).json({ code: "user_not_found" });
    const body = req.body || {};
    if (body.password) user.password = String(body.password);
    if (body.user_metadata) user.user_metadata = { ...(user.user_metadata || {}), ...body.user_metadata };
    // زي Supabase: app_metadata بيتدمج على مستوى المفاتيح العليا
    if (body.app_metadata) user.app_metadata = { ...(user.app_metadata || {}), ...body.app_metadata };
    if (body.email) user.email = String(body.email).toLowerCase();
    return res.json(publicUser(user));
  });

  app.post("/auth/v1/token", (req, res) => {
    const { email, password } = req.body || {};
    const user = findUserByEmail(email);
    if (!user || user.password !== String(password)) {
      return res.status(400).json({ error_code: "invalid_credentials", msg: "Invalid login credentials" });
    }
    return res.json({ access_token: "mock-access-token", token_type: "bearer", user: publicUser(user) });
  });

  /* ---------- PostgREST ---------- */

  function applyQuery(rows, query) {
    let out = rows.slice();
    for (const [key, raw] of Object.entries(query)) {
      if (["select", "order", "limit", "offset", "on_conflict"].includes(key)) continue;
      const value = String(raw);
      if (value.startsWith("eq.")) {
        const target = decodeURIComponent(value.slice(3));
        out = out.filter((row) => String(row[key]) === target);
      } else if (value.startsWith("neq.")) {
        const target = decodeURIComponent(value.slice(4));
        out = out.filter((row) => String(row[key]) !== target);
      }
    }
    if (query.order) {
      const [column, direction] = String(query.order).split(".");
      out.sort((a, b) => {
        const av = a[column] || "";
        const bv = b[column] || "";
        if (av === bv) return 0;
        return (av > bv ? 1 : -1) * (direction === "desc" ? -1 : 1);
      });
    }
    if (query.limit) out = out.slice(0, Number(query.limit));
    return out;
  }

  function pick(rows, select) {
    if (!select || select === "*") return rows;
    const cols = String(select).split(",").map((c) => c.trim()).filter(Boolean);
    return rows.map((row) => {
      const out = {};
      for (const col of cols) if (col in row) out[col] = row[col];
      return out;
    });
  }

  const wantsRepresentation = (req) => String(req.get("prefer") || "").includes("return=representation");

  app.get("/rest/v1/:name", (req, res) => {
    const rows = applyQuery(table(req.params.name), req.query);
    return res.json(pick(rows, req.query.select));
  });

  app.post("/rest/v1/:name", (req, res) => {
    const name = req.params.name;
    const rows = table(name);
    const body = Array.isArray(req.body) ? req.body : [req.body || {}];
    const created = [];
    const conflictKey = req.query.on_conflict;
    for (const item of body) {
      const record = { ...item };
      if (name === "orders") {
        if (!record.status) record.status = "في انتظار الدفع 💳";
        if (record.payment_method === undefined) record.payment_method = null;
        if (!record.created_at) record.created_at = new Date().toISOString();
        if (!record.updated_at) record.updated_at = record.created_at;
      }
      if (conflictKey && record[conflictKey] !== undefined) {
        const existing = rows.find((row) => String(row[conflictKey]) === String(record[conflictKey]));
        if (existing) {
          if (String(req.get("prefer") || "").includes("merge-duplicates")) {
            Object.assign(existing, record);
            created.push(existing);
            continue;
          }
          return res.status(409).json({ code: "23505", message: "duplicate key value" });
        }
      }
      rows.push(record);
      created.push(record);
    }
    if (wantsRepresentation(req)) return res.status(201).json(created);
    return res.status(201).json(null);
  });

  app.patch("/rest/v1/:name", (req, res) => {
    const rows = table(req.params.name);
    const matched = applyQuery(rows, req.query);
    for (const row of matched) Object.assign(row, req.body || {});
    if (wantsRepresentation(req)) return res.json(matched);
    return res.json(null);
  });

  app.delete("/rest/v1/:name", (req, res) => {
    const name = req.params.name;
    const rows = table(name);
    const matched = applyQuery(rows, req.query);
    const keep = rows.filter((row) => !matched.includes(row));
    tables.set(name, keep);
    if (wantsRepresentation(req)) return res.json(matched);
    return res.json(null);
  });

  /* ---------- Storage (bucket بسيط في الذاكرة) ---------- */
  const objects = new Map(); // "<bucket>/<key>" -> { buffer, contentType }

  app.use("/storage/v1", (req, res, next) => {
    // لو express.json استهلك الجسم (طلبات JSON) مفيش حاجة نستناها
    if (req.readableEnded) {
      req.rawBody = Buffer.alloc(0);
      return next();
    }
    // بنجمع الجسم الخام بنفسنا عشان الملفات الثنائية (مش JSON)
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      req.rawBody = Buffer.concat(chunks);
      next();
    });
    req.on("error", () => next());
  });

  app.use("/storage/v1", (req, res) => {
    const full = String(req.path || "").replace(/^\//, "");
    const parts = full.split("/");
    const action = parts[0];               // object | object/list | object/sign
    const bucket = parts[1] || "";
    const key = parts.slice(2).join("/");

    if (action === "object" && parts[1] === "list") {
      let parsed = req.body && typeof req.body === "object" ? req.body : {};
      if ((!parsed || !parsed.prefix) && req.rawBody && req.rawBody.length) {
        try { parsed = JSON.parse(req.rawBody.toString("utf8")); } catch {}
      }
      const prefix = String(parsed.prefix || "");
      const bucketName = parts[2] || "";
      const rows = [...objects.keys()]
        .filter((k) => k.startsWith(`${bucketName}/${prefix}`))
        .map((k) => ({ name: k.slice(`${bucketName}/${prefix}`.length) }));
      return res.json(rows);
    }
    if (req.method === "POST" && action === "object") {
      const payload = req.rawBody && req.rawBody.length
        ? req.rawBody
        : Buffer.from(JSON.stringify(req.body === undefined ? {} : req.body));
      objects.set(`${bucket}/${key}`, { buffer: payload, contentType: req.get("content-type") || "" });
      return res.json({ Key: `${bucket}/${key}` });
    }
    if (req.method === "GET" && action === "object") {
      const found = objects.get(`${bucket}/${key}`);
      if (!found) return res.status(404).json({ error: "not_found" });
      res.set("Content-Type", found.contentType || "application/octet-stream");
      // خيار للاختبار: نرجّع بايت مختلف عشان نتأكد إن التحقق بالبصمة بيمسك الغلط
      if (options.corruptGets) {
        const tampered = Buffer.from(found.buffer);
        if (tampered.length) tampered[0] = tampered[0] ^ 0xff;
        return res.end(tampered);
      }
      return res.end(found.buffer);
    }
    if (req.method === "DELETE" && action === "object") {
      const existed = objects.delete(`${bucket}/${key}`);
      return res.json({ message: existed ? "deleted" : "not_found" });
    }
    return res.status(400).json({ error: "unsupported_storage_call" });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    app,
    server,
    users,
    tables,
    calls,
    objects,
    table,
    get url() {
      const address = server.address();
      return `http://127.0.0.1:${address.port}`;
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}
