"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reg = mode === "register";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/auth/${mode}`, { method: "POST", json: reg ? { name, email, password } : { email, password } });
      router.push("/");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-accent-strong to-fuchsia-500 text-xl font-black text-white">C</span>
          <h1 className="text-2xl font-semibold tracking-tight text-white">{reg ? "Создать аккаунт" : "Вход в Clipper AI"}</h1>
          <p className="mt-1.5 text-sm text-zinc-400">AI сам найдёт лучшие моменты в ваших стримах и видео</p>
        </div>
        <form onSubmit={submit} className="card space-y-4 p-5">
          {reg && (
            <div>
              <label className="label" htmlFor="name">Имя</label>
              <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
            </div>
          )}
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </div>
          <div>
            <label className="label" htmlFor="password">Пароль</label>
            <input id="password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={reg ? 8 : 1} autoComplete={reg ? "new-password" : "current-password"} />
            {reg && <p className="mt-1 text-xs text-zinc-500">Минимум 8 символов</p>}
          </div>
          {error && <p className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
          <button className="btn btn-primary w-full py-2.5" disabled={busy}>{busy ? "Подождите…" : reg ? "Зарегистрироваться" : "Войти"}</button>
        </form>
        <p className="mt-4 text-center text-sm text-zinc-500">
          {reg ? "Уже есть аккаунт?" : "Нет аккаунта?"}{" "}
          <Link href={reg ? "/login" : "/register"} className="text-accent hover:underline">{reg ? "Войти" : "Зарегистрироваться"}</Link>
        </p>
      </div>
    </div>
  );
}
