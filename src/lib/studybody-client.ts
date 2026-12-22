import { supabase } from "@/integrations/supabase/client";
import type { Profile } from "@/lib/auth-context";
import {
  costFor,
  reportCookieSpend,
  reportCookiesSettled,
  reportOutOfCookies,
} from "@/lib/cookies";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const STUDYBODY_URL = `${SUPABASE_URL}/functions/v1/studybody`;
// Supabase Edge Functions on the free plan cap wall-clock around 150s
// regardless of what the client does. This used to sit at a flat 130s for no
// stated reason beyond symmetry with the old (non-streaming) behaviour; now
// that a stalled generation degrades gracefully instead of losing everything
// (see streamStudyBody below), it is safe to wait almost the whole platform
// ceiling rather than giving up 20s early. 145s keeps a 5s margin under that
// ceiling so the client's own abort - which DOES send a clean error - fires
// before the platform kills the connection with none.
const STUDYBODY_TIMEOUT_MS = 145_000;

/**
 * The optimistic-decrement half of the cookie contract - see the header note
 * on reportCookieSpend() in src/lib/cookies.ts. This is NOT what gets billed;
 * the server charges its own copy of this exact arithmetic (see
 * questionsCookieCost/flashcardsCookieCost in supabase/functions/studybody/index.ts)
 * before generating anything, and reportCookiesSettled() below reconciles the
 * ring with that real number the moment the request finishes either way. So a
 * mismatch here (a stale MAX_GENERATED_QUESTIONS clamp the server enforces
 * that this does not know about, say) costs nothing but a one-frame flicker
 * in the ring, never a wrong charge.
 */
function cookieCostForPayload(payload: Record<string, unknown>): number {
  switch (payload.action) {
    case "generate_plan":
      return costFor("generate_plan");
    case "generate_questions": {
      const count =
        payload.questionType === "mixed"
          ? (Number(payload.mcqCount) || 0) + (Number(payload.essayCount) || 0)
          : Number(payload.count) || 5;
      return costFor("generate_questions", count);
    }
    case "generate_flashcards":
      return costFor("generate_flashcards", Number(payload.count) || 10);
    case "review_answers":
      // Objective grading is free; reconcile the server balance afterwards.
      return costFor("review_answers");
    default:
      return 0;
  }
}

export type StudyQuestionType = "mcq" | "essay" | "mixed" | "flashcard";

export type StudyDocument = {
  id: string;
  file_name: string;
  folder?: string | null;
  excerpt: string;
};

export type GeneratedFlashcard = {
  front: string;
  back: string;
  source_refs?: unknown[];
};

export type StudyRoadmapTopic = {
  title: string;
  summary?: string;
  objectives?: string[];
  source_refs?: unknown[];
  estimated_minutes?: number;
};

export type GeneratedQuestion = {
  type: "mcq" | "essay";
  prompt: string;
  options?: { id: string; text: string }[];
  correct_answer: string;
  explanation?: string;
  rubric?: string[];
  difficulty?: string;
  source_refs?: unknown[];
  /** Mixed sets (questions v2): recall, applied or challenge. */
  kind?: "recall" | "applied" | "challenge";
};

export type StudyReview = {
  grading: {
    score?: number;
    total?: number;
    percentage?: number;
    answers?: {
      question_id?: string;
      is_correct?: boolean;
      score?: number;
      feedback?: string;
      missing_points?: string[];
    }[];
    weak_areas?: string[];
    next_steps?: string[];
  };
  coaching: string;
};

async function callStudyBody<T>(payload: Record<string, unknown>): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), STUDYBODY_TIMEOUT_MS);

  try {
    const { data: sess } = await supabase.auth.getSession();
    const token = sess.session?.access_token;
    if (!token) throw new Error("Sign in again before using Practice Questions.");

    reportCookieSpend(cookieCostForPayload(payload));
    const response = await fetch(STUDYBODY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let message = "Practice Questions AI request failed";
      try {
        const json = await response.json();
        message = json.error ?? message;
        if (response.status === 402 && json.error === "out_of_cookies") {
          reportOutOfCookies({ remaining: json.remaining, allowance: json.allowance });
        }
      } catch {
        /* ignore */
      }
      throw new Error(message);
    }

    return (await response.json()) as T;
  } finally {
    // Unconditional: covers the success path and every throw above (including
    // the timeout that aborts `controller` from outside this try). The real
    // charge already happened server-side by the time any of those could
    // fire, so this only ever reconciles, never spends twice.
    reportCookiesSettled();
    window.clearTimeout(timeout);
  }
}

// How many of the requested items exist so far, out of how many were asked
// for. Fired once per completed AI batch - see generationStreamResponse in
// supabase/functions/studybody/index.ts for exactly when that is.
export type GenerationProgress = { made: number; target: number };
export type OnGenerationProgress = (progress: GenerationProgress) => void;

/**
 * Streaming counterpart to callStudyBody, used by generate_questions and
 * generate_flashcards. Reads the same SSE envelope src/lib/chat-client.ts's
 * streamChat already parses (`data: {...}\n\n` frames, a bare `:` comment for
 * the heartbeat, `data: [DONE]\n\n` to close) - see
 * supabase/functions/studybody/index.ts's generationStreamResponse for the
 * exact frames this sends: `{event:"batch", items, made, target}` as each
 * batch finishes, one `{event:"done", ...}` carrying the final canonical
 * list, or `{event:"error", error}` if generation failed partway through.
 *
 * WHY STREAM AT ALL, BEYOND THE PROGRESS BAR: a request that emits bytes
 * continuously is never mistaken for a dead connection by whatever sits
 * between here and the edge function - the same reason chat/index.ts's own
 * visuals pipeline pings a heartbeat across its own long single call.
 */
async function streamStudyBody<T>(
  payload: Record<string, unknown>,
  doneKey: string,
  onProgress?: OnGenerationProgress,
): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), STUDYBODY_TIMEOUT_MS);

  try {
    const { data: sess } = await supabase.auth.getSession();
    const token = sess.session?.access_token;
    if (!token) throw new Error("Sign in again before using Practice Questions.");

    reportCookieSpend(cookieCostForPayload(payload));
    const response = await fetch(STUDYBODY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
      body: JSON.stringify({ ...payload, stream: true }),
    });

    if (!response.ok) {
      let message = "Practice Questions AI request failed";
      try {
        const j = await response.json();
        message = j.error ?? message;
        if (response.status === 402 && j.error === "out_of_cookies") {
          reportOutOfCookies({ remaining: j.remaining, allowance: j.allowance });
        }
      } catch {
        /* ignore */
      }
      throw new Error(message);
    }

    if (!response.body) {
      // No streaming body available on this runtime - fall back to a single
      // buffered read and parse every line out of the whole payload at once.
      const text = await response.text();
      const outcome = { result: undefined as T | undefined, error: null as string | null };
      for (const line of text.split("\n"))
        applyStudyBodySseLine(line, doneKey, onProgress, outcome);
      if (outcome.error) throw new Error(outcome.error);
      if (outcome.result === undefined) {
        throw new Error("The AI stream ended before it finished. Please try again.");
      }
      return outcome.result;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const outcome = { result: undefined as T | undefined, error: null as string | null };
    let sawDone = false;

    while (!sawDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (applyStudyBodySseLine(line, doneKey, onProgress, outcome)) sawDone = true;
      }
    }
    if (buffer.trim()) applyStudyBodySseLine(buffer, doneKey, onProgress, outcome);

    if (outcome.error) throw new Error(outcome.error);
    if (outcome.result === undefined) {
      throw new Error("The AI stream ended before it finished. Please try again.");
    }
    return outcome.result;
  } finally {
    // Unconditional, same reasoning as callStudyBody's own finally above.
    reportCookiesSettled();
    window.clearTimeout(timeout);
  }
}

/** Parses one SSE line, mutating `outcome` in place. Returns true once the
 * `[DONE]` sentinel is seen, so the caller knows to stop reading. */
function applyStudyBodySseLine<T>(
  line: string,
  doneKey: string,
  onProgress: OnGenerationProgress | undefined,
  outcome: { result: T | undefined; error: string | null },
): boolean {
  let l = line;
  if (l.endsWith("\r")) l = l.slice(0, -1);
  if (!l || l.startsWith(":") || !l.startsWith("data: ")) return false;
  const json = l.slice(6).trim();
  if (json === "[DONE]") return true;
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (parsed.event === "batch") {
      onProgress?.({
        made: typeof parsed.made === "number" ? parsed.made : 0,
        target: typeof parsed.target === "number" ? parsed.target : 0,
      });
    } else if (parsed.event === "done") {
      outcome.result = parsed[doneKey] as T;
    } else if (parsed.event === "error") {
      outcome.error =
        typeof parsed.error === "string" ? parsed.error : "Practice Questions AI request failed";
    }
  } catch {
    /* ignore malformed keep-alive fragments */
  }
  return false;
}

export async function generateStudyPlan({
  profile,
  planTitle,
  courseOutline,
  documents,
}: {
  profile: Profile;
  planTitle: string;
  courseOutline: string;
  documents: StudyDocument[];
}) {
  return callStudyBody<{
    title: string;
    course_outline: string;
    source_type: "uploaded" | "generated" | "mixed";
    topics: StudyRoadmapTopic[];
  }>({
    action: "generate_plan",
    profile,
    planTitle,
    courseOutline,
    documents,
  });
}

export async function generateStudyQuestions({
  profile,
  topic,
  questionType,
  count,
  mcqCount,
  essayCount,
  documents,
  excludePrompts,
  difficultyHint,
  difficulty,
  tuning,
  onProgress,
}: {
  profile: Profile;
  topic: unknown;
  questionType: StudyQuestionType;
  count: number;
  // For the "mixed" type, the caller specifies how many of each kind to make.
  mcqCount?: number;
  essayCount?: number;
  documents: StudyDocument[];
  excludePrompts?: string[];
  difficultyHint?: "easier" | "medium" | "harder";
  // Explicit student-chosen level; overrides the adaptive difficultyHint.
  // "mixed" (questions v2): recall + applied + challenge, ordered by the server.
  difficulty?: "easy" | "medium" | "hard" | "mixed";
  // Questions v2: this student's own feedback and scores (question-tuning.ts).
  tuning?: import("@/lib/question-tuning").Tuning;
  // Optional: how many questions exist so far, out of how many were asked
  // for, fired once per completed AI batch. Always streams under the hood
  // now (see streamStudyBody) for the reliability win even if the caller
  // does not pass this - Battle Royale wires it into its progress bar;
  // Practice Questions gets the streaming reliability for free without wiring it up.
  onProgress?: OnGenerationProgress;
}) {
  const questions = await streamStudyBody<GeneratedQuestion[]>(
    {
      action: "generate_questions",
      profile,
      topic,
      questionType,
      count,
      mcqCount,
      essayCount,
      documents,
      excludePrompts,
      difficultyHint,
      difficulty,
      tuning,
    },
    "questions",
    onProgress,
  );
  return { questions };
}

export async function generateFlashcards({
  profile,
  topic,
  count,
  documents,
  excludeFronts,
  onProgress,
}: {
  profile: Profile;
  topic: unknown;
  count: number;
  documents: StudyDocument[];
  excludeFronts?: string[];
  onProgress?: OnGenerationProgress;
}) {
  const flashcards = await streamStudyBody<GeneratedFlashcard[]>(
    {
      action: "generate_flashcards",
      profile,
      topic,
      count,
      documents,
      excludePrompts: excludeFronts,
    },
    "flashcards",
    onProgress,
  );
  return { flashcards };
}

export async function reviewStudyAnswers({
  profile,
  mode,
  questions,
  answers,
}: {
  profile: Profile;
  mode: "Simplified" | "Detailed" | "Storytelling";
  questions: unknown[];
  answers: Record<string, string>;
}) {
  return callStudyBody<StudyReview>({
    action: "review_answers",
    profile,
    mode,
    questions,
    answers,
  });
}
