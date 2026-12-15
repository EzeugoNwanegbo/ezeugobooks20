// One page of a student's file, as text, for the page reader.
//
// G&D keeps the text of an upload, not the file itself (uploads are
// "text-only": almost no original PDF exists in storage), so the reader shows
// the page's real text rather than a rendered image. Every stored chunk is
// stamped "[Page N | Book page M]" at each page it contains (see
// document-chunks.ts), which is what lets a single page be rebuilt here.

import { primeDedupSchema } from "@/lib/content-hash";
import { db } from "@/lib/studybody-data";
import type { StudyDocument } from "@/lib/studybody-client";
import { pageFromChunks, type PageText } from "@/lib/page-text-match";
import { displayTitle } from "@/lib/source-pages";

export { findQuote, type PageText } from "@/lib/page-text-match";

export type LibraryFile = { id: string; file_name: string };

let filesPromise: Promise<LibraryFile[]> | null = null;

/** The signed-in student's files (RLS limits the query to their own rows). */
export function libraryFiles(): Promise<LibraryFile[]> {
  if (!filesPromise) {
    filesPromise = (async () => {
      const { data, error } = await db.from("documents").select("id, file_name");
      if (error) {
        filesPromise = null;
        return [];
      }
      return (data as LibraryFile[]) ?? [];
    })();
  }
  return filesPromise;
}

function nameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\.(pdf|pptx?|docx?|txt|png|jpe?g)$/i, "")
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * The file an answer means by `name`. Exact (case-insensitive) first, then the
 * same name ignoring extension and punctuation, which covers a model that
 * dropped ".pdf" or changed underscores to spaces. Null when nothing matches -
 * the reader then says so rather than guessing a different book.
 */
export async function findFile(name: string): Promise<LibraryFile | null> {
  const files = await libraryFiles();
  const lower = name.trim().toLowerCase();
  const exact = files.find((f) => f.file_name.toLowerCase() === lower);
  if (exact) return exact;
  const key = nameKey(name);
  if (!key) return null;
  const loose = files.filter((f) => nameKey(f.file_name) === key);
  if (loose.length) return oneBook(loose);
  // Answers cite the book by its short title ("Hutchison's Clinical Methods
  // E-Book") while the upload keeps the whole download name ("Hutchisons
  // Clinical Methods E-Book - An Integrated Approach -- Michael Glynn ...
  // (WeLib.org)-1.pdf"). Accept a file whose name STARTS with the cited title,
  // either raw or as cleaned for display, as long as every such file is the
  // same book.
  if (key.length < 8) return null;
  const starts = files.filter(
    (f) =>
      nameKey(f.file_name).startsWith(key) || nameKey(displayTitle(f.file_name)).startsWith(key),
  );
  return starts.length ? oneBook(starts) : null;
}

// Several rows can be the same book uploaded more than once. Those are one
// match; two different books with the same opening title are not.
function oneBook(files: LibraryFile[]): LibraryFile | null {
  const keys = new Set(files.map((f) => nameKey(f.file_name)));
  return keys.size === 1 ? files[0]! : null;
}

const pageCache = new Map<string, Promise<PageText>>();

/** The text of PDF page `pdfPage` of a document, from its stored chunks. */
export function loadPageText(documentId: string, pdfPage: number): Promise<PageText> {
  const key = `${documentId}#${pdfPage}`;
  let cached = pageCache.get(key);
  if (!cached) {
    cached = fetchPageText(documentId, pdfPage).catch((error) => {
      pageCache.delete(key);
      throw error;
    });
    pageCache.set(key, cached);
  }
  return cached;
}

async function fetchPageText(documentId: string, pdfPage: number): Promise<PageText> {
  const pooled = await primeDedupSchema();
  const { data, error } = await db
    .from(pooled ? "document_chunks_effective" : "document_chunks")
    .select("chunk_index, content")
    .eq("document_id", documentId)
    .lte("page_start", pdfPage)
    .gte("page_end", pdfPage)
    .order("chunk_index", { ascending: true });
  if (error) throw new Error(error.message);
  const rows = (data as { chunk_index: number; content: string }[]) ?? [];
  return pageFromChunks(
    rows.map((r) => r.content),
    pdfPage,
  );
}

/**
 * The cited pages of each file as study documents, labelled the way the rest
 * of StudyBody labels excerpts, for building practice from exactly these pages.
 */
export async function studyDocumentsForPages(
  pages: { doc: string; pdf: number }[],
): Promise<StudyDocument[]> {
  const byFile = new Map<string, { file: LibraryFile; pdf: number[] }>();
  for (const page of pages) {
    const file = await findFile(page.doc);
    if (!file) continue;
    const entry = byFile.get(file.id) ?? { file, pdf: [] };
    if (!entry.pdf.includes(page.pdf)) entry.pdf.push(page.pdf);
    byFile.set(file.id, entry);
  }
  const docs: StudyDocument[] = [];
  for (const { file, pdf } of byFile.values()) {
    const sorted = [...pdf].sort((a, b) => a - b);
    const texts = await Promise.all(sorted.map((n) => loadPageText(file.id, n)));
    const excerpt = texts
      .map((t, i) => {
        if (!t.text) return "";
        const label =
          t.bookPage === null
            ? `[Page ${sorted[i]}]`
            : `[Page ${sorted[i]} | Book page ${t.bookPage}]`;
        return `${label}\n${t.text}`;
      })
      .filter(Boolean)
      .join("\n\n");
    if (excerpt) docs.push({ id: file.id, file_name: file.file_name, excerpt });
  }
  return docs;
}
