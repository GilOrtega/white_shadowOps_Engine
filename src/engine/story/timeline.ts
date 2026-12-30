import type { Word } from "../schemas/transcript";
import type { Beat } from "./schemas";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Si el corte cae a media palabra, lo mueve al borde de esa palabra (máx. `maxShift` s). */
export function snapToWords(t: number, words: Word[], edge: "start" | "end", maxShift = 0.8): number {
  const w = words.find((x) => x.start < t && x.end > t);
  if (!w) return t;
  const to = edge === "start" ? w.start : w.end;
  return Math.abs(to - t) <= maxShift ? to : t;
}

export type TimelineProblem = "fuera_del_video" | "muy_corta" | "muy_larga" | "desordenada";

/** Limpia los tramos: dentro del video, sin cortar palabras, en orden y con duración de Short. */
export function resolveBeats(
  beats: Beat[],
  words: Word[],
  durationSec: number,
  limits: { min?: number; max?: number } = {},
): { ok: true; beats: Beat[]; totalSec: number } | { ok: false; reason: TimelineProblem } {
  const min = limits.min ?? 15;
  const max = limits.max ?? 58;
  if (beats.some((b) => b.start >= durationSec)) return { ok: false, reason: "fuera_del_video" };
  // El primero es el gancho: puede adelantar algo del final. Del segundo en adelante, cronológico.
  for (let i = 2; i < beats.length; i++) if (beats[i]!.start < beats[i - 1]!.start) return { ok: false, reason: "desordenada" };

  const out: Beat[] = [];
  for (const [i, b] of beats.entries()) {
    let start = Math.max(0, snapToWords(b.start, words, "start"));
    const end = Math.min(durationSec, snapToWords(b.end, words, "end"));
    // Dos pasos seguidos que se enciman repetirían imagen (el gancho sí se puede repetir).
    if (i >= 2) start = Math.max(start, out.at(-1)!.end);
    if (end - start >= 0.8) out.push({ ...b, start: round2(start), end: round2(end) });
    else if (i === 0) return { ok: false, reason: "muy_corta" };
  }
  const totalSec = round2(out.reduce((n, b) => n + b.end - b.start, 0));
  if (out.length < 2 || totalSec < min) return { ok: false, reason: "muy_corta" };
  if (totalSec > max) return { ok: false, reason: "muy_larga" };
  return { ok: true, beats: out, totalSec };
}

/** Pasa palabras y textos del tiempo de la grabación al tiempo del Short ya unido. */
export function toOutputTimeline(beats: Beat[], words: Word[]) {
  const outWords: Word[] = [];
  const labels: { text: string; start: number; end: number }[] = [];
  const cuts: number[] = [];
  let at = 0;
  for (const b of beats) {
    if (at > 0) cuts.push(at);
    const len = b.end - b.start;
    for (const w of words) {
      if (w.end <= b.start || w.start >= b.end) continue;
      outWords.push({ ...w, start: at + Math.max(0, w.start - b.start), end: at + Math.min(len, w.end - b.start) });
    }
    if (b.label.trim()) labels.push({ text: b.label.trim(), start: at, end: at + Math.min(len, 4) });
    at += len;
  }
  return { words: outWords, labels, cuts, totalSec: at };
}
