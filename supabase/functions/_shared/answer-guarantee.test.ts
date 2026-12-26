import { assertEquals } from "jsr:@std/assert@1";
import { guaranteeAnswer } from "./answer-guarantee.ts";

const enc = new TextEncoder();
const frame = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
const DONE = "data: [DONE]\n\n";
function body(parts: (string | Uint8Array)[], hang = false): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(typeof p === "string" ? enc.encode(p) : p);
      if (!hang) c.close();
    },
  });
}
const answerOf = (sse: string) =>
  sse
    .split("\n")
    .filter((l) => l.startsWith("data: {"))
    .map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content ?? "")
    .join("");
const flash = () => Promise.resolve(new Response(body([frame({ content: "Flash answer" }), DONE])));
const never = () => Promise.reject(new Error("must not be called"));

Deno.test("a normal answer passes through, thinking removed", async () => {
  const s = body([
    frame({ reasoning_content: "hmm" }),
    frame({ content: "Hi" }),
    frame({ content: " there" }),
    DONE,
  ]);
  const out = await new Response(guaranteeAnswer(s, never)).text();
  assertEquals(answerOf(out), "Hi there");
  assertEquals(out.includes("hmm"), false);
  assertEquals(out.includes("[DONE]"), true);
});

Deno.test("text split at every byte survives", async () => {
  const bytes = enc.encode(frame({ content: "Naïve β" }) + frame({ content: " → ọ́kọ́" }) + DONE);
  const out = await new Response(
    guaranteeAnswer(body([...bytes].map((b) => new Uint8Array([b]))), never),
  ).text();
  assertEquals(answerOf(out), "Naïve β → ọ́kọ́");
});

Deno.test("all thinking and no words: the fast model answers", async () => {
  const s = body([frame({ reasoning_content: "long" }), frame({ content: "" }), DONE]);
  const out = await new Response(guaranteeAnswer(s, flash)).text();
  assertEquals(answerOf(out), "Flash answer");
  assertEquals(out.split("[DONE]").length, 2);
});

Deno.test("thinking for too long: the fast model answers", async () => {
  const s = body([frame({ reasoning_content: "…" })], true);
  const out = await new Response(guaranteeAnswer(s, flash, 50)).text();
  assertEquals(answerOf(out), "Flash answer");
  // The wait is narrated in order, and the last thing said is "Writing".
  const labels = [...out.matchAll(/"label":"([^"]+)"/g)].map((m) => m[1]);
  assertEquals(labels, [
    "Working out the best answer",
    "Hard one. Finishing it the faster way",
    "Writing your answer",
  ]);
});

Deno.test("both fail: a clear error, never a blank", async () => {
  const out = await new Response(guaranteeAnswer(body([DONE]), never)).text();
  assertEquals(out.includes("medai_error"), true);
  assertEquals(out.includes("[DONE]"), false);
});
