// A short title for a conversation, made from its first question.
//
// "What do you have on heart failure and stroke? I need the pages you got them
// from." becomes "Heart failure and stroke". Done in the browser with no model
// call, so it costs the student nothing and is there the moment the chat
// starts. It is also applied when a title is shown, which gives conversations
// saved before this existed (titled with the raw first 60 characters) the same
// short form. Running it on a title it already produced returns it unchanged.

const LEAD_INS: RegExp[] = [
  /^(hi|hey|hello|please|pls|ok|okay|so|um+)\b[\s,!.]*/i,
  /^(can|could|would|will) (you|u) (please |pls )?/i,
  /^(i (need|want|would like)|i'd like|give me|show me|find( me)?|get me|send me) /i,
  /^(the |some |all )?(notes?|pages?|summary|summaries|questions?|mcqs?|information|info|details) (on|about|for|of|from) /i,
  /^(what|which) (do|does|did) (you|u|the (file|files|book|books|textbook|notes?)|my (file|files|book|books|notes?)) (have|say|says|cover|contain) (on|about|for|regarding)? ?/i,
  /^(what|which) (is|are|was|were) (the )?/i,
  /^what's /i,
  /^(tell me|teach me|talk) (about |on )?/i,
  /^(explain|describe|define|summari[sz]e|outline|discuss|list|compare|break down)( to me)?( briefly| simply| in detail)? /i,
  /^(more|everything|anything) (on|about) /i,
  /^(on|about|regarding) /i,
];

const TAIL = [
  /\s+(in|from|according to) (my|the|this|these) (files?|books?|textbooks?|notes?|material|pdfs?|documents?|uploads?).*$/i,
  /\s+(please|pls|thanks|thank you|for me|for my exam)\s*$/i,
  /\s+with (the )?page(s| numbers?)?.*$/i,
];

const MAX = 48;

export function conversationTitle(question: string): string {
  const original = (question || "").replace(/\s+/g, " ").trim();
  if (!original) return "New conversation";

  // The first sentence carries the topic; the rest is usually instructions.
  let text = original
    .split(/(?<=[?!.])\s|\n/)[0]!
    .replace(/[?!.:;,]+$/, "")
    .trim();

  for (let pass = 0; pass < 4; pass += 1) {
    const before = text;
    for (const lead of LEAD_INS) text = text.replace(lead, "");
    if (text === before) break;
  }
  for (const tail of TAIL) text = text.replace(tail, "");
  text = text.replace(/^(the|a|an) /i, "").trim();

  // Too little left to be a topic - keep the student's own words instead.
  if (text.length < 3) text = original.replace(/[?!.]+$/, "");

  if (text.length > MAX) {
    const cut = text.slice(0, MAX + 1);
    const space = cut.lastIndexOf(" ");
    text = `${(space > 20 ? cut.slice(0, space) : cut.slice(0, MAX)).replace(/[,;:\s-]+$/, "")}…`;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}
