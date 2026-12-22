import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { ChatSkeleton } from "@/components/app-skeletons";

// ask + free: opened from a finished practice set (questions v2). ask fills the
// box; free is the set id that makes this one message free of cookies.
type ChatSearch = { c?: string; ask?: string; free?: string };

const ChatPage = lazy(() =>
  import("./-app.chat-page").then((module) => ({ default: module.ChatPage })),
);

export const Route = createFileRoute("/app/chat")({
  head: () => ({ meta: [{ title: "Chat - G&D" }] }),
  validateSearch: (s: Record<string, unknown>): ChatSearch => ({
    c: typeof s.c === "string" ? s.c : undefined,
    ask: typeof s.ask === "string" ? s.ask.slice(0, 1000) : undefined,
    free: typeof s.free === "string" ? s.free : undefined,
  }),
  component: ChatRoute,
});

function ChatRoute() {
  return (
    <Suspense fallback={<ChatSkeleton />}>
      <ChatPage />
    </Suspense>
  );
}
