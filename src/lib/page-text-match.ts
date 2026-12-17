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

const STOP = new Set(
  (
    "about above after again also although among another because been before being below between " +
    "both cannot could does doing down during each either else even every first from further have " +
    "having here into itself just like many more most much must only other over same should " +
    "since some such than that their them then there these they this those though through under " +
    "until upon very were what when where whether which while whom whose will with within without " +
    "would your page book answer source"
  ).split(" "),
);

function terms(text: string): string[] {
  return (
    text
      .normalize("NFKD")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  ).filter((w) => w.length >= 4 && !STOP.has(w));
}

export type Range = { start: number; end: number };

/**
 * The sentences of `text` (one page) that say what `context` (the answer's
 * words citing that page) says: the ones sharing the most distinctive words
 * with it, rarer words counting more. Up to `max` passages, in page order;
 * none when nothing on the page clearly matches. These are the page's own
 * sentences, so they can be highlighted on the drawn PDF page too.
 */
export function relatedPassages(text: string, context: string, max = 3): Range[] {
  const wanted = new Set(terms(context));
  if (wanted.size === 0) return [];
  const sentences: (Range & { words: Set<string> })[] = [];
  for (const m of text.matchAll(/[^.!?\n]+(?:[.!?]+["')\]]*|\n|$)/g)) {
    const raw = m[0];
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (body.length < 25) continue;
    const start = (m.index ?? 0) + lead;
    sentences.push({ start, end: start + body.length, words: new Set(terms(body)) });
  }
  if (sentences.length === 0) return [];
  const df = new Map<string, number>();
  for (const s of sentences) for (const w of s.words) df.set(w, (df.get(w) ?? 0) + 1);
  const scored = sentences
    .map((s) => {
      let shared = 0;
      let weight = 0;
      for (const w of s.words) {
        if (!wanted.has(w)) continue;
        shared += 1;
        weight += Math.log(1 + sentences.length / (df.get(w) ?? 1));
      }
      return { s, shared, score: weight / Math.sqrt(Math.max(4, s.words.size)) };
    })
    .filter((x) => x.shared >= 3)
    .sort((a, b) => b.score - a.score);
  if (scored.length === 0) return [];
  const best = scored[0]!.score;
  const picked = scored
    .filter((x) => x.score >= best * 0.55)
    .slice(0, max)
    .map((x) => ({ start: x.s.start, end: x.s.end }))
    .sort((a, b) => a.start - b.start);
  // Neighbouring sentences read as one passage.
  const merged: Range[] = [];
  for (const r of picked) {
    const last = merged[merged.length - 1];
    if (last && /^[\s]*$/.test(text.slice(last.end, r.start))) last.end = r.end;
    else merged.push({ ...r });
  }
  return merged;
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
