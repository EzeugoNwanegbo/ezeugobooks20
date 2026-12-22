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

function levelGuide(l: Learner, applied: boolean): string {
  if (!applied) {
    return `MODE: RECALL. Ask for precise facts directly, with no story or invented situation. The difficulty comes from WHICH fact: the detail a student who skimmed would confuse (a neighbouring value, the other branch, the stated exception, the order of steps, near-identical terms).`;
  }
  const medicine: Record<string, string> = {
    preclinical: `LEVEL: preclinical. Write 2-3 sentence applied questions: an injury, lesion, abnormal finding, experiment or change, then what follows from it (the structure, supply, mechanism or consequence). Combine up to TWO facts. No long patient stories.`,
    clinical: `LEVEL: clinical. Write cases of 4-6 sentences (age, presentation, one or two key findings, a result where relevant). Ask for the diagnosis, next step, choice of procedure or complication. Use anatomy or basic science only when it explains the decision. Wrong options are the alternatives a student at this level actually confuses.`,
    final: `LEVEL: final year. Ask about management priorities, contraindications and interpreting results. Cases include some normal or irrelevant findings, as real cases do, with a moderate reading load.`,
  };
  const law: Record<string, string> = {
    early: `LEVEL: early law. Give a short set of facts and ask which rule or principle governs it, or what a key case decided and why.`,
    later: `LEVEL: later law. Give one set of facts with several issues: spot the issue, choose the governing rule, apply it. Wrong options are rules that apply in nearby but different situations.`,
    bar: `LEVEL: Law School. Practice scenarios: procedure, ethics and drafting choices, and what counsel must do next.`,
  };
  const other: Record<string, string> = {
    early: `LEVEL: early years. Applied questions combine two ideas from the material.`,
    later: `LEVEL: later years. Applied questions combine three or more ideas, with fewer hints in the stem.`,
  };
  const base =
    l.field === "medicine"
      ? (medicine[l.stage] ?? medicine.preclinical)
      : l.field === "law"
        ? `${law[l.stage] ?? law.early}\nNever mix countries' laws: use only the jurisdiction the material uses.`
        : (other[l.stage] ?? other.early);
  return `MODE: APPLIED. The student must USE the material, not just recognise it. Every applied question needs at least TWO facts from the file.\n${base}`;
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
- Mix the stem forms: direct questions; statement stems ("Regarding X:" where exactly one option is true); EXCEPT/NOT; assertion-reason; numbered statements.
- EXCEPT/NOT: at most one question in four, with the negative word in CAPITALS. The odd one out must be WRONG IN FACT, not merely missing from the file. Four options must be true.
- "All of the above" / "None of the above": rare (at most one in ten), and only when it is genuinely right or wrong for a reason a student must know.
- Assertion-reason: the stem is exactly "Assertion: <statement>\\nReason: <statement>" and the options are exactly, in this order: ${ASSERTION_OPTIONS.map((o) => `"${o}"`).join(", ")}.
- Numbered statements: the stem is "Concerning X:" then four statements numbered 1 to 4 on their own lines, and the options are exactly, in this order: ${NUMBERED_OPTIONS.map((o) => `"${o}"`).join(", ")}.
- Single-answer options are re-lettered after you return them, so explanations name options by what they say, never by letter.
`;

const WRITER_SYSTEM = `You write exam practice questions for one student, from their own study material. Every question, answer and explanation must be supported by the material provided. Never use a fact the material does not contain. Cite every slide or page a question depends on, using the exact labels shown in the material. Return strict JSON only.`;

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

export interface BatchPlan {
  kind: "section" | "linking" | "topup";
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

${levelGuide(opts.learner, opts.applied)}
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

const CHECKER_SYSTEM = `You check exam questions before a student sees them. You get each question and its options but NOT the marked answer, plus the pages it cites. Answer each one yourself using ONLY those pages. Be strict. Return strict JSON only.`;

export function checkerPrompt(
  items: { id: string; prompt: string; options: { id: string; text: string }[] }[],
  pages: string,
): string {
  return `QUESTIONS:
${items
  .map((q) => `${q.id}. ${q.prompt}\n${q.options.map((o) => `   ${o.id}. ${o.text}`).join("\n")}`)
  .join("\n\n")}

PAGES THEY CITE:
${pages}

For each question return:
- "answer": the option you would choose, from the pages alone
- "second_answer": another option that could also be defended as correct, or "" if none
- "supported": true only if the pages contain the facts needed to reach your answer
- "negative_fair": for EXCEPT/NOT/odd-one-out questions only, true if the odd one out is actually WRONG in fact (not merely absent from the pages) and the other four are true; null for other questions
- "calculation": if the answer needs arithmetic, the expression that gives it, using only numbers and + - * / ( ) ^, e.g. "(120-80)/3"; otherwise ""
- "problem": a few words if something is wrong with the question, else ""

{"results":[{"id":"q1","answer":"C","second_answer":"","supported":true,"negative_fair":null,"calculation":"","problem":""}]}`;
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
}

/** Why the checker rejects a question, or null if it passes. */
export function checkVerdict(
  question: Record<string, unknown>,
  r: CheckResult | undefined,
): string | null {
  if (!r) return "not checked";
  const key = String(question.correct_answer || "").toUpperCase();
  const answer = String(r.answer || "")
    .trim()
    .toUpperCase()
    .slice(0, 1);
  if (r.supported === false) return "not supported by the cited pages";
  if (answer && answer !== key) return `checker chose ${answer}, key is ${key}`;
  if (!answer) return "checker could not answer";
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
  exclude: string[];
  tuning?: Tuning;
  call: ModelCall;
  writerThinking: Thinking;
  checkerThinking: Thinking;
  /** Extra checks the caller already has (validMcq, leaksAnswer, sameQuestion). */
  accept: (q: Record<string, unknown>, accepted: Record<string, unknown>[]) => string | null;
  onBatch?: (added: Record<string, unknown>[]) => void;
  log?: (line: string) => void;
  /** Stop starting new work after this many ms (the Edge Function has ~150s). */
  deadlineMs?: number;
}

export interface WriteReport {
  questions: Record<string, unknown>[];
  dropped: { reason: string; prompt: string }[];
  concerns: string[];
  skills: string[];
  timings: { batch: string; writeMs: number; checkMs: number; kept: number; dropped: number }[];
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

  // Worst case must stay under the function's ~150s cut-off: main round
  // 75s + 30s, then a top-up (started by 45s) of 60s + 30s.
  const runBatch = async (
    plan: BatchPlan,
    name: string,
    writeLimit = 75_000,
    checkLimit = 30_000,
  ) => {
    if (plan.count <= 0) return;
    const bt = Date.now();
    let result: Record<string, unknown>;
    try {
      result = await o.call(
        WRITER_SYSTEM,
        writerPrompt({
          profile: o.profile,
          learner,
          applied: o.applied,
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
        { model: "writer", thinking: o.writerThinking, maxTokens: 8192, timeoutMs: writeLimit },
      );
    } catch (err) {
      log(
        `v2 ${name} write FAILED after ${Date.now() - bt}ms: ${err instanceof Error ? err.message : err}`,
      );
      timings.push({ batch: name, writeMs: Date.now() - bt, checkMs: 0, kept: 0, dropped: 0 });
      return;
    }
    const writeMs = Date.now() - bt;
    for (const s of (result.skills as string[]) || []) if (typeof s === "string") skills.add(s);
    for (const c of (result.concerns as string[]) || [])
      if (typeof c === "string" && c.trim()) concerns.push(c.trim());
    const raw = (Array.isArray(result.questions) ? result.questions : []).filter(
      (q): q is Record<string, unknown> => !!q && typeof q === "object" && !Array.isArray(q),
    );

    // Cheap checks first, so the checker only sees questions worth checking.
    const candidates: Record<string, unknown>[] = [];
    for (const q of raw) {
      q.explanation = buildExplanation(q);
      const reason =
        (!Array.isArray(q.source_refs) || q.source_refs.length === 0 ? "no source cited" : null) ??
        (talksAboutSource(q) ? 'mentions "the lecture/slide/listed"' : null) ??
        o.accept(q, [...accepted, ...candidates]);
      if (reason) dropped.push({ reason, prompt: String(q.prompt ?? "") });
      else candidates.push(q);
    }

    // The blind check. MCQs only: a written answer has no single key to match.
    const ct = Date.now();
    let verdicts = new Map<string, CheckResult>();
    if (o.type === "mcq" && candidates.length) {
      const items = candidates.map((q, i) => ({
        id: `q${i + 1}`,
        prompt: String(q.prompt),
        options: q.options as { id: string; text: string }[],
      }));
      const pages = [...new Set(candidates.map(pagesFor))].join("\n\n") || plan.material;
      try {
        const checked = await o.call(CHECKER_SYSTEM, checkerPrompt(items, pages), {
          model: "checker",
          thinking: o.checkerThinking,
          maxTokens: 4096,
          timeoutMs: checkLimit,
        });
        const results = Array.isArray(checked.results) ? (checked.results as CheckResult[]) : [];
        verdicts = new Map(results.map((r) => [String(r.id), r]));
      } catch (err) {
        // A failed check must not ship unchecked questions.
        log(`v2 ${name} check FAILED: ${err instanceof Error ? err.message : err}`);
      }
    }
    const checkMs = Date.now() - ct;

    const added: Record<string, unknown>[] = [];
    let batchDropped = 0;
    candidates.forEach((q, i) => {
      const reason = o.type === "mcq" ? checkVerdict(q, verdicts.get(`q${i + 1}`)) : null;
      if (reason) {
        dropped.push({ reason, prompt: String(q.prompt) });
        batchDropped++;
        return;
      }
      if (kept.length >= o.target) return;
      if (o.accept(q, accepted)) {
        // A sibling batch landed the same question while this one was checked.
        dropped.push({ reason: "repeat of another batch", prompt: String(q.prompt) });
        batchDropped++;
        return;
      }
      if (isNegativeStem(q.prompt)) {
        if (negatives >= negCap) {
          dropped.push({ reason: "too many EXCEPT/NOT questions", prompt: String(q.prompt) });
          return;
        }
        negatives++;
      }
      if (hasAllOrNone(q)) {
        if (allNone >= allNoneCap) {
          dropped.push({ reason: 'too many "all/none of the above"', prompt: String(q.prompt) });
          return;
        }
        allNone++;
      }
      const clean: Record<string, unknown> = {
        prompt: q.prompt,
        options: o.type === "mcq" ? q.options : [],
        correct_answer: q.correct_answer,
        explanation: q.explanation,
        source_refs: q.source_refs,
        ...(o.type === "essay" ? { rubric: Array.isArray(q.rubric) ? q.rubric : [] } : {}),
        ...(typeof q.objective === "string" ? { objective: q.objective } : {}),
        ...(typeof q.form === "string" ? { form: q.form } : {}),
      };
      accepted.push(clean);
      kept.push(clean);
      exclude.push(String(q.prompt));
      added.push(clean);
    });
    timings.push({ batch: name, writeMs, checkMs, kept: added.length, dropped: batchDropped });
    log(
      `v2 ${name}: wrote ${raw.length} in ${writeMs}ms, checked in ${checkMs}ms, kept ${added.length}`,
    );
    if (added.length) o.onBatch?.(added);
  };

  const plans = planBatches(units, o.target);
  await Promise.all(plans.map((p, i) => runBatch(p, `${p.kind} ${i + 1}/${plans.length}`)));

  // One top-up round from the whole file if checks left us short and there is
  // time. After that the student gets fewer, good questions.
  const shortBy = o.target - kept.length;
  if (shortBy > 0 && Date.now() - t0 < (o.deadlineMs ?? 60_000)) {
    const whole = planBatches(units, shortBy, 1000)[0];
    await runBatch({ ...whole, kind: "topup", count: shortBy }, "topup", 60_000, 30_000);
  }

  return {
    questions: kept.slice(0, o.target),
    dropped,
    concerns,
    skills: [...skills],
    timings,
    totalMs: Date.now() - t0,
  };
}
