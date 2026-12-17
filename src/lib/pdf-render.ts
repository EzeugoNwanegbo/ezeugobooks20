// Rendering PDFs to canvas, for previewing a file in the app before it is ever
// downloaded. Deliberately separate from src/lib/pdf.ts: that module is the
// *extraction* pipeline (text + OCR of files the student uploads), this one only
// paints pages. Both talk to the same pdfjs legacy build, so the browser loads
// one copy either way.
//
// Canvas, not <iframe>/<embed>: the Android WebView the native app ships in
// refuses to render a PDF in an iframe (it offers a download instead), and iOS
// only shows the first page. Painting pages ourselves is the one approach that
// behaves identically on desktop, mobile Safari and the Capacitor shell.
import { GlobalWorkerOptions, Util, getDocument } from "pdfjs-dist/legacy/build/pdf.js";
import { findQuote } from "@/lib/page-text-match";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.js?url";

GlobalWorkerOptions.workerSrc = workerUrl;

// Same CDN data files as the extraction path (see src/lib/pdf.ts) - a PDF with
// subset or non-Latin fonts needs them to draw correctly.
const PDFJS_VERSION = "3.11.174";
const CMAP_URL = `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}/cmaps/`;
const STANDARD_FONT_URL = `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}/standard_fonts/`;

// Retina looks better, but a 3x canvas of an A4 page is ~35 MB of pixels and
// will be evicted (or crash the tab) on a mid-range phone. 2 is the ceiling.
const MAX_DEVICE_PIXEL_RATIO = 2;

export type RenderablePdf = Awaited<ReturnType<typeof getDocument>["promise"]>;

/**
 * Open in-memory PDF bytes for rendering. The caller keeps ownership of `bytes`
 * (they are usually also headed for the download), so a copy is handed to pdfjs
 * — it takes the buffer over and would otherwise leave the original detached.
 */
export async function openPdfBytes(bytes: Uint8Array): Promise<RenderablePdf> {
  return getDocument({
    data: bytes.slice(),
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONT_URL,
    isEvalSupported: false,
  }).promise;
}

/** Page proportions, so a placeholder can hold the right space before paint. */
export async function getPdfPageAspect(pdf: RenderablePdf, pageNumber: number): Promise<number> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  return viewport.height / viewport.width;
}

/**
 * Paint one page into `canvas`, sized to `cssWidth` CSS pixels wide.
 *
 * Returns `{ done, cancel }` rather than a bare promise: page renders are
 * interruptible and MUST be stopped when the viewer pages away or resizes, or
 * two paints end up racing for the same canvas and the loser leaves a half-drawn
 * page on screen. `cancel` is safe to call at any point, including before the
 * page has even been fetched.
 */
export function renderPdfPage(
  pdf: RenderablePdf,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  cssWidth: number,
): { done: Promise<void>; cancel: () => void } {
  let cancelled = false;
  let task: { cancel: () => void; promise: Promise<void> } | null = null;

  const done = (async () => {
    const page = await pdf.getPage(pageNumber);
    if (cancelled) return;

    const base = page.getViewport({ scale: 1 });
    const dpr = Math.min(
      MAX_DEVICE_PIXEL_RATIO,
      typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
    );
    const viewport = page.getViewport({ scale: (cssWidth / base.width) * dpr });

    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${Math.round(viewport.height / dpr)}px`;

    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas 2d context unavailable");
    // pdf.js draws onto transparency; the page stock is white.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    task = page.render({ canvasContext: context, viewport });
    try {
      await task.promise;
    } catch (error) {
      // A cancelled render is the expected outcome of paging away, not a failure.
      if ((error as { name?: string })?.name !== "RenderingCancelledException") throw error;
    }
  })();

  return {
    done,
    cancel: () => {
      cancelled = true;
      task?.cancel();
    },
  };
}

export type HighlightRect = { x: number; y: number; width: number; height: number };

/**
 * Where `quote` sits on a rendered page, as boxes in CSS pixels for a page
 * drawn `cssWidth` wide, read from the page's own text layer. Also returns the
 * page's text so the caller can check it is the page it expected. No boxes when
 * the quote is not on the page exactly - the caller then shows no highlight.
 */
export async function findQuoteOnPage(
  pdf: RenderablePdf,
  pageNumber: number,
  quotes: string[],
  cssWidth: number,
  // Highlight every quote found, not just the first (related passages).
  all = false,
): Promise<{ rects: HighlightRect[]; pageText: string }> {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: cssWidth / base.width });
  const content = await page.getTextContent();

  type Run = { str: string; transform: number[]; width: number; start: number };
  const runs: Run[] = [];
  let pageText = "";
  for (const item of content.items as {
    str?: string;
    transform?: number[];
    width?: number;
    hasEOL?: boolean;
  }[]) {
    if (typeof item.str !== "string" || !item.transform) continue;
    runs.push({
      str: item.str,
      transform: item.transform,
      width: item.width ?? 0,
      start: pageText.length,
    });
    pageText += item.str + (item.hasEOL ? "\n" : "");
  }

  const found: HighlightRect[] = [];
  for (const quote of quotes) {
    const range = findQuote(pageText, quote);
    if (!range) continue;
    const rects = found;
    for (const run of runs) {
      const end = run.start + run.str.length;
      if (end <= range.start || run.start >= range.end || run.str.length === 0) continue;
      const from = Math.max(0, range.start - run.start) / run.str.length;
      const to = Math.min(run.str.length, range.end - run.start) / run.str.length;
      const tx = Util.transform(viewport.transform, run.transform);
      const height = Math.hypot(tx[2], tx[3]);
      const width = run.width * viewport.scale;
      rects.push({
        x: tx[4] + width * from,
        y: tx[5] - height,
        width: Math.max(2, width * (to - from)),
        height: height * 1.15,
      });
    }
    if (rects.length && !all) return { rects, pageText };
  }
  return { rects: found, pageText };
}
