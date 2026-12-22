// "medium" and "hard" remain wire/storage values so existing apps and saved
// sessions keep working. The two public modes are Recall and Applied.
export type QuestionDifficulty = "medium" | "hard";
export function questionDifficulty(value: unknown, hint?: unknown): QuestionDifficulty {
  if (value === "hard" || value === "applied") return "hard";
  if (value === "medium" || value === "recall" || value === "easy") return "medium";
  return hint === "harder" ? "hard" : "medium";
}
export function difficultyLabel(value: unknown) {
  return questionDifficulty(value) === "hard" ? "Applied" : "Recall";
}
type Option = { id: string; text: string };
const labels = ["A", "B", "C", "D", "E"];

/**
 * Exam formats whose options must stay where the model put them: combination
 * options that point at other letters ("A and C only", "All of the above"),
 * and the fixed assertion-reason and numbered-statement keys. Re-lettering any
 * of these would break them, and their options are not meant to look alike.
 */
export function fixedOrderMcq(question: Record<string, unknown>): boolean {
  const options = question.options;
  if (!Array.isArray(options)) return false;
  if (typeof question.prompt === "string" && /^\s*assertion\s*:/im.test(question.prompt))
    return true;
  return options.some(
    (o) =>
      typeof o?.text === "string" &&
      /\b(all|none) of the above\b|^\s*(both|neither)\b|\b[a-e]\s*(,|and|&|or)\s*[a-e]\b|^\s*[a-e]\s+only\b|^\s*only\s+[a-e1-4]\b|\b[1-4]\s*(,|and)\s*[1-4]\b|^\s*all four\b|\bassertion\b|\breason\b/i.test(
        o.text,
      ),
  );
}

export function validMcq(question: Record<string, unknown>): boolean {
  const options = question.options;
  if (
    typeof question.prompt !== "string" ||
    !question.prompt.trim() ||
    typeof question.explanation !== "string" ||
    !question.explanation.trim() ||
    !Array.isArray(options) ||
    (options.length !== 4 && options.length !== 5)
  )
    return false;
  const ids = labels.slice(0, options.length);
  if (
    !options.every(
      (o) =>
        o &&
        typeof o.id === "string" &&
        ids.includes(o.id) &&
        typeof o.text === "string" &&
        o.text.trim(),
    )
  )
    return false;
  if (
    new Set(options.map((o) => o.id)).size !== options.length ||
    !ids.includes(String(question.correct_answer))
  )
    return false;
  const texts = options.map((o) =>
    o.text
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!?]+$/, ""),
  );
  if (new Set(texts).size !== options.length) return false;
  // Fixed exam keys are meant to differ in shape; the length checks below are
  // for options a student would otherwise compare side by side.
  if (fixedOrderMcq(question)) return true;
  const words = texts.map((t) => t.split(/\s+/).length),
    chars = texts.map((t) => t.length);
  // Reject surface cues rather than padding distractors with unsupported facts.
  if (Math.max(...words) - Math.min(...words) > Math.max(3, Math.ceil(Math.min(...words) * 0.5)))
    return false;
  if (Math.max(...chars) - Math.min(...chars) > Math.max(20, Math.ceil(Math.min(...chars) * 0.75)))
    return false;
  const correct = options.findIndex((o) => o.id === question.correct_answer);
  const others = words.filter((_, i) => i !== correct);
  if (words[correct] > Math.max(...others) + 1) return false;
  return true;
}

// Words too common to say anything about whether two texts share an idea.
const STOP_WORDS = new Set(
  "about above after again against also among because been before being below between both cannot could does doing down during each from further have having here into itself just more most much must only other over same should some such than that their them then there these they this those through under until very what when where which while whom whose will with would your following according material described states stated most likely best".split(
    " ",
  ),
);

function contentWords(text: unknown): string[] {
  if (typeof text !== "string") return [];
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
}

/**
 * True when the stem gives the answer away: two or more distinctive words of
 * the correct option appear in the stem and in NONE of the distractors, so a
 * student can pick it by matching words without knowing anything.
 */
export function leaksAnswer(question: Record<string, unknown>): boolean {
  if (fixedOrderMcq(question)) return false;
  const options = question.options as Option[] | undefined;
  if (!Array.isArray(options)) return false;
  const correct = options.find((o) => o.id === question.correct_answer);
  if (!correct) return false;
  const stem = new Set(contentWords(question.prompt));
  const elsewhere = new Set(
    options.filter((o) => o !== correct).flatMap((o) => contentWords(o.text)),
  );
  const giveaways = new Set(
    contentWords(correct.text).filter((w) => stem.has(w) && !elsewhere.has(w)),
  );
  return giveaways.size >= 2;
}

const FIXED_OPTION =
  /\b(all|none) of the above\b|\bassertion\b|\breason\b|^\s*(only\s+)?[1-4](\s*(,|and)\s*[1-4])*\s*(are|is)\s+correct|^\s*all four\b/i;

/** How many option texts two questions share, ignoring fixed exam wording. */
function sharedOptions(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const texts = (q: Record<string, unknown>) =>
    new Set(
      (Array.isArray(q.options) ? (q.options as Option[]) : [])
        .map((o) => (typeof o?.text === "string" ? o.text : ""))
        .filter((t) => t && !FIXED_OPTION.test(t))
        .map((t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim())
        // Single letters or numbers ("2", "x") are shared by unrelated items.
        .filter((t) => t.length >= 4),
    );
  const x = texts(a),
    y = texts(b);
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared;
}

function overlap(a: string[], b: string[]): number {
  const x = new Set(a),
    y = new Set(b);
  if (x.size < 4 || y.size < 4) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

function answerText(question: Record<string, unknown>): string {
  const options = question.options as Option[] | undefined;
  const text = Array.isArray(options)
    ? options.find((o) => o.id === question.correct_answer)?.text
    : question.correct_answer;
  return typeof text === "string"
    ? text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
    : "";
}

/**
 * True when two questions test the same fact in different words: their stems
 * share most of their meaningful words, or they share a good part of them AND
 * have the same correct answer.
 */
export function sameQuestion(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const similarity = overlap(contentWords(a.prompt), contentWords(b.prompt));
  if (similarity >= 0.65) return true;
  // Short statement stems ("Regarding the arcuate line:") have too few words
  // for the overlap above, so two of them slipped through on 2026-12-22 with
  // three identical options. Sharing three or more option texts is a repeat.
  if (sharedOptions(a, b) >= 3) return true;
  const answer = answerText(a);
  return similarity >= 0.5 && answer !== "" && answer === answerText(b);
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
function relabel(text: string, map: Record<string, string>) {
  return text.replace(
    /\b(options?|choices?|answers?)\s+\(?([A-Za-z])\)?(?![\w])|\(([A-Za-z])\)/gi,
    (whole, word, label, bracket) => {
      const next = map[(label ?? bracket ?? "").toUpperCase()];
      return next ? (word ? `${word} ${next}` : `(${next})`) : whole;
    },
  );
}
export function balanceMcqs(
  questions: Record<string, unknown>[],
  random: () => number = Math.random,
): Record<string, unknown>[] {
  if (questions.some((q) => !validMcq(q)))
    throw new Error("Cannot balance invalid multiple-choice questions.");
  // Balance the re-letterable questions as a whole set, then shuffle. Unlike
  // repeating bags of five, the last letter of each block is not forced.
  // Fixed-order formats keep their letters: moving "A and C only" or an
  // assertion-reason key would change what it means.
  // Grouped by option count, so older four-option questions balance over A-D
  // and five-option ones over A-E.
  const slotsFor = new Map<number, number[]>();
  for (const n of [4, 5]) {
    const count = questions.filter(
      (q) => !fixedOrderMcq(q) && (q.options as Option[]).length === n,
    ).length;
    const order = shuffle(
      Array.from({ length: n }, (_, i) => i),
      random,
    );
    slotsFor.set(
      n,
      shuffle(
        Array.from({ length: count }, (_, i) => order[i % n]),
        random,
      ),
    );
  }
  return questions.map((q) => {
    if (fixedOrderMcq(q)) return q;
    const options = q.options as Option[];
    const ids = labels.slice(0, options.length);
    const slot = slotsFor.get(options.length)!.shift()!;
    const correct = options.find((o) => o.id === q.correct_answer)!;
    const wrong = shuffle(
      options.filter((o) => o !== correct),
      random,
    );
    const next = ids.map((id, j) => ({
      id,
      text: j === slot ? correct.text : wrong.shift()!.text,
    }));
    const map: Record<string, string> = {};
    for (const original of options)
      map[original.id] = next.find((o) => o.text === original.text)!.id;
    return {
      ...q,
      options: next,
      correct_answer: ids[slot],
      explanation: relabel(q.explanation as string, map),
    };
  });
}
