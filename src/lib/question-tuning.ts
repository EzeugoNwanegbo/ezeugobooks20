// Questions v2: how a student's own feedback and scores tune their next set.
// Pure, so it is tested on its own (question-tuning.test.mjs) and shared by the
// feedback card (to say what changed) and the request (to change it).
//
// The owner's rules (2026-12-22):
// - Harder when they score above 85% in 2 sets in a row.
// - Easier ONLY when they tapped "too hard" AND scored below 50%, 2 sets in a row.
// - "Too much recall" / "not applied enough" asks for more applied questions;
//   "wrong topics" asks the writer to stay on the file's objectives.
// - It never changes anyone else's questions.

export type Level = "too_easy" | "about_right" | "too_hard";
export type Focus = "matches" | "partly" | "wrong_topics";
export type Issue = "too_much_recall" | "not_applied" | "unclear_or_wrong";

export interface SetResult {
  /** Percent, 0-100, from study_sessions.score. Null for an unfinished set. */
  score: number | null;
  level?: Level | null;
  focus?: Focus | null;
  issues?: Issue[] | null;
}

export interface Tuning {
  pitch?: "harder" | "easier";
  moreApplied?: boolean;
  stayOnObjectives?: boolean;
  clearer?: boolean;
}

/** Newest first. Only finished sets count. */
export function tuningFrom(recent: SetResult[]): Tuning {
  const done = recent.filter((r) => typeof r.score === "number");
  const [a, b] = done;
  const tuning: Tuning = {};
  if (a && b && a.score! > 85 && b.score! > 85) tuning.pitch = "harder";
  else if (
    a &&
    b &&
    a.level === "too_hard" &&
    b.level === "too_hard" &&
    a.score! < 50 &&
    b.score! < 50
  )
    tuning.pitch = "easier";
  const latest = recent[0];
  if (latest?.issues?.some((i) => i === "too_much_recall" || i === "not_applied"))
    tuning.moreApplied = true;
  if (latest?.focus === "wrong_topics" || latest?.focus === "partly")
    tuning.stayOnObjectives = true;
  if (latest?.issues?.includes("unclear_or_wrong")) tuning.clearer = true;
  return tuning;
}

/** One short line for the student: what their next set will do differently. */
export function tuningMessage(
  t: Tuning,
  field: "medicine" | "law" | "other" = "other",
): string | null {
  const parts: string[] = [];
  if (t.pitch === "harder") parts.push("a step harder");
  if (t.pitch === "easier") parts.push("a step easier");
  if (t.moreApplied)
    parts.push(
      field === "medicine"
        ? "more clinical and applied questions"
        : field === "law"
          ? "more problem questions"
          : "more applied questions",
    );
  if (t.stayOnObjectives) parts.push("closer to your lecturer's objectives");
  if (t.clearer) parts.push("plainer wording");
  return parts.length ? `Next set: ${parts.join(", ")}.` : null;
}

/** Ask "Still in this year?" at most once a term (about four months). */
export function shouldAskYear(lastAskedAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastAskedAt) return true;
  const t = Date.parse(lastAskedAt);
  return !Number.isFinite(t) || now - t > 120 * 24 * 60 * 60 * 1000;
}

/** The student's field, for wording only. Mirrors learnerLevel in the writer. */
export function fieldOf(
  profile: { discipline?: string | null; course?: string | null } | null | undefined,
): "medicine" | "law" | "other" {
  if (profile?.discipline === "medicine" || profile?.discipline === "law")
    return profile.discipline;
  const course = profile?.course ?? "";
  if (/\b(mbbs|mbchb|medic|surgery|anatomy|physiolog|nurs|dent|pharm|health)/i.test(course))
    return "medicine";
  if (/\b(law|llb|legal)/i.test(course)) return "law";
  return "other";
}
