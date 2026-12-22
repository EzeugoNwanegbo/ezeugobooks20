// Praise messages for Learning mode (questions v2). EDIT THE WORDS HERE.
//
// Each list has a few versions; one is picked at random each time. Keep them
// short: they show in a slim strip for about two seconds. {n} is replaced by
// the streak length. The first line of each list is the owner's own wording.
//
// "struggling" is shown after 3 or more wrong in a row: kind words only, never
// a joke. {slide} is replaced by the slide or page to read.

export const PRAISE = {
  streak3: ["You're on a roll", "Three straight. Keep going", "That's a run", "Locked in"],
  streak5: [
    "Okay, you actually read this one",
    "Five in a row. Properly read",
    "Five. This lecture is yours",
    "You know this one cold",
  ],
  streak7: [
    "Your lecturer should be worried",
    "Seven. Nearly unbeatable",
    "Seven straight. Exam-ready",
  ],
  challengeRight: [
    "That one joined 2 slides. Well done",
    "Two slides, one answer. Nicely done",
    "That was the hard kind. Well done",
  ],
  backOnTrack: ["And you're back", "Back on track", "There it is"],
  streakEnded: [
    "Good run: {n}. Let's see what caught you",
    "{n} in a row. Now this one",
    "A run of {n}. Worth a look at this one",
  ],
  perfectSet: [
    "Clean sheet. Send this to your class",
    "Every one right. Send this to your class",
    "Perfect set. Show your class",
  ],
  struggling: [
    "These are tough. {slide} explains the idea behind them",
    "Take a breath. {slide} covers this, and it's worth a read",
    "This part is hard for most people. Have a look at {slide}",
  ],
} as const;

export type PraiseKind = keyof typeof PRAISE;
