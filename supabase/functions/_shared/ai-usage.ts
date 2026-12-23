// Records how much computing each AI call really used (owner, 2026-12-23), so
// cookie prices can be set from measured cost instead of guesses. Students see
// nothing: this only writes rows to public.ai_usage_log, which has RLS on and
// no policies (service role only).
//
// Every paid call already goes through fetchAiWithLimits, so that is the one
// place this hooks in. Who and what the call was for comes from a per-request
// scope: withUsageScope opens it, and the cookie charge fills in the user and
// the action.
//
// Logging must never break an answer. Streams are NOT asked for usage figures
// (stream_options.include_usage adds a final chunk with no choices, which older
// app builds may not expect). A copy of the stream is read on the side instead:
// if the provider sends usage anyway it is used, otherwise tokens are estimated
// from characters and the row is marked estimated.
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

type Scope = {
  fn: string;
  requestId: string;
  user?: string;
  action?: string;
};

const scopes = new AsyncLocalStorage<Scope>();

/** Wraps a Deno.serve handler so every AI call it makes is tagged with this request. */
export function withUsageScope(
  fn: string,
  handler: (req: Request) => Response | Promise<Response>,
): (req: Request) => Promise<Response> {
  return (req: Request) =>
    scopes.run({ fn, requestId: crypto.randomUUID() }, async () => await handler(req));
}

/** Fills in who and what the current request is for (the cookie charge calls this). */
export function noteUsage(info: { user?: string; action?: string }): void {
  const s = scopes.getStore();
  if (!s) return;
  if (info.user) s.user = info.user;
  if (info.action) s.action = info.action;
}

export type UsageNumbers = {
  input_tokens: number | null;
  cached_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
};

const EMPTY: UsageNumbers = {
  input_tokens: null,
  cached_tokens: null,
  output_tokens: null,
  reasoning_tokens: null,
};

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;

/** Reads a usage object from any of the providers G&D calls. */
export function parseUsage(json: unknown): UsageNumbers | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, any>;
  if (j.usage && typeof j.usage === "object") {
    const u = j.usage;
    // OpenAI-format chat completions (DeepSeek, OpenAI).
    if ("prompt_tokens" in u || "completion_tokens" in u)
      return {
        input_tokens: num(u.prompt_tokens),
        cached_tokens: num(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens),
        output_tokens: num(u.completion_tokens),
        reasoning_tokens: num(u.completion_tokens_details?.reasoning_tokens),
      };
    // OpenAI Responses API.
    if ("input_tokens" in u || "output_tokens" in u)
      return {
        input_tokens: num(u.input_tokens),
        cached_tokens: num(u.input_tokens_details?.cached_tokens),
        output_tokens: num(u.output_tokens),
        reasoning_tokens: num(u.output_tokens_details?.reasoning_tokens),
      };
  }
  // Gemini.
  if (j.usageMetadata && typeof j.usageMetadata === "object") {
    const u = j.usageMetadata;
    const thoughts = num(u.thoughtsTokenCount);
    const out = num(u.candidatesTokenCount);
    return {
      input_tokens: num(u.promptTokenCount),
      cached_tokens: num(u.cachedContentTokenCount),
      output_tokens: out === null && thoughts === null ? null : (out ?? 0) + (thoughts ?? 0),
      reasoning_tokens: thoughts,
    };
  }
  return null;
}

/** Text the model wrote, from one parsed chunk or response, for the estimate. */
function textOf(json: any): string {
  const c = json?.choices?.[0];
  if (c)
    return (
      String(c.delta?.content ?? c.message?.content ?? "") +
      String(c.delta?.reasoning_content ?? c.message?.reasoning_content ?? "")
    );
  const parts = json?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) return parts.map((p: any) => String(p?.text ?? "")).join("");
  if (typeof json?.output_text === "string") return json.output_text;
  return "";
}

/**
 * Reads an SSE body to the end and returns the last usage seen plus the text
 * length written. Exported for tests.
 */
export async function scanStream(
  body: ReadableStream<Uint8Array>,
): Promise<{ usage: UsageNumbers | null; outputChars: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: UsageNumbers | null = null;
  let outputChars = 0;
  const take = (line: string) => {
    const t = line.trim();
    if (!t.startsWith("data:")) return;
    const data = t.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      const json = JSON.parse(data);
      outputChars += textOf(json).length;
      usage = parseUsage(json) ?? usage;
    } catch {
      /* not JSON: ignore */
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      take(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer) take(buffer);
  return { usage, outputChars };
}

let client: SupabaseClient | null = null;
function db(): SupabaseClient | null {
  if (client) return client;
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

function providerOf(url: URL): string {
  if (url.hostname.includes("deepseek")) return "deepseek";
  if (url.hostname.includes("openai")) return "openai";
  if (url.hostname.includes("googleapis")) return "gemini";
  return url.hostname;
}

function modelOf(url: URL, body: Record<string, any>): string | null {
  if (typeof body.model === "string") return body.model;
  const m = url.pathname.match(/models\/([^/:]+)/);
  return m ? m[1] : null;
}

/** Keeps the function alive until the log is written, where the runtime allows it. */
function inBackground(p: Promise<unknown>): void {
  const rt = (globalThis as any).EdgeRuntime;
  const safe = p.catch((err) => console.error("ai-usage: could not log", err));
  if (rt && typeof rt.waitUntil === "function") rt.waitUntil(safe);
}

// About 4 characters per token for English; only used when the provider gave no figures.
const CHARS_PER_TOKEN = 4;

/**
 * Logs one AI call. Returns the response to use: for streams, a copy whose
 * other half is read here in the background.
 */
export function recordAiCall(
  input: string,
  body: Record<string, any>,
  resp: Response,
  inputChars: number,
): Response {
  try {
    const scope = scopes.getStore();
    const url = new URL(input);
    const started = Date.now();
    const base = {
      user_id: scope?.user ?? null,
      action: scope?.action ?? null,
      fn: scope?.fn ?? null,
      request_id: scope?.requestId ?? null,
      provider: providerOf(url),
      model: modelOf(url, body),
      status: resp.status,
      input_chars: inputChars,
    };
    const write = (
      u: UsageNumbers | null,
      outputChars: number | null,
      streamed: boolean,
    ): Promise<void> => {
      const d = db();
      if (!d) return Promise.resolve();
      const estimated = !u || u.input_tokens === null;
      const nums = u ?? EMPTY;
      return Promise.resolve(
        d
          .from("ai_usage_log")
          .insert({
            ...base,
            streamed,
            input_tokens: nums.input_tokens ?? Math.round(inputChars / CHARS_PER_TOKEN),
            cached_tokens: nums.cached_tokens,
            output_tokens:
              nums.output_tokens ??
              (outputChars === null ? null : Math.round(outputChars / CHARS_PER_TOKEN)),
            reasoning_tokens: nums.reasoning_tokens,
            output_chars: outputChars,
            estimated,
            ms: Date.now() - started,
          })
          .then(({ error }) => {
            if (error) console.error("ai-usage: insert failed", error.message);
          }),
      );
    };

    if (!resp.ok || !resp.body) {
      inBackground(write(null, null, false));
      return resp;
    }
    const type = resp.headers.get("content-type") ?? "";
    if (body.stream === true || type.includes("text/event-stream")) {
      const [mine, theirs] = resp.body.tee();
      inBackground(
        scanStream(mine).then(({ usage, outputChars }) => write(usage, outputChars, true)),
      );
      return new Response(theirs, {
        status: resp.status,
        statusText: resp.statusText,
        headers: resp.headers,
      });
    }
    inBackground(
      resp
        .clone()
        .json()
        .then((json) => write(parseUsage(json), textOf(json).length, false)),
    );
    return resp;
  } catch (err) {
    console.error("ai-usage: skipped", err);
    return resp;
  }
}
