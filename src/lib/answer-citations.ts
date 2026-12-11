// Citation hygiene for grounded answers.
//
// 1. One "Source:" line per document. The model writes a line per page it
//    used, so an answer drawing on pages 359 and 360 of the same book arrived
//    with two near-identical lines. mergeSourceLines folds every Source line
//    for a document into one, wherever the model put them.
// 2. Quotes must be the file's own words. The model is asked to quote the
//    passage an answer rests on as  > "exact words" — PDF page N.  Models
//    paraphrase even when told not to, so keepVerifiedQuotes checks each quote
//    against the excerpts that were actually sent and drops any it cannot find.
//    A missing quote is better than a quote the book never said.

export type PageSet = { pdf: number[]; book: number[]; plain: number[] };

const SOURCE_LINE = /^\s*(?:[*_]{1,2})?source:(?:[*_]{1,2})?\s*(.+?)\s*$/i;
const FENCE = /^\s*(```|~~~)/;

function numbers(text: string): number[] {
  const out: number[] = [];
  for (const part of text.split(/,|\band\b|&/i)) {
    const range = part.match(/(\d+)\s*[–-]\s*(\d+)/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b >= a && b - a < 50) for (let n = a; n <= b; n += 1) out.push(n);
      continue;
    }
    for (const m of part.matchAll(/\d+/g)) out.push(Number(m[0]));
  }
  return out;
}

/** "Doc.pdf, PDF page 360 (book page 345)" → doc name + page numbers. */
export function parseSource(key: string): { doc: string; pages: PageSet } | null {
  const m = key.match(/^(.*?),\s*((?:pdf\s+)?pages?\b.*)$/i);
  if (!m) return null;
  const doc = m[1]!.trim();
  const rest = m[2]!;
  const pages: PageSet = { pdf: [], book: [], plain: [] };
  const book = rest.match(/\(\s*book\s+pages?\s+([^)]*)\)/i);
  const head = book ? rest.slice(0, book.index) : rest;
  if (book) pages.book.push(...numbers(book[1]!));
  const pdf = head.match(/pdf\s+pages?\s+(.*)$/i);
  if (pdf) pages.pdf.push(...numbers(pdf[1]!));
  else {
    const plain = head.match(/pages?\s+(.*)$/i);
    if (plain) pages.plain.push(...numbers(plain[1]!));
  }
  if (!doc || (!pages.pdf.length && !pages.book.length && !pages.plain.length)) return null;
  return { doc, pages };
}

function formatPages(label: string, list: number[]): string {
  const sorted = [...new Set(list)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j += 1;
    parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : `${sorted[i]}`);
    i = j + 1;
  }
  const many = sorted.length > 1;
  return `${label}${many ? "pages" : "page"} ${parts.join(", ")}`;
}

function formatSource(doc: string, pages: PageSet): string {
  if (pages.pdf.length) {
    const book = pages.book.length ? ` (${formatPages("book ", pages.book)})` : "";
    return `${doc}, ${formatPages("PDF ", pages.pdf)}${book}`;
  }
  if (pages.plain.length) return `${doc}, ${formatPages("", pages.plain).replace(/^p/, "P")}`;
  return `${doc}, ${formatPages("book ", pages.book)}`;
}

/**
 * Fold every "Source:" line into one line per document, placed where the first
 * one stood. Lines inside code fences are left alone. Lines that cannot be
 * parsed are kept once each (exact duplicates removed).
 */
export function mergeSourceLines(markdown: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  let firstAt = -1;
  const order: string[] = [];
  const byDoc = new Map<string, { doc: string; pages: PageSet }>();
  const raw = new Set<string>();
  const keep: string[] = [];

  for (const line of lines) {
    if (FENCE.test(line)) inFence = !inFence;
    const m = inFence ? null : line.match(SOURCE_LINE);
    if (!m) {
      keep.push(line);
      continue;
    }
    if (firstAt < 0) firstAt = keep.length;
    const key = m[1]!;
    if (/^general(\s+knowledge)?$/i.test(key)) {
      // Not a citation; leave it in the prose exactly where it was.
      keep.push(line);
      continue;
    }
    const parsed = parseSource(key);
    if (!parsed) {
      if (!raw.has(key)) {
        raw.add(key);
        order.push(`raw:${key}`);
      }
      continue;
    }
    const id = parsed.doc.toLowerCase();
    const existing = byDoc.get(id);
    if (existing) {
      existing.pages.pdf.push(...parsed.pages.pdf);
      existing.pages.book.push(...parsed.pages.book);
      existing.pages.plain.push(...parsed.pages.plain);
    } else {
      byDoc.set(id, parsed);
      order.push(`doc:${id}`);
    }
  }

  if (firstAt < 0 || order.length === 0) return markdown;
  const merged = order.map((entry) => {
    if (entry.startsWith("raw:")) return `Source: ${entry.slice(4)}`;
    const s = byDoc.get(entry.slice(4))!;
    return `Source: ${formatSource(s.doc, s.pages)}`;
  });
  keep.splice(firstAt, 0, ...merged);
  return keep.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** Letters and digits only, lowercased: survives OCR line breaks and hyphenation. */
function squash(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

const QUOTE_LINE = /^\s*>\s*(?:[*_]{1,2})?["“](.+?)["”](?:[*_]{1,2})?(.*)$/;

/**
 * Check every quotation against the excerpts that were sent with the question:
 * inline "…" (PDF page N) quotes and blockquoted quote lines. "…" or "..." splits a quote into parts that
 * must each be found. Blockquotes that are not quotations (no quote marks)
 * are not touched.
 */
// "exact words" (Book.pdf, PDF page 360, book page 345) / “…” (Page 12)
const INLINE_QUOTE =
  /(\*{0,2})["“]([^"“”\n]{8,}?)["”](\*{0,2})(\s*\((?:[^()\n]*?,\s*)?(?:pdf\s+|book\s+)?pages?\s[^)\n]*\))/gi;

function foundIn(haystack: string, quote: string): boolean {
  const parts = quote
    .split(/…|\.\.\./)
    .map(squash)
    .filter((p) => p.length > 0);
  return (
    parts.length > 0 &&
    parts.reduce((n, p) => n + p.length, 0) >= 12 &&
    parts.every((p) => haystack.includes(p))
  );
}

export function keepVerifiedQuotes(
  markdown: string,
  excerpts: string[],
): { markdown: string; kept: number; dropped: number } {
  if (excerpts.length === 0) return { markdown, kept: 0, dropped: 0 };
  const haystack = squash(excerpts.join(" "));
  let kept = 0;
  let dropped = 0;
  let inFence = false;
  const out: string[] = [];
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) inFence = !inFence;
    if (inFence) {
      out.push(line);
      continue;
    }
    // Old-style blockquote quote on its own line: keep or drop the whole line.
    const block = line.match(QUOTE_LINE);
    if (block && !INLINE_QUOTE.test(line)) {
      if (foundIn(haystack, block[1]!)) {
        kept += 1;
        out.push(line);
      } else {
        dropped += 1;
      }
      continue;
    }
    INLINE_QUOTE.lastIndex = 0;
    // Inline: "exact words" (PDF page N). Unverified → the sentence stays with
    // its page, but without quote marks, so it no longer claims to be verbatim.
    out.push(
      line.replace(INLINE_QUOTE, (whole, b1: string, text: string, b2: string, page: string) => {
        if (foundIn(haystack, text)) {
          kept += 1;
          return whole;
        }
        dropped += 1;
        return `${b1}${text}${b2}${page}`;
      }),
    );
  }
  return { markdown: out.join("\n").replace(/\n{3,}/g, "\n\n"), kept, dropped };
}
