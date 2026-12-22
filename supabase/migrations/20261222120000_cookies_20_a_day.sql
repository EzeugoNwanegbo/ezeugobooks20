-- 2026-12-22 (owner's decision): 20 cookies a day for everybody, up from 10
-- (20261009120000_strict_ai_usage_limits.sql). Everyday answers moved to
-- DeepSeek Flash the same day, which costs about a third of Pro, so the
-- doubled allowance still costs less than before. Admin grants and the
-- textbook-sharing bonus still stack on top. Only the two constants change.
CREATE OR REPLACE FUNCTION public.cookie_daily_base() RETURNS integer LANGUAGE sql IMMUTABLE AS $fn$ SELECT 20; $fn$;
CREATE OR REPLACE FUNCTION public.cookie_daily_ceiling() RETURNS integer LANGUAGE sql IMMUTABLE AS $fn$ SELECT 20; $fn$;
COMMENT ON FUNCTION public.cookie_daily_base() IS 'Daily base AI allowance: 20 credits. Admin grants still stack on top.';
COMMENT ON FUNCTION public.cookie_daily_ceiling() IS 'Earned allowance ceiling: 20 credits, before admin grants.';
