import { Link } from "@tanstack/react-router";
import { BookOpen, Lightbulb, Network, ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { db } from "@/lib/studybody-data";
import { conversationTitle } from "@/lib/conversation-title";

type Resume = {
  key: string;
  title: string;
  meta: string;
  action: string;
  at: number;
  link:
    { to: "/app/chat"; search: { c: string } } | { to: "/app/practice"; search: { plan: string } };
};

function shortDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * "Pick up where you left off": the two newest of the student's conversations
 * and practice roadmaps. Read-only; nothing here costs a credit.
 */
function PickUp({ userId }: { userId: string }) {
  const [items, setItems] = useState<Resume[] | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const [convos, plans] = await Promise.all([
        supabase
          .from("conversations")
          .select("id, title, updated_at")
          .eq("user_id", userId)
          .order("updated_at", { ascending: false })
          .limit(2),
        db
          .from("study_plans")
          .select("id, title, created_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(2),
      ]);
      if (!live) return;
      const out: Resume[] = [];
      const convoRows =
        (convos.data as { id: string; title: string | null; updated_at: string | null }[]) ?? [];
      for (const c of convoRows) {
        out.push({
          key: `c-${c.id}`,
          title: conversationTitle(c.title || ""),
          meta: `Conversation · ${shortDate(c.updated_at)}`,
          action: "Open",
          at: c.updated_at ? Date.parse(c.updated_at) : 0,
          link: { to: "/app/chat", search: { c: c.id } },
        });
      }
      const planRows =
        (plans.data as { id: string; title: string | null; created_at: string | null }[]) ?? [];
      for (const p of planRows) {
        out.push({
          key: `p-${p.id}`,
          title: p.title || "Practice roadmap",
          meta: `Practice roadmap · ${shortDate(p.created_at)}`,
          action: "Continue",
          at: p.created_at ? Date.parse(p.created_at) : 0,
          link: { to: "/app/practice", search: { plan: p.id } },
        });
      }
      setItems(out.sort((a, b) => b.at - a.at).slice(0, 2));
    })();
    return () => {
      live = false;
    };
  }, [userId]);

  if (!items || items.length === 0) return null;
  return (
    <div className="gd-pickup">
      <p className="gd-pickup-label">Pick up where you left off</p>
      <div className="gd-pickup-list">
        {items.map((item) => (
          <Link key={item.key} {...item.link} className="gd-pickup-item">
            <span className="gd-pickup-text">
              <span className="gd-pickup-title">{item.title}</span>
              <span className="gd-pickup-meta">{item.meta}</span>
            </span>
            <span className="gd-pickup-action">{item.action}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

/** Suggestions prepare a question; they never send a paid request. */
export function ChatStarters({
  hasFiles,
  userId,
  onPrepare,
}: {
  hasFiles: boolean;
  userId?: string;
  onPrepare: (question: string, useFiles?: boolean) => void;
}) {
  return (
    <>
      <div className="gd-chat-starters" aria-label="Ways to start studying">
        {hasFiles ? (
          <button
            type="button"
            onClick={() =>
              onPrepare(
                "What do my books say about [topic]? Quote the exact lines and give me the pages.",
                true,
              )
            }
          >
            <BookOpen aria-hidden="true" />
            <span>
              <strong>Find it in my books</strong>
              <small>Get the answer with its exact pages.</small>
            </span>
            <ArrowUpRight className="gd-starter-arrow" aria-hidden="true" />
          </button>
        ) : (
          <Link to="/app/library">
            <BookOpen aria-hidden="true" />
            <span>
              <strong>Find it in my books</strong>
              <small>Add your books first, then get answers with exact pages.</small>
            </span>
            <ArrowUpRight className="gd-starter-arrow" aria-hidden="true" />
          </Link>
        )}
        <button
          type="button"
          onClick={() => onPrepare("Explain [topic] in simple terms, with one useful example.")}
        >
          <Lightbulb aria-hidden="true" />
          <span>
            <strong>Break it down</strong>
            <small>Make a difficult concept click.</small>
          </span>
          <ArrowUpRight className="gd-starter-arrow" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() =>
            onPrepare(
              "Compare [concept A] and [concept B]. Explain where they overlap and where they differ.",
            )
          }
        >
          <Network aria-hidden="true" />
          <span>
            <strong>Connect the ideas</strong>
            <small>See how two topics fit together.</small>
          </span>
          <ArrowUpRight className="gd-starter-arrow" aria-hidden="true" />
        </button>
      </div>
      {userId && <PickUp userId={userId} />}
    </>
  );
}
