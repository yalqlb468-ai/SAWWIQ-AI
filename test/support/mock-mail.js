/**
 * خدمة بريد وهمية للاختبارات فقط (Webhook).
 */
import express from "express";

export async function createMockMail() {
  const app = express();
  app.use(express.json());
  const messages = [];

  app.post("/send", (req, res) => {
    messages.push(req.body || {});
    return res.json({ ok: true });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    messages,
    get url() {
      const address = server.address();
      return `http://127.0.0.1:${address.port}/send`;
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}
