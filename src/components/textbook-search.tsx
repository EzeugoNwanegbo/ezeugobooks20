// The Library's textbook search: a large, always-visible bar for the books
// G&D already holds (built-in and shared by students). Adding one copies it
// into the student's library ready to study - nothing to upload or process.

import { BookOpen, Check, Loader2, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { displayTitle } from "@/lib/source-pages";
import {
  addSharedTextbook,
  findSharedTextbooks,
  type SharedTextbook,
} from "@/lib/textbook-sharing";

export function TextbookSearch({
  folderId,
  onAdded,
}: {
  /** Where an added book goes: the folder picked for uploads, or none. */
  folderId: string | null;
  onAdded: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SharedTextbook[] | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const q = query.trim();

  useEffect(() => {
    if (q.length < 2) {
      setResults(null);
      return;
    }
    let live = true;
    setResults(null);
    const timer = window.setTimeout(async () => {
      const rows = await findSharedTextbooks(q);
      if (live) setResults(rows);
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [q]);

  const add = async (book: SharedTextbook) => {
    setAdding(book.id);
    try {
      await addSharedTextbook(book.id, folderId);
      setResults((rows) =>
        rows ? rows.map((r) => (r.id === book.id ? { ...r, in_my_library: true } : r)) : rows,
      );
      toast.success(`"${displayTitle(book.file_name)}" is in your library`, {
        description: "Ready to study now - no upload needed.",
      });
      onAdded();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't add that book.");
    } finally {
      setAdding(null);
    }
  };

  return (
    <section className="gd-textbook-search" aria-label="Find a textbook">
      <div className="gd-textbook-search-head">
        <h2>Check if we have your textbook</h2>
        <p>
          G&amp;D has a small shelf of shared textbooks, and it grows as students share. If yours is
          there, add it in one tap.
        </p>
      </div>
      <label className="gd-textbook-search-bar">
        <Search className="h-5 w-5 shrink-0" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by book title"
          aria-label="Search G&D's textbooks"
          enterKeyHint="search"
        />
        {query && (
          <button type="button" onClick={() => setQuery("")} aria-label="Clear search">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </label>

      {q.length >= 2 && (
        <div className="gd-textbook-results" aria-live="polite">
          {results === null ? (
            <p className="gd-textbook-results-note">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Searching…
            </p>
          ) : results.length === 0 ? (
            <p className="gd-textbook-results-note">
              We don&apos;t have &ldquo;{q}&rdquo; yet. Upload it below and it&apos;s ready to study
              in a minute or two.
            </p>
          ) : (
            results.map((book) => (
              <div key={book.id} className="gd-textbook-result">
                <span className="gd-textbook-result-icon" aria-hidden="true">
                  <BookOpen className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold" title={book.file_name}>
                    {displayTitle(book.file_name)}
                  </span>
                  {book.page_count ? (
                    <span className="block text-xs text-muted-foreground">
                      {book.page_count} pages · ready to study
                    </span>
                  ) : null}
                </span>
                {book.in_my_library ? (
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-leaf">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" /> In your library
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={adding !== null}
                    onClick={() => void add(book)}
                    className="btn-pop inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-60"
                  >
                    {adding === book.id && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    Add to my library
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
