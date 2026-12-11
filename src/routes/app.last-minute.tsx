import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { PageSkeleton } from "@/components/app-skeletons";

const LastMinutePage = lazy(() =>
  import("./-app.last-minute-page").then((module) => ({ default: module.LastMinutePage })),
);

// `pages`: "<documentId>:359,360;<documentId>:12" - the pages an answer cited,
// sent by the chat's "Save as Last Minute sheet".
type LastMinuteSearch = { pages?: string };

export const Route = createFileRoute("/app/last-minute")({
  head: () => ({ meta: [{ title: "Last Minute - G&D" }] }),
  validateSearch: (s: Record<string, unknown>): LastMinuteSearch => ({
    pages: typeof s.pages === "string" ? s.pages : undefined,
  }),
  component: LastMinuteRoute,
});

function LastMinuteRoute() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <LastMinutePage />
    </Suspense>
  );
}
