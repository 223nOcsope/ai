import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { config } from "./env";
import { parsePublicUrl, safeGet, UrlError } from "./ssrf";

/** Raised when a source can't be used. `suggestion` is always shown to the user. */
export class SourceError extends Error {
  constructor(
    public code: string,
    message: string,
    public suggestion = "Скачайте видео самостоятельно и загрузите файл — так анализ будет работать с любым источником.",
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export interface SourceDescription {
  platform: string;
  title?: string;
  /** Can the file itself be fetched through an official/allowed mechanism? */
  downloadable: boolean;
}

export interface SourceAdapter {
  id: string;
  label: string;
  matches(u: URL): boolean;
  describe(u: URL, signal?: AbortSignal): Promise<SourceDescription>;
  download?(u: URL, dest: string, o: { signal?: AbortSignal; onProgress?: (frac: number, bytes: number) => void }): Promise<void>;
}

async function getJson(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<any | null> {
  try {
    const r = await fetch(url, { headers, signal: signal ?? AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

const youtube: SourceAdapter = {
  id: "youtube",
  label: "YouTube",
  matches: (u) => /(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname),
  async describe(u, signal) {
    const j = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u.toString())}`, undefined, signal);
    return { platform: "youtube", title: j?.title, downloadable: false };
  },
};

let twitchToken: { token: string; exp: number } | null = null;
async function twitchAppToken(): Promise<string | null> {
  const { clientId, clientSecret } = config.twitch();
  if (!clientId || !clientSecret) return null;
  if (twitchToken && twitchToken.exp > Date.now()) return twitchToken.token;
  try {
    const r = await fetch(
      `https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}&grant_type=client_credentials`,
      { method: "POST", signal: AbortSignal.timeout(8000) },
    );
    if (!r.ok) return null;
    const j = await r.json();
    twitchToken = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
    return twitchToken.token;
  } catch {
    return null;
  }
}

const twitch: SourceAdapter = {
  id: "twitch",
  label: "Twitch",
  matches: (u) => /(^|\.)twitch\.tv$/.test(u.hostname),
  async describe(u, signal) {
    let title: string | undefined;
    const m = u.pathname.match(/\/videos\/(\d+)/);
    const token = m ? await twitchAppToken() : null;
    if (m && token) {
      const j = await getJson(`https://api.twitch.tv/helix/videos?id=${m[1]}`, { "Client-Id": config.twitch().clientId, Authorization: `Bearer ${token}` }, signal);
      title = j?.data?.[0]?.title;
    }
    return { platform: "twitch", title, downloadable: false };
  },
};

const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|avi|flv|ts|mts|m2ts|wmv|mpg|mpeg|3gp|ogv)$/i;

const direct: SourceAdapter = {
  id: "direct",
  label: "Прямая ссылка",
  matches: () => true,
  async describe(u) {
    if (/\.m3u8$|\.mpd$/i.test(u.pathname)) {
      throw new SourceError(
        "streaming_manifest",
        "Ссылки на потоковые манифесты (HLS/DASH) не поддерживаются: безопасная загрузка возможна только для файлов.",
      );
    }
    const name = decodeURIComponent(u.pathname.split("/").pop() || "");
    return { platform: "direct", title: name || u.hostname, downloadable: true };
  },
  async download(u, dest, { signal, onProgress }) {
    const res = await safeGet(u.toString(), { signal });
    if (res.status !== 200) {
      res.stream.resume();
      throw new SourceError("http_" + res.status, `Источник ответил статусом ${res.status}: видео недоступно по ссылке.`);
    }
    const ctype = String(res.headers["content-type"] ?? "").toLowerCase();
    if (ctype.startsWith("text/") || ctype.includes("html") || ctype.includes("json")) {
      res.stream.resume();
      throw new SourceError("not_a_video", "Ссылка ведёт на веб-страницу, а не на видеофайл.");
    }
    if (!ctype.startsWith("video/") && !ctype.includes("octet-stream") && !ctype.startsWith("audio/") && !VIDEO_EXT.test(res.finalUrl.pathname)) {
      res.stream.resume();
      throw new SourceError("not_a_video", `Неподдерживаемый тип содержимого: ${ctype || "неизвестно"}.`);
    }
    const total = Number(res.headers["content-length"] ?? 0);
    const limit = config.maxUrlDownloadBytes();
    if (limit && total > limit) {
      res.stream.resume();
      throw new SourceError("too_large", "Файл превышает настроенный лимит загрузки по ссылке.");
    }
    let got = 0;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        got += chunk.length;
        if (limit && got > limit) return cb(new SourceError("too_large", "Файл превышает настроенный лимит загрузки по ссылке."));
        onProgress?.(total ? got / total : 0, got);
        cb(null, chunk);
      },
    });
    await pipeline(res.stream, counter, fs.createWriteStream(dest), { signal });
  },
};

export const adapters: SourceAdapter[] = [youtube, twitch, direct];

export async function resolveSource(raw: string, signal?: AbortSignal): Promise<{ adapter: SourceAdapter; url: URL; info: SourceDescription }> {
  let url: URL;
  try {
    url = parsePublicUrl(raw);
  } catch (e) {
    throw new SourceError("bad_url", e instanceof UrlError ? e.message : "Некорректная ссылка");
  }
  const adapter = adapters.find((a) => a.matches(url))!;
  const info = await adapter.describe(url, signal);
  if (!info.downloadable) {
    if (adapter.id === "youtube") {
      throw new SourceError(
        "platform_unsupported",
        "YouTube не предоставляет официального API для получения видеофайла: Data API отдаёт только метаданные" +
          (info.title ? ` (найдено: «${info.title}»)` : "") +
          ". Обход ограничений платформы не используется.",
      );
    }
    throw new SourceError(
      "platform_unsupported",
      "Twitch не отдаёт файлы записей (VOD) через официальный API, а повтор чата доступен только его собственным клиентам" +
        (info.title ? ` (найдено: «${info.title}»)` : "") +
        ". Обход ограничений платформы не используется.",
      "Скачайте запись через разрешённые инструменты Twitch (например, экспорт из Video Producer) и загрузите файл. Файл чата (JSON/CSV/TXT) можно приложить при создании проекта.",
    );
  }
  return { adapter, url, info };
}
