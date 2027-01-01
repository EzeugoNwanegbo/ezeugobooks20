-- Notes from the app: Settings > Send feedback (gandd-app lib/app-feedback.ts).
-- A signed-in student can add their own note and nothing else. Only admins read
-- them. A student's notes go when their account is deleted.

create table public.app_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  message text not null check (char_length(btrim(message)) between 1 and 2000),
  topic text check (char_length(topic) <= 40),
  rating smallint check (rating between 1 and 5),
  created_at timestamptz not null default now()
);

create index app_feedback_user on public.app_feedback (user_id);
create index app_feedback_recent on public.app_feedback (created_at desc);

alter table public.app_feedback enable row level security;

revoke all on public.app_feedback from anon, authenticated;
-- Only these three columns: who and when are filled in by the database.
grant insert (message, topic, rating) on public.app_feedback to authenticated;
grant select on public.app_feedback to authenticated;

create policy "add own app feedback" on public.app_feedback
  for insert to authenticated with check (user_id = (select auth.uid()));

create policy "admins read app feedback" on public.app_feedback
  for select to authenticated using ((select public.is_admin()));
