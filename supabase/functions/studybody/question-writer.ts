// Question writer, version 2 (2026-12-22, branch questions-v2).
//
// What changed from the writer in index.ts, and why (owner's brief):
// - It knows the student: course, field and stage (preclinical / clinical /
//   final, or the law and other-course equivalents), and pitches to that.
// - It reads the file's own objectives or outline first and steers every batch
//   by them.
// - Parallel batches each get their OWN section of the file, so they stop
//   writing the same question; one extra batch joins ideas across sections.
// - Every batch is checked blind by a second call before a student sees it:
//   the checker answers without the key, from the cited pages only. Mismatches,
//   two right answers, unsupported answers and unfair EXCEPT items are dropped.
// - Explanations say why the key is right and why each wrong option is wrong.
// - When the material runs out it returns fewer good questions. It no longer
//   tops up from "general knowledge".
//
// Pure where possible: the model call is injected, so scripts/question-lab.ts
// can run this module directly against a file and the tests can run without
// any network.

import { fixedOrderMcq } from "./question-quality.ts";

export type Field = "medicine" | "law" | "other";
export type Stage = "preclinical" | "clinical" | "final" | "early" | "later" | "bar";

export interface WriterProfile {
  name?: string | null;
  university?: string | null;
  year?: string | null;
  course?: string | null;
  discipline?: string | null;
  study_track?: string | null;
  curriculum?: string | null;
  exam_format?: string | null;
  weak_areas?: string[] | null;
}

export interface WriterDocument {
  id: string;
  file_name: string;
  folder?: string | null;
  excerpt: string;
}

export interface Learner {
  field: Field;
  stage: Stage;
  course: string;
  year: number | null;
  // "student" when they told us (study_track); "guess" when inferred from year.
  stageSource: "student" | "guess";
}

// ── Who is this for ──────────────────────────────────────────────────────────

const HEALTH =
  /\b(mbbs|mbchb|medic|surgery|anatomy|physiolog|biochem|patholog|pharm|nurs|dent|bds|optom|physio|radiograph|lab(oratory)? sci|public health|health)/i;
const LAW = /\b(law|llb|legal|bar\b|barrister)/i;

/** Year of study as a number: "Year 2", "200", "300L", "2nd year" -> 2. */
export function studyYear(year: unknown): number | null {
  if (typeof year !== "string") return null;
  const level = year.match(/\b([1-7])00\s*l?\b/i);
  if (level) return Number(level[1]);
  const plain = year.match(/\b([1-7])(st|nd|rd|th)?\b/);
  return plain ? Number(plain[1]) : null;
}

export function learnerLevel(profile: WriterProfile = {}): Learner {
  const course = (profile.course || "").trim();
  const text = `${profile.discipline || ""} ${course} ${profile.curriculum || ""}`;
  const field: Field =
    profile.discipline === "medicine"
      ? "medicine"
      : profile.discipline === "law"
        ? "law"
        : HEALTH.test(text)
          ? "medicine"
          : LAW.test(text)
            ? "law"
            : "other";
  const year = studyYear(profile.year);
  const track = (profile.study_track || "").toLowerCase();

  if (field === "medicine") {
    // The student's own answer wins over any guess from the year: schools
    // differ in when clinical years start.
    if (/pre/.test(track))
      return { field, stage: "preclinical", course, year, stageSource: "student" };
    if (/final/.test(track)) return { field, stage: "final", course, year, stageSource: "student" };
    if (/clinic/.test(track))
      return { field, stage: "clinical", course, year, stageSource: "student" };
    const stage: Stage =
      year === null || year <= 3 ? "preclinical" : year >= 6 ? "final" : "clinical";
    return { field, stage, course, year, stageSource: "guess" };
  }
  if (field === "law") {
    if (/school|bar/.test(`${track} ${course}`.toLowerCase()))
      return { field, stage: "bar", course, year, stageSource: "student" };
    return {
      field,
      stage: year !== null && year >= 3 ? "later" : "early",
      course,
      year,
      stageSource: "guess",
    };
  }
  return {
    field,
    stage: year !== null && year >= 3 ? "later" : "early",
    course,
    year,
    stageSource: "guess",
  };
}

function learnerLine(l: Learner, p: WriterProfile): string {
  const stage: Record<Stage, string> = {
    preclinical: "preclinical (basic medical sciences)",
    clinical: "clinical years",
    final: "final year",
    early: "early years",
    later: "later years",
    bar: "Law School (Bar Part II)",
  };
  return [
    `Course: ${l.course || "not given"}`,
    `Year: ${p.year || "not given"}`,
    `Stage: ${stage[l.stage]}${l.stageSource === "guess" ? " (inferred from the year)" : ""}`,
    `School: ${p.university || "not given"}`,
    `Exam format: ${p.exam_format || "MCQ"}`,
  ].join("\n");
}

// ── What is in the file ──────────────────────────────────────────────────────

export interface Unit {
  file: string;
  label: string; // "Slide 8", "Page 12", or "Part 3"
  text: string;
}

const LABEL = /^\[((?:Slide|Page|Pages|Chunk)\s+[^\]]+)\]/i;

/**
 * Split each document into its slides or pages, keyed by the label the
 * excerpt already carries. Overlapping chunks repeat some slides; the longest
 * copy of each label wins. Text with no labels is cut into ~2,000-character
 * parts so it can still be divided between batches.
 */
export function splitUnits(documents: WriterDocument[]): Unit[] {
  const out: Unit[] = [];
  for (const doc of documents) {
    const text = (doc.excerpt || "").trim();
    if (!text) continue;
    const pieces = text.split(/\n(?=\[(?:Slide|Page|Pages|Chunk)\s+[^\]]+\])/i);
    if (pieces.length === 1 && !LABEL.test(pieces[0])) {
      for (let i = 0, n = 1; i < text.length; i += 2000, n++)
        out.push({ file: doc.file_name, label: `Part ${n}`, text: text.slice(i, i + 2000) });
      continue;
    }
    const byLabel = new Map<string, Unit>();
    const order: string[] = [];
    for (const piece of pieces) {
      const m = piece.trim().match(LABEL);
      const label = m ? m[1].replace(/\s+/g, " ").trim() : `Part ${order.length + 1}`;
      const body = m ? piece.trim().slice(m[0].length).trim() : piece.trim();
      if (!body) continue;
      const existing = byLabel.get(label);
      if (!existing) {
        order.push(label);
        byLabel.set(label, { file: doc.file_name, label, text: body });
      } else if (body.length > existing.text.length) existing.text = body;
    }
    for (const label of order) out.push(byLabel.get(label)!);
  }
  return out;
}

const unitText = (u: Unit) => `[${u.label}] (${u.file})\n${u.text}`;

/** Contiguous groups of units with roughly equal amounts of text. */
export function sectionise(units: Unit[], parts: number): Unit[][] {
  if (parts <= 1 || units.length <= 1) return [units];
  const n = Math.min(parts, units.length);
  const total = units.reduce((s, u) => s + u.text.length, 0);
  const groups: Unit[][] = [];
  let current: Unit[] = [];
  let size = 0;
  for (let i = 0; i < units.length; i++) {
    current.push(units[i]);
    size += units[i].text.length;
    const groupsLeft = n - groups.length - 1;
    const unitsLeft = units.length - i - 1;
    if (groupsLeft > 0 && (size >= total / n || unitsLeft === groupsLeft)) {
      groups.push(current);
      current = [];
      size = 0;
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

const OBJECTIVE_HEADER =
  /\b(learning objectives?|objectives?|learning outcomes?|intended outcomes?|at the end of (this|the) (lecture|chapter|session|class|unit)|you should be able to|outline|contents|overview|key points)\b/i;

/**
 * The lecturer's own statement of what to know: a slide or page near the
 * start headed "Objectives", "Learning outcomes", "Outline" and the like, or,
 * failing that, an early slide that is just a list of short topic lines (an
 * unlabelled outline, as in most lecture decks). Null when there is neither.
 */
export function findObjectives(units: Unit[]): string | null {
  const early = units.slice(0, 5);
  // Only the heading line: "contents" or "overview" inside ordinary prose
  // ("the intra-abdominal contents") is not an objectives slide.
  const heading = (u: Unit) => {
    const first = u.text.split("\n").find((l) => l.trim()) ?? "";
    return first.length <= 80 ? first : "";
  };
  const headed = early.find((u) => OBJECTIVE_HEADER.test(heading(u)));
  if (headed) return headed.text.slice(0, 1500);
  for (const u of early.slice(1)) {
    const lines = u.text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const short = lines.filter((l) => l.length <= 70);
    if (lines.length >= 4 && short.length / lines.length >= 0.8) return u.text.slice(0, 1500);
  }
  return null;
}

/** One line per slide or page: its label and its first line, as a map of the file. */
export function headings(units: Unit[]): string {
  return units
    .map((u) => {
      const first = u.text.split("\n").find((l) => l.trim().length > 2) || "";
      return `${u.label}: ${first.trim().slice(0, 90)}`;
    })
    .join("\n");
}

/** Key points for a file too long to send whole: each unit's first lines. */
function keyPoints(units: Unit[], budget: number): string {
  const per = Math.max(200, Math.floor(budget / Math.max(1, units.length)));
  return units.map((u) => `[${u.label}] (${u.file})\n${u.text.slice(0, per)}`).join("\n\n");
}

// ── The prompt ───────────────────────────────────────────────────────────────

// Fixed option wording. Must match fixedOrderMcq in question-quality.ts, which
// keeps these options in place when the others are re-lettered.
const ASSERTION_OPTIONS = [
  "Both are true and the reason explains the assertion",
  "Both are true but the reason does not explain the assertion",
  "The assertion is true but the reason is false",
  "The assertion is false but the reason is true",
  "Both the assertion and the reason are false",
];
const NUMBERED_OPTIONS = [
  "1, 2 and 3 are correct",
  "1 and 3 are correct",
  "2 and 4 are correct",
  "Only 4 is correct",
  "All four are correct",
];

const CHALLENGE_GUIDE = `MODE: CHALLENGE. The hardest questions in the set, still fair.
- Each question joins facts from 2 or 3 DIFFERENT slides or pages, with MORE THAN ONE reasoning step (for example: a finding points to a structure, and that structure decides the procedure).
- Every fact needed is in the material. No trivia, no tricks, no extra-long text: the difficulty is in the reasoning, not the reading.
- Cite every page the answer depends on; return "facts" (each with its page) and "link" (the reasoning steps, in one line).
- If the material cannot support a good challenge question, return fewer.`;

function levelGuide(l: Learner, applied: boolean, challenge = false): string {
  if (challenge) return `${CHALLENGE_GUIDE}\n\n${levelGuide(l, true)}`;
  if (!applied) {
    return `MODE: RECALL. Ask for precise facts directly, with no story or invented situation. The difficulty comes from WHICH fact: the detail a student who skimmed would confuse (a neighbouring value, the other branch, the stated exception, the order of steps, near-identical terms).`;
  }
  const medicine: Record<string, string> = {
    preclinical: `LEVEL: preclinical. Write 2-3 sentence applied questions: an injury, lesion, abnormal finding, experiment or change, then what follows from it (the structure, supply, mechanism or consequence). Join TWO facts. No long patient stories.`,
    clinical: `LEVEL: clinical. Write cases of 4-6 sentences (age, presentation, one or two key findings, a result where relevant). Ask for the diagnosis, next step, choice of procedure or complication. Use anatomy or basic science only when it explains the decision. Wrong options are the alternatives a student at this level actually confuses.`,
    final: `LEVEL: final year. Ask about management priorities, contraindications and interpreting results. Cases include some normal or irrelevant findings, as real cases do, with a moderate reading load.`,
  };
  const law: Record<string, string> = {
    early: `LEVEL: early law. Give a short set of facts and ask which rule or principle governs it, or what a key case decided and why.`,
    later: `LEVEL: later law. Give one set of facts with several issues: spot the issue, choose the governing rule, apply it. Wrong options are rules that apply in nearby but different situations.`,
    bar: `LEVEL: Law School. Practice scenarios: procedure, ethics and drafting choices, and what counsel must do next.`,
  };
  const other: Record<string, string> = {
    early: `LEVEL: early years. Applied questions combine two ideas from the material, in the field's own situation: a client, a circuit, a set of accounts, a data set, a piece of code.`,
    later: `LEVEL: later years. Applied questions combine three or more ideas, with fewer hints in the stem, in the field's own situation: a client, a circuit, a set of accounts, a data set, a piece of code.`,
  };
  const base =
    l.field === "medicine"
      ? (medicine[l.stage] ?? medicine.preclinical)
      : l.field === "law"
        ? `${law[l.stage] ?? law.early}\nNever mix countries' laws: use only the jurisdiction the material uses.`
        : (other[l.stage] ?? other.early);
  return `MODE: APPLIED. The student must USE the material, not just recognise it.
${base}

COMBINE FACTS (the test of an applied question):
- Every question needs at least TWO separate facts from the material, joined by a reasoning step: a lab value to a mechanism, a finding to a cause, a set of facts to a rule, an operation to the structure at risk.
- If either fact ALONE gives the answer, it is a recall question: rewrite it so both are needed, or leave it out.
- For each question return "facts" (each fact used, with its page) and "link" (the one-line reasoning step that joins them).

CASES AND SITUATIONS:
- The person and the story may be invented. Every fact needed to ANSWER must come from the material.
- Give lab values with units and the normal range, e.g. "Hb 8.2 g/dL (normal 12-16)".
- Every detail must help the student reason${l.field === "medicine" && (l.stage === "clinical" || l.stage === "final") ? ", or be a realistic normal finding" : ""}. No decoration.
- Never start with only "Regarding X:" or "Which of the following is true?": the stem must pose a problem.

EXAMPLE
Weak (one fact): "Which incision is used for extensive liver resection?"
Better (two facts joined): "A surgeon removing a gallbladder through a right subcostal incision finds a tumour that needs an extensive liver resection. How should the incision be extended?"
Its answer without the options: across the midline, into a double subcostal (chevron) incision.
Facts joined: the subcostal incision gives gallbladder access (one slide); the chevron incision is used for extensive hepatic resection (another slide).`;
}

const WRITING_RULES = `
FIRST decide what kinds of thinking this material calls for: case decision, rule application, problem solving, data interpretation, code, prediction or argument. One file can need more than one. Write questions of those kinds.
- Use a patient or clinical case ONLY when the material is clinical (it discusses patients, diseases, injuries, procedures, operations or treatment). Otherwise use the field's own kind of applied situation.

WRITING RULES:
- Ask what an examiner would test: mechanisms, how to tell similar things apart, conditions and exceptions, indications and complications, supply and relations, values and order. No trivia (dates, who discovered what, acronym expansions).
- Every wrong option is a mistake a real student at this level would make: a sibling from the same list, a one-word swap that flips the fact (medial for lateral, superior for inferior), the right fact about a neighbouring structure or step, or a true statement that does not answer this stem. Never an absurd or off-topic option.
- Options are similar in length and style. The right one must not be the longest or the most detailed.
- Except in formats that depend on the options (statement stems, EXCEPT, assertion-reason, numbered statements), a good student should be able to answer with the options covered.
- Name the topic in the question. NEVER write "the excerpt", "the lecture", "the slide", "the text", "the notes" or "listed" in a question or explanation.
- Exactly one defensible answer.
- One question per idea. Never ask the same fact twice, reworded or backwards.
- If the file contradicts itself or a point looks wrong, do not test that point; put it in "concerns".
- If the material runs out, return FEWER questions. Never pad with weak ones or with facts that are not in the file.

EXAM FORMATS (these match real medical school papers; use them, fairly):
- Five options, A to E.
- Mix the stem forms: direct questions; statement stems ("Regarding X:" where exactly one option is true; RECALL mode only); EXCEPT/NOT; assertion-reason; numbered statements.
- EXCEPT/NOT: at most one question in four, with the negative word in CAPITALS. The odd one out must be WRONG IN FACT, not merely missing from the file. Four options must be true.
- "All of the above" / "None of the above": rare (at most one in ten), and only when it is genuinely right or wrong for a reason a student must know.
- Assertion-reason: the stem is exactly "Assertion: <statement>\\nReason: <statement>" and the options are exactly, in this order: ${ASSERTION_OPTIONS.map((o) => `"${o}"`).join(", ")}.
- Numbered statements: the stem is "Concerning X:" then four statements numbered 1 to 4 on their own lines, and the options are exactly, in this order: ${NUMBERED_OPTIONS.map((o) => `"${o}"`).join(", ")}.
- Single-answer options are re-lettered after you return them, so explanations name options by what they say, never by letter.
`;

const WRITER_SYSTEM = `You write exam practice questions for one student, from their own study material. Every question, answer and explanation must be supported by the material provided. Never use a fact the material does not contain. In applied questions the person and story may be invented, but every fact needed to answer must come from the material. Cite every slide or page a question depends on, using the exact labels shown in the material. Return strict JSON only.`;

const MCQ_SHAPE = `{
  "skills": ["the kinds of thinking you used"],
  "concerns": ["any contradiction or error you noticed in the material, with its label"],
  "questions": [
    {
      "prompt": "the question",
      "options": [{"id":"A","text":"..."},{"id":"B","text":"..."},{"id":"C","text":"..."},{"id":"D","text":"..."},{"id":"E","text":"..."}],
      "correct_answer": "C",
      "why": "one or two sentences: why the right answer is right",
      "wrong": {"A": "one short line: why this is wrong", "B": "...", "D": "...", "E": "..."},
      "form": "direct | statement | negative | assertion_reason | numbered | combination",
      "facts": [{"fact": "applied mode: each separate fact the answer needs", "page": "Slide 26"}],
      "link": "applied mode: the one-line reasoning step that joins the facts",
      "objective": "the objective or heading this tests",
      "source_refs": [{"file": "file name", "page": "Slide 8"}]
    }
  ]
}`;

const ESSAY_SHAPE = `{
  "skills": ["..."],
  "concerns": ["..."],
  "questions": [
    {
      "prompt": "the question",
      "options": [],
      "correct_answer": "the model answer: 2 to 6 short lines, one key point per line",
      "why": "one or two sentences pointing at what earns the marks",
      "rubric": ["marking point 1", "marking point 2"],
      "objective": "the objective or heading this tests",
      "source_refs": [{"file": "file name", "page": "Slide 8"}]
    }
  ]
}`;

/** The student's own feedback, already turned into instructions (src/lib/question-tuning.ts). */
export interface Tuning {
  pitch?: "harder" | "easier";
  moreApplied?: boolean;
  stayOnObjectives?: boolean;
  clearer?: boolean;
}

export function tuningLines(t: Tuning | undefined): string {
  if (!t) return "";
  const lines: string[] = [];
  if (t.pitch === "harder")
    lines.push(
      "They scored above 85% in their last two sets: pitch one step harder (more facts combined, closer distractors, fewer hints).",
    );
  if (t.pitch === "easier")
    lines.push(
      "They found the last two sets too hard and scored below 50%: pitch one step easier (fewer facts per question, clearer stems), still exam-style.",
    );
  if (t.moreApplied)
    lines.push("They asked for fewer pure-recall questions: make most questions applied.");
  if (t.stayOnObjectives)
    lines.push(
      "They said recent questions missed their exam focus: stay close to the lecturer's objectives and the main headings.",
    );
  if (t.clearer) lines.push("They found some questions unclear: keep stems plain and unambiguous.");
  return lines.length ? `THIS STUDENT'S FEEDBACK:\n- ${lines.join("\n- ")}\n` : "";
}

export type QKind = "recall" | "applied" | "challenge";

export interface BatchPlan {
  kind: "section" | "linking" | "topup";
  /** Mixed sets only: the kind of question this batch writes. */
  qkind?: QKind;
  count: number;
  material: string;
  labels: string[];
}

export function writerPrompt(opts: {
  profile: WriterProfile;
  learner: Learner;
  applied: boolean;
  type: "mcq" | "essay";
  topic?: unknown;
  objectives: string | null;
  map: string;
  batch: BatchPlan;
  exclude: string[];
  tuning?: Tuning;
  challenge?: boolean;
}): string {
  const { batch } = opts;
  const task =
    batch.kind === "linking"
      ? `YOUR TASK: write ${batch.count} question(s) that each JOIN facts from two DIFFERENT slides or pages of the material below (for example a structure on one slide and the incision or complication on another). Cite both.`
      : batch.kind === "topup"
        ? `YOUR TASK: write ${batch.count} more question(s) from any part of the material that the "Already asked" list has not covered.`
        : `YOUR TASK: write ${batch.count} question(s) from THIS SECTION of the material only (${batch.labels[0]} to ${batch.labels[batch.labels.length - 1]}). Other sections are being written by someone else at the same time.`;
  return `STUDENT:
${learnerLine(opts.learner, opts.profile)}

TOPIC: ${typeof opts.topic === "object" && opts.topic ? JSON.stringify(opts.topic) : "(the material below)"}

${opts.objectives ? `WHAT THE LECTURER WANTS STUDENTS TO KNOW (their objectives or outline - steer your questions by these; answers still come only from the material):\n${opts.objectives}\n\n` : ""}MAP OF THE WHOLE FILE (for context; do not write from slides you cannot read):
${opts.map}

${task}
Question type: ${opts.type === "mcq" ? "multiple choice, five options" : "written answer"}.

${levelGuide(opts.learner, opts.applied, opts.challenge)}
${tuningLines(opts.tuning)}${opts.type === "mcq" ? WRITING_RULES : WRITING_RULES.split("EXAM FORMATS")[0]}
Already asked (do NOT repeat or reword):
${
  opts.exclude.length
    ? opts.exclude
        .slice(-60)
        .map((p, i) => `${i + 1}. ${p}`)
        .join("\n")
    : "(none)"
}

MATERIAL:
${batch.material}

Return JSON exactly in this shape:
${opts.type === "mcq" ? MCQ_SHAPE : ESSAY_SHAPE}`;
}

/** Divide the work: section batches plus, for two or more batches, one linking batch. */
export function planBatches(
  units: Unit[],
  target: number,
  batchSize = 5,
  wholeFileBudget = 30_000,
): BatchPlan[] {
  const n = Math.max(1, Math.ceil(target / batchSize));
  const whole = units.map(unitText).join("\n\n");
  const wholeMaterial = whole.length <= wholeFileBudget ? whole : keyPoints(units, wholeFileBudget);
  if (n === 1 || units.length < 3) {
    return [
      {
        kind: "section",
        count: target,
        material: wholeMaterial,
        labels: [units[0]?.label ?? "", units[units.length - 1]?.label ?? ""],
      },
    ];
  }
  const linking = Math.min(batchSize, Math.max(1, Math.round(target / 5)));
  const rest = target - linking;
  const sections = sectionise(units, Math.max(1, Math.ceil(rest / batchSize)));
  const plans: BatchPlan[] = sections.map((group, i) => {
    const share =
      Math.round((rest * (i + 1)) / sections.length) - Math.round((rest * i) / sections.length);
    return {
      kind: "section",
      count: share,
      material: group.map(unitText).join("\n\n"),
      labels: group.map((u) => u.label),
    };
  });
  plans.push({
    kind: "linking",
    count: linking,
    material: wholeMaterial,
    labels: units.map((u) => u.label),
  });
  return plans.filter((p) => p.count > 0);
}

// ── Mixed sets ───────────────────────────────────────────────────────────────

/** Owner's mix (2026-12-22): per 10, 3 recall, 4 applied, 3 challenge; per 5, 2/2/1. */
export function mixCounts(n: number): Record<QKind, number> {
  const challenge = Math.floor(n * 0.3);
  const recall = Math.round(n * 0.3);
  return { recall, applied: Math.max(0, n - challenge - recall), challenge };
}

/** One batch per (section, kind), plus the whole-file batch for challenge questions. */
export function planMixed(
  units: Unit[],
  mix: Record<QKind, number>,
  batchSize = 5,
  wholeFileBudget = 30_000,
): BatchPlan[] {
  const whole = units.map(unitText).join("\n\n");
  const wholeMaterial = whole.length <= wholeFileBudget ? whole : keyPoints(units, wholeFileBudget);
  const k = Math.max(1, Math.min(units.length, Math.ceil((mix.recall + mix.applied) / batchSize)));
  const sections = sectionise(units, k);
  const split = (total: number, i: number) =>
    Math.round((total * (i + 1)) / sections.length) - Math.round((total * i) / sections.length);
  const plans: BatchPlan[] = [];
  sections.forEach((group, i) => {
    const material = group.map(unitText).join("\n\n");
    const labels = group.map((u) => u.label);
    for (const qkind of ["recall", "applied"] as const) {
      const count = split(mix[qkind], i);
      if (count > 0) plans.push({ kind: "section", qkind, count, material, labels });
    }
  });
  if (mix.challenge > 0)
    plans.push({
      kind: "linking",
      qkind: "challenge",
      count: mix.challenge,
      material: wholeMaterial,
      labels: units.map((u) => u.label),
    });
  return plans;
}

/** Where the challenge questions go, 1-based: for 10, at 4, 7 and 9 (owner's order). */
export function challengeSlots(n: number, c: number): number[] {
  if (c <= 0 || n < 3) return [];
  const base =
    c === 1
      ? [0.7]
      : c === 2
        ? [0.5, 0.8]
        : c === 3
          ? [0.4, 0.7, 0.9]
          : Array.from({ length: c }, (_, i) => 0.35 + (0.55 * i) / (c - 1));
  const slots: number[] = [];
  for (const b of base) {
    let p = Math.min(n - 1, Math.max(3, Math.round(b * n)));
    // Never two challenge questions together, never first two or last.
    while (slots.includes(p) || slots.includes(p - 1) || slots.includes(p + 1)) p++;
    if (p <= n - 1) slots.push(p);
  }
  return slots;
}

/**
 * The set's order: two recall first, challenge at its slots (never adjacent),
 * applied last; the rest of the recall spread through the middle. Works with
 * whatever arrived, so a short challenge count still gives a sensible order.
 */
export function arrangeMixed<T extends { kind?: unknown }>(qs: T[]): T[] {
  const of = (k: QKind) => qs.filter((q) => q.kind === k);
  const recall = of("recall");
  const applied = of("applied");
  const challenge = of("challenge");
  const other = qs.filter((q) => !["recall", "applied", "challenge"].includes(String(q.kind)));
  const n = qs.length;
  const slots = challengeSlots(n, challenge.length);
  const out: (T | undefined)[] = Array(n).fill(undefined);
  slots.forEach((p, i) => (out[p - 1] = challenge[i]));
  const leftoverChallenge = challenge.slice(slots.length);
  const free = out.map((q, i) => (q ? -1 : i)).filter((i) => i >= 0);
  const first = recall.slice(0, 2);
  const restRecall = recall.slice(2);
  const fill: T[] = [...first];
  // Remaining recall spread evenly through the applied questions; applied ends the set.
  const middle = [...applied, ...other];
  const step = restRecall.length
    ? Math.max(1, Math.floor(middle.length / (restRecall.length + 1)))
    : 0;
  const mixedMiddle: T[] = [];
  let r = 0;
  middle.forEach((q, i) => {
    if (r < restRecall.length && step && i > 0 && i % step === 0) mixedMiddle.push(restRecall[r++]);
    mixedMiddle.push(q);
  });
  while (r < restRecall.length)
    mixedMiddle.splice(Math.max(0, mixedMiddle.length - 1), 0, restRecall[r++]);
  fill.push(...mixedMiddle, ...leftoverChallenge);
  free.forEach((i, j) => (out[i] = fill[j]));
  return out.filter((q): q is T => !!q);
}

// ── Turning the model's answer into stored questions ─────────────────────────

const SOURCE_TALK =
  /\b(the|this) (excerpt|lecture|slide|text|notes|passage|material)s?\b|\blisted\b/i;

/** A stem that leans on the file itself ("according to the lecture", "listed"). */
export function talksAboutSource(question: Record<string, unknown>): boolean {
  return typeof question.prompt === "string" && SOURCE_TALK.test(question.prompt);
}

export function isNegativeStem(prompt: unknown): boolean {
  return typeof prompt === "string" && /\b(EXCEPT|NOT|INCORRECT|FALSE|odd one out)\b/.test(prompt);
}

export function hasAllOrNone(question: Record<string, unknown>): boolean {
  const options = question.options as { text?: string }[] | undefined;
  return (
    Array.isArray(options) &&
    options.some((o) => /\b(all|none) of the above\b/i.test(o?.text || ""))
  );
}

/**
 * Formats a student can only answer by reading the options: EXCEPT/NOT,
 * assertion-reason, numbered statements, all/none of the above and other
 * combination keys. They skip the hidden-options step but get the normal check.
 */
export function needsOptions(question: Record<string, unknown>): boolean {
  return fixedOrderMcq(question) || isNegativeStem(question.prompt) || hasAllOrNone(question);
}

/** A stem that poses no problem: just "Regarding X:" or "Which of the following is true?". */
export function bareStatementStem(prompt: unknown): boolean {
  if (typeof prompt !== "string") return false;
  const p = prompt.trim();
  return (
    /^(regarding|concerning|about|with regard to|in relation to)\b[^?\n]{0,90}:$/i.test(p) ||
    /^which of the following( statements)? (is|are) (true|correct|false|incorrect)( (about|regarding|of) [^?\n]{0,80})?\??$/i.test(
      p,
    )
  );
}

/** A challenge question must draw its facts from two or more different pages. */
export function challengePagesProblem(question: Record<string, unknown>): string | null {
  const pages = new Set<string>();
  const add = (p: unknown) => {
    if (typeof p === "string" && p.trim()) pages.add(p.trim().toLowerCase());
  };
  for (const f of Array.isArray(question.facts) ? (question.facts as { page?: unknown }[]) : [])
    add(f?.page);
  if (pages.size < 2)
    for (const r of Array.isArray(question.source_refs)
      ? (question.source_refs as { page?: unknown }[])
      : [])
      add(r?.page);
  return pages.size < 2 ? "challenge: facts from only one page" : null;
}

/** Why an applied question's own account of its reasoning falls short, or null. */
export function factsProblem(question: Record<string, unknown>): string | null {
  const facts = Array.isArray(question.facts) ? (question.facts as { fact?: unknown }[]) : [];
  const distinct = new Set(
    facts
      .map((f) => (typeof f?.fact === "string" ? f.fact.trim().toLowerCase() : ""))
      .filter(Boolean),
  );
  if (distinct.size < 2) return "applied: fewer than two facts";
  if (typeof question.link !== "string" || !question.link.trim())
    return "applied: no reasoning step";
  return null;
}

/**
 * The stored explanation: why the key is right, then one line per wrong
 * option, named by its text (letters are re-shuffled later). A single string
 * so every app version already on phones shows it without changes.
 */
export function buildExplanation(q: Record<string, unknown>): string {
  const why = String(q.why ?? q.explanation ?? "").trim();
  const wrong = q.wrong && typeof q.wrong === "object" ? (q.wrong as Record<string, unknown>) : {};
  const options = Array.isArray(q.options) ? (q.options as { id: string; text: string }[]) : [];
  const lines = options
    .filter(
      (o) =>
        o.id !== q.correct_answer && typeof wrong[o.id] === "string" && String(wrong[o.id]).trim(),
    )
    .map((o) => `- ${o.text}: ${String(wrong[o.id]).trim()}`);
  return lines.length ? `${why}\n\nWhy not the others:\n${lines.join("\n")}` : why;
}

// ── The blind check ──────────────────────────────────────────────────────────

const OPEN_CHECKER_SYSTEM = `You check exam questions before a student sees them. You get each question WITHOUT its options, plus the pages it cites. Answer each one in your own words using ONLY those pages, as a good student would with the options covered. Be strict. Return strict JSON only.`;

const CHECKER_SYSTEM = `You check exam questions before a student sees them. You get each question and its options but NOT the marked answer, plus the pages it cites. Answer each one yourself using ONLY those pages. Be strict. Return strict JSON only.`;

type CheckItem = {
  id: string;
  prompt: string;
  options: { id: string; text: string }[];
  /** Answerable with the options covered (not EXCEPT, A/R, numbered, all/none). */
  open?: boolean;
  /** The checker's own answer from the hidden-options step. */
  own?: string;
};

/** Step 1: stems only. */
export function openCheckPrompt(items: CheckItem[], pages: string): string {
  return `QUESTIONS (options hidden):
${items.map((q) => `${q.id}. ${q.prompt}`).join("\n\n")}

PAGES THEY CITE:
${pages}

For each question return:
- "own_answer": your answer in a few words, from the pages alone; "" if the question is too vague to answer without seeing options
- "facts_needed": how many separate facts from the pages you had to combine to reach it (1 if a single fact gives it)

{"results":[{"id":"q1","own_answer":"...","facts_needed":2}]}`;
}

const OPTION_FIELDS = `For each question return:
- "answer": the option you would choose, from the pages alone
- "second_answer": another option that could also be defended as correct, or "" if none
- "own_matches": for questions where you gave your own answer first, the option that says the same thing as your own answer, or "" if none does; "" for the others
- "facts_needed": how many separate facts from the pages the answer needs (1 if a single fact gives it)
- "needs_all_cited": true if EVERY cited page holds a fact the answer needs; false if one or more could be dropped
- "supported": true only if the pages contain the facts needed to reach your answer
- "negative_fair": for EXCEPT/NOT/odd-one-out questions only, true if the odd one out is actually WRONG in fact (not merely absent from the pages) and the other four are true; null for other questions
- "calculation": if the answer needs arithmetic, the expression that gives it, using only numbers and + - * / ( ) ^, e.g. "(120-80)/3"; otherwise ""
- "problem": a few words if something is wrong with the question, else ""

{"results":[{"id":"q1","answer":"C","second_answer":"","own_matches":"C","facts_needed":2,"needs_all_cited":true,"supported":true,"negative_fair":null,"calculation":"","problem":""}]}`;

const withOptions = (q: CheckItem) =>
  `${q.id}. ${q.prompt}\n${q.options.map((o) => `   ${o.id}. ${o.text}`).join("\n")}`;

/** Step 2 (or the only step): with options, plus the checker's own earlier answers. */
export function checkerPrompt(items: CheckItem[], pages: string): string {
  return `QUESTIONS:
${items
  .map(
    (q) =>
      withOptions(q) +
      (q.own === undefined
        ? ""
        : q.own
          ? `\n   (Your own answer before seeing the options: "${q.own}")`
          : "\n   (You could not answer this before seeing the options.)"),
  )
  .join("\n\n")}

PAGES THEY CITE:
${pages}

${OPTION_FIELDS}`;
}

/** Both steps in one call: own answers first, written before reading the options. */
export function combinedCheckPrompt(items: CheckItem[], pages: string): string {
  const open = items.filter((q) => q.open);
  return `PAGES THEY CITE:
${pages}

PART 1 - options hidden. ${open.length ? `Before reading Part 2, write your own short answer to each of these:\n${open.map((q) => `${q.id}. ${q.prompt}`).join("\n\n")}` : "(none)"}

PART 2 - the questions with their options:
${items.map(withOptions).join("\n\n")}

Return, for each question in Part 2, "own_answer" (your Part 1 answer in a few words, "" if you could not answer it without options or it was not in Part 1) and:
${OPTION_FIELDS.replace('{"id":"q1",', '{"id":"q1","own_answer":"...",')}`;
}

/** Arithmetic only: numbers, + - * / ^ and brackets. Anything else is null. */
export function evaluateArithmetic(expression: string): number | null {
  const src = expression.replace(/\s+/g, "").replace(/×/g, "*").replace(/÷/g, "/");
  if (!src || /[^0-9.+\-*/^()]/.test(src)) return null;
  let i = 0;
  const peek = () => src[i];
  const num = (): number | null => {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (peek() !== ")") return null;
      i++;
      return v;
    }
    if (peek() === "-") {
      i++;
      const v = num();
      return v === null ? null : -v;
    }
    const m = src.slice(i).match(/^\d+(\.\d+)?|^\.\d+/);
    if (!m) return null;
    i += m[0].length;
    return Number(m[0]);
  };
  const power = (): number | null => {
    const base = num();
    if (base === null) return null;
    if (peek() === "^") {
      i++;
      const e = power();
      return e === null ? null : base ** e;
    }
    return base;
  };
  const term = (): number | null => {
    let v = power();
    while (v !== null && (peek() === "*" || peek() === "/")) {
      const op = src[i++];
      const r = power();
      if (r === null) return null;
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const expr = (): number | null => {
    let v = term();
    while (v !== null && (peek() === "+" || peek() === "-")) {
      const op = src[i++];
      const r = term();
      if (r === null) return null;
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  const value = expr();
  return value !== null && i === src.length && Number.isFinite(value) ? value : null;
}

/** The option whose number matches `value` within 1%, if exactly one does. */
export function optionMatchingNumber(
  options: { id: string; text: string }[],
  value: number,
): string | null {
  const hits = options.filter((o) => {
    const m = o.text.replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    if (!m) return false;
    const n = Number(m[0]);
    return Math.abs(n - value) <= Math.max(1e-9, Math.abs(value) * 0.01);
  });
  return hits.length === 1 ? hits[0].id : null;
}

export interface CheckResult {
  id: string;
  answer?: string;
  second_answer?: string;
  supported?: boolean;
  negative_fair?: boolean | null;
  calculation?: string;
  problem?: string;
  own_answer?: string;
  own_matches?: string;
  facts_needed?: number;
  needs_all_cited?: boolean;
}

/** Failures one rewrite may fix; the rest are dropped straight away. */
export const REWRITEABLE = /^(vague without the options|one fact alone answers it)/;

/** Why the checker rejects a question, or null if it passes. */
export function checkVerdict(
  question: Record<string, unknown>,
  r: CheckResult | undefined,
  ctx: { applied?: boolean; open?: boolean; challenge?: boolean } = {},
): string | null {
  if (!r) return "not checked";
  const key = String(question.correct_answer || "").toUpperCase();
  const letter = (v: unknown) =>
    String(v ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 1);
  if (ctx.open && !String(r.own_answer ?? "").trim())
    return "vague without the options (checker could not answer with them covered)";
  const answer = String(r.answer || "")
    .trim()
    .toUpperCase()
    .slice(0, 1);
  if (r.supported === false) return "not supported by the cited pages";
  if (answer && answer !== key) return `checker chose ${answer}, key is ${key}`;
  if (!answer) return "checker could not answer";
  if (ctx.open && letter(r.own_matches) !== key)
    return `own answer without options ("${String(r.own_answer).slice(0, 60)}") does not match the key`;
  const second = String(r.second_answer || "")
    .trim()
    .toUpperCase()
    .slice(0, 1);
  if (second && second !== key && /[A-E]/.test(second))
    return `two defensible answers (${key} and ${second})`;
  if (isNegativeStem(question.prompt) && r.negative_fair === false)
    return "EXCEPT/NOT odd one out is not wrong in fact";
  if (r.calculation && r.calculation.trim()) {
    const value = evaluateArithmetic(r.calculation);
    const options = (question.options as { id: string; text: string }[]) || [];
    if (value === null) return "calculation could not be evaluated";
    const match = optionMatchingNumber(options, value);
    if (match !== key) return `calculation gives ${value}, which is not the key`;
  }
  if (ctx.applied && typeof r.facts_needed === "number" && r.facts_needed < 2)
    return "one fact alone answers it (recall, not applied)";
  if (ctx.challenge && r.needs_all_cited === false)
    return "challenge: does not need every cited page";
  return null;
}

// ── Running it ───────────────────────────────────────────────────────────────

export type Thinking = "off" | "low";

export interface ModelCall {
  (
    system: string,
    user: string,
    opts: { model: "writer" | "checker"; thinking: Thinking; maxTokens: number; timeoutMs: number },
  ): Promise<Record<string, unknown>>;
}

export interface WriteOptions {
  profile: WriterProfile;
  documents: WriterDocument[];
  topic?: unknown;
  type: "mcq" | "essay";
  target: number;
  applied: boolean;
  /** Mixed set (recall + applied + challenge, ordered). Overrides `applied` per batch. */
  mixed?: boolean;
  exclude: string[];
  tuning?: Tuning;
  call: ModelCall;
  writerThinking: Thinking;
  checkerThinking: Thinking;
  /** "two-step" (default): options hidden first, then shown. "one-call": both in one prompt. */
  checkerMode?: "two-step" | "one-call";
  /** Extra checks the caller already has (validMcq, leaksAnswer, sameQuestion). */
  accept: (q: Record<string, unknown>, accepted: Record<string, unknown>[]) => string | null;
  onBatch?: (added: Record<string, unknown>[]) => void;
  log?: (line: string) => void;
  /** Stop starting new work after this many ms (the Edge Function has ~150s). */
  deadlineMs?: number;
}

export type DropStage = "cheap" | "check" | "rewrite" | "limits";

export interface WriteReport {
  questions: Record<string, unknown>[];
  dropped: { reason: string; prompt: string; stage: DropStage }[];
  /** Hidden from students: the facts and reasoning step behind each kept question. */
  trace: { prompt: string; facts: unknown; link: unknown }[];
  concerns: string[];
  skills: string[];
  timings: {
    batch: string;
    writeMs: number;
    /** Hidden-options step + options step (or the one combined call). */
    checkMs: number;
    openMs: number;
    optionsMs: number;
    rewriteMs: number;
    kept: number;
    dropped: number;
  }[];
  totalMs: number;
}

export async function writeQuestions(o: WriteOptions): Promise<WriteReport> {
  const t0 = Date.now();
  const log = o.log ?? (() => {});
  const learner = learnerLevel(o.profile);
  const units = splitUnits(o.documents);
  const objectives = findObjectives(units);
  const map = headings(units);
  const unitByLabel = new Map(units.map((u) => [`${u.file}|${u.label}`.toLowerCase(), u]));
  const unitByBareLabel = new Map(units.map((u) => [u.label.toLowerCase(), u]));

  const accepted: Record<string, unknown>[] = o.exclude.map((prompt) => ({ prompt }));
  const kept: Record<string, unknown>[] = [];
  const dropped: WriteReport["dropped"] = [];
  const trace: WriteReport["trace"] = [];
  const concerns: string[] = [];
  const skills = new Set<string>();
  const timings: WriteReport["timings"] = [];
  const exclude = [...o.exclude];
  const negCap = Math.max(1, Math.floor(o.target / 4));
  const allNoneCap = Math.max(1, Math.floor(o.target / 10));
  let negatives = 0;
  let allNone = 0;

  const pagesFor = (q: Record<string, unknown>): string => {
    const refs = Array.isArray(q.source_refs)
      ? (q.source_refs as { file?: string; page?: string }[])
      : [];
    const found = new Map<string, Unit>();
    for (const r of refs) {
      const page = String(r.page || "")
        .replace(/^\[|\]$/g, "")
        .trim()
        .toLowerCase();
      if (!page) continue;
      // A ref can name a range ("Slides 19-21") or several labels.
      const nums = page.match(/\d+/g) || [];
      const kind = page.startsWith("slide")
        ? "slide"
        : page.startsWith("page")
          ? "page"
          : page.split(" ")[0];
      const candidates =
        nums.length >= 2 && /[-–]/.test(page)
          ? Array.from(
              { length: Math.min(12, Number(nums[1]) - Number(nums[0]) + 1) },
              (_, k) => `${kind} ${Number(nums[0]) + k}`,
            )
          : nums.length
            ? nums.map((n) => `${kind} ${n}`)
            : [page];
      for (const c of candidates) {
        const u =
          unitByLabel.get(`${String(r.file || "").toLowerCase()}|${c}`) || unitByBareLabel.get(c);
        if (u) found.set(`${u.file}|${u.label}`, u);
      }
    }
    return [...found.values()].map(unitText).join("\n\n");
  };

  const drop = (q: Record<string, unknown>, reason: string, stage: DropStage) =>
    dropped.push({ reason, prompt: String(q.prompt ?? ""), stage });

  const writeCall = (prompt: string, limit: number) =>
    o.call(WRITER_SYSTEM, prompt, {
      model: "writer",
      thinking: o.writerThinking,
      maxTokens: 8192,
      timeoutMs: limit,
    });

  const questionsOf = (result: Record<string, unknown>) =>
    (Array.isArray(result.questions) ? result.questions : []).filter(
      (q): q is Record<string, unknown> => !!q && typeof q === "object" && !Array.isArray(q),
    );

  // Checks that need no model call, so the checker only sees questions worth checking.
  const cheapCheck = (
    raw: Record<string, unknown>[],
    against: Record<string, unknown>[],
    applied: boolean,
    challenge = false,
  ) => {
    const passed: Record<string, unknown>[] = [];
    for (const q of raw) {
      q.explanation = buildExplanation(q);
      const reason =
        (!Array.isArray(q.source_refs) || q.source_refs.length === 0 ? "no source cited" : null) ??
        (talksAboutSource(q) ? 'mentions "the lecture/slide/listed"' : null) ??
        (applied && o.type === "mcq" && bareStatementStem(q.prompt)
          ? 'applied: bare "Regarding X:" stem'
          : null) ??
        (applied && o.type === "mcq" ? factsProblem(q) : null) ??
        (challenge ? challengePagesProblem(q) : null) ??
        o.accept(q, [...against, ...passed]);
      if (reason) drop(q, reason, "cheap");
      else passed.push(q);
    }
    return passed;
  };

  // The blind check, MCQs only. Returns one verdict (null = keep) per question.
  const blindCheck = async (
    qs: Record<string, unknown>[],
    fallback: string,
    limit: number,
    applied: boolean,
    challenge = false,
  ) => {
    const items: CheckItem[] = qs.map((q, i) => ({
      id: `q${i + 1}`,
      prompt: String(q.prompt),
      options: q.options as { id: string; text: string }[],
      open: !needsOptions(q),
    }));
    const pages = [...new Set(qs.map(pagesFor))].filter(Boolean).join("\n\n") || fallback;
    const results = new Map<string, CheckResult>();
    const asResults = (r: Record<string, unknown>) =>
      Array.isArray(r.results) ? (r.results as CheckResult[]) : [];
    const opts = { model: "checker" as const, thinking: o.checkerThinking, maxTokens: 4096 };
    let openMs = 0;
    let optionsMs = 0;
    try {
      if (o.checkerMode === "one-call") {
        const t = Date.now();
        const r = await o.call(CHECKER_SYSTEM, combinedCheckPrompt(items, pages), {
          ...opts,
          timeoutMs: limit,
        });
        optionsMs = Date.now() - t;
        for (const x of asResults(r)) results.set(String(x.id), x);
      } else {
        const own = new Map<string, CheckResult>();
        const open = items.filter((i) => i.open);
        if (open.length) {
          const t = Date.now();
          const r = await o.call(OPEN_CHECKER_SYSTEM, openCheckPrompt(open, pages), {
            ...opts,
            timeoutMs: Math.round(limit / 2),
          });
          openMs = Date.now() - t;
          for (const x of asResults(r)) own.set(String(x.id), x);
          for (const i of open) i.own = String(own.get(i.id)?.own_answer ?? "");
        }
        const t = Date.now();
        const r = await o.call(CHECKER_SYSTEM, checkerPrompt(items, pages), {
          ...opts,
          timeoutMs: Math.round(limit / 2),
        });
        optionsMs = Date.now() - t;
        for (const x of asResults(r)) {
          const first = own.get(String(x.id));
          results.set(String(x.id), {
            ...x,
            own_answer: first?.own_answer ?? x.own_answer,
            // Counted with the options covered when there was such a step.
            facts_needed: first?.facts_needed ?? x.facts_needed,
          });
        }
      }
    } catch (err) {
      // A failed check must not ship unchecked questions: "not checked" drops them.
      log(`v2 check FAILED: ${err instanceof Error ? err.message : err}`);
    }
    const verdicts = items.map((item, i) =>
      checkVerdict(qs[i], results.get(item.id), { applied, open: item.open, challenge }),
    );
    return { verdicts, openMs, optionsMs };
  };

  const rewritePrompt = (failed: { q: Record<string, unknown>; reason: string }[]) =>
    `These practice questions failed a quality check. Rewrite each ONCE so it passes, using only the material below. Keep the student's level and the exam format.
- "vague without the options": the stem must pose a clear problem that a good student could answer with the options covered.
- "one fact alone answers it": make the question need at least two separate facts joined by a reasoning step.

FAILED QUESTIONS:
${failed.map(({ q, reason }, i) => `${i + 1}. [${reason}]\n${JSON.stringify({ prompt: q.prompt, options: q.options, correct_answer: q.correct_answer, facts: q.facts, link: q.link, source_refs: q.source_refs })}`).join("\n\n")}

MATERIAL:
${[...new Set(failed.map(({ q }) => pagesFor(q)))].join("\n\n")}

Return JSON exactly in this shape, one rewritten question per failed one (leave out any you cannot fix):
${MCQ_SHAPE}`;

  // Worst case must stay under the function's ~150s cut-off: main round
  // 75s + 30s, then a top-up (started by 45s) of 60s + 30s. A rewrite only
  // starts while the deadline has not passed.
  const runBatch = async (
    plan: BatchPlan,
    name: string,
    writeLimit = 75_000,
    checkLimit = 30_000,
  ) => {
    if (plan.count <= 0) return;
    const applied = plan.qkind ? plan.qkind !== "recall" : o.applied;
    const challenge = plan.qkind === "challenge";
    const qkind: QKind = plan.qkind ?? (o.applied ? "applied" : "recall");
    const bt = Date.now();
    let result: Record<string, unknown>;
    try {
      result = await writeCall(
        writerPrompt({
          profile: o.profile,
          learner,
          applied,
          challenge,
          type: o.type,
          topic: o.topic,
          objectives,
          map,
          // One spare per batch: the check drops some, and a spare is cheaper
          // than a second round.
          batch: { ...plan, count: plan.count + 1 },
          exclude,
          tuning: o.tuning,
        }),
        writeLimit,
      );
    } catch (err) {
      log(
        `v2 ${name} write FAILED after ${Date.now() - bt}ms: ${err instanceof Error ? err.message : err}`,
      );
      timings.push({
        batch: name,
        writeMs: Date.now() - bt,
        checkMs: 0,
        openMs: 0,
        optionsMs: 0,
        rewriteMs: 0,
        kept: 0,
        dropped: 0,
      });
      return;
    }
    const writeMs = Date.now() - bt;
    for (const s of (result.skills as string[]) || []) if (typeof s === "string") skills.add(s);
    for (const c of (result.concerns as string[]) || [])
      if (typeof c === "string" && c.trim()) concerns.push(c.trim());
    const raw = questionsOf(result);
    const before = dropped.length;

    let passed = cheapCheck(raw, accepted, applied, challenge);
    let openMs = 0;
    let optionsMs = 0;
    let rewriteMs = 0;
    if (o.type === "mcq" && passed.length) {
      const first = await blindCheck(passed, plan.material, checkLimit, applied, challenge);
      openMs += first.openMs;
      optionsMs += first.optionsMs;
      const keep: Record<string, unknown>[] = [];
      const retry: { q: Record<string, unknown>; reason: string }[] = [];
      passed.forEach((q, i) => {
        const reason = first.verdicts[i];
        if (!reason) keep.push(q);
        else if (REWRITEABLE.test(reason)) retry.push({ q, reason });
        else drop(q, reason, "check");
      });
      if (retry.length && Date.now() - t0 < (o.deadlineMs ?? 60_000)) {
        const rt = Date.now();
        try {
          const again = cheapCheck(
            questionsOf(await writeCall(rewritePrompt(retry), Math.round(writeLimit * 0.6))),
            [...accepted, ...keep],
            applied,
            challenge,
          );
          const second = again.length
            ? await blindCheck(again, plan.material, checkLimit, applied, challenge)
            : { verdicts: [], openMs: 0, optionsMs: 0 };
          openMs += second.openMs;
          optionsMs += second.optionsMs;
          again.forEach((q, i) => {
            const reason = second.verdicts[i];
            if (reason) drop(q, `after rewrite: ${reason}`, "rewrite");
            else keep.push(q);
          });
          log(
            `v2 ${name}: rewrote ${retry.length}, ${again.length - second.verdicts.filter(Boolean).length} passed`,
          );
        } catch (err) {
          log(`v2 ${name} rewrite FAILED: ${err instanceof Error ? err.message : err}`);
        }
        rewriteMs = Date.now() - rt;
        // The originals stay dropped whether or not their rewrite passed.
        for (const { q, reason } of retry) drop(q, reason, "check");
      } else {
        for (const { q, reason } of retry) drop(q, reason, "check");
      }
      passed = keep;
    }

    const added: Record<string, unknown>[] = [];
    for (const q of passed) {
      if (kept.length >= o.target) break;
      if (quota && (quota[qkind] ?? 0) <= 0) {
        drop(q, `spare ${qkind} question not needed`, "limits");
        continue;
      }
      if (o.accept(q, accepted)) {
        // A sibling batch landed the same question while this one was checked.
        drop(q, "repeat of another batch", "limits");
        continue;
      }
      if (isNegativeStem(q.prompt)) {
        if (negatives >= negCap) {
          drop(q, "too many EXCEPT/NOT questions", "limits");
          continue;
        }
        negatives++;
      }
      if (hasAllOrNone(q)) {
        if (allNone >= allNoneCap) {
          drop(q, 'too many "all/none of the above"', "limits");
          continue;
        }
        allNone++;
      }
      // Only what students should see. facts/link stay in the trace.
      const clean: Record<string, unknown> = {
        prompt: q.prompt,
        options: o.type === "mcq" ? q.options : [],
        correct_answer: q.correct_answer,
        explanation: q.explanation,
        source_refs: q.source_refs,
        ...(o.type === "essay" ? { rubric: Array.isArray(q.rubric) ? q.rubric : [] } : {}),
        ...(typeof q.objective === "string" ? { objective: q.objective } : {}),
        ...(typeof q.form === "string" ? { form: q.form } : {}),
        kind: qkind,
      };
      if (quota) quota[qkind] = (quota[qkind] ?? 0) - 1;
      accepted.push(clean);
      kept.push(clean);
      trace.push({ prompt: String(q.prompt), facts: q.facts ?? null, link: q.link ?? null });
      exclude.push(String(q.prompt));
      added.push(clean);
    }
    const batchDropped = dropped.length - before;
    timings.push({
      batch: name,
      writeMs,
      checkMs: openMs + optionsMs,
      openMs,
      optionsMs,
      rewriteMs,
      kept: added.length,
      dropped: batchDropped,
    });
    log(
      `v2 ${name}: wrote ${raw.length} in ${writeMs}ms, checked in ${openMs + optionsMs}ms (hidden ${openMs}, options ${optionsMs}), rewrite ${rewriteMs}ms, kept ${added.length}`,
    );
    if (added.length) o.onBatch?.(added);
  };

  const mix = o.mixed && o.type === "mcq" ? mixCounts(o.target) : null;
  // How many of each kind are still wanted (mixed sets only).
  const quota: Record<QKind, number> | null = mix ? { ...mix } : null;
  const plans = mix ? planMixed(units, mix) : planBatches(units, o.target);
  await Promise.all(
    plans.map((p, i) => runBatch(p, `${p.qkind ?? p.kind} ${i + 1}/${plans.length}`)),
  );

  // One top-up round from the whole file if checks left us short and there is
  // time. After that the student gets fewer, good questions. In a mixed set a
  // missing challenge question is replaced by an applied one (owner's rule).
  const shortBy = o.target - kept.length;
  if (shortBy > 0 && Date.now() - t0 < (o.deadlineMs ?? 60_000)) {
    const whole = planBatches(units, shortBy, 1000)[0];
    if (quota) {
      quota.applied += quota.challenge;
      quota.challenge = 0;
      await Promise.all(
        (["recall", "applied"] as const)
          .filter((k) => quota[k] > 0)
          .map((k) =>
            runBatch(
              { ...whole, kind: "topup", qkind: k, count: quota[k] },
              `topup ${k}`,
              60_000,
              30_000,
            ),
          ),
      );
    } else {
      await runBatch({ ...whole, kind: "topup", count: shortBy }, "topup", 60_000, 30_000);
    }
  }
  if (mix) {
    const ordered = arrangeMixed(kept);
    kept.splice(0, kept.length, ...ordered);
  }

  return {
    questions: kept.slice(0, o.target),
    dropped,
    concerns,
    skills: [...skills],
    trace,
    timings,
    totalMs: Date.now() - t0,
  };
}
