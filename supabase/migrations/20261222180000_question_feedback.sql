-- Questions v2: feedback after each practice set (branch questions-v2).
-- NOT YET APPLIED to the live project: the owner applies it when v2 goes live.
--
-- question_set_feedback: optional taps after a set (level, focus, what was off)
--   plus the score, so the next set can be pitched for THIS student only.
--   followup_used_at marks the one free follow-up question the set earns.
-- question_reports: "unclear or wrong" reports, shown on the admin page with
--   the question and its source.
-- Students read and write only their own rows; admins read all.

create table if not exists public.question_set_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  session_id uuid not null references public.study_sessions (id) on delete cascade,
  level text check (level in ('too_easy', 'about_right', 'too_hard')),
  focus text check (focus in ('matches', 'partly', 'wrong_topics')),
  issues text[] not null default '{}'
    check (issues <@ array['too_much_recall', 'not_applied', 'unclear_or_wrong']::text[]),
  still_in_year boolean,
  score_percent smallint check (score_percent between 0 and 100),
  followup_used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, session_id)
);

create index if not exists question_set_feedback_user_recent
  on public.question_set_feedback (user_id, created_at desc);

alter table public.question_set_feedback enable row level security;

drop policy if exists "own feedback read" on public.question_set_feedback;
create policy "own feedback read" on public.question_set_feedback
  for select to authenticated using (user_id = auth.uid() or public.is_admin());

drop policy if exists "own feedback write" on public.question_set_feedback;
create policy "own feedback write" on public.question_set_feedback
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and followup_used_at is null
    and exists (select 1 from public.study_sessions s where s.id = session_id and s.user_id = auth.uid())
  );

drop policy if exists "own feedback update" on public.question_set_feedback;
create policy "own feedback update" on public.question_set_feedback
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- A student may change their taps but never mark the free question as used or
-- unused themselves: only claim_free_followup (service role) touches it.
create or replace function public.question_feedback_guard()
returns trigger language plpgsql as $$
begin
  if auth.role() = 'authenticated' and new.followup_used_at is distinct from old.followup_used_at then
    new.followup_used_at := old.followup_used_at;
  end if;
  return new;
end $$;

drop trigger if exists question_feedback_guard on public.question_set_feedback;
create trigger question_feedback_guard before update on public.question_set_feedback
  for each row execute function public.question_feedback_guard();

-- The free follow-up: true once per set, for the set's own student, only
-- after they left feedback. Called by the chat function with the service role.
create or replace function public.claim_free_followup(p_user uuid, p_session uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare claimed boolean;
begin
  update public.question_set_feedback
     set followup_used_at = now()
   where user_id = p_user and session_id = p_session and followup_used_at is null
  returning true into claimed;
  return coalesce(claimed, false);
end $$;

revoke all on function public.claim_free_followup(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_free_followup(uuid, uuid) to service_role;

create table if not exists public.question_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  question_id uuid not null references public.study_questions (id) on delete cascade,
  note text check (char_length(note) <= 500),
  status text not null default 'open' check (status in ('open', 'fixed', 'dismissed')),
  created_at timestamptz not null default now(),
  unique (user_id, question_id)
);

alter table public.question_reports enable row level security;

drop policy if exists "own reports read" on public.question_reports;
create policy "own reports read" on public.question_reports
  for select to authenticated using (user_id = auth.uid() or public.is_admin());

drop policy if exists "own reports write" on public.question_reports;
create policy "own reports write" on public.question_reports
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and status = 'open'
    and exists (select 1 from public.study_questions q where q.id = question_id and q.user_id = auth.uid())
  );

drop policy if exists "admin reports update" on public.question_reports;
create policy "admin reports update" on public.question_reports
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Admins see each report with its question and source. study_questions is
-- owner-only under RLS, so this reads it as definer, behind is_admin().
create or replace function public.admin_question_reports(p_status text default 'open')
returns table (
  id uuid, created_at timestamptz, status text, note text,
  prompt text, options jsonb, correct_answer text, explanation text, source_refs jsonb
) language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  return query
    select r.id, r.created_at, r.status, r.note,
           q.prompt, to_jsonb(q.options), q.correct_answer, q.explanation, to_jsonb(q.source_refs)
      from public.question_reports r join public.study_questions q on q.id = r.question_id
     where p_status is null or r.status = p_status
     order by r.created_at desc limit 200;
end $$;

grant execute on function public.admin_question_reports(text) to authenticated;
