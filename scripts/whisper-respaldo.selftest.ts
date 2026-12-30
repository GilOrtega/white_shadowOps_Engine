/** Si el modelo grande falla, transcribe con el chico y se ve el motivo.  npx tsx scripts/whisper-respaldo.selftest.ts */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WhisperTranscriber } from "../src/engine/ingest/whisper";

(async () => {
  const dir = mkdtempSync(join(tmpdir(), "wh-"));
  const script = join(dir, "t.mjs");
  writeFileSync(script, `import fs from "node:fs";
const m=process.env.WHISPER_MODEL;
if(m!=="small"||process.argv[2].includes("malo")){console.error("RuntimeError: mkl_malloc: failed to allocate memory ("+m+")");process.exit(1)}
fs.writeFileSync(process.argv[3],JSON.stringify({durationSec:5,segments:[{start:0,end:1,text:"hola",words:[{text:"hola",start:0,end:1}]}]}));`);
  const warns: string[] = []; const orig = console.warn; console.warn = (m: string) => { warns.push(m); };
  const w = new WhisperTranscriber({ python: process.execPath, script, model: "large-v3-turbo" });
  assert.equal((await w.transcribeFile(join(dir, "a.mp3"), "x")).segments[0]!.text, "hola");
  assert.match(warns[0]!, /large-v3-turbo falló[^]*mkl_malloc/);
  await assert.rejects(w.transcribeFile(join(dir, "malo.mp3"), "x"), /mkl_malloc[^]*small/);
  console.warn = orig;
  console.log("whisper respaldo OK ✔");
})().catch((e) => { console.error(e); process.exit(1); });
