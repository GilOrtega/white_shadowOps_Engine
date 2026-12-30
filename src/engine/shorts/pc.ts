import { z } from "zod";

/**
 * El ayudante de tu PC y la app se hablan por aquí. La PC siempre es la que llama
 * (no hay que abrir puertos): avisa cómo va y recoge lo que pediste desde la app.
 */
export const RecordingSchema = z.object({
  name: z.string().min(1).max(160),
  size: z.number().min(0),
  recordedAt: z.string().max(40),
  /** nueva = sin clips; grabando = todavía crece; lista = ya tiene clips; error = falló. */
  state: z.enum(["nueva", "grabando", "lista", "error"]),
});
export type Recording = z.infer<typeof RecordingSchema>;

export const PcReportSchema = z.object({
  /** Lo que está haciendo ahorita. */
  job: z.object({ name: z.string().max(160), stage: z.string().max(120), startedAt: z.string().max(40) }).nullable(),
  recordings: z.array(RecordingSchema).max(40),
  freeGb: z.number().min(0).nullable().default(null),
  lastError: z.string().max(300).default(""),
});
export type PcReport = z.infer<typeof PcReportSchema>;
export const PcStateSchema = PcReportSchema.extend({ seenAt: z.string() });
export type PcState = z.infer<typeof PcStateSchema>;

export const PcOrdersSchema = z.object({
  /** Sacar clips solo al terminar de grabar. */
  auto: z.boolean().default(true),
  /** Grabaciones que pediste procesar desde la app. */
  run: z.array(z.string().min(1).max(160)).max(20).default([]),
  /** Hay cambios pedidos a algún video (así la PC no baja toda la biblioteca cada minuto). */
  changes: z.boolean().default(false),
});
export type PcOrders = z.infer<typeof PcOrdersSchema>;

/** La PC avisa cada minuto (o menos): con 3 minutos de silencio ya está apagada. */
export const PC_ALIVE_MS = 3 * 60_000;
export const pcOnline = (s: PcState | null, now = Date.now()) => Boolean(s) && now - Date.parse(s!.seenAt) < PC_ALIVE_MS;

export interface SeenFile { name: string; size: number; mtimeMs: number }
/** Un archivo que cambió hace menos de esto se sigue grabando (OBS escribe todo el tiempo). */
const QUIET_MS = 60_000;

export function recordingState(f: SeenFile, prevSize: number | undefined, now: number): "grabando" | "quieta" {
  return (prevSize !== undefined && f.size !== prevSize) || now - f.mtimeMs < QUIET_MS ? "grabando" : "quieta";
}

/**
 * ¿Qué sigue? Nada mientras grabas (para no trabarte el OBS). Primero lo que pediste a mano;
 * luego, en automático, lo que grabaste DESPUÉS de activar al ayudante, de lo más viejo a lo más nuevo.
 */
export function pickNext(a: { recordings: Recording[]; asked: string[]; auto: boolean; since: string }): string | null {
  if (a.recordings.some((r) => r.state === "grabando")) return null;
  const has = new Set(a.recordings.map((r) => r.name));
  const asked = a.asked.find((n) => has.has(n));
  if (asked) return asked;
  if (!a.auto) return null;
  return a.recordings.filter((r) => r.state === "nueva" && r.recordedAt >= a.since).sort((x, y) => x.recordedAt.localeCompare(y.recordedAt))[0]?.name ?? null;
}

/** Renglones del Clipper → texto corto para la app. */
export function stageFrom(line: string): string | null {
  const t = line.trim();
  const pct = /clip (\d+)\/(\d+): (\d+)%/.exec(t);
  if (pct) return `Editando clip ${pct[1]} de ${pct[2]} (${pct[3]}%)`;
  const m = /^(?:…|\.\.\.)\s*(.+)$/.exec(t);
  if (m) return m[1]!.slice(0, 120);
  if (t.startsWith("↑")) return "Subiendo a tu biblioteca";
  return null;
}
