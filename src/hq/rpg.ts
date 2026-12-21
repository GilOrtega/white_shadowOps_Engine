import * as F from "./flames";
import { isDone, isDue } from "./habits";
import * as L from "./logic";
import type { HqState } from "./schemas";

/**
 * Tarjeta de personaje (estilo RPG) de la pantalla Hoy: nivel, XP de hoy y 5 stats.
 * Todo sale de lo que ya registras; nada se guarda aparte.
 */

export type StatKey = "DIS" | "STR" | "CON" | "FOC" | "CRE";
export interface Stat { key: StatKey; label: string; value: number; tone: "amber" | "fg" | "sky" | "iris" | "lime" }

/** Ventana de las stats: los últimos 7 días del reto (incluye hoy). */
export const STAT_WINDOW = 7;

const score = (num: number, den: number) => (den > 0 ? Math.max(0, Math.min(10, Math.round((num / den) * 10))) : 0);

export function stats(s: HqState, today: string): Stat[] {
  const days = Array.from({ length: STAT_WINDOW }, (_, i) => L.addDays(today, -i)).filter((d) => d >= s.profile.startDate);

  const flames = days.filter((d) => F.flameOf(s, d) !== "none").length;

  const gym = days.filter((d) => L.trainingFor(s.plan, d, s.profile.startDate).kind === "gym");
  const gymDone = gym.filter((d) => L.dayOf(s, d).trainingDone).length;

  const planDays = days.filter((d) => d >= F.PLAN_FROM);
  const planDone = planDays.reduce((n, d) => n + (L.dayOf(s, d).planDone ?? []).length, 0);

  let habitDue = 0, habitDone = 0;
  for (const d of days) for (const h of s.habits) {
    if (!isDue(h, d)) continue;
    habitDue++;
    if (isDone(s, h, d)) habitDone++;
  }

  const contentDays = days.filter((d) => L.isContentDay(s.plan, d));
  const clipBase = contentDays.length ? contentDays : days;
  const clips = clipBase.filter((d) => L.dayOf(s, d).clipDone).length;

  return [
    { key: "DIS", label: "Disciplina: días con flama", value: score(flames, days.length), tone: "amber" },
    { key: "STR", label: "Fuerza: días de gym cumplidos", value: score(gymDone, gym.length), tone: "fg" },
    { key: "CON", label: "Constancia: plan de tu nutrióloga", value: score(planDone, planDays.length * F.PLAN_CHECKS.length), tone: "sky" },
    { key: "FOC", label: "Enfoque: hábitos cumplidos", value: score(habitDone, habitDue), tone: "iris" },
    { key: "CRE", label: "Creador: clips grabados", value: score(clips, clipBase.length), tone: "lime" },
  ];
}

/** XP que vale cada renglón de la lista (null = se cumple solo y cuenta para el bono del día). */
export function itemXp(it: F.ChecklistItem): number | null {
  if (it.auto) return null;
  if (it.id === "m:train") return L.XP.train;
  if (it.id === "m:clip") return L.XP.clip;
  if (it.id.startsWith("h:")) return L.XP.habit;
  if (it.id.startsWith("n:")) return L.XP.plan;
  if (it.id.startsWith("t:")) return L.XP.todo;
  return null;
}

export function player(s: HqState, today: string) {
  const p = L.progress(s);
  const rank = L.rankInfo(p.xp);
  return {
    level: p.level,
    xp: p.xp,
    into: p.intoLevel,
    perLevel: p.perLevel,
    toNext: p.perLevel - p.intoLevel,
    today: L.xpOn(s, today),
    rank,
    stats: stats(s, today),
  };
}
