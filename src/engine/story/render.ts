import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EngineError } from "../core/errors";
import { runBinary, type MediaBinaries } from "../media/ffmpeg";
import { buildVideoFilter, even } from "../media/layout";
import { OutputSpecSchema, SubtitleStyleSchema, type Layout, type VideoProbe } from "../media/schemas";
import { buildAss } from "../media/subtitles";
import type { Word } from "../schemas/transcript";
import type { Beat } from "./schemas";
import { toOutputTimeline } from "./timeline";

const s3 = (n: number) => n.toFixed(3);

/** Acercamiento a la cara y blanco y negro, en los segundos del Short ya unido. */
export function fxFilter(beats: Beat[], w: number, topH: number | null): string {
  const spans: Record<string, string[]> = { zoom_cara: [], gris: [] };
  let at = 0;
  for (const b of beats) {
    const len = b.end - b.start;
    if (b.fx !== "ninguno") spans[b.fx]!.push(`between(t,${s3(at)},${s3(at + len)})`);
    at += len;
  }
  const parts: string[] = [];
  let cur = "lay";
  if (spans.zoom_cara!.length && topH) {
    const cw = Math.round(w / 1.4 / 2) * 2;
    const ch = Math.round(topH / 1.4 / 2) * 2;
    parts.push(`[${cur}]split[z0][z1]`, `[z1]crop=${cw}:${ch}:${Math.round((w - cw) / 2)}:${Math.round((topH - ch) / 2)},scale=${w}:${topH}:flags=lanczos,setsar=1[z2]`, `[z0][z2]overlay=0:0:enable='${spans.zoom_cara!.join("+")}'[zz]`);
    cur = "zz";
  }
  if (spans.gris!.length) {
    parts.push(`[${cur}]hue=s=0:enable='${spans.gris!.join("+")}'[gg]`);
    cur = "gg";
  }
  return [...parts, `[${cur}]format=yuv420p[v]`].join(";");
}

/** Une los tramos y luego aplica el mismo layout 9:16 de siempre. Puro: se prueba sin ffmpeg. */
export function storyFilter(beats: Beat[], layoutFilter: string, normalize: boolean, fx = ""): string {
  const audio = beats.map((b, i) => {
    const d = b.end - b.start;
    return `[${i}:a:0]afade=t=in:d=0.06,afade=t=out:st=${s3(Math.max(0, d - 0.08))}:d=0.08[a${i}]`;
  });
  const video = beats.map((_, i) => `[${i}:v:0]setpts=PTS-STARTPTS[v${i}]`);
  const pads = beats.map((_, i) => `[v${i}][a${i}]`).join("");
  return [
    ...video, ...audio,
    `${pads}concat=n=${beats.length}:v=1:a=1[src][mix]`,
    layoutFilter.replace("[0:v]", "[src]").replace(/\[v\]$/, fx ? "[lay]" : "[v]"),
    ...(fx ? [fx] : []),
    normalize ? "[mix]loudnorm=I=-14:TP=-1.5:LRA=9[a]" : "[mix]anull[a]",
  ].join(";");
}

export async function renderStory(
  job: { id: string; sourcePath: string; beats: Beat[]; words: Word[]; layout: Layout; outDir: string; force?: boolean },
  deps: { bins: MediaBinaries; probe: VideoProbe; signal?: AbortSignal; onProgress?: (r: number) => void },
): Promise<{ outputPath: string; durationSec: number; cached: boolean }> {
  if (!deps.probe.hasAudio) throw new EngineError("INPUT_INVALID", "La grabación no tiene audio");
  const dir = resolve(job.outDir);
  await mkdir(dir, { recursive: true });
  const outputPath = join(dir, `${job.id}.mp4`);
  const t = toOutputTimeline(job.beats, job.words);
  if (!job.force && (await stat(outputPath).catch(() => null))?.size) return { outputPath, durationSec: t.totalSec, cached: true };

  const output = OutputSpecSchema.parse({ fps: Math.min(60, Math.round(deps.probe.fps)) < 15 ? 30 : Math.min(60, Math.round(deps.probe.fps)) });
  const topRatio = job.layout.mode === "split" ? job.layout.topRatio : 0.14;
  const assFile = `${job.id}.ass`;
  await writeFile(join(dir, assFile), buildAss({
    words: t.words, clipStart: 0, clipEnd: t.totalSec, style: SubtitleStyleSchema.parse({}),
    width: output.width, height: output.height, labels: t.labels, cuts: t.cuts, labelTop: Math.round(output.height * topRatio) + 40,
  }), "utf8");

  const part = `${job.id}.part.mp4`;
  const input = resolve(job.sourcePath);
  const args = [
    "-hide_banner", "-nostdin", "-y",
    ...job.beats.flatMap((b) => ["-ss", s3(b.start), "-t", s3(b.end - b.start), "-i", input]),
    "-filter_complex", storyFilter(job.beats, buildVideoFilter({ layout: job.layout, probe: deps.probe, output, assFile }), output.normalizeAudio, job.beats.some((b) => b.fx !== "ninguno") ? fxFilter(job.beats, output.width, job.layout.mode === "split" ? even(output.height * topRatio) : null) : ""),
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", output.preset, "-crf", String(output.crf), "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", output.audioBitrate, "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", part,
  ];
  try {
    await runBinary(deps.bins.ffmpeg, args, { cwd: dir, signal: deps.signal, timeoutMs: 20 * 60_000, totalSec: t.totalSec, onProgress: deps.onProgress });
    await rename(join(dir, part), outputPath);
  } catch (err) {
    await rm(join(dir, part), { force: true });
    throw err;
  }
  return { outputPath, durationSec: t.totalSec, cached: false };
}
