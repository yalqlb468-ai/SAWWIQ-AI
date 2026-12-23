/**
 * طبقة الحماية التانية: قائمة الأدمن من متغير بيئة.
 * لو SAWWIQ_ADMIN_USER_IDS متحدد، لازم المستخدم يكون في القائمة
 * بالإضافة لإن الدور في app_metadata = admin.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./support/harness.js";

const ALLOWED_ID = "11111111-1111-1111-1111-111111111111";
const app = await bootApp({ meta: false, mail: false, env: { SAWWIQ_ADMIN_USER_IDS: ALLOWED_ID } });
test.after(() => app.close());

async function registerUser(tag) {
  const email = `${tag}${Date.now()}${Math.random().toString(16).slice(2, 6)}@example.com`;
  const reg = await app.api("/api/auth/register", {
    method: "POST",
    body: { name: tag, email, phone: "0910000000", country: "LY", password: "Passw0rd123" }
  });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "Passw0rd123" } });
  return { id: reg.json.user.id, email, token: login.json.token };
}

test("أدمن بدور صحيح لكن مش في القائمة → 401", async () => {
  const user = await registerUser("outsider");
  app.supabase.users.get(user.id).app_metadata = {
    ...app.supabase.users.get(user.id).app_metadata,
    sawwiq_role: "admin"
  };
  const denied = await app.api("/api/admin/orders", { token: user.token });
  assert.equal(denied.status, 401);
});

test("أدمن في القائمة + دور صحيح → 200", async () => {
  const email = `insider${Date.now()}@example.com`;
  app.supabase.users.set(ALLOWED_ID, {
    id: ALLOWED_ID,
    email,
    password: "Passw0rd123",
    user_metadata: { name: "مسموح" },
    app_metadata: { sawwiq_role: "admin", email_verified_by_app: true, session_epoch: 0 },
    created_at: new Date().toISOString()
  });
  const login = await app.api("/api/auth/login", { method: "POST", body: { email, password: "Passw0rd123" } });
  assert.equal(login.status, 200);
  const allowed = await app.api("/api/admin/orders", { token: login.json.token });
  assert.equal(allowed.status, 200);
});

test("مفتاح الإدارة القديم لسه شغال لو مش مقفول، والقائمة مش بتأثر عليه", async () => {
  const viaKey = await app.api("/api/admin/orders", { adminKey: "test-admin-key-1234567890" });
  assert.equal(viaKey.status, 200);
});
