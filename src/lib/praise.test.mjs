import assert from "node:assert/strict";
import { test } from "node:test";
import { praiseAfter, praiseText } from "./praise.ts";

const R = { correct: true, challenge: false };
const W = { correct: false, challenge: false };
const CR = { correct: true, challenge: true };
const run = (seq) => [...seq].map((s) => (s === "R" ? R : s === "W" ? W : CR));
const kind = (seq, shown = 0, total = 10) => praiseAfter(run(seq), shown, total)?.kind ?? null;

test("streaks at 3, 5 and 7, not in between", () => {
  assert.equal(kind("RRR"), "streak3");
  assert.equal(kind("RRRR"), null);
  assert.equal(kind("RRRRR"), "streak5");
  assert.equal(kind("RRRRRRR"), "streak7");
  assert.equal(praiseAfter(run("RRRRR"), 0, 10).n, 5);
});

test("challenge right wins over a streak on the same answer", () => {
  assert.equal(kind("RRC"), "challengeRight");
});

test("back on track only after 2+ wrong", () => {
  assert.equal(kind("WWR"), "backOnTrack");
  assert.equal(kind("RWR"), null);
});

test("a streak of 3+ ending", () => {
  assert.equal(kind("RRRW"), "streakEnded");
  assert.equal(praiseAfter(run("RRRRW"), 0, 10).n, 4);
  assert.equal(kind("RRW"), null);
});

test("at most 3 per 10; kind words after 3 wrong are never capped", () => {
  assert.equal(kind("RRR", 3, 10), null);
  assert.equal(kind("RRR", 2, 5), null, "2 per 5");
  assert.equal(kind("WWW", 3, 10), "struggling");
  assert.equal(kind("WWWW"), null, "only once, at the third");
});

test("texts fill in the number and slide, and are never empty", () => {
  assert.equal(
    praiseText({ kind: "streakEnded", n: 5 }, "", () => 0),
    "Good run: 5. Let's see what caught you",
  );
  assert.match(
    praiseText({ kind: "struggling" }, "Slide 36", () => 0),
    /Slide 36/,
  );
  for (const k of ["streak3", "streak5", "streak7", "challengeRight", "backOnTrack", "perfectSet"])
    assert.ok(praiseText({ kind: k }, "x", () => 0.99).length > 3);
});
