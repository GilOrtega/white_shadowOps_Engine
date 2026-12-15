import { checkKey, deny } from "@/hq/server/auth";
import { kvGet } from "@/hq/server/kv";
import { getSub, KEYS, pushReady } from "@/hq/server/push-store";

/** Estado real de los avisos en el servidor: ¿tiene la suscripción de este celular? ¿cuándo corrió el reloj? */
export async function POST(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  const ready = pushReady();
  if (!ready.ok) return Response.json(ready, { status: 503 });
  const body = (await req.json().catch(() => null)) as { endpoint?: unknown } | null;
  const [sub, lastTick] = await Promise.all([getSub(), kvGet<string>(KEYS.tick)]);
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : null;
  return Response.json({ subscribed: Boolean(sub), thisDevice: Boolean(sub && endpoint && sub.endpoint === endpoint), lastTick });
}
