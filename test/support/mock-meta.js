/**
 * سيرفر Meta (Graph API) وهمي للاختبارات فقط.
 * بيحاكي: تبادل الكود، التوكن الطويل، debug_token، me، adaccounts، إلغاء الصلاحيات.
 */
import express from "express";

export async function createMockMeta(options = {}) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  const config = {
    appId: options.appId || "test-app-id",
    appSecret: options.appSecret || "test-app-secret",
    tokenUserId: options.tokenUserId || "fb-user-1",
    tokenUserName: options.tokenUserName || "Test User",
    expiresIn: options.expiresIn || 60 * 24 * 60 * 60,
    debugAppId: options.debugAppId || options.appId || "test-app-id",
    debugValid: options.debugValid !== false,
    failExchange: Boolean(options.failExchange),
    scopes: options.scopes || ["ads_read", "ads_management", "pages_show_list", "pages_read_engagement"],
    accounts: options.accounts || [
      { id: "act_101", name: "حساب تجريبي", account_status: 1, currency: "USD", timezone_name: "Africa/Cairo" }
    ]
  };

  const seen = { tokens: [], revoked: [], requests: [] };

  app.use((req, res, next) => {
    seen.requests.push({ method: req.method, url: req.originalUrl, auth: req.get("authorization") || "" });
    next();
  });

  app.all("/v27.0/oauth/access_token", (req, res) => {
    const params = { ...req.query, ...(req.body || {}) };
    if (config.failExchange) {
      return res.status(400).json({ error: { code: 100, type: "OAuthException", message: "Invalid verification code" } });
    }
    if (params.grant_type === "fb_exchange_token") {
      seen.tokens.push(params.fb_exchange_token);
      return res.json({ access_token: "long-lived-token", token_type: "bearer", expires_in: config.expiresIn });
    }
    if (params.code) {
      return res.json({ access_token: "short-lived-token", token_type: "bearer", expires_in: 3600 });
    }
    return res.status(400).json({ error: { code: 100, message: "missing code" } });
  });

  app.get("/v27.0/debug_token", (req, res) => {
    return res.json({
      data: {
        app_id: config.debugAppId,
        is_valid: config.debugValid,
        scopes: config.scopes,
        user_id: config.tokenUserId,
        expires_at: Math.floor(Date.now() / 1000) + config.expiresIn
      }
    });
  });

  app.get("/v27.0/me", (req, res) => {
    if (!req.get("authorization")) {
      return res.status(401).json({ error: { code: 190, message: "missing token" } });
    }
    return res.json({ id: config.tokenUserId, name: config.tokenUserName });
  });

  app.get("/v27.0/me/adaccounts", (req, res) => {
    return res.json({ data: config.accounts });
  });

  app.delete("/v27.0/me/permissions", (req, res) => {
    seen.revoked.push(req.get("authorization") || "");
    return res.json({ success: true });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    config,
    seen,
    get url() {
      const address = server.address();
      return `http://127.0.0.1:${address.port}`;
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}
