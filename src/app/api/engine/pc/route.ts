import { z } from "zod";
import { PcReportSchema, PcStateSchema, type PcOrders, type PcState } from "@/engine/shorts/pc";
import { checkKey, deny } from "@/hq/server/auth";
import { kvConfigured, kvGet, kvSet } from "@/hq/server/kv";
import { getOrders as orders, saveOrders } from "@/hq/server/pc";

const STATE = "wso:pc:state";
const noKv = () => Response.json({ code: "NOT_CONFIGURED", message: "Falta la base de datos (Upstash)." }, { status: 503 });

/** La app pregunta cómo va tu PC. */
export async function GET(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  if (!kvConfigured()) return noKv();
  const [raw, o] = await Promise.all([kvGet<unknown>(STATE), orders()]);
  const state: PcState | null = PcStateSchema.safeParse(raw).data ?? null;
  return Response.json({ state, orders: o });
}

/** La PC avisa cómo va y se lleva lo que pediste (cada pedido se entrega una sola vez). */
export async function POST(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  if (!kvConfigured()) return noKv();
  const parsed = PcReportSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INPUT_INVALID", message: z.prettifyError(parsed.error) }, { status: 400 });
  await kvSet(STATE, { ...parsed.data, seenAt: new Date().toISOString() } satisfies PcState, 7 * 24 * 3600);
  const o = await orders();
  if (o.run.length || o.changes) await saveOrders({ ...o, run: [], changes: false });
  return Response.json({ orders: o });
}

/** La app deja un pedido o prende/apaga el automático. */
export async function PATCH(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  if (!kvConfigured()) return noKv();
  const parsed = z.object({ auto: z.boolean().optional(), run: z.string().min(1).max(160).optional() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INPUT_INVALID", message: z.prettifyError(parsed.error) }, { status: 400 });
  const o = await orders();
  const next: PcOrders = { ...o, auto: parsed.data.auto ?? o.auto, run: parsed.data.run ? [...new Set([...o.run, parsed.data.run])].slice(-20) : o.run };
  await saveOrders(next);
  return Response.json({ orders: next });
}
