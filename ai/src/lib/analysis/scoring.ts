import { clamp } from "../format";
import type { Settings } from "../settings";
import type { Candidate } from "./moments";

export interface Dimensions {
  funny: number;
  interesting: number;
  emotional: number;
  surprise: number;
  chat: number;
  laughter: number;
  context: number;
  standalone: number;
}

export type Tier = "excellent" | "strong" | "good" | "potential" | "low";

export function tierOf(score: number, t: Settings["tiers"]): Tier {
  if (score >= t.excellent) return "excellent";
  if (score >= t.strong) return "strong";
  if (score >= t.good) return "good";
  if (score >= t.potential) return "potential";
  return "low";
}

export const TIER_LABEL: Record<Tier, string> = {
  excellent: "Исключительный момент",
  strong: "Очень сильный клип",
  good: "Хороший клип",
  potential: "Потенциально интересный",
  low: "Не рекомендуется",
};

/** Signal-based estimates of every dimension (0..100). Used standalone, or blended with the LLM judgement. */
export function heuristicDimensions(c: Candidate, hasChat: boolean): Dimensions {
  const s = c.stats;
  const setupThenReaction = s.setupSpeech > 0.35 && s.laughAfter > 0.25 ? 0.15 : 0;
  const funny = clamp(0.45 * Math.max(s.laughter, s.textLaugh * 0.9) + 0.3 * s.textLaugh + 0.25 * s.chat + setupThenReaction, 0, 1);
  const emotional = clamp(0.55 * s.emotion + 0.25 * s.energy + 0.2 * s.textExc, 0, 1);
  const surprise = clamp(0.4 * s.energyJump * 2 + 0.35 * s.visual + 0.25 * s.textExc, 0, 1);
  const interesting = clamp(0.5 * s.speechRatio + 0.25 * s.motion * 2 + 0.25 * Math.max(s.textExc, s.textLaugh), 0, 1);
  const context = clamp(0.5 + (c.alignedStart ? 0.2 : 0) + (c.alignedEnd ? 0.2 : 0) + (s.setupSpeech > 0.3 ? 0.1 : 0) - clamp(s.silenceRatio - 0.25, 0, 1) * 0.6, 0, 1);
  const standalone = clamp(0.4 + (c.alignedStart ? 0.3 : 0) + (c.alignedEnd ? 0.3 : 0) - clamp(s.silenceRatio - 0.25, 0, 1) * 0.4, 0, 1);
  return {
    funny: funny * 100,
    interesting: interesting * 100,
    emotional: emotional * 100,
    surprise: surprise * 100,
    chat: hasChat ? s.chat * 100 : 0,
    laughter: s.laughter * 100,
    context: context * 100,
    standalone: standalone * 100,
  };
}

export function blendDimensions(h: Dimensions, llm: Partial<Dimensions>, llmWeight = 0.65): Dimensions {
  const mix = (k: keyof Dimensions) => (llm[k] === undefined ? h[k] : llmWeight * (llm[k] as number) + (1 - llmWeight) * h[k]);
  return {
    funny: mix("funny"),
    interesting: mix("interesting"),
    emotional: mix("emotional"),
    surprise: mix("surprise"),
    chat: h.chat,
    laughter: h.laughter,
    context: mix("context"),
    standalone: mix("standalone"),
  };
}

const PRIMARY: Record<Settings["mode"], Partial<Record<"funny" | "emotional" | "surprise" | "interesting" | "chat", number>> | "max"> = {
  all: "max",
  best: "max",
  funny: { funny: 0.85, emotional: 0.05, surprise: 0.05, interesting: 0.05 },
  emotional: { emotional: 0.7, surprise: 0.1, funny: 0.1, interesting: 0.1 },
  interesting: { interesting: 0.7, emotional: 0.1, funny: 0.1, surprise: 0.1 },
  unexpected: { surprise: 0.7, emotional: 0.1, funny: 0.1, interesting: 0.1 },
  meme: { funny: 0.45, chat: 0.4, surprise: 0.15 },
};

/** Final 0..100 score. `videoPercentile` (0..1) calibrates against the rest of this particular video. */
export function computeScore(d: Dimensions, mode: Settings["mode"], hasChat: boolean, videoPercentile: number): number {
  const p = PRIMARY[mode];
  let primary: number;
  if (p === "max") primary = Math.max(d.funny, d.emotional, d.surprise, d.interesting * 0.9);
  else primary = Object.entries(p).reduce((a, [k, w]) => a + (w as number) * (d[k as keyof Dimensions] as number), 0);
  const crowd = hasChat ? Math.max(d.chat, d.laughter) : d.laughter;
  const raw = 0.55 * primary + 0.15 * crowd + 0.15 * d.context + 0.15 * d.standalone;
  return Math.round(clamp(0.8 * raw + 0.2 * videoPercentile * 100, 0, 100));
}

export function categoryOf(d: Dimensions, hasChat: boolean): string {
  const entries: Array<[string, number]> = [
    ["funny", d.funny],
    ["emotional", d.emotional],
    ["unexpected", d.surprise],
    ["interesting", d.interesting * 0.9],
  ];
  if (hasChat) entries.push(["meme", d.chat * 0.9]);
  return entries.sort((a, b) => b[1] - a[1])[0][0];
}

export const SENSITIVITY_MIN_SCORE: Record<Settings["sensitivity"], number> = { strict: 70, balanced: 55, max: 40 };
export function effectiveMinScore(s: Pick<Settings, "minScore" | "sensitivity">) {
  return Math.max(s.minScore, SENSITIVITY_MIN_SCORE[s.sensitivity]);
}

export const CATEGORY_LABEL: Record<string, string> = {
  funny: "Смешной момент",
  emotional: "Эмоциональная реакция",
  unexpected: "Неожиданное событие",
  interesting: "Интересный момент",
  meme: "Мемный момент",
};

/** Human-readable explanation built from real signals (used when no LLM is configured). */
export function buildReason(c: Candidate, d: Dimensions, hasChat: boolean, hasSpeech: boolean): string {
  const s = c.stats;
  const parts: string[] = [];
  if (s.laughter > 0.35) parts.push("в аудио обнаружен ритмичный смех");
  if (s.textLaugh > 0.5) parts.push("в речи есть смех или шутливые реплики");
  if (s.emotion > 0.5 || s.energy > 0.6) parts.push("резкий эмоциональный подъём голоса относительно обычного уровня");
  if (hasChat && s.chat > 0.3) parts.push(`всплеск чата: до ${s.chatRate.toFixed(0)} сообщ./с при норме ~${s.chatBaseline.toFixed(1)}`);
  if (s.visual > 0.4) parts.push("резкое изменение картинки на экране");
  if (s.textExc > 0.5) parts.push("восклицания/удивление в речи");
  if (!parts.length) parts.push("совпадение нескольких слабых сигналов");
  const ctx: string[] = [];
  if (c.alignedStart) ctx.push("клип начинается с начала фразы");
  if (c.alignedEnd) ctx.push("заканчивается после затухания реакции");
  if (hasSpeech && s.setupSpeech > 0.3) ctx.push("включена предыстория");
  const sig = parts.join("; ");
  return sig.charAt(0).toUpperCase() + sig.slice(1) + (ctx.length ? ". " + ctx.join(", ") + "." : ".");
}
