"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CHANNEL_LABEL, groupSessions, nextToPublish, TOPIC_LABEL, type Channel, type ShortJob, type StyleRule } from "@/engine/shorts/plan";
import { TOPICS, type Topic } from "@/engine/story/schemas";
import { useHq } from "@/hq/store";
import { PcPanel } from "./PcPanel";
import { btn, Icon, input, Loading, PageTitle } from "../hq/ui";

/**
 * Biblioteca de clips: todo lo que el Clipper sacó de tus grabaciones, por sesión, tema, canal y estado.
 * Desde aquí apruebas, copias el texto para YouTube, marcas publicado o pides un cambio.
 */
type View = "ready" | "approved" | "published" | "all";
const VIEWS: { id: View; label: string }[] = [
  { id: "ready", label: "Por revisar" },
  { id: "approved", label: "Aprobados" },
  { id: "published", label: "Publicados" },
  { id: "all", label: "Todos" },
];

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
const dateLabel = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("es-MX", { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};
const titleOf = (j: ShortJob) => j.youtube?.titles[0] || j.hook || "Sin título";

export function ClipLibraryPage() {
  const hq = useHq();
  if (!hq) return <Loading />;
  return <ClipLibrary accessKey={hq.accessKey} />;
}

export function ClipLibrary({ accessKey }: { accessKey: string }) {
  const [jobs, setJobs] = useState<ShortJob[] | null>(null);
  const [rules, setRules] = useState<StyleRule[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<View>("ready");
  const [topic, setTopic] = useState<Topic | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const api = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { "x-wso-key": accessKey, "Content-Type": "application/json" } });
    const json = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!res.ok || !json) throw new Error(json?.message ?? "No se pudo conectar. Inténtalo otra vez.");
    return json;
  }, [accessKey]);

  const refresh = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([api<{ jobs: ShortJob[] }>("/api/engine/jobs"), api<{ rules: StyleRule[] }>("/api/engine/style")]);
      setJobs(a.jobs.filter((j) => j.session));
      setRules(b.rules);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudieron cargar tus clips.");
      setJobs((prev) => prev ?? []);
    }
  }, [api]);

  useEffect(() => {
    const t = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(t);
  }, [refresh]);

  const waiting = jobs?.some((j) => j.change?.status === "working") ?? false;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(t);
  }, [waiting, refresh]);

  const act = useCallback(async (id: string, body: object) => {
    const { job } = await api<{ job: ShortJob }>(`/api/engine/jobs/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    setJobs((prev) => (prev ?? []).map((j) => (j.id === id ? job : j)).filter((j) => j.status !== "discarded"));
    return job;
  }, [api]);

  const saveRules = useCallback(async (next: StyleRule[]) => {
    const r = await api<{ rules: StyleRule[] }>("/api/engine/style", { method: "PUT", body: JSON.stringify({ rules: next }) });
    setRules(r.rules);
  }, [api]);

  const list = useMemo(() => jobs ?? [], [jobs]);
  const count = (v: View) => list.filter((j) => v === "all" || j.status === v).length;
  const topics = TOPICS.filter((t) => list.some((j) => j.topic === t));
  const channels = (Object.keys(CHANNEL_LABEL) as Channel[]).filter((c) => list.some((j) => j.channel === c));
  const shown = list.filter((j) => (view === "all" || j.status === view) && (!topic || j.topic === topic) && (!channel || j.channel === channel));
  const sessions = groupSessions(shown);
  const next = nextToPublish(list);
  const open = list.find((j) => j.id === openId) ?? null;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle title="Clips" right={<button type="button" className={btn.chip} onClick={() => void refresh()}>Actualizar</button>} />
      {!accessKey && <p className="glass rounded-2xl p-4 text-[14px] text-amber">Pon tu clave de acceso en Yo → Ajustes para ver tus clips.</p>}
      {err && accessKey && <p role="status" className="glass rounded-2xl p-4 text-[14px] text-amber">{err}</p>}
      {jobs === null ? <Loading /> : (
        <>
          {accessKey && <PcPanel api={api} onFinished={refresh} />}
          {next && <NextUp job={next} onOpen={() => setOpenId(next.id)} />}
          {list.length > 0 && (
            <div className="flex flex-col gap-3">
              <div role="group" aria-label="Estado" className="glass flex w-full gap-1 overflow-x-auto rounded-2xl p-1 md:w-fit">
                {VIEWS.map((v) => (
                  <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}
                    className={`flex min-h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[14px] font-semibold ${view === v.id ? "bg-white/[0.12] text-fg" : "text-mute hover:text-fg"}`}>
                    {v.label}<span className="tnum text-[12px] opacity-70">{count(v.id)}</span>
                  </button>
                ))}
              </div>
              {(topics.length > 1 || channels.length > 1) && (
                <div role="group" aria-label="Tema y canal" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0">
                  {topics.length > 1 && topics.map((t) => <Toggle key={t} on={topic === t} onClick={() => setTopic(topic === t ? null : t)}>{TOPIC_LABEL[t]}</Toggle>)}
                  {channels.length > 1 && channels.map((c) => <Toggle key={c} on={channel === c} onClick={() => setChannel(channel === c ? null : c)}>{CHANNEL_LABEL[c]}</Toggle>)}
                </div>
              )}
            </div>
          )}
          {list.length === 0 && !err && accessKey && (
            <div className="glass rounded-[22px] p-6">
              <p className="font-display text-[19px] font-semibold">Aquí van a caer tus clips</p>
              <p className="mt-1 text-[15px] text-mute">Graba en OBS. Cuando pares la grabación, tu PC saca los clips y los ves aquí.</p>
            </div>
          )}
          {list.length > 0 && shown.length === 0 && <p className="text-[15px] text-mute">Nada por aquí con esos filtros.</p>}
          {sessions.map((s) => (
            <section key={s.id} aria-labelledby={`s-${s.id}`} className="flex flex-col gap-3">
              <div>
                <h2 id={`s-${s.id}`} className="font-display text-[20px] font-bold leading-tight tracking-[-0.02em] text-balance">{s.title}</h2>
                <p className="text-[13px] text-mute first-letter:uppercase">{dateLabel(s.recordedAt)}</p>
              </div>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {s.jobs.map((j) => <Tile key={j.id} job={j} onOpen={() => setOpenId(j.id)} />)}
              </ul>
            </section>
          ))}
          <StyleRules rules={rules} onSave={saveRules} disabled={!accessKey} />
        </>
      )}
      {open && <Detail key={open.id} job={open} onClose={() => setOpenId(null)} act={(b) => act(open.id, b)} onStyle={() => void refresh()} />}
    </div>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={on} onClick={onClick} className={`${btn.chip} ${on ? "!border-iris/50 !bg-iris/20 !text-fg" : ""}`}>{children}</button>;
}

function NextUp({ job, onOpen }: { job: ShortJob; onOpen: () => void }) {
  return (
    <section aria-label="Sube este hoy" className="glass flex items-center gap-4 rounded-[26px] p-4">
      <Poster job={job} className="h-36 w-[5.1rem] rounded-2xl" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <p className="text-[14px] font-semibold text-lime">Sube este hoy</p>
        <p className="font-display text-[19px] font-bold leading-tight tracking-[-0.015em] text-balance">{titleOf(job)}</p>
        <button type="button" className={btn.primary} onClick={onOpen}>{job.status === "approved" ? "Ver y publicar" : "Revisar"}</button>
      </div>
    </section>
  );
}

function Poster({ job, className = "" }: { job: ShortJob; className?: string }) {
  return job.result
    ? <video src={`${job.result.url}#t=1.5`} muted playsInline preload="metadata" aria-hidden="true" tabIndex={-1} className={`shrink-0 bg-black object-cover ${className}`} />
    : <span aria-hidden="true" className={`shrink-0 bg-white/[0.05] ${className}`} />;
}

const CHANGE_TEXT = { pending: "Cambio pedido", working: "Editando el cambio", done: "Ya lo cambié", failed: "No pude cambiarlo" } as const;
const CHANGE_TONE = { pending: "bg-iris text-white", working: "bg-iris text-white", done: "bg-lime text-ink", failed: "bg-amber text-ink" } as const;

function Tile({ job, onOpen }: { job: ShortJob; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="group flex w-full flex-col gap-2 text-left">
        <span className="relative block aspect-[9/14] w-full overflow-hidden rounded-2xl ring-1 ring-inset ring-white/10">
          <Poster job={job} className="h-full w-full transition-transform duration-500 group-hover:scale-[1.03]" />
          {job.change && <span className={`absolute left-2 top-2 rounded-full px-2.5 py-1 text-[12px] font-bold ${CHANGE_TONE[job.change.status]}`}>{CHANGE_TEXT[job.change.status]}</span>}
          {job.result && <span className="tnum absolute bottom-2 right-2 rounded-lg bg-black/75 px-1.5 py-0.5 text-[12px] font-semibold">{mmss(job.result.durationSec)}</span>}
        </span>
        <span className="line-clamp-2 text-[14px] font-semibold leading-snug">{titleOf(job)}</span>
        <span className="text-[13px] text-mute">{TOPIC_LABEL[job.topic]}{job.kind === "historia" ? ", historia" : ", momento"}</span>
      </button>
    </li>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" aria-label={`Copiar ${label}`} className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-semibold text-mute hover:bg-white/[0.06] hover:text-fg"
      onClick={() => void navigator.clipboard.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1600); }).catch(() => {})}>
      <Icon name={ok ? "check" : "copy"} size={16} />{ok ? "Copiado" : "Copiar"}
    </button>
  );
}

function Detail({ job, onClose, act, onStyle }: { job: ShortJob; onClose: () => void; act: (b: object) => Promise<ShortJob>; onStyle: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [note, setNote] = useState("");
  const [always, setAlways] = useState(false);
  const [url, setUrl] = useState(job.publishedUrl);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [sureDelete, setSureDelete] = useState(false);
  const yt = job.youtube;
  const desc = yt ? `${yt.description}\n\n${yt.hashtags.join(" ")}` : job.hook;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  async function run(body: object, done?: string) {
    setBusy(true);
    setMsg(null);
    try {
      await act(body);
      if (done) setMsg(done);
      return true;
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "No se pudo.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** En el celular abre el menú de compartir (YouTube, TikTok); en la compu lo descarga. */
  async function share() {
    if (!job.result) return;
    setBusy(true);
    setMsg(null);
    try {
      const file = new File([await (await fetch(job.result.url)).blob()], `${titleOf(job).replace(/[^\p{L}\p{N} ]+/gu, "").trim().slice(0, 60) || "short"}.mp4`, { type: "video/mp4" });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: titleOf(job) });
      else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(file);
        a.download = file.name;
        a.click();
        URL.revokeObjectURL(a.href);
        setMsg("Descargado. Copia el título y la descripción de aquí abajo.");
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setMsg("No se pudo abrir el video. Inténtalo otra vez.");
    } finally {
      setBusy(false);
    }
  }

  async function ask() {
    const ok = await run({ action: "change", note: note.trim(), always }, always ? "Anotado para este video y para todos los que siguen." : "Anotado. Tu PC lo cambia la próxima vez que abras 2-HACER-CLIPS.");
    if (ok) {
      setNote("");
      if (always) onStyle();
      setAlways(false);
    }
  }

  const pending = job.change?.status === "pending" || job.change?.status === "working";
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} aria-label={titleOf(job)}
      className="m-0 mt-auto max-h-[94dvh] w-full max-w-none overflow-y-auto overscroll-contain rounded-t-[28px] border border-white/10 bg-panel-solid p-0 text-fg backdrop:bg-black/70 md:m-auto md:max-w-[880px] md:rounded-[28px]">
      <div className="flex flex-col gap-6 p-5 md:grid md:grid-cols-[300px_1fr] md:gap-7 md:p-7">
        <div className="flex flex-col gap-3 md:sticky md:top-7 md:self-start">
          {job.result && <video ref={video} src={job.result.url} controls playsInline preload="metadata" className="mx-auto aspect-[9/16] w-full max-w-[250px] rounded-2xl bg-black md:max-w-none" />}
          <button type="button" className={btn.primary} disabled={busy || !job.result} onClick={() => void share()}><Icon name="upload" size={17} />Compartir o descargar</button>
          {job.status === "ready" && <button type="button" className={btn.ghost} disabled={busy} onClick={() => void run({ action: "approve" }, "Aprobado.")}><Icon name="check" size={17} />Aprobar</button>}
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-[24px] font-bold leading-tight tracking-[-0.02em] text-balance">{titleOf(job)}</h2>
              {job.session && <p className="mt-1 text-[13px] text-mute first-letter:uppercase">{dateLabel(job.session.recordedAt)}</p>}
            </div>
            <button type="button" aria-label="Cerrar" onClick={() => ref.current?.close()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/[0.07] hover:bg-white/[0.12]"><Icon name="x" size={18} /></button>
          </div>
          {msg && <p role="status" className="rounded-2xl bg-white/[0.06] px-4 py-3 text-[14px]">{msg}</p>}
          {job.qa && job.qa.notes.length > 0 && <p className="text-[14px] text-amber">Ojo: {job.qa.notes.join(", ")}.</p>}

          {job.session && (
            <section aria-labelledby="cambio" className="flex flex-col gap-3 rounded-[22px] border border-iris/25 bg-iris/[0.09] p-4">
              <h3 id="cambio" className="font-display text-[17px] font-semibold">¿Qué le cambiarías?</h3>
              {job.change && (
                <div className="text-[14px]">
                  <p className="font-semibold">{CHANGE_TEXT[job.change.status]}: <span className="font-normal">{job.change.note}</span></p>
                  {job.change.reply && <p className="mt-0.5 text-mute">{job.change.reply}</p>}
                  {job.change.status === "pending" && <button type="button" className="mt-1 min-h-10 text-[14px] font-semibold text-[#d6cfff] underline underline-offset-4" disabled={busy} onClick={() => void run({ action: "cancel-change" })}>Cancelar</button>}
                </div>
              )}
              {!pending && (
                <>
                  {job.missed.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <p className="text-[14px] text-mute">Esto quedó fuera. Tócalo para pedirlo:</p>
                      <ul className="flex flex-col gap-1.5">
                        {job.missed.map((m) => (
                          <li key={`${m.at}-${m.what}`}>
                            <button type="button" onClick={() => setNote(`Agrega el momento de ${mmss(m.at)}: ${m.what}`.slice(0, 240))} className="flex min-h-11 w-full items-center gap-3 rounded-xl bg-black/25 px-3 py-2 text-left text-[14px] hover:bg-black/40">
                              <span className="tnum shrink-0 text-mute">{mmss(m.at)}</span><span className="min-w-0 flex-1">{m.what}</span><Icon name="plus" size={16} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <label className="flex flex-col gap-1.5 text-[14px] text-mute">
                    Dilo como se lo dirías a tu editor
                    <textarea value={note} maxLength={240} rows={3} onChange={(e) => setNote(e.target.value)} placeholder="Falta cuando truena la alarma. Y deja más rato mi cara al final." className={`${input} py-2.5`} />
                  </label>
                  <label className="flex min-h-10 items-center gap-2.5 text-[14px]">
                    <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="h-5 w-5 accent-[var(--iris)]" />
                    Hazlo así siempre, en todos mis videos
                  </label>
                  <button type="button" className={`${btn.ai} self-start`} disabled={busy || note.trim().length < 3} onClick={() => void ask()}><Icon name="sparkle" size={16} />Pedir cambio</button>
                </>
              )}
            </section>
          )}

          {yt && (
            <section aria-labelledby="yt" className="flex flex-col gap-3">
              <h3 id="yt" className="font-display text-[17px] font-semibold">Para YouTube</h3>
              <ul className="overflow-hidden rounded-2xl border border-white/[0.06] bg-black/20 divide-y divide-line">
                {yt.titles.map((t) => <li key={t} className="flex items-center gap-2 py-1.5 pl-4 pr-1.5 text-[15px]"><span className="min-w-0 flex-1">{t}</span><Copy text={t} label="título" /></li>)}
                <li className="flex items-start gap-2 py-2.5 pl-4 pr-1.5 text-[14px]"><p className="min-w-0 flex-1 whitespace-pre-line leading-relaxed text-fg/85">{desc}</p><Copy text={desc} label="descripción" /></li>
              </ul>
              <p className="text-[14px] leading-relaxed text-mute"><span className="font-semibold text-fg">Miniatura:</span> {yt.thumbnail}</p>
            </section>
          )}

          <section aria-label="Organizar" className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-[13px] text-mute">Tema
              <select className={input} value={job.topic} disabled={busy} onChange={(e) => void run({ action: "organize", topic: e.target.value })}>{TOPICS.map((t) => <option key={t} value={t}>{TOPIC_LABEL[t]}</option>)}</select>
            </label>
            <label className="flex flex-col gap-1.5 text-[13px] text-mute">Canal
              <select className={input} value={job.channel} disabled={busy} onChange={(e) => void run({ action: "organize", channel: e.target.value })}>{(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select>
            </label>
          </section>

          <section aria-labelledby="pub" className="flex flex-col gap-2">
            <h3 id="pub" className="font-display text-[17px] font-semibold">{job.status === "published" ? "Publicado" : "¿Ya lo subiste?"}</h3>
            {job.status === "published" ? (
              <div className="flex flex-wrap items-center gap-3 text-[14px]">
                {/^https:\/\//.test(job.publishedUrl) && <a href={job.publishedUrl} target="_blank" rel="noreferrer" className="font-semibold text-sky underline underline-offset-4">Ver en YouTube</a>}
                <button type="button" className={btn.chip} disabled={busy} onClick={() => void run({ action: "unpublish" })}>Quitar de publicados</button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                <input className={input} type="url" inputMode="url" aria-label="Link del video (opcional)" placeholder="Pega el link (opcional)" value={url} onChange={(e) => setUrl(e.target.value)} />
                <button type="button" className={`${btn.ghost} shrink-0`} disabled={busy || !job.result} onClick={() => void run({ action: "publish", url: url.trim() }, "Marcado como publicado.")}>Marcar publicado</button>
              </div>
            )}
          </section>

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            {sureDelete ? (
              <>
                <p className="text-[14px]">Se borra de la app. El original sigue en tu PC.</p>
                <button type="button" className={`${btn.chip} !text-danger`} disabled={busy} onClick={() => void run({ action: "discard" }).then((ok) => { if (ok) onClose(); })}>Sí, borrar</button>
                <button type="button" className={btn.chip} onClick={() => setSureDelete(false)}>No</button>
              </>
            ) : <button type="button" className={`${btn.chip} text-mute`} onClick={() => setSureDelete(true)}><Icon name="trash" size={15} /><span className="ml-1.5">Descartar</span></button>}
          </div>
        </div>
      </div>
    </dialog>
  );
}

function StyleRules({ rules, onSave, disabled }: { rules: StyleRule[]; onSave: (r: StyleRule[]) => Promise<void>; disabled: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save(next: StyleRule[], clear = false) {
    setBusy(true);
    setErr(null);
    try {
      await onSave(next);
      if (clear) setText("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="estilo" className="glass flex flex-col gap-3 rounded-[22px] p-5">
      <div>
        <h2 id="estilo" className="font-display text-[19px] font-semibold tracking-[-0.015em]">Tu estilo de edición</h2>
        <p className="text-[14px] text-mute">Reglas que tu editor sigue en todos los videos nuevos.</p>
      </div>
      {rules.length > 0 && (
        <ul className="overflow-hidden rounded-2xl border border-white/[0.06] bg-black/20 divide-y divide-line">
          {rules.map((r) => (
            <li key={r.id} className="flex items-center gap-2 py-1 pl-4 pr-1 text-[15px]"><span className="min-w-0 flex-1 py-1.5">{r.text}</span>
              <button type="button" aria-label={`Quitar regla: ${r.text}`} disabled={busy} onClick={() => void save(rules.filter((x) => x.id !== r.id))} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-mute hover:bg-white/[0.06] hover:text-fg"><Icon name="x" size={16} /></button>
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) void save([...rules, { id: Date.now().toString(36), text: text.trim() }], true); }}>
        <input className={input} aria-label="Nueva regla" maxLength={240} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ej. Siempre termina con mi reacción" />
        <button type="submit" className={`${btn.ghost} shrink-0`} disabled={disabled || busy || text.trim().length < 3}>Agregar regla</button>
      </form>
      {err && <p role="status" className="text-[14px] text-amber">{err}</p>}
    </section>
  );
}
