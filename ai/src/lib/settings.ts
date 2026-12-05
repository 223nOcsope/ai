import { z } from "zod";

export const MODES = ["all", "funny", "interesting", "emotional", "unexpected", "meme", "best"] as const;
export const SENSITIVITIES = ["strict", "balanced", "max"] as const;
export const ASPECTS = ["9:16", "16:9", "1:1"] as const;
export const FONTS = ["sans", "serif", "mono"] as const;
export const POSITIONS = ["bottom", "center", "top"] as const;

export const subtitleStyleSchema = z.object({
  enabled: z.boolean(),
  font: z.enum(FONTS),
  sizePct: z.number().min(2).max(9),
  position: z.enum(POSITIONS),
});

export const tiersSchema = z.object({
  excellent: z.number().int().min(0).max(100),
  strong: z.number().int().min(0).max(100),
  good: z.number().int().min(0).max(100),
  potential: z.number().int().min(0).max(100),
});

export const settingsSchema = z.object({
  mode: z.enum(MODES),
  sensitivity: z.enum(SENSITIVITIES),
  minScore: z.number().int().min(0).max(100),
  language: z.string().min(2).max(8),
  aspect: z.enum(ASPECTS),
  removePauses: z.boolean(),
  maxClips: z.number().int().min(1).max(200),
  subtitles: subtitleStyleSchema,
  tiers: tiersSchema,
});

export type Settings = z.infer<typeof settingsSchema>;
export type SubtitleStyle = z.infer<typeof subtitleStyleSchema>;

export const settingsPatchSchema = z.object({
  mode: z.enum(MODES).optional(),
  sensitivity: z.enum(SENSITIVITIES).optional(),
  minScore: z.number().int().min(0).max(100).optional(),
  language: z.string().min(2).max(8).optional(),
  aspect: z.enum(ASPECTS).optional(),
  removePauses: z.boolean().optional(),
  maxClips: z.number().int().min(1).max(200).optional(),
  subtitles: subtitleStyleSchema.partial().optional(),
  tiers: tiersSchema.partial().optional(),
});
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const DEFAULT_SETTINGS: Settings = {
  mode: "all",
  sensitivity: "balanced",
  minScore: 60,
  language: "auto",
  aspect: "9:16",
  removePauses: true,
  maxClips: 50,
  subtitles: { enabled: true, font: "sans", sizePct: 4.2, position: "bottom" },
  tiers: { excellent: 95, strong: 85, good: 70, potential: 60 },
};

export function mergeSettings(base?: unknown, patch?: SettingsPatch | null): Settings {
  const b = (base && typeof base === "object" ? base : {}) as Partial<Settings>;
  const merged = {
    ...DEFAULT_SETTINGS,
    ...b,
    ...(patch ?? {}),
    subtitles: { ...DEFAULT_SETTINGS.subtitles, ...(b.subtitles ?? {}), ...(patch?.subtitles ?? {}) },
    tiers: { ...DEFAULT_SETTINGS.tiers, ...(b.tiers ?? {}), ...(patch?.tiers ?? {}) },
  };
  const parsed = settingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/** Per-clip render settings (stored in generated_clips.settings). */
export const clipSettingsSchema = z.object({
  aspect: z.enum(ASPECTS),
  removePauses: z.boolean(),
  cropMode: z.enum(["auto", "fit", "manual"]),
  cropX: z.number().min(0).max(1),
  subtitles: subtitleStyleSchema,
});
export type ClipSettings = z.infer<typeof clipSettingsSchema>;

export function defaultClipSettings(s: Settings): ClipSettings {
  return { aspect: s.aspect, removePauses: s.removePauses, cropMode: "auto", cropX: 0.5, subtitles: s.subtitles };
}

export type ClipSettingsPatch = Omit<Partial<ClipSettings>, "subtitles"> & { subtitles?: Partial<SubtitleStyle> };

export function mergeClipSettings(base: unknown, patch?: ClipSettingsPatch | null, fallback?: Settings): ClipSettings {
  const d = defaultClipSettings(fallback ?? DEFAULT_SETTINGS);
  const b = (base && typeof base === "object" ? base : {}) as Partial<ClipSettings>;
  const merged = {
    ...d,
    ...b,
    ...(patch ?? {}),
    subtitles: { ...d.subtitles, ...(b.subtitles ?? {}), ...(patch?.subtitles ?? {}) },
  };
  const parsed = clipSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : d;
}

export const MIN_CLIP_SEC = 10;
export const MAX_CLIP_SEC = 25;
