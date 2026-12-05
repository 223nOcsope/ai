"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown>) {
    super(message);
  }
}

export async function api<T = unknown>(url: string, init?: Omit<RequestInit, "body"> & { json?: unknown; body?: BodyInit }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    ...rest,
    headers: json !== undefined ? { "Content-Type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && typeof window !== "undefined") window.location.href = "/login";
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `Ошибка ${res.status}`, res.status, data as Record<string, unknown>);
  return data as T;
}

/** Polls a JSON endpoint. `interval` may depend on the latest data (e.g. stop when everything is finished). */
export function usePoll<T>(url: string | null, interval: number | ((d: T | null) => number)) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const dataRef = useRef<T | null>(null);
  const intervalRef = useRef(interval);
  intervalRef.current = interval;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopped = useRef(false);

  const run = useCallback(async () => {
    if (!url) return;
    clearTimeout(timer.current);
    try {
      const d = await api<T>(url);
      if (stopped.current) return;
      dataRef.current = d;
      setData(d);
      setError(null);
    } catch (e) {
      if (!stopped.current) setError((e as Error).message);
    }
    if (stopped.current) return;
    setLoading(false);
    const iv = intervalRef.current;
    const ms = typeof iv === "function" ? iv(dataRef.current) : iv;
    if (ms > 0) timer.current = setTimeout(run, ms);
  }, [url]);

  useEffect(() => {
    stopped.current = false;
    setLoading(true);
    void run();
    const onVis = () => document.visibilityState === "visible" && void run();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped.current = true;
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [run]);

  return { data, error, loading, reload: run };
}
