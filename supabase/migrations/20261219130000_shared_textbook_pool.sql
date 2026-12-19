-- Shared textbook pool (2026-12-19). One stored copy of each identical
-- textbook, shared by every student who has it, instead of a private copy each.
--
-- Built from sections 1-5 of 20260808120000_dedup_document_chunks_schema.sql
-- (the pool tables, the link columns, RLS and helpers), which were never
-- applied. Sections 6-8 of that file are NOT used: the live search functions
-- were improved after August (phrase matching) and that file would have undone
-- it. Instead the live definitions are rewritten below, unchanged except that
-- a document linked to the pool reads its chunks from the pool.
--
-- documents.canonical_document_id is kept (every row is NULL); functions still
-- honour it so nothing that reads it breaks.
--
-- A student only ever links to a pooled book by holding byte-identical text
-- (same content_hash), so pooling gives nobody access to anything new.
-- ─── 1. The pool ──────────────────────────────────────────────────────────────
--
-- Owner-less by construction, exactly like library_documents /
-- library_document_chunks: no user_id column exists, so there is no value any
-- cascade could match and no row any student's RLS could claim.
--
-- WHAT IT IS NOT: it is not the shared library, and it deliberately does not
-- reuse those tables. The two look alike and mean opposite things.
--
--   library_documents  = REDISTRIBUTION. An admin decided this book may be
--                        handed to students who never had it. Discipline-scoped,
--                        moderated, discoverable, searched by everyone.
--   pool_documents     = DE-DUPLICATION. One stored copy of content that several
--                        students each already possess. Not discoverable, not
--                        scoped, searched only by the students who linked to it.
--
-- Three concrete reasons the library cannot double as the pool:
--   * Its RLS reads `status = 'approved'`. Pool rows would have to be approved
--     to be readable, which would silently redistribute every shared upload to a
--     whole discipline with no review - the exact decision the library exists to
--     keep in the owner's hands. Leaving them 'pending' instead makes them
--     unreadable, so a second policy would be needed anyway, which is this table.
--   * promote_document_to_library() DELETEs every library_document_chunks row
--     for a library id before re-inserting. Pointed at a shared table, a
--     re-promotion would delete the chunk set that hundreds of linked students
--     are reading through. Separate tables make that class of accident
--     impossible rather than merely unlikely.
--   * The library is discipline-scoped; possession is not. Two students in
--     different disciplines can upload the same book, and the corpus the owner
--     recently emptied would have taken the pool with it (ON DELETE CASCADE).
--
-- WHAT THIS MEANS FOR ADMIN APPROVAL: nothing changes. /app/admin still lists
-- library_documents submissions, still approves them, and
-- promote_document_to_library() still copies chunks into
-- library_document_chunks. The only difference is that the source chunks may now
-- live in the pool, which section 6 handles inside the function. Sharing into
-- the pool is NOT a library submission and never appears in the review queue -
-- it grants no student any content they did not already have, so there is
-- nothing for an admin to decide. A student who wants their book redistributed
-- still uses "Share with everyone" on the card, which is unchanged.
CREATE TABLE IF NOT EXISTS public.pool_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- THE IDENTITY KEY. One meaning, always: a fingerprint of the EXTRACTED TEXT
  -- as it is actually stored, never of the file bytes.
  --
  -- That choice is the whole safety argument. We are not trying to prove two
  -- uploaded PDFs were the same file - we cannot, the files were never stored,
  -- and it would be the wrong question anyway. We need the extracted text to be
  -- identical, because the text is the only thing we keep and the only thing
  -- search reads. If two documents produced byte-identical chunk text in the
  -- same order with the same page labels, then serving one student the other's
  -- chunks cannot change a single answer, citation or page number they see.
  -- (A file-byte hash would be worse on both counts: a re-saved or re-compressed
  -- PDF has different bytes and identical text, and identical bytes still say
  -- nothing about how a given extractor version chunked them.)
  --
  -- Exact format - the browser must reproduce this byte for byte, see
  -- src/lib/content-hash.ts:
  --
  --   'chunkset-sha256-v1:' || sha256hex( join('\n', lines) )
  --   where line_i = chunk_index || '|' || page_start || '|' || page_end || '|'
  --                                     || sha256hex(content)
  --   over all chunks of the document, ordered by chunk_index, with NULL page
  --   numbers rendered as the empty string.
  --
  -- Two deliberate details:
  --   * It hashes each chunk and then hashes the LINES, rather than hashing one
  --     giant string_agg of all the content. The result is just as decisive, but
  --     peak memory is a few KB per document instead of the whole book (a 6 MB
  --     textbook materialises a 6 MB text value per row under string_agg, and
  --     this database has no memory to spare). See document_chunkset_digest.
  --   * chunk_index and the page numbers are inside the hash, so a document with
  --     gaps, duplicated indexes or different page labels can never collide with
  --     a cleanly-extracted one even if the prose matches.
  --
  -- 'v1' is a version tag on the algorithm. If the chunker or the format ever
  -- changes, bump it rather than letting old and new hashes mingle.
  --
  -- UNIQUE is what makes the pool a pool: one stored copy per distinct content.
  content_hash TEXT NOT NULL UNIQUE,

  -- Display metadata only. Nothing resolves on these; two students may file the
  -- same book under different names and every consumer quotes the name on the
  -- CALLER'S documents row, never this one.
  file_name  TEXT NOT NULL,
  file_size  BIGINT,
  page_count INT,
  chunk_count INT NOT NULL DEFAULT 0,

  -- Credit, not ownership. ON DELETE SET NULL is the whole point: deleting the
  -- contributor's account erases who gave it, never what they gave. There is no
  -- path by which any auth.users row's deletion removes pooled content.
  contributed_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  contributed_at  TIMESTAMPTZ DEFAULT now(),
  created_at      TIMESTAMPTZ DEFAULT now(),

  -- Needed for the composite foreign key in section 2. Redundant with the PK
  -- and the UNIQUE above, and cheap; it exists so the FK has an index to point
  -- at, which is what lets the constraint be declarative.
  CONSTRAINT pool_documents_id_hash_key UNIQUE (id, content_hash)
);

COMMENT ON TABLE public.pool_documents IS
  'G&D-owned pool of de-duplicated chunk sets. Owner-less: no user_id, no cascade from auth.users. A student links to a row here only by presenting its content_hash, which means possessing its content.';

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.pool_document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_document_id UUID NOT NULL
    REFERENCES public.pool_documents(id) ON DELETE CASCADE,
  chunk_index INT NOT NULL,
  page_start INT,
  page_end INT,
  content TEXT NOT NULL,
  token_estimate INT,
  embedding vector(1536),
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (pool_document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_pool_chunks_doc
  ON public.pool_document_chunks(pool_document_id, chunk_index);

CREATE INDEX IF NOT EXISTS idx_pool_chunks_content_trgm
  ON public.pool_document_chunks USING gin (content gin_trgm_ops);

-- Semantic search over pooled books needs the same ANN index document_chunks
-- has. It costs space on an instance that has none to spare, which is only
-- acceptable because the same index on document_chunks gets smaller by more than
-- this one grows: the vectors move, they are not duplicated.
CREATE INDEX IF NOT EXISTS idx_pool_chunks_embedding_hnsw
  ON public.pool_document_chunks USING hnsw (embedding vector_cosine_ops);


-- ─── 2. The link, and why it needs no trigger ─────────────────────────────────

ALTER TABLE public.documents
  -- NULL = "my chunks are mine". Non-NULL = "read my chunks from that pool row".
  ADD COLUMN IF NOT EXISTS pooled_document_id UUID,
  -- The caller's own fingerprint. Set when a document's chunk set is complete
  -- and true of it; it is both the lookup key for "do we already store this?"
  -- and, below, the proof of possession that authorises the link.
  ADD COLUMN IF NOT EXISTS content_hash TEXT;

COMMENT ON COLUMN public.documents.pooled_document_id IS
  'NULL = this document owns its chunks in document_chunks. Non-NULL = its chunks are pool_document_chunks under that pool id. Settable only with a matching content_hash - see documents_pooled_link_fkey.';
COMMENT ON COLUMN public.documents.content_hash IS
  'chunkset-sha256-v1:<hex>. Fingerprint of the stored extracted text. Never a hash of the file bytes. Identical value = substituting one chunk set for the other is provably invisible to every consumer.';

-- THE SECURITY CHECK, AS A CONSTRAINT.
--
-- Replaces documents_canonical_guard entirely. To point at a pool row a student
-- must set content_hash to that row's fingerprint in the same row; the only ways
-- to know that value are to possess the same file and hash it, or to invert
-- SHA-256. Possessing the file is precisely the intended feature.
--
-- THE HOLE A COMPOSITE FOREIGN KEY LEAVES, AND HOW IT IS CLOSED HERE.
--
-- Under the default MATCH SIMPLE, a partially-NULL key skips the lookup
-- entirely: (pooled_document_id = <guess>, content_hash = NULL) is accepted with
-- no check at all, and the protection above would be decorative.
--
-- MATCH FULL is the textbook answer to that and it is the WRONG one here. MATCH
-- FULL does not merely check partially-NULL keys - it FORBIDS them outright
-- ("MATCH FULL does not allow mixing of null and nonnull key values"). The
-- overwhelmingly common row in this table is a document that owns its chunks and
-- has been fingerprinted: (NULL, 'chunkset-sha256-v1:...'). That is a mixed key.
-- MATCH FULL would reject every single row stage 2 writes, and with it the
-- forward path - the browser stamps content_hash on ordinary uploads so the NEXT
-- student can match them.
--
-- So: MATCH SIMPLE, plus a CHECK that removes the only case MATCH SIMPLE would
-- have waved through.
--
--   pooled_document_id IS NULL OR content_hash IS NOT NULL
--
-- With that, a non-NULL pooled_document_id forces a non-NULL content_hash, both
-- columns are non-NULL together, and MATCH SIMPLE performs the full lookup. The
-- remaining shapes are exactly the ones we want:
--
--   (NULL, NULL)      not fingerprinted yet, owns its chunks   - unchecked, fine
--   (NULL, hash)      fingerprinted, owns its chunks           - unchecked, fine
--   (pool_id, hash)   a link                                   - LOOKED UP
--   (pool_id, NULL)   the attack                               - REJECTED by CHECK
--
-- The guarantee is identical to the one the header claims for MATCH FULL, it is
-- still declarative and still enforced on every write path, and unlike MATCH
-- FULL it lets an ordinary document carry a fingerprint. Two constraints instead
-- of one, and still no trigger and no SECURITY DEFINER function reading other
-- users' rows.
--
-- ON DELETE SET NULL: removing a pool row (an owner-only act - a rights
-- complaint, say) unlinks its readers rather than dangling or blocking. It nulls
-- BOTH columns of the key, which satisfies the CHECK, so the unlink cannot fail.
-- Their documents row survives with no chunks, which reads as an empty book
-- everywhere, and is honest. ON UPDATE CASCADE is inert - neither column is ever
-- updated in place - and is there so the constraint has no unspecified branch.
DO $$
BEGIN
  -- The CHECK first: it must already hold before the foreign key can be relied
  -- on, and on an empty-column table both are instant.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'documents_pooled_needs_hash'
  ) THEN
    ALTER TABLE public.documents
      ADD CONSTRAINT documents_pooled_needs_hash
      CHECK (pooled_document_id IS NULL OR content_hash IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'documents_pooled_link_fkey'
  ) THEN
    ALTER TABLE public.documents
      ADD CONSTRAINT documents_pooled_link_fkey
      FOREIGN KEY (pooled_document_id, content_hash)
      REFERENCES public.pool_documents (id, content_hash)
      ON UPDATE CASCADE
      ON DELETE SET NULL;
  END IF;
END
$$;

-- Lookup path for the backfill's grouping, and for "has this document already
-- been fingerprinted?". Partial so it stays small.
CREATE INDEX IF NOT EXISTS idx_documents_content_hash
  ON public.documents(content_hash)
  WHERE content_hash IS NOT NULL;

-- Serves the pool RLS EXISTS() below and the resolution join: given a user,
-- which of their documents are pooled, and to what.
CREATE INDEX IF NOT EXISTS idx_documents_user_pooled
  ON public.documents(user_id, pooled_document_id)
  WHERE pooled_document_id IS NOT NULL;


-- ─── 3. RLS ───────────────────────────────────────────────────────────────────

ALTER TABLE public.pool_documents       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pool_document_chunks ENABLE ROW LEVEL SECURITY;

-- Deny by default and stay that way. No INSERT, UPDATE or DELETE policy exists
-- on either table, for any role, so RLS refuses every client write outright.
-- The only writer is pool_share_document() (section 5), which is SECURITY
-- DEFINER and therefore not subject to these policies - and which validates
-- everything before it writes. That is the enforcement behind "a delete won't
-- affect us": there is no statement a student can send that removes or alters
-- pooled content.
REVOKE ALL ON public.pool_documents       FROM anon, authenticated;
REVOKE ALL ON public.pool_document_chunks FROM anon, authenticated;
GRANT SELECT ON public.pool_documents       TO authenticated;
GRANT SELECT ON public.pool_document_chunks TO authenticated;

-- You may read a pool row you are linked to, and no other.
--
-- Both policies are anchored on `d.user_id = auth.uid()`, so only rows the
-- caller owns can satisfy them and the caller can never widen the grant by
-- naming somebody else's document. The set exposed is exactly the pool rows
-- named by the caller's own documents - and the foreign key in section 2 already
-- guarantees each of those was named with a fingerprint the caller held.
--
-- Note what is deliberately NOT granted: an authenticated student cannot browse
-- the pool. Reading requires a link, a link requires the hash, and the hash
-- requires the content. Without that restriction the pool would be a directory
-- of every textbook every student has ever uploaded, readable by anyone with an
-- account - which is redistribution, and redistribution is the library's job and
-- the admin's decision.
DROP POLICY IF EXISTS "Read pooled documents you link to" ON public.pool_documents;
CREATE POLICY "Read pooled documents you link to"
  ON public.pool_documents FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.user_id = auth.uid()
      AND d.pooled_document_id = pool_documents.id
  ));

DROP POLICY IF EXISTS "Read pooled chunks you link to" ON public.pool_document_chunks;
CREATE POLICY "Read pooled chunks you link to"
  ON public.pool_document_chunks FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.user_id = auth.uid()
      AND d.pooled_document_id = pool_document_chunks.pool_document_id
  ));

-- document_chunks' SELECT policy is deliberately UNCHANGED at
-- `auth.uid() = user_id`. This is a real simplification over the superseded
-- design, which had to widen it to "own OR the chunks of the document I link
-- to" - a cross-user read branch on the app's largest table. Pooled content
-- does not live in document_chunks, so the branch is not needed and the old
-- policy is exactly right.
--
-- INSERT is tightened, not loosened: you may still only insert chunks you own,
-- and now only onto a document that is yours AND is not pooled. Writing chunks
-- onto a pooled document is always a bug - they would be invisible (resolution
-- reads the pool) and would waste exactly the space this migration reclaims.
-- extract-pdf and ocr-worker use the service role and bypass RLS entirely; this
-- constrains the browser upload path in src/routes/-app.library-page.tsx.
DROP POLICY IF EXISTS "Users insert own document chunks" ON public.document_chunks;
CREATE POLICY "Users insert own document chunks"
  ON public.document_chunks FOR INSERT
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.documents d
      WHERE d.id = document_chunks.document_id
        AND d.user_id = auth.uid()
        AND d.pooled_document_id IS NULL
    )
  );

-- UPDATE and DELETE on document_chunks keep `auth.uid() = user_id`. A student
-- deleting their own chunk rows now harms only themselves: the shared copy is in
-- the pool, which they cannot write to at all.


-- ─── 4. Fingerprint helpers ───────────────────────────────────────────────────
--
-- Deliberately NOT md5(string_agg(content, '' ORDER BY chunk_index)). That form
-- is the obvious one and it is correct, but it materialises a document's entire
-- text as a single value - 6 MB for a big textbook, and several alive at once
-- inside a GROUP BY over ~60,000 rows. This instance is at its size ceiling and
-- has whatever work_mem the free tier gives; spilling or running out of memory
-- during the one operation meant to rescue it is not a risk worth taking.
-- Hashing per chunk and then hashing the fixed-width lines is just as decisive
-- and holds a few KB at a time.
--
-- chunk_index and the page numbers are part of each hashed line, so gaps,
-- duplicate indexes or differing page labels change the digest. (Duplicate
-- indexes are already impossible - UNIQUE (document_id, chunk_index) - but gaps
-- are not: ocr-worker deletes and re-inserts by page range, so a job that never
-- completed can leave a hole. dedup.plan excludes those outright as well.)
--
-- Not granted to clients: internal helpers, not an API. Both must produce the
-- same hex string as src/lib/content-hash.ts.
CREATE OR REPLACE FUNCTION public.document_chunkset_digest(p_document_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT encode(
    sha256(
      convert_to(
        COALESCE(
          string_agg(
            dc.chunk_index::text || '|'
              || COALESCE(dc.page_start::text, '') || '|'
              || COALESCE(dc.page_end::text, '') || '|'
              || encode(sha256(convert_to(dc.content, 'UTF8')), 'hex'),
            E'\n' ORDER BY dc.chunk_index
          ),
          ''
        ),
        'UTF8'
      )
    ),
    'hex'
  )
  FROM public.document_chunks dc
  WHERE dc.document_id = p_document_id;
$$;

REVOKE ALL ON FUNCTION public.document_chunkset_digest(UUID) FROM PUBLIC, anon, authenticated;

-- The same digest over a pool row. Used to prove a copy landed byte-for-byte
-- before the source is deleted - the check that makes pooling safe rather than
-- merely plausible.
CREATE OR REPLACE FUNCTION public.pool_chunkset_digest(p_pool_document_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT encode(
    sha256(
      convert_to(
        COALESCE(
          string_agg(
            pc.chunk_index::text || '|'
              || COALESCE(pc.page_start::text, '') || '|'
              || COALESCE(pc.page_end::text, '') || '|'
              || encode(sha256(convert_to(pc.content, 'UTF8')), 'hex'),
            E'\n' ORDER BY pc.chunk_index
          ),
          ''
        ),
        'UTF8'
      )
    ),
    'hex'
  )
  FROM public.pool_document_chunks pc
  WHERE pc.pool_document_id = p_pool_document_id;
$$;

REVOKE ALL ON FUNCTION public.pool_chunkset_digest(UUID) FROM PUBLIC, anon, authenticated;

-- Stamp a document's fingerprint from what is actually stored under it.
--
-- The browser upload path hashes chunks itself (src/lib/content-hash.ts) before
-- it writes them, so it can check the pool first and skip the insert entirely.
-- extract-pdf and ocr-worker cannot: they discover the text only after doing the
-- work, and ocr-worker assembles a document from many part-jobs. For those, the
-- chunks are written first and this stamps the fingerprint afterwards so the
-- NEXT student to upload that book can link to the pool.
--
-- Not granted to authenticated: the hash is a claim about content, and only the
-- server, which just wrote that content, has any business asserting it.
CREATE OR REPLACE FUNCTION public.refresh_document_content_hash(p_document_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash TEXT;
BEGIN
  -- A pooled document owns no chunks; hashing it would store a fingerprint of
  -- nothing, and overwriting its content_hash would violate the link FK.
  IF EXISTS (
    SELECT 1 FROM public.documents
    WHERE id = p_document_id AND pooled_document_id IS NOT NULL
  ) THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.document_chunks WHERE document_id = p_document_id
  ) THEN
    RETURN NULL;
  END IF;

  v_hash := 'chunkset-sha256-v1:' || public.document_chunkset_digest(p_document_id);

  UPDATE public.documents
  SET content_hash = v_hash
  WHERE id = p_document_id;

  RETURN v_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_document_content_hash(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_document_content_hash(UUID) TO service_role;


-- ─── 5. Finding the pool, and joining it ──────────────────────────────────────

-- "Do we already store this content?" for the upload path.
--
-- SECURITY DEFINER because pool_documents is unreadable until you are linked to
-- it, and this is the call that tells you whether to link. Safe to expose: the
-- caller must already hold the full chunk-set hash, which means they already
-- hold the content. The uuid alone grants nothing - reading the chunks still
-- requires the link, and the link's foreign key re-checks the same hash.
--
-- Linking here is a READ, not a contribution: it costs the student nothing, adds
-- nothing to the pool, and is why the share prompt is only ever raised for a
-- document that did NOT match.
CREATE OR REPLACE FUNCTION public.find_pooled_document(p_content_hash TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id
  FROM public.pool_documents p
  WHERE p_content_hash IS NOT NULL
    AND length(p_content_hash) >= 32          -- never match on '' or a stub
    AND p.content_hash = p_content_hash
    AND EXISTS (
      SELECT 1 FROM public.pool_document_chunks pc WHERE pc.pool_document_id = p.id
    )
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.find_pooled_document(TEXT) TO authenticated;

-- Contribute a document's chunk set to the pool, and link to it.
--
-- THE ONLY WRITE PATH INTO THE POOL. Everything a student is told when they
-- press "Share with G&D" is decided here, not in the browser: eligibility, the
-- byte-for-byte verification, the link, and the removal of their now-redundant
-- private copy.
--
-- Returns one row: (pool_id, chunks_pooled, created_pool). The output columns are
-- named so none of them collides with a column of any table this function
-- touches - in plpgsql a RETURNS TABLE column is a variable, and an unqualified
-- name that also exists as a column is a silent bug waiting for a refactor.
--   created_pool = true  -> this student's copy became the stored one.
--   created_pool = false -> the pool already had it; the student is now linked
--                           and their private duplicate is gone. Still a saving,
--                           still counts as sharing.
--
-- ELIGIBILITY. A broken extraction must never enter the pool: today a failed
-- extraction hurts one student, but pooled it hands the same empty book to
-- everyone who uploads that title afterwards. There are seven such books in
-- production already. So the rules below are the same ones dedup.plan applies to
-- the historical backfill, asserted again for every live share:
--   * extract_status is exactly 'ready'. Not "'ready' or NULL" - NULL means
--     "unknown", and unknown is not a state anything gets pooled from;
--   * at least one chunk, and chunk_index runs 0..n-1 with no gaps (a
--     half-finished OCR run leaves holes);
--   * at least 1,000 characters of text. Two different scanned books that both
--     extracted to nothing but "Scanned by CamScanner" would hash identically.
--     Near-empty documents are exactly where a content hash stops discriminating;
--   * not grossly under-extracted: for 20+ pages, at least one chunk per 20
--     pages. Real chunks hold ~6,000 characters, so a healthy book clears this by
--     an order of magnitude and only a truncated extraction trips it.
--
-- GUESTS are refused. A guest is a real Supabase ANONYMOUS auth user with a
-- genuine auth.uid(), so nothing about RLS stops them on its own. They are
-- refused because an anonymous session is discarded the moment it is signed out
-- - contributed_by would point at an account that no longer means anything - and
-- because anonymous accounts can be minted on demand, which would make the
-- client's daily points cap free to bypass. The claim is read from the JWT
-- directly rather than through public.is_guest_account(), which is created by a
-- LATER, also-unapplied migration; depending on it would make the order these
-- two are applied in matter.
CREATE OR REPLACE FUNCTION public.pool_share_document(p_document_id UUID)
RETURNS TABLE (pool_id UUID, chunks_pooled INT, created_pool BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_doc          RECORD;
  v_chunks       INT;
  v_min_index    INT;
  v_max_index    INT;
  v_text_chars   BIGINT;
  v_hash         TEXT;
  v_pool_id      UUID;
  v_created      BOOLEAN := FALSE;
  v_pool_digest  TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'You need to be signed in to share a document.';
  END IF;

  IF COALESCE((auth.jwt() ->> 'is_anonymous')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Create a free account to share documents with G&D.';
  END IF;

  SELECT d.id, d.user_id, d.file_name, d.file_size, d.page_count,
         d.extract_status, d.pooled_document_id
    INTO v_doc
  FROM public.documents d
  WHERE d.id = p_document_id
    AND d.user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'That document could not be found.';
  END IF;

  IF v_doc.pooled_document_id IS NOT NULL THEN
    -- Already shared. Idempotent rather than an error: a retried save after a
    -- dropped response must not look like a failure to the student.
    RETURN QUERY
      SELECT v_doc.pooled_document_id,
             (SELECT count(*)::INT FROM public.pool_document_chunks pc
               WHERE pc.pool_document_id = v_doc.pooled_document_id),
             FALSE;
    RETURN;
  END IF;

  IF v_doc.extract_status IS DISTINCT FROM 'ready' THEN
    RAISE EXCEPTION 'This file has not finished processing, so it cannot be shared yet.';
  END IF;

  SELECT count(*)::INT, min(dc.chunk_index), max(dc.chunk_index),
         COALESCE(sum(length(dc.content)), 0)
    INTO v_chunks, v_min_index, v_max_index, v_text_chars
  FROM public.document_chunks dc
  WHERE dc.document_id = p_document_id;

  IF v_chunks = 0 THEN
    RAISE EXCEPTION 'There is no searchable text stored for this file.';
  END IF;
  IF v_min_index <> 0 OR v_max_index <> v_chunks - 1 THEN
    RAISE EXCEPTION 'This file is missing sections, so it cannot be shared.';
  END IF;
  IF v_text_chars < 1000 THEN
    RAISE EXCEPTION 'There is too little text in this file to share it.';
  END IF;
  IF v_doc.page_count IS NOT NULL
     AND v_doc.page_count >= 20
     AND v_chunks < v_doc.page_count / 20.0 THEN
    RAISE EXCEPTION 'Only part of this file was read, so it cannot be shared.';
  END IF;

  v_hash := 'chunkset-sha256-v1:' || public.document_chunkset_digest(p_document_id);

  -- Claim-or-join, in one statement, because two students can press Share on the
  -- same textbook at the same second. ON CONFLICT makes the UNIQUE index the
  -- arbiter instead of a read-then-write race: the loser gets no row back from
  -- the INSERT and falls through to the SELECT, which now finds the winner's.
  INSERT INTO public.pool_documents
    (content_hash, file_name, file_size, page_count, chunk_count, contributed_by)
  VALUES
    (v_hash, v_doc.file_name, v_doc.file_size, v_doc.page_count, v_chunks, v_uid)
  ON CONFLICT (content_hash) DO NOTHING
  RETURNING id INTO v_pool_id;

  IF v_pool_id IS NULL THEN
    SELECT p.id INTO v_pool_id
    FROM public.pool_documents p
    WHERE p.content_hash = v_hash;
    IF v_pool_id IS NULL THEN
      RAISE EXCEPTION 'Could not reach the shared copy just now. Please try again.';
    END IF;
  ELSE
    -- The embedding comes across with the text. This matters more than it
    -- looks: a pooled chunk has no owner, so the client-side backfill
    -- (src/lib/embeddings.ts, which selects `user_id = me`) can never reach it.
    -- Whatever vectors exist at the moment of sharing are the vectors the pool
    -- keeps, which is why the historical backfill donates the copy with the MOST
    -- embedded chunks and why sharing is offered after the client has had a
    -- chance to embed.
    INSERT INTO public.pool_document_chunks
      (pool_document_id, chunk_index, page_start, page_end, content, token_estimate, embedding)
    SELECT v_pool_id, dc.chunk_index, dc.page_start, dc.page_end,
           dc.content, dc.token_estimate, dc.embedding
    FROM public.document_chunks dc
    WHERE dc.document_id = p_document_id;

    v_created := TRUE;
  END IF;

  -- PROVE THE COPY BEFORE TRUSTING IT. Recomputed from the pool rows, not read
  -- back from a column, so a bad copy cannot certify itself. This runs on the
  -- pre-existing branch too: it is also the check that the row we are about to
  -- hand this student is the content they actually uploaded.
  v_pool_digest := 'chunkset-sha256-v1:' || public.pool_chunkset_digest(v_pool_id);
  IF v_pool_digest IS DISTINCT FROM v_hash THEN
    RAISE EXCEPTION 'Could not verify the shared copy, so nothing was changed.';
  END IF;

  -- Both columns in one statement: the composite foreign key is checked as a
  -- pair, and setting only one of them would fail.
  UPDATE public.documents
  SET pooled_document_id = v_pool_id,
      content_hash       = v_hash
  WHERE id = p_document_id;

  -- The private copy is now redundant. This is the whole saving, and it is safe
  -- exactly because the digest above matched: the student reads the same bytes
  -- through the pool, and the pool cannot be deleted by them or by anyone whose
  -- account goes away.
  DELETE FROM public.document_chunks WHERE document_id = p_document_id;

  RETURN QUERY SELECT v_pool_id, v_chunks, v_created;
END;
$$;

GRANT EXECUTE ON FUNCTION public.pool_share_document(UUID) TO authenticated;



-- ─── Pool-aware view ─────────────────────────────────────────────────────────
DROP VIEW IF EXISTS public.document_chunks_effective;
CREATE VIEW public.document_chunks_effective
WITH (security_invoker = true) AS
  SELECT dc.id, d.id AS document_id, COALESCE(d.canonical_document_id, d.id) AS source_document_id,
         d.user_id AS document_user_id, NULL::uuid AS pool_document_id,
         dc.chunk_index, dc.page_start, dc.page_end, dc.content, dc.token_estimate, dc.created_at
  FROM public.documents d
  JOIN public.document_chunks dc ON dc.document_id = COALESCE(d.canonical_document_id, d.id)
  WHERE d.pooled_document_id IS NULL
UNION ALL
  SELECT pc.id, d.id, d.id, d.user_id, d.pooled_document_id,
         pc.chunk_index, pc.page_start, pc.page_end, pc.content, pc.token_estimate, pc.created_at
  FROM public.documents d
  JOIN public.pool_document_chunks pc ON pc.pool_document_id = d.pooled_document_id
  WHERE d.pooled_document_id IS NOT NULL;
REVOKE ALL ON public.document_chunks_effective FROM anon, authenticated;
GRANT SELECT ON public.document_chunks_effective TO authenticated, service_role;

-- ─── Pool-aware search (live definitions) ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.search_document_chunks_hybrid(query_terms text[], query_embedding text DEFAULT NULL::text, match_document_ids uuid[] DEFAULT NULL::uuid[], match_count integer DEFAULT 24, query_phrase text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, document_id uuid, file_name text, folder text, chunk_index integer, page_start integer, page_end integer, content text, rank integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH params AS (
    SELECT
      LEAST(GREATEST(match_count, 1), 60) AS lim,
      CASE
        WHEN query_embedding IS NULL OR length(trim(query_embedding)) = 0
          THEN NULL
        ELSE query_embedding::vector
      END AS emb
  ),
  normalized_terms AS (
    SELECT DISTINCT lower(trim(term)) AS term
    FROM unnest(COALESCE(query_terms, ARRAY[]::text[])) AS term
    WHERE length(trim(term)) > 2
  ),
  focus_words AS (
    SELECT w.word, w.ord
    FROM regexp_split_to_table(
           trim(regexp_replace(lower(COALESCE(query_phrase, '')), '[^a-z0-9]+', ' ', 'g')),
           ' '
         ) WITH ORDINALITY AS w(word, ord)
    WHERE length(w.word) > 2
      AND w.word <> ALL (ARRAY[
        'the','and','for','are','was','were','what','which','who','whom','whose',
        'how','why','when','where','does','did','can','could','would','should',
        'will','with','from','that','this','these','those','about','into','than',
        'then','them','they','their','there','have','has','had','its','not','but',
        'explain','describe','define','tell','give','list','discuss','mean','means',
        'please','some','any','all','more','most','also','use','used','using'
      ])
  ),
  focus_terms AS (
    SELECT DISTINCT word AS term FROM focus_words
  ),
  focus_bigrams AS (
    SELECT a.word || ' ' || b.word AS bigram
    FROM focus_words a
    JOIN focus_words b ON b.ord = (
      SELECT min(c.ord) FROM focus_words c WHERE c.ord > a.ord
    )
  ),
  focus_counts AS (
    SELECT
      (SELECT count(*) FROM focus_terms) AS n_terms,
      (SELECT count(*) FROM focus_bigrams) AS n_bigrams
  ),
  my_documents AS (
    SELECT
      d.id                                    AS doc_id,
      COALESCE(d.canonical_document_id, d.id) AS source_id,
      d.pooled_document_id                    AS pool_id,
      d.file_name,
      f.name                                  AS folder
    FROM public.documents d
    LEFT JOIN public.folders f ON f.id = d.folder_id
    WHERE d.user_id = auth.uid()
      AND (
        match_document_ids IS NULL
        OR array_length(match_document_ids, 1) IS NULL
        OR d.id = ANY(match_document_ids)
      )
  ),
  scoped_chunks AS (
    SELECT
      dc.id,
      md.doc_id AS document_id,
      md.file_name,
      md.folder,
      dc.chunk_index,
      dc.page_start,
      dc.page_end,
      dc.content,
      dc.embedding,
      lower(dc.content) AS lc
    FROM my_documents md
    JOIN public.document_chunks dc ON dc.document_id = md.source_id
    WHERE md.pool_id IS NULL
    UNION ALL
    SELECT
      pc.id,
      md.doc_id AS document_id,
      md.file_name,
      md.folder,
      pc.chunk_index,
      pc.page_start,
      pc.page_end,
      pc.content,
      pc.embedding,
      lower(pc.content) AS lc
    FROM my_documents md
    JOIN public.pool_document_chunks pc ON pc.pool_document_id = md.pool_id
    WHERE md.pool_id IS NOT NULL
  ),
  scored AS (
    SELECT
      sc.*,
      (
        SELECT COALESCE(SUM(
          CASE WHEN sc.lc LIKE '%' || nt.term || '%' THEN 3 ELSE 0 END
          + CASE
              WHEN lower(sc.file_name || ' ' || COALESCE(sc.folder, '')) LIKE '%' || nt.term || '%'
              THEN 2
              ELSE 0
            END
        ), 0)
        FROM normalized_terms nt
      ) AS kw,
      CASE WHEN fc.n_terms = 0 THEN 0 ELSE (
        SELECT count(*) FROM focus_terms ft WHERE sc.lc LIKE '%' || ft.term || '%'
      )::numeric / fc.n_terms END AS focus,
      CASE WHEN fc.n_bigrams = 0 THEN 0 ELSE (
        SELECT count(*) FROM focus_bigrams fb
        WHERE regexp_replace(sc.lc, '[^a-z0-9]+', ' ', 'g') LIKE '%' || fb.bigram || '%'
      )::numeric / fc.n_bigrams END AS phrase,
      CASE
        WHEN (SELECT emb FROM params) IS NOT NULL AND sc.embedding IS NOT NULL
          THEN 1 - (sc.embedding <=> (SELECT emb FROM params))
        ELSE NULL
      END AS sim
    FROM scoped_chunks sc
    CROSS JOIN focus_counts fc
  ),
  blended AS (
    SELECT
      scored.*,
      ( COALESCE(scored.sim, 0) * 0.55
        + LEAST(scored.kw, 9) / 9.0 * 0.15
        + scored.focus * 0.15
        + scored.phrase * 0.15 ) AS base_score
    FROM scored
    WHERE scored.kw > 0
      OR scored.sim IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM normalized_terms)
  ),
  shortlist AS (
    SELECT blended.*
    FROM blended
    ORDER BY blended.base_score DESC, blended.chunk_index ASC
    LIMIT (SELECT lim * 3 FROM params)
  ),
  final AS (
    SELECT
      shortlist.*,
      CASE
        WHEN (
          SELECT count(*)
          FROM regexp_matches(shortlist.content, ',\s?\d{1,4}(?:[–-]\d{1,4})?[bft]?(?=[\s,;)]|$)', 'g')
        ) >= greatest(25, length(shortlist.content) / 120)
          THEN shortlist.base_score * 0.75
        ELSE shortlist.base_score
      END AS score
    FROM shortlist
  )
  SELECT
    final.id,
    final.document_id,
    final.file_name,
    final.folder,
    final.chunk_index,
    final.page_start,
    final.page_end,
    final.content,
    GREATEST(ROUND(final.score * 100)::INT, 1) AS rank
  FROM final
  ORDER BY final.score DESC, final.chunk_index ASC
  LIMIT (SELECT lim FROM params);
$function$;

CREATE OR REPLACE FUNCTION public.search_document_chunks(query_terms text[], match_document_ids uuid[] DEFAULT NULL::uuid[], match_count integer DEFAULT 12)
 RETURNS TABLE(id uuid, document_id uuid, file_name text, folder text, chunk_index integer, page_start integer, page_end integer, content text, rank integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH params AS (
    SELECT LEAST(GREATEST(match_count, 1), 40) AS lim
  ),
  normalized_terms AS (
    SELECT DISTINCT trim(term) AS term
    FROM unnest(COALESCE(query_terms, ARRAY[]::text[])) AS term
    WHERE length(trim(term)) > 2
  ),
  my_documents AS (
    SELECT
      d.id                                    AS doc_id,
      COALESCE(d.canonical_document_id, d.id) AS source_id,
      d.pooled_document_id                    AS pool_id,
      d.file_name,
      f.name                                  AS folder
    FROM public.documents d
    LEFT JOIN public.folders f ON f.id = d.folder_id
    WHERE d.user_id = auth.uid()
      AND (
        match_document_ids IS NULL
        OR array_length(match_document_ids, 1) IS NULL
        OR d.id = ANY(match_document_ids)
      )
  ),
  scoped_chunks AS (
    SELECT
      dc.id,
      md.doc_id AS document_id,
      md.file_name,
      md.folder,
      dc.chunk_index,
      dc.page_start,
      dc.page_end,
      dc.content
    FROM my_documents md
    JOIN public.document_chunks dc ON dc.document_id = md.source_id
    WHERE md.pool_id IS NULL
    UNION ALL
    SELECT
      pc.id,
      md.doc_id AS document_id,
      md.file_name,
      md.folder,
      pc.chunk_index,
      pc.page_start,
      pc.page_end,
      pc.content
    FROM my_documents md
    JOIN public.pool_document_chunks pc ON pc.pool_document_id = md.pool_id
    WHERE md.pool_id IS NOT NULL
  ),
  matching_terms AS (
    SELECT
      sc.id,
      sc.document_id,
      sc.file_name,
      sc.folder,
      sc.chunk_index,
      sc.page_start,
      sc.page_end,
      sc.content,
      CASE WHEN sc.content ILIKE '%' || nt.term || '%' THEN 3 ELSE 0 END
      + CASE
          WHEN sc.file_name ILIKE '%' || nt.term || '%'
            OR COALESCE(sc.folder, '') ILIKE '%' || nt.term || '%'
          THEN 2
          ELSE 0
        END AS term_rank
    FROM scoped_chunks sc
    JOIN normalized_terms nt
      ON sc.content ILIKE '%' || nt.term || '%'
      OR sc.file_name ILIKE '%' || nt.term || '%'
      OR COALESCE(sc.folder, '') ILIKE '%' || nt.term || '%'
  ),
  scored AS (
    SELECT
      mt.id,
      mt.document_id,
      mt.file_name,
      mt.folder,
      mt.chunk_index,
      mt.page_start,
      mt.page_end,
      mt.content,
      SUM(mt.term_rank)::INT AS rank
    FROM matching_terms mt
    GROUP BY
      mt.id, mt.document_id, mt.file_name, mt.folder,
      mt.chunk_index, mt.page_start, mt.page_end, mt.content
  ),
  results AS (
    SELECT * FROM scored
    UNION ALL
    SELECT
      sc.id,
      sc.document_id,
      sc.file_name,
      sc.folder,
      sc.chunk_index,
      sc.page_start,
      sc.page_end,
      sc.content,
      0::INT AS rank
    FROM scoped_chunks sc
    WHERE NOT EXISTS (SELECT 1 FROM normalized_terms)
  )
  SELECT
    results.id,
    results.document_id,
    results.file_name,
    results.folder,
    results.chunk_index,
    results.page_start,
    results.page_end,
    results.content,
    results.rank
  FROM results
  ORDER BY results.rank DESC, results.chunk_index ASC
  LIMIT (SELECT lim FROM params);
$function$;

CREATE OR REPLACE FUNCTION public.follow_index_references(p_document_id uuid, p_book_pages integer[])
 RETURNS TABLE(id uuid, document_id uuid, file_name text, folder text, chunk_index integer, page_start integer, page_end integer, content text, rank integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH doc AS (
    SELECT d.id, COALESCE(d.canonical_document_id, d.id) AS source_id, d.pooled_document_id AS pool_id, d.file_name, f.name AS folder
    FROM public.documents d
    LEFT JOIN public.folders f ON f.id = d.folder_id
    WHERE d.id = p_document_id
      AND d.user_id = auth.uid()
  ),
  pages AS (
    SELECT DISTINCT p FROM unnest(COALESCE(p_book_pages, ARRAY[]::int[])) AS p
    WHERE p BETWEEN 1 AND 9999
    LIMIT 6
  ),
  labelled AS (
    SELECT DISTINCT dc.page_start
    FROM doc
    JOIN (SELECT document_id AS src, NULL::uuid AS pool, page_start, content FROM public.document_chunks
          UNION ALL
          SELECT NULL, pool_document_id, page_start, content FROM public.pool_document_chunks) dc
      ON (doc.pool_id IS NULL AND dc.src = doc.source_id) OR (doc.pool_id IS NOT NULL AND dc.pool = doc.pool_id)
    WHERE dc.page_start IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM pages
        WHERE dc.content LIKE '%Book page ' || pages.p || ']%'
      )
  )
  SELECT
    dc.id, doc.id, doc.file_name, doc.folder, dc.chunk_index,
    dc.page_start, dc.page_end, dc.content, 100 AS rank
  FROM doc
  JOIN (SELECT id, document_id AS src, NULL::uuid AS pool, chunk_index, page_start, page_end, content FROM public.document_chunks
        UNION ALL
        SELECT id, NULL, pool_document_id, chunk_index, page_start, page_end, content FROM public.pool_document_chunks) dc
    ON (doc.pool_id IS NULL AND dc.src = doc.source_id) OR (doc.pool_id IS NOT NULL AND dc.pool = doc.pool_id)
  WHERE EXISTS (
    SELECT 1 FROM labelled l
    WHERE dc.page_start BETWEEN l.page_start AND l.page_start + 1
  )
  ORDER BY dc.chunk_index
  LIMIT 8;
$function$;

CREATE OR REPLACE FUNCTION public.promote_document_to_library(p_library_id uuid, p_source_document_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_discipline text;
  v_source_id  uuid;
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  select coalesce(d.canonical_document_id, d.id) into v_source_id
  from public.documents d
  where d.id = p_source_document_id;

  if v_source_id is null then
    raise exception 'source document % not found', p_source_document_id;
  end if;

  select discipline into v_discipline
  from public.library_documents
  where id = p_library_id;

  -- Idempotent: clear any prior copy before re-inserting.
  delete from public.library_document_chunks
  where library_document_id = p_library_id;

  insert into public.library_document_chunks
    (library_document_id, discipline, chunk_index, page_start, page_end,
     content, token_estimate, embedding)
  select
    p_library_id, v_discipline, dc.chunk_index, dc.page_start, dc.page_end,
    dc.content, dc.token_estimate, dc.embedding
  from public.document_chunks dc
  where dc.document_id = v_source_id
  union all
  select
    p_library_id, v_discipline, pc.chunk_index, pc.page_start, pc.page_end,
    pc.content, pc.token_estimate, pc.embedding
  from public.documents d
  join public.pool_document_chunks pc on pc.pool_document_id = d.pooled_document_id
  where d.id = p_source_document_id;

  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

CREATE OR REPLACE FUNCTION public.share_my_textbook(p_document_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  IF NOT EXISTS (SELECT 1 FROM public.document_chunks WHERE document_id = v_source)
     AND d.pooled_document_id IS NULL THEN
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
  WHERE dc.document_id = v_source
  UNION ALL
  SELECT v_lib, NULL, pc.chunk_index, pc.page_start, pc.page_end,
         pc.content, pc.token_estimate, pc.embedding
  FROM public.pool_document_chunks pc
  WHERE pc.pool_document_id = d.pooled_document_id;
  RETURN v_lib;
END $function$;

-- ─── Pooling ─────────────────────────────────────────────────────────────────
-- Put an approved shared-library book into the pool (once) and return the pool
-- id, so students who add it link to one copy instead of copying it.
CREATE OR REPLACE FUNCTION public.pool_library_document(p_library_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_hash TEXT;
  v_pool UUID;
  ld     public.library_documents%ROWTYPE;
BEGIN
  SELECT * INTO ld FROM public.library_documents WHERE id = p_library_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.library_document_chunks WHERE library_document_id = p_library_id
  ) THEN
    RETURN NULL;
  END IF;

  SELECT 'chunkset-sha256-v1:' || encode(sha256(convert_to(COALESCE(string_agg(
           lc.chunk_index::text || '|' || COALESCE(lc.page_start::text, '') || '|'
           || COALESCE(lc.page_end::text, '') || '|'
           || encode(sha256(convert_to(lc.content, 'UTF8')), 'hex'),
           E'\n' ORDER BY lc.chunk_index), ''), 'UTF8')), 'hex')
  INTO v_hash
  FROM public.library_document_chunks lc
  WHERE lc.library_document_id = p_library_id;

  SELECT id INTO v_pool FROM public.pool_documents WHERE content_hash = v_hash;
  IF v_pool IS NOT NULL THEN
    RETURN v_pool;
  END IF;

  INSERT INTO public.pool_documents (content_hash, file_name, file_size, page_count, chunk_count)
  SELECT v_hash, ld.file_name, ld.file_size, ld.page_count, count(*)
  FROM public.library_document_chunks WHERE library_document_id = p_library_id
  ON CONFLICT (content_hash) DO NOTHING
  RETURNING id INTO v_pool;
  IF v_pool IS NULL THEN
    SELECT id INTO v_pool FROM public.pool_documents WHERE content_hash = v_hash;
    RETURN v_pool;
  END IF;

  INSERT INTO public.pool_document_chunks
    (pool_document_id, chunk_index, page_start, page_end, content, token_estimate, embedding)
  SELECT v_pool, lc.chunk_index, lc.page_start, lc.page_end, lc.content, lc.token_estimate, lc.embedding
  FROM public.library_document_chunks lc
  WHERE lc.library_document_id = p_library_id;

  IF 'chunkset-sha256-v1:' || public.pool_chunkset_digest(v_pool) IS DISTINCT FROM v_hash THEN
    RAISE EXCEPTION 'Could not verify the shared copy.';
  END IF;
  RETURN v_pool;
END $$;
REVOKE ALL ON FUNCTION public.pool_library_document(UUID) FROM PUBLIC, anon, authenticated;

-- The merge job. Finds documents whose stored text is byte-identical (same
-- content_hash) - across students, or matching a book already in the pool -
-- keeps ONE copy in the pool and links every one of them to it, deleting their
-- private copies. Each document is re-fingerprinted right before it is linked,
-- so a copy whose text changed since it was hashed is never touched. Runs
-- nightly (pg_cron below); safe to run any time, any number of times.
CREATE OR REPLACE FUNCTION public.pool_identical_documents(p_max_books INT DEFAULT 25)
RETURNS TABLE (pool_id UUID, book TEXT, documents_linked INT, chunks_freed INT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  g       RECORD;
  doc     RECORD;
  v_pool  UUID;
  v_donor UUID;
  v_new   BOOLEAN;
  v_n     INT;
  v_link  INT;
  v_freed INT;
BEGIN
  -- Fingerprint finished documents that hold their own text and have none yet.
  UPDATE public.documents d
  SET content_hash = 'chunkset-sha256-v1:' || public.document_chunkset_digest(d.id)
  WHERE d.content_hash IS NULL
    AND d.pooled_document_id IS NULL
    AND d.canonical_document_id IS NULL
    AND COALESCE(d.extract_status, 'ready') = 'ready'
    AND EXISTS (SELECT 1 FROM public.document_chunks dc WHERE dc.document_id = d.id);

  FOR g IN
    SELECT d.content_hash AS h, count(*) AS copies
    FROM public.documents d
    WHERE d.content_hash IS NOT NULL
      AND d.pooled_document_id IS NULL
      AND d.canonical_document_id IS NULL
      AND COALESCE(d.extract_status, 'ready') = 'ready'
      AND EXISTS (SELECT 1 FROM public.document_chunks dc WHERE dc.document_id = d.id)
    GROUP BY d.content_hash
    HAVING count(*) >= 2
        OR EXISTS (SELECT 1 FROM public.pool_documents p WHERE p.content_hash = d.content_hash)
    ORDER BY count(*) DESC
    LIMIT GREATEST(p_max_books, 1)
  LOOP
    v_new := FALSE;
    SELECT p.id INTO v_pool FROM public.pool_documents p WHERE p.content_hash = g.h;

    IF v_pool IS NULL THEN
      -- Donor: the copy with the most meaning-search data, oldest first.
      SELECT d.id INTO v_donor
      FROM public.documents d
      WHERE d.content_hash = g.h AND d.pooled_document_id IS NULL AND d.canonical_document_id IS NULL
      ORDER BY (SELECT count(*) FROM public.document_chunks dc
                WHERE dc.document_id = d.id AND dc.embedding IS NOT NULL) DESC,
               d.created_at
      LIMIT 1;

      IF 'chunkset-sha256-v1:' || public.document_chunkset_digest(v_donor) IS DISTINCT FROM g.h THEN
        UPDATE public.documents SET content_hash = NULL WHERE id = v_donor;  -- re-hashed next run
        CONTINUE;
      END IF;

      INSERT INTO public.pool_documents (content_hash, file_name, file_size, page_count, chunk_count)
      SELECT g.h, d.file_name, d.file_size, d.page_count,
             (SELECT count(*) FROM public.document_chunks dc WHERE dc.document_id = d.id)
      FROM public.documents d WHERE d.id = v_donor
      RETURNING id INTO v_pool;

      -- Identical text, so any copy's embedding for a chunk fits every copy:
      -- take the donor's, else any other copy's, so the pool is as searchable
      -- as the best of them.
      INSERT INTO public.pool_document_chunks
        (pool_document_id, chunk_index, page_start, page_end, content, token_estimate, embedding)
      SELECT v_pool, dc.chunk_index, dc.page_start, dc.page_end, dc.content, dc.token_estimate,
             COALESCE(dc.embedding, (
               SELECT o.embedding
               FROM public.documents od
               JOIN public.document_chunks o ON o.document_id = od.id
               WHERE od.content_hash = g.h AND od.pooled_document_id IS NULL
                 AND o.chunk_index = dc.chunk_index AND o.embedding IS NOT NULL
               LIMIT 1))
      FROM public.document_chunks dc
      WHERE dc.document_id = v_donor;

      IF 'chunkset-sha256-v1:' || public.pool_chunkset_digest(v_pool) IS DISTINCT FROM g.h THEN
        RAISE EXCEPTION 'Pooled copy of % did not verify; nothing changed.', g.h;
      END IF;
      v_new := TRUE;
    END IF;

    v_link := 0;
    v_freed := 0;
    FOR doc IN
      SELECT d.id FROM public.documents d
      WHERE d.content_hash = g.h AND d.pooled_document_id IS NULL AND d.canonical_document_id IS NULL
      FOR UPDATE
    LOOP
      IF 'chunkset-sha256-v1:' || public.document_chunkset_digest(doc.id) = g.h THEN
        UPDATE public.documents SET pooled_document_id = v_pool WHERE id = doc.id;
        DELETE FROM public.document_chunks WHERE document_id = doc.id;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_freed := v_freed + v_n;
        v_link := v_link + 1;
      ELSE
        UPDATE public.documents SET content_hash = NULL WHERE id = doc.id;
      END IF;
    END LOOP;

    IF v_new THEN
      SELECT v_freed - p.chunk_count INTO v_freed FROM public.pool_documents p WHERE p.id = v_pool;
    END IF;

    pool_id := v_pool;
    book := (SELECT p.file_name FROM public.pool_documents p WHERE p.id = v_pool);
    documents_linked := v_link;
    chunks_freed := v_freed;
    RETURN NEXT;
  END LOOP;

  -- A pooled book nobody links to any more (every student deleted it).
  DELETE FROM public.pool_documents p
  WHERE p.created_at < now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.pooled_document_id = p.id);
END $$;
REVOKE ALL ON FUNCTION public.pool_identical_documents(INT) FROM PUBLIC, anon, authenticated;

-- Nightly at 02:30 UTC (03:30 in Nigeria).
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'pool-identical-textbooks';
SELECT cron.schedule('pool-identical-textbooks', '30 2 * * *',
                     'SELECT public.pool_identical_documents(50)');

CREATE OR REPLACE FUNCTION public.add_shared_textbook(p_library_id uuid, p_folder_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user UUID := auth.uid();
  ld     public.library_documents%ROWTYPE;
  v_doc  UUID;
  v_text TEXT;
  v_hash TEXT;
  v_pool UUID;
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
  -- One stored copy: put the book in the pool (once) and link to it, instead
  -- of giving every student who adds it a full private copy.
  v_pool := public.pool_library_document(ld.id);
  IF v_pool IS NOT NULL THEN
    SELECT content_hash INTO v_hash FROM public.pool_documents WHERE id = v_pool;
    INSERT INTO public.documents
      (user_id, file_name, storage_path, file_type, file_size, page_count,
       extracted_text, folder_id, extract_status, pooled_document_id, content_hash)
    VALUES
      (v_user, ld.file_name, 'shared-library/' || ld.id::TEXT,
       coalesce(ld.file_type, 'application/pdf'), ld.file_size, ld.page_count,
       v_text, p_folder_id, 'ready', v_pool, v_hash)
    RETURNING id INTO v_doc;
    RETURN v_doc;
  END IF;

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
END $function$;
