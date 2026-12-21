// Gemini embeddings ("meaning tags" for search), shared by `embed` and
// `embed-backfill`. Switched from OpenAI on 2026-12-21 (OpenAI account out of
// credit; Gemini has a free tier).
//
// 768 numbers per vector (was 1536 with OpenAI): half the database space, and
// Google's recommended size for gemini-embedding-001. Vectors below 3072 are
// not normalised by the API, so we normalise them here (cosine search assumes it).
//
// FREE-TIER LIMITS are roughly 100 requests/min, ~30k tokens/min, ~1k
// requests/day (per project). So every call is token-budgeted: texts that do
// not fit the budget come back as null and are filled in later by the
// background backfill (embed-backfill), the same "fail soft" contract every
// caller already handles.

export const EMBED_MODEL = Deno.env.get("GEMINI_EMBED_MODEL") || "gemini-embedding-001";
export const EMBED_DIMENSIONS = 768;
// Gemini's input limit is 2,048 tokens; chunks are ~6,000 characters.
export const MAX_CHARS_PER_INPUT = 7_500;
const MAX_INPUTS_PER_CALL = 100;
const TIMEOUT_MS = 30_000;

export type Purpose = "query" | "document";

export class EmbedRateLimitError extends Error {
  status = 429;
}

/** Rough token count: ~4 characters per token for English text. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function normalise(values: number[]): number[] {
  let sum = 0;
  for (const v of values) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return values.map((v) => v / norm);
}

export function toVectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}

async function embedCall(apiKey: string, texts: string[], purpose: Purpose): Promise<number[][]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), TIMEOUT_MS);
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:batchEmbedContents`,
      {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          requests: texts.map((text) => ({
            model: `models/${EMBED_MODEL}`,
            content: { parts: [{ text }] },
            taskType: purpose === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
            outputDimensionality: EMBED_DIMENSIONS,
          })),
        }),
      },
    );
    if (resp.status === 429) {
      throw new EmbedRateLimitError(`Gemini embeddings rate limited: ${await resp.text()}`);
    }
    if (!resp.ok) {
      throw new Error(`Gemini embeddings error ${resp.status}: ${await resp.text()}`);
    }
    const json = await resp.json();
    const list = (json.embeddings ?? []) as { values: number[] }[];
    if (list.length !== texts.length) throw new Error("Gemini returned the wrong number of embeddings");
    return list.map((e) => normalise(e.values));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Embed texts in order, spending at most `tokenBudget` (estimated) tokens.
 * Returns one entry per input: a pgvector literal, or null for texts that did
 * not fit the budget (or were empty). Throws EmbedRateLimitError only when
 * NOTHING could be embedded because Gemini refused.
 */
export async function embedTexts(
  apiKey: string,
  rawTexts: string[],
  purpose: Purpose,
  tokenBudget: number,
): Promise<(string | null)[]> {
  const texts = rawTexts.map((t) => (t ?? "").toString().slice(0, MAX_CHARS_PER_INPUT).trim());
  const out: (string | null)[] = new Array(texts.length).fill(null);

  // Pick the indexes that fit the budget, in order. The first non-empty text
  // always goes, so a single long question is never refused.
  const picked: number[] = [];
  let spent = 0;
  for (let i = 0; i < texts.length; i++) {
    if (!texts[i]) continue;
    const cost = estimateTokens(texts[i]);
    if (picked.length > 0 && spent + cost > tokenBudget) break;
    picked.push(i);
    spent += cost;
  }

  for (let start = 0; start < picked.length; start += MAX_INPUTS_PER_CALL) {
    const idx = picked.slice(start, start + MAX_INPUTS_PER_CALL);
    try {
      const vectors = await embedCall(apiKey, idx.map((i) => texts[i]), purpose);
      idx.forEach((i, k) => (out[i] = toVectorLiteral(vectors[k])));
    } catch (err) {
      if (err instanceof EmbedRateLimitError && start === 0) throw err;
      console.error("embed batch failed:", err);
      break; // leave the rest null; the backfill fills them in
    }
  }
  return out;
}
