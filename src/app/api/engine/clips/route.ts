import { z } from "zod";
import { del } from "@vercel/blob";
import { checkKey, deny } from "@/hq/server/auth";
import { listJobs, saveJob, shortsReady } from "@/hq/server/shorts";
import { newJobId, StreamClipSchema, type ShortJob } from "@/engine/shorts/plan";

/** El Clipper de tu PC registra aquí cada clip de stream ya editado (llega "Listo para revisar"). */
export async function POST(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  const parsed = StreamClipSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INPUT_INVALID", message: z.prettifyError(parsed.error) }, { status: 400 });
  if (!shortsReady().kv) return Response.json({ code: "NOT_CONFIGURED", message: "Falta la base de datos (Upstash)." }, { status: 503 });
  const now = new Date().toISOString();
  const { reply, ...data } = parsed.data;
  // Mismo video de la misma grabación: se reemplaza (reedición), no se duplica.
  const prev = data.session ? (await listJobs()).find((x) => x.session?.id === data.session!.id && x.session.uid === data.session!.uid) : undefined;
  const base: ShortJob = prev ?? { id: newJobId(), createdAt: now, updatedAt: now, status: "ready", source: "stream", clips: [], badge: "", stage: "", error: "", change: null, publishedUrl: "", ...data };
  const job: ShortJob = {
    ...base, ...data,
    // Lo que Gil acomodó a mano no lo pisa el Clipper.
    ...(prev ? { topic: prev.topic, channel: prev.channel, status: prev.status === "published" ? "published" : "ready" } : {}),
    change: base.change && base.change.status !== "done" ? { ...base.change, status: "done", reply } : base.change,
  };
  await saveJob(job);
  if (prev?.result && prev.result.url !== job.result?.url && process.env.BLOB_READ_WRITE_TOKEN) await del(prev.result.url).catch(() => {});
  return Response.json({ job });
}
