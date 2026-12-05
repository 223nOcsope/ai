import path from "node:path";

const num = (v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/** Central runtime configuration. Everything is overridable through environment variables. */
export const config = {
  storageDir: () => path.resolve(process.env.STORAGE_DIR || ".storage"),
  /** 0 = no artificial limit (only disk space limits). */
  maxUploadBytes: () => num(process.env.MAX_UPLOAD_BYTES, 0),
  maxUrlDownloadBytes: () => num(process.env.MAX_URL_DOWNLOAD_BYTES, 0),
  uploadChunkBytes: 8 * 1024 * 1024,
  uploadTtlHours: () => num(process.env.UPLOAD_TTL_HOURS, 72),
  workerEnabled: () => process.env.WORKER_ENABLED !== "0",
  workerConcurrency: () => Math.max(1, num(process.env.WORKER_CONCURRENCY, 2)),
  allowPrivateUrls: () => process.env.ALLOW_PRIVATE_URLS === "1",
  scoreThresholds: () => ({ excellent: 95, strong: 85, good: 70, potential: 60 }),
  stt: () => ({
    apiKey: process.env.STT_API_KEY || process.env.OPENAI_API_KEY || "",
    baseUrl: (process.env.STT_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    model: process.env.STT_MODEL || "whisper-1",
  }),
  llm: () => ({
    apiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "",
    baseUrl: (process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    model: process.env.LLM_MODEL || "gpt-4o-mini",
    visionModel: process.env.VISION_MODEL || process.env.LLM_MODEL || "gpt-4o-mini",
    visionEnabled: process.env.VISION_ENABLED !== "0",
  }),
  twitch: () => ({
    clientId: process.env.TWITCH_CLIENT_ID || "",
    clientSecret: process.env.TWITCH_CLIENT_SECRET || "",
  }),
};

export type IntegrationStatus = { id: string; label: string; ok: boolean; detail: string; env: string[] };

export function integrationStatus(): IntegrationStatus[] {
  const stt = config.stt();
  const llm = config.llm();
  const tw = config.twitch();
  return [
    {
      id: "ffmpeg",
      label: "FFmpeg / FFprobe",
      ok: true,
      detail: "Встроенные бинарники (ffmpeg-static). Можно переопределить через FFMPEG_PATH / FFPROBE_PATH.",
      env: ["FFMPEG_PATH", "FFPROBE_PATH"],
    },
    {
      id: "stt",
      label: "Распознавание речи (Whisper-совместимый API)",
      ok: !!stt.apiKey,
      detail: stt.apiKey
        ? `Модель ${stt.model} · ${stt.baseUrl}`
        : "Не настроено: анализ идёт по аудио, изображению и чату, но без субтитров и понимания диалогов. Задайте OPENAI_API_KEY (или STT_API_KEY / STT_BASE_URL — например Groq).",
      env: ["OPENAI_API_KEY", "STT_API_KEY", "STT_BASE_URL", "STT_MODEL"],
    },
    {
      id: "llm",
      label: "LLM / мультимодальная оценка моментов",
      ok: !!llm.apiKey,
      detail: llm.apiKey
        ? `Текст: ${llm.model}${llm.visionEnabled ? `, кадры: ${llm.visionModel}` : ""}`
        : "Не настроено: моменты оцениваются эвристиками по сигналам (звук, смех, чат, движение, ключевые слова). Задайте OPENAI_API_KEY (или LLM_API_KEY / LLM_BASE_URL).",
      env: ["OPENAI_API_KEY", "LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL", "VISION_MODEL", "VISION_ENABLED"],
    },
    {
      id: "twitch",
      label: "Twitch API (метаданные VOD)",
      ok: !!(tw.clientId && tw.clientSecret),
      detail:
        tw.clientId && tw.clientSecret
          ? "Метаданные записей доступны. Скачивание VOD и повтор чата официальный API не предоставляет — используйте загрузку файла и файл чата."
          : "Не настроено: TWITCH_CLIENT_ID и TWITCH_CLIENT_SECRET. Даже с ними Twitch не отдаёт видеофайлы VOD через официальный API.",
      env: ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET"],
    },
    {
      id: "youtube",
      label: "YouTube",
      ok: false,
      detail: "Официального способа получить видеофайл по ссылке нет (Data API отдаёт только метаданные). Загрузите файл самостоятельно.",
      env: [],
    },
    {
      id: "s3",
      label: "S3-хранилище",
      ok: false,
      detail: "Сейчас используется локальное хранилище (STORAGE_DIR). Слой доступа изолирован в src/lib/storage.ts для подключения S3.",
      env: ["STORAGE_DIR"],
    },
  ];
}
