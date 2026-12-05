import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { config } from "./env";

export class UrlError extends Error {}

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === "::" || l === "::1") return true;
    if (l.startsWith("::ffff:")) {
      const v4 = l.slice(7);
      return net.isIPv4(v4) ? isPrivateIp(v4) : true;
    }
    return l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb") || l.startsWith("ff");
  }
  return true;
}

export function parsePublicUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new UrlError("Некорректная ссылка");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new UrlError("Поддерживаются только http(s)-ссылки");
  if (u.username || u.password) throw new UrlError("Ссылки с логином и паролем не поддерживаются");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!config.allowPrivateUrls()) {
    if (net.isIP(host) && isPrivateIp(host)) throw new UrlError("Адрес недоступен: внутренние адреса запрещены");
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
      throw new UrlError("Адрес недоступен: внутренние адреса запрещены");
    }
  }
  return u;
}

// DNS lookup that validates every resolved address at connect time (protects from DNS rebinding).
function guardedLookup(hostname: string, options: any, cb: any) {
  dns.lookup(hostname, { ...(typeof options === "object" ? options : {}), all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as unknown as dns.LookupAddress[];
    if (!config.allowPrivateUrls() && list.some((a) => isPrivateIp(a.address))) {
      return cb(new UrlError("Адрес разрешается во внутреннюю сеть — запрещено"));
    }
    if (options && options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

export interface SafeResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  finalUrl: URL;
}

/** HTTP(S) GET with manual redirect handling and SSRF protection at every hop. */
export async function safeGet(
  raw: string,
  opts: { signal?: AbortSignal; headers?: Record<string, string>; maxRedirects?: number; timeoutMs?: number } = {},
): Promise<SafeResponse> {
  let url = parsePublicUrl(raw);
  const max = opts.maxRedirects ?? 5;
  for (let hop = 0; hop <= max; hop++) {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const lib = url.protocol === "https:" ? https : http;
      const req = lib.request(
        url,
        {
          method: "GET",
          headers: { "user-agent": "ClipperAI/1.0", accept: "*/*", ...(opts.headers ?? {}) },
          lookup: guardedLookup as any,
          signal: opts.signal,
          timeout: opts.timeoutMs ?? 30_000,
        },
        resolve,
      );
      req.on("timeout", () => req.destroy(new UrlError("Сервер не отвечает (таймаут)")));
      req.on("error", reject);
      req.end();
    });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      url = parsePublicUrl(new URL(res.headers.location, url).toString());
      continue;
    }
    return { status, headers: res.headers, stream: res, finalUrl: url };
  }
  throw new UrlError("Слишком много перенаправлений");
}
