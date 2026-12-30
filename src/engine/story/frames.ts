import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runBinary, type MediaBinaries } from "../media/ffmpeg";
import { assTime } from "../media/subtitles";

export const SHEET = { cols: 5, rows: 6, cellW: 320, cellH: 180 } as const;

export interface FrameSheet {
  file: string;
  startSec: number;
  endSec: number;
}

/** Hora impresa en cada cuadro (segundos), para que Claude cite tiempos que SÍ está viendo. */
export function stampAss(durationSec: number, everySec: number): string {
  const ev: string[] = [];
  for (let t = 0; t < durationSec; t += everySec) ev.push(`Dialogue: 0,${assTime(t)},${assTime(t + everySec)},T,,0,0,0,,${t}`);
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${SHEET.cellW}`, `PlayResY: ${SHEET.cellH}`, "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: T,Arial,28,&H0000FFFF,&H0000FFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,1,5,5,3,1", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...ev, "",
  ].join("\n");
}

/** El corte ya armado, 1 cuadro por segundo, para que el editor se revise a sí mismo. */
export async function buildCutSheet(a: { videoPath: string; beats: { start: number; end: number }[]; outDir: string; name: string; bins: MediaBinaries; signal?: AbortSignal }): Promise<{ file: string }[]> {
  await mkdir(a.outDir, { recursive: true });
  const secs = a.beats.flatMap((b) => Array.from({ length: Math.max(1, Math.round(b.end - b.start)) }, (_, k) => Math.min(b.end - 0.1, b.start + k + 0.3)));
  const ev = secs.map((t, i) => `Dialogue: 0,${assTime(i)},${assTime(i + 1)},T,,0,0,0,,${Math.floor(t)}`);
  const base = stampAss(0, 1).trimEnd();
  await writeFile(join(a.outDir, `${a.name}.ass`), `${base}\n${ev.join("\n")}\n`, "utf8");
  // Un cuadro por segundo: buscar cada uno es rápido y no decodifica toda la grabación.
  for (const [i, t] of secs.entries()) {
    await runBinary(a.bins.ffmpeg, ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-ss", t.toFixed(2), "-i", resolve(a.videoPath), "-frames:v", "1", "-vf", `scale=${SHEET.cellW}:${SHEET.cellH}`, "-q:v", "5", `${a.name}-c${String(i).padStart(3, "0")}.jpg`], { cwd: a.outDir, timeoutMs: 60_000, signal: a.signal });
  }
  await runBinary(a.bins.ffmpeg, ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-framerate", "1", "-i", `${a.name}-c%03d.jpg`, "-vf", `ass=${a.name}.ass,tile=${SHEET.cols}x${SHEET.rows}`, "-fps_mode", "vfr", "-q:v", "5", `${a.name}-hoja-%d.jpg`], { cwd: a.outDir, timeoutMs: 120_000, signal: a.signal });
  const files = (await readdir(a.outDir)).filter((f) => f.startsWith(`${a.name}-`));
  for (const f of files) if (/-c\d{3}\.jpg$/.test(f)) await rm(join(a.outDir, f), { force: true });
  return files.filter((f) => /-hoja-\d+\.jpg$/.test(f)).sort().map((f) => ({ file: join(a.outDir, f) }));
}

/** Hojas de cuadros de toda la grabación: así Claude VE lo que pasa aunque Gil no lo diga. */
export async function buildSheets(a: {
  videoPath: string; jobDir: string; durationSec: number; everySec: number; bins: MediaBinaries; signal?: AbortSignal;
}): Promise<FrameSheet[]> {
  const dir = join(a.jobDir, `cuadros-${a.everySec}s`);
  const done = join(dir, "listo.json");
  const list = async () => {
    const files = (await readdir(dir)).filter((f) => f.endsWith(".jpg")).sort();
    const span = SHEET.cols * SHEET.rows * a.everySec;
    return files.map((f, i) => ({ file: join(dir, f), startSec: i * span, endSec: Math.min(a.durationSec, (i + 1) * span) }));
  };
  try {
    await readFile(done);
    return await list();
  } catch {
    /* no estaban: se generan */
  }
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "hora.ass"), stampAss(a.durationSec, a.everySec), "utf8");
  await runBinary(
    a.bins.ffmpeg,
    [
      "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i", resolve(a.videoPath), "-an",
      "-vf", `select='gte(t,selected_n*${a.everySec})',scale=${SHEET.cellW}:${SHEET.cellH},ass=hora.ass,tile=${SHEET.cols}x${SHEET.rows}`,
      "-fps_mode", "vfr", "-q:v", "5", "hoja-%04d.jpg",
    ],
    { cwd: dir, timeoutMs: 60 * 60_000, signal: a.signal },
  );
  await writeFile(done, "{}", "utf8");
  return list();
}
