// Under a grounded answer (redesign phase 1): "Where it is in your file" rows
// that open the page reader, and two ways to keep studying exactly those
// pages - a practice set, or a Last Minute sheet.

import { useNavigate } from "@tanstack/react-router";
import { BookOpen, ChevronRight, Loader2 } from "lucide-react";
import { memo, useState } from "react";
import { toast } from "sonner";
import { samePage, useActiveSourcePage, useOpenPageReader } from "@/components/page-reader";
import { useAuth, type Profile } from "@/lib/auth-context";
import { findFile, studyDocumentsForPages } from "@/lib/page-text";
import { chipLabel, displayTitle, type SourcePage } from "@/lib/source-pages";

const PRACTICE_COUNT = 10;

function shorten(text: string, max = 110): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** "FROM YOUR FILES  Davidson's · 3 pages found", above the answer. */
export function FromYourFiles({ pages }: { pages: SourcePage[] }) {
  const titles = [...new Set(pages.map((p) => displayTitle(p.doc)))];
  return (
    <div className="gd-from-files">
      <span className="gd-from-files-tag">FROM YOUR FILES</span>
      <span className="gd-from-files-meta">
        {titles.join(", ")} · {pages.length} page{pages.length === 1 ? "" : "s"} found
      </span>
    </div>
  );
}

/** A page chip inside the answer text. */
export function PageChip({ pages, index }: { pages: SourcePage[]; index: number }) {
  const open = useOpenPageReader();
  const active = useActiveSourcePage();
  const page = pages[index];
  if (!page) return null;
  return (
    <button
      type="button"
      className="gd-page-chip"
      aria-pressed={samePage(active, page)}
      aria-label={`Open ${chipLabel(page)} of ${displayTitle(page.doc)}`}
      onClick={() => open(pages, index)}
    >
      <BookOpen className="gd-page-chip-icon" aria-hidden="true" />
      {chipLabel(page)}
    </button>
  );
}

export const AnswerSources = memo(function AnswerSources({
  pages,
  profile,
}: {
  pages: SourcePage[];
  profile: Profile;
}) {
  const open = useOpenPageReader();
  const active = useActiveSourcePage();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [practising, setPractising] = useState(false);
  const [saving, setSaving] = useState(false);
  const multiFile = new Set(pages.map((p) => p.doc.toLowerCase())).size > 1;

  const practice = async () => {
    if (!user || practising) return;
    setPractising(true);
    const id = toast.loading("Reading these pages…");
    try {
      const documents = await studyDocumentsForPages(pages);
      if (documents.length === 0) {
        toast.error("Couldn't find these pages in your library.", { id });
        return;
      }
      const { createStraightInSession } = await import("@/lib/studybody-data");
      const first = documents[0]!;
      const pageList = pages.map((p) => p.pdf).join(", ");
      const created = await createStraightInSession({
        userId: user.id,
        profile,
        title: `${displayTitle(first.file_name)} · pages ${pageList}`.slice(0, 120),
        documentIds: documents.map((d) => d.id),
        docsMeta: [],
        count: PRACTICE_COUNT,
        questionType: "mixed",
        difficulty: "medium",
        documentsOverride: documents,
        onStage: (stage) =>
          toast.loading(
            stage === "reading"
              ? "Reading these pages…"
              : stage === "writing"
                ? "Writing questions from these pages…"
                : "Saving your set…",
            { id },
          ),
      });
      toast.success("Practice set ready", { id });
      void navigate({
        to: "/app/practice",
        search: { plan: created.planId, session: created.sessionId },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't build the practice set.", {
        id,
      });
    } finally {
      setPractising(false);
    }
  };

  const lastMinute = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const byFile = new Map<string, number[]>();
      for (const page of pages) {
        const file = await findFile(page.doc);
        if (!file) continue;
        byFile.set(file.id, [...(byFile.get(file.id) ?? []), page.pdf]);
      }
      if (byFile.size === 0) {
        toast.error("Couldn't find these pages in your library.");
        return;
      }
      const spec = [...byFile].map(([id, list]) => `${id}:${list.join(",")}`).join(";");
      void navigate({ to: "/app/last-minute", search: { pages: spec } });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="gd-source-rows">
      <p className="gd-label">Where it is in your file</p>
      {pages.map((page, i) => (
        <button
          key={`${page.doc}#${page.pdf}`}
          type="button"
          className="gd-source-row"
          aria-pressed={samePage(active, page)}
          onClick={() => open(pages, i)}
        >
          <span className="gd-source-row-text">
            <span className="gd-source-row-topic">
              {page.quotes[0] ? `“${shorten(page.quotes[0])}”` : `Page ${page.book ?? page.pdf}`}
            </span>
            <span className="gd-source-row-what">
              {multiFile || !page.quotes[0] ? displayTitle(page.doc) : "Quoted in this answer"} ·{" "}
              {chipLabel(page)}
            </span>
          </span>
          <span className="gd-row-open" aria-hidden="true">
            <BookOpen className="h-4 w-4" />
            Show on page
            <ChevronRight className="h-4 w-4" />
          </span>
        </button>
      ))}
      <div className="gd-answer-actions">
        <button
          type="button"
          className="gd-reader-btn"
          onClick={practice}
          disabled={practising || !user}
        >
          {practising && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Practice questions from these pages
        </button>
        <button type="button" className="gd-reader-btn" onClick={lastMinute} disabled={saving}>
          Save as Last Minute sheet
        </button>
      </div>
    </div>
  );
});
