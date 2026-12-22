// Questions v2: optional taps after a finished practice set.
//
// Level, focus and (only if something was off) what was off. "Still in this
// year?" once a term. Then one free follow-up question, framed as help with
// what confused them, and a line saying what their next set will change.
// Every tap is optional; nothing here blocks leaving the screen. If the
// feedback tables are not there yet, saving fails quietly and the card just
// thanks them.
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { MessageCircleQuestion } from "lucide-react";
import {
  lastYearCheck,
  reportQuestions,
  saveSetFeedback,
  type SetFeedback,
} from "@/lib/question-feedback";
import {
  shouldAskYear,
  tuningFrom,
  tuningMessage,
  type Focus,
  type Issue,
  type Level,
} from "@/lib/question-tuning";

type Choice<T extends string> = { value: T; label: string };

const LEVELS: Choice<Level>[] = [
  { value: "too_easy", label: "Too easy" },
  { value: "about_right", label: "About right" },
  { value: "too_hard", label: "Too hard" },
];
const FOCUS: Choice<Focus>[] = [
  { value: "matches", label: "Matches my exam" },
  { value: "partly", label: "Partly" },
  { value: "wrong_topics", label: "Wrong topics" },
];
const ISSUES: Choice<Issue>[] = [
  { value: "too_much_recall", label: "Too much recall" },
  { value: "not_applied", label: "Not applied enough" },
  { value: "unclear_or_wrong", label: "Unclear or wrong" },
];

function Chips<T extends string>({
  label,
  choices,
  isOn,
  onPick,
}: {
  label: string;
  choices: Choice<T>[];
  isOn: (value: T) => boolean;
  onPick: (value: T) => void;
}) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {choices.map((c) => (
          <button
            key={c.value}
            type="button"
            aria-pressed={isOn(c.value)}
            onClick={() => onPick(c.value)}
            className={`rounded-full border px-3 py-1 text-xs transition-colors ${
              isOn(c.value)
                ? "border-pop bg-pop/15 text-foreground"
                : "border-border bg-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SetFeedbackCard({
  sessionId,
  userId,
  score,
  field,
  confusing,
}: {
  sessionId: string;
  userId: string;
  score: number;
  field: "medicine" | "law" | "other";
  /** Questions they got wrong, newest first: the free follow-up starts from one. */
  confusing: { id: string; prompt: string }[];
}) {
  const navigate = useNavigate();
  const [feedback, setFeedback] = useState<SetFeedback>({ issues: [] });
  const [askYear, setAskYear] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    lastYearCheck(userId).then((last) => {
      if (live && last !== undefined) setAskYear(shouldAskYear(last));
    });
    return () => {
      live = false;
    };
  }, [userId]);

  const issues = feedback.issues ?? [];
  const somethingOff =
    feedback.level === "too_easy" ||
    feedback.level === "too_hard" ||
    feedback.focus === "partly" ||
    feedback.focus === "wrong_topics";
  const touched = !!(
    feedback.level ||
    feedback.focus ||
    issues.length ||
    feedback.still_in_year != null
  );

  const save = async () => {
    await saveSetFeedback(sessionId, { ...feedback, score_percent: score });
    if (issues.includes("unclear_or_wrong") && confusing.length) {
      await reportQuestions(confusing.map((q) => q.id));
    }
    setSaved(true);
  };

  const change = tuningMessage(
    tuningFrom([{ score, level: feedback.level, focus: feedback.focus, issues }]),
    field,
  );

  const askFree = () => {
    const q = confusing[0]?.prompt;
    const ask = q
      ? `I got this practice question wrong and I'm still confused. Can you explain it simply?\n\n${q}`
      : "Something in my last practice set confused me. Can you help me with it?";
    navigate({ to: "/app/chat", search: { ask, free: sessionId } });
  };

  if (saved) {
    return (
      <div className="rounded-2xl border border-border bg-transparent p-4 text-left">
        <div className="text-sm font-semibold">Thanks, that helps.</div>
        {change ? <p className="mt-1 text-sm text-muted-foreground">{change}</p> : null}
        <button
          type="button"
          onClick={askFree}
          className="mt-3 inline-flex items-center gap-2 rounded-xl border border-pop/40 px-3 py-2 text-sm font-medium hover:bg-pop/10"
        >
          <MessageCircleQuestion className="h-4 w-4 text-pop" />
          Ask about what confused you (free)
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-transparent p-4 text-left">
      <div className="text-sm font-semibold">How was this set? (optional)</div>
      <Chips
        label="Level"
        choices={LEVELS}
        isOn={(v) => feedback.level === v}
        onPick={(v) => setFeedback((f) => ({ ...f, level: f.level === v ? null : v }))}
      />
      <Chips
        label="Focus"
        choices={FOCUS}
        isOn={(v) => feedback.focus === v}
        onPick={(v) => setFeedback((f) => ({ ...f, focus: f.focus === v ? null : v }))}
      />
      {somethingOff || issues.length ? (
        <Chips
          label="What was off?"
          choices={ISSUES}
          isOn={(v) => issues.includes(v)}
          onPick={(v) =>
            setFeedback((f) => {
              const list = f.issues ?? [];
              return {
                ...f,
                issues: list.includes(v) ? list.filter((i) => i !== v) : [...list, v],
              };
            })
          }
        />
      ) : null}
      {askYear ? (
        <Chips
          label="Still in this year?"
          choices={[
            { value: "yes", label: "Yes" },
            { value: "no", label: "No, I've moved up" },
          ]}
          isOn={(v) => feedback.still_in_year === (v === "yes")}
          onPick={(v) => setFeedback((f) => ({ ...f, still_in_year: v === "yes" }))}
        />
      ) : null}
      {feedback.still_in_year === false ? (
        <p className="text-xs text-muted-foreground">
          Update your year in Profile so your questions match your level.
        </p>
      ) : null}
      <button
        type="button"
        disabled={!touched}
        onClick={save}
        className="btn-pop w-full rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
      >
        Send
      </button>
    </div>
  );
}
