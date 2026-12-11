// Pure helpers for the page reader (no database), kept apart so they can be
// tested without the app's Supabase client. See page-text.ts.

export type PageText = {
  /** The page's paragraphs, in order. Empty when the page has no stored text. */
  text: string;
  /** The printed page number, when the stored labels carry one. */
  bookPage: number | null;
};

const MARKER = /\[Page\s+(\d+)(?:\s*\|\s*Book page\s+(\d+))?\]\s*/g;

/**
 * Rebuild one page from the chunks that touch it. Text after a page's marker
 * belongs to that page until the next marker; a chunk with no marker at all is
 * the continuation of an over-long page split across chunks, so it belongs to
 * whatever page the previous text was on.
 */
export function pageFromChunks(contents: string[], pdfPage: number): PageText {
  const parts: string[] = [];
  let bookPage: number | null = null;
  let current: number | null = null;
  for (const content of contents) {
    let last = 0;
    for (const m of content.matchAll(MARKER)) {
      if (current === pdfPage) parts.push(content.slice(last, m.index));
      current = Number(m[1]);
      if (current === pdfPage && m[2]) bookPage = Number(m[2]);
      last = (m.index ?? 0) + m[0].length;
    }
    if (current === pdfPage) parts.push(content.slice(last));
  }
  const text = parts
    .map((p) => p.trim())
    .filter(Boolean)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n");
  return { text, bookPage };
}

/**
 * Where `quote` sits in `text`, comparing letters and digits only so OCR line
 * breaks, hyphenation and curly quotes do not hide a real match. "..." splits
 * the quote; the parts must appear in order and the range spans them all.
 * Null when there is no exact match: the reader then shows no highlight.
 */
export function findQuote(text: string, quote: string): { start: number; end: number } | null {
  const map: number[] = [];
  let squashed = "";
  const folded = text.normalize("NFKD");
  for (let i = 0; i < folded.length; i += 1) {
    const ch = folded[i]!.toLowerCase();
    if (/[a-z0-9]/.test(ch)) {
      squashed += ch;
      map.push(i);
    }
  }
  const parts = quote
    .normalize("NFKD")
    .toLowerCase()
    .split(/…|\.\.\./)
    .map((p) => p.replace(/[^a-z0-9]+/g, ""))
    .filter(Boolean);
  if (parts.length === 0 || parts.reduce((n, p) => n + p.length, 0) < 12) return null;
  let from = 0;
  let start = -1;
  let end = -1;
  for (const part of parts) {
    const at = squashed.indexOf(part, from);
    if (at < 0) return null;
    if (start < 0) start = at;
    end = at + part.length - 1;
    from = at + part.length;
  }
  // NFKD can split one character into two; map back onto the original string
  // by length only when normalisation did not change it.
  if (folded.length !== text.length) return null;
  return { start: map[start]!, end: map[end]! + 1 };
}
