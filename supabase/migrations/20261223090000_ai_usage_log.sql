-- How much computing each AI call really used (owner, 2026-12-23), so cookie
-- prices can be set from measured cost. Written only by edge functions with the
-- service role; students cannot read or write it (RLS on, no policies).
create table if not exists public.ai_usage_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  action text,            -- the cookie action, e.g. chat, generate_questions
  fn text,                -- the edge function
  request_id uuid,        -- groups every AI call made for one student request
  provider text,
  model text,
  status int,
  streamed boolean,
  input_tokens int,
  cached_tokens int,
  output_tokens int,
  reasoning_tokens int,
  input_chars int,
  output_chars int,
  estimated boolean not null default false,  -- true when tokens were guessed from characters
  ms int
);

alter table public.ai_usage_log enable row level security;
revoke all on public.ai_usage_log from anon, authenticated;

create index if not exists ai_usage_log_created_at_idx on public.ai_usage_log (created_at);
