-- Switch search vectors from OpenAI text-embedding-3-small (1536 numbers) to
-- Gemini gemini-embedding-001 (768 numbers). 2026-12-21, owner's decision: the
-- OpenAI account ran out of credit and Gemini has a free tier.
--
-- Old and new vectors are not comparable, so the old ones are dropped and the
-- column comes back empty. Search keeps working on keywords meanwhile, and the
-- embed-backfill function (run every minute by pg_cron below) refills it.
--
-- Space: a 768-number vector is half the size of a 1536 one. DROP COLUMN does
-- not rewrite the table; the old vectors' space is freed for reuse as each row
-- is re-tagged (the UPDATE no longer carries the dropped value) and vacuumed.

-- 1. Things that depend on the column (dedup's admin-only views are put back
--    unchanged in step 3).
drop view if exists dedup.plan;
drop view if exists dedup.ineligible;
drop view if exists dedup.doc_stats;
drop trigger if exists trg_sync_shared_chunk_embedding on public.document_chunks;

-- 2. Swap the columns.
alter table public.document_chunks drop column embedding;
alter table public.document_chunks add column embedding vector(768);
alter table public.pool_document_chunks drop column embedding;
alter table public.pool_document_chunks add column embedding vector(768);
alter table public.library_document_chunks drop column embedding;
alter table public.library_document_chunks add column embedding vector(768);

-- 3. Put the dependants back, unchanged.
create trigger trg_sync_shared_chunk_embedding
  after update of embedding on public.document_chunks
  for each row when (new.embedding is not null)
  execute function public.sync_shared_chunk_embedding();

create view dedup.doc_stats as
 select d.id,
    d.user_id,
    d.file_name,
    d.file_size,
    d.page_count,
    d.created_at,
    d.extract_status,
    d.content_hash,
    (count(dc.id))::integer as chunk_count,
    (count(dc.embedding))::integer as embedded_count,
    coalesce(sum(length(dc.content)), (0)::bigint) as text_chars,
    ((min(dc.chunk_index) = 0) and (max(dc.chunk_index) = (count(dc.id) - 1))) as index_is_contiguous,
    (coalesce(sum(pg_column_size(dc.content)), (0)::bigint) + coalesce(sum(pg_column_size(dc.embedding)), (0)::bigint)) as bytes
   from (public.documents d
     join public.document_chunks dc on ((dc.document_id = d.id)))
  where (d.canonical_document_id is null)
  group by d.id;

create view dedup.ineligible as
 select id as document_id,
    user_id,
    file_name,
    chunk_count,
    page_count,
    text_chars,
        case
            when (content_hash is null) then 'not fingerprinted yet (run stage 2)'::text
            when (not index_is_contiguous) then 'chunk_index has gaps - possible interrupted OCR/extract'::text
            when (text_chars < 1000) then 'almost no text - degenerate extraction, could collide with another empty one'::text
            when ((extract_status is not null) and (extract_status <> 'ready'::text)) then ('extract_status='::text || extract_status)
            when ((page_count >= 20) and ((chunk_count)::numeric < ((page_count)::numeric / 20.0))) then 'far too few chunks for its page count - probably a partial extraction'::text
            else null::text
        end as reason
   from dedup.doc_stats s
  where ((content_hash is null) or (not index_is_contiguous) or (text_chars < 1000) or ((extract_status is not null) and (extract_status <> 'ready'::text)) or ((page_count >= 20) and ((chunk_count)::numeric < ((page_count)::numeric / 20.0))));

create view dedup.plan as
 with eligible as (
         select s.id, s.user_id, s.file_name, s.file_size, s.page_count, s.created_at, s.extract_status,
            s.content_hash, s.chunk_count, s.embedded_count, s.text_chars, s.index_is_contiguous, s.bytes
           from dedup.doc_stats s
          where ((s.content_hash is not null) and (s.chunk_count > 0) and s.index_is_contiguous and (s.text_chars >= 1000) and ((s.extract_status is null) or (s.extract_status = 'ready'::text)) and ((s.page_count is null) or (s.page_count < 20) or ((s.chunk_count)::numeric >= ((s.page_count)::numeric / 20.0))))
        ), candidates as (
         select e.id, e.user_id, e.file_name, e.file_size, e.page_count, e.created_at, e.extract_status,
            e.content_hash, e.chunk_count, e.embedded_count, e.text_chars, e.index_is_contiguous, e.bytes
           from eligible e
          where (exists ( select 1
                   from eligible o
                  where ((o.id <> e.id) and (o.file_name = e.file_name) and (not (o.file_size is distinct from e.file_size)))))
        ), ranked as (
         select c.id, c.user_id, c.file_name, c.file_size, c.page_count, c.created_at, c.extract_status,
            c.content_hash, c.chunk_count, c.embedded_count, c.text_chars, c.index_is_contiguous, c.bytes,
            first_value(c.id) over w as canonical_id,
            row_number() over w as rn,
            count(*) over (partition by c.content_hash, c.chunk_count, c.file_name, c.file_size, c.page_count) as group_size
           from candidates c
          window w as (partition by c.content_hash, c.chunk_count, c.file_name, c.file_size, c.page_count order by c.embedded_count desc, c.created_at, c.id)
        )
 select id as document_id, user_id, file_name, file_size, page_count, chunk_count, embedded_count,
    text_chars, bytes, content_hash as digest, canonical_id, (rn = 1) as is_canonical, group_size
   from ranked r
  where (group_size > 1);

-- 4. A token only the database knows, so only the cron job can start a backfill run.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.app_secrets (name text primary key, value text not null);
insert into private.app_secrets (name, value)
values ('embed_backfill', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (name) do nothing;

create or replace function public.embed_backfill_token_ok(p_token text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (select 1 from private.app_secrets where name = 'embed_backfill' and value = p_token)
$$;
revoke all on function public.embed_backfill_token_ok(text) from public, anon, authenticated;
grant execute on function public.embed_backfill_token_ok(text) to service_role;

-- 5. Every 2 minutes, re-tag the next batch. Free tier (measured 2026-12-21):
--    one ~22k-token call a minute works, 60k is refused; every 2 minutes keeps
--    us well under ~1,000 requests/day so students' questions still get through.
select cron.unschedule('embed-backfill') where exists (select 1 from cron.job where jobname = 'embed-backfill');
select cron.schedule(
  'embed-backfill',
  '*/2 * * * *',
  $cron$
  select net.http_post(
    url := 'https://ptditjhezxiwdeqqoezc.supabase.co/functions/v1/embed-backfill',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-backfill-token', (select value from private.app_secrets where name = 'embed_backfill')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $cron$
);
