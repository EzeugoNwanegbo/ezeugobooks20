// Background re-tagging ("embedding") of book chunks that have no vector yet.
//
// Called once a minute by pg_cron (job "embed-backfill"). Each run embeds as
// many chunks as fit a free-tier token budget, oldest gap first: pooled
// textbooks (shared by many students) before individual uploads. Library
// copies of a student's book are kept in step by the existing
// trg_sync_shared_chunk_embedding trigger.
//
// Guarded by a token stored in private.app_secrets (name 'embed_backfill'),
// checked by public.embed_backfill_token_ok (service role only); the cron job
// sends it in a header.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { EmbedRateLimitError, embedTexts, estimateTokens, MAX_CHARS_PER_INPUT } from "../_shared/gemini-embed.ts";

const RUN_TOKEN_BUDGET = Number(Deno.env.get("GEMINI_BACKFILL_TOKEN_BUDGET") || 22_000);
const PAGE = 100;

Deno.serve(async (req) => {
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data: ok } = await admin.rpc("embed_backfill_token_ok", {
    p_token: req.headers.get("x-backfill-token") ?? "",
  });
  if (ok !== true) {
    return new Response("forbidden", { status: 403 });
  }

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return Response.json({ skipped: "no GEMINI_API_KEY yet" });

  let budget = RUN_TOKEN_BUDGET;
  const result: Record<string, number> = {};

  for (const table of ["pool_document_chunks", "document_chunks"] as const) {
    if (budget < 2_000) break;
    const { data: rows, error } = await admin.from(table)
      .select("id, content").is("embedding", null).not("content", "is", null)
      .order("id").limit(PAGE);
    if (error) {
      console.error(`backfill read ${table}:`, error);
      continue;
    }
    if (!rows?.length) {
      result[table] = 0;
      continue;
    }

    // Take rows while they fit this run's budget.
    const batch: { id: string; content: string }[] = [];
    let cost = 0;
    for (const r of rows) {
      const c = estimateTokens(String(r.content).slice(0, MAX_CHARS_PER_INPUT));
      if (batch.length && cost + c > budget) break;
      batch.push(r);
      cost += c;
    }

    let vectors: (string | null)[];
    try {
      vectors = await embedTexts(apiKey, batch.map((r) => r.content), "document", budget);
    } catch (err) {
      if (err instanceof EmbedRateLimitError) {
        console.error("backfill rate limited:", err.message.slice(0, 1500));
        return Response.json({ ...result, rateLimited: true, detail: err.message.slice(0, 600) });
      }
      throw err;
    }
    budget -= cost;

    let done = 0;
    await Promise.all(batch.map(async (r, i) => {
      if (!vectors[i]) return;
      const { error: upErr } = await admin.from(table).update({ embedding: vectors[i] }).eq("id", r.id);
      if (upErr) console.error(`backfill write ${table}:`, upErr);
      else done++;
    }));
    result[table] = done;
  }
  return Response.json(result);
});
