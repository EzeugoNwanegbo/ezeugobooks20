// Questions v2: saving and reading a student's feedback on their practice sets.
// Every call is RLS-scoped to the signed-in student. Until the
// question_feedback migration is applied these fail softly: saving does
// nothing, the year question is not asked, and the next set is not tuned.
import { supabase } from "@/integrations/supabase/client";
import { db } from "@/lib/studybody-data";

// The generated types do not know these tables until the migration lands.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = supabase as any;
import {
  tuningFrom,
  type Focus,
  type Issue,
  type Level,
  type SetResult,
  type Tuning,
} from "@/lib/question-tuning";

export interface SetFeedback {
  level?: Level | null;
  focus?: Focus | null;
  issues?: Issue[];
  still_in_year?: boolean | null;
  score_percent?: number | null;
}

export async function saveSetFeedback(sessionId: string, feedback: SetFeedback): Promise<boolean> {
  const { error } = await raw
    .from("question_set_feedback")
    .upsert({ session_id: sessionId, ...feedback }, { onConflict: "user_id,session_id" });
  if (error) console.warn("feedback not saved:", error.message);
  return !error;
}

/** "Unclear or wrong": reports reach the admin page with the question and source. */
export async function reportQuestions(questionIds: string[], note?: string): Promise<boolean> {
  if (!questionIds.length) return true;
  const { error } = await raw.from("question_reports").upsert(
    questionIds.map((question_id) => ({ question_id, note: note?.slice(0, 500) || null })),
    { onConflict: "user_id,question_id", ignoreDuplicates: true },
  );
  if (error) console.warn("report not saved:", error.message);
  return !error;
}

/** When this student last answered "Still in this year?", or null. */
export async function lastYearCheck(userId: string): Promise<string | null | undefined> {
  const { data, error } = await raw
    .from("question_set_feedback")
    .select("created_at")
    .eq("user_id", userId)
    .not("still_in_year", "is", null)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) return undefined; // table not there: do not ask
  return (data?.[0] as { created_at?: string } | undefined)?.created_at ?? null;
}

/** This student's tuning, from their last few finished sets and any taps. */
export async function loadTuning(userId: string): Promise<Tuning> {
  try {
    const { data: sessions } = await db
      .from("study_sessions")
      .select("id, score, status, created_at")
      .eq("user_id", userId)
      .eq("status", "completed")
      .order("created_at", { ascending: false })
      .limit(3);
    const rows = (sessions ?? []) as { id: string; score: number | null }[];
    if (!rows.length) return {};
    const { data: feedback } = await raw
      .from("question_set_feedback")
      .select("session_id, level, focus, issues")
      .in(
        "session_id",
        rows.map((r) => r.id),
      );
    const bySession = new Map(
      ((feedback ?? []) as ({ session_id: string } & SetResult)[]).map((f) => [f.session_id, f]),
    );
    const results: SetResult[] = rows.map((r) => ({
      score: typeof r.score === "number" ? r.score : null,
      ...(bySession.get(r.id) ?? {}),
    }));
    return tuningFrom(results);
  } catch {
    return {};
  }
}
