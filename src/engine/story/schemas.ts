import { z } from "zod";

/** Un paso de la historia, en segundos ABSOLUTOS de la grabación. */
export const BeatSchema = z
  .object({
    start: z.number().nonnegative().describe("Segundo donde empieza el tramo (de la hora impresa en los cuadros o la transcripción)"),
    end: z.number().positive().describe("Segundo donde termina el tramo"),
    label: z.string().max(26).default("").describe("Texto en pantalla de este paso, máx. 26 caracteres. Vacío si la acción habla sola"),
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

export const StorySchema = z.object({
  topic: z.string().min(3).max(80),
  score: z.number().int().min(0).max(100),
  /** El primero es el gancho (puede ser un adelanto); los demás van en orden cronológico. */
  beats: z.array(BeatSchema).min(2).max(10),
  youtube: YoutubePackSchema,
});
export type Story = z.infer<typeof StorySchema>;

export const StoriesResponseSchema = z.object({ stories: z.array(StorySchema).max(5) });
