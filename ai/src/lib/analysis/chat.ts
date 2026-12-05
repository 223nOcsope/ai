import { clamp } from "../format";

export interface ChatMsg {
  t: number;
  user: string;
  text: string;
}

export interface ChatSpike {
  t: number;
  rate: number;
  baseline: number;
  unique: number;
  topText: string;
  topShare: number;
  reactionShare: number;
  spamShare: number;
  valid: boolean;
  note: string;
}

export interface ChatAnalysis {
  seconds: number;
  score: Float32Array; // 0..1 per second, spam-filtered
  rate: Float32Array; // msgs/s smoothed over 5 s
  baseline: Float32Array;
  spikes: ChatSpike[];
  totalMessages: number;
  uniqueUsers: number;
}

const EMOTE_RE = /^(lol|lmao|lmfao|rofl|kek\w*|lul\w*|omegalul|lulw|haha\w*|pog\w*|wtf|omg|what|wut|nooo+|monka\w*|pepega\w*|icant|dead|clap|gg|ez|f|\?+|!+)$/i;
const CYR_REACT_RE = /(х[аa]+х[аa]+|ахах|ржу|лол|кек|угар|ааа+|жесть|пипец|капец|ничего себе|нифига|что\?)/i;
const SPAM_RE = /(https?:\/\/|www\.|discord\.gg|bit\.ly|buy (followers|views)|promo ?code|free (nitro|skins)|follow(ers)? (me|for))/i;

export function isReaction(text: string): boolean {
  const tokens = text.trim().split(/\s+/);
  if (CYR_REACT_RE.test(text)) return true;
  const hits = tokens.filter((t) => EMOTE_RE.test(t.replace(/[.,!]+$/g, ""))).length;
  return hits > 0 && hits >= tokens.length / 2;
}

export function isSpamMessage(m: ChatMsg): boolean {
  return SPAM_RE.test(m.text) || m.text.startsWith("!") || /bot$/i.test(m.user) || m.text.length > 220;
}

/** Parses Twitch/other chat dumps (JSON, CSV or "[h:mm:ss] user: text" lines). */
export function parseChat(raw: string, filename = ""): ChatMsg[] {
  const out: ChatMsg[] = [];
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return out;
  const push = (t: unknown, user: unknown, msg: unknown) => {
    const tt = Number(t);
    if (!Number.isFinite(tt) || tt < 0 || typeof msg !== "string" || !msg.trim()) return;
    out.push({ t: tt, user: String(user ?? "anon").slice(0, 64), text: msg.slice(0, 500) });
  };
  if (text.startsWith("{") || (text.startsWith("[") && !/^\[\s*\d+:\d/.test(text))) {
    let j: any;
    try {
      j = JSON.parse(text);
    } catch {
      throw new Error("Файл чата: некорректный JSON");
    }
    const arr: any[] = Array.isArray(j) ? j : Array.isArray(j.comments) ? j.comments : Array.isArray(j.messages) ? j.messages : [];
    for (const c of arr) {
      push(
        c.content_offset_seconds ?? c.time_in_seconds ?? c.offset ?? c.t ?? c.time ?? c.timestamp,
        c.commenter?.display_name ?? c.commenter?.name ?? c.author?.name ?? c.user ?? c.username ?? c.name,
        typeof c.message === "string" ? c.message : c.message?.body ?? c.text ?? c.body ?? c.content,
      );
    }
    return out.sort((a, b) => a.t - b.t);
  }
  const csv = filename.toLowerCase().endsWith(".csv");
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let m = /^\[?(\d+):(\d{2})(?::(\d{2}))?\]?\s+([^:]{1,64}):\s*(.+)$/.exec(line);
    if (m) {
      const t = m[3] !== undefined ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
      push(t, m[4], m[5]);
      continue;
    }
    if (csv) {
      m = /^"?([\d.]+)"?\s*[,;]\s*"?([^,;"]*)"?\s*[,;]\s*(.+)$/.exec(line);
      if (m) push(m[1], m[2], m[3].replace(/^"|"$/g, ""));
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

interface Bin {
  n: number;
  users: Map<string, number>;
  texts: Map<string, number>;
  react: number;
  spam: number;
}

export function analyzeChat(msgs: ChatMsg[], durationSec: number): ChatAnalysis {
  const seconds = Math.ceil(durationSec) + 1;
  const bins = new Map<number, Bin>();
  const allUsers = new Set<string>();
  for (const m of msgs) {
    const s = Math.floor(m.t);
    if (s >= seconds) continue;
    let b = bins.get(s);
    if (!b) bins.set(s, (b = { n: 0, users: new Map(), texts: new Map(), react: 0, spam: 0 }));
    b.n++;
    b.users.set(m.user, (b.users.get(m.user) ?? 0) + 1);
    const key = m.text.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 60);
    b.texts.set(key, (b.texts.get(key) ?? 0) + 1);
    if (isReaction(m.text)) b.react++;
    if (isSpamMessage(m)) b.spam++;
    allUsers.add(m.user);
  }

  const rate = new Float32Array(seconds);
  const baseline = new Float32Array(seconds);
  const score = new Float32Array(seconds);
  const info: Array<{ unique: number; topText: string; topShare: number; react: number; spam: number; n: number }> = new Array(seconds);

  for (let s = 0; s < seconds; s++) {
    let n = 0, react = 0, spam = 0;
    const users = new Map<string, number>();
    const texts = new Map<string, number>();
    for (let k = s - 2; k <= s + 2; k++) {
      const b = bins.get(k);
      if (!b) continue;
      n += b.n; react += b.react; spam += b.spam;
      b.users.forEach((v, u) => users.set(u, (users.get(u) ?? 0) + v));
      b.texts.forEach((v, t) => texts.set(t, (texts.get(t) ?? 0) + v));
    }
    rate[s] = n / 5;
    let topText = "", topCount = 0;
    texts.forEach((v, t) => {
      if (v > topCount) { topCount = v; topText = t; }
    });
    info[s] = { unique: users.size, topText, topShare: n ? topCount / n : 0, react: n ? react / n : 0, spam: n ? spam / n : 0, n };
    // one user dominating the window = spam, not an audience reaction
    let maxUser = 0;
    users.forEach((v) => (maxUser = Math.max(maxUser, v)));
    if (n && maxUser / n > 0.5 && n >= 6) info[s].spam = Math.max(info[s].spam, maxUser / n);
  }

  for (let s = 0; s < seconds; s++) {
    const lo = Math.max(0, s - 120);
    const hi = Math.max(0, s - 10);
    const w = Array.from(rate.subarray(lo, hi)).sort((a, b) => a - b);
    baseline[s] = Math.max(0.5, w.length ? w[Math.floor(w.length / 2)] : rate[s] * 0.5);
  }

  for (let s = 0; s < seconds; s++) {
    const i = info[s];
    if (i.n < 4) continue;
    const ratio = clamp((rate[s] / baseline[s] - 1.5) / 5, 0, 1);
    const abs = clamp(rate[s] / 40, 0, 1);
    const coherence = 0.5 + 0.5 * clamp(i.react * 1.5 + i.topShare, 0, 1);
    const crowd = Math.min(1, i.unique / 4);
    score[s] = clamp((0.7 * ratio + 0.3 * abs) * coherence * crowd * (1 - clamp(i.spam * 1.3, 0, 1)), 0, 1);
  }

  const spikes: ChatSpike[] = [];
  for (let s = 0; s < seconds; s++) {
    if (rate[s] < 1) continue;
    const ratio = rate[s] / baseline[s];
    if (ratio < 2.2) continue;
    let isMax = true;
    for (let k = Math.max(0, s - 10); k <= Math.min(seconds - 1, s + 10); k++) if (rate[k] > rate[s]) { isMax = false; break; }
    if (!isMax) continue;
    const i = info[s];
    const valid = i.spam < 0.5 && i.unique >= 3;
    spikes.push({
      t: s,
      rate: rate[s],
      baseline: baseline[s],
      unique: i.unique,
      topText: i.topText,
      topShare: i.topShare,
      reactionShare: i.react,
      spamShare: i.spam,
      valid,
      note: valid
        ? i.react > 0.3 ? "Реакция аудитории (смех/эмодзи)" : "Всплеск обсуждения"
        : i.spam >= 0.5 ? "Похоже на спам, рекламу или бота — игнорируется" : "Слишком мало уникальных зрителей — игнорируется",
    });
  }
  return { seconds, score, rate, baseline, spikes, totalMessages: msgs.length, uniqueUsers: allUsers.size };
}
