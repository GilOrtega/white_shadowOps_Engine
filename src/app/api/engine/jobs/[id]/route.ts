import { del } from "@vercel/blob";
import { z } from "zod";
import { checkKey, deny } from "@/hq/server/auth";
import { ChannelSchema } from "@/engine/shorts/plan";
import { TopicSchema } from "@/engine/story/schemas";
import { getOrders, saveOrders } from "@/hq/server/pc";
import { dispatchRender, getJob, getStyle, saveJob, saveStyle } from "@/hq/server/shorts";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  const job = await getJob((await ctx.params).id);
  return job ? Response.json({ job }) : Response.json({ code: "NOT_FOUND", message: "No existe ese Short." }, { status: 404 });
}

const PatchSchema = z.discriminatedUnion("action", [
  // Del editor (GitHub Actions)
  z.object({ action: z.literal("stage"), stage: z.string().max(60) }),
  z.object({ action: z.literal("done"), result: z.object({ url: z.string().url().max(600), pathname: z.string().max(300), durationSec: z.number().min(0).max(600) }), transcript: z.string().max(4000).default("") }),
  z.object({ action: z.literal("fail"), error: z.string().max(300) }),
  // De la app
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("discard") }),
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("publish"), url: z.union([z.literal(""), z.string().url().max(300)]).default("") }),
  z.object({ action: z.literal("unpublish") }),
  z.object({ action: z.literal("organize"), topic: TopicSchema.optional(), channel: ChannelSchema.optional() }),
  /** `always`: además se guarda como regla para todos los videos. */
  z.object({ action: z.literal("change"), note: z.string().trim().min(3).max(240), always: z.boolean().default(false) }),
  z.object({ action: z.literal("cancel-change") }),
  // Del Clipper
  z.object({ action: z.literal("change-status"), status: z.enum(["working", "failed"]), reply: z.string().max(300).default("") }),
]);

/** Borra archivos de Blob sin tronar si ya no existen o si Blob no está conectado. */
async function remove(urls: string[]) {
  if (!urls.length || !process.env.BLOB_READ_WRITE_TOKEN) return;
  try {
    await del(urls);
  } catch (err) {
    console.error("[engine/jobs] del", err instanceof Error ? err.message.slice(0, 120) : "");
  }
}

export async function PATCH(req: Request, ctx: Ctx) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  const job = await getJob((await ctx.params).id);
  if (!job) return Response.json({ code: "NOT_FOUND", message: "No existe ese Short." }, { status: 404 });
  const parsed = PatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INPUT_INVALID", message: z.prettifyError(parsed.error) }, { status: 400 });
  const b = parsed.data;
  let next = job;
  switch (b.action) {
    case "stage":
      next = { ...job, status: "rendering", stage: b.stage };
      break;
    case "done":
      // El original ya no hace falta: se borra para no llenar el espacio gratis (1 GB).
      await remove(job.clips.map((c) => c.url));
      next = { ...job, status: "ready", stage: "", result: b.result, transcript: b.transcript, error: "" };
      break;
    case "fail":
      next = { ...job, status: "error", stage: "", error: b.error };
      break;
    case "approve":
      if (job.status !== "ready") return Response.json({ code: "STATE", message: "Ese Short todavía no está listo." }, { status: 409 });
      next = { ...job, status: "approved" };
      break;
    case "discard":
      await remove([...job.clips.map((c) => c.url), ...(job.result ? [job.result.url] : [])]);
      next = { ...job, status: "discarded" };
      break;
    case "publish":
      if (!job.result) return Response.json({ code: "STATE", message: "Ese video todavía no está listo." }, { status: 409 });
      next = { ...job, status: "published", publishedUrl: b.url };
      break;
    case "unpublish":
      next = { ...job, status: "approved", publishedUrl: "" };
      break;
    case "organize":
      next = { ...job, topic: b.topic ?? job.topic, channel: b.channel ?? job.channel };
      break;
    case "change":
      if (!job.session) return Response.json({ code: "STATE", message: "Solo se pueden cambiar los videos que hizo el Clipper." }, { status: 409 });
      if (b.always) {
        const rules = await getStyle();
        if (!rules.some((r) => r.text === b.note)) await saveStyle([...rules, { id: Date.now().toString(36), text: b.note }]);
      }
      next = { ...job, change: { note: b.note, status: "pending", at: new Date().toISOString(), reply: "" } };
      break;
    case "cancel-change":
      next = { ...job, change: null };
      break;
    case "change-status":
      if (!job.change) return Response.json({ code: "STATE", message: "Ese video no tiene cambios pedidos." }, { status: 409 });
      next = { ...job, change: { ...job.change, status: b.status, reply: b.reply } };
      break;
    case "retry": {
      if (job.status !== "error" || job.result) return Response.json({ code: "STATE", message: "Solo se reintenta un Short que falló." }, { status: 409 });
      const problem = await dispatchRender(job.id);
      next = problem ? { ...job, error: problem } : { ...job, status: "queued", stage: "Esperando al editor", error: "" };
      break;
    }
  }
  await saveJob(next);
  // Después de guardar: que la PC no llegue antes que el cambio.
  if (b.action === "change") await saveOrders({ ...(await getOrders()), changes: true });
  return Response.json({ job: next });
}
