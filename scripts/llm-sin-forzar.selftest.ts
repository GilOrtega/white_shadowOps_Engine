/** Un modelo que rechaza tool_choice forzado se reintenta sin forzar.  npx tsx scripts/llm.selftest.ts */
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { AnthropicStructuredLlm } from "../src/engine/core/llm";

(async () => {
  const seen: { tool_choice: { type: string }; max_tokens: number }[] = [];
  const client = new Anthropic({
    apiKey: "x",
    maxRetries: 0,
    fetch: async (_u, init) => {
      const body = JSON.parse(String(init!.body));
      seen.push(body);
      if (body.tool_choice.type === "tool")
        return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: 'tool_choice: type "tool" and "any" are not supported for this model.' } }), { status: 400, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "tool_use", id: "t", name: "r", input: { ok: true } }] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const llm = new AnthropicStructuredLlm({ client, defaultModel: "m" });
  const req = { system: "s", prompt: "p", schema: z.object({ ok: z.boolean() }), schemaName: "r", schemaDescription: "d" };
  assert.deepEqual((await llm.generate(req)).data, { ok: true });
  await llm.generate(req);
  assert.deepEqual(seen.map((b) => b.tool_choice.type), ["tool", "auto", "auto"], "solo prueba forzado una vez");
  assert.ok(seen[1]!.max_tokens >= 12_000);
  console.log("llm OK ✔");
})().catch((e) => { console.error(e); process.exit(1); });
