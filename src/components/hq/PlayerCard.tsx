"use client";

import { useState } from "react";
import * as F from "@/hq/flames";
import * as L from "@/hq/logic";
import * as R from "@/hq/rpg";
import type { HqState } from "@/hq/schemas";
import { FlameIcon } from "./Flames";
import { RankBadge } from "./Hero";
import { MascotFace } from "./Mascot";

const SEGMENTS = 12;
const WEEK_LABEL = ["L", "M", "M", "J", "V", "S", "D"];

const STAT_BAR: Record<R.Stat["tone"], string> = {
  amber: "bg-amber",
  fg: "bg-fg/85",
  sky: "bg-sky",
  iris: "bg-iris",
  lime: "bg-lime",
};

/** Hoy, arriba de todo: tu Sombra como personaje — nivel, XP, rango, stats y las flamas de la semana. */
export function PlayerCard({ hq, today, dateLabel }: { hq: HqState; today: string; dateLabel: string }) {
  const p = R.player(hq, today);
  const ev = F.evolution(hq, today);
  const c = F.dayChecklist(hq, today);
  const info = L.challengeInfo(hq.profile, today);
  const streak = L.streak(hq, today);
  const pct = Math.round(c.pct * 100);
  const flame = pct >= 80;
  const mood: L.Mood = flame ? "fiesta" : pct >= 50 ? "fuego" : "listo";
  const week = ev.current?.days ?? F.challengeWeeks(hq, today).at(-1)!.days;
  const filled = Math.round((p.into / p.perLevel) * SEGMENTS);

  // Animaciones: "+N XP" cuando sube la XP de hoy y un golpe al número cuando subes de nivel.
  const [seen, setSeen] = useState({ xp: p.today, level: p.level });
  const [gain, setGain] = useState<{ n: number; key: number } | null>(null);
  const [lvlKey, setLvlKey] = useState(0);
  if (seen.xp !== p.today || seen.level !== p.level) {
    if (p.today > seen.xp) setGain((g) => ({ n: p.today - seen.xp, key: (g?.key ?? 0) + 1 }));
    if (p.level > seen.level) setLvlKey((k) => k + 1);
    setSeen({ xp: p.today, level: p.level });
  }

  const status = c.done === c.total && c.total > 0 ? "Día completo. Así se hace."
    : flame ? "Flama asegurada"
    : `Te ${c.missing === 1 ? "falta 1" : `faltan ${c.missing}`} para la flama`;

  return (
    <section aria-labelledby="hoy-h" className="flex flex-col gap-4">
      {/* contadores */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 rounded-xl border border-amber/40 bg-amber/15 px-2.5 py-1.5 text-[13px] font-bold text-amber tnum" aria-label={`Racha de ${streak} días`}>
          <FlameIcon size={15} />{streak}
        </span>
        <span className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[13px] font-bold tnum" aria-label={`${ev.total} semanas perfectas`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" /></svg>
          {ev.total}
        </span>
        <span className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[13px] font-bold tnum" aria-label={`${p.xp} XP en total`}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 0L7.4 4.6L12 6L7.4 7.4L6 12L4.6 7.4L0 6L4.6 4.6Z" className="fill-lime" /></svg>
          {p.xp.toLocaleString("es-MX")}
        </span>
      </div>

      {/* día del reto */}
      <div className="flex flex-col">
        <p className="text-[13px] font-medium text-mute">{dateLabel}</p>
        <h1 id="hoy-h" className="flex items-baseline gap-2">
          <span className="sr-only">Día {info.dayNumber} de {hq.profile.challengeDays}</span>
          <span aria-hidden="true" className="font-display text-[40px] font-black leading-none tracking-[-0.04em] md:text-[48px]">DÍA {info.dayNumber}</span>
          <span aria-hidden="true" className="text-[18px] font-semibold text-mute tnum">/ {hq.profile.challengeDays}</span>
        </h1>
      </div>

      {/* la tarjeta del personaje */}
      <div className="glass relative overflow-hidden rounded-[24px] p-4 md:p-5">
        <span aria-hidden="true" className={`pointer-events-none absolute -top-16 -right-10 h-60 w-60 rounded-full blur-3xl ${ev.form.id === "furia" ? "bg-sky/25" : ev.form.id === "bestia" ? "bg-iris/25" : ev.form.id === "base" ? "bg-lime/10" : "bg-amber/20"}`} />
        <div className="relative flex gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <p className="truncate font-display text-[20px] font-black uppercase tracking-[0.02em]">{hq.profile.name}</p>
            <div className="relative flex items-start gap-1.5" aria-label={`Nivel ${p.level}`}>
              <span aria-hidden="true" className="mt-2 font-display text-[20px] font-black text-sky">LV</span>
              <span key={lvlKey} aria-hidden="true" className={`font-display text-[72px] font-black leading-[0.85] tracking-[-0.04em] tnum [text-shadow:4px_4px_0_rgb(255_255_255/0.12)] ${lvlKey ? "wso-lvl" : ""}`}>{p.level}</span>
              {gain && <span key={gain.key} aria-hidden="true" className="wso-xp absolute left-24 top-0 rounded-md bg-lime px-1.5 py-0.5 text-[12px] font-bold text-ink">+{gain.n} XP</span>}
            </div>
            <div role="progressbar" aria-label={`XP para el nivel ${p.level + 1}`} aria-valuemin={0} aria-valuemax={p.perLevel} aria-valuenow={p.into} className="flex gap-[3px]">
              {Array.from({ length: SEGMENTS }, (_, i) => (
                <span key={i} className={`h-2.5 flex-1 rounded-[3px] transition-colors duration-500 ${i < filled ? "bg-lime shadow-[0_0_8px_rgb(198_244_50/0.45)]" : "bg-white/[0.08]"}`} />
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] text-mute tnum">{p.toNext} XP para Lv {p.level + 1}</span>
              <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold tnum ${p.today ? "bg-amber text-ink" : "bg-white/[0.06] text-mute"}`}>+{p.today} hoy</span>
            </div>
          </div>

          <div className="flex w-[112px] shrink-0 flex-col items-center gap-1.5 md:w-[132px]">
            <a href="/progreso#evolucion" aria-label={`Tu Sombra: ${ev.form.name}. Ver evolución`}>
              <MascotFace mood={mood} size={104} form={ev.form.id} charge={ev.charge} />
            </a>
            <span className="flex max-w-full items-center gap-1 rounded-full border border-white/15 bg-black/30 py-0.5 pl-0.5 pr-2.5" title={`Siguiente rango: ${p.rank.nextName}`}>
              <RankBadge tier={p.rank.tier} prestige={p.rank.prestige} size={22} />
              <span className="truncate text-[11px] font-bold uppercase tracking-[0.06em]">{p.rank.name}{p.rank.prestige ? ` P${p.rank.prestige}` : ""}</span>
            </span>
          </div>
        </div>

        <dl className="relative mt-4 grid grid-cols-5 gap-2.5" aria-label={`Tus stats de los últimos ${R.STAT_WINDOW} días`}>
          {p.stats.map((s) => (
            <div key={s.key} className="flex min-w-0 flex-col gap-1.5" title={s.label}>
              <div className="flex items-baseline gap-1">
                <dt className="text-[10px] font-bold tracking-[0.06em] text-mute"><abbr title={s.label} className="no-underline">{s.key}</abbr></dt>
                <dd className="text-[13px] font-bold tnum">{s.value}</dd>
              </div>
              <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                <span className={`block h-full rounded-full ${STAT_BAR[s.tone]} transition-[width] duration-700`} style={{ width: `${s.value * 10}%` }} />
              </span>
            </div>
          ))}
        </dl>

        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-3.5">
          <p className="text-[14px] font-semibold" role="status">{status}</p>
          <ol aria-label="Flamas de esta semana" className="flex gap-1">
            {week.map((d) => (
              <li key={d.date} aria-label={`${L.WEEKDAYS[L.weekdayIndex(d.date)]}: ${d.future ? "pendiente" : d.flame === "none" ? (d.today ? "hoy, sin flama todavía" : "sin flama") : "flama"}`}
                className={`flex h-8 w-8 items-center justify-center rounded-lg text-[10px] font-semibold ${d.today ? "ring-2 ring-lime/70" : ""} ${d.flame !== "none" ? "bg-amber/15" : "bg-white/[0.05]"}`}>
                {d.flame !== "none" ? <FlameIcon size={16} kind={d.flame} /> : <span className={d.future ? "text-mute/50" : "text-mute"}>{WEEK_LABEL[L.weekdayIndex(d.date)]}</span>}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
