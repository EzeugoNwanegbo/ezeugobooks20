import assert from "node:assert/strict";
import { test } from "node:test";
import { tuningFrom, tuningMessage, shouldAskYear, fieldOf } from "./question-tuning.ts";

test("harder only after two sets above 85%", () => {
  assert.equal(tuningFrom([{ score: 90 }, { score: 88 }]).pitch, "harder");
  assert.equal(tuningFrom([{ score: 90 }, { score: 80 }]).pitch, undefined);
  assert.equal(tuningFrom([{ score: 90 }]).pitch, undefined);
  // An unfinished set in between does not break the streak.
  assert.equal(tuningFrom([{ score: 95 }, { score: null }, { score: 90 }]).pitch, "harder");
});

test("easier only when too hard AND below 50%, twice", () => {
  assert.equal(
    tuningFrom([
      { score: 40, level: "too_hard" },
      { score: 30, level: "too_hard" },
    ]).pitch,
    "easier",
  );
  assert.equal(tuningFrom([{ score: 40 }, { score: 30 }]).pitch, undefined);
  assert.equal(
    tuningFrom([
      { score: 60, level: "too_hard" },
      { score: 30, level: "too_hard" },
    ]).pitch,
    undefined,
  );
  assert.equal(
    tuningFrom([
      { score: 40, level: "too_hard" },
      { score: 30, level: "about_right" },
    ]).pitch,
    undefined,
  );
});

test("taps on the latest set steer focus and say what changed", () => {
  const t = tuningFrom([{ score: 70, issues: ["too_much_recall"], focus: "wrong_topics" }]);
  assert.deepEqual(t, { moreApplied: true, stayOnObjectives: true });
  assert.equal(
    tuningMessage(t, "medicine"),
    "Next set: more clinical and applied questions, closer to your lecturer's objectives.",
  );
  assert.equal(tuningMessage({}), null);
});

test("year question once a term", () => {
  const now = Date.parse("2026-12-22");
  assert.equal(shouldAskYear(null, now), true);
  assert.equal(shouldAskYear("2026-11-01", now), false);
  assert.equal(shouldAskYear("2026-07-01", now), true);
});

test("field from profile", () => {
  assert.equal(fieldOf({ course: "MBBS" }), "medicine");
  assert.equal(fieldOf({ course: "LLB" }), "law");
  assert.equal(fieldOf({ discipline: "law", course: "x" }), "law");
  assert.equal(fieldOf({ course: "Economics" }), "other");
});
