import { useEffect, useState } from "react";
import { Check } from "lucide-react";

export type BuildPhase = "reading" | "writing" | "saving";
export type BuildProgress = { phase: BuildPhase; made: number; target: number };

const STEPS: { phase: BuildPhase; label: string }[] = [
  { phase: "reading", label: "Reading your file" },
  { phase: "writing", label: "Writing and checking questions" },
  { phase: "saving", label: "Saving your set" },
];

const TIPS = [
  "Each question is checked against your slides before you see it.",
  "Questions that can't be traced to your file are thrown out.",
  "Wrong answers come with the slide they came from.",
  "Challenge questions need facts from more than one slide.",
];

/** Where the bar should be for the real progress we know about. */
function realPct(p: BuildProgress): number {
  if (p.phase === "saving") return 96;
  if (p.phase === "reading") return 6;
  if (p.target <= 0) return 12;
  return 12 + Math.round((Math.min(p.made, p.target) / p.target) * 80);
}

/** The next point the bar must not pass until the real progress gets there. */
function ceilingPct(p: BuildProgress): number {
  if (p.phase === "saving") return 99;
  if (p.phase === "reading") return 11;
  if (p.target <= 0) return 25;
  const next = Math.min(p.made + 1, p.target);
  return 12 + Math.round((next / p.target) * 80) - 1;
}

function clock(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Full-screen panel shown while a set is built. The bar follows the real count
 * of checked questions, and creeps slowly between counts so it never looks stuck.
 */
export function BuildingSet({
  progress,
  kind,
}: {
  progress: BuildProgress;
  kind: "questions" | "flashcards";
}) {
  const [elapsed, setElapsed] = useState(0);
  const [pct, setPct] = useState(2);

  useEffect(() => {
    const start = Date.now();
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Creep toward the ceiling; jump forward when real progress arrives.
  useEffect(() => {
    const id = window.setInterval(() => {
      setPct((cur) => {
        const floor = realPct(progress);
        const ceil = ceilingPct(progress);
        if (cur < floor) return floor;
        if (cur >= ceil) return cur;
        return Math.min(ceil, cur + Math.max(0.15, (ceil - cur) * 0.04));
      });
    }, 400);
    return () => window.clearInterval(id);
  }, [progress]);

  // Ask before leaving: closing the tab throws the set away.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const tip = TIPS[Math.floor(elapsed / 8) % TIPS.length];
  const currentIndex = STEPS.findIndex((s) => s.phase === progress.phase);
  const ready = Math.min(progress.made, progress.target);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 px-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="building-set-title"
    >
      <div className="w-full max-w-sm rounded-[20px] border border-border bg-surface p-6 shadow-xl">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="building-set-title" className="text-lg font-semibold">
            Building your {kind === "flashcards" ? "cards" : "set"}
          </h2>
          <span className="font-mono text-sm tabular-nums text-muted-foreground">
            {clock(elapsed)}
          </span>
        </div>

        <div
          className="mt-4 h-2.5 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pct)}
          aria-label="Progress"
        >
          <div
            className="building-bar relative h-full rounded-full bg-primary transition-[width] duration-500 ease-out"
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="mt-2 flex justify-between font-mono text-xs text-muted-foreground">
          <span aria-live="polite">
            {progress.phase === "writing" && progress.target > 0
              ? `${ready} of ${progress.target} ready`
              : STEPS[currentIndex]?.label}
          </span>
          <span className="tabular-nums">{Math.round(pct)}%</span>
        </div>

        <ol className="mt-5 flex flex-col gap-3">
          {STEPS.map((s, i) => {
            const done = i < currentIndex;
            const now = i === currentIndex;
            return (
              <li key={s.phase} className="flex items-center gap-3 text-sm">
                <span
                  className={
                    done
                      ? "flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground"
                      : now
                        ? "building-pulse flex h-6 w-6 items-center justify-center rounded-full border-2 border-primary"
                        : "flex h-6 w-6 items-center justify-center rounded-full border border-input"
                  }
                  aria-hidden
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : null}
                </span>
                <span
                  className={
                    done ? "text-muted-foreground" : now ? "font-semibold" : "text-muted-foreground"
                  }
                >
                  {s.label}
                </span>
              </li>
            );
          })}
        </ol>

        <p className="mt-6 text-sm text-muted-foreground">
          {elapsed < 100
            ? "This usually takes 1 to 2 minutes. Keep this page open."
            : "Almost there. Bigger files take a little longer."}
        </p>
        {kind === "questions" && (
          <p
            key={tip}
            className="building-tip mt-3 border-t border-border pt-3 text-sm text-muted-foreground"
          >
            {tip}
          </p>
        )}
      </div>

      <style>{`
        .building-bar::after {
          content: "";
          position: absolute;
          inset: 0;
          background: linear-gradient(90deg, transparent, rgb(255 255 255 / 0.35), transparent);
          animation: building-shine 1.6s linear infinite;
        }
        @keyframes building-shine { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
        .building-pulse { animation: building-pulse 1.2s ease-in-out infinite; }
        @keyframes building-pulse { 50% { opacity: 0.35; } }
        .building-tip { animation: building-fade 0.5s ease-out; }
        @keyframes building-fade { from { opacity: 0; transform: translateY(4px); } }
        @media (prefers-reduced-motion: reduce) {
          .building-bar::after, .building-pulse, .building-tip { animation: none; }
          .building-bar { transition: none; }
        }
      `}</style>
    </div>
  );
}
