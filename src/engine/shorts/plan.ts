import { z } from "zod";
import type { Word } from "../schemas/transcript";
import { TopicSchema, YoutubePackSchema, type Topic } from "../story/schemas";

/**
 * Motor de Shorts, fase 1: "clips del día".
 * Subes 1–6 clips del celular → se transcriben (Whisper), se ponen en vertical 1080×1920,
 * se juntan en orden y se queman subtítulos + gancho + "DÍA X DE 60".
 * Aquí solo vive lo puro (esquemas y argumentos de ffmpeg); el trabajo pesado corre en GitHub Actions.
 */

export const MAX_CLIPS = 6;
export const MAX_CLIP_BYTES = 300 * 1024 * 1024;
export const OUT = { width: 1080, height: 1920, fps: 30 } as const;

export const ShortClipSchema = z.object({
  url: z.string().url().max(600),
  pathname: z.string().min(1).max(300),
  name: z.string().max(120).default("clip"),
  size: z.number().int().min(0).max(MAX_CLIP_BYTES).default(0),
});
export type ShortClip = z.infer<typeof ShortClipSchema>;

export const ShortStatusSchema = z.enum(["queued", "rendering", "ready", "error", "approved", "published", "discarded"]);
export type ShortStatus = z.infer<typeof ShortStatusSchema>;

export const QaSchema = z.object({
  level: z.enum(["pass", "warn", "fail"]),
  notes: z.array(z.string().max(80)).max(8).default([]),
});
export type Qa = z.infer<typeof QaSchema>;

export const ChannelSchema = z.enum(["notgil", "gil"]);
export type Channel = z.infer<typeof ChannelSchema>;
export const CHANNEL_LABEL: Record<Channel, string> = { notgil: "NotGilOrtega", gil: "GilOrtega" };
export const TOPIC_LABEL: Record<Topic, string> = {
  robos: "Robos", carros: "Carros", persecuciones: "Persecuciones", fails: "Fails", misiones: "Misiones", tips: "Tips", reto: "Reto", tech: "Tech e IA", otro: "Otros",
};

const MissedSchema = z.object({ at: z.number().min(0), what: z.string().max(160), power: z.number().min(0).max(100) });

/** Lo que solo traen los videos del Clipper: de qué sesión salió, tema, canal y lo que va en YouTube. */
const libraryFields = {
  /** Grabación de donde salió. `uid` identifica el video dentro de esa grabación aunque se reedite. */
  session: z.object({ id: z.string().min(1).max(60), uid: z.string().min(1).max(40), recordedAt: z.string().max(40), title: z.string().max(100).default("") }).nullable().default(null),
  kind: z.enum(["historia", "clip"]).default("clip"),
  topic: TopicSchema.default("otro"),
  channel: ChannelSchema.default("notgil"),
  score: z.number().min(0).max(100).default(0),
  youtube: YoutubePackSchema.nullable().default(null),
  steps: z.array(z.object({ at: z.number().min(0), label: z.string().max(40) })).max(12).default([]),
  /** Momentos buenos que el editor dejó fuera: se pueden pedir con un toque. */
  missed: z.array(MissedSchema).max(8).default([]),
};

export const ChangeSchema = z.object({
  note: z.string().trim().min(3).max(400),
  status: z.enum(["pending", "working", "done", "failed"]),
  at: z.string(),
  reply: z.string().max(300).default(""),
});

/** Reglas de edición de Gil: se aplican a todos los videos nuevos. */
export const StyleRuleSchema = z.object({ id: z.string().max(24), text: z.string().trim().min(3).max(240) });
export const StyleRulesSchema = z.array(StyleRuleSchema).max(30);
export type StyleRule = z.infer<typeof StyleRuleSchema>;

export const ShortJobSchema = z.object({
  ...libraryFields,
  change: ChangeSchema.nullable().default(null),
  publishedUrl: z.string().max(300).default(""),
  id: z.string().regex(/^[a-z0-9]{6,24}$/),
  createdAt: z.string(),
  updatedAt: z.string(),
  status: ShortStatusSchema,
  /** "dia" = clips del celular editados en GitHub Actions; "stream" = cortado de tu stream en tu PC. */
  source: z.enum(["dia", "stream"]).default("dia"),
  /** Los de stream ya llegan editados: no traen clips originales. */
  clips: z.array(ShortClipSchema).max(MAX_CLIPS),
  /** Revisión automática (solo los de stream). */
  qa: QaSchema.nullable().default(null),
  hook: z.string().trim().max(80).default(""),
  badge: z.string().trim().max(30).default(""),
  /** Fase del trabajo mientras se edita (para mostrar avance). */
  stage: z.string().max(60).default(""),
  result: z.object({ url: z.string().url().max(600), pathname: z.string().max(300), durationSec: z.number().min(0).max(600) }).nullable().default(null),
  transcript: z.string().max(4000).default(""),
  error: z.string().max(300).default(""),
});
export type ShortJob = z.infer<typeof ShortJobSchema>;
/** Un Short del celular no trae datos de biblioteca. */
export const LIBRARY_DEFAULTS = { ...z.object(libraryFields).parse({}), channel: "gil" as const, topic: "reto" as const, change: null, publishedUrl: "" };

/** Lo que manda la app para crear un Short. */
export const NewShortSchema = z.object({
  clips: z.array(ShortClipSchema).min(1).max(MAX_CLIPS),
  hook: z.string().trim().max(80).default(""),
  badge: z.string().trim().max(30).default(""),
});

/** Lo que manda el Clipper de tu PC para registrar un clip ya editado. */
export const StreamClipSchema = z.object({
  ...libraryFields,
  /** Solo al reeditar: qué cambió. */
  reply: z.string().max(300).default(""),
  result: z.object({ url: z.string().url().max(600), pathname: z.string().min(1).max(300), durationSec: z.number().min(0).max(600) }),
  hook: z.string().trim().max(80).default(""),
  transcript: z.string().max(4000).default(""),
  qa: QaSchema,
});

export const newJobId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 24);

export const STATUS_LABEL: Record<ShortStatus, string> = {
  queued: "En cola",
  rendering: "Editando",
  ready: "Listo para revisar",
  error: "Falló",
  approved: "Aprobado",
  published: "Publicado",
  discarded: "Descartado",
};

/** ¿Sigue trabajando? (la app consulta cada pocos segundos mientras haya alguno así). */
export const isActive = (s: ShortStatus) => s === "queued" || s === "rendering";

/**
 * Pone un clip en vertical 1080×1920 a 30 fps:
 * si ya es vertical se recorta al centro; si es horizontal, va completo encima de un fondo desenfocado.
 * Si el clip no trae audio, se le pone silencio para que el concat no falle.
 */
export function normalizeArgs(input: string, output: string, opts: { hasAudio: boolean; vertical: boolean }): string[] {
  const { width: W, height: H, fps } = OUT;
  const video = opts.vertical
    ? `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p[v]`
    : `[0:v]split=2[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:4[bg];[b]scale=${W}:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=${fps},format=yuv420p[v]`;
  const audioIn = opts.hasAudio ? [] : ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000"];
  const audioMap = opts.hasAudio ? "0:a:0" : "1:a:0";
  return [
    "-y", "-hide_banner", "-loglevel", "error",
    "-i", input, ...audioIn,
    "-filter_complex", video,
    "-map", "[v]", "-map", audioMap,
    ...(opts.hasAudio ? [] : ["-shortest"]),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart",
    output,
  ];
}

/** Lista para el concat demuxer (escapa comillas simples). */
export const concatList = (files: string[]) => files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n") + "\n";

/** Junta los clips normalizados, quema subtítulos y normaliza el volumen. */
export function finalArgs(listFile: string, assFile: string | null, output: string): string[] {
  const vf = assFile ? ["-vf", `ass=${assFile.replace(/\\/g, "/").replace(/:/g, "\\:")}`] : [];
  return [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "concat", "-safe", "0", "-i", listFile,
    ...vf,
    "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
    "-c:a", "aac", "-b:a", "160k",
    "-movflags", "+faststart",
    output,
  ];
}

/** Junta las palabras de cada clip en una sola línea de tiempo (cada clip empieza donde terminó el anterior). */
export function mergeWords(parts: { words: Word[]; durationSec: number }[]): { words: Word[]; durationSec: number } {
  const out: Word[] = [];
  let t = 0;
  for (const p of parts) {
    for (const w of p.words) {
      if (w.start >= p.durationSec) continue;
      out.push({ text: w.text, start: t + w.start, end: t + Math.min(w.end, p.durationSec) });
    }
    t += p.durationSec;
  }
  return { words: out, durationSec: t };
}

/** "DÍA 3 DE 60" para el día del reto (vacío fuera del reto). */
export function badgeFor(dayNumber: number, total: number) {
  return dayNumber >= 1 && dayNumber <= total ? `DÍA ${dayNumber} DE ${total}` : "";
}

export interface LibrarySession { id: string; title: string; recordedAt: string; jobs: ShortJob[] }

/** Agrupa por grabación, de la más nueva a la más vieja. Dentro, primero las historias y luego por puntaje. */
export function groupSessions(jobs: ShortJob[]): LibrarySession[] {
  const map = new Map<string, LibrarySession>();
  for (const j of jobs) {
    const id = j.session?.id ?? `dia-${j.createdAt.slice(0, 10)}`;
    const s = map.get(id) ?? { id, title: "", recordedAt: j.session?.recordedAt || j.createdAt, jobs: [] };
    s.jobs.push(j);
    map.set(id, s);
  }
  const out = [...map.values()];
  for (const s of out) {
    s.jobs.sort((a, b) => Number(b.kind === "historia") - Number(a.kind === "historia") || b.score - a.score);
    s.title = s.jobs.find((j) => j.session?.title)?.session?.title || s.jobs[0]?.hook || "Clips del celular";
  }
  return out.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

/** El mejor video que todavía no publicas. Uno con cambio pendiente no cuenta: aún no está como lo quieres. */
export function nextToPublish(jobs: ShortJob[]): ShortJob | null {
  const ok = jobs.filter((j) => (j.status === "approved" || j.status === "ready") && j.qa?.level !== "fail" && (!j.change || j.change.status === "done"));
  return ok.sort((a, b) => Number(b.status === "approved") - Number(a.status === "approved") || b.score - a.score)[0] ?? null;
}
