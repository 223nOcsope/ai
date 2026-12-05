"use client";
import { useState } from "react";
import { api } from "@/lib/client";
import type { IntegrationStatus } from "@/lib/env";
import type { Settings } from "@/lib/settings";
import { SettingsFields } from "./SettingsFields";

export function SettingsForm({ initial, integrations }: { initial: Settings; integrations: IntegrationStatus[] }) {
  const [s, setS] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/settings", { method: "PUT", json: s });
      setMsg({ ok: true, text: "Настройки сохранены и будут применяться к новым проектам" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }

  return (
    <div className="space-y-6">
      <section className="card p-5">
        <h2 className="mb-1 text-sm font-semibold text-white">Настройки AI по умолчанию</h2>
        <p className="mb-4 text-xs text-zinc-500">Влияют на реальную работу алгоритма: веса сигналов, пороги пиков, минимальный балл, язык распознавания и параметры рендера.</p>
        <SettingsFields value={s} onChange={setS} showTiers />
        <div className="mt-5 flex items-center gap-3">
          <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Сохранение…" : "Сохранить"}</button>
          {msg && <span className={`text-sm ${msg.ok ? "text-emerald-300" : "text-red-300"}`}>{msg.text}</span>}
        </div>
      </section>

      <section className="card p-5">
        <h2 className="mb-1 text-sm font-semibold text-white">Интеграции и ключи</h2>
        <p className="mb-4 text-xs text-zinc-500">Ключи задаются переменными окружения на сервере (см. .env.example) и никогда не попадают в браузер.</p>
        <ul className="divide-y divide-white/[0.06]">
          {integrations.map((i) => (
            <li key={i.id} className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
              <div>
                <p className="text-sm font-medium text-zinc-100">{i.label}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">{i.detail}</p>
                {!i.ok && i.env.length > 0 && <p className="mt-1 font-mono text-[11px] text-zinc-500">{i.env.join(" · ")}</p>}
              </div>
              <span className={`chip shrink-0 ${i.ok ? "border-emerald-500/20 text-emerald-300" : "border-amber-500/20 text-amber-300"}`}>{i.ok ? "активно" : "не настроено"}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
