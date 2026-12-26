// Small, display-only tidying of an answer's Markdown. The model is told never
// to write asterisks, so its labels ("Preload: ...", "Key features:") arrive as
// plain text and a long answer reads as one grey block. This marks them bold.
// The stored answer and Copy are untouched.
// KEEP IN STEP: the website and the app each hold a copy of this file
// (gandd/src/lib/answer-polish.ts, gandd-mobile/lib/answer-polish.ts).

const FENCE = /^\s*(```|~~~)/;
const ITEM = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/;
// "Label: text" or "Label - text", label starting with a capital or a digit.
const LEAD = /^([A-Z0-9][^:.;?!"“”*_`|[\]]{1,48}?)(:| [-–])(\s+\S.*)$/;

function boldLead(text: string): string {
  const m = LEAD.exec(text);
  if (!m || m[1].trim().split(/\s+/).length > 6) return text;
  return m[2] === ":" ? `**${m[1]}:**${m[3]}` : `**${m[1]}**${m[2]}${m[3]}`;
}

export function polishAnswer(markdown: string): string {
  let inFence = false;
  return markdown
    .split("\n")
    .map((raw) => {
      if (FENCE.test(raw)) {
        inFence = !inFence;
        return raw;
      }
      if (inFence) return raw;
      // "•" is not a Markdown bullet, so such a list ran together.
      const line = raw.replace(/^(\s*)[•●▪]\s+/, "$1- ");
      const item = ITEM.exec(line);
      if (item) return item[1] + boldLead(item[2]);
      // A short line of its own that ends in a colon introduces what follows.
      if (/^[A-Z][^*_`|#"“”]{1,58}:$/.test(line.trim())) return `**${line.trim()}**`;
      return line;
    })
    .join("\n");
}
