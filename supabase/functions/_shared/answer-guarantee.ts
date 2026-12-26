// A thinking model can spend its whole allowance thinking and write nothing.
// On 2026-12-24 two Detailed answers used 4096 of 4096 tokens on thinking and
// the student saw an empty message. This sits on the provider's stream: silent
// thinking is swallowed, and if the stream ends (or `firstWordMs` passes)
// before a single word of the answer, `fallback` writes it instead.

type Body = ReadableStream<Uint8Array>;

function hasAnswerText(line: string): boolean {
  const t = line.trim();
  if (!t.startsWith("data:")) return false;
  try {
    const content = JSON.parse(t.slice(5))?.choices?.[0]?.delta?.content;
    return typeof content === "string" && content.trim().length > 0;
  } catch {
    return false;
  }
}

/** Relabels the client's "writing" row so the wait says what is really going on. */
const status = (label: string) =>
  `data: ${JSON.stringify({ medai_progress: { type: "step", id: "writing", label, status: "active" } })}\n\n`;

export function guaranteeAnswer(
  upstream: Body,
  fallback: () => Promise<Response>,
  // 12 s: on 2026-12-25 a question sat through 70 s of silent thinking before
  // the fast model answered it in 5 s. The owner's limit for the whole wait is
  // 20 s, and the search before this and the fast answer after it both count.
  firstWordMs = 12_000,
): Body {
  const encoder = new TextEncoder();
  let active: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancelled = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(status("Working out the best answer")));
      /** Forwards one stream from its first real word on. True if it had one. */
      const pipe = async (body: Body, waitMs: number): Promise<boolean> => {
        const reader = body.getReader();
        active = reader;
        const decoder = new TextDecoder();
        let buffer = "";
        let started = false;
        let lastBeat = Date.now();
        const timer = setTimeout(() => {
          if (!started) reader.cancel("no answer yet").catch(() => {});
        }, waitMs);
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (cancelled) return true;
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            const rest = done ? "" : lines.pop()!;
            const first = lines.findIndex(hasAnswerText);
            if (first >= 0) {
              started = true;
              clearTimeout(timer);
              // Forwarded as text from here: the decoder may be holding half of a
              // multi-byte character.
              controller.enqueue(encoder.encode(status("Writing your answer")));
              controller.enqueue(encoder.encode(lines.slice(first).join("\n") + "\n" + rest));
              if (done) return true;
              while (true) {
                const next = await reader.read();
                if (cancelled) return true;
                const text = next.done
                  ? decoder.decode()
                  : decoder.decode(next.value, { stream: true });
                if (text) controller.enqueue(encoder.encode(text));
                if (next.done) return true;
              }
            }
            if (done) return false;
            buffer = rest;
            // A comment line keeps the connection open; every client skips it.
            if (Date.now() - lastBeat > 5_000) {
              lastBeat = Date.now();
              controller.enqueue(encoder.encode(": thinking\n\n"));
            }
          }
        } finally {
          clearTimeout(timer);
        }
      };

      (async () => {
        let ok = false;
        try {
          ok = await pipe(upstream, firstWordMs);
        } catch (err) {
          console.error("answer stream failed:", err);
        }
        if (!ok && !cancelled) {
          console.error("no answer text from the thinking model; using the fast model");
          controller.enqueue(encoder.encode(status("Hard one. Finishing it the faster way")));
          try {
            const resp = await fallback();
            if (resp.ok && resp.body) ok = await pipe(resp.body, 45_000);
            else console.error("fallback answer failed:", resp.status);
          } catch (err) {
            console.error("fallback answer failed:", err);
          }
          if (!ok && !cancelled) {
            const message = "G&D could not finish this answer. Please try again.";
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ medai_error: message })}\n\n`),
            );
          }
        }
        if (!cancelled) controller.close();
      })().catch((err) => {
        // A break after words were already sent: the client keeps what it has.
        console.error("answer stream broke:", err);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      cancelled = true;
      return active?.cancel();
    },
  });
}
