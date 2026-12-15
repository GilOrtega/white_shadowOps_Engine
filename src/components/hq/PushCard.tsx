"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { disablePush, enablePush, pushStatus, pushSupport, testPush, type PushStatus, type PushSupport } from "@/hq/push-client";
import type { HqState } from "@/hq/schemas";
import { useUiPrefs } from "@/hq/ui-prefs";
import { useToday } from "@/hq/useToday";
import { btn, Card, H2 } from "./ui";

const noop = () => () => {};

/** Ajustes → avisos push de "Rapo a la 0". */
export function PushCard({ hq }: { hq: HqState }) {
  const { push } = useUiPrefs();
  const today = useToday();
  const support = useSyncExternalStore<PushSupport | null>(noop, pushSupport, () => null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [status, setStatus] = useState<(PushStatus & { now: number }) | null>(null);
  const refresh = useCallback(() => { void pushStatus(hq).then((st) => setStatus(st && { ...st, now: Date.now() })); }, [hq]);
  useEffect(() => {
    if (!push) return;
    const id = window.setTimeout(refresh, 1500); // deja que la app renueve la suscripción primero
    return () => window.clearTimeout(id);
  }, [push, refresh]);

  async function run(f: () => Promise<{ ok: true } | { ok: false; message: string }>, okText: string) {
    setBusy(true);
    setMsg(null);
    const r = await f();
    setBusy(false);
    refresh();
    setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: r.message });
  }

  return (
    <Card aria-labelledby="push-h" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <H2 id="push-h">💈 Avisos del reto</H2>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${push ? "bg-accent/15 text-accent" : "bg-white/[0.06] text-mute"}`}>{push ? "Activos" : "Apagados"}</span>
      </div>
      <p className="text-sm text-fg/85">
        Tus hábitos a su hora (creatina, agua…), la idea del día de Sombra en la mañana, y si a las <b>2 pm</b> no has registrado comidas o a las <b>8–9 pm</b> te falta algo, un aviso de “Rapo a la 0”. Aunque la app esté cerrada. Si ya cumpliste, no te molesta.
      </p>
      <p className="text-xs text-mute">Al servidor solo va un resumen del día (qué misiones faltan), nunca tus comidas ni tu peso.</p>
      {push && status && <StatusRow status={status} />}
      {support === "ios-instalar" && (
        <p className="rounded-xl bg-amber/10 px-3 py-2 text-sm text-amber">En iPhone: toca Compartir → <b>Agregar a inicio</b>, abre WhiteShadow desde ese ícono y actívalos ahí.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {!push ? (
          <button type="button" className={btn.primary} disabled={busy || !today || support === "no-soporta"} onClick={() => today && void run(() => enablePush(hq, today), "Listo. Te aviso si el día va en peligro.")}>
            {busy ? "Activando…" : "Activar avisos"}
          </button>
        ) : (
          <>
            <button type="button" className={btn.ghost} disabled={busy} onClick={() => void run(() => testPush(hq), "Aviso de prueba enviado.")}>Mandar prueba</button>
            <button type="button" className={btn.chip} disabled={busy} onClick={() => void run(() => disablePush(hq), "Avisos apagados en este dispositivo.")}>Apagar</button>
          </>
        )}
      </div>
      {msg && <p role="status" className={`text-sm ${msg.ok ? "text-accent" : "text-amber"}`}>{msg.text}</p>}
      <details className="text-xs text-mute">
        <summary className="cursor-pointer">Configuración del servidor (una sola vez)</summary>
        <ol className="mt-2 flex list-inside list-decimal flex-col gap-1">
          <li>Corre <code className="text-accent">npm run push:keys</code> y pega las variables en Vercel.</li>
          <li>Vercel → Storage → <b>Upstash Redis</b> (gratis) y conéctalo al proyecto.</li>
          <li>Vuelve a desplegar. Rapo e idea del día salen con los crons diarios de Vercel.</li>
          <li>Recordatorios a la hora exacta (creatina, gym…): en GitHub → Settings → Secrets and variables → Actions, crea el secreto <code className="text-accent">CRON_SECRET</code> con el mismo valor que en Vercel. El workflow <code>push-tick</code> le pega al reloj cada 15 min.</li>
        </ol>
      </details>
    </Card>
  );
}

function ago(iso: string, now: number) {
  const min = Math.round((now - new Date(iso).getTime()) / 60000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
}

/** Lo que de verdad pasa en el servidor: si tiene este celular y si el reloj de avisos está corriendo. */
function StatusRow({ status }: { status: PushStatus & { now: number } }) {
  const stale = !status.lastTick || status.now - new Date(status.lastTick).getTime() > 45 * 60 * 1000;
  const rows: { ok: boolean; text: string }[] = [
    status.thisDevice
      ? { ok: true, text: "Este celular está registrado en el servidor." }
      : { ok: false, text: status.subscribed ? "El servidor tiene otro dispositivo. Dale Apagar y Activar avisos aquí." : "El servidor no tiene tu celular. Dale Apagar y luego Activar avisos." },
    stale
      ? { ok: false, text: status.lastTick ? `El reloj de avisos corrió ${ago(status.lastTick, status.now)}: los recordatorios a su hora no van a llegar.` : "El reloj de avisos no ha corrido todavía." }
      : { ok: true, text: `Reloj de avisos activo (última vuelta ${ago(status.lastTick!, status.now)}).` },
  ];
  return (
    <ul className="flex flex-col gap-1 rounded-xl bg-black/25 px-3 py-2 text-[13px]">
      {rows.map((r) => (
        <li key={r.text} className="flex gap-2"><span aria-hidden="true">{r.ok ? "🟢" : "🟠"}</span><span className={r.ok ? "text-fg/85" : "text-amber"}>{r.text}</span></li>
      ))}
    </ul>
  );
}
