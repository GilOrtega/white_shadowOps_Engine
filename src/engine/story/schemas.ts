import { z } from "zod";

/** Un paso de la historia, en segundos ABSOLUTOS de la grabación. */
export const BeatSchema = z
  .object({
    start: z.number().nonnegative().describe("Segundo donde empieza el tramo (de la hora impresa en los cuadros o la transcripción)"),
    end: z.number().positive().describe("Segundo donde termina el tramo"),
    label: z.string().max(26).default("").describe("Texto en pantalla de este paso, máx. 26 caracteres. Vacío si la acción habla sola"),
    fx: z.enum(["ninguno", "zoom_cara", "gris"]).default("ninguno").describe("zoom_cara: acerca tu cara en una reacción fuerte. gris: blanco y negro, solo para un fail o 'MORISTE'. Casi siempre ninguno"),
  })
  .refine((b) => b.end > b.start, { message: "end debe ser mayor que start", path: ["end"] });
export type Beat = z.infer<typeof BeatSchema>;

export const YoutubePackSchema = z.object({
  titles: z.array(z.string().min(5).max(100)).length(3).describe("3 títulos distintos, naturales, en español mexicano, sin prometer algo que no pasa"),
  description: z.string().min(10).max(800),
  hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]+$/u, "hashtag sin espacios, con #")).min(1).max(5),
  thumbnail: z.string().min(5).max(200).describe("Idea de miniatura: qué cuadro usar y qué texto corto ponerle"),
});
export type YoutubePack = z.infer<typeof YoutubePackSchema>;

export const TOPICS = ["robos", "carros", "persecuciones", "fails", "misiones", "tips", "reto", "tech", "otro"] as const;
export const TopicSchema = z.enum(TOPICS);
export type Topic = z.infer<typeof TopicSchema>;

export const MOMENT_KINDS = ["gracioso", "impactante", "accion", "reaccion", "logro", "fail", "contexto"] as const;
/** Una entrada de la libreta del editor: qué pasa y qué tan bueno es. */
export const MomentSchema = z.object({
  start: z.number().nonnegative(),
  end: z.number().positive(),
  what: z.string().min(3).max(160).describe("Qué SE VE o se oye, concreto. Sin adivinar"),
  kind: z.enum(MOMENT_KINDS),
  power: z.number().int().min(0).max(100).describe("Qué tanto haría que alguien no deslice. 80+ solo lo memorable"),
});
export type Moment = z.infer<typeof MomentSchema>;
export const MomentsResponseSchema = z.object({ moments: z.array(MomentSchema).max(60) });

export const StorySchema = z.object({
  /** Identidad estable aunque se reedite (la pone el código, no el modelo). */
  uid: z.string().max(24).optional(),
  category: TopicSchema.default("otro").describe("Tema principal"),
  topic: z.string().min(3).max(80),
  score: z.number().int().min(0).max(100),
  /** El primero es el gancho (puede ser un adelanto); los demás van en orden cronológico. */
  beats: z.array(BeatSchema).min(1).max(12),
  youtube: YoutubePackSchema,
});
export type Story = z.infer<typeof StorySchema>;

export const StoriesResponseSchema = z.object({ stories: z.array(StorySchema.omit({ uid: true })).max(6) });

/** Segunda mirada del editor a su propio corte. */
export const ReviewSchema = z.object({
  ok: z.boolean().describe("true si lo publicarías tal cual"),
  problems: z.array(z.string().max(160)).max(6).default([]),
  beats: z.array(BeatSchema).max(12).default([]).describe("Si ok es false: la lista COMPLETA de tramos corregida, no solo los cambios"),
});

/** Respuesta a un cambio que pidió Gil. */
export const EditResponseSchema = z.object({
  story: StorySchema.omit({ uid: true }),
  reply: z.string().min(3).max(240).describe("Qué cambiaste, en una frase y en español mexicano. Si algo no se pudo, dilo"),
});
