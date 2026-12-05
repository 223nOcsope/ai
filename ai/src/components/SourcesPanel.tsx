const LABELS: Record<string, string> = {
  audio: "Аудио (громкость, смех, VAD)",
  speech: "Распознавание речи",
  visual: "Изображение (движение, сцены)",
  chat: "Чат",
  llm: "LLM-оценка контекста",
};

export type SourcesMap = Record<string, { ok: boolean; note: string }>;

/** Shows which analysis sources were actually available for a project — nothing is faked. */
export function SourcesPanel({ sources }: { sources: SourcesMap | null | undefined }) {
  const entries = Object.entries(sources ?? {}).filter(([k]) => LABELS[k]);
  if (!entries.length) return null;
  return (
    <div className="card p-5">
      <h3 className="mb-3 text-sm font-semibold text-white">Источники анализа</h3>
      <ul className="grid gap-2.5 sm:grid-cols-2">
        {entries.map(([k, v]) => (
          <li key={k} className="flex items-start gap-2.5 rounded-xl border border-white/[0.06] bg-ink-850 p-3">
            <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${v.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}`}>{v.ok ? "✓" : "!"}</span>
            <div className="min-w-0">
              <p className="text-sm text-zinc-200">{LABELS[k]}</p>
              <p className="text-xs leading-relaxed text-zinc-500">{v.note}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
