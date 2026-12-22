// When to show a praise message in Learning mode (questions v2). Pure, so it
// is tested on its own; the words live in praise-messages.ts.
//
// Owner's rules (2026-12-22):
// - Triggers: 3, 5 and 7 right in a row; a challenge question right; a right
//   answer after 2 or more wrong; a streak of 3 or more ending; a perfect set
//   (end screen only).
// - At most 3 per 10 questions (end screen not counted). If two trigger on the
//   same answer, challenge wins.
// - After 3 or more wrong in a row: kind words and a slide to read. Never a joke.
// - Off entirely when the student turns praise off.
import { PRAISE, type PraiseKind } from "./praise-messages.ts";

export interface AnswerEvent {
  correct: boolean;
  challenge: boolean;
}

export interface Praise {
  kind: PraiseKind;
  /** The big number in the strip, when there is one (the streak). */
  n?: number;
}

/** The streak of right answers ending at `i` (inclusive). */
function runEndingAt(events: AnswerEvent[], i: number, correct: boolean): number {
  let n = 0;
  for (let j = i; j >= 0 && events[j].correct === correct; j--) n++;
  return n;
}

/**
 * What to show after the latest answer in `events`, or null. `shown` is how
 * many messages this set has already shown; `total` is the set's length.
 */
export function praiseAfter(events: AnswerEvent[], shown: number, total: number): Praise | null {
  const i = events.length - 1;
  if (i < 0) return null;
  const last = events[i];
  const wrongRun = runEndingAt(events, i, false);
  // Kind words are not praise: they do not count against the cap and are
  // never suppressed by it.
  if (!last.correct && wrongRun === 3) return { kind: "struggling" };

  const cap = Math.max(1, Math.round((3 * total) / 10));
  if (shown >= cap) return null;

  if (last.correct) {
    if (last.challenge) return { kind: "challengeRight" };
    const run = runEndingAt(events, i, true);
    if (run === 7) return { kind: "streak7", n: 7 };
    if (run === 5) return { kind: "streak5", n: 5 };
    if (run === 3) return { kind: "streak3", n: 3 };
    if (run === 1 && i >= 2 && runEndingAt(events, i - 1, false) >= 2)
      return { kind: "backOnTrack" };
    return null;
  }
  // Wrong: a run of 3+ just ended.
  const before = i > 0 ? runEndingAt(events, i - 1, true) : 0;
  if (wrongRun === 1 && before >= 3) return { kind: "streakEnded", n: before };
  return null;
}

/** One version of the message, with {n} and {slide} filled in. */
export function praiseText(
  p: Praise,
  slide = "the slides",
  random: () => number = Math.random,
): string {
  const list = PRAISE[p.kind];
  const text = list[Math.floor(random() * list.length)] ?? list[0];
  return text.replace("{n}", String(p.n ?? "")).replace("{slide}", slide);
}

const OFF_KEY = "gd_praise_off";

export function praiseEnabled(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) !== "1";
  } catch {
    return true;
  }
}

export function setPraiseEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(OFF_KEY);
    else localStorage.setItem(OFF_KEY, "1");
  } catch {
    /* private mode: stays on for this visit */
  }
}
