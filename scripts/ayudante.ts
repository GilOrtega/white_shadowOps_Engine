/**
 * Ayudante de WhiteShadow: vive en tu PC, sin que abras nada.
 *   npm run ayudante -- --videos "C:\Users\tu\Videos" --out "C:\Users\tu\Videos\WhiteShadow\automaticos"
 * - Nota cuándo terminaste de grabar en OBS y saca los clips solo.
 * - Recoge lo que pides desde la app: "Sacar clips" de una grabación o cambios a un video.
 * - Avisa a la app cómo va. No trabaja mientras grabas y corre con prioridad baja.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readdir, readFile, stat, statfs, writeFile } from "node:fs/promises";
import { constants, homedir, setPriority } from "node:os";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { jobIdFor } from "../src/engine/pipeline/local";
import type { ShortJob } from "../src/engine/shorts/plan";
import { PcOrdersSchema, pickNext, recordingState, stageFrom, type PcOrders, type PcReport, type Recording } from "../src/engine/shorts/pc";

const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); signal.addEventListener("abort", () => { clearTimeout(t); ok(); }, { once: true }); });

export interface HelperOptions {
  videos: string;
  out: string;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  /** Corre el Clipper; regresa el código de salida. Se inyecta en pruebas. */
  run: (args: string[], onLine: (l: string) => void, signal: AbortSignal) => Promise<number>;
  signal: AbortSignal;
  log?: (m: string) => void;
  idleMs?: number;
  busyMs?: number;
  /** Tras este rato, si está desocupado, termina para que el arranque traiga la versión nueva. */
  maxMs?: number;
}

export async function helper(o: HelperOptions) {
  const log = o.log ?? console.log;
  await mkdir(o.out, { recursive: true });
  const memPath = join(o.out, "ayudante.json");
  type Memory = { since: string; done: string[]; failed: string[] };
  const mem: Memory = { since: new Date().toISOString(), done: [], failed: [], ...(JSON.parse(await readFile(memPath, "utf8").catch(() => "{}")) as Partial<Memory>) };
  const save = () => writeFile(memPath, JSON.stringify(mem, null, 2), "utf8");
  await save();

  const sizes = new Map<string, number>();
  let asked: string[] = [];
  let orders: PcOrders = PcOrdersSchema.parse({});
  let job: PcReport["job"] = null;
  let lastError = "";
  // Al arrancar revisa una vez: pudo quedar un cambio a medias.
  let changes = true;

  async function scan(): Promise<Recording[]> {
    const now = Date.now();
    const out: Recording[] = [];
    for (const name of (await readdir(o.videos)).filter((f) => /\.(mkv|mp4)$/i.test(f))) {
      const s = await stat(join(o.videos, name)).catch(() => null);
      if (!s?.isFile() || s.size < 1_000_000) continue;
      const live = recordingState({ name, size: s.size, mtimeMs: s.mtimeMs }, sizes.get(name), now) === "grabando";
      sizes.set(name, s.size);
      const ready = mem.done.includes(name) || Boolean(await stat(join(o.out, jobIdFor(name), "listos.json")).catch(() => null));
      out.push({ name: name.slice(0, 160), size: s.size, recordedAt: new Date(s.mtimeMs).toISOString(), state: live ? "grabando" : ready ? "lista" : mem.failed.includes(name) ? "error" : "nueva" });
    }
    return out.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, 40);
  }

  async function report(recordings: Recording[]) {
    const free = await statfs(o.videos).then((f) => Math.round((f.bavail * f.bsize) / 1e8) / 10).catch(() => null);
    try {
      const r = await o.api<{ orders: unknown }>("/api/engine/pc", { method: "POST", body: JSON.stringify({ job, recordings, freeGb: free, lastError: lastError.slice(0, 300) } satisfies PcReport) });
      orders = PcOrdersSchema.parse(r.orders);
      asked = [...new Set([...asked, ...orders.run])];
      changes ||= orders.changes;
    } catch (e) {
      log(`(sin conexión con la app: ${e instanceof Error ? e.message : e})`);
    }
  }

  /** Corre el Clipper avisando a la app de cada etapa. */
  async function work(name: string, args: string[]) {
    job = { name, stage: "Empezando", startedAt: new Date().toISOString() };
    let last = "";
    let ticking = true;
    const tick = (async () => { while (ticking && !o.signal.aborted) { await report(await scan().catch(() => [])); await sleep(o.busyMs ?? 20_000, o.signal); } })();
    const code = await o.run(args, (l) => {
      const s = stageFrom(l);
      if (s && job) job = { ...job, stage: s };
      if (/^(⚠|[A-Z_]+:|Error)/.test(l.trim())) last = l.trim();
    }, o.signal).catch((e) => { last = e instanceof Error ? e.message : String(e); return 1; });
    ticking = false;
    job = null;
    lastError = code === 0 ? "" : last || "El Clipper falló. Mira la ventana del ayudante.";
    await Promise.race([tick, sleep(50, o.signal)]);
    return code;
  }

  log(`Ayudante listo. Vigilo ${o.videos}`);
  const born = Date.now();
  while (!o.signal.aborted) {
    const recordings = await scan().catch((e) => { lastError = `No pude leer la carpeta de videos: ${e instanceof Error ? e.message : e}`; return [] as Recording[]; });
    await report(recordings);
    const recording = recordings.some((r) => r.state === "grabando");

    // Cambios pedidos en la app: van antes que grabaciones nuevas, porque ya estás esperando ese video.
    if (!recording && changes) {
      const jobs = await o.api<{ jobs: ShortJob[] }>("/api/engine/jobs").then((r) => { changes = false; return r.jobs; }).catch(() => [] as ShortJob[]);
      const n = jobs.filter((j) => j.session && j.change?.status === "pending").length;
      if (n) {
        log(`${n} cambio(s) pedidos desde la app`);
        await work("Tus cambios", ["--pedidos", "--out", o.out]);
        continue;
      }
    }

    const next = pickNext({ recordings, asked, auto: orders.auto, since: mem.since });
    if (next) {
      log(`Sacando clips de ${next}`);
      asked = asked.filter((n) => n !== next);
      const code = await work(next, [join(o.videos, next), "--historias", "3", "--max", "5", "--out", o.out]);
      if (o.signal.aborted) break;
      mem.failed = mem.failed.filter((n) => n !== next);
      // Si falla no se reintenta solo: gastaría API en círculos. Se pide otra vez desde la app.
      if (code === 0) mem.done = [...new Set([...mem.done, next])].slice(-300);
      else mem.failed = [...mem.failed, next].slice(-300);
      await save();
      log(code === 0 ? `Listo: ${next}` : `Falló: ${next}. ${lastError}`);
      continue;
    }
    if (o.maxMs && Date.now() - born > o.maxMs && !recording) return;
    await sleep(o.idleMs ?? 60_000, o.signal);
  }
}

function runClipper(args: string[], onLine: (l: string) => void, signal: AbortSignal): Promise<number> {
  return new Promise((ok, fail) => {
    // node + tsx directo (sin shell): los nombres con espacios o símbolos no se interpretan como comandos.
    const child: ChildProcess = spawn(process.execPath, [resolve("node_modules/tsx/dist/cli.mjs"), "--env-file-if-exists=.env.local", "scripts/clipper.ts", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, signal });
    for (const s of [child.stdout!, child.stderr!]) createInterface({ input: s }).on("line", (l) => { console.log(l); for (const part of l.split("\r")) onLine(part); });
    child.on("error", fail);
    child.on("close", (c) => ok(c ?? 1));
  });
}

if (process.argv[1]?.endsWith("ayudante.ts")) {
  const key = (process.env.WSO_API_SECRET ?? "").trim();
  if (!key) {
    console.error("Falta WSO_API_SECRET en .env.local: es la misma clave de WhiteShadow → Yo → Ajustes.");
    process.exit(1);
  }
  const base = (process.env.WSO_URL ?? "https://whiteshadow-ops-j4zu.vercel.app").replace(/\/$/, "");
  const videos = resolve(arg("--videos") ?? join(homedir(), "Videos"));
  const ac = new AbortController();
  process.on("SIGINT", () => ac.abort());
  // Prioridad baja (la heredan Whisper y ffmpeg): que no se note mientras usas la compu.
  try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sin permiso: sigue normal */ }
  // Candado: dos ayudantes a la vez harían (y cobrarían) el mismo trabajo dos veces.
  const lock = createServer().once("error", () => { console.error("Ya hay un ayudante abierto."); process.exit(3); });
  lock.listen(47811, "127.0.0.1", () => void helper({
    maxMs: 6 * 3600_000, videos, out: resolve(arg("--out") ?? join(videos, "WhiteShadow", "automaticos")), run: runClipper, signal: ac.signal,
    api: async <T,>(path: string, init: RequestInit = {}) => {
      const res = await fetch(`${base}${path}`, { ...init, headers: { "x-wso-key": key, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000) });
      const json = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
      if (!res.ok || !json) throw new Error(`${res.status} ${json?.message ?? ""}`.trim());
      return json;
    },
  }).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); }));
}
