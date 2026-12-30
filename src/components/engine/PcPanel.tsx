"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { pcOnline, type PcOrders, type PcState, type Recording } from "@/engine/shorts/pc";
import { btn } from "../hq/ui";

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("es-MX", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};
const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

/** Tu PC desde la app: qué está haciendo, qué grabaciones tiene y cuáles faltan por editar. */
export function PcPanel({ api, onFinished }: { api: Api; onFinished: () => void }) {
  const [data, setData] = useState<{ state: PcState | null; orders: PcOrders; at: number } | null>(null);
  const [err, setErr] = useState("");
  const [all, setAll] = useState(false);
  const wasBusy = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ state: PcState | null; orders: PcOrders }>("/api/engine/pc");
      setData({ ...r, at: Date.now() });
      setErr("");
      const busy = Boolean(r.state?.job);
      if (wasBusy.current && !busy) onFinished();
      wasBusy.current = busy;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No pude ver tu PC.");
    }
  }, [api, onFinished]);

  useEffect(() => {
    const go = () => { if (document.visibilityState === "visible") void load(); };
    const first = setTimeout(go, 0);
    const t = setInterval(go, 20_000);
    document.addEventListener("visibilitychange", go);
    return () => { clearTimeout(first); clearInterval(t); document.removeEventListener("visibilitychange", go); };
  }, [load]);

  const order = async (body: { auto?: boolean; run?: string }) => {
    try {
      const r = await api<{ orders: PcOrders }>("/api/engine/pc", { method: "PATCH", body: JSON.stringify(body) });
      // Se conserva lo pedido en pantalla aunque la PC ya se lo haya llevado.
      setData((d) => d && { ...d, orders: r.orders });
      if (body.run) setSent((s) => [...s, body.run!]);
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo mandar.");
    }
  };
  const [sent, setSent] = useState<string[]>([]);

  if (!data) return err ? <p role="status" className="text-[14px] text-amber">{err}</p> : null;
  const { state, orders } = data;
  if (!state) {
    return (
      <section aria-label="Tu PC" className="glass rounded-[22px] p-5">
        <p className="font-display text-[17px] font-semibold">Conecta tu PC</p>
        <p className="mt-1 text-[14px] text-mute">Abre una sola vez ACTIVAR-WHITESHADOW, en Videos → WhiteShadow. Después todo se maneja desde aquí.</p>
      </section>
    );
  }
  const online = pcOnline(state, data.at);
  const live = state.recordings.some((r) => r.state === "grabando");
  const status = !online ? `Apagada o sin internet. Última vez: ${when(state.seenAt)}`
    : state.job ? state.job.stage
    : live ? "Estás grabando. Empiezo cuando pares."
    : orders.auto ? "Lista. Al terminar de grabar, saco los clips." : "Lista. Tú eliges qué grabación editar.";
  const pending = state.recordings.filter((r) => r.state !== "lista");
  const rows = all ? state.recordings : pending.slice(0, 3);

  return (
    <section aria-label="Tu PC" className="glass flex flex-col gap-4 rounded-[22px] p-5">
      <div className="flex items-start gap-3">
        <span aria-hidden className={`mt-2 size-2.5 shrink-0 rounded-full ${!online ? "bg-white/25" : state.job ? "animate-pulse bg-iris motion-reduce:animate-none" : "bg-mint"}`} />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[17px] font-semibold">{online && state.job ? "Tu PC está editando" : "Tu PC"}</h2>
          <p role="status" className="text-[14px] text-mute">{status}</p>
          {online && state.job && <p className="truncate text-[13px] text-mute">{state.job.name}</p>}
        </div>
        <button type="button" role="switch" aria-checked={orders.auto} onClick={() => void order({ auto: !orders.auto })} className={`${btn.chip} shrink-0 ${orders.auto ? "!border-iris/50 !bg-iris/20 !text-fg" : ""}`}>
          Automático: {orders.auto ? "sí" : "no"}
        </button>
      </div>
      {state.lastError && <p className="text-[14px] text-amber">Lo último falló: {state.lastError}</p>}
      {state.freeGb !== null && state.freeGb < 20 && <p className="text-[14px] text-amber">Quedan {state.freeGb} GB libres en tu PC. Haz espacio antes de grabar largo.</p>}
      {err && <p role="status" className="text-[14px] text-amber">{err}</p>}
      {rows.length > 0 && (
        <ul className="flex flex-col divide-y divide-white/[0.07]">
          {rows.map((r) => <Row key={r.name} r={r} busy={online && state.job?.name === r.name} queued={orders.run.includes(r.name) || (sent.includes(r.name) && r.state !== "lista" && r.state !== "error")} onRun={() => void order({ run: r.name })} />)}
        </ul>
      )}
      {state.recordings.length > rows.length || all ? (
        <button type="button" className={`${btn.chip} self-start`} onClick={() => setAll(!all)}>{all ? "Ver menos" : `Ver todas las grabaciones (${state.recordings.length})`}</button>
      ) : null}
    </section>
  );
}

function Row({ r, busy, queued, onRun }: { r: Recording; busy: boolean; queued: boolean; onRun: () => void }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] first-letter:uppercase">{when(r.recordedAt)}</p>
        <p className="text-[13px] text-mute">{size(r.size)}{r.state === "error" ? " · falló" : r.state === "lista" ? " · con clips" : ""}</p>
      </div>
      {busy ? <span className="text-[13px] text-mute">Editando</span>
        : r.state === "grabando" ? <span className="text-[13px] text-mute">Grabando</span>
        : queued ? <span className="text-[13px] text-mute">En fila</span>
        : <button type="button" className={`${btn.chip} shrink-0`} onClick={onRun} aria-label={`Sacar clips de la grabación del ${when(r.recordedAt)}`}>{r.state === "nueva" ? "Sacar clips" : "Otra vez"}</button>}
    </li>
  );
}
