"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";

const NAV = [
  { href: "/", key: "nav.dashboard", icon: "◧" },
  { href: "/new", key: "nav.new", icon: "＋" },
  { href: "/videos", key: "nav.videos", icon: "▤" },
  { href: "/clips", key: "nav.clips", icon: "✂" },
  { href: "/queue", key: "nav.queue", icon: "⟳" },
  { href: "/settings", key: "nav.settings", icon: "⚙" },
];

export function AppShell({ user, children }: { user: { name: string; email: string }; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[250px_1fr]">
      <aside className="hidden border-r border-white/[0.06] bg-ink-950/60 p-4 backdrop-blur lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
        <Link href="/" className="mb-6 flex items-center gap-2.5 px-2 pt-1">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-accent-strong to-fuchsia-500 text-sm font-black text-white">C</span>
          <span className="text-[15px] font-semibold tracking-tight text-white">Clipper <span className="text-accent">AI</span></span>
        </Link>
        <nav className="flex flex-col gap-1">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${active(n.href) ? "bg-white/[0.07] text-white" : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"}`}
            >
              <span className="w-4 text-center text-base opacity-80">{n.icon}</span>
              {t(n.key)}
            </Link>
          ))}
        </nav>
        <div className="mt-auto rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
          <p className="truncate text-sm font-medium text-zinc-200">{user.name}</p>
          <p className="truncate text-xs text-zinc-500">{user.email}</p>
          <button onClick={logout} className="mt-2 text-xs text-zinc-400 underline-offset-2 hover:text-white hover:underline">Выйти</button>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-ink-950/85 backdrop-blur lg:hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <Link href="/" className="text-[15px] font-semibold text-white">Clipper <span className="text-accent">AI</span></Link>
            <button onClick={logout} className="text-xs text-zinc-400">Выйти</button>
          </div>
          <nav className="flex gap-1 overflow-x-auto px-3 pb-2">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs ${active(n.href) ? "bg-white/10 text-white" : "text-zinc-400"}`}>
                {t(n.key)}
              </Link>
            ))}
          </nav>
        </header>
        <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}
