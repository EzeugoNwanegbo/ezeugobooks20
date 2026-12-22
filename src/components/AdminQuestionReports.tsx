// Questions v2: "unclear or wrong" reports from students, each with the
// question, its key, explanation and source, so the owner can see what the
// writer got wrong. Reads admin_question_reports (admins only, checked inside
// the function). Says so plainly when the feedback migration is not applied.
import { useEffect, useState } from "react";
import { Flag } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

type Report = {
  id: string;
  created_at: string;
  note: string | null;
  prompt: string;
  options: { id: string; text: string }[] | null;
  correct_answer: string;
  explanation: string | null;
  source_refs: { file?: string; page?: string }[] | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = supabase as any;

export function AdminQuestionReports() {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    raw
      .rpc("admin_question_reports", { p_status: "open" })
      .then(({ data, error }: { data: Report[] | null; error: unknown }) => {
        if (error) setMissing(true);
        else setReports(data ?? []);
      });
  }, []);

  const resolve = async (id: string, status: "fixed" | "dismissed") => {
    const { error } = await raw.from("question_reports").update({ status }).eq("id", id);
    if (!error) setReports((list) => (list ?? []).filter((r) => r.id !== id));
  };

  return (
    <section>
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
        <Flag className="h-4 w-4 text-pop" />
        Question reports
        {reports ? (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {reports.length}
          </span>
        ) : null}
      </h3>
      {missing ? (
        <p className="rounded-2xl border border-dashed border-border bg-surface px-4 py-6 text-center text-sm text-muted-foreground">
          Not set up yet: the question feedback tables have not been added.
        </p>
      ) : !reports ? null : reports.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border bg-surface px-4 py-6 text-center text-sm text-muted-foreground">
          No open reports.
        </p>
      ) : (
        <div className="space-y-3">
          {reports.map((r) => (
            <div
              key={r.id}
              className="space-y-2 rounded-2xl border border-border bg-surface p-4 text-sm"
            >
              <p className="whitespace-pre-wrap font-medium">{r.prompt}</p>
              {r.options?.length ? (
                <ul className="space-y-0.5 text-muted-foreground">
                  {r.options.map((o) => (
                    <li
                      key={o.id}
                      className={o.id === r.correct_answer ? "font-semibold text-foreground" : ""}
                    >
                      {o.id}. {o.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">Answer: {r.correct_answer}</p>
              )}
              {r.explanation ? (
                <p className="whitespace-pre-wrap text-xs text-muted-foreground">{r.explanation}</p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Source:{" "}
                {(r.source_refs ?? [])
                  .map((s) => [s.file, s.page].filter(Boolean).join(", "))
                  .join("; ") || "none"}
                {" · "}
                {new Date(r.created_at).toLocaleDateString()}
              </p>
              {r.note ? <p className="text-xs">Student: {r.note}</p> : null}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void resolve(r.id, "fixed")}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-surface-elevated"
                >
                  Fixed
                </button>
                <button
                  type="button"
                  onClick={() => void resolve(r.id, "dismissed")}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-surface-elevated"
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
