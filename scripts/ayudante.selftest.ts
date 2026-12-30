/** El ayudante de la PC contra una app simulada.  npx tsx scripts/ayudante.selftest.ts */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pcOnline, pickNext, recordingState, stageFrom, type PcReport, type Recording } from "../src/engine/shorts/pc";
import { helper } from "./ayudante";

const now = Date.parse("2026-12-30T20:00:00Z");
assert.equal(recordingState({ name: "a", size: 10, mtimeMs: now - 5_000 }, undefined, now), "grabando");
assert.equal(recordingState({ name: "a", size: 10, mtimeMs: now - 120_000 }, 9, now), "grabando", "creció: sigue grabando");
assert.equal(recordingState({ name: "a", size: 10, mtimeMs: now - 120_000 }, 10, now), "quieta");
const rec = (name: string, state: Recording["state"], recordedAt = "2026-12-30T10:00:00Z"): Recording => ({ name, size: 1, state, recordedAt });
const since = "2026-12-30T00:00:00Z";
assert.equal(pickNext({ recordings: [rec("b", "nueva"), rec("live", "grabando")], asked: ["b"], auto: true, since }), null, "mientras grabas no trabaja");
assert.equal(pickNext({ recordings: [rec("vieja", "nueva", "2022-01-01T00:00:00Z")], asked: [], auto: true, since }), null, "no procesa solo lo de antes");
assert.equal(pickNext({ recordings: [rec("vieja", "nueva", "2022-01-01T00:00:00Z"), rec("n", "nueva")], asked: ["vieja"], auto: true, since }), "vieja", "lo pedido va primero");
assert.equal(pickNext({ recordings: [rec("n", "nueva")], asked: ["../../etc/passwd"], auto: false, since }), null, "solo archivos que existen en la carpeta");
assert.equal(stageFrom("… Armando las historias"), "Armando las historias");
assert.equal(stageFrom("   clip 1/3: 40%   "), "Editando clip 1 de 3 (40%)");
assert.equal(stageFrom("cualquier cosa"), null);
assert.ok(pcOnline({ seenAt: new Date(now - 60_000).toISOString() } as never, now) && !pcOnline({ seenAt: new Date(now - 600_000).toISOString() } as never, now) && !pcOnline(null));

(async () => {
  const dir = mkdtempSync(join(tmpdir(), "ayu-"));
  const videos = join(dir, "Videos"); mkdirSync(videos);
  const big = Buffer.alloc(1_100_000);
  const put = (n: string, ageMs: number) => { writeFileSync(join(videos, n), big); const t = new Date(Date.now() - ageMs); utimesSync(join(videos, n), t, t); };
  put("2022-01-01 10-00-00.mkv", 4 * 365 * 864e5);
  mkdirSync(join(videos, "out"));
  writeFileSync(join(videos, "out", "ayudante.json"), JSON.stringify({ since: new Date(Date.now() - 3600e3).toISOString() }));
  put("2026-12-30 12-00-00.mkv", 120_000);
  const reports: PcReport[] = []; const ran: string[][] = [];
  let run: string[] = []; let change = true; let flag = false;
  const ac = new AbortController();
  const done = helper({
    videos, out: join(videos, "out"), signal: ac.signal, idleMs: 20, busyMs: 10, log: () => {},
    api: async <T,>(path: string, init?: RequestInit) => {
      if (path.endsWith("/pc")) { reports.push(JSON.parse(String(init!.body))); const r = run; run = []; const c = flag; flag = false; return { orders: { auto: true, run: r, changes: c } } as T; }
      return { jobs: change ? [{ session: { id: "x" }, change: { status: "pending" } }] : [] } as T;
    },
    run: async (args, line) => {
      ran.push(args); change = false;
      line("… Transcribiendo con Whisper (gratis)");
      await new Promise((r) => setTimeout(r, 40));
      if (args[0]!.includes("2022")) { line("LLM_REQUEST_FAILED: sin saldo"); return 1; }
      return 0;
    },
  });
  const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(f()); };
  await until(() => ran.length === 2);
  assert.equal(ran[0]![0], "--pedidos", "los cambios pedidos van primero");
  assert.match(ran[1]![0]!, /2026-12-30 12-00-00\.mkv$/, "la grabación nueva sale sola");
  await until(() => reports.at(-1)!.recordings.find((r) => r.name.startsWith("2026"))?.state === "lista");
  assert.ok(reports.some((r) => r.job?.stage === "Transcribiendo con Whisper (gratis)"), "avisa la etapa");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(ran.length, 2, "no repite ni toca lo viejo");
  run = ["2022-01-01 10-00-00.mkv"];
  await until(() => ran.length === 3 && reports.at(-1)!.lastError !== "");
  assert.equal(reports.at(-1)!.lastError, "LLM_REQUEST_FAILED: sin saldo");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(ran.length, 3, "si falla no se cicla gastando API");
  change = flag = true;
  await until(() => ran.length === 4);
  assert.equal(ran[3]![0], "--pedidos", "recoge un cambio pedido después");
  ac.abort(); await done;
  assert.deepEqual(JSON.parse(readFileSync(join(videos, "out", "ayudante.json"), "utf8")).failed, ["2022-01-01 10-00-00.mkv"]);
  console.log("ayudante OK ✔");
})().catch((e) => { console.error(e); process.exit(1); });
