"use client";
import type { Settings } from "@/lib/settings";
import { t } from "@/lib/i18n";

const MODES = ["all", "funny", "interesting", "emotional", "unexpected", "meme", "best"] as const;
const SENS = ["strict", "balanced", "max"] as const;
const LANGS: Array<[string, string]> = [
  ["auto", "Определять автоматически"], ["ru", "Русский"], ["en", "English"], ["uk", "Українська"], ["de", "Deutsch"], ["es", "Español"],
  ["fr", "Français"], ["pt", "Português"], ["it", "Italiano"], ["pl", "Polski"], ["tr", "Türkçe"], ["ja", "日本語"], ["ko", "한국어"], ["zh", "中文"],
];

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-white/[0.07] bg-ink-850 px-3.5 py-3">
      <span>
        <span className="block text-sm text-zinc-100">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-zinc-500">{hint}</span>}
      </span>
      <span className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition ${checked ? "bg-accent-strong" : "bg-white/15"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-[18px]" : "left-0.5"}`} />
        <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      </span>
    </label>
  );
}

export function SettingsFields({ value, onChange, showTiers = false }: { value: Settings; onChange: (s: Settings) => void; showTiers?: boolean }) {
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <div>
        <label className="label">Что искать</label>
        <select className="input" value={value.mode} onChange={(e) => set("mode", e.target.value as Settings["mode"])}>
          {MODES.map((m) => <option key={m} value={m}>{t(`mode.${m}`)}</option>)}
        </select>
        <p className="mt-1.5 text-xs text-zinc-500">Режим меняет веса сигналов и формулу итоговой оценки.</p>
      </div>
      <div>
        <label className="label">Чувствительность поиска</label>
        <div className="grid grid-cols-3 gap-1.5">
          {SENS.map((s) => (
            <button key={s} type="button" onClick={() => set("sensitivity", s)} className={`rounded-xl border px-2 py-2.5 text-xs transition ${value.sensitivity === s ? "border-accent/60 bg-accent/15 text-white" : "border-white/10 bg-ink-850 text-zinc-400 hover:text-zinc-200"}`}>
              {s === "strict" ? "Строгий" : s === "balanced" ? "Сбалансированный" : "Максимальный"}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-zinc-500">{t(`sens.${value.sensitivity}`)}</p>
      </div>
      <div>
        <label className="label">Минимальный AI Score: <span className="text-white">{value.minScore}</span></label>
        <input type="range" min={0} max={100} value={value.minScore} onChange={(e) => set("minScore", Number(e.target.value))} className="w-full accent-[#8b7cff]" />
        <p className="mt-1 text-xs text-zinc-500">Моменты ниже порога не превращаются в клипы.</p>
      </div>
      <div>
        <label className="label">Язык речи</label>
        <select className="input" value={value.language} onChange={(e) => set("language", e.target.value)}>
          {LANGS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Формат клипов</label>
        <div className="grid grid-cols-3 gap-1.5">
          {(["9:16", "16:9", "1:1"] as const).map((a) => (
            <button key={a} type="button" onClick={() => set("aspect", a)} className={`rounded-xl border px-2 py-2.5 text-xs transition ${value.aspect === a ? "border-accent/60 bg-accent/15 text-white" : "border-white/10 bg-ink-850 text-zinc-400 hover:text-zinc-200"}`}>
              <span className="block text-sm font-semibold">{a}</span>
              <span className="text-[10px] opacity-70">{a === "9:16" ? "Shorts / Reels" : a === "16:9" ? "Горизонтальный" : "Квадрат"}</span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <label className="label">Максимум клипов</label>
        <input type="number" min={1} max={200} className="input" value={value.maxClips} onChange={(e) => set("maxClips", Math.max(1, Math.min(200, Number(e.target.value) || 1)))} />
      </div>
      <div className="md:col-span-2 grid gap-3 md:grid-cols-2">
        <Toggle checked={value.removePauses} onChange={(v) => set("removePauses", v)} label="Удалять паузы" hint="VAD убирает долгое молчание, но сохраняет комедийные паузы перед шуткой" />
        <Toggle checked={value.subtitles.enabled} onChange={(v) => set("subtitles", { ...value.subtitles, enabled: v })} label="Автосубтитры" hint="Требуется распознавание речи (ключ API)" />
      </div>
      {value.subtitles.enabled && (
        <div className="md:col-span-2 grid gap-4 rounded-xl border border-white/[0.07] bg-ink-850/60 p-4 md:grid-cols-3">
          <div>
            <label className="label">Шрифт субтитров</label>
            <select className="input" value={value.subtitles.font} onChange={(e) => set("subtitles", { ...value.subtitles, font: e.target.value as Settings["subtitles"]["font"] })}>
              <option value="sans">Sans (DejaVu Sans Bold)</option>
              <option value="serif">Serif (DejaVu Serif Bold)</option>
              <option value="mono">Mono (DejaVu Sans Mono Bold)</option>
            </select>
          </div>
          <div>
            <label className="label">Размер: <span className="text-white">{value.subtitles.sizePct.toFixed(1)}%</span></label>
            <input type="range" min={2.5} max={7} step={0.1} value={value.subtitles.sizePct} onChange={(e) => set("subtitles", { ...value.subtitles, sizePct: Number(e.target.value) })} className="w-full accent-[#8b7cff]" />
          </div>
          <div>
            <label className="label">Положение</label>
            <select className="input" value={value.subtitles.position} onChange={(e) => set("subtitles", { ...value.subtitles, position: e.target.value as Settings["subtitles"]["position"] })}>
              <option value="bottom">Снизу</option>
              <option value="center">По центру</option>
              <option value="top">Сверху</option>
            </select>
          </div>
        </div>
      )}
      {showTiers && (
        <div className="md:col-span-2 rounded-xl border border-white/[0.07] bg-ink-850/60 p-4">
          <label className="label">Пороги категорий оценки</label>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {([["excellent", "Исключительный"], ["strong", "Очень сильный"], ["good", "Хороший"], ["potential", "Потенциальный"]] as const).map(([k, n]) => (
              <div key={k}>
                <span className="mb-1 block text-xs text-zinc-400">{n} ≥</span>
                <input type="number" min={0} max={100} className="input" value={value.tiers[k]} onChange={(e) => set("tiers", { ...value.tiers, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
