-- Textbook sharing (2026-12-16, owner's design):
--   * A student may opt in to sharing the TEXTBOOKS they upload (100+ pages;
--     notes, slides and past papers stay private). Opting in earns extra AI
--     credits every day, through the existing cookie_grants mechanism.
--   * An opted-in student's textbook goes straight into the shared library
--     (library_documents, status 'approved'), which every student's chat already
--     searches, and which students can now search by name and add to their own
--     library without uploading.
--   * The shared copy belongs to G&D (library_document_chunks), not to the
--     uploader: deleting the upload later does not take the book away from
--     students who added it. Admins remove a book by deleting or un-approving
--     its library_documents row (takedown requests).
-- Students never receive a file: only the stored text, used for search,
-- answers and the page reader.

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS share_textbooks BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS share_textbooks_at TIMESTAMPTZ;

-- The daily credit bonus for sharing, in one place.
CREATE OR REPLACE FUNCTION public.textbook_share_bonus()
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$ SELECT 5 $$;

-- The smallest file that counts as a textbook.
CREATE OR REPLACE FUNCTION public.textbook_min_pages()
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$ SELECT 100 $$;

-- A book's identity by name: library-site tails (" -- Author -- (WeLib.org)"),
-- the extension, case and punctuation dropped. Mirrors the app's nameKey.
CREATE OR REPLACE FUNCTION public.textbook_key(p_name TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(
    lower(regexp_replace(split_part(coalesce(p_name, ''), ' -- ', 1),
                         '\.(pdf|pptx?|docx?|txt|epub)$', '', 'i')),
    '[^a-z0-9]', '', 'g')
$$;

CREATE INDEX IF NOT EXISTS idx_library_documents_source
  ON public.library_documents (source_document_id);

-- ── Turn sharing on or off for the signed-in student ───────────────────────
CREATE OR REPLACE FUNCTION public.set_textbook_sharing(p_on BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user  UUID := auth.uid();
  v_today DATE := (now() AT TIME ZONE 'utc')::DATE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;

  UPDATE public.user_profiles
  SET share_textbooks = p_on,
      share_textbooks_at = CASE WHEN p_on THEN now() ELSE share_textbooks_at END
  WHERE id = v_user;

  IF p_on THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.cookie_grants
      WHERE user_id = v_user AND note = 'textbook_sharing'
        AND starts_on <= v_today AND (ends_on IS NULL OR ends_on >= v_today)
    ) THEN
      INSERT INTO public.cookie_grants (user_id, extra_per_day, starts_on, note)
      VALUES (v_user, public.textbook_share_bonus(), v_today, 'textbook_sharing');
    END IF;
  ELSE
    -- Ends yesterday, so the bonus stops counting today: switching off and on
    -- again cannot stack two grants on one day.
    UPDATE public.cookie_grants
    SET ends_on = v_today - 1
    WHERE user_id = v_user AND note = 'textbook_sharing'
      AND (ends_on IS NULL OR ends_on >= v_today);
  END IF;

  RETURN p_on;
END $$;

-- ── Share one of the caller's own textbooks ─────────────────────────────────
-- Returns the shared library id, or NULL when the document does not qualify
-- (not theirs, not opted in, under 100 pages, not finished, no chunks).
-- Idempotent: a book already shared under the same name is not copied again.
CREATE OR REPLACE FUNCTION public.share_my_textbook(p_document_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user   UUID := auth.uid();
  d        public.documents%ROWTYPE;
  v_source UUID;
  v_lib    UUID;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = v_user AND share_textbooks) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO d FROM public.documents WHERE id = p_document_id AND user_id = v_user;
  IF NOT FOUND
     OR coalesce(d.page_count, 0) < public.textbook_min_pages()
     OR coalesce(d.extract_status, 'ready') <> 'ready' THEN
    RETURN NULL;
  END IF;

  SELECT ld.id INTO v_lib
  FROM public.library_documents ld
  WHERE ld.status = 'approved'
    AND (ld.source_document_id = d.id
         OR public.textbook_key(ld.file_name) = public.textbook_key(d.file_name))
  LIMIT 1;
  IF v_lib IS NOT NULL THEN
    RETURN v_lib;
  END IF;

  v_source := coalesce(d.canonical_document_id, d.id);
  IF NOT EXISTS (SELECT 1 FROM public.document_chunks WHERE document_id = v_source) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.library_documents
    (title, file_name, file_type, file_size, page_count, status,
     submitted_by, source_document_id, rights_note, reviewed_at)
  VALUES
    (d.file_name, d.file_name, d.file_type, d.file_size, d.page_count, 'approved',
     v_user, d.id, 'Shared automatically: the uploader opted in to textbook sharing.', now())
  RETURNING id INTO v_lib;

  INSERT INTO public.library_document_chunks
    (library_document_id, discipline, chunk_index, page_start, page_end,
     content, token_estimate, embedding)
  SELECT v_lib, NULL, dc.chunk_index, dc.page_start, dc.page_end,
         dc.content, dc.token_estimate, dc.embedding
  FROM public.document_chunks dc
  WHERE dc.document_id = v_source;

  RETURN v_lib;
END $$;

-- Embeddings are added to an upload's chunks in the background after it is
-- saved, usually after it was shared. Carry them over to the shared copy so
-- the shared book gains meaning-based search too.
CREATE OR REPLACE FUNCTION public.sync_shared_chunk_embedding()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.library_document_chunks lc
  SET embedding = NEW.embedding
  FROM public.library_documents ld
  WHERE ld.source_document_id = NEW.document_id
    AND lc.library_document_id = ld.id
    AND lc.chunk_index = NEW.chunk_index
    AND lc.embedding IS DISTINCT FROM NEW.embedding;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_sync_shared_chunk_embedding ON public.document_chunks;
CREATE TRIGGER trg_sync_shared_chunk_embedding
AFTER UPDATE OF embedding ON public.document_chunks
FOR EACH ROW WHEN (NEW.embedding IS NOT NULL)
EXECUTE FUNCTION public.sync_shared_chunk_embedding();

-- ── Find shared textbooks by name ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.find_shared_textbooks(p_query TEXT)
RETURNS TABLE (id UUID, file_name TEXT, page_count INTEGER, in_my_library BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ld.id, ld.file_name, ld.page_count,
         EXISTS (
           SELECT 1 FROM public.documents d
           WHERE d.user_id = auth.uid()
             AND public.textbook_key(d.file_name) = public.textbook_key(ld.file_name)
         ) AS in_my_library
  FROM public.library_documents ld
  WHERE auth.uid() IS NOT NULL
    AND ld.status = 'approved'
    AND (
      coalesce(btrim(p_query), '') = ''
      OR ld.file_name ILIKE '%' || btrim(p_query) || '%'
      OR public.textbook_key(ld.file_name) LIKE '%' || public.textbook_key(p_query) || '%'
    )
  ORDER BY ld.created_at DESC
  LIMIT 30
$$;

-- ── Add a shared textbook to the caller's own library ───────────────────────
-- Copies the shared text into a normal documents row, so every feature (chat,
-- page reader, practice, Last Minute) treats it exactly like an upload.
CREATE OR REPLACE FUNCTION public.add_shared_textbook(p_library_id UUID, p_folder_id UUID DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user UUID := auth.uid();
  ld     public.library_documents%ROWTYPE;
  v_doc  UUID;
  v_text TEXT;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;

  SELECT * INTO ld FROM public.library_documents WHERE id = p_library_id AND status = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That book is no longer available.';
  END IF;

  SELECT id INTO v_doc FROM public.documents
  WHERE user_id = v_user AND public.textbook_key(file_name) = public.textbook_key(ld.file_name)
  LIMIT 1;
  IF v_doc IS NOT NULL THEN
    RETURN v_doc;
  END IF;

  IF p_folder_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.folders WHERE id = p_folder_id AND user_id = v_user) THEN
    p_folder_id := NULL;
  END IF;

  SELECT string_agg(content, E'\n\n' ORDER BY chunk_index) INTO v_text
  FROM public.library_document_chunks WHERE library_document_id = ld.id;

  INSERT INTO public.documents
    (user_id, file_name, storage_path, file_type, file_size, page_count,
     extracted_text, folder_id, extract_status)
  VALUES
    (v_user, ld.file_name, 'shared-library/' || ld.id::TEXT,
     coalesce(ld.file_type, 'application/pdf'), ld.file_size, ld.page_count,
     v_text, p_folder_id, 'ready')
  RETURNING id INTO v_doc;

  INSERT INTO public.document_chunks
    (document_id, user_id, chunk_index, page_start, page_end, content, token_estimate, embedding)
  SELECT v_doc, v_user, lc.chunk_index, lc.page_start, lc.page_end,
         lc.content, lc.token_estimate, lc.embedding
  FROM public.library_document_chunks lc
  WHERE lc.library_document_id = ld.id;

  RETURN v_doc;
END $$;

REVOKE ALL ON FUNCTION public.set_textbook_sharing(BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.share_my_textbook(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.find_shared_textbooks(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.add_shared_textbook(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_textbook_sharing(BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.share_my_textbook(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.find_shared_textbooks(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_shared_textbook(UUID, UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.sync_shared_chunk_embedding() FROM PUBLIC, anon, authenticated;
