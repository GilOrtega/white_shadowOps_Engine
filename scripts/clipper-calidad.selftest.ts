/** Subtítulos, pista de micrófono, versión de transcripción y carpeta LISTOS.  npx tsx scripts/clipper-calidad.selftest.ts */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StructuredLlm } from "../src/engine/core/llm";
import { SubtitleStyleSchema } from "../src/engine/media/schemas";
import { buildAss, chunkWords } from "../src/engine/media/subtitles";
import { runLocalPipeline } from "../src/engine/pipeline/local";
import { TranscriptSchema } from "../src/engine/schemas/transcript";
import { toOutputTimeline } from "../src/engine/story";
import { publishLocal } from "./clipper";

const w = (text: string, start: number, end: number) => ({ text, start, end });
assert.equal(chunkWords([w("agarran", 3.6, 3.9), w("pero", 4, 4.3)], 3, 0.6).length, 1);
assert.equal(chunkWords([w("agarran", 3.6, 3.9), w("pero", 4, 4.3)], 3, 0.6, [4]).length, 2, "no mezcla frases de dos tramos");
assert.deepEqual(toOutputTimeline([{ start: 0, end: 4, label: "", fx: "ninguno" }, { start: 9, end: 12, label: "", fx: "ninguno" }, { start: 20, end: 22, label: "", fx: "ninguno" }], []).cuts, [4, 7]);
const ass = buildAss({ words: [], clipStart: 0, clipEnd: 5, style: SubtitleStyleSchema.parse({}), width: 1080, height: 1920, hook: { text: "x", durationSec: 2 }, hookTop: 780 });
assert.match(ass, /Style: Hook,.*,8,90,90,780,1/);

const py = `import sys;sys.path.insert(0,'engine')
from transcribe import tidy_words,drop_junk
w=tidy_words([{"text":"guste,","start":58.2,"end":59.3},{"text":"pero","start":59.3,"end":62.2},{"text":"le","start":62.2,"end":62.3}])
assert w[1]["start"]>61 and w[1]["end"]==62.2, w
w=tidy_words([{"text":"si","start":2.8,"end":6.0},{"text":"no","start":9,"end":9.2}])
assert w[0]["start"]==2.8 and w[0]["end"]<3.5, w
s=lambda t,p=0.9:{"text":t,"prob":p}
assert [x["text"] for x in drop_junk([s("¡Joder!")]*6+[s("hola"),s("hola"),s("inventado",0.2)])]==["¡Joder!","hola","hola"]
print("py ok")`;
assert.match(execFileSync("python3", ["-c", py], { encoding: "utf8" }), /py ok/);

(async () => {
  const dir = mkdtempSync(join(tmpdir(), "calidad-"));
  // LISTOS: nombres legibles, sin los reprobados, y al repetir no deja duplicados ni toca lo ajeno.
  const job = join(dir, "job"); mkdirSync(job);
  const a = join(job, "a1b2.mp4"); writeFileSync(a, "v1");
  const listos = join(dir, "LISTOS");
  await publishLocal(listos, job, "g1", [{ kind: "HISTORIA", title: "¿Qué tan macizo? 1/2: *GTA*", path: a, qa: "pass" }, { kind: "CLIP", title: "malo", path: a, qa: "fail" }], null);
  assert.deepEqual(readdirSync(listos), ["g1 - 1 HISTORIA - Qué tan macizo 12 GTA.mp4"]);
  writeFileSync(join(listos, "mio.mp4"), "x");
  await publishLocal(listos, job, "g1", [{ kind: "CLIP", title: "otro", path: a, qa: "warn" }], a);
  assert.deepEqual(readdirSync(listos).sort(), ["g1 - 1 CLIP - otro.mp4", "g1 - TITULOS Y DESCRIPCIONES.txt", "mio.mp4"]);

  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { return console.log("calidad OK ✔ (sin ffmpeg)"); }
  const mk = (name: string, mic: string) => {
    const p = join(dir, name);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=10:d=8", "-f", "lavfi", "-i", "sine=frequency=300:duration=8", "-f", "lavfi", "-i", mic, "-map", "0:v", "-map", "1:a", "-map", "2:a", "-t", "8", "-pix_fmt", "yuv420p", "-c:a", "aac", p]);
    return p;
  };
  const llm: StructuredLlm = { async generate() { return { data: { clips: [] } as never, attempts: 1, usage: { inputTokens: 0, outputTokens: 0 }, model: "f" }; } };
  let n = 0;
  const run = async (video: string, cacheKey?: string) => {
    const details: string[] = [];
    await runLocalPipeline({ videoPath: video, outDir: dir, layout: { mode: "blur-fill", blurRadius: 24 } }, {
      llm, onEvent: (e) => { if (e.type === "step" && e.step === "audio") details.push(`${e.status}:${e.detail ?? ""}`); },
      transcriber: { cacheKey, async transcribeFile(_p, id) { n++; return TranscriptSchema.parse({ sourceId: id, durationSec: 8, segments: [{ id: 0, start: 0, end: 5, text: "hola", words: [w("hola", 0, 1)] }] }); } },
    });
    return details.at(-1);
  };
  const v = mk("dos.mkv", "sine=frequency=900:duration=8");
  assert.equal(await run(v, "a"), "done:solo tu micrófono");
  writeFileSync(join(dir, "dos", "historias.json"), "[]");
  assert.equal(await run(v, "a"), "cached:"); assert.equal(n, 1);
  await run(v, "b"); assert.equal(n, 2, "calidad nueva: se transcribe otra vez");
  assert.ok(existsSync(join(dir, "dos", "historias.anterior.json")) && !existsSync(join(dir, "dos", "historias.json")), "lo editado a mano se conserva");
  assert.equal(await run(mk("mudo.mkv", "anullsrc=r=48000:cl=mono"), "a"), "done:", "micrófono mudo: usa la mezcla");
  assert.equal(readFileSync(join(dir, "mudo", "version.txt"), "utf8"), "a:pista1");
  console.log("calidad OK ✔");
})().catch((e) => { console.error(e); process.exit(1); });
