// Learning mode, one question per screen (questions v2). Matches the approved
// design: Streak A (the ledger strip) and End A (the report).
//
// - Pick an option, then "Check answer" (the main button, at the bottom, in
//   thumb reach). The server grades it, as before.
// - Right: marked, a short explanation and the page link.
// - Wrong: the choice and the right answer marked, and one line on why.
// - Wrong on a challenge question: the answer stays hidden. "This one joins
//   slide 26 and slide 27", with two equal buttons, "Show me the slides" and
//   "Just explain it". The tap is saved. The slides open over the question and
//   closing returns to the same place.
// - Praise in a slim strip for about 2 s (praise.ts decides when).
//
// Exam mode, essays, flashcards and Battle Royale sets never come here.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Lightbulb,
  Share2,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { QuestionRow } from "@/lib/studybody-data";
import {
  praiseAfter,
  praiseEnabled,
  praiseText,
  type AnswerEvent,
  type Praise,
} from "@/lib/praise";
import { PRAISE } from "@/lib/praise-messages";
import { loadCitedSlides, refLabels, type CitedSlide } from "@/lib/question-slides";
import { shareScore } from "@/lib/share-score";

export type QuestionKind = "recall" | "applied" | "challenge";

export type AnswerLog = Record<
  string,
  {
    kind: QuestionKind | null;
    correct: boolean;
    /** Milliseconds from the question appearing to "Check answer". */
    ms: number;
    /** Wrong challenge questions: which button they tapped first. */
    help?: "slides" | "explain";
    /** Both, if they used both. */
    explained?: boolean;
  }
>;

type Grade = { is_correct: boolean | null; score: number | null };
type Ref = { file?: string; page?: string };

function refsOf(q: QuestionRow): Ref[] {
  return (Array.isArray(q.source_refs) ? q.source_refs : []).filter(
    (r): r is Ref => !!r && typeof r === "object",
  );
}

/** "slide 26 and slide 27" from the question's own citations. */
function pagesPhrase(q: QuestionRow): string {
  const labels = [...new Set(refsOf(q).flatMap((r) => refLabels(r.page ?? "")))].filter(Boolean);
  if (!labels.length) return "two parts of your file";
  if (labels.length === 1) return labels[0];
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

function pagesShort(q: QuestionRow): string {
  const labels = [...new Set(refsOf(q).flatMap((r) => refLabels(r.page ?? "")))];
  if (!labels.length) return "Your file";
  const kind = labels[0].split(" ")[0];
  const nums = labels.map((l) => l.split(" ")[1]).filter(Boolean);
  const name = kind.charAt(0).toUpperCase() + kind.slice(1);
  return nums.length > 1 ? `${name}s ${nums.join(" + ")}` : `${name} ${nums[0] ?? ""}`.trim();
}

/** The explanation's main paragraph, without the per-option lines. */
function mainWhy(explanation: string | null): string {
  const text = (explanation || "").split(/\n\s*Why not the others:/i)[0].trim();
  return text || "This is the answer the slides support.";
}

/** The one line on why the picked option is wrong, if the explanation has it. */
function whyNot(q: QuestionRow, picked: string | undefined): string | null {
  const option = (q.options ?? []).find((o) => o.id === picked);
  if (!option) return null;
  const part = (q.explanation || "").split(/Why not the others:/i)[1];
  if (!part) return null;
  for (const line of part.split("\n")) {
    const m = line.match(/^\s*-\s*(.+?):\s*(.+)$/);
    if (m && m[1].trim().toLowerCase() === option.text.trim().toLowerCase()) return m[2].trim();
  }
  return null;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

export function FocusedLearningSet({
  title,
  questions,
  kinds,
  answers,
  grades,
  gradingIds,
  log,
  onLog,
  onCheck,
  completed,
  finishing,
  onFinish,
  onClose,
  onNewSet,
  onPractiseMissed,
  secondsLeft,
  feedbackSlot,
}: {
  title: string;
  questions: QuestionRow[];
  kinds: (string | null)[] | null;
  answers: Record<string, string>;
  grades: Record<string, Grade>;
  gradingIds: Record<string, true>;
  log: AnswerLog;
  onLog: (id: string, entry: AnswerLog[string]) => void;
  onCheck: (q: QuestionRow, optionId: string) => Promise<void>;
  completed: boolean;
  finishing: boolean;
  onFinish: () => void;
  onClose: () => void;
  onNewSet: () => void;
  onPractiseMissed: (() => void) | null;
  secondsLeft: number | null;
  feedbackSlot: ReactNode;
}) {
  const total = questions.length;
  const kindAt = useCallback(
    (i: number): QuestionKind | null => {
      const k = kinds?.[i];
      return k === "recall" || k === "applied" || k === "challenge" ? k : null;
    },
    [kinds],
  );

  // Resume: start at the first question without a finished answer.
  const firstOpen = () => {
    const i = questions.findIndex((q, j) => {
      if (!grades[q.id]) return true;
      // A wrong challenge they never resolved: come back to it.
      return (
        kindAt(j) === "challenge" && grades[q.id]?.is_correct === false && !log[q.id]?.explained
      );
    });
    return i === -1 ? Math.max(0, total - 1) : i;
  };
  const [index, setIndex] = useState(firstOpen);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [sheet, setSheet] = useState<CitedSlide[] | "loading" | null>(null);
  const [praise, setPraise] = useState<{ p: Praise; text: string } | null>(null);
  const shownCount = useRef(0);
  const shownAt = useRef(Date.now());
  const pendingMs = useRef<number | null>(null);
  const reduced = useReducedMotion();
  const mainRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const q = questions[index];
  const kind = kindAt(index);
  const grade = q ? grades[q.id] : undefined;
  const entry = q ? log[q.id] : undefined;
  const checking = q ? !!gradingIds[q.id] : false;
  const chosen = q ? (answers[q.id] ?? picked) : undefined;

  type Phase = "ask" | "right" | "wrong" | "challengeWrong" | "explained";
  const phase: Phase = !grade
    ? "ask"
    : grade.is_correct
      ? "right"
      : kind === "challenge"
        ? entry?.explained
          ? "explained"
          : "challengeWrong"
        : "wrong";

  // A new question: reset the pick, start its clock, move focus to it.
  useEffect(() => {
    setPicked(undefined);
    shownAt.current = Date.now();
    mainRef.current?.scrollTo?.({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, [index]);

  // When a grade arrives for the question on screen: log it, maybe praise.
  const lastGraded = useRef<string | null>(null);
  useEffect(() => {
    if (!q || !grade || lastGraded.current === q.id || entry) return;
    lastGraded.current = q.id;
    const correct = !!grade.is_correct;
    onLog(q.id, { kind, correct, ms: pendingMs.current ?? Date.now() - shownAt.current });
    pendingMs.current = null;
    if (!praiseEnabled()) return;
    const events: AnswerEvent[] = [];
    for (let i = 0; i <= index; i++) {
      const g = grades[questions[i].id];
      if (g) events.push({ correct: !!g.is_correct, challenge: kindAt(i) === "challenge" });
    }
    const p = praiseAfter(events, shownCount.current, total);
    if (!p) return;
    if (p.kind !== "struggling") shownCount.current += 1;
    setPraise({ p, text: praiseText(p, pagesShort(q)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grade, q?.id]);

  // The strip stays about 2 s (longer for kind words, which carry a slide to read).
  useEffect(() => {
    if (!praise) return;
    const t = window.setTimeout(
      () => setPraise(null),
      praise.p.kind === "struggling" ? 5000 : 2000,
    );
    return () => window.clearTimeout(t);
  }, [praise]);

  // After an answer, bring the explanation into view above the bottom bar.
  useEffect(() => {
    if (phase === "ask") return;
    const el = mainRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? "auto" : "smooth" });
  }, [phase, reduced]);

  const check = async () => {
    if (!q || !picked || checking || grade) return;
    pendingMs.current = Date.now() - shownAt.current;
    await onCheck(q, picked);
  };

  const openSlides = async (via: "slides" | null) => {
    if (!q) return;
    if (via && entry && !entry.help) onLog(q.id, { ...entry, help: via });
    setSheet("loading");
    try {
      const slides = await loadCitedSlides(refsOf(q));
      setSheet(slides);
    } catch {
      setSheet([]);
    }
  };

  const explain = () => {
    if (!q || !entry) return;
    onLog(q.id, { ...entry, help: entry.help ?? "explain", explained: true });
  };

  const next = () => {
    setPraise(null);
    if (index < total - 1) setIndex(index + 1);
    else onFinish();
  };

  // Keyboard: letters pick, Enter checks or moves on.
  useEffect(() => {
    if (completed || sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const letter = e.key.toUpperCase();
      if (phase === "ask" && q?.options?.some((o) => o.id === letter)) {
        setPicked(letter);
        return;
      }
      if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
        if (phase === "ask") void check();
        else if (phase !== "challengeWrong") next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (completed) {
    return (
      <EndReport
        title={title}
        questions={questions}
        grades={grades}
        kindAt={kindAt}
        onClose={onClose}
        onNewSet={onNewSet}
        onPractiseMissed={onPractiseMissed}
        feedbackSlot={feedbackSlot}
        onOpenSlides={async (question) => {
          setSheet("loading");
          setSheet(await loadCitedSlides(refsOf(question)).catch(() => []));
        }}
        sheet={sheet}
        closeSheet={() => setSheet(null)}
      />
    );
  }
  if (!q) return null;

  const segment = (i: number) => {
    const g = grades[questions[i].id];
    const challenge = kindAt(i) === "challenge";
    const tone =
      i === index
        ? "bg-foreground"
        : g
          ? g.is_correct
            ? "bg-success"
            : "bg-destructive"
          : challenge
            ? "bg-leaf/45"
            : "bg-border";
    return (
      <div
        key={questions[i].id}
        className={`min-w-0 flex-1 rounded-full ${tone} ${challenge ? "h-2" : "h-1"}`}
      />
    );
  };

  const kindLabel =
    kind === "challenge"
      ? "Joins slides"
      : kind === "applied"
        ? "Applied"
        : kind === "recall"
          ? "Recall"
          : "Question";
  const stripMotion = reduced ? "" : "gd-strip-in";
  const why = mainWhy(q.explanation);
  const notLine = phase === "wrong" ? whyNot(q, chosen) : null;

  return (
    <div className="gd-focus fixed inset-0 z-40 flex flex-col bg-background text-foreground">
      <style>{`
        @keyframes gd-strip-in { from { opacity: 0; transform: translateY(-6px) } to { opacity: 1; transform: none } }
        .gd-strip-in { animation: gd-strip-in 200ms cubic-bezier(0.32,0,0.12,1) both }
        @media (prefers-reduced-motion: reduce) { .gd-strip-in { animation: none } }
      `}</style>
      <header className="relative mx-auto w-full max-w-2xl shrink-0 px-2 pt-[calc(env(safe-area-inset-top)+0.5rem)]">
        <div
          className={`flex h-[52px] items-center gap-1 pr-3 transition-opacity duration-200 ${praise ? "opacity-0" : "opacity-100"}`}
          aria-hidden={praise ? true : undefined}
        >
          <button
            type="button"
            onClick={onClose}
            aria-label="Close practice set. Your progress is saved"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground"
          >
            <X className="h-[22px] w-[22px]" />
          </button>
          <div className="min-w-0 flex-1 truncate text-[15px] font-medium">{title}</div>
          {secondsLeft != null && (
            <div
              className="mr-3 font-mono text-sm text-muted-foreground"
              aria-label={`${secondsLeft} seconds left`}
            >
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")}
            </div>
          )}
          <div className="font-mono text-sm text-muted-foreground">
            {index + 1} / {total}
          </div>
        </div>

        {praise && (
          <div
            role="status"
            className={`absolute inset-x-5 top-[calc(env(safe-area-inset-top)+0.5rem)] flex h-[52px] items-center gap-3.5 ${stripMotion}`}
          >
            {praise.p.n && praise.p.kind !== "streakEnded" ? (
              <>
                <div className="font-mono text-[34px] font-medium leading-none text-leaf">
                  {praise.p.n}
                </div>
                <div className="my-2.5 w-px self-stretch bg-border" />
              </>
            ) : null}
            <div className="flex min-w-0 flex-col">
              {praise.p.n && praise.p.kind !== "streakEnded" ? (
                <div className="font-mono text-sm text-muted-foreground">in a row</div>
              ) : null}
              <div className="line-clamp-2 text-base font-semibold leading-tight">
                {praise.text}
              </div>
            </div>
          </div>
        )}

        <div
          role="progressbar"
          aria-label={`Question ${index + 1} of ${total}`}
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={index + 1}
          className="mt-1 flex h-2.5 items-center gap-1 pl-4 pr-3"
        >
          {questions.map((_, i) => segment(i))}
        </div>
      </header>

      <main
        ref={mainRef}
        className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-5 pb-40 pt-5"
      >
        <div className="mb-3 flex items-center gap-2.5 font-mono text-sm">
          {kind === "challenge" && (
            <>
              <span className="tracking-[0.06em] text-leaf">CHALLENGE</span>
              <span className="text-muted-foreground">·</span>
            </>
          )}
          <span className="text-muted-foreground">{kindLabel}</span>
        </div>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="mb-6 whitespace-pre-line text-[19px] font-medium leading-[1.38] tracking-[-0.01em] outline-none sm:text-xl"
        >
          {q.prompt}
        </h1>

        <div role="radiogroup" aria-label="Options" className="flex flex-col gap-2.5">
          {(q.options ?? []).map((o) => {
            const isPick = chosen === o.id;
            const isKey = !!grade && phase !== "challengeWrong" && o.id === q.correct_answer;
            const wrongPick = !!grade && isPick && !grade.is_correct;
            const dim = !!grade && !isKey && !wrongPick;
            const cls = isKey
              ? "border-success bg-success/10"
              : wrongPick
                ? "border-destructive bg-destructive/10"
                : isPick
                  ? "border-primary bg-primary/10"
                  : "border-input hover:border-primary/50";
            return (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={isPick}
                disabled={!!grade || checking}
                onClick={() => setPicked(o.id)}
                className={`flex min-h-14 w-full items-start gap-3 rounded-[14px] border px-3.5 py-3 text-left transition-colors disabled:cursor-default ${cls} ${dim ? "opacity-60" : ""}`}
              >
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-sm ${
                    isKey
                      ? "border-success bg-success text-background"
                      : wrongPick
                        ? "border-destructive bg-destructive text-background"
                        : isPick
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input text-muted-foreground"
                  }`}
                >
                  {o.id}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="break-words text-base leading-[1.42]">{o.text}</span>
                  {isKey && (
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-success">
                      <Check className="h-4 w-4" aria-hidden />{" "}
                      {isPick ? "Your answer · correct" : "Correct answer"}
                    </span>
                  )}
                  {wrongPick && (
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-destructive">
                      <X className="h-4 w-4" aria-hidden /> Your answer
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {(phase === "right" || phase === "wrong" || phase === "explained") && (
          <section
            aria-live="polite"
            className="mt-6 flex flex-col gap-2.5 border-t border-border pt-5"
          >
            <div
              className={`flex items-center gap-2 text-[17px] font-semibold ${phase === "right" ? "text-success" : "text-destructive"}`}
            >
              {phase === "right" ? (
                <CheckCircle2 className="h-5 w-5" aria-hidden />
              ) : (
                <XCircle className="h-5 w-5" aria-hidden />
              )}
              {phase === "right" ? "Correct" : `The answer is ${q.correct_answer}`}
            </div>
            <p className="m-0 text-base leading-[1.55]">
              {phase === "wrong" ? (notLine ?? why.split(/(?<=\.)\s/)[0]) : why}
            </p>
            {phase === "wrong" && notLine && (
              <p className="m-0 text-base leading-[1.55] text-muted-foreground">
                {why.split(/(?<=\.)\s/)[0]}
              </p>
            )}
            <button
              type="button"
              onClick={() => void openSlides(null)}
              className="inline-flex min-h-11 items-center gap-2 self-start font-mono text-sm text-leaf"
            >
              <BookOpen className="h-4 w-4" aria-hidden /> {pagesShort(q)}
            </button>
          </section>
        )}

        {phase === "challengeWrong" && (
          <section aria-live="polite" className="mt-6 border-t border-border pt-5">
            <div className="mb-2 font-mono text-sm text-leaf">NOT YET</div>
            <p className="m-0 text-[17px] leading-normal">
              This one joins <span className="font-semibold">{pagesPhrase(q)}</span>. Want to look
              before you see the answer?
            </p>
          </section>
        )}
      </main>

      <div className="absolute inset-x-0 bottom-0 border-t border-border bg-background px-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-3">
        <div className="mx-auto w-full max-w-2xl">
          {phase === "ask" && (
            <button
              type="button"
              onClick={() => void check()}
              aria-disabled={!picked || checking}
              className={`flex h-[52px] w-full items-center justify-center gap-2 rounded-[14px] text-base font-semibold ${
                picked && !checking
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              {checking ? "Checking…" : "Check answer"}
            </button>
          )}
          {phase === "challengeWrong" && (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void openSlides("slides")}
                className="flex h-[52px] items-center justify-center gap-2 rounded-[14px] border border-input text-base font-semibold"
              >
                <BookOpen className="h-[18px] w-[18px] max-[379px]:hidden" aria-hidden /> Show me
                the slides
              </button>
              <button
                type="button"
                onClick={explain}
                className="flex h-[52px] items-center justify-center gap-2 rounded-[14px] border border-input text-base font-semibold"
              >
                <Lightbulb className="h-[18px] w-[18px] max-[379px]:hidden" aria-hidden /> Just
                explain it
              </button>
            </div>
          )}
          {(phase === "right" || phase === "wrong" || phase === "explained") && (
            <button
              type="button"
              onClick={next}
              disabled={finishing}
              className="flex h-[52px] w-full items-center justify-center gap-2 rounded-[14px] bg-primary text-base font-semibold text-primary-foreground"
            >
              {index < total - 1 ? "Next question" : finishing ? "Saving…" : "See my results"}
              <ArrowRight className="h-[18px] w-[18px]" aria-hidden />
            </button>
          )}
        </div>
      </div>

      {sheet && <SlidesSheet sheet={sheet} onClose={() => setSheet(null)} />}
    </div>
  );
}

function SlidesSheet({ sheet, onClose }: { sheet: CitedSlide[] | "loading"; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const label =
    sheet === "loading" || !sheet.length
      ? "SLIDES"
      : sheet.length === 1
        ? sheet[0].label.toUpperCase()
        : `${sheet[0].label.split(" ")[0].toUpperCase()}S ${sheet.map((s) => s.label.split(" ")[1]).join(" + ")}`;
  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-background/70" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="absolute inset-x-0 bottom-0 mx-auto flex h-[82%] max-w-2xl flex-col rounded-t-[22px] border-t border-border bg-surface"
      >
        <div className="flex items-center py-2.5 pl-5 pr-2">
          <div className="flex-1 font-mono text-sm text-muted-foreground">{label}</div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close slides and return to the question"
            className="flex h-11 items-center gap-1.5 px-3 text-[15px] font-semibold"
          >
            Back <X className="h-[18px] w-[18px]" aria-hidden />
          </button>
        </div>
        <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto px-5 pb-7 pt-2">
          {sheet === "loading" ? (
            <p className="text-base text-muted-foreground">Opening your slides…</p>
          ) : sheet.length === 0 ? (
            <p className="text-base text-muted-foreground">
              These slides could not be opened here. They are in your file in the library.
            </p>
          ) : (
            sheet.map((s) => (
              <article
                key={`${s.file}|${s.label}`}
                className="rounded-2xl border border-border bg-background p-[18px]"
              >
                <div className="font-mono text-sm text-leaf">{s.label}</div>
                <p className="mt-2 whitespace-pre-line text-[15px] leading-[1.55] text-muted-foreground">
                  {s.text}
                </p>
              </article>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function EndReport({
  title,
  questions,
  grades,
  kindAt,
  onClose,
  onNewSet,
  onPractiseMissed,
  feedbackSlot,
  onOpenSlides,
  sheet,
  closeSheet,
}: {
  title: string;
  questions: QuestionRow[];
  grades: Record<string, Grade>;
  kindAt: (i: number) => QuestionKind | null;
  onClose: () => void;
  onNewSet: () => void;
  onPractiseMissed: (() => void) | null;
  feedbackSlot: ReactNode;
  onOpenSlides: (q: QuestionRow) => void;
  sheet: CitedSlide[] | "loading" | null;
  closeSheet: () => void;
}) {
  const total = questions.length;
  const right = questions.filter((q) => grades[q.id]?.is_correct).length;
  const ch = questions.map((q, i) => ({ q, i })).filter(({ i }) => kindAt(i) === "challenge");
  const chRight = ch.filter(({ q }) => grades[q.id]?.is_correct).length;
  const missed = questions.filter((q) => !grades[q.id]?.is_correct);
  const perfect = total > 0 && right === total;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  // One honest sentence, pointing at the slide behind the first miss.
  const firstMiss = missed[0];
  const verdict = useMemo(() => {
    if (perfect) return "Every question right, the challenge ones included.";
    if (!firstMiss) return "";
    const share = right / Math.max(1, total);
    const lead =
      share >= 0.8
        ? "Strong set."
        : share >= 0.5
          ? "Solid on the basics."
          : "This lecture needs another read.";
    return missed.length === 1
      ? `${lead} One miss. The slides behind it:`
      : `${lead} ${missed.length} misses. Start with the slides behind the first:`;
  }, [perfect, firstMiss, right, total, missed.length]);

  const share = async () => {
    const r = await shareScore({
      topic: title,
      score: right,
      total,
      challenge: ch.length ? { right: chRight, total: ch.length } : null,
    });
    if (r === "downloaded") toast.success("Score image saved");
    if (r === "failed") toast.error("Could not make the image");
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col px-5 pb-10 pt-2">
      <div className="-ml-3 flex h-[52px] items-center">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground"
        >
          <X className="h-[22px] w-[22px]" />
        </button>
        <div className="flex-1 truncate font-mono text-sm uppercase text-muted-foreground">
          {title} · done
        </div>
      </div>

      <h1 ref={headingRef} tabIndex={-1} className="sr-only">
        You scored {right} out of {total}
        {ch.length ? `, challenge ${chRight} of ${ch.length}` : ""}
      </h1>
      <div className="mt-4" aria-hidden>
        <div className="flex items-end gap-[18px]">
          <div className="flex items-baseline">
            <span className="text-[92px] font-light leading-[0.9] tracking-[-0.04em]">{right}</span>
            <span className="ml-1 text-[30px] font-light text-muted-foreground">/{total}</span>
          </div>
          {ch.length > 0 && (
            <div className="border-l border-border pb-2 pl-4">
              <div className="font-mono text-sm text-leaf">Challenge</div>
              <div className="mt-0.5 text-[26px] font-medium">
                {chRight}/{ch.length}
              </div>
            </div>
          )}
        </div>
        {perfect && praiseEnabled() && (
          <div className="mt-[18px] text-[22px] font-semibold leading-tight">
            {PRAISE.perfectSet[0]}.
          </div>
        )}
      </div>

      <p className="mb-1.5 mt-6 text-[17px] leading-[1.55]">{verdict}</p>
      {firstMiss && (
        <button
          type="button"
          onClick={() => onOpenSlides(firstMiss)}
          className="inline-flex min-h-11 items-center gap-1.5 self-start font-mono text-sm text-leaf"
        >
          <BookOpen className="h-4 w-4" aria-hidden /> {pagesShort(firstMiss)}
        </button>
      )}

      <div className="mt-[18px] flex flex-col gap-2.5">
        {onPractiseMissed && missed.length > 0 ? (
          <button
            type="button"
            onClick={onPractiseMissed}
            className="h-[54px] rounded-[14px] bg-primary text-base font-semibold text-primary-foreground"
          >
            Practise what I missed
          </button>
        ) : null}
        <button
          type="button"
          onClick={onNewSet}
          className={
            onPractiseMissed && missed.length > 0
              ? "h-[52px] rounded-[14px] border border-input text-base font-semibold"
              : "h-[54px] rounded-[14px] bg-primary text-base font-semibold text-primary-foreground"
          }
        >
          New set
        </button>
      </div>

      <section className="mt-[30px] border-t border-border pt-[22px]">{feedbackSlot}</section>

      <section className="mt-[30px] flex flex-col gap-3">
        <div
          className="flex flex-col gap-1 rounded-[18px] border border-border bg-surface p-5"
          aria-hidden
        >
          <div className="font-mono text-sm text-muted-foreground">G&amp;D · PRACTICE</div>
          <div className="mt-2 text-xl font-semibold">{title}</div>
          <div className="mt-3.5 flex items-baseline gap-3">
            <span className="text-[44px] font-light tracking-[-0.03em]">
              {right}/{total}
            </span>
            {ch.length > 0 && (
              <span className="font-mono text-sm text-leaf">
                Challenge {chRight}/{ch.length}
              </span>
            )}
          </div>
          <div className="mt-2.5 font-mono text-sm text-muted-foreground">gd1.online</div>
        </div>
        <button
          type="button"
          onClick={() => void share()}
          className="flex h-12 items-center justify-center gap-2 rounded-[14px] border border-input text-[15px] font-semibold"
        >
          <Share2 className="h-[18px] w-[18px]" aria-hidden /> Share score
        </button>
      </section>

      {sheet && <SlidesSheet sheet={sheet} onClose={closeSheet} />}
    </div>
  );
}
