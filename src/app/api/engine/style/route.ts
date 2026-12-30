import { z } from "zod";
import { StyleRulesSchema } from "@/engine/shorts/plan";
import { checkKey, deny } from "@/hq/server/auth";
import { getStyle, saveStyle, shortsReady } from "@/hq/server/shorts";

/** Tu estilo de edición: reglas que el editor aplica a todos los videos nuevos. */
export async function GET(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  return Response.json({ rules: shortsReady().kv ? await getStyle() : [] });
}

export async function PUT(req: Request) {
  const access = checkKey(req);
  if (!access.ok) return deny(access);
  const parsed = z.object({ rules: StyleRulesSchema }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INPUT_INVALID", message: z.prettifyError(parsed.error) }, { status: 400 });
  if (!shortsReady().kv) return Response.json({ code: "NOT_CONFIGURED", message: "Falta la base de datos (Upstash)." }, { status: 503 });
  await saveStyle(parsed.data.rules);
  return Response.json({ rules: parsed.data.rules });
}
