// Minimal OpenAI-compatible mock (STT + chat) used to exercise the real AI code paths without an API key.
// Usage: node tests/mock-ai.mjs   then start the app with OPENAI_API_KEY=test OPENAI_BASE_URL=http://127.0.0.1:4010
import http from "node:http";

const words = (t, s, e) => {
  const w = t.split(" ");
  const d = (e - s) / w.length;
  return w.map((x, i) => ({ word: x, start: s + i * d, end: s + (i + 1) * d - 0.03 }));
};
const segs = [
  ["Алло, это проверка связи", 2, 5], // spoken in silence → must be dropped as an STT hallucination
  ["Так вот, захожу я в магазин и говорю продавцу, что хочу купить диван.", 51, 57.4],
  ["А он мне: это не магазин, это ваша квартира!", 58.2, 61.5],
  ["Ха-ха-ха, ну ты даёшь!", 62, 65],
];

http
  .createServer((req, res) => {
    const body = [];
    req.on("data", (c) => body.push(c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("/audio/transcriptions")) {
        const segments = segs.map(([text, start, end]) => ({ start, end, text, avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.2 }));
        return res.end(
          JSON.stringify({
            text: segs.map((s) => s[0]).join(" "),
            segments,
            words: segs.flatMap(([t, s, e]) => words(t.replace(/[.,!:]/g, ""), s, e)),
          }),
        );
      }
      if (req.url.endsWith("/chat/completions")) {
        const parsed = JSON.parse(Buffer.concat(body).toString());
        const user = JSON.stringify(parsed.messages[1].content);
        console.log("[mock] chat call, images:", (user.match(/image_url/g) || []).length, "transcript fenced:", user.includes("untrusted_transcript"));
        return res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    funny: 92, interesting: 70, emotional: 60, surprise: 85, context: 88, standalone: 90, category: "funny", keep: true,
                    startAdjust: 0, endAdjust: 0,
                    title: "Это не магазин, это ваша квартира",
                    description: "Рассказчик путает магазин с собственной квартирой, и все смеются.",
                    reason: "Классическая структура шутки: предыстория, неожиданный ответ и смех.",
                  }),
                },
              },
            ],
          }),
        );
      }
      res.statusCode = 404;
      res.end("{}");
    });
  })
  .listen(4010, () => console.log("mock ai on 4010"));
