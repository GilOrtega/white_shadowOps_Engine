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
import { runStories } from "../src/engine/story";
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
  const [video, ...rest] = process.argv.slice(2);
  const arg = (k: string) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
  if (!video) {
    console.error('Uso: npm run clipper -- "<grabación de OBS>" [--max 8] [--contexto "GTA RP con amigos"] [--sin-subir]');
    process.exit(1);
  }
  const subir = !rest.includes("--sin-subir");
  const base = (process.env.WSO_URL ?? "https://whiteshadow-ops-j4zu.vercel.app").replace(/\/$/, "");
  const key = process.env.WSO_API_SECRET ?? "";
  if (subir && !key) throw new Error("Falta WSO_API_SECRET en .env.local (o usa --sin-subir).");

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
  let hist: Awaited<ReturnType<typeof runStories>> = { renders: [], dropped: [] };
  let histError: unknown = null;
  if (nHist > 0) {
    console.log("");
    try {
      hist = await runStories({ videoPath: video, jobDir: res.jobDir, transcript: res.transcript, layout, context, max: nHist }, { llm, signal: ac.signal, log: console.log });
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
  if (!subir) return;
  let n = 0;
  const all = [
    ...hist.renders.map((r) => ({ id: `historia-${r.id}`, path: r.outputPath, sec: r.durationSec, hook: r.story.youtube.titles[0]!, text: r.transcript, qa: r.qa })),
    ...rows.map(({ r, c, q }) => ({ id: c.id, path: r.outputPath, sec: r.durationSec, hook: c.hookText, text: c.transcriptExcerpt, qa: q })),
  ];
  for (const it of all) {
    if (it.qa.level === "fail") continue;
    const blob = await upload(`shorts/out/stream-${res.jobId}-${it.id}.mp4`, new Blob([await readFile(it.path)], { type: "video/mp4" }), {
      access: "public",
      handleUploadUrl: `${base}/api/engine/upload`,
      clientPayload: JSON.stringify({ key }),
      multipart: true,
      contentType: "video/mp4",
    });
    const reg = await fetch(`${base}/api/engine/clips`, {
      method: "POST",
      headers: { "x-wso-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ result: { url: blob.url, pathname: blob.pathname, durationSec: Math.round(it.sec * 10) / 10 }, hook: it.hook.slice(0, 80), transcript: it.text.slice(0, 4000), qa: { level: it.qa.level, notes: it.qa.notes } }),
    });
    if (!reg.ok) throw new Error(`La app respondió ${reg.status} al registrar el clip (¿WSO_API_SECRET correcto?).`);
    n++;
    console.log(`↑ subido: ${it.hook}`);
  }
  console.log(`\n${n} clips subidos. Revísalos en WhiteShadow → Contenido → Motor.`);
}

if (process.argv[1]?.endsWith("clipper.ts")) {
  main().catch((err) => {
    console.error(isEngineError(err) ? `\n${err.code}: ${err.message}\n${err.details === undefined ? "" : typeof err.details === "string" ? err.details : JSON.stringify(err.details, null, 2)}` : err);
    process.exit(1);
  });
}
