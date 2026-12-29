/** Pruebas del editor con historia.  npx tsx scripts/story.selftest.ts  (Claude simulado; ffmpeg real si está) */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StructuredLlm } from "../src/engine/core/llm";
import { TranscriptSchema } from "../src/engine/schemas/transcript";
import { resolveBeats, runStories, snapToWords, stampAss, storyFilter, toOutputTimeline } from "../src/engine/story";
import { gameRect, layoutFor } from "./clipper";

const w = [{ text: "ya", start: 9.8, end: 10.3 }, { text: "vámonos", start: 20, end: 20.6 }];
assert.equal(snapToWords(10, w, "start"), 9.8);
assert.equal(snapToWords(10, w, "end"), 10.3);
assert.equal(snapToWords(15, w, "end"), 15);

const b = (start: number, end: number, label = "") => ({ start, end, label });
const ok = resolveBeats([b(50, 53, "GANCHO"), b(10, 15, "UNO"), b(20, 30)], w, 60);
assert.ok(ok.ok && ok.beats[1]!.start === 9.8 && ok.totalSec === 18.2, "adelanto permitido y sin cortar la palabra");
assert.deepEqual(resolveBeats([b(1, 9), b(30, 40), b(20, 29)], [], 60), { ok: false, reason: "desordenada" });
assert.deepEqual(resolveBeats([b(1, 5), b(70, 90)], [], 60), { ok: false, reason: "fuera_del_video" });
assert.deepEqual(resolveBeats([b(0, 5), b(5, 60)], [], 60), { ok: false, reason: "muy_larga" });
assert.deepEqual(resolveBeats([b(0, 3), b(5, 9)], [], 60), { ok: false, reason: "muy_corta" });
const over = resolveBeats([b(0, 5), b(10, 20), b(15, 25)], [], 60);
assert.ok(over.ok && over.beats[2]!.start === 20, "tramos encimados no repiten imagen");

const tl = toOutputTimeline([b(50, 53, "GANCHO"), b(20, 30, "")], w);
assert.deepEqual(tl.words.map((x) => [x.text, x.start]), [["vámonos", 3]], "la palabra cae donde quedó el tramo");
assert.deepEqual(tl.labels, [{ text: "GANCHO", start: 0, end: 3 }]);
assert.match(storyFilter([b(0, 3), b(5, 9)], "[0:v]null[v]", true), /\[v0\]\[a0\]\[v1\]\[a1\]concat=n=2:v=1:a=1\[src\]\[mix\];\[src\]null\[v\]/);
assert.match(stampAss(8, 4), /,,4$/m);

// Cámara arriba al centro: el panel del juego no la repite. En la esquina, igual que siempre.
assert.deepEqual(gameRect(0.411, 0, 0.212, 0.282), { x: 0.2, y: 0.282, w: 0.6, h: 0.718 });
assert.deepEqual(gameRect(0.72, 0.68, 0.28, 0.32), { x: 0.2, y: 0, w: 0.6, h: 1 });

const has = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
(async () => {
  if (!has) return console.log("  (sin ffmpeg: se salta el render real)\nstory OK ✔");
  const dir = mkdtempSync(join(tmpdir(), "story-"));
  const video = join(dir, "s.mkv");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=140", "-f", "lavfi", "-i", "sine=frequency=300:duration=140", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
  const transcript = TranscriptSchema.parse({ sourceId: "s", durationSec: 140, segments: [{ id: 0, start: 20, end: 24, text: "ahora sí vámonos", words: [{ text: "ahora", start: 20, end: 20.5 }, { text: "sí", start: 20.6, end: 21 }, { text: "vámonos", start: 21, end: 22 }] }] });
  const yt = { titles: ["Robé un cajero", "El robo salió bien", "Mi troca jala todo"], description: "Un robo en GTA VI.", hashtags: ["#GTAVI"], thumbnail: "La troca con el cajero" };
  let calls = 0, imgs = 0;
  const llm: StructuredLlm = { async generate(req) {
    calls++; imgs += req.images?.length ?? 0;
    const good = { topic: "robo del cajero", score: 80, beats: [b(100, 103, "ROBÉ UN CAJERO"), b(18, 24, "1. ENGANCHO"), b(60, 66, "2. ADIÓS ALARMA"), b(110, 116, "+$5,400")], youtube: yt };
    return { data: { stories: [good, { ...good, score: 70 }, { ...good, topic: "mala", beats: [b(500, 510), b(520, 530)] }] } as never, attempts: 1, usage: { inputTokens: 1, outputTokens: 1 }, model: "fake" };
  } };
  const args = { videoPath: video, jobDir: dir, transcript, layout: layoutFor("0.411,0,0.212,0.282"), max: 3 };
  const r = await runStories(args, { llm });
  assert.equal(imgs, 2, "140 s = 2 hojas de cuadros");
  assert.equal(r.renders.length, 1, "duplicada y fuera del video no salen");
  assert.ok(r.dropped.some((d) => d.reason === "fuera_del_video"));
  const p = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", r.renders[0]!.outputPath], { encoding: "utf8" }));
  assert.ok(Math.abs(Number(p.format.duration) - 21) < 0.3, `dura ${p.format.duration}`);
  assert.deepEqual([p.streams[0].width, p.streams[0].height], [1080, 1920]);
  assert.match(readFileSync(join(dir, "historias", "youtube.md"), "utf8"), /1\. Robé un cajero[\s\S]*2\. ADIÓS ALARMA/);
  assert.match(r.renders[0]!.transcript, /ahora sí vámonos/);
  // Gil agrega un paso a mano: se re-edita sin volver a llamar a Claude.
  const f = join(dir, "historias.json");
  const j = JSON.parse(readFileSync(f, "utf8")); j[0].beats.splice(3, 0, b(80, 84, "3. LA PUERTA")); writeFileSync(f, JSON.stringify(j));
  const before = calls;
  const r2 = await runStories(args, { llm });
  assert.equal(calls, before, "no gasta API");
  assert.ok(r2.renders[0]!.durationSec === 25 && r2.renders[0]!.id !== r.renders[0]!.id);
  writeFileSync(f, "[{");
  await assert.rejects(() => runStories(args, { llm }), /historias\.json/);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", r2.renders[0]!.outputPath, "-vf", "fps=1/4,scale=270:-1,tile=6x1", "-frames:v", "1", join(tmpdir(), "story-preview.jpg")]);
  execFileSync("cp", [join(dir, "cuadros-4s", "hoja-0002.jpg"), join(tmpdir(), "story-sheet.jpg")]);
  console.log("story OK ✔");
})().catch((e) => { console.error(e); process.exit(1); });
