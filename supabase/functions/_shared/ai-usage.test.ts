import { assertEquals } from "jsr:@std/assert@1";
import { parseUsage, recordAiCall, scanStream, withUsageScope, noteUsage } from "./ai-usage.ts";

const sse = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const e = new TextEncoder();
      for (const ch of chunks) c.enqueue(e.encode(ch));
      c.close();
    },
  });

Deno.test("parses DeepSeek usage", () => {
  assertEquals(
    parseUsage({
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        prompt_cache_hit_tokens: 600,
        completion_tokens_details: { reasoning_tokens: 50 },
      },
    }),
    { input_tokens: 1000, cached_tokens: 600, output_tokens: 200, reasoning_tokens: 50 },
  );
});

Deno.test("parses Gemini usage", () => {
  assertEquals(
    parseUsage({
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 },
    }),
    {
      input_tokens: 10,
      cached_tokens: null,
      output_tokens: 8,
      reasoning_tokens: 3,
    },
  );
});

Deno.test("scans a stream split mid-line, with and without usage", async () => {
  const a = await scanStream(
    sse([
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\nda',
      'ta: {"choices":[{"delta":{"content":"lo"}}],"usage":{"prompt_tokens":9,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
    ]),
  );
  assertEquals(a.outputChars, 5);
  assertEquals(a.usage?.input_tokens, 9);
  const b = await scanStream(
    sse(['data: {"choices":[{"delta":{"content":"abcd"}}]}\n\ndata: [DONE]\n\n']),
  );
  assertEquals(b, { usage: null, outputChars: 4 });
});

Deno.test("a logged stream still reaches the caller byte for byte", async () => {
  const text = 'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n';
  const resp = new Response(sse([text]), { headers: { "content-type": "text/event-stream" } });
  const out = recordAiCall(
    "https://api.deepseek.com/v1/chat/completions",
    { model: "x", stream: true },
    resp,
    100,
  );
  assertEquals(await out.text(), text);
});

Deno.test("scope survives awaits inside a request", async () => {
  let seen: unknown = null;
  const h = withUsageScope("t", async () => {
    await new Promise((r) => setTimeout(r, 5));
    noteUsage({ action: "generate_questions", user: "u1" });
    await Promise.resolve();
    // recordAiCall reads the scope; a JSON response with no db configured just passes through.
    const r = recordAiCall(
      "https://api.deepseek.com/v1/chat/completions",
      { model: "x" },
      new Response("{}", { headers: { "content-type": "application/json" } }),
      1,
    );
    seen = await r.text();
    return new Response("ok");
  });
  assertEquals(await (await h(new Request("http://x"))).text(), "ok");
  assertEquals(seen, "{}");
});
