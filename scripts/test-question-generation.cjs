// Exercise the real generation accumulator with mocked provider responses.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm"),
  ts = require("typescript");
let calls = 0,
  lastPrompt = "",
  scenario = null;
// Distinct stems: near-identical ones are now dropped as reworded repeats.
const STEMS = [
  "Which change increases cardiac output during exercise?",
  "Sympathetic stimulation of the sinoatrial node produces which effect?",
  "Raised venous return alters ventricular filling how?",
  "Vagal discharge acting upon pacemaker tissue causes what?",
  "Adrenaline released during fright modifies myocardial performance how?",
  "Hypovolaemia following haemorrhage triggers which compensatory response?",
  "Atropine administration influences resting pulse how?",
];
const good = (i) => ({
  prompt: i in STEMS ? STEMS[i] : `Unrelated fixture stem number ${i}?`,
  options: [
    { id: "A", text: "A faster heart rate" },
    { id: "B", text: "A slower heart rate" },
    { id: "C", text: "A lower stroke volume" },
    { id: "D", text: "A smaller stroke volume" },
    { id: "E", text: "A reduced ejection fraction" },
  ],
  correct_answer: "A",
  explanation: "Option A increases output; option B reduces it.",
  source_refs: [{ file: "Physiology.pdf", page: "Page 5" }],
});
const ctx = vm.createContext({
  Response,
  Request,
  URL,
  Number,
  JSON,
  Error,
  console,
  AbortController,
  setTimeout,
  clearTimeout,
  Date,
  Deno: {
    env: { get: (n) => (n === "QUESTION_PROVIDER" ? "deepseek" : undefined) },
    serve: () => {},
  },
  fetchAiWithLimits: async (url, init) => {
    calls++;
    lastPrompt = JSON.parse(init.body).messages[1].content;
    if (scenario) return scenario(JSON.parse(init.body));
    const bad = good(99);
    bad.options[0].text =
      "An extremely elaborate long answer that identifies every detail and also explains the entire mechanism while the others are short";
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              questions: [bad, null, ...Array.from({ length: 7 }, (_, i) => good(i))],
            }),
          },
        },
      ],
    });
  },
  UsageLimitError: class extends Error {},
  readAiBody: () => {},
  chargeAiCredits: () => {},
  chargeAiCreditsFor: () => {},
  refundAiCredits: () => {},
});
function load(file, extra = "") {
  const source = fs
    .readFileSync(file, "utf8")
    .replace(/import[\s\S]*?from\s*["'][^"']+["'];?/g, "");
  const compiled = ts.transpile(source + extra, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  });
  return vm.runInContext(`(function(){const exports={};${compiled};return exports;})()`, ctx);
}
Object.assign(ctx, load("supabase/functions/studybody/question-quality.ts"));
const { generateOneType } = load(
  "supabase/functions/studybody/index.ts",
  "\nexport {generateOneType};",
);
(async () => {
  const result = await generateOneType(
    {
      profile: {},
      difficulty: "recall",
      documents: [
        {
          file_name: "Physiology.pdf",
          excerpt: "[Page 5] Cardiac output equals heart rate multiplied by stroke volume.",
        },
      ],
      topic: { title: "Cardiac output" },
    },
    "fixture-key",
    undefined,
    "mcq",
    5,
    [],
  );
  assert.equal(calls, 1);
  assert.equal(result.length, 5);
  assert.ok(result.every((q) => q.options.length === 5 && q.difficulty === "medium"));
  assert.ok(!result.some((q) => q.prompt.includes("99")));
  assert.ok(lastPrompt.includes("QUESTION MODE: RECALL"));
  assert.ok(lastPrompt.includes("Exactly FIVE options"));
  const counts = ["A", "B", "C", "D", "E"].map(
    (id) => result.filter((q) => q.correct_answer === id).length,
  );
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
  for (const q of result) {
    assert.equal(q.options.find((o) => o.id === q.correct_answer).text, "A faster heart rate");
    assert.ok(q.explanation.startsWith(`Option ${q.correct_answer} increases`));
  }
  console.log(
    "PASS: real generation pipeline rejects malformed/long options, caps accepted count and returns balanced canonical keys.",
  );

  // Material runs out after two questions: the rest must come from general
  // knowledge, labelled as beyond the notes, with no repeats.
  calls = 0;
  let beyondCalls = 0;
  const reply = (questions) =>
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ questions }) } }],
    });
  scenario = (body) => {
    const system = body.messages[0].content;
    if (system.includes("fully used")) {
      beyondCalls++;
      const user = body.messages[1].content;
      assert.ok(!user.includes("ABSOLUTE GROUNDING RULE"));
      const part = Number(/PARALLEL BATCH (\d+)/.exec(user)?.[1] ?? 1);
      return reply(
        [2, 3, 4].map((i) => ({ ...good(i + part * 3), source_refs: [] })).slice(0, 3),
      );
    }
    // Grounded calls only ever know the same two questions.
    return reply([good(0), good(1)]);
  };
  const extended = await generateOneType(
    {
      profile: {},
      difficulty: "recall",
      documents: [{ file_name: "Physiology.pdf", excerpt: "[Page 5] Cardiac output." }],
      topic: { title: "Cardiac output" },
    },
    "fixture-key",
    undefined,
    "mcq",
    5,
    [],
  );
  assert.equal(extended.length, 5);
  assert.ok(beyondCalls >= 1);
  const beyond = extended.filter((q) => q.source_refs[0]?.file?.startsWith("Beyond your notes"));
  assert.equal(beyond.length, 3);
  assert.equal(new Set(extended.map((q) => q.prompt)).size, 5);
  console.log("PASS: once the material is used up, the set is finished from labelled general knowledge.");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
