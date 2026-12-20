// In-app reporting. Google Play requires it for apps with AI-generated content
// (students must be able to flag an offensive or harmful answer) and for apps
// where students can find each other (report a user). Reports land in
// public.content_reports, which only admins can read.
import { showOptions } from "@/components/options-sheet";
import { toast } from "@/components/toast";
import { db } from "@/lib/studybody-data";

export type ReportKind = "ai_answer" | "user";
type Reason = "harmful" | "inaccurate" | "inappropriate" | "spam" | "other";

async function submit(kind: ReportKind, targetId: string, reason: Reason, excerpt?: string) {
  const { error } = await db.from("content_reports").insert({
    kind,
    target_id: targetId.slice(0, 200),
    reason,
    excerpt: excerpt ? excerpt.slice(0, 2000) : null,
  });
  if (error) {
    toast.error("Couldn't send the report. Please try again.");
    return;
  }
  toast.success("Thanks. We've received your report and will review it.");
}

/** Ask why, then file the report. Always gives visible feedback. */
export function promptReport(kind: ReportKind, targetId: string, excerpt?: string) {
  const reasons: { label: string; value: Reason }[] =
    kind === "ai_answer"
      ? [
          { label: "Harmful or offensive", value: "harmful" },
          { label: "Wrong or misleading", value: "inaccurate" },
          { label: "Something else", value: "other" },
        ]
      : [
          { label: "Offensive name or behaviour", value: "inappropriate" },
          { label: "Spam or fake account", value: "spam" },
          { label: "Something else", value: "other" },
        ];
  showOptions({
    title: kind === "ai_answer" ? "Report this answer" : "Report this student",
    message: "What's wrong? Our team reviews every report.",
    options: reasons.map((r) => ({
      label: r.label,
      onPress: () => void submit(kind, targetId, r.value, excerpt),
    })),
  });
}
