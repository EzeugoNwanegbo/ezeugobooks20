import {
  fetchAiWithLimits,
  readAiBody,
  UsageLimitError,
  chargeAiCredits,
  chargeAiCreditsFor,
  refundAiCredits,
} from "../_shared/usage-limits.ts";
import { withUsageScope } from "../_shared/ai-usage.ts";
// G&D - Last Minute study synthesis.
//
// Turns up to 10 of the user's ready study files into one topic-organized master note.
// The output is deliberately clean Markdown without asterisk styling so the app
// can render readable notes across chat, downloads, and My Coach handoff.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const MAX_DOCS = 10;
const MAX_PAGES = 100;

/**
 * The text of the given PDF pages from extracted text stamped with
 * "[Page N]" / "[Page N | Book page M]" markers. Empty when none are found.
 */
function textOfPages(text: string, pages: number[]): string {
  const wanted = new Set(pages);
  const marker = /\[Page\s+(\d+)(?:\s*\|\s*Book page\s+\d+)?\]/g;
  const hits = [...text.matchAll(marker)];
  const parts: string[] = [];
  hits.forEach((m, i) => {
    if (!wanted.has(Number(m[1]))) return;
    const end = i + 1 < hits.length ? hits[i + 1]!.index : text.length;
    parts.push(text.slice(m.index, end).trim());
  });
  return parts.join("\n\n");
}
const DEEPSEEK_TIMEOUT_MS = 120_000;
const TOTAL_EXCERPT_CHARS = 100_000;
type FileKind = "pdf" | "pptx" | "docx" | "text" | "image";

type DocumentRow = {
  id: string;
  file_name: string;
  file_type: string | null;
  extracted_text: string | null;
  extract_status: string | null;
  page_count: number | null;
  user_id: string;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function fetchWithTimeout(input: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("timeout"), ms);
  try {
    return await fetchAiWithLimits(input, { ...init, signal: controller.signal }, 4096);
  } finally {
    clearTimeout(timeout);
  }
}

function fileKind(doc: DocumentRow): FileKind | null {
  const type = (doc.file_type ?? "").toLowerCase();
  const name = doc.file_name.toLowerCase();
  if (type === "pdf" || type.includes("pdf") || name.endsWith(".pdf")) return "pdf";
  if (type === "pptx" || type.includes("presentation") || name.endsWith(".pptx")) return "pptx";
  if (type === "docx" || type.includes("wordprocessing") || name.endsWith(".docx")) return "docx";
  if (type === "text" || type.startsWith("text/") || name.endsWith(".txt")) return "text";
  if (type === "image" || type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(name)) {
    return "image";
  }
  return null;
}

function kindLabel(kind: FileKind | null): string {
  if (kind === "pdf") return "PDF";
  if (kind === "pptx") return "PowerPoint";
  if (kind === "docx") return "Word";
  if (kind === "text") return "Text";
  if (kind === "image") return "Image";
  return "Unsupported";
}

function cleanText(text: string): string {
  return text
    .replace(/\[Page\s+\d+\]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanAiText(text: string): string {
  return text
    .replace(/^\s*\*\s+/gm, "- ")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/(\d)\s*\*\s*(\d)/g, "$1 x $2")
    .replace(/([A-Za-z])\s*\*\s*([A-Za-z])/g, "$1 x $2")
    .replace(/\*/g, "");
}

function sampleText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const part = Math.floor(maxChars / 3);
  const middleStart = Math.max(0, Math.floor(text.length / 2) - Math.floor(part / 2));
  return [
    text.slice(0, part),
    "[middle excerpt]",
    text.slice(middleStart, middleStart + part),
    "[ending excerpt]",
    text.slice(Math.max(0, text.length - part)),
  ].join("\n\n");
}

function buildSystemPrompt(): string {
  return `You are G&D Last Minute, an AI study synthesis engine for students preparing close to an exam.

Your task:
- Combine the supplied study files into one unified study guide.
- Organize by topic and concept, not by document.
- Remove duplicate explanations and merge overlapping information.
- Connect related concepts across documents clearly.
- Preserve useful differences between documents when they matter.
- Do not invent facts, page numbers, sources, references, or clinical details.

Output rules:
- Return ONLY valid JSON with this shape: {"title":"...","note":"..."}.
- The note must be clean Markdown using headings, short paragraphs, numbered steps, hyphen bullets, and tables when helpful.
- Never output asterisk characters. Do not use asterisks for emphasis, bullets, multiplication, footnotes, or decoration.
- Use plain labels instead of bold syntax.
- Use x for multiplication.
- For maths or equations, define every variable and show the solution steps in order.
- Every major section must include Confidence: High, Medium, or Low.
- Every major section must include Supported by: Doc labels that actually support it.
- If the documents disagree or are incomplete, say that clearly under the affected topic.

Suggested note structure:
# Last Minute Master Note
## How to use this guide
## High-yield overview
## Topic 1
Confidence: High
Supported by: Doc 1, Doc 3
Content...
## Topic 2
...
## Cross-document connections
## Repeated ideas removed
## Final revision checklist`;
}

// Credits are enforced server-side. Missing billing controls refuse paid work.
const LAST_MINUTE_COOKIE_COST = 2;

type CookieCharge = Awaited<ReturnType<typeof chargeAiCredits>>;

// Last Minute has already verified the user through Supabase Auth.
async function chargeCookies(userId: string, action: string, cost: number): Promise<CookieCharge> {
  return chargeAiCreditsFor(userId, action, cost);
}

async function refundCookies(authHeaderRaw: string, spendId: number | null): Promise<void> {
  await refundAiCredits(authHeaderRaw, spendId);
}

Deno.serve(
  withUsageScope("last-minute", async (req: Request) => {
    if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    // Both declared outside the try so the catch-all at the bottom can still
    // see them - a variable scoped inside `try { }` is not visible from its own
    // `catch`, and a network failure or timeout on the DeepSeek fetch below
    // throws straight past every inline `if (!upstream.ok)`-style check into
    // that catch, so it is the one place refunding truly cannot be skipped.
    const authHeader = req.headers.get("Authorization") ?? "";
    let cookieCharge: CookieCharge | null = null;

    try {
      const token = authHeader.replace("Bearer ", "");
      if (!token) return json({ error: "Missing authorization." }, 401);

      const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
      const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const DEEPSEEK_API_KEY = Deno.env.get("DEEPSEEK_API_KEY");
      if (!DEEPSEEK_API_KEY) return json({ error: "DeepSeek API key not configured." }, 500);

      const admin = createClient(SUPABASE_URL, SERVICE_ROLE);
      const { data: userData, error: userErr } = await admin.auth.getUser(token);
      const user = userData?.user;
      if (userErr || !user) return json({ error: "Invalid session." }, 401);

      const body = (await readAiBody(req)) as {
        docIds?: string[];
        pages?: Record<string, unknown>;
      };
      const docIds = Array.isArray(body.docIds)
        ? [...new Set(body.docIds.filter(Boolean))].slice(0, MAX_DOCS)
        : [];
      if (docIds.length === 0) return json({ error: "Choose at least one study file." }, 400);
      // Optional: only these PDF pages of a file (the chat's "Save as Last Minute
      // sheet" sends the pages an answer cited). The page limit then applies to
      // the pages picked, not to the whole file.
      const pickedPages = new Map<string, number[]>();
      for (const [id, list] of Object.entries(body.pages ?? {})) {
        if (!docIds.includes(id) || !Array.isArray(list)) continue;
        const pages = [
          ...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
        ].sort((a, b) => a - b);
        if (pages.length > MAX_PAGES) {
          return json({ error: `Pick at most ${MAX_PAGES} pages per file.` }, 400);
        }
        if (pages.length) pickedPages.set(id, pages);
      }

      const { data: docs, error: docsErr } = await admin
        .from("documents")
        .select("id, user_id, file_name, file_type, extracted_text, extract_status, page_count")
        .eq("user_id", user.id)
        .in("id", docIds);
      if (docsErr) return json({ error: "Could not load selected documents." }, 500);

      const rows = ((docs ?? []) as DocumentRow[]).filter((doc) => doc.user_id === user.id);
      if (rows.length !== docIds.length) {
        return json({ error: "Some selected documents could not be found." }, 404);
      }

      const invalid = rows.find((doc) => {
        const kind = fileKind(doc);
        const pageCount = doc.page_count ?? 0;
        const hasText = Boolean((doc.extracted_text ?? "").trim());
        const ready = doc.extract_status === "ready" || (!doc.extract_status && hasText);
        return (
          !kind ||
          ((kind === "pdf" || kind === "pptx") &&
            pageCount > MAX_PAGES &&
            !pickedPages.has(doc.id)) ||
          !ready ||
          !hasText
        );
      });
      if (invalid) {
        const kind = fileKind(invalid);
        if (!kind) {
          return json(
            {
              error: `${invalid.file_name} is not a supported Last Minute file. Use PDF, PowerPoint, Word, text, or image notes.`,
            },
            400,
          );
        }
        if (
          (kind === "pdf" || kind === "pptx") &&
          (invalid.page_count ?? 0) > MAX_PAGES &&
          !pickedPages.has(invalid.id)
        ) {
          return json(
            {
              error: `${invalid.file_name} is over ${MAX_PAGES} ${kind === "pptx" ? "slides" : "pages"}.`,
            },
            400,
          );
        }
        if (invalid.extract_status && invalid.extract_status !== "ready") {
          return json({ error: `${invalid.file_name} is still processing.` }, 409);
        }
        return json({ error: `${invalid.file_name} has no extracted text yet.` }, 409);
      }

      // extracted_text is only a preview of a long file; the full text lives in
      // its chunks, each stamped with its pages. The view resolves a pooled copy
      // of a shared textbook; where it does not exist the raw table is the same.
      const pagesFromChunks = async (documentId: string, pages: number[]): Promise<string> => {
        for (const table of ["document_chunks_effective", "document_chunks"]) {
          const { data, error } = await admin
            .from(table)
            .select("chunk_index, content")
            .eq("document_id", documentId)
            .lte("page_start", pages[pages.length - 1])
            .gte("page_end", pages[0])
            .order("chunk_index", { ascending: true });
          if (error) continue;
          const joined = ((data ?? []) as { content: string }[]).map((r) => r.content).join("\n\n");
          return textOfPages(joined, pages);
        }
        return "";
      };

      // The text of each file to summarise: whole, or only its picked pages. Done
      // before charging, so a page range that cannot be found costs nothing.
      const sourceText = new Map<string, string>();
      for (const doc of rows) {
        const pages = pickedPages.get(doc.id);
        if (!pages) {
          sourceText.set(doc.id, doc.extracted_text ?? "");
          continue;
        }
        const picked = await pagesFromChunks(doc.id, pages);
        if (!picked.trim()) {
          return json(
            { error: `Couldn't find those pages in ${doc.file_name}. Try the whole file instead.` },
            409,
          );
        }
        sourceText.set(doc.id, picked);
      }

      // Charge before the DeepSeek call, after every validation above that can
      // reject the request for reasons that have nothing to do with AI spend -
      // a request for an unsupported file type should not cost a cookie.
      cookieCharge = await chargeCookies(user.id, "last_minute", LAST_MINUTE_COOKIE_COST);
      if (cookieCharge.status === "refused") {
        return json(
          {
            error: "out_of_cookies",
            remaining: cookieCharge.remaining,
            allowance: cookieCharge.allowance,
          },
          402,
        );
      }
      // Charge first, refund on failure: every `return` below that reports a
      // synthesis failure goes through this so an abandoned generation is not a
      // DeepSeek call the owner paid for and nobody was charged for.
      const refundIfCharged = async () => {
        if (cookieCharge?.status === "charged")
          await refundCookies(authHeader, cookieCharge.spendId);
      };

      const perDocBudget = Math.max(5000, Math.floor(TOTAL_EXCERPT_CHARS / rows.length));
      const excerpts = rows
        .map((doc, index) => {
          const label = `Doc ${index + 1}: ${doc.file_name}`;
          const kind = fileKind(doc);
          const picked = pickedPages.get(doc.id);
          const pages = picked
            ? `Only these pages: ${picked.join(", ")}`
            : doc.page_count
              ? `${kind === "pptx" ? "Slides" : "Pages"}: ${doc.page_count}`
              : "Length: unknown";
          const text = sampleText(cleanText(sourceText.get(doc.id) ?? ""), perDocBudget);
          return `${label}\nType: ${kindLabel(kind)}\n${pages}\n"""${text}"""`;
        })
        .join("\n\n");

      const upstream = await fetchWithTimeout(
        "https://api.deepseek.com/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: Deno.env.get("DEEPSEEK_MODEL") || "deepseek-v4-pro",
            temperature: 0.25,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: buildSystemPrompt() },
              {
                role: "user",
                content: `Create one topic-organized Last Minute Master Note from these ${rows.length} study file excerpts.\n\n${excerpts}`,
              },
            ],
          }),
        },
        DEEPSEEK_TIMEOUT_MS,
      );

      if (!upstream.ok) {
        const text = await upstream.text();
        console.error("last-minute DeepSeek error:", upstream.status, text);
        await refundIfCharged();
        return json({ error: "Last Minute synthesis failed. Please try again." }, 502);
      }

      const completion = await upstream.json();
      const raw = completion.choices?.[0]?.message?.content ?? "{}";
      let result: { title?: unknown; note?: unknown };
      try {
        result = JSON.parse(raw);
      } catch {
        console.error("last-minute bad JSON:", raw);
        await refundIfCharged();
        return json({ error: "Last Minute returned an unreadable result. Try again." }, 502);
      }

      const title =
        typeof result.title === "string" && result.title.trim()
          ? cleanAiText(result.title.trim())
          : "Last Minute Master Note";
      const note = cleanAiText(typeof result.note === "string" ? result.note : "");
      if (!note.trim()) {
        await refundIfCharged();
        return json({ error: "Last Minute returned an empty note. Try again." }, 502);
      }

      return json({
        title,
        note,
        documents: rows.map((doc) => ({
          id: doc.id,
          file_name: doc.file_name,
          file_type: doc.file_type,
          page_count: doc.page_count,
        })),
      });
    } catch (e) {
      console.error("last-minute error:", e);
      // Covers what the inline refunds above cannot: fetchWithTimeout() throws
      // (a network failure, or the DEEPSEEK_TIMEOUT_MS abort) rather than
      // resolving to a non-ok Response, which skips every `if (!upstream.ok)`
      // style check and lands straight here. cookieCharge is still the outer
      // `let`, so if a charge went through before this exception it is still
      // visible and still refundable.
      if (cookieCharge?.status === "charged") {
        await refundCookies(authHeader, cookieCharge.spendId);
      }
      return json(
        { error: e instanceof Error ? e.message : "Unknown error" },
        e instanceof UsageLimitError ? e.status : 500,
      );
    }
  }),
);
