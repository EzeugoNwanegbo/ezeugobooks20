import { ChatStarters } from "@/components/chat-starters";
import { keepVerifiedQuotes, mergeSourceLines } from "@/lib/answer-citations";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Children,
  cloneElement,
  isValidElement,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useAuth, type Profile } from "@/lib/auth-context";
import { supabase } from "@/integrations/supabase/client";
import {
  streamChat,
  type ChatMessage,
  type ChatMode,
  type DocumentCtx,
  type WebSource,
} from "@/lib/chat-client";
import { takePendingChatDoc } from "@/lib/chat-handoff";
import { buildContinuationPrompt, buildExplainLastAnswerPrompt } from "@/lib/chat-portability";
import { StreakOpening, useStreakOpening } from "@/components/streak-opening";
import {
  AnswerTimelineLoader,
  applyAnswerProgress,
  type AnswerTimelineStep,
} from "@/components/answer-timeline";
import {
  emptyGamificationStats,
  loadGamificationStats,
  type GamificationStats,
} from "@/lib/gamification";
import { isNativeApp } from "@/lib/native";
import { lookupTerm, isTermLookupComplete, type TermLookupState } from "@/lib/term-lookup";
import { embedQuery } from "@/lib/embeddings";
import { importChunk } from "@/lib/lazy-import";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import {
  Send,
  BookOpen,
  Plus,
  MessageSquare,
  Network,
  NotebookPen,
  FileDown,
  FileText,
  Search,
  Square,
  X,
  ExternalLink,
  Sparkles,
  Pause,
  Play,
  RotateCcw,
  Mic,
  Volume2,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Copy,
  Scissors,
  Pencil,
  Check,
  Loader2,
} from "lucide-react";
import { LoadingDots } from "@/components/loading-dots";

// The notes-PDF viewer drags in pdfjs, so it loads only when a student actually
// asks to see a PDF — not on every chat page view.
const PdfPreview = lazy(() => importChunk(() => import("@/components/pdf-preview")));

// GitHub-flavoured markdown (tables, ~~strikethrough~~, task lists, `---` rules).
// Hoisted to a module constant so every <ReactMarkdown> shares one stable array
// instead of allocating a fresh plugins list on each render.
const REMARK_PLUGINS = [remarkGfm];

type ChatSearch = { c?: string };
type MessageSource = "library" | "general" | "interlink" | "visuals";

// The two ways a student can carry this conversation into another AI:
// the whole thread, or just the latest answer with an ask to unpack it.
type HandoffKind = "history" | "explain";

type BrowserSpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<{
          isFinal: boolean;
          0: { transcript: string };
        }>;
      }) => void)
    | null;
  start: () => void;
  stop: () => void;
};

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type SpeechWindow = Window &
  typeof globalThis & {
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  };

// A past answer/question pairing kept around after an edit-and-rerun so the
// user can browse back to it. `userContent` is the question that produced
// `content` — flipping versions swaps both bubbles together.
type AnswerVersion = {
  content: string;
  userContent: string;
  source?: MessageSource;
  model?: string;
  webSources?: WebSource[];
};

type DisplayMessage = ChatMessage & {
  source?: MessageSource;
  model?: string;
  webSources?: WebSource[];
  // The answer style this message was produced in (persisted in messages.mode).
  // Only "Detailed+" changes anything on render - it unlocks the PDF export.
  mode?: ChatMode;
  // Present on an assistant message that has been regenerated at least once
  // (via editing the user question above it). `content`/`source`/`model`/
  // `webSources` always mirror `versions[activeVersion]`.
  versions?: AnswerVersion[];
  activeVersion?: number;
};

type InlineThread = {
  id: string;
  selectedText: string;
  prompt: string;
  response: string;
  collapsed: boolean;
  loading: boolean;
  error?: string;
};

type InlineComposerState = {
  selectedText: string;
  top: number;
  left: number;
  canCut: boolean;
};

type LibraryDocumentRow = {
  id: string;
  file_name: string;
  folders: { name: string | null } | null;
};

type LibraryDocumentTextRow = LibraryDocumentRow & {
  extracted_text: string | null;
};

type ChunkSearchRow = {
  chunk_index: number;
  content: string;
  document_id: string;
  file_name: string;
  folder: string | null;
  id: string;
  page_end: number | null;
  page_start: number | null;
  rank: number;
};

type ContextDocsResult = {
  docs: DocumentCtx[];
  noLibraryMatch: boolean;
  noMatchScope: "selected" | "library" | null;
};

type LibraryNotice = {
  mode: "selected" | "smart";
  names: string[];
} | null;

type PersistedChatSession = {
  version: 1;
  conversationId: string | null;
  input: string;
  interlink: boolean;
  libraryNotice: LibraryNotice;
  messages: DisplayMessage[];
  mode: ChatMode;
  selectedDocIds: string[];
  updatedAt: number;
  useLibrary: boolean;
  webSearch: boolean;
};

// "Visuals" (the old animated-video mode) is retired - answers now draw inline
// diagrams automatically when a concept is visual, in every mode. The backend
// Visuals pipeline stays dormant; users just can't pick it any more.
// "Detailed+" is full study notes, structured for revision and offered as a PDF
// once the answer lands. It is capped per day (see NOTES_DAILY_LIMIT).
const CHAT_MODES = ["Simplified", "Detailed", "Detailed+", "Storytelling"] as const;
// Detailed+ answers are the long, expensive ones (deep model tier + a full set
// of notes), so each student gets a couple a day. Signed-in usage is counted
// from their own saved messages; guests fall back to a per-day local tally.
const NOTES_DAILY_LIMIT = 2;
const NOTES_GUEST_USAGE_KEY = "gd_notes_usage";

const SOURCE_MODES = ["My files only", "Files + general", "General knowledge"] as const;
type SourceMode = (typeof SOURCE_MODES)[number];

// Short labels for the collapsed mobile "bubble" selectors, so a chosen
// option shrinks to a compact pill instead of a full-width segmented bar.
const MODE_SHORT: Record<ChatMode, string> = {
  Simplified: "Simple",
  Detailed: "Detailed",
  "Detailed+": "Detailed+",
  Storytelling: "Story",
  Visuals: "Visuals",
};
const SOURCE_SHORT: Record<SourceMode, string> = {
  "My files only": "Files",
  "Files + general": "Files + gen",
  "General knowledge": "General",
};

// THE KEYED PLATE - one accent, and it means something.
//
// This block used to hold four competing jewel tones: coral for the chat
// surface, deep blue for the answer-style slider, crimson for the source
// slider, wine for the general-context toggle. Each was declared inline so it
// would beat the discipline theme on <html> - which is exactly why the app read
// as busy: four controls shouting in four colours, none of them carrying
// meaning. They are gone. The single accent is Faded Copper (--pop), inherited
// from the root theme — discipline colour was retired, so there is now one
// accent for every student rather than a per-discipline jewel. Structure is
// carried by hairline rules and keyed numerals, not hue.
const ACCENT_INHERIT = undefined;

const SMART_DOC_LIMIT = 5;
const SNIPPET_WINDOW_CHARS = 3200;
const MAX_SNIPPETS_PER_DOC = 5;
const CHUNK_SEARCH_TIMEOUT_MS = 12_000;
const FALLBACK_DOC_TEXT_TIMEOUT_MS = 12_000;
const CHAT_CANCELLED = "chat-cancelled";
const CHAT_SESSION_STORAGE_PREFIX = "gd-chat-session";
const CHAT_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CHAT_SESSION_MAX_MESSAGE_CHARS = 300_000;
const STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "also",
  "and",
  "are",
  "can",
  "complete",
  "does",
  "from",
  "have",
  "into",
  "like",
  "that",
  "the",
  "this",
  "want",
  "what",
  "when",
  "where",
  "with",
  "would",
  "your",
]);

const GUEST_PROFILE: Profile = {
  id: "guest",
  name: "Student",
  university: null,
  year: null,
  course: null,
  discipline: null,
  study_track: null,
  curriculum: "Use broad course-level exam priorities as the reference frame.",
  personalization_background: null,
  exam_format: "MCQ",
  preferred_mode: "Simplified",
  weak_areas: null,
  recent_topics: null,
  onboarded: true,
  is_admin: false,
};

function chatSessionStorageKey(ownerId: string) {
  return `${CHAT_SESSION_STORAGE_PREFIX}:${ownerId}`;
}

function compactMessagesForStorage(messages: DisplayMessage[]): DisplayMessage[] {
  let usedChars = 0;
  const compacted: DisplayMessage[] = [];

  for (const message of [...messages].reverse()) {
    const contentLength = message.content.length;
    if (compacted.length > 0 && usedChars + contentLength > CHAT_SESSION_MAX_MESSAGE_CHARS) {
      break;
    }

    if (contentLength > CHAT_SESSION_MAX_MESSAGE_CHARS) {
      compacted.unshift({
        ...message,
        content: message.content.slice(-CHAT_SESSION_MAX_MESSAGE_CHARS),
      });
      break;
    }

    compacted.unshift(message);
    usedChars += contentLength;
  }

  return compacted;
}

function readChatSession(ownerId: string): PersistedChatSession | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(chatSessionStorageKey(ownerId));
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<PersistedChatSession>;
    if (parsed.version !== 1 || typeof parsed.updatedAt !== "number") return null;
    if (Date.now() - parsed.updatedAt > CHAT_SESSION_MAX_AGE_MS) return null;

    return {
      version: 1,
      conversationId: typeof parsed.conversationId === "string" ? parsed.conversationId : null,
      input: typeof parsed.input === "string" ? parsed.input : "",
      interlink: Boolean(parsed.interlink),
      libraryNotice: parsed.libraryNotice ?? null,
      messages: Array.isArray(parsed.messages)
        ? parsed.messages.filter(
            (message): message is DisplayMessage =>
              message?.role === "user" || message?.role === "assistant",
          )
        : [],
      mode: normalizeChatMode(parsed.mode),
      selectedDocIds: Array.isArray(parsed.selectedDocIds)
        ? parsed.selectedDocIds.filter((id): id is string => typeof id === "string")
        : [],
      updatedAt: parsed.updatedAt,
      useLibrary: parsed.useLibrary ?? true,
      webSearch: Boolean(parsed.webSearch),
    };
  } catch (error) {
    console.warn("restore chat session", error);
    return null;
  }
}

function writeChatSession(ownerId: string, session: PersistedChatSession) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(
      chatSessionStorageKey(ownerId),
      JSON.stringify({
        ...session,
        messages: compactMessagesForStorage(session.messages),
        updatedAt: Date.now(),
      }),
    );
  } catch (error) {
    console.warn("save chat session", error);
  }
}

function queryTerms(text: string): string[] {
  const seen = new Set<string>();
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((term) => term.length > 2 && !STOP_WORDS.has(term))
    .filter((term) => {
      if (seen.has(term)) return false;
      seen.add(term);
      return true;
    })
    .slice(0, 24);
}

function docScore(doc: DocumentCtx, terms: string[]): number {
  if (terms.length === 0) return 0;
  const title = `${doc.file_name} ${doc.folder ?? ""}`.toLowerCase();
  const excerpt = doc.excerpt.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) score += 8;
    const first = excerpt.indexOf(term);
    if (first !== -1) {
      score += 3;
      if (first < 20_000) score += 2;
    }
  }
  return score;
}

function pickSmartDocs(
  docs: DocumentCtx[],
  content: string,
  messages: DisplayMessage[],
): DocumentCtx[] {
  const recentChat = messages
    .slice(-6)
    .map((m) => m.content)
    .join(" ");
  const terms = queryTerms(`${content} ${recentChat}`);
  const ranked = docs
    .map((doc, index) => ({ doc, index, score: docScore(doc, terms) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const matches = ranked.filter((item) => item.score > 0).slice(0, SMART_DOC_LIMIT);
  return (
    matches.length > 0 ? matches : ranked.slice(0, Math.min(SMART_DOC_LIMIT, ranked.length))
  ).map((item) => item.doc);
}

// Extracted text carries "[Page N]" markers (see extract-pdf / document-chunks).
// A snippet sliced around a keyword rarely starts on one of those markers, so
// find the nearest marker at or before the slice start and return its page
// label. This is what lets the fallback excerpt path still cite a page instead
// of an anonymous "[Relevant excerpt N]".
function pageLabelAtOffset(text: string, offset: number): string | null {
  const marker = /\[Page\s+(\d+)\]/g;
  let page: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(text)) !== null) {
    if (match.index > offset) break;
    page = match[1];
  }
  return page ? `Page ${page}` : null;
}

function relevantExcerpt(doc: DocumentCtx, content: string, messages: DisplayMessage[]): string {
  const text = doc.excerpt || "";
  if (text.length <= SNIPPET_WINDOW_CHARS * 2) return text;

  const recentChat = messages
    .slice(-4)
    .map((m) => m.content)
    .join(" ");
  const terms = queryTerms(`${content} ${recentChat}`);
  const lower = text.toLowerCase();
  const candidates: { start: number; end: number; score: number }[] = [];

  for (const term of terms) {
    let index = lower.indexOf(term);
    let seen = 0;
    while (index !== -1 && seen < 8) {
      const start = Math.max(0, index - Math.floor(SNIPPET_WINDOW_CHARS / 2));
      const end = Math.min(text.length, start + SNIPPET_WINDOW_CHARS);
      const window = lower.slice(start, end);
      const score = terms.reduce((total, t) => total + (window.includes(t) ? 1 : 0), 0);
      candidates.push({ start, end, score });
      index = lower.indexOf(term, index + term.length);
      seen += 1;
    }
  }

  if (candidates.length === 0) return text.slice(0, SNIPPET_WINDOW_CHARS * 2);

  const chosen: { start: number; end: number; score: number }[] = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    const overlaps = chosen.some(
      (existing) => candidate.start < existing.end && candidate.end > existing.start,
    );
    if (!overlaps) chosen.push(candidate);
    if (chosen.length >= MAX_SNIPPETS_PER_DOC) break;
  }

  return chosen
    .sort((a, b) => a.start - b.start)
    .map((part, index) => {
      const page = pageLabelAtOffset(text, part.start);
      const where = page ? `${doc.file_name}, ${page}` : doc.file_name;
      const label = `[Relevant excerpt ${index + 1} from ${where}]`;
      return `${label}\n${text.slice(part.start, part.end)}`;
    })
    .join("\n\n---\n\n");
}

function docsFromChunkRows(rows: ChunkSearchRow[]): DocumentCtx[] {
  const groups = new Map<
    string,
    {
      id: string;
      file_name: string;
      folder: string | null;
      rows: ChunkSearchRow[];
    }
  >();

  for (const row of rows) {
    const existing = groups.get(row.document_id);
    if (existing) {
      existing.rows.push(row);
    } else {
      groups.set(row.document_id, {
        id: row.document_id,
        file_name: row.file_name,
        folder: row.folder,
        rows: [row],
      });
    }
  }

  return [...groups.values()].map((group) => ({
    id: group.id,
    file_name: group.file_name,
    folder: group.folder,
    excerpt: group.rows
      .sort((a, b) => a.chunk_index - b.chunk_index)
      .map((row) => {
        // Page numbers only. "Chunk 7" is an artefact of how we split the file
        // and means nothing to a student trying to find the passage in a book,
        // so when there is no page we label nothing rather than leaking it.
        const pageLabel =
          row.page_start && row.page_end
            ? row.page_start === row.page_end
              ? `Page ${row.page_start}`
              : `Pages ${row.page_start}-${row.page_end}`
            : null;
        const header = pageLabel
          ? `[${pageLabel} | relevance ${row.rank}]`
          : `[relevance ${row.rank}]`;
        return `${header}\n${row.content}`;
      })
      .join("\n\n---\n\n"),
  }));
}

type LibraryChunkRow = {
  chunk_index: number;
  content: string;
  id: string;
  library_document_id: string;
  page_end: number | null;
  page_start: number | null;
  rank: number;
  title: string;
};

// Shared-library hits reuse the same document grouping as personal files; they
// are tagged with a "Shared library" folder so the source stays visible.
function docsFromLibraryRows(rows: LibraryChunkRow[]): DocumentCtx[] {
  const asChunkRows: ChunkSearchRow[] = rows.map((r) => ({
    chunk_index: r.chunk_index,
    content: r.content,
    document_id: r.library_document_id,
    file_name: r.title,
    folder: "Shared library",
    id: r.id,
    page_end: r.page_end,
    page_start: r.page_start,
    rank: r.rank,
  }));
  return docsFromChunkRows(asChunkRows);
}

function webSourcesFromJson(value: unknown): WebSource[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sources = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const record = item as Record<string, unknown>;
      const url = typeof record.url === "string" ? record.url : "";
      if (!url) return null;
      const image = typeof record.image === "string" ? record.image : undefined;
      const source: WebSource = {
        title: typeof record.title === "string" ? record.title : "Web source",
        url,
        ...(image ? { image } : {}),
      };
      return source;
    })
    .filter((source): source is WebSource => Boolean(source));

  return sources.length > 0 ? sources : undefined;
}

/** Local midnight, as the ISO string Postgres wants for a created_at filter. */
function startOfTodayIso(): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}

function todayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

// Guests have no saved messages to count, so their tally lives locally and
// resets by date. Cheap to bypass, but guests are already ephemeral.
function readGuestNotesUsage(): number {
  try {
    const raw = window.localStorage.getItem(NOTES_GUEST_USAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { day?: string; used?: number };
    return parsed.day === todayKey() ? (parsed.used ?? 0) : 0;
  } catch {
    return 0;
  }
}

function writeGuestNotesUsage(used: number): void {
  try {
    window.localStorage.setItem(NOTES_GUEST_USAGE_KEY, JSON.stringify({ day: todayKey(), used }));
  } catch {
    // Storage unavailable - the in-memory count still holds for this session.
  }
}

// THE KEYED PLATE, the citation itself.
//
// Grounded answers are required to open with "Source: <document>, <Page N>".
// Left in the prose it reads as a throwaway first sentence; lifted out it
// becomes the plate's key - the one element that proves the answer came from
// the student's own material rather than from the open web. Only a Source line
// standing in the first few lines is lifted, so a mid-answer mention of the
// word stays where the model put it.
function splitSourceKey(markdown: string): { sourceKey: string | null; body: string } {
  // One line per document first, so a second page never lands in the prose.
  const lines = mergeSourceLines(markdown).split("\n");
  for (let i = 0; i < Math.min(lines.length, 5); i += 1) {
    const line = lines[i]!.trim();
    if (!line) continue;
    // Detailed+ opens with a "# " title, and the model does not always put the
    // source above it as instructed. Step over the title rather than giving up.
    if (/^#{1,6}\s/.test(line)) continue;
    const match = line.match(/^Source:\s*(.+)$/i);
    if (!match) break; // Prose started; there is no key.
    const key = match[1]!.trim();
    // "general" is the no-document case, not a citation - leave it in the prose
    // so the answer still says where it came from without faking a source key.
    if (!key || /^general(\s+knowledge)?$/i.test(key)) break;
    // An answer built from two documents has one merged line per document,
    // stacked; lift them all into the key.
    const keys = [key];
    let end = i + 1;
    while (end < lines.length) {
      const next = lines[end]!.trim().match(/^Source:\s*(.+)$/i);
      if (!next) break;
      keys.push(next[1]!.trim());
      end += 1;
    }
    const rest = [...lines.slice(0, i), ...lines.slice(end)].join("\n");
    // Lifting the line out can leave a triple newline behind it.
    return {
      sourceKey: keys.join(" · "),
      body: rest.replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n"),
    };
  }
  return { sourceKey: null, body: markdown };
}

function normalizeChatMode(value: unknown): ChatMode {
  // Note: the retired "Visuals" mode is no longer in CHAT_MODES, so an old
  // persisted "Visuals" session falls back to Simplified here.
  return (CHAT_MODES as readonly string[]).includes(value as string)
    ? (value as ChatMode)
    : "Simplified";
}

// Like normalizeChatMode but for a stored message's own mode, where "unknown"
// (a row saved before mode was recorded) must stay unknown rather than being
// reported as Simplified.
function knownChatMode(value: unknown): ChatMode | undefined {
  return (CHAT_MODES as readonly string[]).includes(value as string)
    ? (value as ChatMode)
    : undefined;
}

function totalMessageContentLength(messages: DisplayMessage[]): number {
  return messages.reduce((total, message) => total + message.content.length, 0);
}

function remoteMessagesArePrefixOfCached(
  remoteMessages: DisplayMessage[],
  cachedMessages: DisplayMessage[],
): boolean {
  if (remoteMessages.length > cachedMessages.length) return false;

  return remoteMessages.every((remoteMessage, index) => {
    const cachedMessage = cachedMessages[index];
    if (!cachedMessage || remoteMessage.role !== cachedMessage.role) return false;
    return cachedMessage.content.startsWith(remoteMessage.content);
  });
}

function mostCompleteMessages(
  remoteMessages: DisplayMessage[],
  cachedMessages?: DisplayMessage[],
): DisplayMessage[] {
  if (!cachedMessages?.length) return remoteMessages;
  if (!remoteMessages.length) return cachedMessages;
  if (!remoteMessagesArePrefixOfCached(remoteMessages, cachedMessages)) return remoteMessages;

  return totalMessageContentLength(cachedMessages) > totalMessageContentLength(remoteMessages)
    ? cachedMessages
    : remoteMessages;
}

function curriculumPreferenceFromMessage(content: string): string | null {
  const normalized = content.toLowerCase();

  if (
    /\b(no|dont|don't|do not)\b.{0,30}\b(curriculum|syllabus)\b/.test(normalized) ||
    /\b(curriculum|syllabus)\b.{0,30}\b(no|dont|don't|do not|not sure|unknown)\b/.test(
      normalized,
    ) ||
    /\b(use|check|search)\b.{0,18}\bweb\b.{0,30}\b(curriculum|syllabus)\b/.test(normalized) ||
    /\b(i|we)\s+(dont|don't|do not)\s+have\s+(one|it)\b/.test(normalized)
  ) {
    return "No curriculum provided - use web curriculum fallback";
  }

  const explicit = content.match(
    /\b(?:my|our|the)\s+(?:curriculum|syllabus)\s+(?:is|=|:)\s*([^.!?\n]{3,140})/i,
  );

  if (explicit?.[1]) return explicit[1].trim();

  return null;
}

function isWebCurriculumPreference(value?: string | null): boolean {
  if (!value) return false;
  return (
    /\b(no|dont|don't|do not)\b.{0,40}\b(curriculum|syllabus)\b/i.test(value) ||
    /\bweb\b.{0,30}\b(curriculum|syllabus)\b/i.test(value) ||
    /\b(curriculum|syllabus)\b.{0,30}\b(web|fallback|unknown|not sure)\b/i.test(value) ||
    /\b(i|we)\s+(dont|don't|do not)\s+have\s+(one|it)\b/i.test(value)
  );
}

function questionNeedsWebCurriculumGuidance(content: string): boolean {
  return /\b(curriculum|syllabus|study\s*plan|study\s*schedule|learning\s*objectives?|course\s*outline|exam\s*blueprint|key\s*topics?|high\s*yield|what\s+should\s+i\s+study|where\s+should\s+i\s+start)\b/i.test(
    content,
  );
}

function suppressWebCurriculumForSpeed(content: string): string {
  return isWebCurriculumPreference(content)
    ? "Course outline preference: broad exam priorities."
    : content;
}

function looksCasualMessage(content: string): boolean {
  return /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|cool|nice|good|alright)[.!?\s]*$/i.test(
    content.trim(),
  );
}

// Not every message is a "search my textbook" request. Greetings, chit-chat,
// and follow-ups about the previous answer should be handled like a normal
// conversation - the chat history is already in context, so there's no need to
// run a fresh document search. We still search whenever the user explicitly
// points at their material (see explicitlyNeedsLibrary) or hand-picks files.
function looksConversational(content: string, messages: DisplayMessage[]): boolean {
  const text = content.trim();
  if (!text) return true;
  if (looksCasualMessage(text)) return true;

  // If the message clearly references study material, treat it as a search.
  if (explicitlyNeedsLibrary(text)) return false;

  const normalized = text.toLowerCase();
  const hasPriorAnswer = messages.some(
    (m) => m.role === "assistant" && m.content.trim().length > 0,
  );

  // Talking to the assistant itself / small talk / opinions.
  const chitChat =
    /\b(how are you|how'?s it going|who are you|what are you|what can you do|what do you do|your name|good (morning|afternoon|evening)|let'?s (chat|talk)|just (chatting|talking|curious|wondering)|what do you think|in your opinion|do you think|can we (chat|talk))\b/i;
  if (chitChat.test(normalized)) return true;

  // Follow-ups that lean on the previous answer rather than new material.
  const followUp =
    /^(and|but|so|then|also|why|why not|how so|how come|really|continue|go on|keep going|more|tell me more|expand|elaborate|explain (that|it|this)|simpler|simplify|shorter|in short|tl;?dr|summari[sz]e|recap|rephrase|reword|repeat that|say that again|what do you mean|i (don'?t|do not) (get|understand)|can you (explain|clarify|rephrase|simplify|shorten))\b/i;
  if (hasPriorAnswer && followUp.test(normalized)) return true;

  // Short pronoun-led follow-ups ("why is that?", "what about it?") that carry
  // no new subject of their own rely on prior context, not a new search.
  if (
    hasPriorAnswer &&
    text.length <= 48 &&
    /\b(it|that|this|those|these|them|they)\b/i.test(normalized) &&
    queryTerms(text).length <= 2
  ) {
    return true;
  }

  return false;
}

function explicitlyNeedsLibrary(content: string): boolean {
  return (
    /\b(materials?|pdf|file|document|doc|notes?|library|selected|uploaded|book|chapter|page|quote|complete|finish|continue|based on|according to)\b/i.test(
      content,
    ) ||
    /\b(from|in)\s+(my|the|this|selected|uploaded)\s+(materials?|pdf|file|document|doc|notes?|book|chapter|page)\b/i.test(
      content,
    )
  );
}

function studyMaterialMissMessage(scope: "selected" | "library"): string {
  const target = scope === "selected" ? "the selected file(s)" : "your library";
  return `I couldn't find an exact hit in ${target}. Try a more exact phrase, select the specific PDF/page, or ask me to answer from general knowledge.`;
}

// How far the transcript is from the bottom, in pixels. 0 means pinned.
function distanceFromBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

// Inside this much of the bottom counts as "following the conversation". Past
// it, the student has deliberately scrolled up to re-read something and NOTHING
// in this file is allowed to drag them back down. The number is the one the
// streaming guard has always used; it is shared now so every pin path draws the
// line in the same place.
const NEAR_BOTTOM_PX = 120;

// An answer is not finished growing when React commits it. PDF previews mount
// their canvases, images decode, KaTeX re-typesets - each of those grows the
// scroller a frame or three after the pin already ran, which is how the chat
// used to open "nearly" at the bottom. A pin therefore opens a settle window
// and keeps re-pinning for as long as it stays open.
const SETTLE_WINDOW_MS = 1200;
// Restores (tab back to the foreground, bfcache) need a much shorter one: the
// content is already laid out, only the scroll offset has to be reasserted.
const RESTORE_SETTLE_MS = 600;

// A downward drag of this many pixels on the composer dismisses the keyboard.
// Below it, the gesture is a tap or a stray finger and is left alone.
const PULL_DISMISS_PX = 52;
// ...unless it was a flick: fast and clearly downward counts even when short.
const PULL_FLICK_MIN_PX = 22;
const PULL_FLICK_PX_PER_MS = 0.5;

export function ChatPage() {
  const { user, profile: savedProfile, refreshProfile } = useAuth();
  const profile = savedProfile ?? GUEST_PROFILE;
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/chat" }) as ChatSearch;
  const conversationId = search.c;
  const isGuest = !user;
  // Native Android WebView's Samsung-keyboard composing path breaks typing when
  // autocorrect/spellcheck are on, so those stay off there. In the browser we
  // can safely enable them for a normal typing experience.
  const nativeApp = isNativeApp();

  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [loadingConvo, setLoadingConvo] = useState(false);
  const [mode, setMode] = useState<ChatMode>(normalizeChatMode(profile.preferred_mode));
  const [useLibrary, setUseLibrary] = useState(() => Boolean(user));
  const [webSearch, setWebSearch] = useState(false);
  const [sourceMode, setSourceMode] = useState<SourceMode>(() =>
    user ? "My files only" : "General knowledge",
  );
  const interlink = false;
  const [docs, setDocs] = useState<DocumentCtx[]>([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [fileSearch, setFileSearch] = useState("");
  const [libraryNotice, setLibraryNotice] = useState<LibraryNotice>(null);
  const [sessionReady, setSessionReady] = useState(false);
  // The composer is absolutely positioned and its height varies (mode tabs,
  // library row, multi-line input). Track it so the message list can reserve
  // exactly enough space and never hide the end of the last answer.
  const [composerHeight, setComposerHeight] = useState(0);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [hideComposer, setHideComposer] = useState(false);
  const [isInputFocused, setIsInputFocused] = useState(false);
  // Detailed+ answers used today, against NOTES_DAILY_LIMIT.
  const [notesUsedToday, setNotesUsedToday] = useState(0);
  // "Continue in another AI" — briefly flips to a checkmark after copying.
  const [handoffCopied, setHandoffCopied] = useState(false);
  const lastScrollY = useRef(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // The transcript's own box inside the scroller. Watched by a ResizeObserver so
  // late-painting answer content (previews, images, KaTeX) can re-pin the view.
  const transcriptRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // "The next time messages land, JUMP to the bottom instead of animating."
  // Armed on mount and on every conversation switch; consumed once messages
  // actually exist, so a slow fetch still gets the jump rather than the slide.
  const pendingInstantPinRef = useRef(true);
  // Which `messages` identity the load pin already handled, so the arrival
  // effect below does not follow an instant jump with a smooth animation.
  const instantPinnedForRef = useRef<DisplayMessage[] | null>(null);
  // Where the student actually wants to be. Updated only by scrolls that happen
  // at a stable content height - see the tracker effect for why.
  const nearBottomRef = useRef(true);
  // performance.now() deadline for the re-pin window described at SETTLE_WINDOW_MS,
  // and the scroll height the pin that opened it was already accounting for.
  const settleUntilRef = useRef(0);
  const settleHeightRef = useRef(0);
  // `streaming`, readable from a ResizeObserver callback that is not a render.
  const streamingRef = useRef(false);
  // performance.now() deadline during which scroll events are ours, not the
  // student's. The composer's scroll handler ignores those.
  const programmaticScrollUntilRef = useRef(0);
  // In-flight pull-down gesture on the composer, or null.
  const composerPullRef = useRef<{ pointerId: number; y: number; at: number } | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const transcriptBaseRef = useRef("");
  const chatAbortRef = useRef<AbortController | null>(null);
  const activeSendConversationRef = useRef<string | null>(null);
  const restoredOwnerRef = useRef<string | null>(null);
  const latestSessionRef = useRef<PersistedChatSession | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const previousPersistConversationRef = useRef<string | null>(conversationId ?? null);

  const applySourceMode = (nextMode: SourceMode) => {
    setSourceMode(nextMode);
    if (nextMode === "My files only") {
      setUseLibrary(true);
      setWebSearch(false);
    } else if (nextMode === "Files + general") {
      setUseLibrary(true);
      setWebSearch(true);
    } else {
      setUseLibrary(false);
      setWebSearch(true);
      setSelectedDocIds([]);
      setLibraryNotice(null);
    }
  };

  // The personalization nudge used to open here, on top of a blank chat, the
  // first time a student started one. It is gone: a new chat is the greeting
  // and the composer, and nothing else gets to stand in front of that.
  // Personalize is still reachable whenever the student wants it, from the
  // sidebar — the panel component and its storage helpers are untouched.

  useEffect(() => {
    if (typeof window === "undefined") return;
    const speechWindow = window as SpeechWindow;
    setSpeechSupported(
      Boolean(speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition),
    );
  }, []);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    };
  }, []);

  // Load library docs (with folder names)
  useEffect(() => {
    if (!user) {
      setDocsLoaded(false);
      return;
    }

    let active = true;
    setDocsLoaded(false);

    (async () => {
      const { data, error } = await supabase
        .from("documents")
        .select("id, file_name, folder_id, folders(name)")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false });

      if (!active) return;
      if (error) {
        console.warn("load library docs", error);
        toast.error("Couldn't load your study files");
        return;
      }

      setDocs(
        ((data as LibraryDocumentRow[] | null) ?? []).map((d) => ({
          id: d.id,
          file_name: d.file_name,
          folder: d.folders?.name ?? null,
          excerpt: "",
        })),
      );
      setDocsLoaded(true);
    })();

    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user) {
      setSessionReady(false);
      setUseLibrary(false);
      setDocs([]);
      // The chat list is the shell sidebar's now - it clears its own on sign-out.
    }
  }, [user]);

  useEffect(() => {
    if (!docsLoaded) return;
    setSelectedDocIds((current) => current.filter((id) => docs.some((doc) => doc.id === id)));
  }, [docs, docsLoaded]);

  // "Upload, then start chatting": the Library page stages the freshly-uploaded
  // document id. Once the library list has loaded (so the new doc is present
  // and won't be filtered out), attach it as the search context and open a
  // clean conversation focused on that file.
  const pendingDocAppliedRef = useRef(false);
  useEffect(() => {
    if (!user || !docsLoaded || pendingDocAppliedRef.current) return;
    pendingDocAppliedRef.current = true;
    const docId = takePendingChatDoc(user.id);
    if (!docId || !docs.some((doc) => doc.id === docId)) return;
    setUseLibrary(true);
    setSelectedDocIds([docId]);
    setLibraryNotice(null);
    setMessages([]);
    if (conversationId) navigate({ to: "/app/chat", search: {} });
    const attached = docs.find((doc) => doc.id === docId);
    toast(`Attached "${attached?.file_name ?? "your file"}"`, {
      description: "Ask anything about it - answers will cite this file.",
    });
  }, [user, docsLoaded, docs, conversationId, navigate]);

  const selectedDocs = useMemo(
    () => docs.filter((doc) => selectedDocIds.includes(doc.id)),
    [docs, selectedDocIds],
  );

  // The server's own account of what it is doing, rebuilt frame by frame from
  // the chat stream. Empty until the first `medai_progress` frame arrives, and
  // the timeline falls back to its scripted steps for as long as it stays that
  // way - which is the state every request is in until the edge function
  // carrying progress frames is actually deployed.
  const [serverSteps, setServerSteps] = useState<readonly AnswerTimelineStep[]>([]);

  // Memoised rather than mapped inline at the <Message> call site: this is a
  // new array on every render otherwise, and it is passed to every message in
  // the transcript. That is the exact prop shape that silently turns a
  // React.memo into a no-op, so it is stable from the start.
  const selectedDocNames = useMemo(() => selectedDocs.map((doc) => doc.file_name), [selectedDocs]);

  const filteredDocs = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((doc) => `${doc.file_name} ${doc.folder ?? ""}`.toLowerCase().includes(q));
  }, [docs, fileSearch]);

  useEffect(() => {
    if (!useLibrary) setLibraryNotice(null);
  }, [useLibrary]);

  useEffect(() => {
    if (!user) return;
    if (restoredOwnerRef.current === user.id) {
      setSessionReady(true);
      return;
    }

    const session = readChatSession(user.id);
    restoredOwnerRef.current = user.id;
    previousPersistConversationRef.current = conversationId ?? null;

    if (session) {
      latestSessionRef.current = session;
      setInput(session.input);
      setLibraryNotice(session.libraryNotice);
      setMode(session.mode);
      setSelectedDocIds(session.selectedDocIds);
      setUseLibrary(session.useLibrary);
      setWebSearch(session.webSearch);

      if (!conversationId || session.conversationId === conversationId) {
        setMessages(session.messages);
      }

      if (!conversationId && session.conversationId) {
        navigate({
          to: "/app/chat",
          search: { c: session.conversationId },
          replace: true,
        });
      }
    }

    setSessionReady(true);
  }, [conversationId, navigate, user]);

  useEffect(() => {
    if (!user || !sessionReady) return;

    const currentConversationId = conversationId ?? null;
    if (previousPersistConversationRef.current !== currentConversationId) {
      previousPersistConversationRef.current = currentConversationId;
      return;
    }

    const session: PersistedChatSession = {
      version: 1,
      conversationId: currentConversationId,
      input,
      interlink: false,
      libraryNotice,
      messages,
      mode,
      selectedDocIds,
      updatedAt: Date.now(),
      useLibrary,
      webSearch,
    };
    latestSessionRef.current = session;

    if (!persistTimerRef.current) {
      persistTimerRef.current = window.setTimeout(
        () => {
          if (latestSessionRef.current) writeChatSession(user.id, latestSessionRef.current);
          persistTimerRef.current = null;
        },
        streaming ? 500 : 80,
      );
    }
  }, [
    conversationId,
    input,
    interlink,
    libraryNotice,
    messages,
    mode,
    selectedDocIds,
    sessionReady,
    streaming,
    useLibrary,
    user,
    webSearch,
  ]);

  useEffect(() => {
    if (!user) return;

    const saveLatestSession = () => {
      if (latestSessionRef.current) writeChatSession(user.id, latestSessionRef.current);
    };
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") saveLatestSession();
    };

    window.addEventListener("pagehide", saveLatestSession);
    document.addEventListener("visibilitychange", saveWhenHidden);

    return () => {
      saveLatestSession();
      if (persistTimerRef.current) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      window.removeEventListener("pagehide", saveLatestSession);
      document.removeEventListener("visibilitychange", saveWhenHidden);
    };
  }, [user]);

  const fetchDocumentExcerpts = async (
    ids: string[],
    content: string,
    signal?: AbortSignal,
  ): Promise<DocumentCtx[]> => {
    if (!user || ids.length === 0) return [];
    const uniqueIds = [...new Set(ids)];
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    const timeout = window.setTimeout(() => controller.abort(), FALLBACK_DOC_TEXT_TIMEOUT_MS);
    signal?.addEventListener("abort", abortFromCaller, { once: true });

    try {
      if (signal?.aborted) throw new Error(CHAT_CANCELLED);
      const { data, error } = await supabase
        .from("documents")
        .select("id, file_name, extracted_text, folder_id, folders(name)")
        .eq("user_id", user.id)
        .in("id", uniqueIds)
        .abortSignal(controller.signal);

      if (error) {
        console.warn("fallback document text fetch failed", error);
        return [];
      }

      const byId = new Map<string, DocumentCtx>();
      for (const doc of (data as LibraryDocumentTextRow[] | null) ?? []) {
        if (!doc.extracted_text) continue;
        byId.set(doc.id, {
          id: doc.id,
          file_name: doc.file_name,
          folder: doc.folders?.name ?? null,
          excerpt: doc.extracted_text,
        });
      }

      return uniqueIds
        .map((id) => byId.get(id))
        .filter((doc): doc is DocumentCtx => doc !== undefined)
        .map((doc) => ({
          ...doc,
          excerpt: relevantExcerpt(doc, content, messages),
        }));
    } catch (err) {
      if (signal?.aborted) throw new Error(CHAT_CANCELLED);
      console.warn("fallback document text fetch unavailable", err);
      return [];
    } finally {
      signal?.removeEventListener("abort", abortFromCaller);
      window.clearTimeout(timeout);
    }
  };

  // The chat list itself lives in the app shell's sidebar - the app has one
  // chat history, in one place, loaded by one query (see -app-shell.tsx). This
  // page only has to say "something changed", because creating or touching a
  // conversation does not change the pathname the shell watches.
  const notifyConversationsChanged = () => {
    window.dispatchEvent(new Event("gd:conversations-changed"));
  };

  // Load active conversation messages
  useEffect(() => {
    if (!user) return;
    if (!conversationId) {
      if (sessionReady && !latestSessionRef.current?.messages.length) setMessages([]);
      return;
    }
    if (activeSendConversationRef.current === conversationId) return;
    let active = true;
    (async () => {
      setLoadingConvo(true);
      const { data, error } = await supabase
        .from("messages")
        .select("role, content, source_type, model_used, source_refs, mode")
        .eq("conversation_id", conversationId)
        .order("created_at");
      if (!active) return;
      setLoadingConvo(false);
      if (error) {
        toast.error("Couldn't load that chat");
        return;
      }
      const remoteMessages = (data ?? []).map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
        source: (m.source_type as MessageSource | null) ?? undefined,
        model: m.model_used ?? undefined,
        webSources: webSourcesFromJson(m.source_refs),
        mode: knownChatMode(m.mode),
      }));
      const cachedMessages =
        latestSessionRef.current?.conversationId === conversationId
          ? latestSessionRef.current.messages
          : undefined;

      setMessages(mostCompleteMessages(remoteMessages, cachedMessages));
    })();
    return () => {
      active = false;
    };
  }, [conversationId, sessionReady, user]);

  // ── Keeping the transcript pinned to the newest message ────────────────────
  //
  // Three different moments want the view at the bottom and they emphatically
  // do not want the same animation:
  //
  //   * A LOAD - first paint, a conversation switch, coming back to the page -
  //     must jump. Animating from the top of a long transcript is a slide the
  //     student sits and watches before they can read anything, and it is what
  //     "the chat doesn't open at the bottom" was actually describing.
  //   * An ARRIVAL in a conversation already on screen animates, so a new
  //     bubble reads as arriving rather than teleporting.
  //   * STREAMING jumps - see the judder note on the arrival effect.
  //
  // All three stop at the same line: a student who scrolled up to re-read
  // something is never yanked back down.

  // Every jump this component makes goes through here, so that (a) the settle
  // observer and the restore handlers cannot disagree about what "the bottom"
  // means, and (b) the scroll events it causes are marked as ours - otherwise
  // the composer's scroll handler reads a programmatic pin as the student
  // flicking down the page and slides the mobile top bar away on open.
  const jumpToBottom = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    programmaticScrollUntilRef.current = performance.now() + 250;
    el.scrollTop = el.scrollHeight;
    nearBottomRef.current = true;
  }, []);

  // Opens the re-pin window, and records the height the pin that opened it has
  // ALREADY taken into account. Without that second half the window would fire
  // on the very growth that triggered it - the message that just mounted - and
  // a jump would cancel the smooth arrival animation before it drew a frame.
  // Only content that arrives later than the pin gets to move the view.
  const armSettle = useCallback((ms: number = SETTLE_WINDOW_MS) => {
    settleUntilRef.current = performance.now() + ms;
    settleHeightRef.current = scrollerRef.current?.scrollHeight ?? 0;
  }, []);

  useEffect(() => {
    streamingRef.current = streaming;
  }, [streaming]);

  // Arm the jump for anything that replaces the transcript wholesale rather
  // than appending to it. This also runs on mount, which is the path that
  // matters for "changing page and coming back": /app/chat is a lazy route
  // under the shell's <Outlet/>, so navigating away UNMOUNTS this component and
  // navigating back mounts a fresh one whose messages then rehydrate from the
  // persisted session and from Supabase. There is no scroll position to
  // restore on that path - there is a brand new scroller starting at 0.
  useEffect(() => {
    pendingInstantPinRef.current = true;
  }, [conversationId]);

  // The load pin. useLayoutEffect, not useEffect: it has to land in the same
  // frame the messages are painted in, or a long transcript flashes its top
  // before snapping - the flash being a smaller version of the complaint.
  useLayoutEffect(() => {
    if (!pendingInstantPinRef.current) return;
    // Nothing to pin to yet (empty chat, or the fetch has not resolved). Stay
    // armed rather than burning the jump on an empty scroller.
    if (messages.length === 0) return;
    if (!scrollerRef.current) return;
    pendingInstantPinRef.current = false;
    instantPinnedForRef.current = messages;
    jumpToBottom();
    armSettle();
  }, [messages, jumpToBottom, armSettle]);

  // The reveal loop appends a slice every 12ms, so `messages` changes identity
  // ~83x a second while an answer streams. A `behavior: "smooth"` scroll is an
  // easing ANIMATION: asking for it again that often cancels the one in flight
  // and re-eases from wherever it got to, toward a target that has already
  // moved. It never converges, and the transcript judders for the whole
  // response — this is the "glitching" students were reporting.
  //
  // Mid-stream we jump instead, which is what "follow the text" should look
  // like anyway, and only animate for the discrete arrival of a message.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (streaming) {
      // Never yank back a student who scrolled up to re-read something.
      if (distanceFromBottom(el) > NEAR_BOTTOM_PX) return;
      jumpToBottom();
      return;
    }
    // The load pin above already put this exact commit at the bottom, on
    // purpose and without an animation. Do not animate it a second time.
    if (instantPinnedForRef.current === messages) return;
    programmaticScrollUntilRef.current = performance.now() + 700;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    nearBottomRef.current = true;
    // The answer that just finished streaming is still growing: this is where
    // its PDF preview mounts and its KaTeX re-typesets. The settle window below
    // corrects the last few hundred pixels once that lands.
    armSettle();
  }, [messages, streaming, jumpToBottom, armSettle]);

  // Remembering where the student actually is. This is deliberately a separate
  // listener from the composer's handler further down: that one re-registers
  // whenever focus changes and owns its own baseline bookkeeping, and the two
  // must not become entangled.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    // Content growing or shrinking under the scroller moves scrollTop without
    // the student touching anything, and arrives here as an ordinary scroll
    // event with a large delta. Reading "they are 800px from the bottom" out of
    // that would be reading the preview that just mounted, not the reader. Only
    // a scroll at a STABLE content height says anything about intent.
    let lastScrollHeight = el.scrollHeight;
    const track = () => {
      const height = el.scrollHeight;
      if (height !== lastScrollHeight) {
        lastScrollHeight = height;
        return;
      }
      nearBottomRef.current = distanceFromBottom(el) <= NEAR_BOTTOM_PX;
    };
    track();
    el.addEventListener("scroll", track, { passive: true });
    return () => el.removeEventListener("scroll", track);
  }, []);

  // The settle window (see SETTLE_WINDOW_MS). Same ResizeObserver shape as the
  // composer-height effect below, pointed at the transcript instead: while a
  // window is open, anything that changes the transcript's height re-pins.
  // nearBottomRef is the guard rather than a fresh distance measurement,
  // because the growth being reacted to is itself what pushed the bottom away -
  // measuring after it would read every late-loading image as "they scrolled up".
  useEffect(() => {
    const content = transcriptRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const el = scrollerRef.current;
      if (!el) return;
      if (performance.now() > settleUntilRef.current) return;
      // Streaming does its own following, against a LIVE distance measurement.
      // Leaving this out of it matters: while text is being appended the height
      // never holds still, so the tracker below cannot tell a real scroll from
      // the growth and nearBottomRef stays frozen at whatever it last was - a
      // guard this observer must not lean on mid-answer.
      if (streamingRef.current) return;
      if (el.scrollHeight === settleHeightRef.current) return;
      if (!nearBottomRef.current) return;
      settleHeightRef.current = el.scrollHeight;
      jumpToBottom();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [jumpToBottom]);

  // Coming back to the website. A tab returning from the background and a page
  // restored from the bfcache (mobile Safari and Chrome both do this on Back)
  // arrive with the scroll offset they left with, and neither remounts the
  // route nor changes `messages` - so none of the pins above fire.
  //
  // This one re-pins only for a student who WAS at the bottom when they left.
  // Always re-pinning would mean someone who backgrounded the app half-way up
  // an answer - the single most common way to leave, because they went to look
  // something up - loses their place on the way back, which is a worse bug than
  // the one being fixed. A genuinely fresh conversation load does not depend on
  // this path at all: it is covered by the load pin, which always jumps.
  useEffect(() => {
    const repin = () => {
      if (!scrollerRef.current) return;
      if (!nearBottomRef.current) return;
      jumpToBottom();
      // Some browsers reassert the saved offset after the event, so claim the
      // next frame too, then let the settle window mop up any relayout.
      requestAnimationFrame(() => jumpToBottom());
      armSettle(RESTORE_SETTLE_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") repin();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", repin);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", repin);
    };
  }, [jumpToBottom, armSettle]);

  // Keep the message list's bottom padding in sync with the composer's actual
  // height (it grows with the mode tabs, library row, and multi-line input).
  useEffect(() => {
    const node = composerRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setComposerHeight(node.getBoundingClientRect().height);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    // Content growing or shrinking under the scroller moves scrollTop on its own
    // — a PDF preview mounting inside an answer, its pages painting in, an image
    // loading. Those arrive here as ordinary scroll events with a big delta, and
    // would slide the top bar away as if the student had scrolled. Only a scroll
    // that happens at a STABLE content height is a real one; anything else just
    // resyncs the baseline and is ignored.
    let lastScrollHeight = scroller.scrollHeight;

    const handleScroll = () => {
      // Typing is not scrolling: while the field has focus the chrome stays put.
      if (isInputFocused) return;
      const currentScrollY = scroller.scrollTop;
      const diff = currentScrollY - lastScrollY.current;

      const currentScrollHeight = scroller.scrollHeight;
      if (currentScrollHeight !== lastScrollHeight) {
        lastScrollHeight = currentScrollHeight;
        lastScrollY.current = currentScrollY;
        return;
      }

      // A pin this component performed is not the student flicking down the
      // page. Without this, opening a conversation - which now always jumps to
      // the bottom - would read as one long downward scroll and take the mobile
      // top bar with it, so the chat would open with its own header missing.
      if (performance.now() <= programmaticScrollUntilRef.current) {
        lastScrollY.current = currentScrollY;
        return;
      }

      // scroll threshold
      if (Math.abs(diff) < 20) return;

      // Scrolling used to slide the COMPOSER away too. That is the automatic
      // drop the owner asked to have taken back out: a student reading back
      // through an answer had the input - and on Android the soft keyboard with
      // it - leave the screen without asking, and the only way to get it back
      // was to scroll the other way. The composer now only ever leaves on a
      // deliberate pull-down (see onComposerPointerDown), and scrolling may
      // only ever bring it BACK. The top bar, which is chrome rather than the
      // thing being typed into, still hides on the way down.
      if (diff > 0 && currentScrollY > 150) {
        window.dispatchEvent(new CustomEvent("gd:chat-scroll", { detail: { hide: true } }));
      } else {
        setHideComposer(false);
        window.dispatchEvent(new CustomEvent("gd:chat-scroll", { detail: { hide: false } }));
      }
      lastScrollY.current = currentScrollY;
    };

    scroller.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", handleScroll);
    };
  }, [isInputFocused]);

  useEffect(() => {
    if (streaming) {
      setHideComposer(false);
      window.dispatchEvent(new CustomEvent("gd:chat-scroll", { detail: { hide: false } }));
    }
  }, [streaming]);

  useEffect(() => {
    setHideComposer(false);
    window.dispatchEvent(new CustomEvent("gd:chat-scroll", { detail: { hide: false } }));
  }, [conversationId]);

  // ── Pull the composer (and the soft keyboard) down by hand ─────────────────
  //
  // Nothing in this page dismisses the keyboard on its own any more. It stays up
  // between messages, it stays up while the transcript scrolls, and the only
  // thing that puts it away is this: a deliberate downward drag on the composer.
  //
  // The gesture deliberately does NOT start inside the text field. A drag there
  // is the student selecting their own draft or scrolling a long one, and
  // stealing it would break both. It starts on the bar around the field and on
  // the grab handle above it, which is what the handle is for.
  const dismissKeyboard = () => {
    const field = textareaRef.current;
    if (field) field.blur();
    setHideComposer(true);
  };

  const revealComposer = () => {
    setHideComposer(false);
    window.dispatchEvent(new CustomEvent("gd:chat-scroll", { detail: { hide: false } }));
  };

  // Stops a composer button from stealing focus out of the text field when it is
  // pressed. See the note on the Send button for the bug this fixes; mousedown
  // (not pointerdown) because cancelling it is the one form of this that every
  // engine agrees still delivers the click.
  const keepFocus = (e: ReactMouseEvent) => {
    e.preventDefault();
  };

  const onComposerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Mouse users already have Esc, click-away and a keyboard that is not in
    // the way; a mouse-drag threshold on the composer would only ever fire by
    // accident while they select text on the bar.
    if (e.pointerType === "mouse") return;
    const target = e.target as HTMLElement | null;
    // The handle is the one control the gesture is allowed to start on - it is
    // the control FOR the gesture. Everything else interactive keeps its taps.
    if (!target?.closest("[data-composer-handle]")) {
      if (target?.closest("textarea, input, button, a, [role='button']")) return;
    }
    composerPullRef.current = { pointerId: e.pointerId, y: e.clientY, at: e.timeStamp };
  };

  const onComposerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pull = composerPullRef.current;
    if (!pull || pull.pointerId !== e.pointerId) return;
    const dy = e.clientY - pull.y;
    // Upward on the handle is the way back, and it is the only reason a hidden
    // composer can be reached at all - the hidden transform below leaves the
    // handle on screen precisely so this has something to grab.
    if (dy < 0) {
      if (hideComposer && dy <= -PULL_FLICK_MIN_PX) {
        composerPullRef.current = null;
        revealComposer();
      }
      return;
    }
    const elapsed = Math.max(1, e.timeStamp - pull.at);
    const flicked = dy >= PULL_FLICK_MIN_PX && dy / elapsed >= PULL_FLICK_PX_PER_MS;
    if (dy < PULL_DISMISS_PX && !flicked) return;
    composerPullRef.current = null;
    dismissKeyboard();
  };

  const onComposerPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (composerPullRef.current?.pointerId === e.pointerId) composerPullRef.current = null;
  };

  useEffect(() => {
    return () => chatAbortRef.current?.abort();
  }, []);

  const cancelResponse = () => {
    const controller = chatAbortRef.current;
    if (!controller || controller.signal.aborted) return;
    controller.abort();
  };

  // How many Detailed+ answers this student has already had today. Counted from
  // their own saved messages so the cap follows the account across devices.
  useEffect(() => {
    if (!user) {
      setNotesUsedToday(readGuestNotesUsage());
      return;
    }
    let active = true;
    (async () => {
      const { count, error } = await supabase
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id)
        .eq("role", "assistant")
        .eq("mode", "Detailed+")
        .gte("created_at", startOfTodayIso());
      if (!active) return;
      // On error, leave the count at 0 rather than locking someone out over a
      // failed query.
      if (error) {
        console.warn("notes quota lookup", error);
        return;
      }
      setNotesUsedToday(count ?? 0);
    })();
    return () => {
      active = false;
    };
  }, [user]);

  const notesLeftToday = Math.max(0, NOTES_DAILY_LIMIT - notesUsedToday);

  // Switching into Detailed+ is blocked once the day's allowance is gone.
  const applyMode = (next: ChatMode) => {
    if (next === "Detailed+" && notesLeftToday === 0) {
      toast("Detailed+ used up for today", {
        description: `You get ${NOTES_DAILY_LIMIT} sets of full notes a day. It resets at midnight — Detailed still gives you the depth without the notes format.`,
      });
      return;
    }
    setMode(next);
  };

  // Gates the "Explain recent response" handoff option — it needs a finished
  // answer to point at.
  const hasAssistantAnswer = messages.some(
    (m) => m.role === "assistant" && m.content.trim().length > 0,
  );

  // A blank chat: the greeting + composer become one vertically centred group
  // instead of an empty scroller with the composer pinned to the bottom. While
  // a conversation is still loading the normal layout stays put, so the
  // composer doesn't jump up and back down.
  const emptyChat = messages.length === 0 && !loadingConvo;

  // Progression, read from the same localStorage the shell reads and refreshed
  // off the same event so the two can never disagree.
  //
  // There is no longer a permanent rank/streak row on this screen. It was a
  // scoreboard sitting on top of the one surface in the app that was actually
  // calm, and for a student two days into a streak it mostly said "you are
  // nowhere". All that survives is the opening moment below: it runs for about
  // four seconds on a blank chat, once a day, and then the screen is just the
  // greeting and the composer. These stats exist only to feed it.
  const [progressStats, setProgressStats] = useState<GamificationStats>(emptyGamificationStats);
  useEffect(() => {
    if (!user) {
      setProgressStats(emptyGamificationStats());
      return;
    }
    setProgressStats(loadGamificationStats(user.id));
    const onChange = () => setProgressStats(loadGamificationStats(user.id));
    window.addEventListener("gd:gamification", onChange);
    return () => window.removeEventListener("gd:gamification", onChange);
  }, [user]);

  // Self-gating (see src/components/streak-opening.tsx): the shell no longer
  // mounts this, so the once-per-day-per-device gate lives inside the hook. It
  // is only offered on a blank chat, so it can never appear over a conversation
  // the student came back to read.
  const streakMoment = useStreakOpening(progressStats.currentStreak, emptyChat && Boolean(user));

  // Build a self-contained prompt from this conversation and copy it, so the
  // student can paste it into any other AI and keep going without starting over.
  // "history" carries the whole thread; "explain" carries only the latest answer
  // with an ask to unpack it.
  const copyHandoffPrompt = async (kind: HandoffKind) => {
    const prompt =
      kind === "history"
        ? buildContinuationPrompt(messages, profile)
        : buildExplainLastAnswerPrompt(messages, profile);
    if (!prompt) {
      toast(kind === "history" ? "Nothing to carry over yet" : "No answer to explain yet", {
        description:
          kind === "history"
            ? "Ask something first, then you can continue it in another AI."
            : "Wait for an answer, then you can have another AI break it down.",
      });
      return;
    }
    try {
      await copyTextToClipboard(prompt);
      setHandoffCopied(true);
      window.setTimeout(() => setHandoffCopied(false), 2200);
      toast.success(kind === "history" ? "Chat history copied" : "Explainer prompt copied", {
        description:
          kind === "history"
            ? "Paste it into ChatGPT, Gemini, or any AI to pick up where you left off."
            : "Paste it into ChatGPT, Gemini, or any AI to have the last answer broken down.",
      });
    } catch {
      toast.error("Couldn't copy — try again.");
    }
  };

  const toggleVoiceInput = () => {
    if (!speechSupported || typeof window === "undefined") return;

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const speechWindow = window as SpeechWindow;
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      toast.error("Voice input is not supported in this browser.");
      return;
    }

    const recognition = new Recognition();
    transcriptBaseRef.current = input.trim();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognition.onstart = () => setListening(true);
    recognition.onend = () => setListening(false);
    recognition.onerror = (event) => {
      setListening(false);
      toast.error(
        event.error === "not-allowed"
          ? "Microphone access was blocked. Allow the microphone and try again."
          : "Voice input stopped. Try again.",
      );
    };
    recognition.onresult = (event) => {
      let finalTranscript = "";
      let interimTranscript = "";

      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) finalTranscript += transcript;
        else interimTranscript += transcript;
      }

      const spoken = `${finalTranscript} ${interimTranscript}`.trim();
      const base = transcriptBaseRef.current;
      setInput([base, spoken].filter(Boolean).join(" ").trimStart());
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setListening(false);
    }
  };

  const ensureConversation = async (firstUserContent: string): Promise<string | null> => {
    if (!user) return "guest";
    if (conversationId) return conversationId;
    const title = firstUserContent.slice(0, 60).trim() || "New conversation";
    const { data, error } = await supabase
      .from("conversations")
      .insert({ user_id: user.id, title })
      .select("id")
      .single();
    if (error) {
      toast.error(error.message);
      return null;
    }
    activeSendConversationRef.current = data.id;
    navigate({
      to: "/app/chat",
      search: { c: data.id },
      replace: true,
    });
    notifyConversationsChanged();
    return data.id;
  };

  const buildContextDocs = async (
    content: string,
    manuallySelected: boolean,
    signal?: AbortSignal,
  ): Promise<ContextDocsResult> => {
    if (!useLibrary || docs.length === 0) {
      return { docs: [], noLibraryMatch: false, noMatchScope: null };
    }

    // Only search the library when the message actually calls for study
    // material. Greetings, small talk, and follow-ups about the previous answer
    // are handled conversationally (the chat history is already in context).
    if (!manuallySelected && looksConversational(content, messages)) {
      return { docs: [], noLibraryMatch: false, noMatchScope: null };
    }

    const documentIds = manuallySelected ? selectedDocs.map((doc) => doc.id) : null;
    const recentChat = messages
      .slice(-6)
      .map((m) => m.content)
      .join(" ");
    const terms = queryTerms(`${content} ${recentChat}`);

    // Embed the question so retrieval ranks by meaning, not just shared words.
    // Returns null if the embedding service is down - the hybrid RPC then falls
    // back to keyword-only ranking, so search still works.
    const queryEmbedding = await embedQuery(content);

    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    const timeout = window.setTimeout(() => controller.abort(), CHUNK_SEARCH_TIMEOUT_MS);
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    try {
      if (signal?.aborted) throw new Error(CHAT_CANCELLED);
      // Search the student's own files and, in smart mode, the whole shared
      // library (built-in textbooks), then merge both. When the student
      // manually selected specific files we respect that and skip the library.
      //
      // The library search used to be scoped to the student's discipline, back
      // when the product was medicine-and-law only. It is free for all now, so
      // every student reaches every shared book: a nursing student is welcome
      // to the pharmacology text. The RPC keeps its match_discipline argument
      // (the database signature is unchanged) and we simply always pass null.
      const [ownRes, libRes] = await Promise.all([
        supabase
          .rpc("search_document_chunks_hybrid", {
            query_terms: terms,
            query_embedding: queryEmbedding,
            match_document_ids: documentIds,
            // Wider first-pass net so the right material reaches the AI up front.
            match_count: manuallySelected ? 30 : 24,
          })
          .abortSignal(controller.signal),
        manuallySelected
          ? Promise.resolve({ data: null, error: null })
          : supabase
              .rpc("search_library_chunks_hybrid", {
                query_terms: terms,
                query_embedding: queryEmbedding,
                match_discipline: null,
                match_count: 12,
              })
              .abortSignal(controller.signal),
      ]);

      if (ownRes.error) {
        console.warn("chunk search failed; falling back to document preview", ownRes.error);
      }
      const ownDocs =
        ownRes.data && ownRes.data.length > 0
          ? docsFromChunkRows(ownRes.data as ChunkSearchRow[])
          : [];
      const libraryDocs =
        libRes.data && libRes.data.length > 0
          ? docsFromLibraryRows(libRes.data as LibraryChunkRow[])
          : [];
      const merged = [...ownDocs, ...libraryDocs];
      if (merged.length > 0) {
        return { docs: merged, noLibraryMatch: false, noMatchScope: null };
      }
    } catch (err) {
      if (signal?.aborted) throw new Error(CHAT_CANCELLED);
      console.warn("chunk search unavailable; falling back to document preview", err);
    } finally {
      signal?.removeEventListener("abort", abortFromCaller);
      window.clearTimeout(timeout);
    }

    const fallbackDocs = manuallySelected ? selectedDocs : pickSmartDocs(docs, content, messages);
    const fallbackWithText = await fetchDocumentExcerpts(
      fallbackDocs.map((doc) => doc.id),
      content,
      signal,
    );

    if (
      fallbackWithText.length === 0 &&
      !looksCasualMessage(content) &&
      (explicitlyNeedsLibrary(content) || manuallySelected)
    ) {
      return {
        docs: [],
        noLibraryMatch: true,
        noMatchScope: manuallySelected ? "selected" : "library",
      };
    }

    return {
      docs: fallbackWithText,
      noLibraryMatch: false,
      noMatchScope: null,
    };
  };

  const send = async (
    text?: string,
    opts?: { baseMessages?: DisplayMessage[]; priorVersions?: AnswerVersion[] },
  ) => {
    const content = (text ?? input).trim();
    if (!content || streaming) return;

    // The selector can still be sitting on Detailed+ from a restored session
    // after the allowance is gone, so the cap is enforced here too - this is the
    // one path every answer goes through. Falls back to Detailed rather than
    // refusing to answer.
    const overNotesLimit = mode === "Detailed+" && notesLeftToday === 0;
    const sendMode: ChatMode = overNotesLimit ? "Detailed" : mode;
    if (overNotesLimit) {
      setMode("Detailed");
      toast("Detailed+ used up for today", {
        description: `You get ${NOTES_DAILY_LIMIT} sets of full notes a day. Answering in Detailed instead - it resets at midnight.`,
      });
    }
    // Edit-and-rerun passes an explicitly truncated history (everything before
    // the edited message) rather than relying on `messages` state having
    // already been updated synchronously, plus the answer versions carried
    // forward from before the edit.
    const baseMessages = opts?.baseMessages ?? messages;
    const priorVersions = opts?.priorVersions ?? [];
    // The fallback the assistant bubble reverts to if this rerun fails/cancels
    // before producing any new content - the last-known-good prior answer,
    // instead of just vanishing.
    const fallbackAssistantMessage: DisplayMessage | null =
      priorVersions.length > 0
        ? {
            role: "assistant",
            content: priorVersions[priorVersions.length - 1].content,
            source: priorVersions[priorVersions.length - 1].source,
            model: priorVersions[priorVersions.length - 1].model,
            webSources: priorVersions[priorVersions.length - 1].webSources,
            versions: priorVersions,
            activeVersion: priorVersions.length - 1,
          }
        : null;
    const restorePriorOrDrop = () => {
      setMessages((prev) => {
        if (!fallbackAssistantMessage) return prev.slice(0, -1);
        const copy = [...prev];
        if (copy.length > 0 && copy[copy.length - 1]?.role === "assistant") {
          copy[copy.length - 1] = fallbackAssistantMessage;
          return copy;
        }
        return [...prev, fallbackAssistantMessage];
      });
    };
    const requestStartedAt = performance.now();
    const logTiming = (label: string, extra: Record<string, unknown> = {}) => {
      console.info(`[G&D timing] ${label}`, {
        ms: Math.round(performance.now() - requestStartedAt),
        ...extra,
      });
    };
    setInput("");

    const curriculumPreference = curriculumPreferenceFromMessage(content);
    const shouldFetchWebCurriculum =
      questionNeedsWebCurriculumGuidance(content) ||
      isWebCurriculumPreference(curriculumPreference);
    const profileForRequest = {
      ...profile,
      curriculum: curriculumPreference ?? profile.curriculum,
    };

    if (!shouldFetchWebCurriculum && isWebCurriculumPreference(profileForRequest.curriculum)) {
      profileForRequest.curriculum =
        "Use broad course-level exam priorities as the reference frame.";
    }

    if (user && savedProfile && curriculumPreference) {
      supabase
        .from("user_profiles")
        .update({ curriculum: curriculumPreference })
        .eq("id", savedProfile.id)
        .then(async ({ error }) => {
          if (error) console.warn("save curriculum preference", error);
          else await refreshProfile();
        });
    }

    const next: DisplayMessage[] = [...baseMessages, { role: "user", content }];
    setMessages([
      ...next,
      {
        role: "assistant",
        content: "",
        mode: sendMode,
        ...(priorVersions.length > 0
          ? { versions: priorVersions, activeVersion: priorVersions.length }
          : {}),
      },
    ]);
    setStreaming(true);
    const requestController = new AbortController();
    chatAbortRef.current = requestController;

    const cid = await ensureConversation(content);
    if (!cid || requestController.signal.aborted) {
      if (requestController.signal.aborted) logTiming("response cancelled");
      setMessages(fallbackAssistantMessage ? [...next, fallbackAssistantMessage] : next);
      setStreaming(false);
      if (chatAbortRef.current === requestController) chatAbortRef.current = null;
      return;
    }
    activeSendConversationRef.current = cid;
    logTiming("conversation ready", { conversationId: cid });

    const requestMessages = shouldFetchWebCurriculum
      ? next
      : next.map((message) => ({
          ...message,
          content: suppressWebCurriculumForSpeed(message.content),
        }));

    const manuallySelected = selectedDocs.length > 0;
    let contextResult: ContextDocsResult;
    try {
      contextResult = webSearch
        ? { docs: [], noLibraryMatch: false, noMatchScope: null }
        : await buildContextDocs(content, manuallySelected, requestController.signal);
    } catch (err) {
      if (requestController.signal.aborted || (err as Error).message === CHAT_CANCELLED) {
        logTiming("response cancelled");
      } else {
        console.error("prepare library context", err);
        toast.error("Couldn't prepare your library context");
      }
      restorePriorOrDrop();
      setStreaming(false);
      if (chatAbortRef.current === requestController) chatAbortRef.current = null;
      return;
    }

    if (requestController.signal.aborted) {
      logTiming("response cancelled");
      restorePriorOrDrop();
      setStreaming(false);
      if (chatAbortRef.current === requestController) chatAbortRef.current = null;
      return;
    }

    const documentsForRequest = contextResult.docs;
    logTiming("library context ready", {
      docs: documentsForRequest.length,
      manuallySelected,
      noLibraryMatch: contextResult.noLibraryMatch,
    });
    const pendingLibraryNotice =
      documentsForRequest.length > 0
        ? {
            mode: manuallySelected ? ("selected" as const) : ("smart" as const),
            names: documentsForRequest.map((doc) => doc.file_name),
          }
        : null;

    setLibraryNotice(null);

    if (user) {
      supabase
        .from("messages")
        .insert({
          conversation_id: cid,
          user_id: user.id,
          role: "user",
          content,
          mode: sendMode,
        })
        .then(({ error }) => {
          if (error) console.error("save user msg", error);
        });
    }

    if (contextResult.noLibraryMatch && contextResult.noMatchScope) {
      const noMatchText = studyMaterialMissMessage(contextResult.noMatchScope);
      const noMatchVersions: AnswerVersion[] =
        priorVersions.length > 0
          ? [
              ...priorVersions,
              {
                content: noMatchText,
                userContent: content,
                source: "library",
                model: "library-search",
              },
            ]
          : [];
      setMessages([
        ...next,
        {
          role: "assistant",
          content: noMatchText,
          source: "library",
          model: "library-search",
          ...(noMatchVersions.length > 0
            ? { versions: noMatchVersions, activeVersion: noMatchVersions.length - 1 }
            : {}),
        },
      ]);
      setStreaming(false);
      if (chatAbortRef.current === requestController) chatAbortRef.current = null;
      if (user) {
        supabase
          .from("messages")
          .insert({
            conversation_id: cid,
            user_id: user.id,
            role: "assistant",
            content: noMatchText,
            model_used: "library-search",
            source_type: "library",
            mode: sendMode,
          })
          .then(({ error }) => {
            if (error) console.error("save assistant miss", error);
          });
        supabase
          .from("conversations")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", cid)
          .then(({ error }) => {
            if (error) console.error("update conversation after miss", error);
            else notifyConversationsChanged();
          });
      }
      return;
    }

    let assistant = "";
    let visibleAssistant = "";
    let metaSource: MessageSource = "general";
    let metaModel = "";
    let webSources: WebSource[] = [];
    let firstDeltaSeen = false;
    let cancelled = false;
    let revealTimer: number | null = null;

    const setAssistantMessage = (contentToShow: string) => {
      setMessages((prev) => {
        const copy = [...prev];
        const assistantMessage: DisplayMessage = {
          role: "assistant",
          content: contentToShow,
          source: metaSource,
          model: metaModel,
          webSources,
          // Remembered per answer so the PDF offer keeps showing on a Detailed+
          // answer even after the student switches the selector to another mode.
          mode: sendMode,
          // The freshly-generated version isn't appended to `versions` until
          // it finishes (see onDone) - until then this just carries the prior
          // versions along so the nav row's data stays intact mid-stream.
          ...(priorVersions.length > 0
            ? { versions: priorVersions, activeVersion: priorVersions.length }
            : {}),
        };
        if (copy.length === 0 || copy[copy.length - 1]?.role !== "assistant") {
          copy.push(assistantMessage);
        } else {
          copy[copy.length - 1] = assistantMessage;
        }
        return copy;
      });
    };

    const stopReveal = () => {
      if (!revealTimer) return;
      window.clearInterval(revealTimer);
      revealTimer = null;
    };

    const startReveal = () => {
      if (revealTimer) return;
      revealTimer = window.setInterval(() => {
        const remaining = assistant.length - visibleAssistant.length;

        if (remaining > 0) {
          const step = remaining > 500 ? 30 : remaining > 180 ? 18 : remaining > 70 ? 10 : 6;
          visibleAssistant = assistant.slice(0, visibleAssistant.length + step);
          setAssistantMessage(visibleAssistant);
          return;
        }

        stopReveal();
      }, 12);
    };

    const finishCancelled = () => {
      if (cancelled) return;
      cancelled = true;
      stopReveal();
      logTiming("response cancelled", { chars: assistant.length });
      if (assistant) {
        setAssistantMessage(visibleAssistant || assistant);
      } else {
        restorePriorOrDrop();
      }
    };

    try {
      // Clear the previous answer's account of itself. Without this the new
      // timeline opens showing the last request's finished rows, which is a
      // worse lie than showing nothing.
      setServerSteps([]);
      logTiming("ai request starting", {
        webSearch,
        documentMode:
          documentsForRequest.length === 0 ? "none" : manuallySelected ? "selected" : "smart",
      });
      await streamChat({
        messages: requestMessages,
        profile: profileForRequest,
        mode: sendMode,
        documents: documentsForRequest.length > 0 ? documentsForRequest : undefined,
        documentMode:
          documentsForRequest.length === 0 ? "none" : manuallySelected ? "selected" : "smart",
        forceWebSearch: webSearch,
        interlink: false,
        signal: requestController.signal,
        onMeta: (m) => {
          metaModel = m.model;
          metaSource = (m.source as MessageSource) || "general";
          logTiming("ai response headers", m);
          if (pendingLibraryNotice && metaSource !== "general") {
            setLibraryNotice(pendingLibraryNotice);
            if (pendingLibraryNotice.mode === "smart") {
              toast("Pinpoint search picked files", {
                description: pendingLibraryNotice.names.slice(0, 2).join(", "),
              });
            }
          } else {
            setLibraryNotice(null);
          }
        },
        onDelta: (chunk) => {
          if (!firstDeltaSeen) {
            firstDeltaSeen = true;
            logTiming("first ai token", { model: metaModel, source: metaSource });
          }
          assistant += chunk;
          startReveal();
        },
        onProgress: (event) => {
          // applyAnswerProgress returns the SAME array reference when a frame
          // changes nothing, so a duplicate or replayed frame cannot re-render
          // the transcript. Frames arrive a handful of times per request, not
          // per token, so this is nowhere near the reveal loop's rate.
          setServerSteps((prev) => applyAnswerProgress(prev, event));
        },
        onSources: (sources) => {
          webSources = sources;
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            copy[copy.length - 1] = {
              ...last,
              webSources,
            };
            return copy;
          });
        },
        onError: (err) => {
          logTiming("ai error", { error: err });
          stopReveal();
          toast.error(err);
          restorePriorOrDrop();
        },
        onCancel: finishCancelled,
        onDone: async () => {
          if (cancelled || requestController.signal.aborted) return;
          stopReveal();
          // A quote has to be the file's own words. Anything the model
          // paraphrased inside quote marks is removed before it is saved.
          if (documentsForRequest.length > 0) {
            const checked = keepVerifiedQuotes(
              assistant,
              documentsForRequest.map((doc) => doc.excerpt),
            );
            if (checked.dropped > 0) {
              logTiming("unverified quotes removed", {
                kept: checked.kept,
                dropped: checked.dropped,
              });
            }
            assistant = checked.markdown;
          }
          visibleAssistant = assistant;
          setAssistantMessage(assistant);
          if (priorVersions.length > 0) {
            // Finalize versioning: the just-finished answer becomes the newest
            // entry, appended after the versions carried over from the edit.
            const finalVersions: AnswerVersion[] = [
              ...priorVersions,
              {
                content: assistant,
                userContent: content,
                source: metaSource,
                model: metaModel,
                webSources,
              },
            ];
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last?.role === "assistant") {
                copy[copy.length - 1] = {
                  ...last,
                  versions: finalVersions,
                  activeVersion: finalVersions.length - 1,
                };
              }
              return copy;
            });
          }
          logTiming("ai stream done", { chars: assistant.length });
          // Only a delivered answer spends the allowance - a failed or cancelled
          // request costs the student nothing.
          if (assistant && sendMode === "Detailed+") {
            setNotesUsedToday((used) => {
              const next = used + 1;
              if (!user) writeGuestNotesUsage(next);
              return next;
            });
          }
          if (assistant && user) {
            await supabase.from("messages").insert({
              conversation_id: cid,
              user_id: user.id,
              role: "assistant",
              content: assistant,
              model_used: metaModel || null,
              source_type: metaSource,
              source_refs: webSources.length > 0 ? webSources : null,
              mode: sendMode,
            });
            await supabase
              .from("conversations")
              .update({ updated_at: new Date().toISOString() })
              .eq("id", cid);
            notifyConversationsChanged();
          }
          if (user && savedProfile && content.length < 300) {
            const recent = [content, ...(savedProfile.recent_topics || [])].slice(0, 20);
            supabase
              .from("user_profiles")
              .update({ recent_topics: recent })
              .eq("id", savedProfile.id)
              .then();
          }
        },
      });
    } finally {
      stopReveal();
      setStreaming(false);
      if (chatAbortRef.current === requestController) chatAbortRef.current = null;
      if (activeSendConversationRef.current === cid) activeSendConversationRef.current = null;
    }
  };

  const newChat = () => {
    // Already on an empty chat: there is nothing to reset, but the tap must
    // still visibly respond. Google Play rejected a build because "+" did
    // nothing here (Broken Functionality: unresponsive UI elements).
    // Android app only; the website keeps its existing behaviour.
    if (isNativeApp() && messages.length === 0 && !streaming) {
      setInput("");
      textareaRef.current?.focus();
      toast("You're already in a new chat", { description: "Type your question below." });
      return;
    }
    chatAbortRef.current?.abort();
    activeSendConversationRef.current = null;
    const emptySession: PersistedChatSession = {
      version: 1,
      conversationId: null,
      input: "",
      interlink: false,
      libraryNotice: null,
      messages: [],
      mode,
      selectedDocIds,
      updatedAt: Date.now(),
      useLibrary,
      webSearch,
    };
    latestSessionRef.current = emptySession;
    if (persistTimerRef.current) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    if (user) writeChatSession(user.id, emptySession);
    navigate({ to: "/app/chat", search: {} });
    setInput("");
    setLibraryNotice(null);
    setMessages([]);
  };

  // `newChat` is rebuilt every render, which is why this listener used to carry
  // no dependency array — the only way to keep the handler current. That also
  // meant an add+remove pair on window ~83x a second while an answer streams.
  // The ref holds the latest closure instead, so the listener is registered
  // once and still calls today's newChat.
  const newChatRef = useRef(newChat);
  newChatRef.current = newChat;
  useEffect(() => {
    const handleNewChat = () => newChatRef.current();
    window.addEventListener("gd:new-chat", handleNewChat);
    return () => window.removeEventListener("gd:new-chat", handleNewChat);
  }, []);

  // ChatGPT-style edit: rewrite a sent question and rerun its answer. The old
  // answer (and its question) is kept as a browsable version rather than
  // being thrown away.
  const editUserMessage = (messageIndex: number, newText: string) => {
    if (streaming) return;
    const trimmed = newText.trim();
    const target = messages[messageIndex];
    if (!trimmed || target?.role !== "user") return;

    const truncated = messages.slice(0, messageIndex);
    const oldAssistant = messages[messageIndex + 1];
    let priorVersions: AnswerVersion[] = [];
    if (oldAssistant?.role === "assistant") {
      priorVersions =
        oldAssistant.versions && oldAssistant.versions.length > 0
          ? oldAssistant.versions
          : [
              {
                content: oldAssistant.content,
                userContent: target.content,
                source: oldAssistant.source,
                model: oldAssistant.model,
                webSources: oldAssistant.webSources,
              },
            ];
    }

    void send(trimmed, { baseMessages: truncated, priorVersions });
  };

  // "Redo" on the latest answer: rerun the same question untouched. It routes
  // through the edit path so the answer being replaced is kept as a browsable
  // version rather than discarded.
  const regenerateAnswer = (assistantIndex: number) => {
    if (streaming) return;
    const userIndex = assistantIndex - 1;
    const userMsg = messages[userIndex];
    if (messages[assistantIndex]?.role !== "assistant" || userMsg?.role !== "user") return;
    editUserMessage(userIndex, userMsg.content);
  };

  // Flips an assistant answer (and its paired question bubble) to a
  // previously-generated version.
  const setAnswerVersion = (assistantIndex: number, versionIndex: number) => {
    setMessages((prev) => {
      const assistantMsg = prev[assistantIndex];
      const versions = assistantMsg?.versions;
      if (!versions || versionIndex < 0 || versionIndex >= versions.length) return prev;

      const version = versions[versionIndex];
      const copy = [...prev];
      copy[assistantIndex] = {
        ...assistantMsg,
        content: version.content,
        source: version.source,
        model: version.model,
        webSources: version.webSources,
        activeVersion: versionIndex,
      };

      const userIndex = assistantIndex - 1;
      const userMsg = copy[userIndex];
      if (userMsg?.role === "user") {
        copy[userIndex] = { ...userMsg, content: version.userContent };
      }

      return copy;
    });
  };

  // Stable identities for the three per-message handlers.
  //
  // <Message> is wrapped in React.memo (see its definition), and memo is a
  // shallow prop compare: a single prop that is a fresh object on every render
  // turns the whole thing into a no-op that still charges you for the
  // comparison. These three used to be exactly that. They were written inline
  // at the call site as arrows closing over the map index -
  // `onRegenerate={() => regenerateAnswer(i)}` - so every message in the
  // transcript received three brand-new functions on every render, and the
  // reveal loop re-renders this component ~83x a second (startReveal, 12ms
  // tick). Every bubble in the conversation therefore re-ran a full
  // ReactMarkdown parse 83 times a second; on a 20-message thread that is
  // 1,600+ markdown parses per second, which is why the 12ms tick could not
  // hold and long answers landed seconds after they should have.
  //
  // useCallback alone cannot fix them: editUserMessage and regenerateAnswer
  // read `messages`, so `messages` would have to be a dependency - and
  // `messages` is the very thing changing 83x a second. So this uses the
  // latest-closure ref already used for newChat above: the ref is reassigned
  // every render, the wrappers never are. The wrappers take the message index
  // as an argument rather than closing over it, which is what lets one
  // permanently stable function serve every row in the transcript.
  const messageHandlersRef = useRef({ editUserMessage, regenerateAnswer, setAnswerVersion });
  messageHandlersRef.current = { editUserMessage, regenerateAnswer, setAnswerVersion };

  const handleEditUserMessage = useCallback((messageIndex: number, newText: string) => {
    messageHandlersRef.current.editUserMessage(messageIndex, newText);
  }, []);
  const handleRegenerateAnswer = useCallback((assistantIndex: number) => {
    messageHandlersRef.current.regenerateAnswer(assistantIndex);
  }, []);
  const handleAnswerVersionChange = useCallback((assistantIndex: number, versionIndex: number) => {
    messageHandlersRef.current.setAnswerVersion(assistantIndex, versionIndex);
  }, []);

  return (
    <div
      className="gd-chat-page flex h-full min-h-0 flex-1 overflow-hidden bg-background min-w-0"
      style={ACCENT_INHERIT}
    >
      {/* Main column.
          `isolate` is load-bearing: it makes this column a stacking context so
          the aura below can sit at z-index -1 — above this column's own
          background, beneath every in-flow child — without a single sibling
          needing a z-index. */}
      <div className="relative isolate flex min-h-0 flex-1 flex-col min-w-0">
        {/* The Gemini-style bloom behind the centred greeting + composer. Always
            mounted so it can fade rather than cut when the first message lands;
            see .gd-chat-aura in styles.css for the stacking and contrast notes.
            Purely decorative, so it is hidden from assistive tech. */}
        <div
          className="gd-chat-aura"
          data-active={emptyChat ? "true" : "false"}
          aria-hidden="true"
        />

        <header className="gd-chat-header">
          <div>
            <span className="gd-chat-section-label">STUDY SPACE</span>
            <h1>Ask G&amp;D</h1>
          </div>
          <div className="gd-chat-header-context">
            <span>{mode === "Detailed+" ? "Study notes" : mode}</span>
            {!emptyChat && (
              <button type="button" onClick={newChat}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                New question
              </button>
            )}
          </div>
        </header>

        {/* Messages */}
        {/* On a blank chat the scroller shrinks to its content (usually nothing)
            so the composer block below can take the remaining height and centre
            itself; with messages it is the usual flex-1 scroll area. */}
        <div
          ref={scrollerRef}
          className={`gd-chat-glow min-h-0 overflow-y-auto ${emptyChat ? "shrink" : "flex-1"}`}
        >
          <div
            ref={transcriptRef}
            className="gd-chat-transcript mx-auto max-w-3xl px-3 pt-4 sm:px-4 md:px-8 md:pt-8"
            style={{ paddingBottom: emptyChat ? 0 : (composerHeight || 150) + 24 }}
          >
            {/* A blank chat is blank. The personalization panel used to open
                here on a new chat, which meant the cleanest screen in the
                product greeted you with a form before you had asked anything.
                Personalize still lives in the sidebar, where a student reaches
                for it when they actually want it. */}
            {loadingConvo && messages.length === 0 ? (
              <div className="flex justify-center py-12">
                <LoadingDots size="md" className="text-primary" />
              </div>
            ) : messages.length === 0 ? null : (
              <div className="space-y-8 sm:space-y-10">
                {/* Every prop below has to hold its identity between reveal
                    ticks or the React.memo on <Message> is a no-op that still
                    costs a comparison. The ones that are not primitives:
                    `m` keeps its identity because the reveal loop replaces only
                    the LAST element of the array (setAssistantMessage), so
                    older message objects are literally the same objects;
                    `profile` is useMemo'd inside the auth provider and only
                    changes when the profile itself does; `selectedDocNames` is
                    memoised above for this exact reason; and the three handlers
                    are the stable wrappers defined near setAnswerVersion.
                    `index` is passed instead of being closed over so those
                    wrappers can stay stable.
                    The memo deliberately uses React's DEFAULT shallow compare
                    rather than a hand-written one. `streaming` and `isLast`
                    legitimately flip on the second-to-last message the instant
                    a new answer starts, and a custom comparator that forgot
                    that would freeze a bubble mid-stream with no error to show
                    for it. Comparing every prop catches it for free. */}
                {messages.map((m, i) => (
                  <div key={i} className="gd-msg-in">
                    <Message
                      index={i}
                      msg={m}
                      profile={profile}
                      mode={mode}
                      // The question above this answer, used to title its PDF
                      // when the notes have no heading of their own.
                      question={m.role === "assistant" ? messages[i - 1]?.content : undefined}
                      isLast={i === messages.length - 1}
                      streaming={streaming && i === messages.length - 1}
                      canEdit={!streaming}
                      hasDocuments={selectedDocs.length > 0}
                      documentNames={selectedDocNames}
                      webSearch={webSearch}
                      // Only the newest bubble renders a loader, so only it
                      // needs these. Every other row gets a stable `undefined`
                      // and stays memoised while frames land.
                      serverSteps={i === messages.length - 1 ? serverSteps : undefined}
                      onEditUserMessage={handleEditUserMessage}
                      onRegenerate={handleRegenerateAnswer}
                      onVersionChange={handleAnswerVersionChange}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Composer */}
        <div
          ref={composerRef}
          className={
            emptyChat
              ? // Blank chat: in normal flow, taking the leftover height and
                // centring the greeting + input as one group.
                "gd-chat-empty-composer relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-[max(0.35rem,env(safe-area-inset-bottom))] pt-5 sm:px-4 md:px-8 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
              : // The hidden offset stops SHORT of the composer's full height on
                // purpose: it used to be `100% + 1rem`, which put the whole
                // block, handle and all, past the bottom edge with no way back
                // except scrolling the transcript the other way. It now parks
                // with the grab handle still on screen, so the gesture that put
                // it away always has something to pull back up.
                `pointer-events-none absolute bottom-0 left-0 right-0 z-10 px-3 pb-[max(0.35rem,env(safe-area-inset-bottom))] pt-5 sm:px-4 md:px-8 md:pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
                  hideComposer ? "translate-y-[calc(100%-2.75rem)]" : "translate-y-0"
                }`
          }
          onPointerDown={onComposerPointerDown}
          onPointerMove={onComposerPointerMove}
          onPointerUp={onComposerPointerEnd}
          onPointerCancel={onComposerPointerEnd}
        >
          {/* Outside the composer anchor on purpose: the guided tour spotlights
              [data-tour="composer"], and the greeting is not part of the input. */}
          {emptyChat && (
            <div className="pointer-events-auto mx-auto w-full max-w-3xl">
              {/* The opening streak moment - and nothing else above the
                  greeting. The permanent progression row that used to sit here
                  is gone: a bar that is always on screen turns a small streak
                  into a standing reminder of how little you have done. This
                  one sweeps, holds for about four seconds, then collapses
                  itself and leaves the blank chat clean. It is in normal flow
                  inside the centred group, so its exit glides the greeting and
                  composer back to centre rather than snapping them.
                  See src/components/streak-opening.tsx. */}
              {streakMoment.visible && (
                <StreakOpening stats={progressStats} leaving={streakMoment.leaving} />
              )}
              <ChatGreeting name={savedProfile?.name ?? ""} />
            </div>
          )}
          <div data-tour="composer" className="pointer-events-auto max-w-3xl mx-auto w-full">
            {/* The grab handle. It exists because the composer no longer leaves
                on its own: something has to say "this can be pulled", and it has
                to stay reachable once it has been. On a phone it is the target
                for the downward drag that puts the keyboard away, and the
                upward one that brings the composer back; a tap does the same
                thing for anyone who would rather not drag. touch-action: none
                keeps the browser from claiming the drag as a page scroll before
                the handler ever sees it. */}
            {!emptyChat && (
              <button
                type="button"
                data-composer-handle=""
                onClick={() => (hideComposer ? revealComposer() : dismissKeyboard())}
                aria-label={hideComposer ? "Show the message box" : "Hide the message box"}
                className="group mx-auto flex h-7 w-16 touch-none items-center justify-center"
              >
                <span
                  aria-hidden="true"
                  className="h-1 w-9 rounded-full bg-border transition-colors group-active:bg-muted-foreground"
                />
              </button>
            )}
            {/* The "Learn with flash cards" pill that used to float above the
                composer is gone. It advertised another page from the middle of
                the one you were already using, and it needed its own dismiss
                button to make that bearable - the sign that it should not have
                been there. PQ is in the sidebar. */}
            {/* The row above the input. The answer-style and answer-source
                pills that used to live here are gone: they were the mobile form
                of the same two segmented controls the header carried, and the
                composer's "+" menu now owns both (Answer style / Answer
                sources), so keeping them was two controls for one setting.
                What is left is state, not settings - which files this question
                will read (mobile only; wider screens get the fuller file row
                below) and the handoff menu, which used to sit in the header
                that item 6 removed. */}
            {(useLibrary || messages.length > 0) && (
              <div
                // The only child on wide screens is the handoff menu, so the
                // row collapses its own margin there when there is no handoff
                // to show and the file pill is hidden.
                className={`flex items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
                  messages.length > 0 ? "mb-2" : "mb-2 md:mb-0"
                }`}
              >
                {useLibrary && (
                  <button
                    type="button"
                    onClick={() => {
                      if (docs.length === 0) {
                        toast("Your library is empty", {
                          description:
                            "Upload your PDFs or notes to the Library first to study them here.",
                          action: {
                            label: "Go to Library",
                            onClick: () => navigate({ to: "/app/library" }),
                          },
                        });
                        return;
                      }
                      setFilePickerOpen(true);
                    }}
                    title={
                      selectedDocs.length > 0
                        ? selectedDocs.map((doc) => doc.file_name).join(", ")
                        : "Choose files to search"
                    }
                    className="inline-flex min-w-0 shrink items-center gap-1 rounded-full border border-border/70 bg-background/95 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm transition-colors hover:bg-foreground/[0.04] md:hidden"
                  >
                    <BookOpen className="h-3 w-3 shrink-0 text-primary" />
                    <span className="max-w-[8rem] truncate">
                      {selectedDocs.length > 0
                        ? `${selectedDocs[0]?.file_name}${selectedDocs.length > 1 ? ` +${selectedDocs.length - 1}` : ""}`
                        : "Add files"}
                    </span>
                    {selectedDocs.length > 0 ? (
                      <X
                        className="h-3 w-3 shrink-0 text-muted-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDocIds([]);
                        }}
                      />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                )}
                {messages.length > 0 && (
                  <ContinueElsewhereButton
                    variant="pill"
                    copied={handoffCopied}
                    hasAnswer={hasAssistantAnswer && !streaming}
                    onPick={copyHandoffPrompt}
                  />
                )}
              </div>
            )}
            {mode === "Visuals" && (
              <div className="mb-2 hidden border-b border-border/60 px-1 pb-2 md:block">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-primary">
                    <Sparkles className="h-3.5 w-3.5" />
                    Visuals
                  </span>
                  <span className="min-w-0 flex-1">
                    Add a file for exact details, turn Web on for current topics, or send now for an
                    AI-guided animation.
                  </span>
                  {docs.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setUseLibrary(true);
                        setFilePickerOpen(true);
                      }}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 font-medium text-primary transition-colors hover:bg-primary/10"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Choose file
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigate({ to: "/app/library" })}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 font-medium text-primary transition-colors hover:bg-primary/10"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Upload file
                    </button>
                  )}
                </div>
              </div>
            )}
            {useLibrary && (
              <div className="mb-2 hidden rounded-2xl border border-border/70 bg-background/85 px-3 py-2 md:block">
                <div className="flex flex-nowrap items-center gap-1.5 sm:flex-wrap sm:gap-2">
                  <button
                    type="button"
                    onClick={() => setFilePickerOpen(true)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10 sm:gap-1.5 sm:px-3 sm:py-1.5 sm:text-xs"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Add files
                  </button>

                  {selectedDocs.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setFilePickerOpen(true)}
                      title={selectedDocs.map((doc) => doc.file_name).join(", ")}
                      className="inline-flex min-w-0 flex-1 items-center gap-1 rounded-xl px-2 py-1 text-left text-[11px] text-foreground transition-colors hover:bg-foreground/[0.04] sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs"
                    >
                      <BookOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">
                        {selectedDocs[0]?.file_name}
                        {selectedDocs.length > 1 ? ` +${selectedDocs.length - 1}` : ""}
                      </span>
                    </button>
                  ) : docs.length === 0 ? (
                    <span className="min-w-0 truncate text-[11px] text-muted-foreground sm:text-xs">
                      Your library is empty.
                    </span>
                  ) : (
                    <span className="min-w-0 truncate text-[11px] text-muted-foreground sm:text-xs">
                      <span className="sm:hidden">Auto file match</span>
                      <span className="hidden sm:inline">
                        Pinpoint search will choose the strongest file matches.
                      </span>
                    </span>
                  )}

                  {selectedDocs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedDocIds([])}
                      className="ml-auto shrink-0 text-[11px] text-muted-foreground hover:text-foreground sm:text-xs"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {libraryNotice && (
                  <p className="mt-2 flex max-w-full items-center gap-1.5 overflow-hidden text-[11px] text-primary-glow">
                    <BookOpen className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      {libraryNotice.mode === "smart" ? "Pinpoint search: " : "Using: "}
                      {libraryNotice.names.slice(0, 2).join(", ")}
                      {libraryNotice.names.length > 2
                        ? ` +${libraryNotice.names.length - 2} more`
                        : ""}
                    </span>
                  </p>
                )}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
              // The bar draws the one fill, the border and the focus ring; the
              // textarea inside it draws nothing (see .gd-composer-field in
              // styles.css - without it the skins' "fields are wells" rules
              // paint the field a different shade from the bar around it).
              className="gd-main-composer rounded-[1.35rem] border border-border/80 bg-background/95 p-2 shadow-[0_18px_60px_rgba(0,0,0,0.16)] backdrop-blur-xl transition-colors focus-within:border-pop/45 focus-within:ring-1 focus-within:ring-pop/25"
            >
              <div className="flex items-end gap-1.5 sm:gap-2">
                <ComposerPlusMenu
                  mode={mode}
                  onPickMode={applyMode}
                  notesLeftToday={notesLeftToday}
                  sourceMode={sourceMode}
                  onPickSource={applySourceMode}
                  onAddFile={() => {
                    if (docs.length === 0) {
                      toast("Your library is empty", {
                        description:
                          "Upload your PDFs or notes to the Library first to study them here.",
                        action: {
                          label: "Go to Library",
                          onClick: () => navigate({ to: "/app/library" }),
                        },
                      });
                      return;
                    }
                    // Picking a file only makes sense when answers may read
                    // files, so step off "General knowledge" first - the same
                    // reason the toolbar Files button is disabled in that mode.
                    if (!useLibrary) applySourceMode("Files + general");
                    // Let the menu finish closing before the dialog mounts, so
                    // the two focus scopes don't fight over the restore.
                    setTimeout(() => setFilePickerOpen(true), 0);
                  }}
                />
                {speechSupported && (
                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    title={listening ? "Stop voice input" : "Use voice input"}
                    aria-pressed={listening}
                    aria-label={listening ? "Stop voice input" : "Start voice input"}
                    className={`gd-press inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border transition-colors ${
                      listening
                        ? "border-transparent bg-pop text-pop-foreground shadow-pop ring-2 ring-pop/30"
                        : "border-border/70 bg-background text-muted-foreground hover:border-pop/40 hover:bg-pop/[0.06] hover:text-pop"
                    }`}
                  >
                    <Mic className="h-4 w-4" />
                  </button>
                )}
                <textarea
                  ref={textareaRef}
                  aria-label="Your study question"
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    // A student who has started typing has told us what they
                    // came for, so the streak strip gets out of the way early
                    // rather than sitting out its four seconds.
                    streakMoment.dismiss();
                  }}
                  onFocus={() => {
                    setIsInputFocused(true);
                    revealComposer();
                  }}
                  onBlur={() => setIsInputFocused(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  autoCapitalize={nativeApp ? "none" : "sentences"}
                  autoCorrect={nativeApp ? "off" : "on"}
                  autoComplete="off"
                  spellCheck={!nativeApp}
                  rows={1}
                  placeholder="Ask anything"
                  className="gd-composer-field min-h-[44px] max-h-[180px] min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2.5 text-sm focus:outline-none sm:px-3"
                  style={{ height: "auto" }}
                  onInput={(e) => {
                    const t = e.currentTarget;
                    t.style.height = "auto";
                    t.style.height = Math.min(t.scrollHeight, 200) + "px";
                  }}
                />
                <button
                  type="button"
                  onClick={() => applySourceMode(webSearch ? "My files only" : "Files + general")}
                  onMouseDown={keepFocus}
                  title={webSearch ? "General context on" : "Add general context"}
                  aria-pressed={webSearch}
                  aria-label={webSearch ? "Turn general context off" : "Turn general context on"}
                  style={ACCENT_INHERIT}
                  className={`gd-press inline-flex h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-medium transition-colors sm:px-3.5 ${
                    webSearch
                      ? "border-transparent bg-pop text-pop-foreground shadow-pop ring-2 ring-pop/40"
                      : "border-border/70 bg-background text-muted-foreground hover:border-pop/60 hover:text-foreground"
                  }`}
                >
                  <Search className="h-4 w-4" />
                  <span className="hidden sm:inline">{webSearch ? "General" : "Context"}</span>
                </button>
                {/* keepFocus, on both of these and on the context toggle: a
                    <button> takes focus when it is tapped, and taking focus off
                    the textarea is what puts the Android soft keyboard away.
                    That is why the keyboard used to disappear after every single
                    message - tapping Send moved focus to Send, and the button
                    then disabled itself (empty input) or was swapped for its
                    twin, dropping focus to the body for good measure. Cancelling
                    mousedown's default keeps focus in the field without touching
                    the click, so the keyboard stays up for the follow-up
                    question. Tab-focus is unaffected. */}
                {streaming ? (
                  <button
                    type="button"
                    onClick={cancelResponse}
                    onMouseDown={keepFocus}
                    title="Cancel response"
                    aria-label="Cancel response"
                    className="h-[44px] w-[44px] flex items-center justify-center rounded-xl border border-destructive/40 bg-destructive/10 text-destructive transition-colors hover:bg-destructive/15"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    aria-label="Send question"
                    disabled={!input.trim()}
                    onMouseDown={keepFocus}
                    className="btn-pop h-[44px] w-[44px] flex items-center justify-center rounded-xl"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                )}
              </div>
            </form>
            {emptyChat && (
              <ChatStarters
                hasFiles={docs.length > 0}
                onPrepare={(question, useFiles) => {
                  if (useFiles) applySourceMode("My files only");
                  setInput(question);
                  window.requestAnimationFrame(() => {
                    const field = textareaRef.current;
                    if (!field) return;
                    field.focus();
                    const start = question.indexOf("[");
                    const end = question.indexOf("]", start);
                    if (start >= 0 && end > start) field.setSelectionRange(start, end + 1);
                    field.style.height = "auto";
                    field.style.height = Math.min(field.scrollHeight, 200) + "px";
                  });
                }}
              />
            )}
            <p className="gd-chat-verification mt-1.5 hidden text-center text-[11px] text-muted-foreground sm:block">
              G&D can be wrong. Always verify important work with your teacher, lecturer, or source
              material.
            </p>
          </div>
        </div>
      </div>
      <FilePickerDialog
        open={filePickerOpen}
        onOpenChange={setFilePickerOpen}
        docs={filteredDocs}
        totalDocs={docs.length}
        selectedDocIds={selectedDocIds}
        fileSearch={fileSearch}
        onSearch={setFileSearch}
        onToggle={(docId) =>
          setSelectedDocIds((ids) =>
            ids.includes(docId) ? ids.filter((id) => id !== docId) : [...ids, docId],
          )
        }
        onClear={() => setSelectedDocIds([])}
      />
    </div>
  );
}

function FilePickerDialog({
  open,
  onOpenChange,
  docs,
  totalDocs,
  selectedDocIds,
  fileSearch,
  onSearch,
  onToggle,
  onClear,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  docs: DocumentCtx[];
  totalDocs: number;
  selectedDocIds: string[];
  fileSearch: string;
  onSearch: (value: string) => void;
  onToggle: (docId: string) => void;
  onClear: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // On mobile, letting Radix auto-focus the search input pops the on-screen
        // keyboard the instant the picker opens - it shrinks the viewport and
        // buries the file list (and its scroll area) behind the keyboard. Keep
        // focus off the input so the list opens full-height; the keyboard only
        // appears if the user deliberately taps Search.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="luxury-panel flex max-h-[88dvh] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-lg p-0 sm:max-h-[85vh] sm:max-w-2xl"
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 pb-3 pt-5">
          <DialogTitle>Choose files to search</DialogTitle>
          <DialogDescription>
            Pick the PDFs or notes for this question. Leave this empty to let pinpoint search
            choose.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col space-y-3 px-5 py-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={fileSearch}
              onChange={(e) => onSearch(e.target.value)}
              placeholder="Search files..."
              className="h-10 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm outline-none transition-colors focus:border-pop/50 focus:ring-2 focus:ring-pop/45"
            />
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5" />
              {selectedDocIds.length > 0 ? selectedDocIds.length : "Pinpoint search"}
            </span>
            {selectedDocIds.length > 0 && (
              <button type="button" onClick={onClear} className="hover:text-foreground">
                Clear selection
              </button>
            )}
          </div>

          <div className="min-h-[120px] flex-1 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface/40 [-webkit-overflow-scrolling:touch]">
            {docs.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                {totalDocs === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-3">
                    <p>You haven't added any files to your library yet.</p>
                    <Link
                      to="/app/library"
                      className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-primary-foreground font-medium transition-opacity hover:opacity-90"
                    >
                      Go to Library to add files
                    </Link>
                  </div>
                ) : (
                  "No files match your search."
                )}
              </div>
            ) : (
              docs.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                return (
                  <div
                    key={doc.id}
                    onClick={() => onToggle(doc.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onToggle(doc.id);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    title={doc.file_name}
                    className={`flex w-full items-center gap-3 border-b border-border/70 px-4 py-3 text-left transition-colors last:border-b-0 ${
                      checked ? "bg-primary/10" : "hover:bg-surface-elevated"
                    }`}
                  >
                    <Checkbox checked={checked} className="pointer-events-none" />
                    <FileText className="h-4 w-4 flex-shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium">{doc.file_name}</span>
                      <span className="block break-words text-xs text-muted-foreground">
                        {doc.folder || "Unfoldered"}
                      </span>
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t border-border px-5 py-4">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="w-full rounded-lg bg-gradient-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-glow sm:w-auto"
          >
            {selectedDocIds.length > 0 ? "OK, search selected files" : "OK, use pinpoint search"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ChatGPT-style "+" on the composer input row. It is a single entry point to
// controls that already exist on this page - the file picker, the answer-style
// modes and the answer-source modes - not a new feature and not a new mode.
// Level 1 lists "Add file" plus the two groups; level 2 is a submenu that marks
// whichever option is currently in effect (`mode` / `sourceMode` are the same
// state the toolbar and mobile pills read, so a forced switch - e.g. the
// over-limit Detailed+ fallback in send() - shows up here immediately).
//
// Built on the shadcn/Radix dropdown-menu primitive, which supplies the focus
// trap, Escape-to-close, outside-click, roving arrow-key navigation, submenu
// behaviour and the aria-haspopup / aria-expanded / role="menu" wiring.
function ComposerPlusMenu({
  mode,
  onPickMode,
  notesLeftToday,
  sourceMode,
  onPickSource,
  onAddFile,
}: {
  mode: ChatMode;
  onPickMode: (next: ChatMode) => void;
  notesLeftToday: number;
  sourceMode: SourceMode;
  onPickSource: (next: SourceMode) => void;
  onAddFile: () => void;
}) {
  // Radix positions with collision detection, so on a phone the panel opens
  // upward off the composer (clear of the on-screen keyboard) and the submenu
  // flips to whichever side has room instead of running off the edge.
  const panel =
    // bg-popover at full opacity, not /95: backdrop-blur is switched off on
    // every touch device and in low-power mode (see styles.css), so a
    // translucent menu there is just the composer showing through the options.
    "rounded-2xl border-border/70 bg-popover p-1.5 shadow-[0_18px_60px_rgba(0,0,0,0.16)] backdrop-blur-xl motion-reduce:animate-none motion-reduce:transition-none";
  const row = "gap-2 rounded-xl px-2.5 py-2 text-sm";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          // The guided tour's "answer style" and "answer sources" steps point
          // here: this menu is where both settings live now that the header's
          // segmented controls are gone (src/lib/feature-tour.ts).
          data-tour="composer-plus"
          title="Add files, answer style and sources"
          aria-label="Add files, answer style and sources"
          className="gd-press inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border border-border/70 bg-background text-muted-foreground transition-colors hover:border-pop/40 hover:bg-pop/[0.06] hover:text-pop data-[state=open]:border-pop/40 data-[state=open]:bg-pop/[0.06] data-[state=open]:text-pop"
        >
          <Plus className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        className={`w-[min(15rem,calc(100vw-1.5rem))] ${panel}`}
      >
        <DropdownMenuItem className={row} onSelect={onAddFile}>
          <FileText className="h-4 w-4 text-muted-foreground" />
          <span className="flex-1">Add file</span>
        </DropdownMenuItem>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger className={row}>
            <Sparkles className="h-4 w-4 text-muted-foreground" />
            <span className="flex-1">Answer style</span>
            <span className="text-[11px] text-muted-foreground">{MODE_SHORT[mode]}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent
              collisionPadding={12}
              className={`w-[min(14rem,calc(100vw-1.5rem))] ${panel}`}
            >
              <DropdownMenuRadioGroup
                value={mode}
                onValueChange={(next) => onPickMode(next as ChatMode)}
              >
                {CHAT_MODES.map((m) => (
                  <DropdownMenuRadioItem key={m} value={m} className="rounded-xl py-2 text-sm">
                    <span className="flex-1">{m}</span>
                    {m === "Detailed+" && (
                      <span className="ml-2 text-[11px] text-muted-foreground">
                        {notesLeftToday}/{NOTES_DAILY_LIMIT}
                      </span>
                    )}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger className={row}>
            <Search className="h-4 w-4 text-muted-foreground" />
            <span className="flex-1">Answer sources</span>
            <span className="text-[11px] text-muted-foreground">{SOURCE_SHORT[sourceMode]}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent
              collisionPadding={12}
              className={`w-[min(14rem,calc(100vw-1.5rem))] ${panel}`}
            >
              <DropdownMenuRadioGroup
                value={sourceMode}
                onValueChange={(next) => onPickSource(next as SourceMode)}
              >
                {SOURCE_MODES.map((s) => (
                  <DropdownMenuRadioItem key={s} value={s} className="rounded-xl py-2 text-sm">
                    {s}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Keep the blank chat useful and calm; suggestions only prepare the question.
function ChatGreeting({ name }: { name: string }) {
  const firstName = name.trim().split(/\s+/)[0] ?? "";
  return (
    <div className="gd-chat-welcome">
      <span className="gd-chat-welcome-mark" aria-hidden="true">
        <BookOpen />
      </span>
      <p className="gd-chat-welcome-eyebrow">
        {firstName ? `YOUR NEXT CHAPTER, ${firstName.toUpperCase()}` : "YOUR NEXT CHAPTER"}
      </p>
      <h2>
        What are we <span>learning today?</span>
      </h2>
      <p>
        A question, a concept, a page you keep rereading.
        <br className="hidden sm:block" /> Bring it here. We'll work through it.
      </p>
    </div>
  );
}

function AiMark({
  size = "sm",
  className = "",
  active = false,
}: {
  size?: "sm" | "lg";
  className?: string;
  active?: boolean;
}) {
  const outerSize = size === "lg" ? "h-16 w-16" : "h-10 w-10";
  const dotSize = size === "lg" ? "h-2.5 w-2.5" : "h-2 w-2";

  return (
    <span
      aria-hidden="true"
      className={`${outerSize} ${className} ai-symbiote-mark ${
        active ? "is-active" : ""
      } inline-flex flex-shrink-0 items-center justify-center`}
    >
      <span className={`${dotSize} ai-symbiote-dot`} />
    </span>
  );
}

function SourceBadge({ source }: { source?: MessageSource }) {
  if (source === "visuals") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-pop/12 text-pop border border-pop/25">
        <Sparkles className="h-2.5 w-2.5" />
        Visuals
      </span>
    );
  }
  if (source === "interlink") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/15 text-accent border border-accent/30">
        <Network className="h-2.5 w-2.5" />
        Interlinked
      </span>
    );
  }
  if (source === "library") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-leaf/12 text-leaf border border-leaf/30">
        <BookOpen className="h-2.5 w-2.5" />
        From your files
      </span>
    );
  }
  return null;
}

function sourceHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Single source chip showing the site's favicon, falling back to its initial. */
function SourceFavicon({ source, index }: { source: WebSource; index: number }) {
  const [failed, setFailed] = useState(false);
  const host = sourceHostname(source.url);
  const initial = (host || source.title || "?").charAt(0).toUpperCase();
  const label = source.title || host || source.url;

  return (
    <a
      href={source.url}
      target="_blank"
      rel="noreferrer"
      title={label}
      aria-label={`Open web source ${index + 1}: ${label}`}
      className="inline-flex h-7 w-7 items-center justify-center overflow-hidden rounded-full border border-border bg-background/45 text-muted-foreground backdrop-blur-[2px] transition-colors hover:border-primary/35 hover:text-primary"
    >
      {host && !failed ? (
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`}
          alt=""
          width={16}
          height={16}
          loading="lazy"
          className="h-4 w-4 rounded-sm"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-[11px] font-semibold leading-none">{initial}</span>
      )}
    </a>
  );
}

/** Small preview thumbnail for a web source's og:image, falling back to the favicon chip on load failure. */
function SourceThumbnail({ source, index }: { source: WebSource; index: number }) {
  const [failed, setFailed] = useState(false);
  const host = sourceHostname(source.url);
  const label = source.title || host || source.url;

  if (!source.image || failed) {
    return <SourceFavicon source={source} index={index} />;
  }

  return (
    <a
      href={source.url}
      target="_blank"
      rel="noreferrer"
      title={label}
      aria-label={`Open web source ${index + 1}: ${label}`}
      className="group/thumb relative block h-24 w-36 shrink-0 overflow-hidden rounded-xl border border-border bg-foreground/[0.03] transition-colors hover:border-primary/35 sm:h-28 sm:w-44"
    >
      <img
        src={source.image}
        alt={label}
        loading="lazy"
        className="h-full w-full object-cover transition-transform duration-300 group-hover/thumb:scale-105"
        onError={() => setFailed(true)}
      />
    </a>
  );
}

function WebSourceIcons({ sources }: { sources?: WebSource[] }) {
  if (!sources?.length) return null;

  const shown = sources.slice(0, 6);
  const withImages = shown.filter((source) => source.image).slice(0, 3);

  return (
    <div className="mt-2 flex flex-col gap-2">
      {withImages.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {withImages.map((source, index) => (
            <SourceThumbnail key={`thumb-${source.url}-${index}`} source={source} index={index} />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {shown.map((source, index) => (
          <SourceFavicon key={`${source.url}-${index}`} source={source} index={index} />
        ))}
      </div>
    </div>
  );
}

function WebSourceBadge({ count }: { count: number }) {
  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-pop/12 text-pop border border-pop/25">
      <ExternalLink className="h-2.5 w-2.5" />
      Web sources · {count}
    </span>
  );
}

function isLikelyHtmlAnimation(value: string): boolean {
  return /<!doctype html|<html[\s>]|<body[\s>]|<style[\s>]|<canvas[\s>]|<svg[\s>]/i.test(value);
}

function splitVisualMessage(content: string): { html: string | null; markdown: string } {
  let html: string | null = null;
  const markdown = content
    .replace(/```(?:html)?[ \t]*\n([\s\S]*?)```/gi, (block, candidate: string) => {
      const trimmed = candidate.trim();
      if (!isLikelyHtmlAnimation(trimmed)) return block;
      html ??= trimmed;
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!html && isLikelyHtmlAnimation(content)) {
    return { html: content.trim(), markdown: "" };
  }

  return { html, markdown };
}

const VISUAL_PREVIEW_BASE_STYLE = `<style id="gd-visual-base-style">
  :root { color-scheme: light; }
  html, body { min-width: 100%; min-height: 100%; background: #ffffff; }
  canvas, svg { max-width: 100%; }
</style>`;

const VISUAL_PREVIEW_CONTROLLER = `<script>
(() => {
  const nativeRaf = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : (callback) => window.setTimeout(() => callback(Date.now()), 16);
  const nativeCancelRaf = window.cancelAnimationFrame
    ? window.cancelAnimationFrame.bind(window)
    : window.clearTimeout.bind(window);
  const nativeSetInterval = window.setInterval.bind(window);
  const nativeSetTimeout = window.setTimeout.bind(window);
  let paused = false;
  let rafId = 0;
  const pendingRafs = new Map();

  function runCallback(callback, args) {
    if (typeof callback === "function") {
      callback(...args);
      return;
    }

    if (typeof callback === "string") {
      try {
        new Function(callback)();
      } catch (err) {
        reportVisualError(err);
      }
    }
  }

  window.requestAnimationFrame = (callback) => {
    const id = ++rafId;
    pendingRafs.set(id, callback);
    nativeRaf((time) => {
      const saved = pendingRafs.get(id);
      if (!saved) return;
      if (paused) return;
      pendingRafs.delete(id);
      saved(time);
    });
    return id;
  };

  window.cancelAnimationFrame = (id) => {
    pendingRafs.delete(id);
    try { nativeCancelRaf(id); } catch (_) {}
  };

  window.setInterval = (callback, delay, ...args) =>
    nativeSetInterval(() => {
      if (!paused) runCallback(callback, args);
    }, delay);

  window.setTimeout = (callback, delay, ...args) =>
    nativeSetTimeout(() => {
      if (!paused) runCallback(callback, args);
    }, delay);

  const pauseStyle = document.createElement("style");
  pauseStyle.textContent = "*{animation-play-state:paused!important;}";

  function reportVisualError(error) {
    const message =
      error?.message ||
      error?.reason?.message ||
      (typeof error === "string" ? error : "The generated code threw a runtime error.");
    window.parent?.postMessage({ type: "gd-visual-error", message }, "*");

    nativeSetTimeout(() => {
      if (document.getElementById("gd-visual-error")) return;
      const box = document.createElement("div");
      box.id = "gd-visual-error";
      box.innerHTML =
        '<strong>Animation code error</strong><span>' +
        String(message).replace(/[&<>"']/g, (char) => ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char]) +
        '</span>';
      box.style.cssText =
        "position:fixed;inset:16px;z-index:2147483647;display:grid;place-items:center;gap:8px;text-align:center;border:1px solid #fed7aa;border-radius:16px;background:linear-gradient(135deg,#fff7ed,#ffffff);color:#9a3412;padding:18px;font:14px system-ui,sans-serif;box-shadow:0 18px 50px rgba(15,23,42,.16);";
      const span = box.querySelector("span");
      if (span) span.style.cssText = "display:block;max-width:720px;color:#7c2d12;font-size:12px;line-height:1.45;";
      document.body?.appendChild(box);
    }, 0);
  }

  function resumeRafs() {
    for (const [id, callback] of Array.from(pendingRafs.entries())) {
      nativeRaf((time) => {
        const saved = pendingRafs.get(id);
        if (!saved || paused) return;
        pendingRafs.delete(id);
        callback(time);
      });
    }
  }

  function setPaused(value) {
    paused = value;
    if (paused) {
      document.documentElement.dataset.gdVisualPaused = "true";
      if (!pauseStyle.isConnected) document.head.appendChild(pauseStyle);
      document.querySelectorAll("video,audio").forEach((el) => el.pause?.());
      return;
    }

    delete document.documentElement.dataset.gdVisualPaused;
    pauseStyle.remove();
    document.querySelectorAll("video,audio").forEach((el) => el.play?.().catch?.(() => {}));
    resumeRafs();
  }

  window.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.type !== "gd-visual-control") return;
    if (data.action === "pause") setPaused(true);
    if (data.action === "resume") setPaused(false);
  });

  window.addEventListener("error", (event) => reportVisualError(event.error || event.message));
  window.addEventListener("unhandledrejection", (event) => reportVisualError(event.reason));
})();
</script>`;

function buildVisualPreviewDocument(html: string): string {
  const controls = `${VISUAL_PREVIEW_BASE_STYLE}\n${VISUAL_PREVIEW_CONTROLLER}`;
  const trimmed = html.trim();

  if (/<head[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<head([\s\S]*?)>/i, (match) => `${match}\n${controls}`);
  }

  if (/<html[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<html([\s\S]*?)>/i, (match) => `${match}\n<head>${controls}</head>`);
  }

  return `<!doctype html>
<html lang="en">
<head>
${controls}
</head>
<body>
${trimmed}
</body>
</html>`;
}

function VisualPreview({ html }: { html: string }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [playerKey, setPlayerKey] = useState(0);
  const [paused, setPaused] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const previewDocument = useMemo(() => buildVisualPreviewDocument(html), [html]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; message?: string } | null;
      if (data?.type !== "gd-visual-error") return;
      setRuntimeError(data.message || "The generated animation code failed.");
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const sendControl = (action: "pause" | "resume") => {
    iframeRef.current?.contentWindow?.postMessage({ type: "gd-visual-control", action }, "*");
  };

  const replay = () => {
    setRuntimeError(null);
    setPaused(false);
    setPlayerKey((key) => key + 1);
  };

  const togglePaused = () => {
    const nextPaused = !paused;
    setPaused(nextPaused);
    sendControl(nextPaused ? "pause" : "resume");
  };

  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-border bg-background/45">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          Animation preview
        </span>
        <span className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={replay}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/55 px-2 text-[11px] text-foreground transition-colors hover:border-primary/35 hover:text-primary"
          >
            <RotateCcw className="h-3 w-3" />
            Replay
          </button>
          <button
            type="button"
            onClick={togglePaused}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/55 px-2 text-[11px] text-foreground transition-colors hover:border-primary/35 hover:text-primary"
          >
            {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            {paused ? "Resume" : "Pause"}
          </button>
        </span>
      </div>
      {runtimeError && (
        <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
          The generated animation code failed before it could run: {runtimeError}. Generate it again
          for a fresh version.
        </div>
      )}
      <iframe
        key={playerKey}
        ref={iframeRef}
        title="Generated animation preview"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={previewDocument}
        onLoad={() => {
          if (paused) sendControl("pause");
        }}
        className="h-[360px] w-full bg-white sm:h-[420px]"
      />
    </div>
  );
}

function textForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " code block omitted ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_~|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanProseAsterisks(prose: string): string {
  return prose
    .replace(/^\s*\*\s+/gm, "- ")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/(\d)\s*\*\s*(\d)/g, "$1 x $2")
    .replace(/([A-Za-z])\s*\*\s*([A-Za-z])/g, "$1 x $2")
    .replace(/\*/g, "");
}

// Strips the model's emphasis markers from prose, leaving fenced blocks alone:
// inside a ```mermaid or ```code block those characters are syntax, and rewriting
// them corrupts the diagram (or the snippet the student copies). The split keeps
// fences at odd indices; an unterminated fence (still streaming) is matched too.
function cleanAiResponseMarkdown(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?(?:```|$))/)
    .map((part, index) => (index % 2 === 1 ? part : cleanProseAsterisks(part)))
    .join("");
}

/**
 * Common capitalized words that START sentences or are otherwise NOT worth a web
 * lookup. Used to suppress false positives from the key-term heuristic below so
 * we don't underline generic openers like "This" or "However".
 */
const KEY_TERM_STOPWORDS = new Set([
  "the",
  "this",
  "that",
  "these",
  "those",
  "there",
  "then",
  "they",
  "their",
  "them",
  "here",
  "however",
  "therefore",
  "because",
  "although",
  "meanwhile",
  "overall",
  "finally",
  "first",
  "second",
  "third",
  "next",
  "note",
  "important",
  "example",
  "for",
  "and",
  "but",
  "with",
  "your",
  "you",
  "our",
  "when",
  "while",
  "what",
  "which",
  "where",
  "how",
  "why",
  "who",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
]);

const MAX_KEY_TERMS = 8;

/**
 * Lightweight, client-only heuristic that picks the most "searchable" phrases in
 * a FINISHED assistant answer — the ones worth offering a one-tap web lookup for.
 *
 * WHY heuristic (not NLP): this runs on every rendered answer with zero network
 * cost, so it must be cheap and predictable. We favour precision over recall —
 * better to underline 5 solid proper/technical nouns than 30 noisy ones.
 *
 * Rules:
 *  - Strip code fences, inline code, headings, and markdown links first so we
 *    never surface a term that lives inside them.
 *  - Match capitalized word runs ("Multiple Sclerosis") and ALL-CAPS acronyms
 *    ("MRI", "COPD").
 *  - Drop single capitalized words that merely open a sentence (likely just
 *    grammar, not a proper noun) and anything in KEY_TERM_STOPWORDS.
 *  - Rank multi-word phrases and acronyms first, then by frequency, and cap the
 *    result so an answer never lights up like a Christmas tree.
 *
 * LIMITS (honest): it misses lowercase domain jargon, over-matches ordinary
 * capitalized names (people, places), and is English/Latin-script only. That's
 * an accepted trade-off for a tap-only convenience feature.
 */
function detectKeyTerms(text: string): string[] {
  if (!text) return [];

  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/^\s{0,3}#{1,6}\s.*$/gm, " ")
    .replace(/\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ");

  // Capitalized run (2+ letters/word, up to 4 words) OR a 2-5 char ALL-CAPS acronym.
  const re = /\b([A-Z][a-zA-Z]{1,}(?:\s+[A-Z][a-zA-Z]{1,}){0,3}|[A-Z]{2,5})\b/g;

  type Candidate = { term: string; count: number; multiword: boolean };
  const byKey = new Map<string, Candidate>();
  let match: RegExpExecArray | null;

  while ((match = re.exec(cleaned)) !== null) {
    const term = match[1].trim();
    const words = term.split(/\s+/);
    const multiword = words.length > 1;
    const isAcronym = /^[A-Z]{2,5}$/.test(term);

    // A lone capitalized word that opens a sentence is usually just grammar.
    if (!multiword && !isAcronym) {
      const preceding = cleaned.slice(0, match.index).trimEnd();
      const atSentenceStart = preceding === "" || /[.!?:;]$/.test(preceding);
      if (atSentenceStart) continue;
      if (KEY_TERM_STOPWORDS.has(term.toLowerCase())) continue;
      if (term.length < 4) continue; // skip short one-off caps like "Dr" or initials
    }
    if (KEY_TERM_STOPWORDS.has(term.toLowerCase())) continue;

    const key = term.toLowerCase();
    const existing = byKey.get(key);
    if (existing) existing.count += 1;
    else byKey.set(key, { term, count: 1, multiword });
  }

  return Array.from(byKey.values())
    .sort((a, b) => {
      if (a.multiword !== b.multiword) return a.multiword ? -1 : 1;
      if (a.count !== b.count) return b.count - a.count;
      return b.term.length - a.term.length;
    })
    .slice(0, MAX_KEY_TERMS)
    .map((candidate) => candidate.term);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build a single case-sensitive regex that matches any detected term, longest
 * first (so "Multiple Sclerosis" wins over "Multiple"). Returns null when there
 * are no terms so callers can cheaply skip wrapping entirely.
 */
function buildTermRegex(terms: string[]): RegExp | null {
  if (!terms.length) return null;
  const ordered = [...terms].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(`\\b(?:${ordered.join("|")})\\b`, "g");
}

/**
 * Split a raw text node and wrap the FIRST occurrence of each detected term in a
 * dotted-underline lookup button. Only the first hit per term is wrapped (the
 * shared `used` set enforces this across the whole answer) so we stay near the
 * ~8-term cap and keep the answer readable rather than peppered with buttons.
 */
function wrapStringWithTerms(
  text: string,
  termRegex: RegExp,
  used: Set<string>,
  onTermClick: (term: string, anchor: HTMLElement) => void,
): ReactNode {
  termRegex.lastIndex = 0;
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;

  while ((match = termRegex.exec(text)) !== null) {
    const term = match[0];
    const termKey = term.toLowerCase();
    if (used.has(termKey)) continue; // already underlined this term once
    used.add(termKey);

    if (match.index > last) out.push(text.slice(last, match.index));
    out.push(
      <button
        key={`term-${key++}-${match.index}`}
        type="button"
        // Tap = lookup. We stop the click from bubbling to the container's
        // selection handler; a bare click carries no selection anyway, so the
        // inline-composer path stays untouched and the two features coexist.
        onClick={(event) => {
          event.stopPropagation();
          onTermClick(term, event.currentTarget);
        }}
        className="ai-term-trigger"
        title={`Look up "${term}"`}
      >
        {term}
      </button>,
    );
    last = match.index + term.length;
  }

  if (last === 0) return text; // nothing matched — return the plain string
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Recursively walk react-markdown children, wrapping detected terms in text
 * nodes. Never descends into <a> or <code> (we must not underline terms inside
 * links or code); other inline wrappers like <strong>/<em> are traversed so a
 * bolded term is still tappable.
 */
function wrapTermsInChildren(
  children: ReactNode,
  termRegex: RegExp | null,
  used: Set<string>,
  onTermClick: (term: string, anchor: HTMLElement) => void,
): ReactNode {
  if (!termRegex) return children;

  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return wrapStringWithTerms(child, termRegex, used, onTermClick);
    }
    if (isValidElement(child)) {
      if (child.type === "a" || child.type === "code") return child;
      const grandChildren = (child.props as { children?: ReactNode }).children;
      if (grandChildren == null) return child;
      return cloneElement(
        child,
        undefined,
        wrapTermsInChildren(grandChildren, termRegex, used, onTermClick),
      );
    }
    return child;
  });
}

function nodeToPlainText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeToPlainText).join("");
  if (isValidElement(node)) {
    return nodeToPlainText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

// Mermaid rejects a few things the model writes often. The big one is an
// unquoted node label containing brackets or parentheses - "A[Dose (mg)]" is a
// syntax error, while 'A["Dose (mg)"]' renders. Quoting those labels turns most
// "Syntax error in text" diagrams into real ones. Applied per line, and never to
// an `%%{init: ...}%%` directive (its braces are config, not a node).
function sanitizeMermaidSource(code: string): string {
  const quoteLabels = (line: string) =>
    line
      .replace(/\[([^\]\n"]*[(){}][^\]\n"]*)\]/g, (_match, label: string) => `["${label.trim()}"]`)
      .replace(/\{([^}\n"]*[()][^}\n"]*)\}/g, (_match, label: string) => `{"${label.trim()}"}`);

  // The leading/trailing replaces drop stray fence markers the model sometimes
  // leaves inside the block itself.
  return code
    .replace(/^\s*```(?:mermaid)?[ \t]*\n?/i, "")
    .replace(/\n?```[ \t]*$/, "")
    .split("\n")
    .map((line) => (line.includes("%%{") ? line : quoteLabels(line)))
    .join("\n")
    .trim();
}

// Renders a ```mermaid code block as an inline diagram. Mermaid is heavy, so it
// is dynamically imported only when an answer actually contains a diagram - it
// never touches the initial bundle. Falls back to the raw code when the source
// will not parse, and re-renders when the app theme flips so the diagram always
// matches light/dark.
//
// Two things keep mermaid's own "Syntax error in text / mermaid version x" graph
// off the page: `suppressErrorRendering` (without it mermaid appends that error
// diagram to <body> and leaves it there), and skipping render entirely while the
// answer is still streaming, when the block is by definition half-written.
function MermaidDiagram({ code, streaming }: { code: string; streaming?: boolean }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [themeTick, setThemeTick] = useState(0);

  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setThemeTick((tick) => tick + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    // Half-written diagrams never parse; wait for the answer to land.
    if (streaming) return;

    let cancelled = false;
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        // Light and brutal run on paper; dark and neo are both dark plates.
        const root = document.documentElement.classList;
        const isDark = root.contains("dark") || root.contains("neo");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: isDark ? "dark" : "neutral",
          fontFamily: "inherit",
        });

        // Try the source as written first, then the sanitized version, so a
        // diagram that was already valid is never altered.
        const sanitized = sanitizeMermaidSource(code);
        const candidates = sanitized === code ? [code] : [code, sanitized];

        for (const candidate of candidates) {
          // parse() with suppressErrors returns false instead of throwing, so an
          // unparseable diagram costs us nothing and renders nothing.
          const parseable = await mermaid.parse(candidate, { suppressErrors: true });
          if (!parseable || cancelled) continue;
          const { svg: rendered } = await mermaid.render(
            `gdm-${Math.random().toString(36).slice(2)}`,
            candidate,
          );
          if (cancelled) return;
          setSvg(rendered);
          setFailed(false);
          return;
        }
        if (!cancelled) setFailed(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, streaming, themeTick]);

  // A diagram we can't render is still useful as its source, so show the code
  // rather than an error.
  if (failed) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }
  if (svg == null) {
    return <div className="gd-mermaid gd-mermaid-loading">Drawing diagram…</div>;
  }
  return <div className="gd-mermaid" role="img" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function selectionHasEditableTarget(range: Range): boolean {
  const node = range.commonAncestorContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const editable = element?.closest(
    "textarea,input,[contenteditable='true'],[contenteditable='plaintext-only']",
  );
  if (!editable) return false;
  if (editable instanceof HTMLTextAreaElement) return !editable.disabled && !editable.readOnly;
  if (editable instanceof HTMLInputElement) return !editable.disabled && !editable.readOnly;
  if (editable instanceof HTMLElement) return editable.isContentEditable;
  return false;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textArea = document.createElement("textarea");
  textArea.value = text;
  textArea.setAttribute("readonly", "");
  textArea.style.position = "fixed";
  textArea.style.left = "-9999px";
  textArea.style.top = "0";
  document.body.appendChild(textArea);
  textArea.select();
  const copied = document.execCommand("copy");
  textArea.remove();
  if (!copied) throw new Error("Clipboard copy failed");
}

// "Continue elsewhere" trigger + its two-option menu. Rendered twice (desktop
// toolbar and mobile composer pill), so the options and dismiss behaviour live
// here rather than being duplicated at both call sites.
function ContinueElsewhereButton({
  copied,
  variant,
  hasAnswer,
  onPick,
}: {
  copied: boolean;
  variant: "toolbar" | "pill";
  // "Explain recent response" needs an answer to point at.
  hasAnswer: boolean;
  onPick: (kind: HandoffKind) => void;
}) {
  // The menu is positioned `fixed` from the trigger's rect rather than absolutely:
  // the desktop toolbar is a horizontally scrolling row below xl, which would clip
  // an in-flow dropdown.
  const [menu, setMenu] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const open = menu !== null;
  const isPill = variant === "pill";

  useEffect(() => {
    if (!open) return;

    const dismissOnOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".gd-handoff-menu")) return;
      setMenu(null);
    };
    const dismissOnEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    // Fixed coordinates go stale the moment anything moves, so close instead of
    // chasing the trigger.
    const dismissOnMove = () => setMenu(null);

    window.addEventListener("mousedown", dismissOnOutside);
    window.addEventListener("touchstart", dismissOnOutside);
    window.addEventListener("keydown", dismissOnEsc);
    window.addEventListener("resize", dismissOnMove);
    window.addEventListener("scroll", dismissOnMove, true);
    return () => {
      window.removeEventListener("mousedown", dismissOnOutside);
      window.removeEventListener("touchstart", dismissOnOutside);
      window.removeEventListener("keydown", dismissOnEsc);
      window.removeEventListener("resize", dismissOnMove);
      window.removeEventListener("scroll", dismissOnMove, true);
    };
  }, [open]);

  const toggleMenu = () => {
    if (open) {
      setMenu(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Right-align with the trigger, clamped into the viewport.
    const width = Math.min(288, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
    // The composer pill sits near the bottom of the screen, so it opens upward.
    setMenu(
      isPill ? { left, bottom: window.innerHeight - rect.top + 6 } : { left, top: rect.bottom + 6 },
    );
  };

  const iconSize = isPill ? "h-3 w-3" : "h-3.5 w-3.5";

  const options: { kind: HandoffKind; label: string; hint: string; disabled?: boolean }[] = [
    {
      kind: "history",
      label: "Copy whole chat history",
      hint: "Everything so far — the other AI picks up where we left off.",
    },
    {
      kind: "explain",
      label: "Explain recent response",
      hint: "Just the last answer, with an ask to break it down.",
      disabled: !hasAnswer,
    },
  ];

  return (
    <div className="gd-handoff-menu shrink-0" data-tour="continue-elsewhere">
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleMenu}
        title="Continue this chat in another AI"
        aria-haspopup="menu"
        aria-expanded={open}
        className={
          isPill
            ? // Opaque, like the "Add files" pill it sits beside. This was
              // bg-pop/[0.06] - six percent - and the row floats above the
              // scrolling answer, so the last line of the reply read straight
              // through the pill and neither the word nor the label could be
              // made out. A control that sits over content has to cover it.
              "inline-flex shrink-0 items-center gap-1 rounded-full border border-pop/25 bg-background/95 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-pop/10"
            : "inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-pop/10 hover:text-pop"
        }
      >
        {copied ? (
          <Check className={`${iconSize} text-pop`} />
        ) : (
          <ExternalLink className={`${iconSize} ${isPill ? "text-pop" : ""}`} />
        )}
        {copied ? "Copied" : "Continue elsewhere"}
        <ChevronDown
          className={`${iconSize} shrink-0 opacity-60 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {menu && (
        <div
          role="menu"
          style={{ left: menu.left, top: menu.top, bottom: menu.bottom }}
          className="fixed z-50 w-[min(288px,calc(100vw-24px))] overflow-hidden rounded-xl border border-border/70 bg-background/95 p-1 text-left shadow-[0_18px_50px_rgba(0,0,0,0.16)] backdrop-blur-xl"
        >
          {options.map((option) => (
            <button
              key={option.kind}
              type="button"
              role="menuitem"
              disabled={option.disabled}
              title={option.disabled ? "Wait for an answer first" : undefined}
              onClick={() => {
                setMenu(null);
                onPick(option.kind);
              }}
              className="block w-full rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-pop/[0.08] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-foreground">
                {option.kind === "history" ? (
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-pop" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-pop" />
                )}
                {option.label}
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                {option.hint}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MessageBody({
  index,
  msg,
  streaming,
  profile,
  mode,
  question,
  isLast,
  canEdit,
  hasDocuments,
  documentNames,
  webSearch,
  serverSteps,
  onEditUserMessage,
  onRegenerate,
  onVersionChange,
}: {
  // This message's position in the transcript. Passed down rather than closed
  // over at the call site, so the three handlers below can be one stable
  // function each instead of a fresh arrow per row per render.
  index: number;
  msg: DisplayMessage;
  profile: Profile;
  mode: ChatMode;
  // The user question this answer replied to, used to name its PDF export.
  question?: string;
  isLast: boolean;
  streaming: boolean;
  canEdit?: boolean;
  // True when the pending answer is grounded in an uploaded/selected document,
  // so the step-by-step "reading material" loader is meaningful. When false the
  // question is general and we show only the clean bouncing-dot loader.
  hasDocuments?: boolean;
  // The real titles of the documents this answer is grounded in. Shown as the
  // timeline's sub-rows, so the wait names the student's own files rather than
  // claiming to read "your material" in the abstract.
  documentNames?: readonly string[];
  // The server's own progress frames for THIS answer, when it sent any.
  serverSteps?: readonly AnswerTimelineStep[];
  // Whether this answer may reach past the student's files. Adds a "Searching
  // the web" row, so the timeline accounts for the slowest thing it can do.
  webSearch?: boolean;
  onEditUserMessage?: (messageIndex: number, newText: string) => void;
  // Rerun this question. Only offered on the newest answer, since rerunning an
  // older one would drop everything asked after it.
  onRegenerate?: (assistantIndex: number) => void;
  onVersionChange?: (assistantIndex: number, versionIndex: number) => void;
}) {
  const [speaking, setSpeaking] = useState(false);
  // Per-answer "Copy" — flips to a checkmark for a beat after a successful copy.
  const [answerCopied, setAnswerCopied] = useState(false);
  // Detailed+ answers offer a PDF once they finish: ask -> build -> ready, or
  // dismissed if the student says not now. "ready" shows the real pages inline;
  // downloading is a separate, deliberate step after seeing them.
  const [pdfState, setPdfState] = useState<"ask" | "building" | "ready" | "dismissed">("ask");
  // The built file, kept in memory so the preview and the download are the same
  // bytes — the PDF is never rebuilt just to save it.
  const [pdfFile, setPdfFile] = useState<{
    bytes: Uint8Array;
    filename: string;
    title: string;
  } | null>(null);
  const [pdfSaved, setPdfSaved] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.content);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [inlineThreads, setInlineThreads] = useState<InlineThread[]>([]);
  const [inlineComposer, setInlineComposer] = useState<InlineComposerState | null>(null);
  const [inlineInput, setInlineInput] = useState("");
  // Key-term web-lookup popover. `termPopover` holds the open term + its screen
  // anchor; `termState` mirrors the lookup's streaming/final state for render.
  const [termPopover, setTermPopover] = useState<{
    term: string;
    top: number;
    left: number;
  } | null>(null);
  const [termState, setTermState] = useState<TermLookupState | null>(null);
  // Per-message cache so re-tapping a term is instant and never re-hits the web.
  const termCacheRef = useRef<Map<string, TermLookupState>>(new Map());
  // Tracks which term is live so a slow stream can't overwrite a newer selection.
  const activeTermRef = useRef<string | null>(null);
  // Lets us cancel an in-flight lookup when the popover closes or the term changes.
  const termAbortRef = useRef<AbortController | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inlineComposerRef = useRef<HTMLFormElement>(null);
  const selectedRangeRef = useRef<Range | null>(null);
  const visualParts = msg.source === "visuals" ? splitVisualMessage(msg.content) : null;
  const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
  const htmlAnimation = !streaming ? visualParts?.html : null;
  const rawContent =
    msg.source === "visuals" && streaming
      ? "Building your animation preview..."
      : visualParts
        ? visualParts.markdown || "Animation preview ready."
        : msg.content;
  const cleanedContent = rawContent ? cleanAiResponseMarkdown(rawContent.replace(/—/g, " - ")) : "";
  // The source line is lifted out of the prose and set as the plate key below.
  // Copy, speech and the PDF still get the full text, key included.
  const { sourceKey, body: displayContent } = splitSourceKey(cleanedContent);

  // Only surface tappable key terms once the answer has FINISHED streaming — mid
  // stream the text is still shifting, and firing lookups then would be wasteful.
  const keyTerms = useMemo(
    () => (streaming ? [] : detectKeyTerms(displayContent)),
    [streaming, displayContent],
  );
  // One combined matcher for all detected terms (null when there are none, so the
  // markdown renderers can cheaply skip all term-wrapping work).
  const termRegex = useMemo(() => buildTermRegex(keyTerms), [keyTerms]);

  // Study-notes answers are the ones worth exporting, so only they get the offer.
  const isNotesAnswer = msg.role === "assistant" && msg.mode === "Detailed+";

  // A regenerated answer — or flipping to another version of it — makes any PDF
  // already built from the old text wrong, so the offer starts over.
  useEffect(() => {
    setPdfFile(null);
    setPdfSaved(false);
    setPdfState("ask");
  }, [cleanedContent]);

  // Builds the PDF in the browser (pdf-lib, loaded on demand) and shows it —
  // nothing is uploaded and no server is involved. The file only reaches the
  // downloads folder if the student asks for it after seeing the preview.
  const buildNotesPreview = async () => {
    setPdfState("building");
    try {
      const { buildNotesPdf } = await importChunk(() => import("@/lib/notes-pdf"));
      const { bytes, filename, title } = await buildNotesPdf(cleanedContent, {
        fallbackTitle: question?.trim().replace(/\s+/g, " ").slice(0, 90),
        studentName: profile.name || undefined,
      });
      setPdfFile({ bytes, filename, title });
      setPdfSaved(false);
      setPdfState("ready");
    } catch (error) {
      console.error("notes pdf", error);
      toast.error("Couldn't build the PDF — try again.");
      setPdfState("ask");
    }
  };

  // Hands the already-built bytes to the browser's download.
  const saveNotesPdf = async () => {
    if (!pdfFile) return;
    try {
      const { downloadPdfBytes } = await importChunk(() => import("@/lib/notes-pdf"));
      downloadPdfBytes(pdfFile.bytes, pdfFile.filename);
      setPdfSaved(true);
    } catch (error) {
      console.error("notes pdf download", error);
      toast.error("Couldn't save the PDF — try again.");
    }
  };

  const closeTermPopover = () => {
    termAbortRef.current?.abort();
    termAbortRef.current = null;
    activeTermRef.current = null;
    setTermPopover(null);
    setTermState(null);
  };

  const handleTermClick = (term: string, anchor: HTMLElement) => {
    // Position the popover just under the tapped term, clamped to the viewport.
    const rect = anchor.getBoundingClientRect();
    const popoverWidth = Math.min(320, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - popoverWidth - 12, rect.left));
    const top = Math.min(window.innerHeight - 120, rect.bottom + 8);

    // Cancel any lookup still streaming for a previous term.
    termAbortRef.current?.abort();
    activeTermRef.current = term;
    setTermPopover({ term, top, left });

    const cached = termCacheRef.current.get(term);
    if (isTermLookupComplete(cached)) {
      // Instant path — we already have a finished blurb for this term.
      setTermState(cached ?? null);
      return;
    }

    const controller = new AbortController();
    termAbortRef.current = controller;
    lookupTerm({
      term,
      profile,
      signal: controller.signal,
      onUpdate: (state) => {
        // Always keep the cache warm; only paint if this term is still the live one.
        termCacheRef.current.set(term, state);
        if (activeTermRef.current === term) setTermState(state);
      },
    });
  };

  // Dismiss the term popover on outside tap or Esc (touch-friendly + keyboard).
  useEffect(() => {
    if (!termPopover) return;

    const dismissOnOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Element | null;
      // Ignore taps on the popover itself or on another term (which opens its own).
      if (target?.closest(".ai-term-popover")) return;
      if (target?.closest(".ai-term-trigger")) return;
      closeTermPopover();
    };
    const dismissOnEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeTermPopover();
    };

    window.addEventListener("mousedown", dismissOnOutside);
    window.addEventListener("touchstart", dismissOnOutside);
    window.addEventListener("keydown", dismissOnEsc);
    return () => {
      window.removeEventListener("mousedown", dismissOnOutside);
      window.removeEventListener("touchstart", dismissOnOutside);
      window.removeEventListener("keydown", dismissOnEsc);
    };
  }, [termPopover]);

  // Abort any in-flight lookup if the message unmounts.
  useEffect(() => {
    return () => termAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!inlineComposer) return;

    const dismissOnOutsideClick = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".ai-inline-composer")) return;
      closeInlineComposer();
    };

    window.addEventListener("mousedown", dismissOnOutsideClick);
    window.addEventListener("touchstart", dismissOnOutsideClick);
    return () => {
      window.removeEventListener("mousedown", dismissOnOutsideClick);
      window.removeEventListener("touchstart", dismissOnOutsideClick);
    };
  }, [inlineComposer]);

  const streamInlineAnswer = (id: string, selectedText: string, prompt: string) => {
    setInlineThreads((current) =>
      current.map((thread) =>
        thread.id === id
          ? { ...thread, collapsed: false, error: undefined, loading: true, response: "" }
          : thread,
      ),
    );

    void streamChat({
      messages: [
        { role: "assistant", content: msg.content },
        {
          role: "user",
          content: `I highlighted this passage from your previous answer:\n\n"${selectedText}"\n\nMy question: ${prompt}\n\nAnswer only this inline question. Keep the response focused on the highlighted passage and avoid restarting the full chat.`,
        },
      ],
      profile,
      mode: mode === "Visuals" ? "Detailed" : mode,
      documentMode: "none",
      onDelta: (chunk) => {
        setInlineThreads((current) =>
          current.map((thread) =>
            thread.id === id ? { ...thread, response: thread.response + chunk } : thread,
          ),
        );
      },
      onDone: () => {
        setInlineThreads((current) =>
          current.map((thread) => (thread.id === id ? { ...thread, loading: false } : thread)),
        );
      },
      onError: (error) => {
        setInlineThreads((current) =>
          current.map((thread) =>
            thread.id === id ? { ...thread, error, loading: false } : thread,
          ),
        );
      },
      onCancel: () => {
        setInlineThreads((current) =>
          current.map((thread) =>
            thread.id === id
              ? { ...thread, error: "Inline request cancelled.", loading: false }
              : thread,
          ),
        );
      },
    });
  };

  const openInlineComposer = () => {
    if (streaming) return;

    window.setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;

      const selectedText = selection.toString().replace(/\s+/g, " ").trim();
      if (selectedText.length < 2) return;

      const range = selection.getRangeAt(0);
      if (!contentRef.current?.contains(range.commonAncestorContainer)) return;

      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) return;

      const composerWidth = 280;
      const top = Math.min(window.innerHeight - 74, rect.bottom + 10);
      const left = Math.max(12, Math.min(window.innerWidth - composerWidth - 12, rect.left));
      selectedRangeRef.current = range.cloneRange();
      setInlineInput("");
      setInlineComposer({ selectedText, top, left, canCut: selectionHasEditableTarget(range) });
    }, 0);
  };

  const closeInlineComposer = () => {
    setInlineComposer(null);
    selectedRangeRef.current = null;
  };

  const clearInlineSelection = () => {
    window.getSelection()?.removeAllRanges();
    selectedRangeRef.current = null;
  };

  const copyInlineSelection = async () => {
    if (!inlineComposer) return;

    try {
      await copyTextToClipboard(inlineComposer.selectedText);
      toast.success("Copied selection");
      closeInlineComposer();
      clearInlineSelection();
    } catch (error) {
      console.error("copy selection", error);
      toast.error("Couldn't copy selection");
    }
  };

  const cutInlineSelection = () => {
    if (!inlineComposer?.canCut || !selectedRangeRef.current) return;

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(selectedRangeRef.current);
    const cut = document.execCommand("cut");

    if (cut) {
      toast.success("Cut selection");
      closeInlineComposer();
      clearInlineSelection();
    } else {
      toast.error("Couldn't cut selection");
    }
  };

  const submitInlinePrompt = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!inlineComposer) return;

    const prompt = inlineInput.trim();
    if (!prompt) return;

    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const thread: InlineThread = {
      id,
      selectedText: inlineComposer.selectedText,
      prompt,
      response: "",
      collapsed: false,
      loading: true,
    };

    setInlineThreads((current) => [...current, thread]);
    closeInlineComposer();
    setInlineInput("");
    window.getSelection()?.removeAllRanges();
    streamInlineAnswer(id, thread.selectedText, prompt);
  };

  const renderInlineComposerForm = (placement: "inline" | "floating") => {
    if (!inlineComposer) return null;

    return (
      <form
        ref={placement === "floating" ? inlineComposerRef : undefined}
        onSubmit={submitInlinePrompt}
        style={
          placement === "floating"
            ? { top: inlineComposer.top, left: inlineComposer.left }
            : undefined
        }
        className={
          placement === "floating"
            ? "ai-inline-composer fixed z-50 hidden w-[320px] flex-col gap-1.5 rounded-xl border border-border/70 bg-background/95 p-2 shadow-[0_18px_50px_rgba(0,0,0,0.16)] backdrop-blur-xl md:flex"
            : "ai-inline-composer my-3 flex max-h-[42dvh] w-full flex-col gap-1.5 rounded-2xl border border-border/70 bg-background/95 p-2 shadow-[0_12px_34px_rgba(0,0,0,0.14)] backdrop-blur-xl md:hidden"
        }
      >
        <div className="max-h-16 overflow-y-auto border-b border-border/50 px-2 py-1 text-[11px] italic leading-normal text-muted-foreground select-none">
          "{inlineComposer.selectedText.replace(/â€”/g, " - ")}"
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Copy selection"
            aria-label="Copy selection"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => void copyInlineSelection()}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={
              inlineComposer.canCut ? "Cut selection" : "Cut is only available in editable text"
            }
            aria-label="Cut selection"
            onPointerDown={(event) => event.preventDefault()}
            onClick={cutInlineSelection}
            disabled={!inlineComposer.canCut}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Scissors className="h-3.5 w-3.5" />
          </button>
          <input
            autoFocus={placement === "floating"}
            value={inlineInput}
            onChange={(event) => setInlineInput(event.target.value)}
            placeholder="Ask about this..."
            // gd-composer-field: this input IS the bar, so it must not take the
            // skins' "inputs are wells" fill (see styles.css) - without it the
            // dark theme painted it --surface inside a --background bar.
            className="gd-composer-field min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="submit"
            title="Send inline question"
            aria-label="Send inline question"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-45"
            disabled={!inlineInput.trim()}
          >
            <Send className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Dismiss"
            aria-label="Dismiss"
            onClick={closeInlineComposer}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    );
  };

  const renderInlineMarkdown = () => {
    if (!displayContent) {
      // An activity log of the work, not a skeleton that draws a fake answer.
      // Collapsed by default; the chevron opens the real file names. The
      // sub-rows are only honest because `documentNames` carries the student's
      // own titles down - without it the timeline still renders, just bare.
      return (
        <AnswerTimelineLoader
          grounded={Boolean(hasDocuments)}
          documentNames={documentNames}
          webSearch={webSearch}
          serverSteps={serverSteps}
        />
      );
    }

    // Wrap detected key terms in dotted-underline lookup buttons. `termUsed` is
    // shared across every markdown segment of THIS answer so each term is only
    // underlined on its first occurrence (keeps the answer readable, not noisy).
    const termUsed = new Set<string>();
    const termComponents: Components = {
      // A ```mermaid fenced block renders as an inline diagram instead of code.
      pre({ node, children, ...props }) {
        void node;
        const first = Children.toArray(children)[0];
        if (isValidElement(first)) {
          const cls = (first.props as { className?: string }).className ?? "";
          if (/\blanguage-mermaid\b/.test(cls)) {
            const codeText = nodeToPlainText(
              (first.props as { children?: ReactNode }).children,
            ).trim();
            if (codeText) return <MermaidDiagram code={codeText} streaming={streaming} />;
          }
        }
        return <pre {...props}>{children}</pre>;
      },
      // Every paragraph gets key-term wrapping (a no-op when there are no
      // terms), so this is safe whether or not termRegex is set.
      p({ node, children, ...props }) {
        void node;
        return (
          <p {...props}>{wrapTermsInChildren(children, termRegex, termUsed, handleTermClick)}</p>
        );
      },
      ...(termRegex
        ? {
            li({ node, children, ...props }) {
              void node;
              return (
                <li {...props}>
                  {wrapTermsInChildren(children, termRegex, termUsed, handleTermClick)}
                </li>
              );
            },
            td({ node, children, ...props }) {
              void node;
              return (
                <td {...props}>
                  {wrapTermsInChildren(children, termRegex, termUsed, handleTermClick)}
                </td>
              );
            },
            th({ node, children, ...props }) {
              void node;
              return (
                <th {...props}>
                  {wrapTermsInChildren(children, termRegex, termUsed, handleTermClick)}
                </th>
              );
            },
            blockquote({ node, children, ...props }) {
              void node;
              return (
                <blockquote {...props}>
                  {wrapTermsInChildren(children, termRegex, termUsed, handleTermClick)}
                </blockquote>
              );
            },
          }
        : {}),
    };
    const renderMd = (content: string, key?: string) => (
      <ReactMarkdown key={key} remarkPlugins={REMARK_PLUGINS} components={termComponents}>
        {content}
      </ReactMarkdown>
    );

    if (!inlineThreads.length && !inlineComposer) {
      return renderMd(displayContent);
    }

    const ordered = [
      ...inlineThreads.map((thread, order) => ({
        kind: "thread" as const,
        key: thread.id,
        selectedText: thread.selectedText,
        thread,
        order,
        position: displayContent.indexOf(thread.selectedText),
      })),
      ...(inlineComposer
        ? [
            {
              kind: "composer" as const,
              key: "active-composer",
              selectedText: inlineComposer.selectedText,
              order: inlineThreads.length,
              position: displayContent.indexOf(inlineComposer.selectedText),
            },
          ]
        : []),
    ].sort((a, b) => {
      if (a.position === b.position) return a.order - b.order;
      if (a.position === -1) return 1;
      if (b.position === -1) return -1;
      return a.position - b.position;
    });
    const rendered: ReactNode[] = [];
    const unattached: InlineThread[] = [];
    let cursor = 0;

    for (let index = 0; index < ordered.length; index += 1) {
      const item = ordered[index];
      const { position } = item;
      if (position === -1 || position < cursor) {
        if (item.kind === "thread") unattached.push(item.thread);
        continue;
      }

      if (position > cursor) {
        rendered.push(renderMd(displayContent.slice(cursor, position), `before-${item.key}`));
      }

      const anchoredItems = [item];
      while (
        index + 1 < ordered.length &&
        ordered[index + 1].position === position &&
        ordered[index + 1].selectedText === item.selectedText
      ) {
        index += 1;
        anchoredItems.push(ordered[index]);
      }

      rendered.push(
        <mark key={`mark-${item.key}`} className="ai-inline-selection">
          {displayContent.slice(position, position + item.selectedText.length)}
        </mark>,
      );
      anchoredItems.forEach((anchoredItem) => {
        if (anchoredItem.kind === "composer") {
          rendered.push(
            <div key="active-inline-composer">{renderInlineComposerForm("inline")}</div>,
          );
          return;
        }

        const anchoredThread = anchoredItem.thread;
        rendered.push(
          <InlineThreadView
            key={anchoredThread.id}
            thread={anchoredThread}
            onToggle={() =>
              setInlineThreads((current) =>
                current.map((item) =>
                  item.id === anchoredThread.id ? { ...item, collapsed: !item.collapsed } : item,
                ),
              )
            }
            onRegenerate={() =>
              streamInlineAnswer(
                anchoredThread.id,
                anchoredThread.selectedText,
                anchoredThread.prompt,
              )
            }
            onDelete={() =>
              setInlineThreads((current) => current.filter((item) => item.id !== anchoredThread.id))
            }
          />,
        );
      });
      cursor = position + item.selectedText.length;
    }

    if (cursor < displayContent.length) {
      rendered.push(renderMd(displayContent.slice(cursor), "after-inline-threads"));
    }

    if (unattached.length) {
      rendered.push(
        <div key="unattached-inline-threads" className="mt-4 space-y-3">
          {unattached.map((thread) => (
            <InlineThreadView
              key={thread.id}
              thread={thread}
              onToggle={() =>
                setInlineThreads((current) =>
                  current.map((item) =>
                    item.id === thread.id ? { ...item, collapsed: !item.collapsed } : item,
                  ),
                )
              }
              onRegenerate={() => streamInlineAnswer(thread.id, thread.selectedText, thread.prompt)}
              onDelete={() =>
                setInlineThreads((current) => current.filter((item) => item.id !== thread.id))
              }
            />
          ))}
        </div>,
      );
    }

    if (inlineComposer && displayContent.indexOf(inlineComposer.selectedText) === -1) {
      rendered.push(
        <div key="unattached-inline-composer">{renderInlineComposerForm("inline")}</div>,
      );
    }

    return rendered;
  };

  if (msg.role === "user") {
    const startEdit = () => {
      if (!canEdit) return;
      setEditDraft(msg.content);
      setIsEditing(true);
    };
    const cancelEdit = () => {
      setIsEditing(false);
      setEditDraft(msg.content);
    };
    const saveEdit = () => {
      const trimmed = editDraft.trim();
      if (!trimmed) return;
      setIsEditing(false);
      if (trimmed !== msg.content) onEditUserMessage?.(index, trimmed);
    };

    if (isEditing) {
      return (
        <div className="flex justify-end">
          <div className="w-full max-w-[88%] rounded-2xl rounded-br-md border border-primary/40 bg-background px-3.5 py-2.5 shadow-sm sm:max-w-[85%] sm:px-4">
            <textarea
              ref={editTextareaRef}
              autoFocus
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  saveEdit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
              rows={1}
              className="gd-composer-field min-h-[24px] max-h-[240px] w-full resize-none bg-transparent text-sm leading-relaxed text-foreground outline-none"
              style={{ height: "auto" }}
              onInput={(e) => {
                const t = e.currentTarget;
                t.style.height = "auto";
                t.style.height = Math.min(t.scrollHeight, 240) + "px";
              }}
            />
            <div className="mt-2 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={cancelEdit}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <X className="h-3 w-3" />
                Cancel
              </button>
              <button
                type="button"
                onClick={saveEdit}
                disabled={!editDraft.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                <Check className="h-3 w-3" />
                Save
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="group/user flex items-start gap-2">
        {canEdit && onEditUserMessage && (
          <button
            type="button"
            onClick={startEdit}
            title="Edit message"
            aria-label="Edit message"
            className="order-2 mt-5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground opacity-100 transition-opacity hover:bg-pop/10 hover:text-pop focus-visible:opacity-100 sm:opacity-0 sm:group-hover/user:opacity-100"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
        <div className="max-w-[760px] flex-1 rounded-2xl border border-border/60 bg-foreground/[0.02] px-4 py-3 text-[15px] leading-relaxed text-foreground break-words">
          {msg.content}
        </div>
      </div>
    );
  }
  return (
    // Full-width answer column, ChatGPT-style: no per-response avatar/logo gutter.
    <div className="group">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold tracking-[-0.01em] text-foreground/80">
            <span
              className="inline-grid h-5 w-5 place-items-center rounded-md shadow-pop"
              style={{ background: "var(--gradient-pop)" }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-white" />
            </span>
            G&amp;D
          </span>
          {msg.source && msg.source !== "general" && <SourceBadge source={msg.source} />}
          {msg.webSources?.length ? <WebSourceBadge count={msg.webSources.length} /> : null}
        </div>
        {sourceKey && !streaming && (
          <div className="gd-plate-key">
            <span className="gd-plate-key-num">1</span>
            <span className="gd-plate-key-label">Source</span>
            <span className="gd-plate-key-value">{sourceKey}</span>
          </div>
        )}
        <div
          ref={contentRef}
          onMouseUp={openInlineComposer}
          onKeyUp={openInlineComposer}
          onTouchEnd={openInlineComposer}
          className="ai-response-document medai-prose text-[16px]"
        >
          {renderInlineMarkdown()}
        </div>
        {termPopover && (
          <div
            className="ai-term-popover fixed z-50 w-[min(320px,calc(100vw-24px))] rounded-xl border border-border/70 bg-background/95 p-3 shadow-[0_18px_50px_rgba(0,0,0,0.16)] backdrop-blur-xl"
            style={{ top: termPopover.top, left: termPopover.left }}
            role="dialog"
            aria-label={`About ${termPopover.term}`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-foreground">{termPopover.term}</span>
              <button
                type="button"
                onClick={closeTermPopover}
                aria-label="Close"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {termState?.error ? (
              <p className="text-[12px] text-muted-foreground">
                Couldn't look that up right now.{" "}
                <a
                  className="text-primary underline"
                  href={`https://www.google.com/search?q=${encodeURIComponent(termPopover.term)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open web search
                </a>
              </p>
            ) : termState?.text ? (
              <p className="text-[12.5px] leading-relaxed text-foreground/90">{termState.text}</p>
            ) : (
              <div className="flex items-center gap-2 py-1 text-[12px] text-muted-foreground">
                <span className="gd-loading-bar w-24" />
                Searching the web...
              </div>
            )}
            {termState?.sources?.length ? (
              <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border/50 pt-2">
                {termState.sources.slice(0, 3).map((source, index) => (
                  <a
                    key={`${source.url}-${index}`}
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <ExternalLink className="h-2.5 w-2.5" />
                    <span className="max-w-[150px] truncate">{source.title || source.url}</span>
                  </a>
                ))}
              </div>
            ) : null}
          </div>
        )}
        {inlineComposer && (
          <form
            ref={inlineComposerRef}
            onSubmit={submitInlinePrompt}
            style={{ top: inlineComposer.top, left: inlineComposer.left }}
            className="ai-inline-composer fixed z-50 hidden w-[320px] flex-col gap-1.5 rounded-xl border border-border/70 bg-background/95 p-2 shadow-[0_18px_50px_rgba(0,0,0,0.16)] backdrop-blur-xl md:flex"
          >
            <div className="text-[11px] text-muted-foreground px-2 py-1 max-h-16 overflow-y-auto border-b border-border/50 italic select-none leading-normal">
              "{inlineComposer.selectedText.replace(/—/g, " - ")}"
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Copy selection"
                aria-label="Copy selection"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void copyInlineSelection()}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title={
                  inlineComposer.canCut ? "Cut selection" : "Cut is only available in editable text"
                }
                aria-label="Cut selection"
                onPointerDown={(event) => event.preventDefault()}
                onClick={cutInlineSelection}
                disabled={!inlineComposer.canCut}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Scissors className="h-3.5 w-3.5" />
              </button>
              <input
                autoFocus
                value={inlineInput}
                onChange={(event) => setInlineInput(event.target.value)}
                placeholder="Ask about this..."
                className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <button
                type="submit"
                title="Send inline question"
                aria-label="Send inline question"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-45"
                disabled={!inlineInput.trim()}
              >
                <Send className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="Dismiss"
                aria-label="Dismiss"
                onClick={closeInlineComposer}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        )}
        {displayContent && !streaming && (
          <div className="mt-2 flex items-center gap-1">
            <button
              type="button"
              onClick={async () => {
                try {
                  await copyTextToClipboard(cleanedContent);
                  setAnswerCopied(true);
                  window.setTimeout(() => setAnswerCopied(false), 1800);
                } catch {
                  toast.error("Couldn't copy — try again.");
                }
              }}
              title="Copy this answer"
              aria-label="Copy this answer"
              className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
            >
              {answerCopied ? (
                <Check className="h-3.5 w-3.5 text-pop" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {answerCopied ? "Copied" : "Copy"}
            </button>
            {canSpeak && (
              <button
                type="button"
                onClick={() => {
                  if (speaking) {
                    window.speechSynthesis.cancel();
                    setSpeaking(false);
                    return;
                  }

                  const utterance = new SpeechSynthesisUtterance(textForSpeech(cleanedContent));
                  utterance.onend = () => setSpeaking(false);
                  utterance.onerror = () => setSpeaking(false);
                  window.speechSynthesis.cancel();
                  setSpeaking(true);
                  window.speechSynthesis.speak(utterance);
                }}
                title={speaking ? "Stop reading" : "Read answer aloud"}
                aria-pressed={speaking}
                className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <Volume2 className="h-3.5 w-3.5" />
                {speaking ? "Stop" : "Listen"}
              </button>
            )}
            {isLast && canEdit && onRegenerate && (
              <button
                type="button"
                onClick={() => onRegenerate(index)}
                title="Answer this again"
                aria-label="Answer this again"
                className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Redo
              </button>
            )}
          </div>
        )}
        {isNotesAnswer && displayContent && !streaming && pdfState !== "dismissed" && (
          <div className="mt-3 rounded-xl border border-pop/25 bg-pop/[0.05] px-3 py-2.5">
            {pdfState === "ready" && pdfFile ? (
              <Suspense
                fallback={
                  <div className="flex items-center gap-2 py-6 text-[12px] text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Opening preview…
                  </div>
                }
              >
                <PdfPreview
                  bytes={pdfFile.bytes}
                  filename={pdfFile.filename}
                  title={pdfFile.title}
                  saved={pdfSaved}
                  onDownload={saveNotesPdf}
                  onDismiss={() => setPdfState("dismissed")}
                />
              </Suspense>
            ) : (
              <>
                <div className="flex items-start gap-2">
                  <NotebookPen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pop" />
                  <p className="text-[12.5px] leading-snug text-foreground">
                    These are full notes. Want them as a PDF you can print or revise offline?
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={buildNotesPreview}
                    disabled={pdfState === "building"}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-pop px-2.5 py-1 text-[12px] font-medium text-pop-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
                  >
                    <FileDown className="h-3.5 w-3.5" />
                    {pdfState === "building" ? "Building PDF…" : "Yes, show me the PDF"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfState("dismissed")}
                    disabled={pdfState === "building"}
                    className="rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-60"
                  >
                    Not now
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {htmlAnimation && <VisualPreview html={htmlAnimation} />}
        <WebSourceIcons sources={msg.webSources} />
        {msg.versions && msg.versions.length > 1 && (
          <div className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
            <button
              type="button"
              onClick={() => onVersionChange?.(index, Math.max(0, (msg.activeVersion ?? 0) - 1))}
              disabled={(msg.activeVersion ?? 0) <= 0}
              title="Previous answer"
              aria-label="Previous answer"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="tabular-nums select-none">
              {(msg.activeVersion ?? 0) + 1} / {msg.versions.length}
            </span>
            <button
              type="button"
              onClick={() =>
                onVersionChange?.(
                  index,
                  Math.min(msg.versions!.length - 1, (msg.activeVersion ?? 0) + 1),
                )
              }
              disabled={(msg.activeVersion ?? 0) >= msg.versions.length - 1}
              title="Next answer"
              aria-label="Next answer"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// The whole point of the exercise. Without this, the reveal loop's ~83
// re-renders a second each re-rendered every bubble in the transcript, and each
// bubble re-parsed its entire content through ReactMarkdown (remark -> mdast ->
// hast -> React elements). Memoised, only the message whose object actually
// changed - the one being streamed - does any work per tick.
//
// Default shallow compare on purpose; see the note at the call site for why a
// custom comparator is a trap here.
const Message = memo(MessageBody);

function InlineThreadView({
  thread,
  onToggle,
  onRegenerate,
  onDelete,
}: {
  thread: InlineThread;
  onToggle: () => void;
  onRegenerate: () => void;
  onDelete: () => void;
}) {
  return (
    <aside className="ai-inline-thread my-3" aria-live={thread.loading ? "polite" : "off"}>
      <div className="mb-2 flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={onToggle}
          title={thread.collapsed ? "Expand inline response" : "Collapse inline response"}
          aria-label={thread.collapsed ? "Expand inline response" : "Collapse inline response"}
          className="inline-flex min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
        >
          {thread.collapsed ? (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="truncate">{thread.prompt.replace(/—/g, " - ")}</span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onRegenerate}
            title="Regenerate inline response"
            aria-label="Regenerate inline response"
            disabled={thread.loading}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            title="Delete inline response"
            aria-label="Delete inline response"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {!thread.collapsed && (
        <div className="pl-3">
          <blockquote className="ai-inline-quote">
            {thread.selectedText.replace(/—/g, " - ")}
          </blockquote>
          {thread.error ? (
            <p className="text-sm text-destructive">{thread.error}</p>
          ) : thread.response ? (
            <div className="medai-prose text-sm">
              <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                {thread.response.replace(/—/g, " - ")}
              </ReactMarkdown>
            </div>
          ) : (
            <div className="flex flex-col gap-2 py-1.5" aria-busy="true">
              <span className="text-xs font-medium text-muted-foreground">Thinking inline</span>
              <span className="gd-loading-bar" />
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
