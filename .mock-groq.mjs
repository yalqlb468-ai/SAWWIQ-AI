/**
 * مزوّد ذكاء اصطناعي وهمي للقياس: بيحاكي زمن أول رمز وسرعة التوليد،
 * وبيدعم الرد العادي (non-stream) والرد المتدفق (SSE).
 * الاستخدام: node .mock-groq.mjs [port] [ttftMs] [tokensPerSecond] [tokens]
 */
import { createServer } from "node:http";

const port = Number(process.argv[2] || 9911);
const TTFT = Number(process.argv[3] || 400);
const TPS = Number(process.argv[4] || 50);
const TOKENS = Number(process.argv[5] || 600);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const words = "خطة إعلانية مختصرة: حدد الجمهور، اكتب عرضًا واضحًا، اختبر ثلاث صور، وقس النتيجة أسبوعيًا.".split(" ");

function chunk(i) {
  return words[i % words.length] + (i % 7 === 0 ? "\n" : " ");
}

const server = createServer(async (req, res) => {
  if (!req.url.includes("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const c of req) body += c;
  let payload = {};
  try { payload = JSON.parse(body); } catch {}

  if (payload.stream) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    await sleep(TTFT);
    for (let i = 0; i < TOKENS; i += 1) {
      const frame = {
        id: "mock",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { content: chunk(i) }, finish_reason: null }]
      };
      res.write(`data: ${JSON.stringify(frame)}\n\n`);
      await sleep(1000 / TPS);
    }
    res.write(`data: ${JSON.stringify({ id: "mock", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  const total = TTFT + (TOKENS / TPS) * 1000;
  await sleep(total);
  let text = "";
  for (let i = 0; i < TOKENS; i += 1) text += chunk(i);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    id: "mock",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: {
      prompt_tokens: Math.round((body.length || 0) / 4),
      completion_tokens: TOKENS
    }
  }));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mock groq on ${port} | TTFT=${TTFT}ms | ${TPS} tok/s | ${TOKENS} tokens`);
});
