"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, usePoll } from "@/lib/client";
import { fmtBytes, fmtTime } from "@/lib/format";
import { CATEGORY_LABEL } from "@/lib/analysis/scoring";
import { Toggle } from "./SettingsFields";
import { ScoreBadge, StatusBadge } from "./ui";

interface Cue { startSec: number; endSec: number; text: string; edited?: boolean }
interface Settings {
  aspect: "9:16" | "16:9" | "1:1"; removePauses: boolean; cropMode: "auto" | "fit" | "manual"; cropX: number;
  subtitles: { enabled: boolean; font: "sans" | "serif" | "mono"; sizePct: number; position: "bottom" | "center" | "top" };
}
interface Version { id: string; versionNo: number; kind: string; status: string; durationSec: number | null; startSec: number; endSec: number; sizeBytes: number | null; error: string | null; params: { resolvedCropMode?: string; pausesRemovedSec?: number } }
interface ClipResp {
  clip: { id: string; title: string; description: string; reason: string; category: string; score: number; startSec: number; endSec: number; peakSec: number; status: string; settings: Settings; currentVersionId: string | null; autoVersionId: string | null };
  project: { id: string; title: string };
  video: { id: string; title: string; durationSec: number | null; width: number | null; height: number | null };
  versions: Version[];
  subtitles: Array<{ startSec: number; endSec: number; text: string; edited: boolean }>;
  moment: { startSec: number; endSec: number; funny: number; interesting: number; emotional: number; surprise: number; chat: number; laughter: number; context: number; standalone: number } | null;
}
interface Timeline { from: number; to: number; duration: number; signals: Record<"energy" | "laughter" | "speech" | "motion" | "chat", number[]>; transcript: Array<{ start: number; end: number; text: string }> }

const DIMS: Array<[keyof NonNullable<ClipResp["moment"]>, string]> = [
  ["funny", "Смешно"], ["interesting", "Интересно"], ["emotional", "Эмоции"], ["surprise", "Неожиданность"], ["laughter", "Смех"], ["chat", "Чат"], ["context", "Контекст"], ["standalone", "Самостоятельность"],
];

export function ClipEditor({ clipId }: { clipId: string }) {
  const { data, reload } = usePoll<ClipResp>(`/api/clips/${clipId}`, (d) => (d?.versions.some((v) => v.status === "rendering") ? 2000 : 0));
  const [tl, setTl] = useState<Timeline | null>(null);
  const [init, setInit] = useState(false);
  const [title, setTitle] = useState("");
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewVersion, setPreviewVersion] = useState<string | null>(null);
  const srcVideo = useRef<HTMLVideoElement>(null);
  const frameBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<Timeline>(`/api/clips/${clipId}/timeline`).then(setTl).catch(() => undefined);
  }, [clipId]);

  useEffect(() => {
    if (data && !init) {
      setTitle(data.clip.title);
      setStart(data.clip.startSec);
      setEnd(data.clip.endSec);
      setSettings(data.clip.settings);
      setCues(data.subtitles.map((s) => ({ startSec: s.startSec, endSec: s.endSec, text: s.text, edited: s.edited })));
      setInit(true);
    }
  }, [data, init]);

  const rendering = data?.versions.some((v) => v.status === "rendering") ?? false;
  const duration = end - start;
  const durOk = duration >= 10 && duration <= 25;
  const shownVersion = previewVersion ?? data?.clip.currentVersionId ?? null;

  const bars = useMemo(() => {
    if (!tl) return [];
    return tl.signals.energy.map((e, i) => ({ e, l: tl.signals.laughter[i] ?? 0, c: tl.signals.chat[i] ?? 0, m: tl.signals.motion[i] ?? 0 }));
  }, [tl]);

  if (!data || !settings || !init) return <div className="card h-96 animate-pulse" />;
  const { clip, video, versions, moment } = data;
  const vidAR = video.width && video.height ? video.width / video.height : 16 / 9;
  const targetAR = settings.aspect === "9:16" ? 9 / 16 : settings.aspect === "1:1" ? 1 : 16 / 9;
  const cropW = Math.min(1, targetAR / vidAR) * 100;
  const cropLeft = settings.cropX * (100 - cropW);
  const showCrop = vidAR > targetAR + 0.01 && settings.cropMode !== "fit";

  const upSettings = (p: Partial<Settings>) => setSettings({ ...settings, ...p });
  const upSub = (p: Partial<Settings["subtitles"]>) => setSettings({ ...settings, subtitles: { ...settings.subtitles, ...p } });

  function moveCrop(e: React.PointerEvent) {
    if (settings!.cropMode !== "manual" || !frameBox.current || (e.type === "pointermove" && e.buttons !== 1)) return;
    const r = frameBox.current.getBoundingClientRect();
    const center = ((e.clientX - r.left) / r.width) * 100;
    const x = (center - cropW / 2) / Math.max(1, 100 - cropW);
    upSettings({ cropX: Math.min(1, Math.max(0, x)) });
  }

  async function saveAndRender() {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/clips/${clipId}`, { method: "PATCH", json: { title, startSec: round(start), endSec: round(end), settings } });
      await api(`/api/clips/${clipId}/subtitles`, {
        method: "PUT",
        json: { cues: cues.filter((c) => c.text.trim()).map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text, edited: c.edited })) },
      });
      await api(`/api/clips/${clipId}/render`, { method: "POST", json: { kind: "edited" } });
      setMsg({ ok: true, text: "Рендеринг новой версии запущен. Автоматическая версия остаётся доступной." });
      setPreviewVersion(null);
      await reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }

  async function regenerate() {
    if (!confirm("Сбросить границы, субтитры и формат к решению AI и создать новую авто-версию?")) return;
    setBusy(true);
    try {
      await api(`/api/clips/${clipId}/render`, { method: "POST", json: { kind: "regenerate" } });
      setInit(false);
      setPreviewVersion(null);
      await reload();
      setMsg({ ok: true, text: "Клип перегенерируется по исходным AI-границам" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }

  async function useVersion(id: string) {
    try {
      await api(`/api/clips/${clipId}`, { method: "PATCH", json: { currentVersionId: id } });
      setPreviewVersion(null);
      await reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  function playSource() {
    const v = srcVideo.current;
    if (!v) return;
    v.currentTime = start;
    void v.play();
    const stop = () => { if (v.currentTime >= end) { v.pause(); v.removeEventListener("timeupdate", stop); } };
    v.addEventListener("timeupdate", stop);
  }

  const span = tl ? tl.to - tl.from : 1;
  const inRange = (t: number) => t >= start && t <= end;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/projects/${data.project.id}`} className="text-sm text-zinc-500 hover:text-white">← {data.project.title}</Link>
          <div className="mt-2 flex items-center gap-3">
            <ScoreBadge score={clip.score} />
            <span className="chip">{CATEGORY_LABEL[clip.category] ?? clip.category}</span>
            <span className="text-xs text-zinc-500">в источнике {fmtTime(clip.startSec)} – {fmtTime(clip.endSec)} (AI)</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn" disabled={busy || rendering} onClick={() => void regenerate()}>↻ Сбросить к AI</button>
          <button className="btn btn-primary" disabled={busy || rendering || !durOk} onClick={() => void saveAndRender()}>{rendering ? "Рендеринг…" : "Создать новую версию"}</button>
        </div>
      </div>
      {msg && <p className={`rounded-lg border px-3 py-2 text-sm ${msg.ok ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-200" : "border-red-500/20 bg-red-500/10 text-red-300"}`}>{msg.text}</p>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,340px)_1fr]">
        {/* player + versions */}
        <div className="space-y-4">
          <div className="card overflow-hidden p-2">
            {shownVersion ? (
              <video key={shownVersion} src={`/api/clips/${clipId}/file?version=${shownVersion}`} controls playsInline className="max-h-[560px] w-full rounded-xl bg-black object-contain" />
            ) : (
              <div className="flex aspect-[9/16] max-h-[560px] items-center justify-center rounded-xl bg-black text-sm text-zinc-500">{rendering ? "Рендеринг…" : "Нет готовой версии"}</div>
            )}
          </div>
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold text-white">Версии</h3>
            <ul className="space-y-2">
              {versions.map((v) => (
                <li key={v.id} className={`rounded-xl border p-2.5 text-xs ${clip.currentVersionId === v.id ? "border-accent/40 bg-accent/10" : "border-white/[0.07]"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-zinc-100">v{v.versionNo} · {v.kind === "auto" ? "авто (AI)" : "правка"}</span>
                    <StatusBadge status={v.status} />
                  </div>
                  <p className="mt-1 text-zinc-500">
                    {v.durationSec ? `${v.durationSec.toFixed(1)} с · ` : ""}{fmtBytes(v.sizeBytes)} · {fmtTime(v.startSec)}–{fmtTime(v.endSec)}
                    {v.params?.pausesRemovedSec ? ` · убрано пауз: ${v.params.pausesRemovedSec.toFixed(1)} с` : ""}
                    {v.params?.resolvedCropMode ? ` · кадр: ${v.params.resolvedCropMode}` : ""}
                  </p>
                  {v.error && <p className="mt-1 text-red-300">{v.error}</p>}
                  {v.status === "ready" && (
                    <div className="mt-2 flex gap-1.5">
                      <button className="btn btn-sm" onClick={() => setPreviewVersion(v.id)}>Смотреть</button>
                      {clip.currentVersionId !== v.id && <button className="btn btn-sm" onClick={() => void useVersion(v.id)}>Сделать текущей</button>}
                      <a className="btn btn-sm" href={`/api/clips/${clipId}/file?download=1&version=${v.id}`}>⬇</a>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
          {moment && (
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-white">Оценка AI</h3>
              <ul className="space-y-2">
                {DIMS.map(([k, n]) => (
                  <li key={k} className="text-xs">
                    <div className="mb-1 flex justify-between text-zinc-400"><span>{n}</span><span className="tabular-nums text-zinc-200">{Math.round(moment[k] as number)}</span></div>
                    <div className="h-1 rounded-full bg-white/[0.07]"><div className="h-1 rounded-full bg-accent" style={{ width: `${Math.min(100, moment[k] as number)}%` }} /></div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs leading-relaxed text-zinc-500">{clip.reason}</p>
            </div>
          )}
        </div>

        {/* editor */}
        <div className="space-y-5">
          <section className="card p-5">
            <label className="label" htmlFor="title">Название</label>
            <input id="title" className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />

            <div className="mt-5 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Таймлайн исходного видео</h3>
              <span className={`text-xs tabular-nums ${durOk ? "text-zinc-400" : "text-red-300"}`}>Длительность {duration.toFixed(1)} с {durOk ? "" : "— должна быть 10–25 с"}</span>
            </div>
            <div className="relative mt-2 h-24 overflow-hidden rounded-xl border border-white/[0.07] bg-ink-850">
              {tl ? (
                <svg viewBox={`0 0 ${bars.length || 1} 40`} preserveAspectRatio="none" className="h-full w-full">
                  <rect x={Math.max(0, start - tl.from)} y={0} width={Math.max(0, end - start)} height={40} fill="rgba(139,124,255,0.18)" />
                  {bars.map((b, i) => (
                    <g key={i} opacity={inRange(tl.from + i) ? 1 : 0.45}>
                      <rect x={i + 0.1} width={0.8} y={40 - b.e * 38} height={b.e * 38} fill="#8b7cff" />
                      {b.l > 0.05 && <rect x={i + 0.1} width={0.8} y={40 - b.l * 38} height={b.l * 38} fill="#fbbf24" opacity={0.85} />}
                      {b.c > 0.05 && <rect x={i + 0.35} width={0.3} y={40 - b.c * 38} height={b.c * 38} fill="#34d399" />}
                    </g>
                  ))}
                  <line x1={clip.peakSec - tl.from + 0.5} x2={clip.peakSec - tl.from + 0.5} y1={0} y2={40} stroke="#f472b6" strokeWidth={0.25} />
                </svg>
              ) : <div className="h-full animate-pulse" />}
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-zinc-500"><span>{tl ? fmtTime(tl.from) : ""}</span><span><i className="not-italic text-[#8b7cff]">■</i> громкость · <i className="not-italic text-amber-300">■</i> смех · <i className="not-italic text-emerald-300">■</i> чат · <i className="not-italic text-pink-400">|</i> пик</span><span>{tl ? fmtTime(tl.to) : ""}</span></div>

            {tl && (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label">Начало: <span className="text-white tabular-nums">{fmtTime(start)} ({start.toFixed(1)} с)</span></label>
                  <input type="range" min={tl.from} max={Math.max(tl.from, end - 10)} step={0.1} value={Math.min(start, end - 10)} onChange={(e) => setStart(Number(e.target.value))} className="w-full accent-[#8b7cff]" />
                  <input type="number" step={0.1} className="input mt-1.5" value={start} onChange={(e) => setStart(Math.max(0, Number(e.target.value)))} />
                </div>
                <div>
                  <label className="label">Конец: <span className="text-white tabular-nums">{fmtTime(end)} ({end.toFixed(1)} с)</span></label>
                  <input type="range" min={start + 10} max={Math.min(tl.to, start + 25)} step={0.1} value={Math.max(end, start + 10)} onChange={(e) => setEnd(Number(e.target.value))} className="w-full accent-[#8b7cff]" />
                  <input type="number" step={0.1} className="input mt-1.5" value={end} onChange={(e) => setEnd(Number(e.target.value))} />
                </div>
              </div>
            )}
            {tl && tl.transcript.length > 0 && (
              <div className="mt-4 max-h-44 overflow-y-auto rounded-xl border border-white/[0.07] bg-ink-850 p-3 text-sm">
                {tl.transcript.map((s, i) => (
                  <p key={i} className={`py-0.5 ${inRange((s.start + s.end) / 2) ? "text-zinc-100" : "text-zinc-600"}`}><button onClick={() => setStart(Math.max(0, s.start - 0.3))} className="mr-2 font-mono text-[11px] text-accent hover:underline" title="Начать с этой реплики">{fmtTime(s.start)}</button>{s.text}</p>
                ))}
              </div>
            )}
            <div className="mt-4">
              <p className="mb-1.5 text-xs text-zinc-500">Исходный фрагмент (если формат файла поддерживается браузером):</p>
              <div className="flex items-start gap-3">
                <video ref={srcVideo} src={`/api/videos/${video.id}/file#t=${start}`} controls preload="metadata" className="max-h-40 rounded-lg bg-black" />
                <button className="btn btn-sm" onClick={playSource}>▶ Показать {duration.toFixed(0)} с</button>
              </div>
            </div>
          </section>

          <section className="card p-5">
            <h3 className="mb-4 text-sm font-semibold text-white">Формат и кадрирование</h3>
            <div className="grid grid-cols-3 gap-1.5 sm:max-w-md">
              {(["9:16", "16:9", "1:1"] as const).map((a) => (
                <button key={a} onClick={() => upSettings({ aspect: a })} className={`rounded-xl border px-2 py-2 text-sm transition ${settings.aspect === a ? "border-accent/60 bg-accent/15 text-white" : "border-white/10 text-zinc-400 hover:text-zinc-200"}`}>{a}</button>
              ))}
            </div>
            <div className="mt-4 grid gap-5 sm:grid-cols-[1fr_220px]">
              <div>
                <label className="label">Режим кадра</label>
                <select className="input" value={settings.cropMode} onChange={(e) => upSettings({ cropMode: e.target.value as Settings["cropMode"] })}>
                  <option value="auto">Авто — по движению; если действие по всему кадру, исходный кадр на размытом фоне</option>
                  <option value="manual">Вручную — перетащите рамку на кадре</option>
                  <option value="fit">Исходный горизонтальный кадр целиком</option>
                </select>
                <div className="mt-3"><Toggle checked={settings.removePauses} onChange={(v) => upSettings({ removePauses: v })} label="Удалять паузы" hint="Комедийные паузы перед пиком сохраняются" /></div>
              </div>
              <div>
                <div ref={frameBox} onPointerDown={moveCrop} onPointerMove={moveCrop} className={`relative select-none overflow-hidden rounded-xl border border-white/10 bg-black ${settings.cropMode === "manual" ? "cursor-ew-resize touch-none" : ""}`} style={{ aspectRatio: String(vidAR) }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/clips/${clipId}/frame`} alt="Кадр" className="pointer-events-none h-full w-full object-cover" draggable={false} />
                  {showCrop && <div className="pointer-events-none absolute inset-y-0 border-2 border-accent bg-accent/10" style={{ left: `${cropLeft}%`, width: `${cropW}%`, boxShadow: "0 0 0 999px rgba(0,0,0,0.55)" }} />}
                </div>
                <p className="mt-1 text-[11px] text-zinc-500">{settings.cropMode === "fit" ? "Кадр показывается целиком" : settings.cropMode === "auto" ? "Положение рамки AI выберет при рендеринге" : "Перетаскивайте рамку по кадру"}</p>
              </div>
            </div>
          </section>

          <section className="card p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Субтитры</h3>
              <Toggle checked={settings.subtitles.enabled} onChange={(v) => upSub({ enabled: v })} label="" />
            </div>
            {settings.subtitles.enabled && (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="label">Шрифт</label>
                  <select className="input" value={settings.subtitles.font} onChange={(e) => upSub({ font: e.target.value as Settings["subtitles"]["font"] })}>
                    <option value="sans">Sans</option><option value="serif">Serif</option><option value="mono">Mono</option>
                  </select>
                </div>
                <div>
                  <label className="label">Размер: {settings.subtitles.sizePct.toFixed(1)}%</label>
                  <input type="range" min={2.5} max={7} step={0.1} value={settings.subtitles.sizePct} onChange={(e) => upSub({ sizePct: Number(e.target.value) })} className="mt-2 w-full accent-[#8b7cff]" />
                </div>
                <div>
                  <label className="label">Положение</label>
                  <select className="input" value={settings.subtitles.position} onChange={(e) => upSub({ position: e.target.value as Settings["subtitles"]["position"] })}>
                    <option value="bottom">Снизу</option><option value="center">По центру</option><option value="top">Сверху</option>
                  </select>
                </div>
              </div>
            )}
            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
              {cues.filter((c) => c.endSec > start && c.startSec < end).length === 0 && <p className="text-sm text-zinc-500">Для этого фрагмента нет субтитров (речь не распознана или не настроен ключ STT). Можно добавить реплики вручную.</p>}
              {cues.map((c, i) => c.endSec > start && c.startSec < end && (
                <div key={i} className="flex items-start gap-2 rounded-xl border border-white/[0.06] bg-ink-850 p-2">
                  <div className="w-24 shrink-0 space-y-1">
                    <input type="number" step={0.1} className="input !px-2 !py-1 text-xs" value={c.startSec.toFixed(1)} onChange={(e) => setCues(cues.map((x, j) => (j === i ? { ...x, startSec: Number(e.target.value), edited: true } : x)))} />
                    <input type="number" step={0.1} className="input !px-2 !py-1 text-xs" value={c.endSec.toFixed(1)} onChange={(e) => setCues(cues.map((x, j) => (j === i ? { ...x, endSec: Number(e.target.value), edited: true } : x)))} />
                  </div>
                  <textarea className="input min-h-[3.4rem] flex-1 resize-y text-sm" value={c.text} onChange={(e) => setCues(cues.map((x, j) => (j === i ? { ...x, text: e.target.value, edited: true } : x)))} />
                  <button className="btn btn-sm btn-danger" onClick={() => setCues(cues.filter((_, j) => j !== i))} aria-label="Удалить реплику">✕</button>
                </div>
              ))}
            </div>
            <button className="btn btn-sm mt-3" onClick={() => setCues([...cues, { startSec: start + 0.5, endSec: Math.min(end, start + 3), text: "", edited: true }].sort((a, b) => a.startSec - b.startSec))}>＋ Добавить реплику</button>
          </section>
        </div>
      </div>
    </div>
  );
}

const round = (v: number) => Math.round(v * 100) / 100;
