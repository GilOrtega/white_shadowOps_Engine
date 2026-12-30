/**
 * Clipper de streams (en tu PC, gratis): tu grabación de OBS → Shorts listos en la app.
 *   npm run clipper -- "D:\OBS\2026-12-01 21-03-11.mkv"
 *   npm run clipper -- "<video>" --max 8 --sin-subir
 *   npm run clipper -- "<video>" --historias 3     (Shorts que unen varios tramos; 2 por defecto, 0 = apagado)
 *
 * Historias: quedan en <carpeta>/historias/*.mp4 con youtube.md (títulos, descripción, miniatura).
 * Para ajustar una, edita historias.json (segundos y textos) y vuelve a correr el mismo comando: no gasta API.
 *
 * Pasos: audio → volumen (momentos fuertes) → Whisper (gratis) → Claude elige → render 9:16 → revisión → sube a la app.
 * Cámara: pon en .env.local  CLIPPER_CAM=x,y,ancho,alto  (fracciones 0..1 de dónde está tu cámara en la escena de OBS).
 *         Sin CLIPPER_CAM sale solo el juego con fondo desenfocado.
 * Requiere en .env.local: ANTHROPIC_API_KEY, WSO_URL, WSO_API_SECRET. Y ffmpeg + Python con `pip install -r engine/requirements.txt`.
 * Es reanudable: si se corta, vuelve a correr el mismo comando.
 */
import { copyFile, link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { upload } from "@vercel/blob/client";
import { AnthropicStructuredLlm, isEngineError } from "../src/engine";
import { WhisperTranscriber } from "../src/engine/ingest/whisper";
import type { Layout } from "../src/engine/media";
import { defaultBinaries, runBinary } from "../src/engine/media/ffmpeg";
import { TranscriptSchema } from "../src/engine/schemas/transcript";
import { applyChange, missedMoments, runStories, StorySchema, type Moment, type Story, type StoryRender } from "../src/engine/story";
import type { ShortJob, StyleRule } from "../src/engine/shorts/plan";
import { runLocalPipeline, type PipelineStep } from "../src/engine/pipeline/local";

const LABEL: Record<PipelineStep, string> = {
  audio: "Sacando el audio",
  loudness: "Buscando gritos y reacciones",
  transcribe: "Transcribiendo con Whisper (gratis)",
  mine: "Claude elige los mejores momentos",
  render: "Editando en vertical",
  qa: "Revisando cada clip",
};

/** "x,y,w,h" en fracciones → layout cámara arriba + juego abajo. */
export function layoutFor(cam: string | undefined): Layout {
  if (!cam) return { mode: "blur-fill", blurRadius: 24 };
  const [x, y, w, h] = cam.split(",").map(Number);
  const ok = [x, y, w, h].every((n) => Number.isFinite(n) && n! >= 0 && n! <= 1) && w! > 0 && h! > 0 && x! + w! <= 1.0001 && y! + h! <= 1.0001;
  if (!ok) throw new Error(`CLIPPER_CAM inválido ("${cam}"). Formato: x,y,ancho,alto en fracciones, ej. 0.72,0.68,0.28,0.32`);
  return { mode: "split", top: { x: x!, y: y!, w: w!, h: h! }, bottom: gameRect(x!, y!, w!, h!), topRatio: 0.38 };
}

/** Panel del juego. Si la cámara tapa el centro (arriba o abajo), recorta solo la parte libre para no salir dos veces. */
export function gameRect(x: number, y: number, w: number, h: number) {
  const overlap = Math.min(0.8, x + w) - Math.max(0.2, x);
  const above = y;
  const below = 1 - (y + h);
  if (overlap <= 0.1 || Math.max(above, below) < 0.5) return { x: 0.2, y: 0, w: 0.6, h: 1 };
  return below >= above ? { x: 0.2, y: y + h, w: 0.6, h: below } : { x: 0.2, y: 0, w: 0.6, h: above };
}

const safeName = (s: string) => s.normalize("NFC").replace(/[^\p{L}\p{N} _-]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 60).trim() || "sin titulo";

/** Copia (o enlaza, sin gastar disco) los videos a una sola carpeta. Reemplaza solo lo que esta misma grabación dejó antes. */
export async function publishLocal(dir: string, jobDir: string, jobId: string, items: { kind: string; title: string; path: string; qa: string }[], md: string | null) {
  await mkdir(dir, { recursive: true });
  const manifest = join(jobDir, "listos.json");
  const old = JSON.parse(await readFile(manifest, "utf8").catch(() => "[]")) as string[];
  for (const f of old) await rm(join(dir, basename(f)), { force: true });
  const names: string[] = [];
  const put = async (from: string, name: string) => {
    const to = join(dir, name);
    await rm(to, { force: true });
    await link(from, to).catch(() => copyFile(from, to));
    names.push(name);
  };
  for (const [i, it] of items.entries()) {
    if (it.qa === "fail") continue;
    await put(it.path, `${jobId} - ${i + 1} ${it.kind} - ${safeName(it.title)}.mp4`);
  }
  if (md) await put(md, `${jobId} - TITULOS Y DESCRIPCIONES.txt`);
  await writeFile(manifest, JSON.stringify(names, null, 2), "utf8");
  return dir;
}

async function main() {
  if (process.argv[2] === "--pedidos") return changes();
  const [video, ...rest] = process.argv.slice(2);
  const arg = (k: string) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
  if (!video) {
    console.error('Uso: npm run clipper -- "<grabación de OBS>" [--max 8] [--contexto "GTA RP con amigos"] [--sin-subir]');
    process.exit(1);
  }
  const app = appClient();
  // Sin clave de la app no se sube nada: los videos quedan en tu PC.
  const subir = !rest.includes("--sin-subir") && Boolean(app);
  if (!rest.includes("--sin-subir") && !app) console.log("(Sin WSO_API_SECRET en .env.local: los videos se quedan solo en esta PC.)\n");
  const rules = app ? await app.rules() : [];
  if (rules.length) console.log(`Aplicando tu estilo: ${rules.length} reglas\n`);

  const ac = new AbortController();
  process.on("SIGINT", () => {
    console.log("\nCancelando… (vuelve a correr el comando para reanudar)");
    ac.abort();
  });

  const t0 = Date.now();
  const nHist = Number(arg("--historias") ?? 2);
  if (!Number.isInteger(nHist) || nHist < 0 || nHist > 10) throw new Error("--historias debe ser un número entre 0 y 10.");
  const layout = layoutFor(process.env.CLIPPER_CAM);
  const context = arg("--contexto") ?? "Stream de GTA en PS5, en español mexicano, con cámara.";
  const llm = new AnthropicStructuredLlm();
  const res = await runLocalPipeline(
    {
      videoPath: video,
      outDir: arg("--out") ?? "./out/streams",
      layout,
      context,
      maxClips: Number(arg("--max") ?? 8),
      loudness: true,
      qa: true,
      miner: { profile: "gaming", minDurationSec: 15, maxDurationSec: 45, maxClipsPerWindow: 3, maxClipsTotal: 20, minFinalScore: 50, windowSec: 600, overlapSec: 60 },
    },
    {
      transcriber: new WhisperTranscriber(),
      llm,
      signal: ac.signal,
      onEvent: (e) => {
        if (e.type === "step") {
          const icon = e.status === "start" ? "…" : e.status === "cached" ? "↺" : "✔";
          console.log(`${icon} ${LABEL[e.step]}${e.status === "cached" ? " (ya estaba)" : ""}${e.detail ? ` — ${e.detail}` : ""}`);
        } else {
          process.stdout.write(`\r   clip ${e.clipIndex + 1}/${e.clipCount}: ${(e.ratio * 100).toFixed(0)}%   `);
        }
      },
    },
  );

  const rows = res.renders.map((r, i) => ({ r, c: res.miner.clips[i]!, q: res.qa[i]! }));
  console.log(`\n\n${rows.length} clips en ${res.jobDir} (${((Date.now() - t0) / 60000).toFixed(1)} min)`);
  console.table(rows.map(({ r, c, q }) => ({ revision: q.level.toUpperCase(), gancho: c.hookText, dur: `${Math.round(r.durationSec)}s`, puntos: c.scores.final, notas: q.notes.join(", ") })));

  // Historias: si algo falla aquí, los clips normales ya están y se suben igual.
  let hist: Awaited<ReturnType<typeof runStories>> = { renders: [], dropped: [], moments: [] };
  let histError: unknown = null;
  if (nHist > 0) {
    console.log("");
    try {
      hist = await runStories({ videoPath: video, jobDir: res.jobDir, transcript: res.transcript, layout, context, rules, max: nHist }, { llm, signal: ac.signal, log: console.log });
      if (hist.renders.length) {
        console.table(hist.renders.map((r) => ({ revision: r.qa.level.toUpperCase(), historia: r.story.topic, dur: `${Math.round(r.durationSec)}s`, tramos: r.story.beats.length, notas: r.qa.notes.join(", ") })));
        console.log(`Títulos y descripciones: ${res.jobDir}/historias/youtube.md`);
      } else console.log("No encontré una historia completa en esta grabación.");
      for (const d of hist.dropped) console.log(`  descartada: ${d.topic} (${d.reason})`);
    } catch (err) {
      if (ac.signal.aborted) throw err;
      histError = err;
      console.error(`⚠ Las historias fallaron: ${err instanceof Error ? err.message : err}`);
    }
  }

  // Todo junto y con nombres que se entienden, para subir desde ahí.
  const listos = await publishLocal(resolve(arg("--out") ?? "./out/streams", "LISTOS"), res.jobDir, res.jobId, [
    ...hist.renders.map((r) => ({ kind: "HISTORIA", title: r.story.youtube.titles[0]!, path: r.outputPath, qa: r.qa.level })),
    ...rows.map(({ r, c, q }) => ({ kind: "CLIP", title: c.hookText, path: r.outputPath, qa: q.level })),
  ], hist.renders.length ? join(res.jobDir, "historias", "youtube.md") : null);
  console.log(`\nListos para revisar: ${listos}`);

  if (histError) process.exitCode = 1;
  // Para poder reeditar después desde la app sin volver a buscar la grabación.
  await writeFile(join(res.jobDir, "trabajo.json"), JSON.stringify({ video: resolve(video), context, layout }, null, 2), "utf8");
  if (!subir || !app) return;
  let n = 0;
  const all = [
    ...hist.renders.map((r) => ({ path: r.outputPath, body: storyBody(res.jobId, r, hist.moments, hist.renders[0]!.story.topic) })),
    ...rows.map(({ r, c, q }) => ({
      path: r.outputPath,
      body: {
        session: { id: res.jobId, uid: c.id, recordedAt: recordedAt(res.jobId), title: hist.renders[0]?.story.topic.slice(0, 100) ?? "" },
        kind: "clip" as const, score: Math.min(100, c.scores.final), hook: c.hookText.slice(0, 80), transcript: c.transcriptExcerpt.slice(0, 4000), qa: { level: q.level, notes: q.notes },
        topic: hist.renders.find((h) => h.story.beats.some((b) => b.start < c.endTime && b.end > c.startTime))?.story.category ?? "otro",
      },
    })),
  ];
  for (const it of all) {
    if (it.body.qa.level === "fail") continue;
    await app.publish(it.path, it.body);
    n++;
    console.log(`↑ en tu biblioteca: ${it.body.hook}`);
  }
  console.log(`\n${n} videos en WhiteShadow → Contenido → Clips.`);
}

/** "2026-12-29-23-19-39" (nombre de OBS) → fecha local en ISO. Si el archivo se llama distinto, la fecha de hoy. */
export function recordedAt(jobId: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/.exec(jobId);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) : new Date();
  return (Number.isNaN(d.getTime()) ? new Date() : d).toISOString();
}

export function storyBody(jobId: string, r: StoryRender, moments: Moment[], title: string) {
  return {
    session: { id: jobId, uid: r.story.uid ?? r.id, recordedAt: recordedAt(jobId), title: title.slice(0, 100) },
    kind: "historia" as const, topic: r.story.category, score: r.story.score, youtube: r.story.youtube,
    steps: r.story.beats.map((b) => ({ at: b.start, label: b.label })),
    missed: missedMoments(moments, r.story.beats).slice(0, 6).map((m) => ({ at: m.start, what: m.what, power: m.power })),
    hook: r.story.youtube.titles[0]!.slice(0, 80), transcript: r.transcript.slice(0, 4000), qa: { level: r.qa.level, notes: r.qa.notes },
  };
}

/** Lo que habla con tu app. Regresa null si no pusiste la clave. */
function appClient() {
  const base = (process.env.WSO_URL ?? "https://whiteshadow-ops-j4zu.vercel.app").replace(/\/$/, "");
  const key = (process.env.WSO_API_SECRET ?? "").trim();
  if (!key) return null;
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetch(`${base}${path}`, { ...init, headers: { "x-wso-key": key, "Content-Type": "application/json" } });
    const json = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!res.ok || !json) throw new Error(`La app respondió ${res.status}: ${json?.message ?? "sin detalle"}`);
    return json;
  };
  return {
    rules: async () => (await call<{ rules: StyleRule[] }>("/api/engine/style").catch((e) => { console.log(`(No pude leer tu estilo: ${e.message})`); return { rules: [] }; })).rules.map((x) => x.text),
    pending: async () => (await call<{ jobs: ShortJob[] }>("/api/engine/jobs")).jobs.filter((x) => x.session && x.change && (x.change.status === "pending" || x.change.status === "working")),
    status: (id: string, status: "working" | "failed", reply = "") => call(`/api/engine/jobs/${id}`, { method: "PATCH", body: JSON.stringify({ action: "change-status", status, reply: reply.slice(0, 300) }) }),
    /** Sube una versión ligera: se ve igual en el celular y cuida el espacio gratis. El original se queda en tu PC. */
    publish: async (path: string, body: Record<string, unknown> & { session: { id: string; uid: string } }) => {
      const light = `${path}.app.mp4`;
      try {
        await runBinary(defaultBinaries().ffmpeg, ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i", path, "-c:v", "libx264", "-preset", "medium", "-crf", "27", "-maxrate", "2500k", "-bufsize", "5000k", "-r", "30", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", light], { timeoutMs: 10 * 60_000 });
        const blob = await upload(`shorts/out/${body.session.id}-${body.session.uid}.mp4`, new Blob([await readFile(light)], { type: "video/mp4" }), {
          access: "public", handleUploadUrl: `${base}/api/engine/upload`, clientPayload: JSON.stringify({ key }), multipart: true, contentType: "video/mp4",
        });
        const { stdout } = await runBinary(defaultBinaries().ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", light], { timeoutMs: 30_000 });
        await call("/api/engine/clips", { method: "POST", body: JSON.stringify({ ...body, result: { url: blob.url, pathname: blob.pathname, durationSec: Math.round(Number(stdout) * 10) / 10 || 0 } }) });
      } finally {
        await rm(light, { force: true });
      }
    },
  };
}

/** `npm run clipper -- --pedidos --out <carpeta>`: aplica los cambios que pediste en la app. */
async function changes() {
  const app = appClient();
  if (!app) return console.log("Sin WSO_API_SECRET en .env.local: no hay pedidos que revisar.");
  const out = resolve(process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1]! : "./out/streams");
  const todo = await app.pending();
  if (!todo.length) return console.log("No hay cambios pedidos.");
  const llm = new AnthropicStructuredLlm();
  const rules = await app.rules();
  for (const job of todo) {
    const { id, uid } = job.session!;
    try {
      await app.status(job.id, "working");
      // `basename`: el id viene de la app; nunca sale de la carpeta de trabajos.
      const jobDir = join(out, basename(id));
      const work = JSON.parse(await readFile(join(jobDir, "trabajo.json"), "utf8").catch(() => { throw new Error("Esa grabación no está en esta PC."); })) as { video: string; context: string; layout: Layout };
      const transcript = TranscriptSchema.parse(JSON.parse(await readFile(join(jobDir, "transcript.json"), "utf8")));
      const story = await loadStory(jobDir, uid);
      const r = await applyChange({ videoPath: work.video, jobDir, transcript, layout: work.layout, context: work.context, rules, story, note: job.change!.note }, { llm, log: console.log });
      const body = storyBody(id, r.render, r.moments, job.session!.title);
      await app.publish(r.render.outputPath, { ...body, kind: job.kind, reply: r.reply });
      await publishOne(join(out, "LISTOS"), `${id} - CORREGIDO - ${safeName(r.render.story.youtube.titles[0]!)}.mp4`, r.render.outputPath);
      console.log(`✔ ${r.reply}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`⚠ ${job.hook}: ${msg}`);
      await app.status(job.id, "failed", msg).catch(() => {});
      process.exitCode = 1;
    }
  }
}

/** La historia por su uid; si es un clip simple, se convierte en historia de un tramo para poder editarla. */
export async function loadStory(jobDir: string, uid: string): Promise<Story> {
  const stories = StorySchema.array().parse(JSON.parse(await readFile(join(jobDir, "historias.json"), "utf8").catch(() => "[]")));
  const s = stories.find((x) => x.uid === uid);
  if (s) return s;
  const clips = (JSON.parse(await readFile(join(jobDir, "clips.json"), "utf8").catch(() => "{}")) as { clips?: { id: string; startTime: number; endTime: number; hookText: string; scores: { final: number } }[] }).clips ?? [];
  const c = clips.find((x) => x.id === uid);
  if (!c) throw new Error("No encontré ese video en la carpeta del trabajo.");
  const title = c.hookText.padEnd(5, ".").slice(0, 80);
  return StorySchema.parse({ uid, topic: title, score: Math.min(100, c.scores.final), beats: [{ start: c.startTime, end: c.endTime, label: c.hookText.slice(0, 26) }], youtube: { titles: [title, title, title], description: `${title} en GTA.`.padEnd(10, "."), hashtags: ["#GTAVI"], thumbnail: "El momento más fuerte" } });
}

async function publishOne(dir: string, name: string, from: string) {
  await mkdir(dir, { recursive: true });
  await rm(join(dir, name), { force: true });
  await link(from, join(dir, name)).catch(() => copyFile(from, join(dir, name)));
}

if (process.argv[1]?.endsWith("clipper.ts")) {
  main().catch((err) => {
    console.error(isEngineError(err) ? `\n${err.code}: ${err.message}\n${err.details === undefined ? "" : typeof err.details === "string" ? err.details : JSON.stringify(err.details, null, 2)}` : err);
    process.exit(1);
  });
}
