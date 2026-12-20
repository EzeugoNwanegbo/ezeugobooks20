-- In-app reporting, required by Google Play:
--  * AI-Generated Content policy: users must be able to report/flag offensive AI output.
--  * User Generated Content policy: users must be able to report other users.
-- Students can file reports; only the service role (admin) can read them.
create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('ai_answer', 'user')),
  target_id text not null check (char_length(target_id) between 1 and 200),
  reason text not null check (reason in ('harmful', 'inaccurate', 'inappropriate', 'spam', 'other')),
  details text check (char_length(details) <= 1000),
  excerpt text check (char_length(excerpt) <= 2000),
  status text not null default 'open' check (status in ('open', 'reviewed', 'actioned')),
  created_at timestamptz not null default now()
);
create index if not exists content_reports_open_idx on public.content_reports (created_at desc) where status = 'open';
alter table public.content_reports enable row level security;
drop policy if exists "students file their own reports" on public.content_reports;
create policy "students file their own reports" on public.content_reports
  for insert to authenticated with check (reporter_id = auth.uid());
grant insert on public.content_reports to authenticated;
