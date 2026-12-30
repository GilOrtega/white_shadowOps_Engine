/** Biblioteca: agrupar, elegir el siguiente y trabajos viejos.  npx tsx scripts/biblioteca.selftest.ts */
import assert from "node:assert/strict";
import { groupSessions, LIBRARY_DEFAULTS, nextToPublish, ShortJobSchema, type ShortJob } from "../src/engine/shorts/plan";

const old = ShortJobSchema.parse({ id: "abcdef12", createdAt: "2026-11-20T10:00:00Z", updatedAt: "", status: "ready", clips: [] });
assert.deepEqual([old.session, old.topic, old.change, old.publishedUrl], [null, "otro", null, ""], "los Shorts viejos siguen abriendo");
const mk = (id: string, sid: string, rec: string, o: Partial<ShortJob> = {}): ShortJob => ({ ...old, ...LIBRARY_DEFAULTS, id, session: { id: sid, uid: id, recordedAt: rec, title: `sesión ${sid}` }, ...o });
const jobs = [
  mk("clip0001", "g1", "2026-12-29T10:00:00Z", { score: 95 }),
  mk("hist0001", "g1", "2026-12-29T10:00:00Z", { score: 70, kind: "historia" }),
  mk("hist0002", "g2", "2026-12-30T10:00:00Z", { score: 80, kind: "historia", change: { note: "falta algo", status: "pending", at: "", reply: "" } }),
];
const s = groupSessions(jobs);
assert.deepEqual(s.map((x) => x.id), ["g2", "g1"], "la grabación más nueva primero");
assert.deepEqual(s[1]!.jobs.map((j) => j.id), ["hist0001", "clip0001"], "historias primero");
assert.equal(nextToPublish(jobs)!.id, "clip0001");
assert.equal(nextToPublish([...jobs, mk("apro0001", "g1", "", { status: "approved", score: 10 })])!.id, "apro0001", "lo aprobado va antes");
assert.equal(nextToPublish([jobs[2]!]), null, "con un cambio pendiente no se recomienda");
console.log("biblioteca OK ✔");
