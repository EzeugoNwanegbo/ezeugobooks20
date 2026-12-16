// Textbook sharing (2026-12-16). See
// supabase/migrations/20261216120000_textbook_sharing.sql for the rules.
//
// Every call fails soft: until that migration is applied the functions do not
// exist, and the library must keep uploading exactly as before.

import { supabase } from "@/integrations/supabase/client";

/** Extra AI credits a day for sharing - keep in step with textbook_share_bonus(). */
export const SHARE_BONUS_PER_DAY = 5;
/** Smallest file that counts as a textbook - keep in step with textbook_min_pages(). */
export const TEXTBOOK_MIN_PAGES = 100;

/** A book's identity by name. Mirrors public.textbook_key() in SQL. */
export function textbookKey(name: string): string {
  return (name.split(" -- ")[0] ?? "")
    .replace(/\.(pdf|pptx?|docx?|txt|epub)$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export type SharedTextbook = {
  id: string;
  file_name: string;
  page_count: number | null;
  in_my_library: boolean;
};

export async function setTextbookSharing(on: boolean): Promise<string | null> {
  const { error } = await supabase.rpc("set_textbook_sharing" as never, { p_on: on } as never);
  if (!error) return null;
  return /function|schema cache/i.test(error.message)
    ? "Textbook sharing isn't switched on yet. Try again later."
    : error.message;
}

/** Share a just-saved upload if it qualifies. Silent: never blocks a save. */
export async function shareMyTextbook(documentId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc(
    "share_my_textbook" as never,
    { p_document_id: documentId } as never,
  );
  return !error && Boolean(data);
}

export async function findSharedTextbooks(query: string): Promise<SharedTextbook[]> {
  const { data, error } = await supabase.rpc(
    "find_shared_textbooks" as never,
    { p_query: query } as never,
  );
  if (error) return [];
  return (data as SharedTextbook[] | null) ?? [];
}

/** The shared book with exactly this file's name, if G&D already has it. */
export async function sharedMatchFor(fileName: string): Promise<SharedTextbook | null> {
  const key = textbookKey(fileName);
  if (key.length < 8) return null;
  const rows = await findSharedTextbooks(fileName.split(" -- ")[0]!.replace(/\.[a-z]+$/i, ""));
  return rows.find((row) => textbookKey(row.file_name) === key) ?? null;
}

/** Copy a shared book into the student's library. Returns the new document id. */
export async function addSharedTextbook(
  libraryId: string,
  folderId: string | null = null,
): Promise<string> {
  const { data, error } = await supabase.rpc(
    "add_shared_textbook" as never,
    { p_library_id: libraryId, p_folder_id: folderId } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as string;
}
