import {
  readAiBody,
  UsageLimitError,
  withAiCredits,
} from "../_shared/usage-limits.ts";
import { EMBED_DIMENSIONS, EMBED_MODEL, EmbedRateLimitError, embedTexts, type Purpose } from "../_shared/gemini-embed.ts";
// G&D - embedding edge function
//
// Turns text into Gemini gemini-embedding-001 vectors (768-dim; was OpenAI
// text-embedding-3-small, 1536-dim, until 2026-12-21). Used for two things,
// both client-driven:
//   1. Indexing: uploads embed each document chunk (and the website backfills
//      chunks that are missing a vector).
//   2. Retrieval: chat + StudyBody embed the live question so the hybrid search
//      RPC can rank by meaning, not just shared keywords.
//
// Returns embeddings as pgvector literal strings ("[0.1,0.2,...]"), one per
// input, in order. An entry is null when that text did not fit this call's
// free-tier token budget; callers already treat null as "keyword-searchable
// now, the background backfill (embed-backfill) fills it in later".

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Free tier is ~30k tokens/minute per project; one call may use most of it,
// leaving room for students' questions (a question is ~20 tokens).
const CALL_TOKEN_BUDGET = Number(Deno.env.get("GEMINI_CALL_TOKEN_BUDGET") || 20_000);

interface EmbedBody {
  texts?: string[];
  /** "query" for a student's question, "document" for book text. */
  purpose?: Purpose;
}

Deno.serve(
  withAiCredits(
    async (req: Request) => {
      if (req.method === "OPTIONS") {
        return new Response(null, { headers: corsHeaders });
      }

      try {
        const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
        if (!GEMINI_API_KEY) {
          return new Response(JSON.stringify({ error: "Embedding API key not configured" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const body = (await readAiBody(req)) as EmbedBody;
        const texts = Array.isArray(body.texts) ? body.texts.map((t) => (t ?? "").toString()) : [];

        if (texts.length === 0) {
          return new Response(JSON.stringify({ error: "Provide a non-empty 'texts' array." }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Older clients don't say which: one short text is a question.
        const purpose: Purpose =
          body.purpose ?? (texts.length === 1 && texts[0].length < 1500 ? "query" : "document");

        const embeddings = await embedTexts(GEMINI_API_KEY, texts, purpose, CALL_TOKEN_BUDGET);

        return new Response(
          JSON.stringify({ model: EMBED_MODEL, dimensions: EMBED_DIMENSIONS, embeddings }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      } catch (e) {
        console.error("embed error:", e);
        return new Response(
          JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
          {
            status: e instanceof UsageLimitError ? e.status : e instanceof EmbedRateLimitError ? 429 : 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
    },
    "embed",
    1,
  ),
);
