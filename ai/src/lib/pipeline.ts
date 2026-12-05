import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  analysisSegments,
  chatMessages,
  clipVersions,
  detectedMoments,
  generatedClips,
  projects,
  sourceVideos,
  subtitles,
} from "@/db/schema";
import { analyzeEnvelope, EnvelopeBuilder, type AudioAnalysis } from "./analysis/audio";
import { analyzeChat, type ChatAnalysis } from "./analysis/chat";
import { dedupeScored, detectCandidates, makeStatsFn, safePoints, type DetectInput } from "./analysis/moments";
import {
  blendDimensions,
  buildReason,
  categoryOf,
  CATEGORY_LABEL,
  computeScore,
  effectiveMinScore,
  heuristicDimensions,
} from "./analysis/scoring";
import type { Range, TranscriptSeg } from "./analysis/types";
import { analyzeVisual, type VisualAnalysis } from "./analysis/visual";
import { judgeMoment, llmAvailable, sttAvailable, transcribeFile } from "./ai/providers";
import { fitDuration } from "./clipplan";
import { config } from "./env";
import { AbortedError, extractAudioMp3, extractFrameJpeg, probe, streamPcm } from "./ffmpeg";
import { fmtTime } from "./format";
import { renderClipVersion } from "./render";
import { defaultClipSettings, mergeSettings } from "./settings";
import { resolveSource } from "./sources";
import type { StageTracker } from "./stages";
import { ensureDir, exists, extOf, removePath, storagePath } from "./storage";
import { buildCues } from "./subtitles";

/** Errors that will never succeed on retry (bad input, unsupported source). */
export class PermanentError extends Error {
  code: string;
  constructor(message: string, code = "permanent") {
    super(message);
    this.name = "PermanentError";
    this.code = code;
  }
}

export async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

type SourceNote = { ok: boolean; note: string };

async function ensureSourceFile(videoId: string, signal: AbortSignal, st: StageTracker) {
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, videoId)).limit(1);
  if (video.filePath && (await exists(video.filePath))) return video;
  if (!video.originUrl) throw new PermanentError("Исходный файл видео отсутствует на сервере. Загрузите видео заново.", "missing_file");
  const { adapter, url } = await resolveSource(video.originUrl, signal).catch((e) => {
    throw new PermanentError(`${(e as Error).message} ${(e as { suggestion?: string }).suggestion ?? ""}`.trim(), "source_unavailable");
  });
  if (!adapter.download) throw new PermanentError("Источник не поддерживает загрузку", "source_unavailable");
  const dest = storagePath("originals", video.userId, `${video.id}${extOf(url.pathname)}`);
  await ensureDir(path.dirname(dest));
  const part = dest + ".part";
  try {
    await adapter.download(url, part, {
      signal,
      onProgress: (f) => void st.set("fetch", { progress: Math.round(f * 90), note: "Загрузка видео по ссылке" }),
    });
  } catch (e) {
    await removePath(part);
    if (signal.aborted) throw new AbortedError();
    if ((e as Error).name === "SourceError") throw new PermanentError(`${(e as Error).message} ${(e as { suggestion?: string }).suggestion ?? ""}`.trim(), "source_unavailable");
    throw e;
  }
  let info;
  try {
    info = await probe(part, signal);
    if (!info.hasVideo) throw new Error("в файле нет видеодорожки");
  } catch (e) {
    await removePath(part);
    if (signal.aborted) throw new AbortedError();
    throw new PermanentError("По ссылке находится не поддерживаемое видео: " + (e as Error).message, "invalid_media");
  }
  await fs.rename(part, dest);
  let thumb: string | null = storagePath("originals", video.userId, `${video.id}.jpg`);
  await extractFrameJpeg(dest, Math.min(info.durationSec * 0.1, 30), thumb, 480).catch(() => (thumb = null));
  await db
    .update(sourceVideos)
    .set({
      filePath: dest, thumbPath: thumb, sizeBytes: info.sizeBytes, durationSec: info.durationSec, width: info.width, height: info.height,
      fps: info.fps, videoCodec: info.videoCodec, audioCodec: info.audioCodec, audioTracks: info.audioTracks, container: info.container, status: "ready",
    })
    .where(eq(sourceVideos.id, video.id));
  const [fresh] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, videoId)).limit(1);
  return fresh;
}

async function cleanPreviousOutputs(projectId: string) {
  const clips = await db.select({ id: generatedClips.id, userId: generatedClips.userId }).from(generatedClips).where(eq(generatedClips.projectId, projectId));
  for (const c of clips) await removePath(storagePath("clips", c.userId, c.id));
  await db.delete(generatedClips).where(eq(generatedClips.projectId, projectId));
  await db.delete(detectedMoments).where(eq(detectedMoments.projectId, projectId));
  await db.delete(analysisSegments).where(and(eq(analysisSegments.projectId, projectId), inArray(analysisSegments.kind, ["signal", "vad"])));
}

const r2 = (a: ArrayLike<number>) => Array.from(a, (v) => Math.round(v * 100) / 100);

async function persistSignals(projectId: string, duration: number, audio?: AudioAnalysis, visual?: VisualAnalysis, chat?: ChatAnalysis) {
  const WIN = 600;
  for (let t0 = 0; t0 < duration; t0 += WIN) {
    const t1 = Math.min(duration, t0 + WIN);
    const sl = (a?: Float32Array) => (a ? r2(a.subarray(t0, Math.min(a.length, Math.ceil(t1)))) : undefined);
    await db.insert(analysisSegments).values({
      projectId, kind: "signal", startSec: t0, endSec: t1,
      data: { t0, energy: sl(audio?.energy), emotion: sl(audio?.emotion), laughter: sl(audio?.laughter), speech: sl(audio?.speech), motion: sl(visual?.motion), chat: sl(chat?.score), chatRate: sl(chat?.rate) },
    });
  }
  if (audio) {
    await db.insert(analysisSegments).values({
      projectId, kind: "vad", startSec: 0, endSec: duration,
      data: { silences: audio.silences.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]), thresholdDb: audio.thresholdDb, noiseFloorDb: audio.noiseFloorDb },
    });
  }
}

function filterHallucinations(segs: TranscriptSeg[], audio?: AudioAnalysis): { keep: TranscriptSeg[]; dropped: number } {
  const keep: TranscriptSeg[] = [];
  let dropped = 0;
  let repeat = 0;
  let prev = "";
  for (const s of segs) {
    const norm = s.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    repeat = norm === prev ? repeat + 1 : 0;
    prev = norm;
    let bad = repeat >= 3;
    if (!bad && audio) {
      const a = Math.floor(s.start), b = Math.max(a + 1, Math.ceil(s.end));
      let sum = 0;
      for (let i = a; i < b; i++) sum += audio.speech[i] ?? 0;
      if (sum / (b - a) < 0.12) bad = true; // text where audio is silent = STT hallucination
    }
    if (bad) dropped++;
    else keep.push(s);
  }
  return { keep, dropped };
}

export async function runAnalyze(jobId: string, projectId: string, outer: AbortSignal, st: StageTracker) {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project) throw new PermanentError("Проект не найден", "not_found");
  const settings = mergeSettings(project.settings);
  const work = await ensureDir(storagePath("work", `job-${jobId}`));
  const inner = new AbortController();
  const onAbort = () => inner.abort();
  outer.addEventListener("abort", onAbort);
  const signal = inner.signal;
  const check = () => {
    if (outer.aborted) throw new AbortedError();
  };
  const sources: Record<string, SourceNote> = {};
  try {
    await db.update(projects).set({ status: "processing", error: null, updatedAt: new Date() }).where(eq(projects.id, projectId));
    await cleanPreviousOutputs(projectId);

    // 1. fetch / validate
    await st.set("fetch", { status: "running", progress: 0, note: "Проверка файла" });
    const video = await ensureSourceFile(project.sourceVideoId, signal, st);
    const file = video.filePath!;
    const info = await probe(file, signal);
    const duration = info.durationSec || video.durationSec || 0;
    if (!info.hasVideo) throw new PermanentError("В файле нет видеодорожки", "invalid_media");
    if (duration < 10.6) throw new PermanentError("Видео короче 11 секунд — из него нельзя собрать клип длиной 10–25 секунд.", "too_short");
    await db.update(sourceVideos).set({ durationSec: duration, width: info.width, height: info.height, fps: info.fps, audioTracks: info.audioTracks }).where(eq(sourceVideos.id, video.id));
    await st.set("fetch", { status: "done", note: `${fmtTime(duration)} · ${info.width}×${info.height} · аудиодорожек: ${info.audioTracks}` });
    check();

    // 2–4. audio, speech and visual run concurrently over the same file, each streaming in constant memory
    const runAudio = async (): Promise<AudioAnalysis | undefined> => {
      if (!info.hasAudio) {
        await st.set("audio", { status: "skipped", note: "В видео нет аудиодорожки" });
        sources.audio = { ok: false, note: "нет аудиодорожки" };
        return undefined;
      }
      await st.set("audio", { status: "running", progress: 0, note: "Декодирование и анализ громкости, VAD, смех" });
      try {
        const builder = new EnvelopeBuilder(duration);
        let bytes = 0;
        await streamPcm(file, { signal, track: 0 }, (b) => {
          builder.push(b);
          bytes += b.length;
          void st.set("audio", { progress: Math.min(95, (bytes / (duration * 32000)) * 100) });
        });
        const { env, zcr } = builder.result();
        const a = analyzeEnvelope(env, zcr);
        await st.set("audio", { status: "done", note: `Речевых фрагментов: ${a.speechSegments.length}, пауз: ${a.silences.length}` });
        sources.audio = { ok: true, note: "громкость, эмоции голоса, смех, паузы (VAD)" };
        return a;
      } catch (e) {
        if (outer.aborted) throw e;
        await st.set("audio", { status: "failed", note: (e as Error).message.slice(0, 200) });
        sources.audio = { ok: false, note: "не удалось проанализировать звук" };
        return undefined;
      }
    };
    const runVisual = async (): Promise<VisualAnalysis | undefined> => {
      await st.set("visual", { status: "running", progress: 0, note: "Движение, смены сцен, реакции на экране" });
      try {
        const v = await analyzeVisual(file, duration, { signal, onProgress: (f) => void st.set("visual", { progress: f * 100 }) });
        await st.set("visual", { status: "done", note: "Движение и смены сцен проанализированы" + (config.llm().apiKey && config.llm().visionEnabled ? "; кадры лучших моментов оценит мультимодальная модель" : "") });
        sources.visual = { ok: true, note: "движение/смена сцен" + (config.llm().apiKey && config.llm().visionEnabled ? " + мультимодальная оценка кадров" : "") };
        return v;
      } catch (e) {
        if (outer.aborted) throw e;
        await st.set("visual", { status: "failed", note: (e as Error).message.slice(0, 200) });
        sources.visual = { ok: false, note: "не удалось декодировать изображение" };
        return undefined;
      }
    };
    const runSpeech = async (): Promise<TranscriptSeg[]> => {
      const avail = sttAvailable();
      if (!info.hasAudio || !avail.ok) {
        const why = !info.hasAudio ? "нет аудиодорожки" : avail.ok ? "" : (avail as { reason: string }).reason;
        await st.set("speech", { status: "skipped", note: `Пропущено: ${why}. Анализ продолжается по звуку, изображению и чату.` });
        sources.speech = { ok: false, note: `распознавание речи недоступно — ${why}` };
        return [];
      }
      await st.set("speech", { status: "running", progress: 0, note: "Распознавание речи по окнам" });
      const CHUNK = 600, OVERLAP = 6;
      const n = Math.ceil(duration / CHUNK);
      const doneRows = await db.select().from(analysisSegments).where(and(eq(analysisSegments.projectId, projectId), eq(analysisSegments.kind, "window")));
      const done = new Set(doneRows.filter((r) => (r.data as { language?: string }).language === settings.language).map((r) => (r.data as { index: number }).index));
      let finished = done.size;
      await mapPool(Array.from({ length: n }, (_, i) => i), 3, async (i) => {
        if (done.has(i)) return;
        check();
        const from = i * CHUNK;
        const len = Math.min(CHUNK + OVERLAP, duration - from);
        const mp3 = path.join(work, `chunk-${i}.mp3`);
        await extractAudioMp3(file, mp3, from, len, 0, signal);
        const res = await transcribeFile(mp3, { language: settings.language, signal });
        await removePath(mp3);
        const keep = res.segments
          .map((s) => ({ ...s, start: s.start + from, end: s.end + from, words: s.words?.map((w) => ({ ...w, s: w.s + from, e: w.e + from })) }))
          .filter((s) => s.start >= from && (i === n - 1 || s.start < from + CHUNK));
        if (keep.length) {
          await db.insert(analysisSegments).values(keep.map((s) => ({ projectId, kind: "transcript", startSec: s.start, endSec: s.end, text: s.text, data: { words: s.words ?? [] } })));
        }
        await db.insert(analysisSegments).values({ projectId, kind: "window", startSec: from, endSec: from + CHUNK, data: { index: i, language: settings.language, dropped: res.dropped } });
        finished++;
        await st.set("speech", { progress: (finished / n) * 100, note: `Окон распознано: ${finished} из ${n}` });
      });
      const rows = await db.select().from(analysisSegments).where(and(eq(analysisSegments.projectId, projectId), eq(analysisSegments.kind, "transcript"))).orderBy(asc(analysisSegments.startSec));
      return rows.map((r) => ({ start: r.startSec, end: r.endSec, text: r.text ?? "", words: (r.data as { words?: TranscriptSeg["words"] }).words, id: r.id })) as Array<TranscriptSeg & { id: number }>;
    };

    let audio: AudioAnalysis | undefined, visual: VisualAnalysis | undefined, rawTranscript: Array<TranscriptSeg & { id?: number }>;
    try {
      [audio, visual, rawTranscript] = await Promise.all([runAudio(), runVisual(), runSpeech()]);
    } catch (e) {
      inner.abort();
      if (!outer.aborted && !(e instanceof PermanentError)) await st.set("speech", { status: "failed", note: (e as Error).message.slice(0, 200) });
      throw e;
    }
    check();
    let transcript: TranscriptSeg[] = rawTranscript;
    if (rawTranscript.length) {
      const f = filterHallucinations(rawTranscript, audio);
      transcript = f.keep;
      if (f.dropped) {
        const keepIds = new Set(f.keep.map((s) => (s as { id?: number }).id));
        const dropIds = rawTranscript.map((s) => s.id).filter((id): id is number => id !== undefined && !keepIds.has(id));
        if (dropIds.length) await db.delete(analysisSegments).where(inArray(analysisSegments.id, dropIds));
      }
      await st.set("speech", { status: "done", note: `Сегментов речи: ${transcript.length}${f.dropped ? `, отфильтровано галлюцинаций STT: ${f.dropped}` : ""}` });
      sources.speech = { ok: true, note: `${transcript.length} сегментов с временными метками слов` };
    } else if (sources.speech === undefined) {
      await st.set("speech", { status: "done", note: "Речь в видео не обнаружена" });
      sources.speech = { ok: true, note: "речь не обнаружена" };
    }

    // 5. chat
    let chat: ChatAnalysis | undefined;
    if (project.chatMessagesCount > 0) {
      await st.set("chat", { status: "running", progress: 10, note: "Загрузка сообщений чата" });
      const msgs = await db.select({ t: chatMessages.tSec, user: chatMessages.userName, text: chatMessages.text }).from(chatMessages).where(eq(chatMessages.projectId, projectId)).orderBy(asc(chatMessages.tSec));
      chat = analyzeChat(msgs, duration);
      const valid = chat.spikes.filter((s) => s.valid).length;
      const spam = chat.spikes.length - valid;
      await st.set("chat", { status: "done", note: `${chat.totalMessages} сообщений, ${chat.uniqueUsers} зрителей, всплесков: ${valid}${spam ? ` (отброшено как спам: ${spam})` : ""}` });
      sources.chat = { ok: true, note: `${chat.totalMessages} сообщений, всплесков: ${valid}, спам отфильтрован: ${spam}` };
    } else {
      await st.set("chat", { status: "skipped", note: "Чат недоступен — анализ идёт по звуку, речи и изображению" });
      sources.chat = { ok: false, note: "чат не приложен (официального API повтора чата у платформ нет — загрузите файл чата при создании проекта)" };
    }
    check();

    // 6. detect
    await st.set("detect", { status: "running", progress: 10, note: "Объединение сигналов на единой временной шкале" });
    await persistSignals(projectId, duration, audio, visual, chat);
    const detectInp: DetectInput = { duration, audio, visual, chat, transcript };
    if (!audio && !visual && !chat && !transcript.length) throw new PermanentError("Не удалось получить ни одного сигнала для анализа (звук, изображение, речь, чат).", "no_signals");
    const cands = detectCandidates(detectInp, settings);
    await st.set("detect", { status: "done", note: `Найдено кандидатов: ${cands.length}` });
    check();

    // 7. score
    const llm = llmAvailable();
    sources.llm = llm.ok
      ? { ok: true, note: `${config.llm().model}: контекст, юмор, эмоции, границы клипа` }
      : { ok: false, note: `LLM-оценка недоступна — ${(llm as { reason: string }).reason}; используется оценка по сигналам` };
    await st.set("score", { status: "running", progress: 0, note: llm.ok ? "Оценка моментов моделью" : "Оценка моментов по сигналам" });
    const hasChat = !!chat;
    const hasSpeech = transcript.length > 0;
    const statsFn = makeStatsFn(detectInp, settings.mode);
    const { cutIns, cutOuts } = safePoints(detectInp);
    const top = [...cands].sort((a, b) => b.excitement - a.excitement).slice(0, Math.min(settings.maxClips * 2, 80));
    let judged = 0;
    const scored = await mapPool(top, 4, async (cand) => {
      check();
      let judgement = null as Awaited<ReturnType<typeof judgeMoment>>;
      if (llm.ok) {
        const lines = transcript.filter((s) => s.end >= cand.start - 10 && s.start <= cand.end + 5).map((s) => ({ t: s.start, text: s.text }));
        const frames: string[] = [];
        if (config.llm().visionEnabled) {
          for (const [k, t] of [cand.start + 1, cand.peak, cand.end - 1].entries()) {
            const out = path.join(work, `f-${Math.round(cand.peak)}-${k}.jpg`);
            try {
              await extractFrameJpeg(file, t, out, 384, signal);
              frames.push((await fs.readFile(out)).toString("base64"));
            } catch {
              /* frame is optional */
            }
            await removePath(out);
          }
        }
        const s = cand.stats;
        judgement = await judgeMoment(
          {
            mode: settings.mode, start: cand.start, end: cand.end, peak: cand.peak, lines, frames,
            signalsSummary: `смех(аудио) ${(s.laughter * 100).toFixed(0)}%, эмоции голоса ${(s.emotion * 100).toFixed(0)}%, громкость выше нормы ${(s.energy * 100).toFixed(0)}%, движение ${(s.motion * 100).toFixed(0)}%, речь ${(s.speechRatio * 100).toFixed(0)}% времени`,
            chatSummary: hasChat ? `макс. ${s.chatRate.toFixed(0)} сообщ./с при норме ${s.chatBaseline.toFixed(1)}` : undefined,
          },
          signal,
        );
      }
      let { start, end } = cand;
      let stats = cand.stats;
      if (judgement && (judgement.startAdjust || judgement.endAdjust)) {
        const [fs, fe] = fitDuration(start + (judgement.startAdjust ?? 0), end + (judgement.endAdjust ?? 0), cand.peak, duration, cutIns, cutOuts);
        if (fs !== start || fe !== end) {
          start = fs; end = fe;
          stats = statsFn(start, end, cand.peak);
        }
      }
      const adj = { ...cand, start, end, stats };
      const h = heuristicDimensions(adj, hasChat);
      const dims = judgement ? blendDimensions(h, judgement) : h;
      let score = computeScore(dims, settings.mode, hasChat, cand.percentile);
      if (judgement?.keep === false) score = Math.min(score, 45);
      const cat = judgement?.category && CATEGORY_LABEL[judgement.category] ? judgement.category : categoryOf(dims, hasChat);
      const excerpt = transcript.filter((s) => s.end >= cand.peak - 4 && s.start <= cand.peak + 4).map((s) => s.text).join(" ").slice(0, 160);
      judged++;
      await st.set("score", { progress: (judged / Math.max(1, top.length)) * 100, note: `Оценено ${judged} из ${top.length}` });
      return {
        start, end, peak: cand.peak, score, dims, category: cat, stats, llm: !!judgement,
        title: (judgement?.title || `${CATEGORY_LABEL[cat]} · ${fmtTime(cand.peak)}`).slice(0, 90),
        description: judgement?.description || (excerpt ? `«${excerpt}»` : `${CATEGORY_LABEL[cat]} на отметке ${fmtTime(cand.peak)}`),
        reason: judgement?.reason || buildReason(adj, dims, hasChat, hasSpeech),
      };
    });
    const minScore = effectiveMinScore(settings);
    const chosen = dedupeScored(scored.filter((s) => s.score >= minScore), settings.maxClips);
    const chosenSet = new Set(chosen);
    const momentRows = await db
      .insert(detectedMoments)
      .values(
        scored.filter((s) => chosenSet.has(s) || s.score >= 30).slice(0, 300).map((s) => ({
          projectId, startSec: s.start, endSec: s.end, peakSec: s.peak, score: s.score,
          funny: s.dims.funny, interesting: s.dims.interesting, emotional: s.dims.emotional, surprise: s.dims.surprise,
          chat: s.dims.chat, laughter: s.dims.laughter, context: s.dims.context, standalone: s.dims.standalone,
          category: s.category, title: s.title, description: s.description, reason: s.reason,
          signals: { ...s.stats, llm: s.llm }, status: chosenSet.has(s) ? "selected" : "rejected",
        })),
      )
      .returning();
    await st.set("score", { status: "done", note: `Выбрано клипов: ${chosen.length} (минимальный балл ${minScore})` });
    check();

    // 8. clips
    await st.set("clips", { status: "running", progress: 0, note: "Создание клипов" });
    const selectedMoments = momentRows.filter((m) => m.status === "selected").sort((a, b) => b.score - a.score);
    const clipRows = selectedMoments.length
      ? await db.insert(generatedClips).values(
          selectedMoments.map((m) => ({
            userId: project.userId, projectId, momentId: m.id, title: m.title, description: m.description, reason: m.reason, category: m.category,
            startSec: m.startSec, endSec: m.endSec, peakSec: m.peakSec, score: m.score, funny: m.funny, emotional: m.emotional,
            chatActivity: hasChat ? (m.signals as { chatRate?: number }).chatRate ?? 0 : null,
            settings: defaultClipSettings(settings),
          })),
        ).returning()
      : [];
    await db.update(projects).set({ momentsCount: clipRows.length, sources, updatedAt: new Date() }).where(eq(projects.id, projectId));
    await st.set("clips", { status: "done", note: `Клипов: ${clipRows.length}` });

    // 9. subtitles
    if (hasSpeech) {
      await st.set("subtitles", { status: "running", progress: 0, note: "Построение субтитров по словам" });
      let k = 0;
      for (const c of clipRows) {
        const cues = buildCues(transcript, c.startSec, c.endSec, settings.aspect);
        if (cues.length) await db.insert(subtitles).values(cues.map((q, idx) => ({ clipId: c.id, idx, startSec: q.start, endSec: q.end, text: q.text })));
        await st.set("subtitles", { progress: (++k / clipRows.length) * 100 });
      }
      await st.set("subtitles", { status: "done", note: settings.subtitles.enabled ? "Субтитры будут наложены на видео" : "Субтитры созданы, наложение отключено в настройках" });
    } else {
      await st.set("subtitles", { status: "skipped", note: "Нет распознанной речи — субтитры недоступны" });
    }
    check();

    // 10. render
    await st.set("render", { status: "running", progress: 0, note: clipRows.length ? "Рендеринг клипов" : "Нет клипов для рендеринга" });
    let finished = 0;
    const frac = new Map<string, number>();
    const report = () => {
      const sum = Array.from(frac.values()).reduce((a, b) => a + b, 0) + finished;
      void st.set("render", { progress: clipRows.length ? Math.min(99, (sum / clipRows.length) * 100) : 100, note: `Готово ${finished} из ${clipRows.length}` });
    };
    const failures: string[] = [];
    await mapPool(clipRows, 2, async (c) => {
      check();
      const [ver] = await db.insert(clipVersions).values({ clipId: c.id, versionNo: 1, kind: "auto", startSec: c.startSec, endSec: c.endSec }).returning();
      try {
        await renderClipVersion({ clipId: c.id, versionId: ver.id, signal, onProgress: (f) => { frac.set(c.id, f); report(); } });
      } catch (e) {
        if (outer.aborted) throw e;
        failures.push((e as Error).message);
      }
      frac.delete(c.id);
      finished++;
      report();
    });
    if (clipRows.length && failures.length === clipRows.length) throw new Error("Не удалось отрендерить ни одного клипа: " + failures[0]);
    await st.set("render", { status: "done", note: failures.length ? `Готово ${finished - failures.length} из ${finished}; ошибок: ${failures.length}` : `Готово клипов: ${finished}` });

    const ready = await db.select({ id: generatedClips.id }).from(generatedClips).where(and(eq(generatedClips.projectId, projectId), eq(generatedClips.status, "ready")));
    await db.update(projects).set({ status: "completed", clipsCount: ready.length, momentsCount: clipRows.length, sources, completedAt: new Date(), updatedAt: new Date(), error: null }).where(eq(projects.id, projectId));
  } finally {
    outer.removeEventListener("abort", onAbort);
    await removePath(work);
  }
}

export async function runRenderJob(versionId: string, clipId: string, signal: AbortSignal, st: StageTracker) {
  await st.set("render", { status: "running", progress: 0, note: "Рендеринг новой версии" });
  await renderClipVersion({ clipId, versionId, signal, onProgress: (f) => void st.set("render", { progress: f * 100 }) });
  await st.set("render", { status: "done", note: "Версия готова" });
  const [clip] = await db.select().from(generatedClips).where(eq(generatedClips.id, clipId)).limit(1);
  if (clip) {
    const ready = await db.select({ id: generatedClips.id }).from(generatedClips).where(and(eq(generatedClips.projectId, clip.projectId), eq(generatedClips.status, "ready")));
    await db.update(projects).set({ clipsCount: ready.length, updatedAt: new Date() }).where(eq(projects.id, clip.projectId));
  }
}
