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
import { editStory, findMoments, findStories, reviewStory, type StoryResult } from "./agent";
import { buildCutSheet, buildSheets } from "./frames";
import { renderStory } from "./render";
import { MomentSchema, StorySchema, type Moment, type Story } from "./schemas";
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

type RunInput = { videoPath: string; jobDir: string; transcript: Transcript; layout: Layout; context?: string; rules?: string[]; max: number; everySec?: number };
type RunDeps = { llm: StructuredLlm; bins?: MediaBinaries; signal?: AbortSignal; log?: (m: string) => void };

const readJson = async <T>(path: string, schema: z.ZodType<T>): Promise<T | null> => {
  const raw = await readFile(path, "utf8").catch(() => null);
  if (raw === null) return null;
  const name = path.split(/[\\/]/).pop();
  let json: unknown;
  try { json = JSON.parse(raw); } catch { throw new EngineError("INPUT_INVALID", `${name} tiene un error de escritura (¿falta una coma?): ${path}`); }
  const p = schema.safeParse(json);
  if (!p.success) throw new EngineError("INPUT_INVALID", `${name} no es válido:\n${z.prettifyError(p.error)}`);
  return p.data;
};

const newUid = (seed: unknown) => createHash("sha1").update(JSON.stringify(seed)).digest("hex").slice(0, 10);

async function openJob(a: Pick<RunInput, "videoPath" | "jobDir" | "transcript" | "everySec">, deps: RunDeps) {
  const bins = deps.bins ?? defaultBinaries();
  const probe = await probeVideo(a.videoPath, bins, deps.signal);
  const words = a.transcript.segments.flatMap((s) => s.words ?? []);
  const sheets = () => buildSheets({ videoPath: a.videoPath, jobDir: a.jobDir, durationSec: probe.durationSec, everySec: a.everySec ?? 3, bins, signal: deps.signal });
  return { bins, probe, words, sheets, log: deps.log ?? (() => {}) };
}

/** Renderiza y revisa una historia. El id sale del contenido: si no cambió nada, usa el archivo que ya estaba. */
async function renderOne(a: Pick<RunInput, "videoPath" | "jobDir" | "transcript" | "layout">, j: Awaited<ReturnType<typeof openJob>>, story: Story, signal?: AbortSignal): Promise<StoryRender> {
  const id = createHash("sha1").update(JSON.stringify([a.transcript.sourceId, story.beats, a.layout])).digest("hex").slice(0, 12);
  const out = await renderStory({ id, sourcePath: a.videoPath, beats: story.beats, words: j.words, layout: a.layout, outDir: join(a.jobDir, "historias") }, { bins: j.bins, probe: j.probe, signal });
  const { stderrTail } = await runBinary(j.bins.ffmpeg, qaArgs(out.outputPath), { timeoutMs: 5 * 60_000, signal });
  const said = toOutputTimeline(story.beats, j.words).words;
  return {
    id, story, outputPath: out.outputPath, durationSec: out.durationSec,
    transcript: said.map((w) => w.text).join(" "),
    qa: reviewClip({ durationSec: out.durationSec, ...parseQa(stderrTail), words: said.length }),
  };
}

/**
 * Editor con historia: libreta → corte → autorrevisión → render.
 * Reanudable: guarda `momentos.json` e `historias.json` en la carpeta del trabajo. Si Gil ajusta
 * `historias.json` y vuelve a correr, solo se renderiza lo que cambió y no se vuelve a pagar la API.
 */
export async function runStories(a: RunInput, deps: RunDeps): Promise<{ renders: StoryRender[]; dropped: StoryResult["dropped"]; moments: Moment[] }> {
  const j = await openJob(a, deps);
  const path = join(a.jobDir, "historias.json");
  const momentsPath = join(a.jobDir, "momentos.json");
  let dropped: StoryResult["dropped"] = [];
  let moments = await readJson(momentsPath, MomentSchema.array());
  let stories = await readJson(path, StorySchema.array());

  if (stories) j.log("↺ Historias (ya estaban en historias.json)");
  else {
    const ctx = { transcript: a.transcript, words: j.words, durationSec: j.probe.durationSec, context: a.context, rules: a.rules };
    let tokens = 0;
    const add = (u: { inputTokens: number; outputTokens: number }) => { tokens += u.inputTokens + u.outputTokens; };
    if (!moments) {
      j.log("… Viendo la grabación completa y anotando lo mejor");
      const rms = JSON.parse(await readFile(join(a.jobDir, "loudness.json"), "utf8").catch(() => "[]")) as number[];
      const m = await findMoments(deps.llm, { ...ctx, sheets: await j.sheets(), hotspots: loudHotspots(rms) }, deps.signal);
      moments = m.moments;
      add(m.usage);
      await writeFile(momentsPath, JSON.stringify(moments, null, 2), "utf8");
      j.log(`✔ ${moments.length} momentos anotados, ${moments.filter((x) => x.power >= 75).length} muy fuertes`);
    }
    j.log("… Armando las historias");
    const found = await findStories(deps.llm, { ...ctx, moments, max: a.max }, deps.signal);
    add(found.usage);
    dropped = found.dropped;
    stories = [];
    for (const [i, s] of found.stories.entries()) {
      let story: Story = StorySchema.parse(s);
      j.log(`… Revisando mi propio corte: ${story.topic}`);
      try {
        const cutSheets = await buildCutSheet({ videoPath: a.videoPath, beats: story.beats, outDir: join(a.jobDir, "revision"), name: `h${i}`, bins: j.bins, signal: deps.signal });
        const r = await reviewStory(deps.llm, { ...ctx, story, moments, cutSheets }, deps.signal);
        add(r.usage);
        story = r.story;
        if (r.changed) j.log(`  corregido: ${r.problems.join("; ")}`);
      } catch (err) {
        if (deps.signal?.aborted) throw err;
        // Sin revisión el corte sigue siendo válido: no se pierde el trabajo.
        j.log(`  sin revisión (${err instanceof Error ? err.message.slice(0, 120) : err})`);
      }
      stories.push(story);
    }
    stories = stories.map((s) => ({ ...s, uid: s.uid ?? newUid([a.transcript.sourceId, s.topic, s.beats]) }));
    await writeFile(path, JSON.stringify(stories, null, 2), "utf8");
    j.log(`✔ ${stories.length} historias (${tokens} tokens)`);
  }

  const renders: StoryRender[] = [];
  for (const story of stories.slice(0, a.max)) {
    const r = resolveBeats(story.beats, j.words, j.probe.durationSec);
    if (!r.ok) { dropped.push({ topic: story.topic, reason: r.reason }); continue; }
    j.log(`… Editando: ${story.topic}`);
    renders.push(await renderOne(a, j, { ...story, uid: story.uid ?? newUid([a.transcript.sourceId, story.topic]), beats: r.beats }, deps.signal));
  }
  if (renders.length) await writeFile(join(a.jobDir, "historias", "youtube.md"), youtubeMd(renders), "utf8");
  return { renders, dropped, moments: moments ?? [] };
}

/** Rehace UN Short con el cambio que pidió Gil y lo guarda en `historias.json`. */
export async function applyChange(
  a: Omit<RunInput, "max"> & { story: Story; note: string },
  deps: RunDeps,
): Promise<{ render: StoryRender; reply: string; moments: Moment[] }> {
  const j = await openJob(a, deps);
  const moments = (await readJson(join(a.jobDir, "momentos.json"), MomentSchema.array())) ?? [];
  j.log(`… Aplicando tu cambio: ${a.note}`);
  const { story, reply } = await editStory(deps.llm, { transcript: a.transcript, words: j.words, durationSec: j.probe.durationSec, context: a.context, rules: a.rules, story: a.story, moments, sheets: await j.sheets(), note: a.note }, deps.signal);
  const render = await renderOne(a, j, story, deps.signal);
  const path = join(a.jobDir, "historias.json");
  const all = (await readJson(path, StorySchema.array())) ?? [];
  const at = all.findIndex((s) => s.uid === story.uid);
  if (at >= 0) all[at] = story;
  else all.push(story);
  await writeFile(path, JSON.stringify(all, null, 2), "utf8");
  return { render, reply, moments };
}
