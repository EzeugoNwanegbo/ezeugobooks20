// Question lab (questions v2): run the new writer on one file, off the live
// site, and build blind sets for students to grade.
//
// Needs DEEPSEEK_API_KEY. Put it in supabase/functions/.env.local (git-ignored)
// yourself; this script reads it and never prints it.
//
//   deno run --allow-net --allow-read --allow-write --env-file=supabase/functions/.env.local \
//     scripts/question-lab.ts write --material lab/incisions.txt --name "Incisions.pptx" \
//     --course MBBS --year "Year 2" --count 20 --mode applied --thinking off,low --checker two-step --out lab/out
//   (--checker one-call puts both checker steps in a single call, to compare time)
//
//   deno run --allow-read --allow-write scripts/question-lab.ts blind \
//     --old lab/old.json --new lab/out/off.json --out lab/blind
//
// "write" saves <thinking>.json (questions + what was dropped and why + times)
// and <thinking>.md for reading. "blind" mixes two sets with no labels into
// questions.md, and writes key.md (answers + which writer) separately.
import {
  writeQuestions,
  type ModelCall,
  type Thinking,
} from "../supabase/functions/studybody/question-writer.ts";
import {
  balanceMcqs,
  leaksAnswer,
  sameQuestion,
  validMcq,
} from "../supabase/functions/studybody/question-quality.ts";

function arg(name: string, fallback = ""): string {
  const i = Deno.args.indexOf(`--${name}`);
  return i >= 0 && Deno.args[i + 1] ? Deno.args[i + 1] : fallback;
}

const PRICES = {
  // USD per 1M tokens, off-peak cache-miss input / output (DeepSeek, 2026-12).
  "deepseek-v4-pro": [0.66, 1.98],
  "deepseek-flash": [0.15, 0.6],
} as Record<string, [number, number]>;

function deepSeek(
  usage: { model: string; input: number; output: number; calls: number }[],
): ModelCall {
  const key = Deno.env.get("DEEPSEEK_API_KEY");
  if (!key) throw new Error("DEEPSEEK_API_KEY is not set (see the top of this file).");
  return async (system, user, opts) => {
    const model = opts.model === "checker" ? "deepseek-flash" : "deepseek-v4-pro";
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: opts.maxTokens + (opts.thinking === "low" ? 6000 : 0),
      response_format: { type: "json_object" },
      ...(opts.thinking === "low"
        ? { thinking: { type: "enabled" }, reasoning_effort: "low" }
        : { thinking: { type: "disabled" }, temperature: 0.4 }),
    };
    const res = await fetch("https://api.deepseek.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!res.ok) throw new Error(`DeepSeek ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    const u = json.usage ?? {};
    usage.push({ model, input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, calls: 1 });
    const text: string = json.choices?.[0]?.message?.content ?? "";
    const start = text.indexOf("{");
    return JSON.parse(text.slice(start, text.lastIndexOf("}") + 1));
  };
}

function accept(type: "mcq" | "essay") {
  return (q: Record<string, unknown>, accepted: Record<string, unknown>[]): string | null => {
    if (typeof q.prompt !== "string" || !q.prompt.trim()) return "no question text";
    if (type === "mcq" && !validMcq(q)) return "malformed or uneven options";
    if (type === "mcq" && leaksAnswer(q)) return "stem gives the answer away";
    if (accepted.some((e) => sameQuestion(e, q))) return "repeat";
    return null;
  };
}

type Q = {
  prompt: string;
  options?: { id: string; text: string }[];
  correct_answer: string;
  explanation?: string;
  source_refs?: { file?: string; page?: string }[];
};

function asMarkdown(qs: Q[], withKey: boolean): string {
  return qs
    .map((q, i) => {
      const opts = (q.options ?? []).map((o) => `   ${o.id}. ${o.text}`).join("\n");
      const key = withKey
        ? `\n\n   **Answer: ${q.correct_answer}**\n\n   ${String(q.explanation ?? "").replace(/\n/g, "\n   ")}\n\n   _Source: ${(q.source_refs ?? []).map((r) => r.page).join(", ")}_`
        : "";
      return `**${i + 1}.** ${q.prompt.replace(/\n/g, "  \n")}\n\n${opts}${key}`;
    })
    .join("\n\n---\n\n");
}

async function write() {
  const material = await Deno.readTextFile(arg("material"));
  const name = arg("name", "material");
  const out = arg("out", "lab/out");
  await Deno.mkdir(out, { recursive: true });
  const profile = { course: arg("course"), year: arg("year"), study_track: arg("track") || null };
  const checker = arg("checker", "two-step");
  for (const thinking of arg("thinking", "off").split(",") as Thinking[]) {
    const usage: { model: string; input: number; output: number; calls: number }[] = [];
    const lines: string[] = [];
    const report = await writeQuestions({
      profile,
      documents: [{ id: "lab", file_name: name, excerpt: material }],
      type: "mcq",
      target: Number(arg("count", "20")),
      applied: arg("mode", "applied") === "applied",
      exclude: [],
      call: deepSeek(usage),
      writerThinking: thinking,
      checkerThinking: "off",
      checkerMode: arg("checker", "two-step") === "one-call" ? "one-call" : "two-step",
      accept: accept("mcq"),
      log: (l) => lines.push(l),
      deadlineMs: 45_000,
    });
    const questions = balanceMcqs(report.questions) as unknown as Q[];
    const cost = usage.reduce((s, u) => {
      const [i, o] = PRICES[u.model] ?? [0, 0];
      return s + (u.input * i + u.output * o) / 1e6;
    }, 0);
    const summary = {
      thinking,
      delivered: questions.length,
      requested: Number(arg("count", "20")),
      totalSeconds: Math.round(report.totalMs / 100) / 10,
      dropped: report.dropped.length,
      // Each failed check: how many, and three examples (owner's report, item E).
      failedChecks: Object.fromEntries(
        Object.entries(
          report.dropped.reduce<Record<string, string[]>>((acc, d) => {
            const k = `${d.stage}: ${d.reason
              .replace(/\(.*?\)|"[^"]*"/g, "")
              .replace(/[A-E], key is [A-E]|gives [-\d.]+/g, "")
              .replace(/\s+/g, " ")
              .trim()}`;
            (acc[k] ??= []).push(d.prompt.slice(0, 220));
            return acc;
          }, {}),
        ).map(([k, v]) => [k, { count: v.length, examples: v.slice(0, 3) }]),
      ),
      checkerSeconds: {
        hiddenOptions: Math.round(report.timings.reduce((s, t) => s + t.openMs, 0) / 100) / 10,
        withOptions: Math.round(report.timings.reduce((s, t) => s + t.optionsMs, 0) / 100) / 10,
        rewrite: Math.round(report.timings.reduce((s, t) => s + t.rewriteMs, 0) / 100) / 10,
        note: "summed over parallel batches; the wall-clock cost is roughly the slowest batch",
      },
      batches: report.timings,
      costUsd: Math.round(cost * 10000) / 10000,
      calls: usage.length,
      concerns: report.concerns,
      skills: report.skills,
    };
    await Deno.writeTextFile(
      `${out}/${thinking}-${checker}.json`,
      JSON.stringify(
        { summary, questions, trace: report.trace, dropped: report.dropped, log: lines },
        null,
        2,
      ),
    );
    await Deno.writeTextFile(
      `${out}/${thinking}-${checker}.md`,
      `# New writer, thinking ${thinking}, checker ${checker}\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n\n${asMarkdown(questions, true)}\n\n## Dropped\n\n${report.dropped.map((d) => `- [${d.stage}] ${d.reason}: ${d.prompt.slice(0, 140)}`).join("\n")}\n\n## Facts joined (hidden from students)\n\n${report.trace.map((t, i) => `${i + 1}. ${JSON.stringify(t.facts)} -> ${t.link}`).join("\n")}\n`,
    );
    console.log(JSON.stringify(summary));
  }
}

async function blind() {
  const read = async (p: string): Promise<Q[]> => {
    const j = JSON.parse(await Deno.readTextFile(p));
    return Array.isArray(j) ? j : j.questions;
  };
  const old = (await read(arg("old"))).map((q) => ({ ...q, from: "old" }));
  const fresh = (await read(arg("new"))).map((q) => ({ ...q, from: "new" }));
  // Same shuffle every run for the same inputs, so the key always matches.
  let seed = old.length * 31 + fresh.length;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const all = [...old, ...fresh];
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  const out = arg("out", "lab/blind");
  await Deno.mkdir(out, { recursive: true });
  await Deno.writeTextFile(
    `${out}/questions.md`,
    `# Practice questions: abdominal incisions\n\nFor each question: answer it, then rate it 1-5 (5 = like a real exam question) and note anything unclear or wrong.\n\n${asMarkdown(all, false)}\n`,
  );
  await Deno.writeTextFile(
    `${out}/key.md`,
    `# Key (do not share with graders)\n\n| # | Answer | Writer |\n|---|---|---|\n${all.map((q, i) => `| ${i + 1} | ${q.correct_answer} | ${q.from} |`).join("\n")}\n\n---\n\n${asMarkdown(all, true)}\n`,
  );
  console.log(`${all.length} questions -> ${out}/questions.md (key in ${out}/key.md)`);
}

if (Deno.args[0] === "write") await write();
else if (Deno.args[0] === "blind") await blind();
else console.log("usage: question-lab.ts write|blind ... (see the top of this file)");
