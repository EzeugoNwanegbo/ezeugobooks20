import assert from "node:assert/strict";
import { test } from "node:test";
import {
  studyYear,
  learnerLevel,
  splitUnits,
  sectionise,
  findObjectives,
  planBatches,
  talksAboutSource,
  isNegativeStem,
  hasAllOrNone,
  buildExplanation,
  evaluateArithmetic,
  optionMatchingNumber,
  checkVerdict,
  writeQuestions,
  needsOptions,
  bareStatementStem,
  factsProblem,
  openCheckPrompt,
  checkerPrompt,
  combinedCheckPrompt,
} from "./question-writer.ts";
import { sameQuestion } from "./question-quality.ts";

const deck = {
  id: "d1",
  file_name: "Incisions.pptx",
  excerpt: [
    "[Slide 1]\nABDOMINAL INCISIONS\nDR X",
    "[Slide 2]\n• Introduction\n• Layers of the wall\n• Blood supply\n• Nerve supply\n• Types of incision",
    "[Slide 6]\nLAYERS\nSkin, superficial fascia, deep fascia, muscle, extraperitoneal fat, parietal peritoneum.",
    "[Slide 8]\nLANDMARKS\nArcuate line: midway between umbilicus and pubic symphysis.",
    "[Slide 10]\nBLOOD SUPPLY\nInferior epigastric artery is a branch of the external iliac artery.",
    "[Slide 11]\nNERVE SUPPLY\nT7-T11, T12, L1.",
    "[Slide 30]\nMcBURNEY\nJunction of the middle and lateral thirds of the umbilicus-ASIS line.",
  ].join("\n"),
};

test("year of study from the ways students write it", () => {
  assert.equal(studyYear("Year 2"), 2);
  assert.equal(studyYear("200"), 2);
  assert.equal(studyYear("300L"), 3);
  assert.equal(studyYear("2nd year"), 2);
  assert.equal(studyYear("Other"), null);
});

test("the student's own stage wins over a guess from the year", () => {
  assert.deepEqual(
    [
      learnerLevel({ course: "MBBS", year: "Year 2" }).stage,
      learnerLevel({ course: "MBBS", year: "Year 2" }).stageSource,
    ],
    ["preclinical", "guess"],
  );
  assert.equal(learnerLevel({ course: "MBBS", year: "Year 4" }).stage, "clinical");
  assert.equal(learnerLevel({ course: "MBBS", year: "Year 6" }).stage, "final");
  const told = learnerLevel({
    course: "Medicine - Clinical",
    year: "Year 3",
    study_track: "Clinical",
  });
  assert.deepEqual([told.stage, told.stageSource], ["clinical", "student"]);
  assert.equal(
    learnerLevel({ course: "Medicine", year: "Year 5", study_track: "Pre-clinical" }).stage,
    "preclinical",
  );
  assert.equal(learnerLevel({ course: "LLB", year: "Year 4" }).field, "law");
  assert.equal(learnerLevel({ course: "LLB", year: "Year 4" }).stage, "later");
  assert.equal(learnerLevel({ course: "Nigerian Law School" }).stage, "bar");
  assert.equal(learnerLevel({ course: "Economics", year: "100" }).field, "other");
});

test("files split into their slides, longest copy of a repeated slide wins", () => {
  const units = splitUnits([{ ...deck, excerpt: `${deck.excerpt}\n[Slide 8]\nLANDMARKS` }]);
  assert.equal(units.length, 7);
  assert.equal(units.find((u) => u.label === "Slide 8").text.includes("midway"), true);
  const plain = splitUnits([{ id: "x", file_name: "notes.txt", excerpt: "a".repeat(4500) }]);
  assert.deepEqual(
    plain.map((u) => u.label),
    ["Part 1", "Part 2", "Part 3"],
  );
});

test("sections are contiguous and cover every slide once", () => {
  const units = splitUnits([deck]);
  for (const parts of [1, 2, 3, 5, 9]) {
    const groups = sectionise(units, parts);
    assert.deepEqual(
      groups.flat().map((u) => u.label),
      units.map((u) => u.label),
    );
    assert.ok(groups.length <= Math.max(1, Math.min(parts, units.length)));
  }
});

test("finds a headed objectives slide, or an unlabelled outline slide", () => {
  assert.match(findObjectives(splitUnits([deck])), /Layers of the wall/);
  // "contents" in ordinary prose is not an objectives heading (2026-12-22 bug).
  const prose = {
    ...deck,
    excerpt: deck.excerpt.replace(
      "[Slide 2]",
      "[Slide 1b]\nINTRODUCTION\nThe wall keeps the intra-abdominal contents in place.\n[Slide 2]",
    ),
  };
  assert.match(findObjectives(splitUnits([prose])), /Layers of the wall/);
  const headed = splitUnits([
    {
      id: "h",
      file_name: "h",
      excerpt:
        "[Page 1]\nCHAPTER 4\n[Page 2]\nLearning objectives\nAt the end of this chapter you should be able to describe the rectus sheath.",
    },
  ]);
  assert.match(findObjectives(headed), /rectus sheath/);
  assert.equal(
    findObjectives(
      splitUnits([
        {
          id: "n",
          file_name: "n",
          excerpt:
            "[Page 1]\nA long paragraph of prose with no list at all, just sentences that run on.",
        },
      ]),
    ),
    null,
  );
});

test("batches: one linking batch, the rest split by section, counts add up", () => {
  const units = splitUnits([deck]);
  for (const target of [1, 5, 6, 10, 20, 40]) {
    const plans = planBatches(units, target);
    assert.equal(
      plans.reduce((s, p) => s + p.count, 0),
      target,
    );
    if (target > 5) assert.equal(plans.filter((p) => p.kind === "linking").length, 1);
    const sectionLabels = plans.filter((p) => p.kind === "section").flatMap((p) => p.labels);
    if (target > 5) assert.equal(new Set(sectionLabels).size, sectionLabels.length);
  }
});

test("questions that lean on the file itself are caught", () => {
  assert.equal(
    talksAboutSource({ prompt: "Which is NOT a listed complication of wound healing?" }),
    true,
  );
  assert.equal(talksAboutSource({ prompt: "According to the lecture, which incision..." }), true);
  assert.equal(
    talksAboutSource({ prompt: "A burst abdomen is most likely after which incision?" }),
    false,
  );
});

test("EXCEPT/NOT and all/none of the above are recognised", () => {
  assert.equal(isNegativeStem("All of the following weaken a scar EXCEPT:"), true);
  assert.equal(isNegativeStem("Which nerve does not supply the wall?"), false);
  assert.equal(hasAllOrNone({ options: [{ text: "All of the above" }] }), true);
});

test("explanations name wrong options by text, not letter", () => {
  const e = buildExplanation({
    why: "It arises from the external iliac.",
    correct_answer: "B",
    options: [
      { id: "A", text: "Internal thoracic" },
      { id: "B", text: "External iliac" },
      { id: "C", text: "Femoral" },
    ],
    wrong: {
      A: "That gives the superior epigastric.",
      C: "That gives the superficial epigastric.",
    },
  });
  assert.match(e, /^It arises from the external iliac\./);
  assert.match(e, /- Internal thoracic: That gives the superior epigastric\./);
  assert.doesNotMatch(e, /External iliac:/);
});

test("arithmetic is evaluated safely and matched to an option", () => {
  assert.equal(evaluateArithmetic("(120-80)/3*2^2"), (40 / 3) * 4);
  assert.equal(evaluateArithmetic("2+alert(1)"), null);
  assert.equal(evaluateArithmetic("-5+2"), -3);
  const opts = [
    { id: "A", text: "40 mmHg" },
    { id: "B", text: "53.3 mmHg" },
    { id: "C", text: "80 mmHg" },
  ];
  assert.equal(optionMatchingNumber(opts, 160 / 3), "B");
  assert.equal(optionMatchingNumber(opts, 7), null);
});

test("the checker's verdicts drop the right questions", () => {
  const q = {
    prompt: "Which artery?",
    correct_answer: "B",
    options: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
    ],
  };
  assert.equal(checkVerdict(q, { id: "q1", answer: "B", supported: true }), null);
  assert.match(checkVerdict(q, { id: "q1", answer: "A", supported: true }), /checker chose A/);
  assert.match(
    checkVerdict(q, { id: "q1", answer: "B", second_answer: "A", supported: true }),
    /two defensible/,
  );
  assert.match(checkVerdict(q, { id: "q1", answer: "B", supported: false }), /not supported/);
  assert.match(checkVerdict(q, undefined), /not checked/);
  const neg = { ...q, prompt: "All of these are true EXCEPT:" };
  assert.match(
    checkVerdict(neg, { id: "q1", answer: "B", supported: true, negative_fair: false }),
    /not wrong in fact/,
  );
  const calc = {
    ...q,
    options: [
      { id: "A", text: "10" },
      { id: "B", text: "20" },
    ],
  };
  assert.equal(
    checkVerdict(calc, { id: "q1", answer: "B", supported: true, calculation: "4*5" }),
    null,
  );
  assert.match(
    checkVerdict(calc, { id: "q1", answer: "B", supported: true, calculation: "4*4" }),
    /calculation gives 16/,
  );
});

test("two short statement stems with the same options are a repeat", () => {
  const opts = (key) => ({
    prompt: "Regarding the arcuate line:",
    correct_answer: key,
    options: [
      "Formed by the lateral aponeuroses",
      "Above it all aponeuroses pass anterior",
      "Primary site for emergency entry",
      "Midway between umbilicus and pubis",
      "Below it the internal oblique splits",
    ].map((text, i) => ({ id: "ABCDE"[i], text })),
  });
  assert.equal(
    sameQuestion(opts("D"), { ...opts("D"), prompt: "Regarding the arcuate line, which is true?" }),
    true,
  );
  const assertion = (p) => ({
    prompt: p,
    correct_answer: "A",
    options: [
      "Both are true and the reason explains the assertion",
      "Both are true but the reason does not explain the assertion",
      "The assertion is true but the reason is false",
      "The assertion is false but the reason is true",
      "Both the assertion and the reason are false",
    ].map((text, i) => ({ id: "ABCDE"[i], text })),
  });
  // Fixed assertion-reason wording is shared by design and is not a repeat.
  assert.equal(
    sameQuestion(
      assertion(
        "Assertion: Midline incisions are bloodless.\nReason: The linea alba is avascular.",
      ),
      assertion(
        "Assertion: Transverse scars are stronger.\nReason: Langer's lines run transversely.",
      ),
    ),
    false,
  );
});

test("formats that need their options skip the hidden-options step", () => {
  const opts = (texts) => texts.map((text, i) => ({ id: "ABCDE"[i], text }));
  assert.equal(
    needsOptions({ prompt: "All of these are true EXCEPT:", options: opts(["a", "b"]) }),
    true,
  );
  assert.equal(needsOptions({ prompt: "Assertion: X\nReason: Y", options: opts(["a"]) }), true);
  assert.equal(needsOptions({ prompt: "Which?", options: opts(["Both A and C", "x"]) }), true);
  assert.equal(
    needsOptions({
      prompt: "How should the incision be extended?",
      options: opts(["Across the midline", "Down"]),
    }),
    false,
  );
});

test("bare statement stems are caught in applied mode", () => {
  assert.equal(bareStatementStem("Regarding the arcuate line:"), true);
  assert.equal(bareStatementStem("Which of the following is true?"), true);
  assert.equal(bareStatementStem("Which of the following is correct about the linea alba?"), true);
  assert.equal(bareStatementStem("Concerning the rectus sheath:\n1. ...\n2. ..."), false);
  assert.equal(
    bareStatementStem("A surgeon extends a subcostal incision. Which structure is at risk?"),
    false,
  );
});

test("applied questions must name two facts and the step that joins them", () => {
  assert.match(
    factsProblem({ facts: [{ fact: "a", page: "Slide 26" }], link: "x" }),
    /fewer than two/,
  );
  assert.match(
    factsProblem({ facts: [{ fact: "a" }, { fact: "A " }], link: "x" }),
    /fewer than two/,
  );
  assert.match(factsProblem({ facts: [{ fact: "a" }, { fact: "b" }], link: "" }), /no reasoning/);
  assert.equal(
    factsProblem({
      facts: [{ fact: "subcostal: gallbladder" }, { fact: "chevron: liver resection" }],
      link: "extend across midline",
    }),
    null,
  );
});

test("cover-the-options verdicts", () => {
  const q = {
    prompt: "How should it be extended?",
    correct_answer: "B",
    options: [
      { id: "A", text: "Down" },
      { id: "B", text: "Across the midline" },
    ],
  };
  const ok = {
    id: "q1",
    answer: "B",
    own_answer: "across the midline",
    own_matches: "B",
    supported: true,
    facts_needed: 2,
  };
  assert.equal(checkVerdict(q, ok, { open: true, applied: true }), null);
  assert.match(
    checkVerdict(q, { ...ok, own_answer: "" }, { open: true }),
    /vague without the options/,
  );
  assert.match(
    checkVerdict(q, { ...ok, own_matches: "A" }, { open: true }),
    /does not match the key/,
  );
  assert.match(
    checkVerdict(q, { ...ok, facts_needed: 1 }, { open: true, applied: true }),
    /one fact alone/,
  );
  // Recall mode does not ask for two facts; option-dependent formats skip the own-answer rule.
  assert.equal(checkVerdict(q, { ...ok, facts_needed: 1 }, { open: true, applied: false }), null);
  assert.equal(checkVerdict(q, { ...ok, own_answer: "" }, { open: false }), null);
});

test("the hidden step never shows options; the combined call asks for own answers first", () => {
  const items = [
    {
      id: "q1",
      prompt: "How should it be extended?",
      options: [{ id: "A", text: "SECRET-OPTION" }],
      open: true,
      own: "across",
    },
  ];
  assert.doesNotMatch(openCheckPrompt(items, "pages"), /SECRET-OPTION/);
  assert.match(
    checkerPrompt(items, "pages"),
    /Your own answer before seeing the options: "across"/,
  );
  const combined = combinedCheckPrompt(items, "pages");
  assert.ok(combined.indexOf("PART 1") < combined.indexOf("SECRET-OPTION"));
  assert.match(combined, /"own_answer"/);
});

test("end to end with a fake model: hidden-options check, one rewrite, caps", async () => {
  const opts = (tag) =>
    ["Alpha one", "Bravo two", "Charlie three", "Delta four", "Echo five"].map((t, i) => ({
      id: "ABCDE"[i],
      text: `${t} ${tag}`,
    }));
  const mcq = (prompt, extra = {}) => ({
    prompt,
    correct_answer: "B",
    options: opts(prompt.length),
    why: "Because.",
    wrong: { A: "No.", C: "No.", D: "No.", E: "No." },
    facts: [
      { fact: "fact one", page: "Slide 26" },
      { fact: "fact two", page: "Slide 27" },
    ],
    link: "joins them",
    source_refs: [{ file: "Incisions.pptx", page: "Slide 8" }],
    ...extra,
  });
  let writes = 0;
  const seen = { open: 0, options: 0 };
  const call = async (system, user, o) => {
    if (o.model === "checker") {
      const ids = [...user.matchAll(/^(q\d+)\./gm)].map((m) => m[1]);
      if (/options hidden/.test(user)) {
        seen.open++;
        // Vague stems cannot be answered with the options covered.
        return {
          results: ids.map((id) => ({
            id,
            own_answer: new RegExp(`^${id}\\. VAGUE`, "m").test(user) ? "" : "the answer",
            facts_needed: 2,
          })),
        };
      }
      seen.options++;
      return {
        results: ids.map((id) => ({
          id,
          answer: new RegExp(`^${id}\\. WRONGKEY`, "m").test(user) ? "E" : "B",
          own_matches: "B",
          supported: true,
          negative_fair: true,
          facts_needed: 2,
        })),
      };
    }
    writes++;
    if (/failed a quality check/.test(user))
      return {
        questions: [mcq(`Rewritten case ${writes}: which structure is at risk when extending it?`)],
      };
    return {
      skills: ["case decision"],
      concerns: [],
      questions: [
        mcq(
          `Case ${writes}: a surgeon extends a subcostal incision; which structure lies in the way?`,
        ),
        mcq(
          `WRONGKEY ${writes}: the inferior epigastric vessel is closest to which landmark here?`,
        ),
        mcq(`VAGUE ${writes} the incision?`),
        mcq("Regarding the arcuate line:"),
        mcq(`Single ${writes}: which nerve supplies the skin at the umbilicus level?`, {
          facts: [{ fact: "only one" }],
        }),
        mcq(`Listed ${writes}: which is NOT a listed complication of healing?`),
      ],
    };
  };
  const report = await writeQuestions({
    profile: { course: "MBBS", year: "Year 2" },
    documents: [deck],
    type: "mcq",
    target: 10,
    applied: true,
    exclude: [],
    call,
    writerThinking: "off",
    checkerThinking: "off",
    accept: () => null,
    deadlineMs: 60_000,
  });
  const reasons = report.dropped.map((d) => d.reason).join(" | ");
  assert.match(reasons, /listed/);
  assert.match(reasons, /bare "Regarding X:"/);
  assert.match(reasons, /fewer than two facts/);
  assert.match(reasons, /checker chose E/);
  assert.match(reasons, /vague without the options/);
  assert.ok(seen.open > 0 && seen.options > 0);
  assert.ok(
    report.questions.some((q) => /^Rewritten/.test(q.prompt)),
    "a rewrite was kept",
  );
  assert.ok(report.questions.length <= 10);
  for (const q of report.questions) {
    assert.match(q.explanation, /Why not the others/);
    assert.equal(q.facts, undefined, "facts stay hidden from students");
    assert.equal(q.link, undefined);
  }
  assert.equal(report.trace.length, report.questions.length);
  assert.ok(report.timings.every((t) => t.checkMs === t.openMs + t.optionsMs));
});
