// The text of the slides or pages a practice question cites, for "Show me the
// slides" (questions v2). Read from the student's own stored chunks (RLS keeps
// it to their files), so it shows exactly what the question was written from.
// Slide decks are stamped "[Slide 26]", PDFs "[Page 4 | Book page 2]".
import { primeDedupSchema } from "@/lib/content-hash";
import { findFile } from "@/lib/page-text";
import { db } from "@/lib/studybody-data";

export interface CitedSlide {
  file: string;
  label: string; // "Slide 26"
  text: string;
}

type Ref = { file?: string; page?: string };

/** "Slides 26-27", "Slide 26, Slide 27", "Page 4" -> ["slide 26", "slide 27"] */
export function refLabels(page: string): string[] {
  const p = page.toLowerCase().trim();
  const kind = p.startsWith("page") ? "page" : p.startsWith("slide") ? "slide" : p.split(/\s+/)[0];
  const nums = (p.match(/\d+/g) || []).map(Number);
  if (nums.length === 2 && /[-–]/.test(p) && nums[1] > nums[0] && nums[1] - nums[0] < 10)
    return Array.from({ length: nums[1] - nums[0] + 1 }, (_, i) => `${kind} ${nums[0] + i}`);
  return nums.length ? nums.map((n) => `${kind} ${n}`) : [p];
}

/** Every "[Slide 26]" / "[Page 4 | ...]" section in a chunk's text, keyed "slide 26". */
export function sectionsOf(content: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const piece of content.split(/\n(?=\[(?:Slide|Page)\s+\d+[^\]]*\])/i)) {
    const m = piece.trim().match(/^\[((?:Slide|Page)\s+\d+)[^\]]*\]/i);
    if (!m) continue;
    const key = m[1].toLowerCase().replace(/\s+/g, " ");
    const body = piece.trim().slice(m[0].length).trim();
    if (body.length > (out.get(key)?.length ?? 0)) out.set(key, body);
  }
  return out;
}

export async function loadCitedSlides(refs: Ref[]): Promise<CitedSlide[]> {
  const out: CitedSlide[] = [];
  const seen = new Set<string>();
  const table = (await primeDedupSchema()) ? "document_chunks_effective" : "document_chunks";
  const sectionsByDoc = new Map<string, Map<string, string>>();
  for (const r of refs) {
    if (!r.file) continue;
    const file = await findFile(r.file);
    if (!file) continue;
    let sections = sectionsByDoc.get(file.id);
    if (!sections) {
      const { data } = await db.from(table).select("content").eq("document_id", file.id);
      sections = new Map();
      for (const c of (data ?? []) as { content: string }[])
        for (const [k, v] of sectionsOf(c.content || ""))
          if (v.length > (sections.get(k)?.length ?? 0)) sections.set(k, v);
      sectionsByDoc.set(file.id, sections);
    }
    for (const key of refLabels(r.page ?? "")) {
      const text = sections.get(key);
      const id = `${file.id}|${key}`;
      if (!text || seen.has(id)) continue;
      seen.add(id);
      out.push({ file: file.file_name, label: key.replace(/^\w/, (c) => c.toUpperCase()), text });
    }
  }
  return out;
}
