/* End-to-end scenario over HTTP: register → chunked upload → analysis → clips → range download → ZIP → edit → new version.
   Usage: BASE_URL=http://localhost:3000 node --import tsx tests/e2e.ts */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { probe, runFfmpeg } from "../src/lib/ffmpeg";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
let cookie = "";

async function call(url: string, init: RequestInit = {}) {
  const r = await fetch(BASE + url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  return r;
}
const json = async (url: string, init: RequestInit = {}, body?: unknown) => {
  const r = await call(url, { ...init, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${url} → ${r.status} ${JSON.stringify(j)}`);
  return j;
};

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clipper-e2e-"));
try {
  // synthetic stream: quiet speech-like noise, a pause, a loud burst, then rhythmic "laughter", then speech-like again
  const src = path.join(dir, "stream.mp4");
  const a = (d: number, expr: string) => `${expr}`;
  void a;
  await runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=130",
    "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=8",
    "-f", "lavfi", "-i", "anoisesrc=d=50:c=pink:a=0.06:r=16000,tremolo=f=3:d=0.5",
    "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=3",
    "-f", "lavfi", "-i", "anoisesrc=d=3:c=white:a=0.5:r=16000",
    "-f", "lavfi", "-i", "anoisesrc=d=9:c=pink:a=0.5:r=16000,tremolo=f=5:d=1",
    "-f", "lavfi", "-i", "anoisesrc=d=57:c=pink:a=0.06:r=16000,tremolo=f=3:d=0.5",
    "-filter_complex", "[1:a][2:a][3:a][4:a][5:a][6:a]concat=n=6:v=0:a=1[a]",
    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-y", src,
  ]);
  const data = await fs.readFile(src);
  console.log(`synthetic video: ${(data.length / 1e6).toFixed(1)} MB`);

  const email = `e2e-${Date.now()}@test.local`;
  await json("/api/auth/register", { method: "POST" }, { name: "E2E", email, password: "password123" });
  assert.equal((await call("/api/clips")).status, 200);

  // chunked + resumable upload (simulate a dropped connection: first chunk sent, then resume from GET offset)
  const up = await json("/api/uploads", { method: "POST" }, { filename: "stream.mp4", size: data.length, mime: "video/mp4" });
  const chunk = Math.ceil(data.length / 3);
  const put = async (off: number) => call(`/api/uploads/${up.id}`, { method: "PATCH", headers: { "upload-offset": String(off) }, body: data.subarray(off, Math.min(data.length, off + chunk)) });
  assert.equal((await put(0)).status, 200);
  const st = await json(`/api/uploads/${up.id}`);
  assert.equal(st.received, chunk);
  assert.equal((await put(0)).status, 409); // wrong offset is rejected
  for (let off = st.received; off < data.length; off += chunk) assert.equal((await put(off)).status, 200);
  const { videoId } = await json(`/api/uploads/${up.id}/complete`, { method: "POST" });
  console.log("uploaded video", videoId);

  // another user must not see the video
  const mine = cookie;
  cookie = "";
  await json("/api/auth/register", { method: "POST" }, { name: "Other", email: `o-${Date.now()}@test.local`, password: "password123" });
  assert.equal((await call(`/api/videos/${videoId}/thumb`)).status, 404);
  assert.equal((await call(`/api/videos/${videoId}/file`)).status, 404);
  cookie = mine;

  const { id: projectId } = await json("/api/projects", { method: "POST" }, { videoId, start: true, settings: { sensitivity: "max", minScore: 30, aspect: "9:16" } });
  const t0 = Date.now();
  let last = "";
  for (;;) {
    const p = await json(`/api/projects/${projectId}`);
    const line = `${p.project.status} ${p.job?.stage ?? "-"} ${Math.round(p.job?.progress ?? 0)}%`;
    if (line !== last) console.log(line);
    last = line;
    if (p.project.status === "completed") break;
    if (p.project.status === "failed") throw new Error("analysis failed: " + p.project.error);
    if (Date.now() - t0 > 8 * 60_000) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 1500));
  }
  const full = await json(`/api/projects/${projectId}`);
  console.log("sources:", JSON.stringify(full.project.sources));
  const { clips } = await json(`/api/clips?projectId=${projectId}`);
  console.log(`clips: ${clips.length}`, clips.map((c: any) => `${c.score}:${c.startSec.toFixed(0)}-${c.endSec.toFixed(0)}`).join(" "));
  assert.ok(clips.length >= 1, "at least one clip expected");

  for (const c of clips) {
    assert.equal(c.status, "ready");
    const r = await call(`/api/clips/${c.id}/file?download=1`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-disposition") ?? "", /attachment/);
    const buf = Buffer.from(await r.arrayBuffer());
    const f = path.join(dir, `${c.id}.mp4`);
    await fs.writeFile(f, buf);
    const info = await probe(f);
    assert.ok(info.durationSec >= 10 && info.durationSec <= 25, `clip duration ${info.durationSec}`);
    assert.equal(info.width, 720); // 9:16 from a 720p source
    assert.ok(info.height > info.width);
  }
  const rng = await call(`/api/clips/${clips[0].id}/file`, { headers: { range: "bytes=0-99" } });
  assert.equal(rng.status, 206);
  assert.equal((await rng.arrayBuffer()).byteLength, 100);

  const zip = await call(`/api/projects/${projectId}/zip`);
  assert.equal(zip.status, 200);
  const zb = Buffer.from(await zip.arrayBuffer());
  assert.equal(zb.subarray(0, 2).toString(), "PK");
  console.log(`zip: ${(zb.length / 1e6).toFixed(1)} MB`);

  // edit → new version, original stays available
  const c0 = clips[0];
  const detail = await json(`/api/clips/${c0.id}`);
  await json(`/api/clips/${c0.id}`, { method: "PATCH" }, { title: "Мой клип", endSec: Math.min(detail.clip.startSec + 12, detail.clip.endSec), settings: { aspect: "1:1", removePauses: false } });
  const rr = await json(`/api/clips/${c0.id}/render`, { method: "POST" }, { kind: "edited" });
  for (let i = 0; i < 120; i++) {
    const d = await json(`/api/clips/${c0.id}`);
    const v = d.versions.find((x: any) => x.id === rr.versionId);
    if (v.status === "ready") {
      assert.equal(d.versions.length, 2);
      assert.ok(Math.abs(v.durationSec - 12) < 0.8, `edited duration ${v.durationSec}`);
      break;
    }
    if (v.status === "failed") throw new Error(v.error);
    await new Promise((r) => setTimeout(r, 1000));
  }
  await assert.rejects(() => json(`/api/clips/${c0.id}`, { method: "PATCH" }, { endSec: detail.clip.startSec + 40 }), /10 до 25/);
  console.log("E2E OK");
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
