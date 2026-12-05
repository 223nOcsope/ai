import assert from "node:assert/strict";
import test from "node:test";
import { analyzeEnvelope, detectVoice } from "../src/lib/analysis/audio";
import { analyzeChat, parseChat, type ChatMsg } from "../src/lib/analysis/chat";
import { dedupeScored, detectCandidates } from "../src/lib/analysis/moments";
import type { TranscriptSeg } from "../src/lib/analysis/types";
import { fitDuration, mapToOutput, planPauses, totalLength } from "../src/lib/clipplan";
import { isPrivateIp, parsePublicUrl } from "../src/lib/ssrf";
import { buildAss, buildCues, wrapText } from "../src/lib/subtitles";
import { computeScore, effectiveMinScore, tierOf } from "../src/lib/analysis/scoring";
import { mergeSettings } from "../src/lib/settings";

// ---------- helpers: synthetic 20 ms envelope (dB) --------------------------------------------
function envelope(totalSec: number, f: (t: number) => number) {
  const n = Math.floor(totalSec / 0.02);
  const env = new Float32Array(n);
  const zcr = new Float32Array(n).fill(0.1);
  for (let i = 0; i < n; i++) env[i] = f(i * 0.02);
  return { env, zcr };
}

test("clip duration is always forced into 10–25 s", () => {
  const cutIns = [5, 12, 20, 30, 41];
  const cutOuts = [8, 15, 26, 36, 47];
  for (const [s, e, p] of [[50, 52, 51], [10, 80, 40], [0, 3, 1], [95, 100, 99], [20, 46, 30], [0, 100, 50]]) {
    const [fs, fe] = fitDuration(s, e, p, 100, cutIns, cutOuts);
    assert.ok(fe - fs >= 10, `too short ${fs}-${fe}`);
    assert.ok(fe - fs <= 25, `too long ${fs}-${fe}`);
    assert.ok(fs >= 0 && fe <= 100);
  }
});

test("pause removal: long silence cut, comedic pause before the peak kept, never below 10 s", () => {
  const silences: Array<[number, number]> = [[14, 17], [24, 25.2]];
  const plan = planPauses(10, 30, 25.6, silences);
  assert.ok(plan.removedSec > 1.5, "long pause should be shortened");
  assert.ok(totalLength(plan.segments) >= 10.3);
  // the 1.2 s comedic pause right before the peak (24–25.2) must be preserved entirely
  const covered = plan.segments.some(([s, e]) => s <= 24 && e >= 25.2);
  assert.ok(covered, "comedic pause must stay");
  // timeline mapping is monotonic
  assert.ok(mapToOutput(plan.segments, 20) < mapToOutput(plan.segments, 28));
  const tight = planPauses(0, 11, 5, [[2, 6]]);
  assert.ok(totalLength(tight.segments) >= 10.3, "must not drop under the minimum");
});

test("VAD finds speech and silences; laughter-like bursts score above steady speech", () => {
  const { env, zcr } = envelope(40, (t) => {
    if (t < 5) return -70; // silence
    if (t < 15) return -30 + 3 * Math.sin(t * 3); // steady speech-like
    if (t < 20) return -70;
    if (t < 28) return -22 + 10 * Math.sin(2 * Math.PI * 4.5 * t); // 4.5 Hz bursts (laughter)
    return -70;
  });
  const a = analyzeEnvelope(env, zcr);
  assert.ok(a.silences.some(([s, e]) => s < 1 && e > 4.5), "leading silence detected");
  assert.ok(a.speechSegments.length >= 2);
  const laugh = Math.max(...Array.from(a.laughter.subarray(22, 26)));
  const steady = Math.max(...Array.from(a.laughter.subarray(7, 12)));
  assert.ok(laugh > 0.3, `laughter ${laugh}`);
  assert.ok(laugh > steady, "bursts must beat steady speech");
  const v = detectVoice(env, -50);
  assert.ok(v.speechSegments[0][0] >= 4.9);
});

test("chat parsing supports JSON, CSV and text; spikes need unique viewers and are filtered from spam", () => {
  const j = parseChat(JSON.stringify({ comments: [{ content_offset_seconds: 3, commenter: { display_name: "a" }, message: { body: "hi" } }] }), "x.json");
  assert.equal(j.length, 1);
  assert.equal(parseChat("[0:01:05] bob: KEKW\n[0:01:06] ann: LUL", "c.txt")[1].t, 66);
  assert.equal(parseChat("12.5,zed,haha\n13,kim,lol", "c.csv").length, 2);

  const msgs: ChatMsg[] = [];
  for (let t = 0; t < 300; t++) if (t % 4 === 0) msgs.push({ t, user: `u${t % 7}`, text: "gg wp" });
  for (let i = 0; i < 400; i++) msgs.push({ t: 100 + (i % 5) + i / 400, user: `viewer${i}`, text: i % 3 ? "KEKW" : "LUL" }); // real reaction at ~100 s
  for (let i = 0; i < 400; i++) msgs.push({ t: 200 + (i % 5), user: "spambot", text: "buy followers http://spam.example" }); // spam at ~200 s
  msgs.sort((a, b) => a.t - b.t);
  const c = analyzeChat(msgs, 300);
  assert.ok(c.score[102] > 0.4, `reaction score ${c.score[102]}`);
  assert.ok(c.score[202] < 0.1, `spam must be filtered ${c.score[202]}`);
  assert.ok(c.spikes.some((s) => s.valid && Math.abs(s.t - 102) < 6));
  assert.ok(c.spikes.some((s) => !s.valid && Math.abs(s.t - 202) < 6));
});

test("moment detection: finds the real event with 10–25 s clips, ignores lone loud noise and de-duplicates", () => {
  const dur = 600;
  const n = dur + 1;
  const energy = new Float32Array(n), emotion = new Float32Array(n), laughter = new Float32Array(n), speech = new Float32Array(n);
  speech.fill(0.7);
  for (let t = 300; t < 304; t++) { energy[t] = 0.9; emotion[t] = 0.8; }
  for (let t = 304; t < 312; t++) laughter[t] = 0.9; // reaction after the joke
  for (let t = 100; t < 102; t++) { energy[t] = 1; speech[t] = 0; } // loud noise without speech/other signals
  const chat = { seconds: n, score: new Float32Array(n), rate: new Float32Array(n), baseline: new Float32Array(n).fill(2), spikes: [], totalMessages: 100, uniqueUsers: 50 };
  for (let t = 305; t < 310; t++) { chat.score[t] = 0.8; chat.rate[t] = 40; }
  const transcript: TranscriptSeg[] = [
    { start: 292, end: 298.5, text: "Так вот, захожу я в магазин и говорю продавцу" },
    { start: 299, end: 303.5, text: "А он мне: это не магазин, это ваша квартира!" },
  ];
  const audio = { seconds: n, energy, emotion, laughter, speech, loudDb: new Float32Array(n), speechSegments: [[292, 303.5]] as Array<[number, number]>, silences: [[0, 291.5], [303.6, 304.2]] as Array<[number, number]>, thresholdDb: -40, noiseFloorDb: -70 };
  const cands = detectCandidates({ duration: dur, audio, chat, transcript }, { mode: "all", sensitivity: "balanced", maxClips: 20 });
  assert.ok(cands.length >= 1, "event must be found");
  for (const c of cands) {
    assert.ok(c.end - c.start >= 10 && c.end - c.start <= 25, `duration ${c.end - c.start}`);
    assert.ok(Math.abs(c.peak - 100) > 10, "lone loud noise must not become a clip");
  }
  const best = cands.find((c) => c.peak >= 298 && c.peak <= 315)!;
  assert.ok(best, "candidate around the joke");
  assert.ok(best.start <= 299 && best.end >= 310, `clip must contain setup and reaction: ${best.start}-${best.end}`);
  const dup = dedupeScored([{ start: 10, end: 25, peak: 18, score: 80 }, { start: 14, end: 28, peak: 22, score: 70 }, { start: 100, end: 115, peak: 108, score: 75 }], 10);
  assert.equal(dup.length, 2);
});

test("scoring tiers and configurable thresholds", () => {
  const t = mergeSettings(null).tiers;
  assert.equal(tierOf(96, t), "excellent");
  assert.equal(tierOf(88, t), "strong");
  assert.equal(tierOf(72, t), "good");
  assert.equal(tierOf(61, t), "potential");
  assert.equal(tierOf(40, t), "low");
  assert.equal(tierOf(40, { ...t, potential: 30 }), "potential");
  assert.ok(effectiveMinScore({ minScore: 0, sensitivity: "strict" }) > effectiveMinScore({ minScore: 0, sensitivity: "max" }));
  const strong = { funny: 90, interesting: 60, emotional: 50, surprise: 40, chat: 80, laughter: 85, context: 80, standalone: 80 };
  const weak = { funny: 20, interesting: 30, emotional: 20, surprise: 10, chat: 0, laughter: 0, context: 50, standalone: 50 };
  assert.ok(computeScore(strong, "funny", true, 0.99) > computeScore(weak, "funny", true, 0.5));
  assert.ok(computeScore({ ...strong, funny: 30, emotional: 95 }, "emotional", true, 0.9) > computeScore({ ...strong, funny: 30, emotional: 95 }, "funny", true, 0.9));
});

test("subtitles: word-aligned cues, no overflow, ASS timing follows removed pauses", () => {
  const words = "Это очень длинная фраза которая должна аккуратно разбиться на несколько читаемых строк для телефона".split(" ");
  let t = 10;
  const seg: TranscriptSeg = { start: 10, end: 10 + words.length * 0.4, text: words.join(" ") + ".", words: words.map((w) => ({ w, s: (t += 0.4) - 0.4, e: t - 0.05 })) };
  const cues = buildCues([seg], 10, 20, "9:16");
  assert.ok(cues.length >= 2);
  for (const c of cues) {
    assert.ok(c.text.length <= 40, c.text);
    assert.ok(c.end > c.start);
  }
  assert.deepEqual(cues.map((c) => c.text).join(" ").replace(/\.$/, ""), words.join(" "));
  const ass = buildAss(cues, { width: 1080, height: 1920, aspect: "9:16", style: { enabled: true, font: "sans", sizePct: 4.2, position: "bottom" }, segments: [[10, 14], [16, 24]] });
  assert.match(ass, /PlayResX: 1080/);
  assert.match(ass, /Dialogue:/);
  assert.ok(wrapText("one two three four five six", 10).every((l) => l.length <= 10));
});

test("SSRF protection rejects internal addresses and non-http schemes", () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) assert.ok(isPrivateIp(ip), ip);
  assert.ok(!isPrivateIp("8.8.8.8"));
  for (const u of ["http://localhost/a.mp4", "http://127.0.0.1/a", "http://[::1]/a", "file:///etc/passwd", "ftp://x/y", "http://user:pw@example.com/a", "http://169.254.169.254/latest"]) {
    assert.throws(() => parsePublicUrl(u), u);
  }
  assert.doesNotThrow(() => parsePublicUrl("https://example.com/video.mp4"));
});
