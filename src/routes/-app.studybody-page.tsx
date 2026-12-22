import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { BrainCircuit, Check, ChevronRight, FileText, Play, Plus, Search, Zap } from "lucide-react";
import { StageProgress, type ProgressStage } from "@/components/stage-progress";
import { ChallengeFriendButton } from "@/components/challenge-friend-button";
import { friendList, socialEnabled, MAX_CHALLENGE_QUESTIONS } from "@/lib/social";
import { TimerPicker } from "@/components/timer-picker";
import { chosenTimerSeconds, timerChoiceBlocker, useTimerChoice } from "@/lib/use-timer-choice";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth-context";
import { takeLastMinuteForCoach } from "@/lib/last-minute-handoff";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { difficultyLabel } from "@/lib/question-difficulty";
import "@/study-pages.css";
import {
  createStraightInSession,
  db,
  straightInSplit,
  folderName,
  loadPreferredStraightInType,
  MAX_GENERATED_QUESTIONS,
  STRAIGHT_IN_TYPES,
  type DocRow,
  type PlanRow,
  type StraightInStage,
  type StraightInType,
} from "@/lib/studybody-data";

// Above this many pages a file is treated as a textbook: the student must say
// which part to be questioned on. A whole textbook sampled evenly gives a thin,
// scattered set; topic retrieval is what puts the right pages in front of the AI.
const TOPIC_REQUIRED_PAGES = 100;

// The presets, plus a Custom box for anything in between or at the edges.
// MAX_GENERATED_QUESTIONS is imported rather than repeated: the practice screen,
// this screen and the Edge Function all have to agree on the ceiling, and three
// copies of 40 is three chances to disagree.
const STRAIGHT_IN_COUNTS = [10, 20, 30, MAX_GENERATED_QUESTIONS];

function clampStraightCount(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(Math.max(Math.round(value), 1), MAX_GENERATED_QUESTIONS);
}

// The style of question, chosen on the same step as the count so going straight
// in stays one decision point. "flashcard" is not here on purpose — see the note
// on createStraightInSession's `questionType`.
const STRAIGHT_IN_TYPE_LABEL: Record<StraightInType, string> = {
  mcq: "MCQ",
  essay: "Written",
  mixed: "Mixed",
};

/** Lower-case-safe wording for sentences: "20 MCQ questions", "a written set". */
const STRAIGHT_IN_TYPE_NOUN: Record<StraightInType, string> = {
  mcq: "MCQ",
  essay: "written",
  mixed: "mixed",
};

// The two long waits, named for the work that is actually happening. Each label
// belongs to one awaited call, and the step only moves when that call returns.
const STRAIGHT_IN_STAGES: readonly ProgressStage[] = [
  { key: "reading", label: "Reading across your files" },
  {
    key: "writing",
    label: "Writing your questions",
    note: "The long part. Larger sets take a little longer to build from your files.",
  },
  { key: "saving", label: "Saving your set" },
];

const STRAIGHT_IN_STAGE_INDEX: Record<StraightInStage, number> = {
  reading: 0,
  writing: 1,
  saving: 2,
};

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// How many file chips to show before the list folds. A student with three
// files should never see a "show all" control; a student with forty should
// never get a wall of chips they have to scroll past to reach the button.
const DOC_PREVIEW_COUNT = 8;

// How many roadmaps the Continue row shows before folding.
const PLAN_PREVIEW_COUNT = 4;

/**
 * One step of the build flow.
 *
 * The old page stacked five uppercase micro-labels ("How do you want to
 * study?", "What are you learning?", "How many, and what kind?", "Difficulty",
 * "Sources") down a single tall card, so every option looked equally urgent and
 * the Build button sat below all of them. Numbering the three real decisions
 * and indenting their controls under each one gives the card a shape you can
 * scan, without adding a sentence of explanation anywhere.
 */
function Step({
  n,
  label,
  hint,
  children,
}: {
  n: number;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="gd-study-step space-y-3.5">
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-pop/15 bg-pop/10 text-xs font-semibold tabular-nums text-pop">
          {n}
        </span>
        <span className="text-sm font-semibold tracking-[-0.01em]">{label}</span>
        {hint && <span className="ml-auto text-xs text-muted-foreground">{hint}</span>}
      </div>
      <div className="sm:pl-9">{children}</div>
    </div>
  );
}

export function StudyBodyPage() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [planTitle, setPlanTitle] = useState("");
  // A Last Minute master note handed over from that page. When present (and no
  // topic is typed) the questions are written from the note itself.
  const [handoffNote, setHandoffNote] = useState("");
  // A free-text steer for the generator: "ask me about the mechanisms, not the
  // definitions", "stick to chapter 4", "exam-style only".
  //
  // Distinct from topicFocus above, and never shown at the same time as it.
  // topicFocus RESTRICTS a roadmap to one topic and is required when that scope
  // is picked; this only WEIGHTS what gets asked and is always optional. Showing
  // both at once would put two free-text boxes in one step and leave the student
  // to work out which one narrows the material.
  const [aiNote, setAiNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [straightCount, setStraightCount] = useState(20);
  // Whether the count is being typed rather than picked. Presentational only -
  // straightCount is the single source of truth either way, so the Start button
  // and the timer read the same number whichever control set it.
  const [straightCustom, setStraightCustom] = useState(false);
  // "mixed" is what this flow has always built, so it stays the fallback. It is
  // replaced below by the student's own last-used style when we know one.
  const [straightType, setStraightType] = useState<StraightInType>("mixed");
  // Mixed sets: how many of the questions are written cards. Null = the default
  // split for the chosen size, until the student types their own number.
  const [straightEssay, setStraightEssay] = useState<number | null>(null);
  const [straightDifficulty, setStraightDifficulty] = useState<"medium" | "hard">("medium");
  // Which real step the build is on, and the failure that stopped it.
  const [stageIndex, setStageIndex] = useState(0);
  const [stageError, setStageError] = useState<string | null>(null);
  // A set that has just been built and is being OFFERED rather than opened, so
  // there is somewhere to put "challenge a friend" beside "start practising".
  // Only ever set when the set is challengeable - see canOfferChallenge below -
  // so for everyone else this flow still goes straight into the questions.
  const [builtSet, setBuiltSet] = useState<{
    planId: string;
    sessionId: string;
    title: string;
  } | null>(null);
  const [hasFriends, setHasFriends] = useState(false);
  // Purely presentational folds. Neither changes what gets built.
  const [showAllDocs, setShowAllDocs] = useState(false);
  const [docQuery, setDocQuery] = useState("");
  const [showAllPlans, setShowAllPlans] = useState(false);

  const timer = useTimerChoice(straightCount);
  // The clock rides on the sets that keep an elapsed time — the same rule the
  // practice screen uses. A written-answer set has no such clock, so offering a
  // timer there would show a countdown that could never pay out.
  const straightSupportsTimer = straightType !== "essay";

  // Does this student have anyone to challenge? ChallengeFriendButton answers
  // the same question for itself and renders nothing when the answer is no, so
  // this is not a gate on the button - it is a gate on the CARD the button sits
  // in. Without it, a student with no friends would be handed an extra "your set
  // is ready" click on the way to questions they asked for, in exchange for a
  // button that renders nothing. friendList() makes no network call at all while
  // the social flag is off, so this effect is inert rather than merely harmless.
  useEffect(() => {
    if (!socialEnabled(user)) {
      setHasFriends(false);
      return;
    }
    let active = true;
    void friendList()
      .then((rows) => {
        if (active) setHasFriends(rows.length > 0);
      })
      .catch(() => {
        // A friends list that will not load is not a reason to change Practice Questions.
        if (active) setHasFriends(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  // Every condition the server enforces on a challenge set, checked before the
  // offer is made rather than after it is refused (challenge_create raises on
  // each of these):
  //   * MCQ only - an essay has no key the server can compare against, so both
  //     scores could not be settled the same way;
  //   * at most 12 questions - MAX_CHALLENGE_QUESTIONS, mirrored from the server;
  //   * the caller's own, in progress and untouched, which a set that was built
  //     one line ago and not yet opened always is.
  const canOfferChallenge =
    straightType === "mcq" && straightCount <= MAX_CHALLENGE_QUESTIONS && hasFriends;

  // Default the style to whatever the student last finished a set in, rather
  // than to a number we picked. Silent when there is nothing to go on.
  useEffect(() => {
    if (!user) return;
    let active = true;
    loadPreferredStraightInType(user.id).then((preferred) => {
      if (active && preferred) setStraightType(preferred);
    });
    return () => {
      active = false;
    };
  }, [user]);

  const refreshDocsAndPlans = async () => {
    if (!user) return;
    const [{ data: docRows, error: docErr }, { data: planRows, error: planErr }] =
      await Promise.all([
        db
          .from("documents")
          // No extracted_text: this list only needs names and sizes, and the
          // full text of every file (textbooks included) made the page slow.
          .select("id, file_name, page_count, folder_id, folders(name)")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false }),
        db
          .from("study_plans")
          .select(
            "id, title, course_outline, source_type, source_document_ids, status, created_at, updated_at",
          )
          .eq("user_id", user.id)
          .eq("status", "active")
          .order("updated_at", { ascending: false }),
      ]);

    if (docErr) toast.error(docErr.message);
    if (planErr) {
      if (planErr.code === "PGRST205" || planErr.message.includes("study_plans")) {
        setSchemaMissing(true);
      } else {
        toast.error(planErr.message);
      }
    } else {
      setSchemaMissing(false);
    }

    setDocs((docRows as DocRow[]) ?? []);
    setPlans((planRows as PlanRow[]) ?? []);
  };

  useEffect(() => {
    refreshDocsAndPlans();
    if (user) {
      const handoff = takeLastMinuteForCoach(user.id);
      if (handoff) {
        setPlanTitle(handoff.title || "Last Minute Master Note");
        setHandoffNote(handoff.note || "");
        setSelectedDocIds(handoff.docIds ?? []);
        toast.success("Last Minute note loaded into Practice Questions");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const toggleDoc = (id: string) => {
    setSelectedDocIds((current) =>
      current.includes(id) ? current.filter((docId) => docId !== id) : [...current, id],
    );
  };

  // Straight in: no roadmap, no plan-generation call, questions from across the
  // whole of the selected files. Everything it creates is an ordinary plan +
  // topic + session, so the practice screen it lands on is unchanged.
  const startStraightIn = async () => {
    if (!user || !profile) return;
    if (schemaMissing) {
      toast.error(
        "Practice Questions tables are missing in Supabase. Apply the StudyBody migration first.",
      );
      return;
    }
    if (!selectedDocIds.length) {
      toast.error("Pick at least one file to be questioned on.");
      return;
    }
    if (needsTopic && !aiNote.trim()) {
      toast.error(
        `That is ${selectedPages} pages. Type the topic you want questions on, e.g. "brachial plexus".`,
      );
      return;
    }
    // The timer stays optional, but "on with nothing usable set" is not a choice
    // we should silently resolve into an untimed set.
    const timerProblem = straightSupportsTimer ? timerChoiceBlocker(timer) : null;
    if (timerProblem) {
      toast.error(timerProblem);
      return;
    }

    setStageIndex(0);
    setStageError(null);
    setBuiltSet(null);
    setLoading(true);
    try {
      const chosen = docs.filter((doc) => selectedDocIds.includes(doc.id));
      const focus = aiNote.trim();
      const title =
        planTitle.trim() ||
        (focus && chosen.length === 1 ? `${focus} - ${chosen[0].file_name}` : "") ||
        focus ||
        (chosen.length === 1
          ? chosen[0].file_name
          : `${chosen.length} files - ${STRAIGHT_IN_TYPE_NOUN[straightType]} set`);
      const { planId, sessionId } = await createStraightInSession({
        userId: user.id,
        profile,
        title,
        documentIds: selectedDocIds,
        docsMeta: docs,
        count: straightCount,
        questionType: straightType,
        difficulty: straightDifficulty,
        // Narrows retrieval to the matching chunks AND reaches the generator as
        // an instruction - see the student_focus note in createStraightInSession.
        topicFocus: focus || undefined,
        documentsOverride:
          handoffNote && !focus
            ? [{ id: "last-minute-note", file_name: title, folder: null, excerpt: handoffNote }]
            : undefined,
        timerSeconds: straightSupportsTimer ? chosenTimerSeconds(timer) : 0,
        essayCount: straightType === "mixed" ? mixedEssay : undefined,
        onStage: (stage) => setStageIndex(STRAIGHT_IN_STAGE_INDEX[stage]),
      });
      setSelectedDocIds([]);
      setPlanTitle("");
      setHandoffNote("");
      setAiNote("");
      if (canOfferChallenge) {
        // Hold here instead of opening the questions. This is the only moment
        // the set is guaranteed to satisfy everything challenge_create() checks:
        // it exists, it is the student's own, it is in progress, every question
        // is an MCQ, and nobody has answered anything - no study_answers rows
        // and no draftAnswers in feedback, because the practice screen has not
        // been opened yet. One click later, in Learning mode, the first answer
        // is graded and the set stops being a contest.
        setBuiltSet({ planId, sessionId, title });
        return;
      }
      navigate({ to: "/app/practice", search: { plan: planId, session: sessionId } });
    } catch (err) {
      // Both: the toast for the student who has scrolled away, and the stopped
      // progress line in place so the wait visibly ends instead of spinning on.
      const message = err instanceof Error ? err.message : "Could not build your set";
      setStageError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const selectedPages = docs
    .filter((doc) => selectedDocIds.includes(doc.id))
    .reduce((sum, doc) => sum + (doc.page_count ?? 0), 0);
  const needsTopic = selectedPages > TOPIC_REQUIRED_PAGES;
  const mixedEssay = Math.min(straightEssay ?? straightInSplit(straightCount).essay, straightCount);

  // Search matches the file name or its folder. While searching, every match
  // shows; the preview limit is only for browsing.
  const query = docQuery.trim().toLowerCase();
  const matchingDocs = query
    ? docs.filter((doc) =>
        `${doc.file_name} ${folderName(doc) || ""}`.toLowerCase().includes(query),
      )
    : docs;
  const visibleDocs =
    query || showAllDocs ? matchingDocs : matchingDocs.slice(0, DOC_PREVIEW_COUNT);
  const visiblePlans = showAllPlans ? plans : plans.slice(0, PLAN_PREVIEW_COUNT);

  return (
    <div className="gd-content-page gd-study-page min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] sm:px-6 sm:py-8 lg:px-8">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-7 overflow-x-hidden">
        <PageHeader
          eyebrow="Active recall"
          title="Practice Questions"
          subtitle="Turn what you have read into what you remember. Pick your material and get exam-style questions straight away."
          actions={
            <Link
              to="/app/library"
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-medium transition-colors hover:border-pop/40 hover:text-pop"
            >
              <Plus className="h-4 w-4" />
              Add study material
            </Link>
          }
        />

        {schemaMissing && (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-4 text-sm">
            <div className="font-semibold text-destructive">
              Practice Questions database tables are missing
            </div>
            <p className="mt-1 text-muted-foreground">
              Apply the migration{" "}
              <span className="font-mono">
                supabase/migrations/20260508000100_add_studybody.sql
              </span>{" "}
              in Supabase, then refresh this page. Question generation is paused so AI credits are
              not wasted before the tables exist.
            </p>
          </div>
        )}

        {/* Continue, first and above the builder.
            A student who already has a roadmap almost always came back to carry
            on with it, not to build another one - but the roadmap list used to
            be a sidebar column beside the build form, which put the thing they
            wanted second on a phone. */}
        {plans.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold tracking-[-0.01em]">
                Pick up where you left off
              </h2>
              <span className="text-xs text-muted-foreground tabular-nums">
                {plans.length} {plans.length === 1 ? "set" : "sets"}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {visiblePlans.map((plan) => (
                <Link
                  key={plan.id}
                  to="/app/practice"
                  search={{ plan: plan.id }}
                  className="flex min-w-0 items-center gap-3 rounded-2xl border border-border bg-surface p-4 text-left transition-colors hover:border-pop/40 hover:bg-pop/5"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-pop/10 text-pop">
                    <Play className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">{plan.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {plan.source_document_ids?.length
                        ? `${plan.source_document_ids.length} ${plan.source_document_ids.length === 1 ? "source file" : "source files"}`
                        : "Course outline"}
                      {plan.created_at ? ` \u00b7 ${formatDate(plan.created_at)}` : ""}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
            {plans.length > PLAN_PREVIEW_COUNT && (
              <button
                type="button"
                onClick={() => setShowAllPlans((value) => !value)}
                className="text-xs font-medium text-pop"
              >
                {showAllPlans ? "Show fewer" : `Show all ${plans.length}`}
              </button>
            )}
          </section>
        )}

        {/* The builder: material, then how, then the settings for that choice.
            Material comes first because both routes need it and nothing below
            can be decided without it - it used to sit at the very bottom, under
            every option, inside its own scrolling box. */}
        <section className="gd-study-panel gd-study-builder">
          <div className="gd-study-builder-heading">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-pop/10 text-pop">
              <BrainCircuit className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-xl">Build your next session</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Choose your material, then make it your own.
              </p>
            </div>
          </div>
          <div className="space-y-6">
            <Step
              n={1}
              label="Choose your material"
              hint={selectedDocIds.length ? `${selectedDocIds.length} selected` : undefined}
            >
              {docs.length === 0 ? (
                <Link
                  to="/app/library"
                  className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-pop/30 bg-pop/5 p-4 text-sm text-pop transition-colors hover:bg-pop/10"
                >
                  <span className="flex items-center gap-2">
                    <FileText className="h-4 w-4" />
                    Add your first file in Library
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </Link>
              ) : (
                <>
                  {docs.length > 1 && (
                    <label className="mb-3 flex items-center gap-2 rounded-xl border border-border bg-transparent px-3 py-2.5 transition-colors focus-within:border-pop focus-within:ring-2 focus-within:ring-pop/20">
                      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <input
                        type="search"
                        value={docQuery}
                        onChange={(event) => setDocQuery(event.target.value)}
                        placeholder="Search your files"
                        aria-label="Search your files"
                        className="w-full appearance-none bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                      />
                    </label>
                  )}
                  {query && visibleDocs.length === 0 && (
                    <p className="text-xs text-muted-foreground">No files match "{docQuery.trim()}".</p>
                  )}
                  {/* Chips that wrap, not a list that scrolls. A scrolling box
                      inside a scrolling page is the worst thing to operate on a
                      phone, and this one held the choice everything else needs. */}
                  <div className="grid gap-2 sm:grid-cols-2">
                    {visibleDocs.map((doc) => {
                      const selected = selectedDocIds.includes(doc.id);
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => toggleDoc(doc.id)}
                          title={folderName(doc) || "Uncategorised"}
                          aria-pressed={selected}
                          className={`gd-study-source inline-flex max-w-full items-center gap-2.5 rounded-xl border p-3 text-left text-xs transition-colors ${
                            selected
                              ? "border-pop/50 bg-pop/10 text-pop"
                              : "border-border text-muted-foreground hover:border-pop/30 hover:bg-foreground/[0.02]"
                          }`}
                        >
                          <FileText className="h-4 w-4 shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{doc.file_name}</span>
                            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                              {folderName(doc) || "Uncategorised"}
                            </span>
                          </span>
                          <span className="gd-study-source-check flex h-4 w-4 shrink-0 items-center justify-center rounded border border-border text-transparent">
                            <Check className="h-3 w-3" />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {!query && docs.length > DOC_PREVIEW_COUNT && (
                    <button
                      type="button"
                      onClick={() => setShowAllDocs((value) => !value)}
                      className="mt-2 text-xs font-medium text-pop"
                    >
                      {showAllDocs ? "Show fewer" : `Show all ${docs.length}`}
                    </button>
                  )}
                </>
              )}
            </Step>

            <Step
              n={2}
              label="What should the questions cover?"
              hint={needsTopic ? `Required - ${selectedPages} pages selected` : "Optional"}
            >
              <input
                value={aiNote}
                onChange={(event) => setAiNote(event.target.value)}
                placeholder={
                  needsTopic
                    ? "Type a topic or chapter, e.g. brachial plexus"
                    : "A topic or chapter, or leave blank for the whole file"
                }
                aria-label="Topic the questions should cover"
                aria-required={needsTopic}
                className={`w-full rounded-xl border bg-transparent px-3 py-2.5 text-sm outline-none transition-colors focus:border-pop focus:ring-2 focus:ring-pop/20 ${
                  needsTopic && !aiNote.trim() ? "border-pop/50" : "border-border"
                }`}
              />
              {needsTopic && (
                <p className="text-xs text-muted-foreground">
                  This is over {TOPIC_REQUIRED_PAGES} pages, so G&D needs a topic to write sharp
                  questions from the right pages.
                </p>
              )}
            </Step>

            <Step n={3} label="Your questions">
              <div className="space-y-3">
                {/* Four presets on one row, and Custom on a line of its own
                      underneath rather than as a fifth cell: at 360px a
                      five-column row leaves about sixty pixels per button,
                      which fits "40" and not "Custom". */}
                <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
                  {STRAIGHT_IN_COUNTS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={!straightCustom && straightCount === option}
                      onClick={() => {
                        setStraightCustom(false);
                        setStraightCount(option);
                      }}
                      className={`rounded-xl border px-2 py-2 text-sm font-medium tabular-nums transition-colors ${
                        !straightCustom && straightCount === option
                          ? "border-pop/50 bg-pop/10 text-pop"
                          : "border-border hover:border-pop/30 hover:bg-foreground/[0.02]"
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>

                {straightCustom ? (
                  <input
                    type="number"
                    min={1}
                    max={MAX_GENERATED_QUESTIONS}
                    value={straightCount}
                    autoFocus
                    onChange={(event) =>
                      setStraightCount(clampStraightCount(Number.parseInt(event.target.value, 10)))
                    }
                    placeholder={`How many? (1-${MAX_GENERATED_QUESTIONS})`}
                    aria-label={`Number of questions, 1 to ${MAX_GENERATED_QUESTIONS}`}
                    className="w-full rounded-xl border border-border bg-transparent px-3 py-2.5 text-sm outline-none transition-colors focus:border-pop focus:ring-2 focus:ring-pop/20"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setStraightCustom(true)}
                    className="text-xs font-medium text-pop"
                  >
                    Custom amount
                  </button>
                )}

                {/* Style and difficulty side by side: two short rows read as
                      one settings block rather than two more stacked sections. */}
                <div className="grid gap-2 sm:grid-cols-2">
                  <Segmented
                    options={STRAIGHT_IN_TYPES}
                    value={straightType}
                    onChange={setStraightType}
                    getLabel={(option) => STRAIGHT_IN_TYPE_LABEL[option]}
                    className="h-10"
                  />
                  <Segmented
                    options={["medium", "hard"] as const}
                    value={straightDifficulty}
                    onChange={setStraightDifficulty}
                    getLabel={difficultyLabel}
                    className="h-10"
                  />
                </div>

                <p className="text-xs text-muted-foreground">
                  Recall tests precise facts and distinctions. Applied tests using them in
                  scenarios. Both use challenging, closely matched options.
                </p>
                {straightType === "mixed" && (
                  <label className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2 text-sm">
                    <span>
                      Written cards
                      <span className="block text-[11px] text-muted-foreground">
                        {straightCount - mixedEssay} MCQ + {mixedEssay} written
                      </span>
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={straightCount}
                      value={mixedEssay}
                      onChange={(event) => {
                        const value = Number.parseInt(event.target.value, 10);
                        setStraightEssay(
                          Number.isFinite(value) ? Math.min(Math.max(value, 0), straightCount) : 0,
                        );
                      }}
                      aria-label="Number of written cards in the set"
                      className="w-20 rounded-lg border border-input bg-transparent px-2 py-1.5 text-right text-sm tabular-nums outline-none focus:border-pop/50 focus:ring-2 focus:ring-pop/40"
                    />
                  </label>
                )}
                {straightSupportsTimer && <TimerPicker choice={timer} />}
              </div>
            </Step>
          </div>

          <button
            onClick={startStraightIn}
            disabled={loading}
            className="btn-pop mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold disabled:cursor-not-allowed"
          >
            {/* No dots while the staged line is up: it is the one progress
                indicator, and a spinner beside it would be a second, vaguer one
                saying the same thing. The button just goes quiet. */}
            <Zap className="h-4 w-4" />
            {loading
              ? "Writing your questions"
              : `Start ${straightCount} ${STRAIGHT_IN_TYPE_NOUN[straightType]} questions`}
          </button>
          {(loading || stageError) && (
            <StageProgress
              className="mt-2"
              stages={STRAIGHT_IN_STAGES}
              currentIndex={stageIndex}
              error={loading ? null : stageError}
            />
          )}

          {/* The freshly-built set, offered rather than opened. Only reached
              when canOfferChallenge was true, so "Challenge a friend" always has
              something to render beside "Start practising" here. */}
          {builtSet && (
            <div className="mt-3 rounded-xl border border-pop/40 bg-pop/[0.07] p-3.5">
              <div className="text-sm font-semibold">Your set is ready</div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  onClick={() =>
                    navigate({
                      to: "/app/practice",
                      search: { plan: builtSet.planId, session: builtSet.sessionId },
                    })
                  }
                  className="btn-pop inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold"
                >
                  <Play className="h-4 w-4" />
                  Start practising
                </button>
                <ChallengeFriendButton sessionId={builtSet.sessionId} title={builtSet.title} />
              </div>
              {/* The one line that survives: a student who answers first and
                  then tries to send loses the ability to, and nothing else on
                  screen would tell them why. */}
              <p className="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">
                Send it before you answer anything - once you have seen an answer it is no longer a
                fair contest.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
