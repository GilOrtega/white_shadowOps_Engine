import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { loudHotspots, parseQa, qaArgs, reviewClip, type QaResult } from "../clipper/analysis";
import { EngineError } from "../core/errors";
import type { StructuredLlm } from "../core/llm";
import { defaultBinaries, probeVideo, runBinary, type MediaBinaries } from "../media/ffmpeg";
import type { Layout } from "../media/schemas";
import type { Transcript } from "../schemas/transcript";
import { findStories, type StoryResult } from "./agent";
import { buildSheets } from "./frames";
import { renderStory } from "./render";
import { StorySchema, type Story } from "./schemas";
import { resolveBeats, toOutputTimeline } from "./timeline";

export interface StoryRender {
  id: string;
  story: Story;
  outputPath: string;
  durationSec: number;
  transcript: string;
  qa: QaResult;
}

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** Lo que copias y pegas en YouTube Studio. */
export function youtubeMd(rows: Pick<StoryRender, "id" | "story" | "durationSec" | "qa">[]): string {
  return rows.map(({ id, story: s, durationSec, qa }) => [
    `# ${s.topic}`, `Archivo: \`${id}.mp4\` · ${Math.round(durationSec)} s · revisión ${qa.level.toUpperCase()}${qa.notes.length ? ` (${qa.notes.join(", ")})` : ""}`, "",
    "**Títulos**", ...s.youtube.titles.map((t, i) => `${i + 1}. ${t}`), "",
    "**Descripción**", s.youtube.description, "", s.youtube.hashtags.join(" "), "",
    `**Miniatura:** ${s.youtube.thumbnail}`, "",
    "**Tramos**", ...s.beats.map((b) => `- ${mmss(b.start)}–${mmss(b.end)} ${b.label || "(sin texto)"}`), "",
  ].join("\n")).join("\n---\n\n");
}

/**
 * Editor con historia. Reanudable: guarda `historias.json` en la carpeta del trabajo.
 * Si Gil ajusta ahí los segundos o los textos y vuelve a correr, solo se renderiza lo que cambió
 * (el id sale del contenido) y no se vuelve a pagar la API.
 */
export async function runStories(
  a: { videoPath: string; jobDir: string; transcript: Transcript; layout: Layout; context?: string; max: number; everySec?: number },
  deps: { llm: StructuredLlm; bins?: MediaBinaries; signal?: AbortSignal; log?: (m: string) => void },
): Promise<{ renders: StoryRender[]; dropped: StoryResult["dropped"] }> {
  const bins = deps.bins ?? defaultBinaries();
  const log = deps.log ?? (() => {});
  const probe = await probeVideo(a.videoPath, bins, deps.signal);
  const words = a.transcript.segments.flatMap((s) => s.words ?? []);
  const path = join(a.jobDir, "historias.json");
  let dropped: StoryResult["dropped"] = [];
  let stories: Story[];

  const saved = await readFile(path, "utf8").catch(() => null);
  if (saved !== null) {
    let raw: unknown;
    try { raw = JSON.parse(saved); } catch { throw new EngineError("INPUT_INVALID", `historias.json tiene un error de escritura (¿falta una coma?): ${path}`); }
    const p = StorySchema.array().safeParse(raw);
    if (!p.success) throw new EngineError("INPUT_INVALID", `historias.json no es válido:\n${z.prettifyError(p.error)}`);
    stories = p.data;
    log("↺ Historias (ya estaban en historias.json)");
  } else {
    log("… Sacando cuadros para que Claude vea la grabación");
    const sheets = await buildSheets({ videoPath: a.videoPath, jobDir: a.jobDir, durationSec: probe.durationSec, everySec: a.everySec ?? 4, bins, signal: deps.signal });
    const rms = JSON.parse(await readFile(join(a.jobDir, "loudness.json"), "utf8").catch(() => "[]")) as number[];
    log("… Claude busca historias completas");
    const found = await findStories(deps.llm, { transcript: a.transcript, words, sheets, durationSec: probe.durationSec, hotspots: loudHotspots(rms), context: a.context, max: a.max }, deps.signal);
    stories = found.stories.map((s) => StorySchema.parse(s));
    dropped = found.dropped;
    await writeFile(path, JSON.stringify(stories, null, 2), "utf8");
    log(`✔ ${stories.length} historias (${found.usage.inputTokens + found.usage.outputTokens} tokens)`);
  }

  const outDir = join(a.jobDir, "historias");
  const renders: StoryRender[] = [];
  for (const story of stories.slice(0, a.max)) {
    const r = resolveBeats(story.beats, words, probe.durationSec);
    if (!r.ok) { dropped.push({ topic: story.topic, reason: r.reason }); continue; }
    const id = createHash("sha1").update(JSON.stringify([a.transcript.sourceId, r.beats, a.layout])).digest("hex").slice(0, 12);
    log(`… Editando: ${story.topic}`);
    const out = await renderStory({ id, sourcePath: a.videoPath, beats: r.beats, words, layout: a.layout, outDir }, { bins, probe, signal: deps.signal });
    const { stderrTail } = await runBinary(bins.ffmpeg, qaArgs(out.outputPath), { timeoutMs: 5 * 60_000, signal: deps.signal });
    const said = toOutputTimeline(r.beats, words).words;
    renders.push({
      id, story: { ...story, beats: r.beats }, outputPath: out.outputPath, durationSec: out.durationSec,
      transcript: said.map((w) => w.text).join(" "),
      qa: reviewClip({ durationSec: out.durationSec, ...parseQa(stderrTail), words: said.length }),
    });
  }
  if (renders.length) await writeFile(join(outDir, "youtube.md"), youtubeMd(renders), "utf8");
  return { renders, dropped };
}
