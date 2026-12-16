// "Find a textbook": search the books other students have shared and add one
// to your own library instantly - no upload, no waiting for it to process.

import { BookOpen, Check, Loader2, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { displayTitle } from "@/lib/source-pages";
import {
  addSharedTextbook,
  findSharedTextbooks,
  type SharedTextbook,
} from "@/lib/textbook-sharing";

export function FindTextbookDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SharedTextbook[] | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setResults(null);
    const timer = window.setTimeout(async () => {
      const rows = await findSharedTextbooks(query.trim());
      if (live) setResults(rows);
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const add = async (book: SharedTextbook) => {
    setAdding(book.id);
    try {
      await addSharedTextbook(book.id);
      setResults((rows) =>
        rows ? rows.map((r) => (r.id === book.id ? { ...r, in_my_library: true } : r)) : rows,
      );
      toast.success(`Added "${displayTitle(book.file_name)}"`, {
        description: "It's in your library and ready to study.",
      });
      onAdded();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't add that book.");
    } finally {
      setAdding(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Find a textbook</DialogTitle>
          <DialogDescription>
            Books other G&amp;D students have shared. Add one and it&apos;s ready straight away - no
            upload.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2">
          <Search className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title, e.g. Guyton, Hutchison, Davidson"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            aria-label="Search shared textbooks"
          />
        </label>
        <div className="max-h-[50vh] space-y-2 overflow-y-auto">
          {results === null ? (
            <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Searching…
            </p>
          ) : results.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              {query.trim()
                ? "No shared book matches that yet. Upload yours - if you share textbooks, the next student won't have to."
                : "No shared books yet."}
            </p>
          ) : (
            results.map((book) => (
              <div
                key={book.id}
                className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-pop/10 text-pop">
                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold" title={book.file_name}>
                    {displayTitle(book.file_name)}
                  </div>
                  {book.page_count ? (
                    <div className="text-xs text-muted-foreground">{book.page_count} pages</div>
                  ) : null}
                </div>
                {book.in_my_library ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-leaf">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" /> In your library
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={adding !== null}
                    onClick={() => void add(book)}
                    className="btn-pop inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                  >
                    {adding === book.id && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    Add
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
