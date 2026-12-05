import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { totalLength } from "../src/lib/clipplan";
import { probe, runFfmpeg } from "../src/lib/ffmpeg";
import { buildFilterComplex, buildVideoFilter, outputSize } from "../src/lib/render";
import { buildAss } from "../src/lib/subtitles";

// Real FFmpeg end-to-end: 60 s synthetic 1280x720 video with audio → 9:16 clip with pause removal and burned subtitles.
test("FFmpeg renders a 9:16 clip with cut pauses and subtitles; duration stays within 10–25 s", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clipper-test-"));
  try {
    const src = path.join(dir, "src.mp4");
    await runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=60",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=60",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-y", src,
    ]);
    const info = await probe(src);
    assert.ok(Math.abs(info.durationSec - 60) < 1);

    const segments: Array<[number, number]> = [[10, 18], [20, 31]]; // a 2 s pause (18–20) removed
    const { W, H } = outputSize("9:16", info.height);
    const ass = buildAss([{ start: 11, end: 14, text: "Привет, это тест субтитров" }, { start: 21, end: 25, text: "Вторая реплика после вырезанной паузы" }], {
      width: W, height: H, aspect: "9:16", style: { enabled: true, font: "sans", sizePct: 4.2, position: "bottom" }, segments,
    });
    await fs.writeFile(path.join(dir, "subs.ass"), ass);
    const fc = buildFilterComplex({
      segments, clipStart: 10, hasAudio: true, assFile: "subs.ass",
      videoFilter: buildVideoFilter({ srcW: info.width, srcH: info.height, W, H, mode: "fill", cropX: 0.3 }),
    });
    const out = path.join(dir, "clip.mp4");
    await runFfmpeg(["-ss", "10", "-t", "21.2", "-i", src, "-filter_complex", fc, "-map", "[vout]", "-map", "[aout]", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-t", String(totalLength(segments)), "-y", out], { cwd: dir });
    const o = await probe(out);
    assert.equal(o.width, W);
    assert.equal(o.height, H);
    assert.ok(H > W, "vertical output");
    assert.ok(o.hasAudio);
    assert.ok(o.durationSec >= 10 && o.durationSec <= 25, `duration ${o.durationSec}`);
    assert.ok(Math.abs(o.durationSec - 19) < 0.6, `pause removed: ${o.durationSec}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("'fit' mode keeps the whole horizontal frame on a blurred background", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clipper-test-"));
  try {
    const src = path.join(dir, "s.mp4");
    await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=3", "-pix_fmt", "yuv420p", "-y", src]);
    const fc = buildFilterComplex({ segments: [[0, 3]], clipStart: 0, hasAudio: false, videoFilter: buildVideoFilter({ srcW: 640, srcH: 360, W: 360, H: 640, mode: "fit", cropX: 0.5 }) });
    const out = path.join(dir, "o.mp4");
    await runFfmpeg(["-i", src, "-filter_complex", fc, "-map", "[vout]", "-an", "-y", out]);
    const o = await probe(out);
    assert.deepEqual([o.width, o.height], [360, 640]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
