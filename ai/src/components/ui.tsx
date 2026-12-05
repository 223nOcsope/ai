import type { ReactNode } from "react";
import { t } from "@/lib/i18n";

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-zinc-500/15 text-zinc-300 border-zinc-500/20",
  queued: "bg-amber-500/10 text-amber-300 border-amber-500/20",
  pending: "bg-zinc-500/15 text-zinc-300 border-zinc-500/20",
  processing: "bg-sky-500/10 text-sky-300 border-sky-500/20",
  running: "bg-sky-500/10 text-sky-300 border-sky-500/20",
  rendering: "bg-sky-500/10 text-sky-300 border-sky-500/20",
  completed: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
  done: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
  ready: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
  failed: "bg-red-500/10 text-red-300 border-red-500/20",
  canceled: "bg-zinc-500/15 text-zinc-400 border-zinc-500/20",
  skipped: "bg-zinc-500/15 text-zinc-400 border-zinc-500/20",
};

export function StatusBadge({ status }: { status: string }) {
  const active = status === "processing" || status === "running" || status === "rendering";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[status] ?? STATUS_STYLE.draft}`}>
      {active && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
      {t(`status.${status}`)}
    </span>
  );
}

export function ProgressBar({ value, className = "" }: { value: number; className?: string }) {
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07] ${className}`}>
      <div className="h-full rounded-full bg-gradient-to-r from-accent-strong to-accent transition-[width] duration-500" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function scoreColor(score: number) {
  if (score >= 95) return "from-fuchsia-500 to-violet-500 text-white";
  if (score >= 85) return "from-emerald-400 to-teal-500 text-emerald-950";
  if (score >= 70) return "from-sky-400 to-blue-500 text-sky-950";
  if (score >= 60) return "from-amber-300 to-amber-500 text-amber-950";
  return "from-zinc-500 to-zinc-600 text-white";
}

export function ScoreBadge({ score }: { score: number }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-lg bg-gradient-to-br px-2 py-1 text-xs font-bold tabular-nums ${scoreColor(score)}`}>
      <span className="text-[9px] font-semibold uppercase tracking-wider opacity-70">AI</span>
      {score}
    </span>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-zinc-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03] text-xl text-zinc-400">∅</div>
      <p className="font-medium text-zinc-200">{title}</p>
      {hint && <p className="max-w-md text-sm text-zinc-500">{hint}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs uppercase tracking-wide text-zinc-500">{label}</p>
      <p className="mt-1.5 text-3xl font-semibold tabular-nums text-white">{value}</p>
      {hint && <p className="mt-1 text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}
