// The pages an answer cites, as data the page reader can open.
//
// An answer names its pages in two places: the "Source:" line(s) at the top
// (one per document, pages merged - see answer-citations.ts) and the inline
// citation after each quoted sentence: "exact words" (Book.pdf, PDF page 360,
// book page 345). Both are parsed into one list of SourcePage, one entry per
// document + PDF page, in reading order. Inline citations are also rewritten
// into links the markdown renderer turns into page chips.

import { parseSource } from "@/lib/answer-citations";

export type SourcePage = {
  /** The document name as the answer wrote it. */
  doc: string;
  /** The PDF sheet number - what the stored text is labelled with. */
  pdf: number;
  /** The number printed on the page, when the file has one. */
  book: number | null;
  /** The answer's quoted sentences from this page, used for the highlight. */
  quotes: string[];
  /**
   * What the answer said from this page: the paragraphs that cite it, or the
   * whole answer when it only lists the page on its Source line. Used to find
   * the matching sentences on the page when there is no exact quote.
   */
  context: string;
};

/** Href prefix the chat's markdown renderer turns into a page chip. */
export const PAGE_CHIP_HREF = "#gd-page=";

// "exact words" (Doc.pdf, PDF page 360, book page 345)   - quote is optional
// (PDF page 360) with no document, when the answer has a single source.
const INLINE_CITATION =
  /(?:["“]([^"“”\n]{8,}?)["”]\*{0,2}\s*)?\((?:([^()\n]*?),\s*)?(?:pdf\s+)?page\s+(\d+)(?:,\s*book\s+page\s+(\d+))?\)/gi;
const SOURCE_LINE = /^\s*(?:[*_]{1,2})?source:(?:[*_]{1,2})?\s*(.+?)\s*$/gim;

function docKey(doc: string): string {
  return doc.trim().toLowerCase();
}

export function chipLabel(page: Pick<SourcePage, "pdf" | "book">): string {
  return page.book === null ? `PDF ${page.pdf}` : `PDF ${page.pdf} · Book ${page.book}`;
}

/**
 * Every page the answer cites. Source-line pages come first (in the order the
 * line lists them), then any page only cited inline. A Source line that lists
 * as many book pages as PDF pages pairs them in order; otherwise the book page
 * is taken from an inline citation of the same page, or left unknown.
 */
export function sourcePagesFrom(markdown: string): SourcePage[] {
  markdown = markdown.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, "");
  const pages: SourcePage[] = [];
  const byKey = new Map<string, SourcePage>();
  const docs: string[] = [];

  const add = (doc: string, pdf: number, book: number | null, quote?: string) => {
    const key = `${docKey(doc)}#${pdf}`;
    let page = byKey.get(key);
    if (!page) {
      page = { doc: doc.trim(), pdf, book, quotes: [], context: "" };
      byKey.set(key, page);
      pages.push(page);
    }
    if (page.book === null && book !== null) page.book = book;
    if (quote && !page.quotes.includes(quote)) page.quotes.push(quote);
  };

  for (const m of markdown.matchAll(SOURCE_LINE)) {
    const parsed = parseSource(m[1]!);
    if (!parsed) continue;
    docs.push(parsed.doc);
    const pdf = parsed.pages.pdf.length ? parsed.pages.pdf : parsed.pages.plain;
    const pair = parsed.pages.book.length === pdf.length;
    pdf.forEach((n, i) => add(parsed.doc, n, pair ? parsed.pages.book[i]! : null));
  }

  for (const m of markdown.matchAll(INLINE_CITATION)) {
    const doc = m[2]?.trim() || (docs.length === 1 ? docs[0]! : "");
    if (!doc) continue;
    add(doc, Number(m[3]), m[4] ? Number(m[4]) : null, m[1]?.trim());
    const page = byKey.get(`${docKey(doc)}#${Number(m[3])}`)!;
    const para = paragraphAt(markdown, m.index ?? 0);
    if (!page.context.includes(para)) page.context += `${para}\n\n`;
  }
  const whole = markdown.replace(SOURCE_LINE, "").trim();
  for (const page of pages) page.context = page.context.trim() || whole;
  return pages;
}

// The blank-line-separated paragraph of `text` around offset `at`.
function paragraphAt(text: string, at: number): string {
  const start = text.lastIndexOf("\n\n", at);
  const end = text.indexOf("\n\n", at);
  return text.slice(start < 0 ? 0 : start + 2, end < 0 ? text.length : end).trim();
}

/**
 * Rewrite each inline citation's brackets as a page-chip link, keeping the
 * quoted sentence itself untouched. Citations inside code fences are left alone.
 */
export function linkInlineCitations(markdown: string, pages: SourcePage[]): string {
  if (pages.length === 0) return markdown;
  const singleDoc = new Set(pages.map((p) => docKey(p.doc))).size === 1 ? pages[0]!.doc : "";
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
      if (inFence) return line;
      return line.replace(INLINE_CITATION, (whole, quote: string | undefined, doc, pdf) => {
        const name = (doc as string | undefined)?.trim() || singleDoc;
        const at = pages.findIndex((p) => docKey(p.doc) === docKey(name) && p.pdf === Number(pdf));
        if (at < 0) return whole;
        const quoted = quote === undefined ? "" : whole.slice(0, whole.lastIndexOf("("));
        return `${quoted}[${chipLabel(pages[at]!)}](${PAGE_CHIP_HREF}${at})`;
      });
    })
    .join("\n");
}

/** `<Book title>, p. <book page> (PDF p. <pdf page>)`, per the handoff. */
export function citationText(title: string, page: Pick<SourcePage, "pdf" | "book">): string {
  return page.book === null
    ? `${title}, PDF p. ${page.pdf}`
    : `${title}, p. ${page.book} (PDF p. ${page.pdf})`;
}

/** A file name as a title: no extension, no underscores or dashes for spaces. */
/**
 * A readable name for an uploaded file (redesign phase 5): drops the
 * extension, download-site prefixes ("dokumen.pub_", "z-lib.org"), and ISBN
 * or hash tails. The stored file_name is never changed by this.
 */
export function displayTitle(fileName: string): string {
  const cleaned = fileName
    .replace(/\.(pdf|pptx?|docx?|txt|png|jpe?g|webp|epub)$/i, "")
    // Library-site names ("Title -- Author; Author -- Publisher -- ( WeLib.org )-1"):
    // the title is the part before the first " -- ".
    .replace(/\s+--\s.*$/s, "")
    .replace(/\s*\(\s*welib(\.org)?\s*\)(-\d+)?/gi, "")
    .replace(/^(dokumen\.pub|pdfcoffee\.com|vdoc\.pub|ebin\.pub|epdf\.pub)[_\-\s]+/i, "")
    .replace(/[\s_-]*[([]?\s*(z-?lib(rary)?(\.org)?|libgen(\.\w+)?|anna'?s archive)\s*[)\]]?/gi, "")
    .replace(/[_]+/g, " ")
    .replace(
      /[\s-]*\b(?:isbn[\s:-]*)?(?:97[89][\s-]?)?\d{1,5}[\s-]?\d{1,7}[\s-]?\d{1,7}[\s-]?[\dx]\b\s*$/i,
      (m) => (m.replace(/[^\dx]/gi, "").length >= 10 ? "" : m),
    )
    .replace(/[\s.-]+[0-9a-f]{8,}$/i, "")
    .replace(/[\s.,-]+$/g, "")
    .replace(/[\s-]*\b\d*\s*nbsped\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  // A download slug ("davidsons-principles-of-medicine"): hyphens to spaces
  // and a capital first letter.
  const unslugged =
    !cleaned.includes(" ") && cleaned.includes("-") ? cleaned.replace(/-+/g, " ") : cleaned;
  const titled =
    unslugged === unslugged.toLowerCase()
      ? unslugged.charAt(0).toUpperCase() + unslugged.slice(1)
      : unslugged;
  return titled || fileName;
}
