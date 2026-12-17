import { Link, Outlet, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Clock,
  Gauge,
  ClipboardList,
  Heart,
  ListChecks,
  LogOut,
  Map,
  Menu,
  MessageSquare,
  PanelLeftClose,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  Swords,
  TimerReset,
  Trophy,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { PersonalizationPanel } from "@/components/personalization-panel";
import { savePersonalizationBackground } from "@/lib/personalization";
import { ThemePicker, ThemeToggle } from "@/components/theme-toggle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { conversationTitle } from "@/lib/conversation-title";
import "@/components/study-sidebar.css";
import { AppShellSkeleton } from "@/components/app-skeletons";
import { FeatureTour } from "@/components/feature-tour";
import { hasSeenTour } from "@/lib/feature-tour";
import { primeSeenOnce } from "@/lib/seen-once";
import { RankUpCelebration } from "@/components/rank-up-celebration";
import { UploadBonusUnlockCelebration } from "@/components/upload-bonus-unlock-celebration";
import { CookieRing } from "@/components/cookie-ring";
import { CookieEmptyDialog } from "@/components/cookie-empty-dialog";
import { rankProgress, type AcademicRank } from "@/lib/ranks";
import { allowanceFrom } from "@/lib/allowances";
import { useCookies, onCookieDialogRequested, onOutOfCookies } from "@/lib/cookies";
import { takeRankCelebration } from "@/lib/progression-moments";
import { useAuth } from "@/lib/auth-context";
import { isGuestUser } from "@/lib/guest-session";
import { setTextbookSharing, SHARE_BONUS_PER_DAY } from "@/lib/textbook-sharing";
import { socialEnabled } from "@/lib/social";
import { rememberRoute } from "@/lib/last-route";
import {
  emptyGamificationStats,
  loadGamificationStats,
  recordGamificationEvent,
  type GamificationStats,
} from "@/lib/gamification";
import { getCached, setCached } from "@/lib/data-cache";
import { supabase } from "@/integrations/supabase/client";
import "./app-shell.css";
import { BrandLogo, BrandMark } from "@/components/brand-mark";

type ConversationRow = {
  id: string;
  title: string | null;
  updated_at: string | null;
};

// The signed-in shell opens with the sidebar expanded (ChatGPT-style), so the
// chat history is in view by default; the chevron collapses it to an icon rail,
// the logo mark expands it again, and that explicit choice is remembered.
const SIDEBAR_STORAGE_KEY = "gd-sidebar-collapsed";

/** Read on mount (lazy useState initialiser) so the rail paints once, no flash. */
function readStoredSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored === "0") return false;
    if (stored === "1") return true;
  } catch {
    // Private mode / blocked storage - fall through to the expanded default.
  }
  return false;
}

/** How many past chats are fetched for the sidebar. Matches what the chat page
 *  used to load for its own (now removed) sidebar - this is the app's single
 *  chat history, so it is the full list, scrolled rather than capped. */
const SIDEBAR_CONVO_LIMIT = 100;

/** Sidebar chat history in ChatGPT-style date groups, newest first. */
function groupConvosByDate<T extends { updated_at?: string | null }>(
  rows: T[],
): { label: string; items: T[] }[] {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const t0 = startOfToday.getTime();
  const buckets: { label: string; from: number; items: T[] }[] = [
    { label: "Today", from: t0, items: [] },
    { label: "Yesterday", from: t0 - day, items: [] },
    { label: "Previous 7 days", from: t0 - 7 * day, items: [] },
    { label: "Previous 30 days", from: t0 - 30 * day, items: [] },
    { label: "Older", from: -Infinity, items: [] },
  ];
  for (const row of rows) {
    const t = row.updated_at ? new Date(row.updated_at).getTime() : 0;
    const bucket = buckets.find((b) => t >= b.from) ?? buckets[buckets.length - 1];
    bucket.items.push(row);
  }
  return buckets.filter((b) => b.items.length > 0).map(({ label, items }) => ({ label, items }));
}

/** The chat page fires this after it creates, retitles or touches a
 *  conversation. Pathname alone cannot catch it: starting a new chat only
 *  changes the `?c=` search param, so without the event a brand-new
 *  conversation would not appear in the sidebar until the next navigation. */
const CONVOS_CHANGED_EVENT = "gd:conversations-changed";

export function AppShell() {
  return <AppLayout />;
}

function AppLayout() {
  const { user, profile, loading, authError, refreshProfile, signOut } = useAuth();
  const isGuest = isGuestUser(user);
  const navigate = useNavigate();

  // Textbook sharing reminder: once per visit for anyone who hasn't switched it
  // on (the owner's call: tell them about the bonus at every sign-in).
  // `=== false` on purpose - undefined means the column doesn't exist yet.
  useEffect(() => {
    if (!user || isGuest || !profile?.onboarded || profile.share_textbooks !== false) return;
    const key = `gd_share_nudge_${user.id}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      return;
    }
    const timer = window.setTimeout(() => {
      toast(`Get +${SHARE_BONUS_PER_DAY} AI credits every day`, {
        description:
          "Share the textbooks you upload so other students don't have to. Never your notes, and it's anonymous.",
        duration: 12000,
        action: {
          label: "Turn on",
          onClick: async () => {
            const error = await setTextbookSharing(true);
            if (error) {
              toast.error(error);
              return;
            }
            await refreshProfile();
            toast.success(`Sharing is on - +${SHARE_BONUS_PER_DAY} AI credits every day.`);
          },
        },
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [user, isGuest, profile?.onboarded, profile?.share_textbooks, refreshProfile]);
  const location = useLocation();
  const search = useSearch({ strict: false }) as { c?: string };
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(readStoredSidebarCollapsed);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // Feeds both the mobile drawer's grouped history and the "Recent" list in the
  // expanded desktop sidebar - one query, two surfaces.
  const [recentConvos, setRecentConvos] = useState<ConversationRow[]>([]);
  const [hideMobileTopbar, setHideMobileTopbar] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  // The "who I am" import lives here rather than only inside a chat: it is
  // profile-shaped, so it must stay reachable from every page and after it has
  // already been filled in (the in-chat card disappears once it is set).
  const [personalizeOpen, setPersonalizeOpen] = useState(false);
  const [gamification, setGamification] = useState<GamificationStats>(emptyGamificationStats);
  // The one progression moment the shell still owns. A rank-up is rare and
  // worth interrupting for; it decides whether it may run at all in
  // src/lib/progression-moments.ts. The old centred streak card that opened on
  // top of the app is gone - the streak now reads as an inline moment on the
  // chat page, which does not stand between a student and what they came for.
  const [rankUp, setRankUp] = useState<AcademicRank | null>(null);
  // The other progression moment the shell owns: five active days unlocking
  // EARNED_DAY_UPLOAD_BONUS. Holds the new daily total to show, or null for
  // "nothing to celebrate right now". See the "gd:upload-bonus-unlocked"
  // listener below for why this is not derived from `gamification` directly.
  const [uploadBonusUnlockTotal, setUploadBonusUnlockTotal] = useState<number | null>(null);
  // The empty-state dialog. Opened either by a 402 anywhere in the app
  // (chat/studybody/last-minute, or a refused Battle Royale charge - all
  // reach here through reportOutOfCookies()) or by tapping the ring itself at
  // any level; null means closed. See cookie-empty-dialog.tsx for why the
  // same dialog serves both.
  // COMPETE starts folded (handoff phase 2).
  const [cookieDialog, setCookieDialog] = useState<{
    remaining: number | null;
    allowance: number | null;
  } | null>(null);
  // The tail of the sidebar nav - the things a student touches once a term -
  // stays folded away until asked for. See the nav block below.

  useEffect(() => {
    const handleChatScroll = (e: Event) => {
      const customEvent = e as CustomEvent<{ hide: boolean }>;
      setHideMobileTopbar(customEvent.detail.hide);
    };

    window.addEventListener("gd:chat-scroll", handleChatScroll);
    return () => {
      window.removeEventListener("gd:chat-scroll", handleChatScroll);
    };
  }, []);

  useEffect(() => {
    setHideMobileTopbar(false);
  }, [location.pathname]);

  // First run: once the profile is in (so onboarding is behind them and the
  // shell has actually rendered its nav), offer the guided tour - once per
  // account, for good. The flag is banked by FeatureTour the moment it opens
  // rather than when it is finished, so abandoning it half-way (reload, tab
  // closed, sign-out) still counts; see src/lib/feature-tour.ts. The Guide
  // button in the footer is the only way back in.
  useEffect(() => {
    if (loading || !profile || hasSeenTour(user?.id)) return;
    let active = true;
    let timer = 0;
    // Ask the ACCOUNT before offering it. hasSeenTour() above reads only this
    // browser's cache, which is empty on a new device or after a cleared cache
    // even for a student who was toured months ago. primeSeenOnce() fills that
    // cache from user_profiles.seen_intros, so the check below is the one that
    // decides. It resolves inside the 900ms beat this already waited.
    void primeSeenOnce(user?.id).then(() => {
      if (!active || hasSeenTour(user?.id)) return;
      timer = window.setTimeout(() => setTourOpen(true), 900);
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loading, profile, user?.id]);

  // Touch-gesture trackers (declared up here so the Hook order is stable across
  // the early returns below).
  const contentTouchRef = useRef<{ x: number; y: number; edge: boolean } | null>(null);
  const drawerTouchRef = useRef<{ x: number; y: number } | null>(null);
  const mobileDrawerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!mobileMenuOpen || tourOpen || cookieDialog || personalizeOpen) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const drawer = mobileDrawerRef.current;
    const focusableElements = () =>
      Array.from(
        drawer?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex="0"]') ??
          [],
      ).filter((element) => element.getClientRects().length > 0);
    const frame = window.requestAnimationFrame(() => focusableElements()[0]?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileMenuOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusableElements();
      const first = elements[0];
      const last = elements.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, [mobileMenuOpen, tourOpen, cookieDialog, personalizeOpen]);

  useEffect(() => {
    if (loading) return;
    if (!user) navigate({ to: "/auth", replace: true });
    else if (profile && !profile.onboarded) navigate({ to: "/onboarding", replace: true });
    // Bare /app has no child route - the shell renders with an empty Outlet
    // ("incomplete chat page"). Land such visits on the chat screen.
    else if (location.pathname === "/app" || location.pathname === "/app/") {
      navigate({ to: "/app/chat", replace: true });
    }
  }, [loading, user, profile, navigate, location.pathname]);

  useEffect(() => {
    if (!user) {
      setGamification(emptyGamificationStats());
      return;
    }
    const stats = location.pathname.startsWith("/app/chat")
      ? recordGamificationEvent(user.id, "chat_entered", { oncePerDay: true })
      : loadGamificationStats(user.id);
    setGamification(stats);
    const onGamification = () => setGamification(loadGamificationStats(user.id));
    window.addEventListener("gd:gamification", onGamification);
    return () => window.removeEventListener("gd:gamification", onGamification);
  }, [user, location.pathname]);

  // Rank-up. Driven by the point total rather than by a "you just earned" event
  // so it also catches a crossing that happened in another tab; takeRankCelebration
  // consumes the rank as it hands it over, so re-running this is harmless and it
  // can only ever fire once per rank per device.
  useEffect(() => {
    if (!user) return;
    const earned = takeRankCelebration(gamification.points);
    if (earned) setRankUp(earned);
  }, [user, gamification.points]);

  // Five-active-days unlock. Unlike rank-up this is an EVENT listener rather
  // than something re-derived from `gamification.activeDays` on every render:
  // the "has this already been shown" flag lives inside GamificationStats
  // itself (see uploadBonusUnlockShown in gamification.ts) and is already true
  // by the time this component's own state has re-rendered with the crossing,
  // so there is no "before vs after" left to compare against here - only
  // recordGamificationEvent() knows the instant it happens, and it dispatches
  // this event from exactly that instant. A fresh read (not the possibly-stale
  // `gamification` closure) supplies the numbers the card shows.
  useEffect(() => {
    if (!user) return;
    const onUnlock = () => {
      const fresh = loadGamificationStats(user.id);
      setUploadBonusUnlockTotal(allowanceFrom(fresh.points, 0, fresh.activeDays).total);
    };
    window.addEventListener("gd:upload-bonus-unlocked", onUnlock);
    return () => window.removeEventListener("gd:upload-bonus-unlocked", onUnlock);
  }, [user]);

  // The cookie meter. "unavailable" (schema not applied yet, or no user) means
  // the ring below simply does not render - see useCookies()'s own contract.
  const cookies = useCookies(user?.id);

  // Raised from anywhere in the app on a 402, via reportOutOfCookies() in
  // src/lib/cookies.ts - chat/studybody/last-minute all call it, and so does
  // battle-royale-client.ts on a refused client-side charge.
  useEffect(() => {
    return onOutOfCookies((info) => {
      setMobileMenuOpen(false);
      setCookieDialog({ remaining: info.remaining ?? null, allowance: info.allowance ?? null });
    });
  }, []);

  // The same dialog, opened by a ring that is NOT in this component: PageHeader
  // renders one at the top of every screen that has a header, and it has no way
  // to reach openCookieDialog() below. It sends no numbers - they are read here
  // from the live balance, so a header ring and the sidebar ring always open
  // the dialog saying the same thing.
  useEffect(() => {
    return onCookieDialogRequested(() => {
      setMobileMenuOpen(false);
      setCookieDialog(
        cookies.status === "ready"
          ? { remaining: cookies.balance.remaining, allowance: cookies.balance.allowance }
          : { remaining: null, allowance: null },
      );
    });
  }, [cookies]);

  // The one conversation query in the app. It feeds the desktop sidebar's
  // grouped history and the mobile drawer's; the chat page no longer keeps a
  // list of its own. Stale-while-revalidate off the shared `convos:<user>` key
  // so the list paints instantly when moving between pages.
  const loadConvos = useCallback(async () => {
    if (!user) {
      setRecentConvos([]);
      return;
    }
    const cached = getCached<ConversationRow[]>(`convos:${user.id}`);
    if (cached) setRecentConvos(cached);
    const { data, error } = await supabase
      .from("conversations")
      .select("id, title, updated_at")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(SIDEBAR_CONVO_LIMIT);
    if (error) {
      console.warn("load recent conversations", error);
      return;
    }
    const rows = (data as ConversationRow[]) ?? [];
    setRecentConvos(rows);
    setCached(`convos:${user.id}`, rows);
  }, [user]);

  useEffect(() => {
    void loadConvos();
  }, [loadConvos, location.pathname]);

  useEffect(() => {
    const onChanged = () => void loadConvos();
    window.addEventListener(CONVOS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CONVOS_CHANGED_EVENT, onChanged);
  }, [loadConvos]);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname, location.searchStr]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const onResize = () => {
      if (desktop.matches) setMobileMenuOpen(false);
    };
    desktop.addEventListener("change", onResize);
    return () => desktop.removeEventListener("change", onResize);
  }, []);

  // Remember where the user is so reopening the app returns them here.
  useEffect(() => {
    rememberRoute(location.pathname);
  }, [location.pathname]);

  // Practice Questions (PQ) and Practice are content-heavy - collapse the
  // sidebar on entry so they get the full width. The user can still expand it
  // with the logo.
  // Deliberately *not* persisted: this is the app's doing, not the student's
  // choice, so it must not overwrite the remembered preference below.
  useEffect(() => {
    if (
      location.pathname.startsWith("/app/studybody") ||
      location.pathname.startsWith("/app/practice")
    ) {
      setIsSidebarCollapsed(true);
    }
  }, [location.pathname]);

  if (loading || !user) {
    return <AppShellSkeleton />;
  }

  if (!profile?.onboarded) {
    return (
      <div className="luxury-app-shell flex min-h-dvh items-center justify-center bg-background px-4">
        <div className="symbiote-blob app-blob-one" />
        <div className="symbiote-blob app-blob-two" />
        <div className="luxury-panel w-full max-w-md rounded-lg p-5 text-center shadow-elegant sm:p-6">
          <h1 className="font-display text-3xl font-light leading-none">
            {authError ? "Profile could not load" : "Loading your profile"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {authError ||
              "Your account is signed in. We are waiting for the profile record before opening the workspace."}
          </p>
          {(authError || !profile) && (
            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => void refreshProfile()}
                className="inline-flex flex-1 items-center justify-center rounded-lg bg-gradient-primary px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-glow"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate({ to: "/auth", replace: true });
                }}
                className="inline-flex flex-1 items-center justify-center rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-elevated hover:text-foreground"
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Only an explicit click on the logo / collapse chevron is remembered - the
  // route-driven auto-collapse above calls setIsSidebarCollapsed directly.
  const chooseSidebarCollapsed = (collapsed: boolean) => {
    setIsSidebarCollapsed(collapsed);
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // Blocked storage - the choice just won't survive the reload.
    }
  };

  const openNewChat = () => {
    setMobileMenuOpen(false);
    navigate({ to: "/app/chat", search: {} });
    window.setTimeout(() => window.dispatchEvent(new Event("gd:new-chat")), 0);
  };

  // Tapping the ring at ANY level opens the same dialog a 402 does - see the
  // header note on CookieEmptyDialog for why its copy adapts instead of
  // always claiming "you're out" when it might not be true yet.
  const openCookieDialog = () => {
    setMobileMenuOpen(false);
    setCookieDialog(
      cookies.status === "ready"
        ? { remaining: cookies.balance.remaining, allowance: cookies.balance.allowance }
        : { remaining: null, allowance: null },
    );
  };

  const onChat = location.pathname.startsWith("/app/chat");
  // The named rank + progress that the footer shows in place of the old "L7".
  const rank = rankProgress(gamification.points);
  // Only highlight a conversation while the chat screen is actually showing it.
  const activeConvoId = onChat ? search.c : undefined;

  // The drawer only exists below the desktop breakpoint, including on touch
  // devices. Opening it at a wider viewport would make the content inert while
  // the drawer itself is hidden.
  const onContentTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    if (!touch) return;
    contentTouchRef.current = { x: touch.clientX, y: touch.clientY, edge: touch.clientX <= 28 };
  };
  const onContentTouchEnd = (event: React.TouchEvent) => {
    const start = contentTouchRef.current;
    contentTouchRef.current = null;
    if (!start || !start.edge || mobileMenuOpen || window.matchMedia("(min-width: 768px)").matches)
      return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (dx > 64 && Math.abs(dy) < 48) {
      if (onChat) setMobileMenuOpen(true);
      else navigate({ to: "/app/chat" });
    }
  };

  // Drawer swipe-to-close: dragging the open drawer left dismisses it.
  const onDrawerTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    if (touch) drawerTouchRef.current = { x: touch.clientX, y: touch.clientY };
  };
  const onDrawerTouchEnd = (event: React.TouchEvent) => {
    const start = drawerTouchRef.current;
    drawerTouchRef.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    if (touch.clientX - start.x < -48 && Math.abs(touch.clientY - start.y) < 60) {
      setMobileMenuOpen(false);
    }
  };

  // One write path, shared with the in-chat card (src/lib/personalization.ts).
  const persistPersonalization = async (text: string) => {
    if (!user) return;
    const error = await savePersonalizationBackground(user.id, text);
    if (error) {
      toast.error("Couldn't save your background - try again.");
      return;
    }
    await refreshProfile();
    toast.success(text ? "Saved - G&D now studies with you in mind." : "Personalization removed");
    setPersonalizeOpen(false);
  };

  // Guests have no way back into an anonymous session once it's gone, so warn
  // before signing out orphans everything they made. Returns false on cancel.
  const confirmAndSignOut = async () => {
    if (
      isGuest &&
      !window.confirm(
        "You're in a guest session - signing out permanently loses your documents and chats. Create a free account first to keep them.\n\nSign out anyway?",
      )
    ) {
      return false;
    }
    await signOut();
    return true;
  };

  // ── The sidebar (redesign phase 2) ──────────────────────────────────────
  // One body for both the desktop column and the phone drawer, top to bottom:
  // logo + collapse, New question, STUDY, COMPETE (folded), RECENT, the
  // questions-left meter, and the profile row whose menu holds the rest.
  const STUDY_LINKS = [
    { to: "/app/chat", label: "Ask", icon: MessageSquare, also: [] as string[] },
    { to: "/app/library", label: "Library", icon: BookOpen, tour: "nav-library", also: [] },
    {
      to: "/app/studybody",
      label: "Practice",
      icon: ListChecks,
      tour: "nav-pq",
      also: ["/app/practice"],
    },
    {
      to: "/app/last-minute",
      label: "Last Minute",
      icon: TimerReset,
      tour: "nav-last-minute",
      also: [],
    },
    { to: "/app/clerking", label: "Patient clerking", icon: ClipboardList, also: [] },
  ] as const;
  const COMPETE_LINKS = [
    { to: "/app/leaderboard", label: "Leaderboard", icon: Trophy, tour: "nav-leaderboard" },
    ...(socialEnabled(user)
      ? [
          { to: "/app/friends", label: "Friends", icon: Users, tour: "nav-friends" },
          {
            to: "/app/battle-royale",
            label: "Battle Royale",
            icon: Swords,
            tour: "nav-battle-royale",
          },
        ]
      : []),
  ];

  const sbLink = (
    link: {
      to: string;
      label: string;
      icon: typeof Trophy;
      tour?: string;
      also?: readonly string[];
    },
    collapsed: boolean,
  ) => {
    const Icon = link.icon;
    const active = [link.to, ...(link.also ?? [])].some((to) => location.pathname.startsWith(to));
    return (
      <Link
        key={link.to}
        to={link.to}
        data-tour={link.tour}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed ? link.label : undefined}
        title={collapsed ? link.label : undefined}
        className="gd-sb-link"
      >
        <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        {!collapsed && <span>{link.label}</span>}
      </Link>
    );
  };

  const renderSidebar = (variant: "desktop" | "drawer") => {
    const collapsed = variant === "desktop" && isSidebarCollapsed;
    const groups = groupConvosByDate(recentConvos);
    const name = profile.name || "Student";
    return (
      <div className="gd-sb" data-collapsed={collapsed ? "true" : "false"}>
        <div className="gd-sb-top">
          {collapsed ? (
            <button
              type="button"
              className="gd-sb-logo"
              onClick={() => chooseSidebarCollapsed(false)}
              aria-label="Expand sidebar"
              aria-expanded={false}
            >
              <BrandMark size={28} />
            </button>
          ) : (
            <>
              <Link to="/app/chat" className="gd-sb-wordmark" aria-label="G&D home">
                <BrandLogo size={28} />
              </Link>
              {variant === "desktop" ? (
                <button
                  type="button"
                  className="gd-sb-icon"
                  onClick={() => chooseSidebarCollapsed(true)}
                  aria-label="Collapse sidebar"
                  aria-expanded
                >
                  <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="gd-sb-icon"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close menu"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </div>

        <button
          type="button"
          className="gd-sb-new"
          onClick={openNewChat}
          aria-label={collapsed ? "New question" : undefined}
          title={collapsed ? "New question" : undefined}
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          {!collapsed && <span>New question</span>}
        </button>

        <div className="gd-sb-scroll gd-no-scrollbar">
          <nav className="gd-sb-group gd-sb-features" aria-label="Features">
            {STUDY_LINKS.filter((link) => link.to !== "/app/chat").map((link) =>
              sbLink(link, collapsed),
            )}
            {COMPETE_LINKS.map((link) => sbLink(link, collapsed))}
          </nav>

          {collapsed ? (
            sbLink(
              { to: "/app/history", label: "All history", icon: Clock, tour: "nav-history" },
              true,
            )
          ) : (
            <div className="gd-sb-group gd-sb-recent">
              <p className="gd-sb-label gd-sb-chats-label">Chats</p>
              {groups.length === 0 ? (
                <p className="gd-sb-empty">
                  {isGuest ? "Guest chats are not saved." : "Your conversations will appear here."}
                </p>
              ) : (
                groups.map((group) => (
                  <div key={group.label} className="gd-sb-day">
                    <p className="gd-sb-day-label">{group.label}</p>
                    {group.items.map((convo) => {
                      const title = conversationTitle(convo.title || "");
                      return (
                        <Link
                          key={convo.id}
                          to="/app/chat"
                          search={{ c: convo.id }}
                          title={title}
                          aria-current={activeConvoId === convo.id ? "page" : undefined}
                          className="gd-sb-convo"
                          onClick={() => setMobileMenuOpen(false)}
                        >
                          {title}
                        </Link>
                      );
                    })}
                  </div>
                ))
              )}
              <Link to="/app/history" data-tour="nav-history" className="gd-sb-all">
                Search all history
              </Link>
            </div>
          )}
        </div>

        {cookies.status === "ready" &&
          (collapsed ? (
            <div className="gd-sb-ring">
              <CookieRing
                remaining={cookies.balance.remaining}
                allowance={cookies.balance.allowance}
                onClick={openCookieDialog}
                size={30}
              />
            </div>
          ) : (
            <button type="button" className="gd-sb-usage" onClick={openCookieDialog}>
              <span className="gd-sb-usage-row">
                <span>
                  {cookies.balance.remaining} of {cookies.balance.allowance} questions left
                </span>
                <span className="gd-sb-dim">today</span>
              </span>
              <span
                role="progressbar"
                aria-label="Questions left today"
                aria-valuemin={0}
                aria-valuemax={cookies.balance.allowance}
                aria-valuenow={cookies.balance.remaining}
                className="gd-sb-meter"
              >
                <span
                  style={{
                    width: `${
                      cookies.balance.allowance > 0
                        ? Math.min(
                            100,
                            (cookies.balance.remaining / cookies.balance.allowance) * 100,
                          )
                        : 0
                    }%`,
                  }}
                />
              </span>
            </button>
          ))}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="gd-sb-profile"
              data-tour="tour-launcher"
              aria-label={collapsed ? `${name} - account menu` : undefined}
            >
              <span className="gd-sb-avatar" aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </span>
              {!collapsed && (
                <>
                  <span className="gd-sb-who">
                    <span className="gd-sb-name">{name}</span>
                    <span className="gd-sb-dim">
                      {rank.rank.name} · {gamification.points.toLocaleString()} pts
                    </span>
                  </span>
                  <ChevronUp
                    className="h-4 w-4 shrink-0 text-[var(--gd-text-dim)]"
                    aria-hidden="true"
                  />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            sideOffset={8}
            className="gd-sb-menu w-[248px]"
          >
            <DropdownMenuItem asChild>
              <Link to="/app/settings">
                <Settings className="h-4 w-4" aria-hidden="true" />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={openCookieDialog}>
              <Gauge className="h-4 w-4" aria-hidden="true" />
              Usage and plans
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                setMobileMenuOpen(false);
                setTourOpen(true);
              }}
            >
              <Map className="h-4 w-4" aria-hidden="true" />
              Guide
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setPersonalizeOpen(true)}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Personalize
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/app/feedback">
                <Heart className="h-4 w-4" aria-hidden="true" />
                Feedback
              </Link>
            </DropdownMenuItem>
            {profile?.is_admin && (
              <DropdownMenuItem asChild>
                <Link to="/app/admin">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  Admin
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <div className="gd-sb-appearance">
              <ThemePicker />
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={async () => {
                if (await confirmAndSignOut()) navigate({ to: "/" });
              }}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  return (
    <div className="gd-polished-shell luxury-app-shell flex h-dvh min-h-dvh flex-col overflow-hidden bg-background md:flex-row">
      <aside
        aria-label="Main navigation"
        data-collapsed={isSidebarCollapsed}
        className={`gd-app-sidebar hidden md:flex flex-col overflow-hidden md:shrink-0 ${isSidebarCollapsed ? "md:w-[4.5rem]" : "md:w-[272px]"}`}
      >
        {renderSidebar("desktop")}
      </aside>

      <div
        inert={mobileMenuOpen}
        className={`mobile-app-topbar sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 items-center justify-between overflow-hidden border-b border-border/70 bg-background/80 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md transition-[transform,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform md:hidden ${
          hideMobileTopbar
            ? "pointer-events-none -translate-y-full opacity-0"
            : "translate-y-0 opacity-100"
        }`}
      >
        <button
          type="button"
          onClick={() => setMobileMenuOpen((open) => !open)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          aria-expanded={mobileMenuOpen}
          aria-controls="gd-mobile-workspace-menu"
          aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
          title={mobileMenuOpen ? "Close menu" : "Menu"}
        >
          {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
        <Link to="/app/chat" className="gd-shell-mobile-brand" aria-label="G&D home">
          <BrandLogo size={26} />
        </Link>
        <div className="flex items-center gap-1.5">
          {/* On a phone this is THE meter: it is pinned to the top of the
              viewport, so it stays readable while the page scrolls, which the
              one in PageHeader does not. That is also why PageHeader's is
              desktop-only - two of them would sit inches apart here. */}
          {cookies.status === "ready" && (
            <CookieRing
              remaining={cookies.balance.remaining}
              allowance={cookies.balance.allowance}
              onClick={openCookieDialog}
              size={26}
            />
          )}
          <ThemeToggle />
          <button
            type="button"
            onClick={openNewChat}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
            aria-label="New chat"
            title="New chat"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Backdrop - tap outside the drawer to close it. */}
        <div
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
          className={`fixed inset-0 z-40 bg-black/60 backdrop-blur-[3px] transition-opacity duration-200 md:hidden ${
            mobileMenuOpen ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        />
        <aside
          ref={mobileDrawerRef}
          id="gd-mobile-workspace-menu"
          role="dialog"
          aria-modal={mobileMenuOpen ? true : undefined}
          aria-label="Study workspace menu"
          inert={!mobileMenuOpen}
          onTouchStart={onDrawerTouchStart}
          onTouchEnd={onDrawerTouchEnd}
          aria-hidden={!mobileMenuOpen}
          className={`gd-mobile-menu fixed inset-y-0 left-0 z-50 flex w-[88vw] max-w-[21rem] flex-col border-r border-border/60 text-foreground shadow-[20px_0_48px_rgba(0,0,0,0.28)] transition-transform will-change-transform md:hidden ${mobileMenuOpen ? "translate-x-0 duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]" : "-translate-x-full duration-200 ease-in"}`}
          style={{ paddingTop: "env(safe-area-inset-top)" }}
        >
          {renderSidebar("drawer")}
        </aside>

        <main
          inert={mobileMenuOpen}
          onTouchStart={onContentTouchStart}
          onTouchEnd={onContentTouchEnd}
          className="gd-workspace flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:pb-0"
        >
          {isGuest && (
            <Link
              to="/auth"
              search={{ mode: "upgrade" }}
              className="z-10 block shrink-0 border-b border-primary/20 bg-primary/10 px-4 py-2 text-center text-xs font-medium text-foreground transition-colors hover:bg-primary/15"
            >
              You're exploring as a guest - <span className="underline">create a free account</span>{" "}
              to keep your documents and chats.
            </Link>
          )}
          <Outlet />
        </main>
      </div>

      {/* Personalize: the sidebar's permanent door into the "who I am" import.
          Unlike the in-chat card it stays available after the background is
          saved, and opens with the saved text loaded so it can be revised. */}
      <Dialog open={personalizeOpen} onOpenChange={setPersonalizeOpen}>
        <DialogContent className="luxury-panel max-h-[88dvh] max-w-[calc(100vw-1.5rem)] overflow-y-auto sm:max-h-[85vh] sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-pop" />
              Personalize G&amp;D
            </DialogTitle>
            <DialogDescription>
              {profile?.personalization_background
                ? "This is what G&D knows about you. Edit it any time - saving an empty box clears it."
                : "Bring what another AI already knows about you into G&D."}
            </DialogDescription>
          </DialogHeader>
          <PersonalizationPanel
            variant="plain"
            initialBackground={profile?.personalization_background ?? ""}
            onSave={persistPersonalization}
            note={
              isGuest ? (
                <>
                  You're in a guest session - this saves, but it's lost if you sign out.{" "}
                  <Link to="/auth" search={{ mode: "upgrade" }} className="underline">
                    Create a free account
                  </Link>{" "}
                  to keep it.
                </>
              ) : undefined
            }
          />
        </DialogContent>
      </Dialog>

      {/* The two cards the shell still puts in front of the app. Both are
          rare - once per rank, and once ever - which is what earns them the
          interruption. */}
      <RankUpCelebration
        rank={rankUp}
        points={gamification.points}
        activeDays={gamification.activeDays}
        onDismiss={() => {
          setRankUp(null);
        }}
      />
      <UploadBonusUnlockCelebration
        total={uploadBonusUnlockTotal}
        onDismiss={() => setUploadBonusUnlockTotal(null)}
      />
      <CookieEmptyDialog
        open={cookieDialog != null}
        onOpenChange={(open) => {
          if (!open) setCookieDialog(null);
        }}
        remaining={cookieDialog?.remaining ?? null}
        allowance={cookieDialog?.allowance ?? null}
        handle={profile.username || profile.name}
      />
      <FeatureTour
        open={tourOpen}
        onClose={() => setTourOpen(false)}
        userId={user?.id}
        social={socialEnabled(user)}
        onOpenMobileNav={() => setMobileMenuOpen(true)}
        onCloseMobileNav={() => setMobileMenuOpen(false)}
      />
    </div>
  );
}
