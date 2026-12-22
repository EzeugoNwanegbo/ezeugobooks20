// The share image for a finished set (questions v2): topic, score, challenge
// score and gd1.online. Never the student's name or email. Drawn on a canvas
// in the page's own colours, then shared as a file where the phone allows it,
// otherwise downloaded.

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export async function shareScore(opts: {
  topic: string;
  score: number;
  total: number;
  challenge: { right: number; total: number } | null;
}): Promise<"shared" | "downloaded" | "failed"> {
  try {
    const W = 1080;
    const H = 1080;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "failed";
    const bg = cssVar("--background", "#070707");
    const fg = cssVar("--foreground", "#e9e0d1");
    const muted = cssVar("--muted-foreground", "#a79c88");
    const gold = cssVar("--leaf", "#c6a97f");
    await document.fonts?.ready;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const pad = 96;
    ctx.fillStyle = muted;
    ctx.font = '500 34px "JetBrains Mono", monospace';
    ctx.fillText("G&D · PRACTICE", pad, pad + 30);
    ctx.fillStyle = fg;
    ctx.font = '600 64px "Hanken Grotesk", sans-serif';
    // Wrap the topic over at most two lines.
    const words = opts.topic.split(/\s+/);
    const lines: string[] = [];
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (ctx.measureText(next).width > W - pad * 2 && line) {
        lines.push(line);
        line = w;
      } else line = next;
    }
    if (line) lines.push(line);
    lines.slice(0, 2).forEach((l, i) => ctx.fillText(l, pad, 300 + i * 78));
    ctx.font = '300 260px "Hanken Grotesk", sans-serif';
    const scoreText = String(opts.score);
    ctx.fillText(scoreText, pad - 10, 760);
    const sw = ctx.measureText(scoreText).width;
    ctx.fillStyle = muted;
    ctx.font = '300 88px "Hanken Grotesk", sans-serif';
    ctx.fillText(`/${opts.total}`, pad + sw, 760);
    if (opts.challenge && opts.challenge.total > 0) {
      ctx.fillStyle = gold;
      ctx.font = '500 44px "JetBrains Mono", monospace';
      ctx.fillText(`Challenge ${opts.challenge.right}/${opts.challenge.total}`, pad, 850);
    }
    ctx.fillStyle = muted;
    ctx.font = '500 34px "JetBrains Mono", monospace';
    ctx.fillText("gd1.online", pad, H - pad);

    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/png"));
    if (!blob) return "failed";
    const file = new File([blob], "gd-practice-score.png", { type: "image/png" });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (nav.canShare?.({ files: [file] })) {
      await nav.share({ files: [file], text: "My G&D practice score" });
      return "shared";
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return "downloaded";
  } catch (err) {
    // A cancelled share sheet throws AbortError: not a failure worth a message.
    if (err instanceof DOMException && err.name === "AbortError") return "shared";
    return "failed";
  }
}
