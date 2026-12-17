// The page reader (redesign phase 1): opens beside an answer on desktop and as
// a bottom sheet on phones, showing a page the answer cited with the quoted
// passage highlighted.
//
// Two views of a page, both real:
// - Text (default): the page's text as G&D stored it from the student's upload.
//   Uploads keep text only, so this is what exists for every file.
// - Page: when the student opens their own copy of the PDF ("Open the full PDF
//   here"), pdf.js draws the actual page and the highlight is placed from that
//   page's text layer. The file stays on the device; nothing is uploaded. This
//   browser remembers it (local-pdfs.ts), so every later citation from that
//   book opens straight onto the real page.
// A highlight is drawn only where the quoted words are found exactly. Never a
// guess.

import { ChevronLeft, ChevronRight, Copy, FileUp, Loader2, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";
import { relatedPassages, type Range } from "@/lib/page-text-match";
import {
  findFile,
  findQuote,
  loadPageText,
  type LibraryFile,
  type PageText,
} from "@/lib/page-text";
import { forgetLocalPdf, loadLocalPdf, saveLocalPdf } from "@/lib/local-pdfs";
import type { HighlightRect, RenderablePdf } from "@/lib/pdf-render";
import { citationText, displayTitle, type SourcePage } from "@/lib/source-pages";
import "./page-reader.css";

type ReaderState = { pages: SourcePage[]; index: number };

const OpenContext = createContext<(pages: SourcePage[], index: number) => void>(() => {});
const ActiveContext = createContext<SourcePage | null>(null);
const StateContext = createContext<{
  state: ReaderState | null;
  setIndex: (index: number) => void;
  close: () => void;
}>({ state: null, setIndex: () => {}, close: () => {} });

/** Open the reader on `pages[index]`. Stable for the provider's lifetime. */
export function useOpenPageReader() {
  return useContext(OpenContext);
}

/** The page the reader is showing, for marking the matching chip or row. */
export function useActiveSourcePage() {
  return useContext(ActiveContext);
}

export function samePage(a: SourcePage | null, b: SourcePage): boolean {
  return Boolean(a && a.pdf === b.pdf && a.doc.toLowerCase() === b.doc.toLowerCase());
}

export function PageReaderProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ReaderState | null>(null);
  const open = useCallback((pages: SourcePage[], index: number) => {
    if (pages.length === 0) return;
    setState({ pages, index: Math.max(0, Math.min(index, pages.length - 1)) });
  }, []);
  const setIndex = useCallback((index: number) => setState((s) => (s ? { ...s, index } : s)), []);
  const close = useCallback(() => setState(null), []);
  const control = useMemo(() => ({ state, setIndex, close }), [state, setIndex, close]);
  const active = state ? state.pages[state.index]! : null;
  return (
    <OpenContext.Provider value={open}>
      <ActiveContext.Provider value={active}>
        <StateContext.Provider value={control}>{children}</StateContext.Provider>
      </ActiveContext.Provider>
    </OpenContext.Provider>
  );
}

function useIsDesktop(): boolean {
  const query = "(min-width: 1024px)";
  const [desktop, setDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setDesktop(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desktop;
}

/**
 * Place once, as the last child of the chat page's row: a column beside the
 * conversation on desktop, a bottom sheet on smaller screens.
 */
export function PageReaderPanel() {
  const { state, setIndex, close } = useContext(StateContext);
  const desktop = useIsDesktop();

  useEffect(() => {
    if (!state || !desktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, desktop, close]);

  if (!state) return null;
  const body = <ReaderBody state={state} setIndex={setIndex} close={close} />;
  if (desktop) {
    return (
      <aside className="gd-reader" aria-label="Page reader">
        {body}
      </aside>
    );
  }
  return (
    <Drawer open onOpenChange={(next) => !next && close()}>
      <DrawerContent className="gd-reader-sheet" aria-label="Page reader">
        <DrawerTitle className="sr-only">Page reader</DrawerTitle>
        <DrawerDescription className="sr-only">
          A page from your file that this answer used.
        </DrawerDescription>
        <div className="gd-reader-sheet-body">{body}</div>
      </DrawerContent>
    </Drawer>
  );
}

// Files open in this session, by library file name, so stepping between pages
// of the same book does not re-read storage. The bytes themselves are
// remembered across visits by local-pdfs.ts.
const openedPdfs = new Map<string, RenderablePdf>();

function ReaderBody({
  state,
  setIndex,
  close,
}: {
  state: ReaderState;
  setIndex: (index: number) => void;
  close: () => void;
}) {
  const page = state.pages[state.index]!;
  const total = state.pages.length;
  const [file, setFile] = useState<LibraryFile | null | undefined>(undefined);
  const [text, setText] = useState<PageText | null>(null);
  const [failed, setFailed] = useState(false);
  const [pdf, setPdf] = useState<RenderablePdf | null>(null);
  const [opening, setOpening] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [showText, setShowText] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let live = true;
    setFile(undefined);
    setText(null);
    setFailed(false);
    (async () => {
      try {
        const found = await findFile(page.doc);
        if (!live) return;
        setFile(found);
        const inMemory = found ? (openedPdfs.get(found.file_name) ?? null) : null;
        setPdf(inMemory);
        if (!found) return;
        if (!inMemory) void restorePdf(found);
        const loaded = await loadPageText(found.id, page.pdf);
        if (live) setText(loaded);
      } catch {
        if (live) setFailed(true);
      }
    })();
    // A PDF this browser remembers from an earlier visit: open it without
    // asking, so the real page shows on its own.
    async function restorePdf(found: LibraryFile) {
      setRestoring(true);
      try {
        const bytes = await loadLocalPdf(found.file_name);
        if (!bytes || !live) return;
        const { openPdfBytes } = await import("@/lib/pdf-render");
        const doc = await openPdfBytes(bytes);
        openedPdfs.set(found.file_name, doc);
        if (live) setPdf(doc);
      } catch {
        // A remembered file that no longer opens is dropped, not retried.
        void forgetLocalPdf(found.file_name);
      } finally {
        if (live) setRestoring(false);
      }
    }
    return () => {
      live = false;
    };
  }, [page.doc, page.pdf]);

  // Focus the page heading when the reader opens or moves, so keyboard and
  // screen-reader users land on what changed.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [state.index, page.doc]);

  const title = displayTitle(file?.file_name ?? page.doc);
  const bookPage = page.book ?? text?.bookPage ?? null;

  const copyCitation = async () => {
    try {
      await navigator.clipboard.writeText(citationText(title, { pdf: page.pdf, book: bookPage }));
      toast.success("Citation copied");
    } catch {
      toast.error("Couldn't copy - your browser blocked the clipboard.");
    }
  };

  const openPdf = async (picked: File | undefined) => {
    if (!picked || !file) return;
    setOpening(true);
    try {
      const { openPdfBytes } = await import("@/lib/pdf-render");
      const doc = await openPdfBytes(new Uint8Array(await picked.arrayBuffer()));
      if (page.pdf > doc.numPages) {
        toast.error(`That PDF has ${doc.numPages} pages, so it can't be this file.`);
        return;
      }
      openedPdfs.set(file.file_name, doc);
      setPdf(doc);
      setShowText(false);
      if (await saveLocalPdf(file.file_name, picked)) {
        toast.success("Saved on this computer. Pages from this book will open here from now on.");
      }
    } catch {
      toast.error("Couldn't open that file as a PDF.");
    } finally {
      setOpening(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="gd-reader-body">
      <div className="gd-reader-head">
        <div className="gd-reader-title">
          <span className="gd-reader-file">{title}</span>
          <span ref={headingRef} tabIndex={-1} className="gd-reader-page" aria-live="polite">
            PDF page {page.pdf}
            {bookPage !== null && <span> · book page {bookPage}</span>}
          </span>
        </div>
        <div className="gd-reader-nav">
          {total > 1 && (
            <>
              <button
                type="button"
                className="gd-reader-icon"
                aria-label="Previous source page"
                onClick={() => setIndex((state.index - 1 + total) % total)}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="gd-reader-icon"
                aria-label="Next source page"
                onClick={() => setIndex((state.index + 1) % total)}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}
          <button
            type="button"
            className="gd-reader-icon"
            aria-label="Close page reader"
            onClick={close}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {file === null ? (
        <p className="gd-reader-note">
          G&amp;D couldn&apos;t find &ldquo;{page.doc}&rdquo; in your library. It may have been
          renamed or deleted.
        </p>
      ) : failed ? (
        <p className="gd-reader-note">Couldn&apos;t load this page. Check your connection.</p>
      ) : pdf && file && !showText ? (
        <PdfPage
          key={`${file.id}#${page.pdf}`}
          pdf={pdf}
          pageNumber={page.pdf}
          page={page}
          storedText={text?.text ?? ""}
        />
      ) : restoring && !showText ? (
        <div className="gd-paper" aria-busy="true">
          <p className="gd-paper-empty">Opening your PDF…</p>
        </div>
      ) : (
        <TextPage key={`${page.doc}#${page.pdf}`} page={page} text={text} bookPage={bookPage} />
      )}

      <div className="gd-reader-actions">
        {file && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void openPdf(e.target.files?.[0])}
            />
            {pdf ? (
              <>
                <button
                  type="button"
                  className="gd-reader-btn"
                  data-primary={showText ? "" : undefined}
                  onClick={() => setShowText((v) => !v)}
                >
                  {showText ? "Show the real page" : "Show page text"}
                </button>
                <button
                  type="button"
                  className="gd-reader-btn"
                  onClick={() => {
                    openedPdfs.delete(file.file_name);
                    void forgetLocalPdf(file.file_name);
                    setPdf(null);
                    toast.success("Removed from this computer");
                  }}
                >
                  Forget this PDF
                </button>
              </>
            ) : (
              <button
                type="button"
                className="gd-reader-btn"
                data-primary=""
                disabled={opening}
                onClick={() => inputRef.current?.click()}
              >
                {opening ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <FileUp className="h-4 w-4" aria-hidden="true" />
                )}
                Open the full PDF here
              </button>
            )}
          </>
        )}
        <button type="button" className="gd-reader-btn" onClick={copyCitation}>
          <Copy className="h-4 w-4" aria-hidden="true" />
          Copy citation
        </button>
      </div>
    </div>
  );
}

function TextPage({
  page,
  text,
  bookPage,
}: {
  page: SourcePage;
  text: PageText | null;
  bookPage: number | null;
}) {
  const { ranges, exact } = useHighlights(text?.text ?? "", page);
  const range = ranges[0] ?? null;
  const markRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // Only brings the passage into view when it is off-screen, and never
    // pulls the reader's own header out of sight.
    markRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [range]);

  if (!text) {
    return (
      <div className="gd-paper" aria-busy="true">
        <p className="gd-paper-empty">Opening the page…</p>
      </div>
    );
  }
  if (!text.text) {
    return (
      <div className="gd-paper">
        <p className="gd-paper-empty">No text was stored for this page of your file.</p>
      </div>
    );
  }

  // Line breaks inside a paragraph are where the PDF wrapped, not the author:
  // shown as spaces. Same length, so the highlight's offsets still line up.
  const flat = text.text.replace(/(?<!\n)\n(?!\n)/g, " ");
  const paragraphs: { start: number; end: number }[] = [];
  const re = /\n{2,}/g;
  let at = 0;
  for (const m of flat.matchAll(re)) {
    paragraphs.push({ start: at, end: m.index ?? at });
    at = (m.index ?? at) + m[0].length;
  }
  paragraphs.push({ start: at, end: flat.length });

  let markPlaced = false;
  return (
    <>
      <div className="gd-paper">
        <div className="gd-paper-meta">
          <span>PDF {page.pdf}</span>
          {bookPage !== null && <span>Page {bookPage}</span>}
        </div>
        {paragraphs.map((p) => {
          const body = flat.slice(p.start, p.end);
          const inside = ranges.filter((r) => r.end > p.start && r.start < p.end);
          if (inside.length === 0) return <p key={p.start}>{body}</p>;
          const pieces: ReactNode[] = [];
          let at = 0;
          for (const r of inside) {
            const from = Math.max(r.start, p.start) - p.start;
            const to = Math.min(r.end, p.end) - p.start;
            if (from > at) pieces.push(body.slice(at, from));
            const first = !markPlaced;
            markPlaced = true;
            pieces.push(
              <mark key={from} ref={first ? markRef : undefined} className="gd-hl">
                {body.slice(from, to)}
              </mark>,
            );
            at = to;
          }
          pieces.push(body.slice(at));
          return <p key={p.start}>{pieces}</p>;
        })}
      </div>
      <p className="gd-reader-note">
        {range
          ? exact
            ? "The text of this page from your file, with the passage the answer quoted."
            : "The text of this page from your file. Highlighted: the sentences the answer drew on."
          : "The text of this page from your file."}{" "}
        Figures and layout aren&apos;t stored. Open your PDF to see the page itself.
      </p>
    </>
  );
}

/**
 * What to highlight on a page: the answer's exact quotes when they are on it
 * (exact), otherwise up to three of the page's sentences that best match what
 * the answer said from this page.
 */
function useHighlights(text: string, page: SourcePage): { ranges: Range[]; exact: boolean } {
  return useMemo(() => {
    if (!text) return { ranges: [], exact: false };
    for (const quote of page.quotes) {
      const found = findQuote(text, quote);
      if (found) return { ranges: [found], exact: true };
    }
    return { ranges: relatedPassages(text, page.context), exact: false };
  }, [text, page.quotes, page.context]);
}

function squash(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function PdfPage({
  pdf,
  pageNumber,
  page,
  storedText,
}: {
  pdf: RenderablePdf;
  pageNumber: number;
  page: SourcePage;
  storedText: string;
}) {
  // The answer's exact quotes when they are on the page; otherwise the
  // page's own sentences that match what the answer said, found in the stored
  // text and then located on the drawn page.
  const { ranges, exact } = useHighlights(storedText, page);
  const quotes = useMemo(
    () => (exact ? page.quotes : ranges.map((r) => storedText.slice(r.start, r.end))),
    [exact, page.quotes, ranges, storedText],
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const [rects, setRects] = useState<HighlightRect[]>([]);
  const [status, setStatus] = useState<"drawing" | "ready" | "mismatch" | "error">("drawing");

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // A fresh canvas for every paint: pdf.js refuses a second render on a
    // canvas whose previous render is still being cancelled.
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `PDF page ${pageNumber}`);
    let cancel = () => {};
    let live = true;
    (async () => {
      try {
        const { renderPdfPage, findQuoteOnPage } = await import("@/lib/pdf-render");
        if (!live) return;
        wrap.querySelector("canvas")?.remove();
        wrap.prepend(canvas);
        const width = Math.max(240, Math.floor(wrap.clientWidth));
        const render = renderPdfPage(pdf, pageNumber, canvas, width);
        cancel = render.cancel;
        const [found] = await Promise.all([
          findQuoteOnPage(pdf, pageNumber, quotes, width, !exact),
          render.done,
        ]);
        if (!live) return;
        // Is this the same page G&D read? Look for a stretch of the stored text
        // on the drawn page. Without it the student may have picked another
        // book, and a highlight there would point at the wrong source.
        const stored = squash(storedText);
        const sample = stored.slice(
          Math.max(0, Math.floor(stored.length / 2) - 20),
          Math.floor(stored.length / 2) + 20,
        );
        if (sample.length >= 20 && !squash(found.pageText).includes(sample)) {
          setRects([]);
          setStatus("mismatch");
          return;
        }
        setRects(found.rects);
        setStatus("ready");
      } catch (error) {
        console.error("page reader: draw page", error);
        if (live) setStatus("error");
      }
    })();
    return () => {
      live = false;
      cancel();
    };
  }, [pdf, pageNumber, quotes, storedText, exact]);

  return (
    <>
      <div ref={wrapRef} className="gd-canvas-wrap" aria-busy={status === "drawing"}>
        {rects.map((r, i) => (
          <span
            key={i}
            className="gd-hl-box"
            aria-hidden="true"
            style={{
              left: r.x,
              top: r.y,
              width: r.width,
              height: r.height,
              animationDelay: `${250 + Math.min(i, 6) * 70}ms`,
            }}
          />
        ))}
      </div>
      <p className="gd-reader-note">
        {status === "drawing"
          ? "Drawing the page…"
          : status === "error"
            ? "Couldn't draw this page."
            : status === "mismatch"
              ? "This page doesn't match the text G&D has for this file. Check you opened the same book."
              : rects.length
                ? exact
                  ? "The page from your PDF, with the passage the answer quoted."
                  : "The page from your PDF. Highlighted: the sentences the answer drew on."
                : "The page from your PDF. Nothing on it clearly matches the answer's words, so nothing is highlighted."}
      </p>
    </>
  );
}
