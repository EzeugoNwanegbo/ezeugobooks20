-- Phone number at onboarding (owner's call, 2026-12-16): required for new
-- students, used for WhatsApp study updates. Stored in international format
-- ("+2348012345678"). whatsapp_updates records the student's choice; they can
-- turn it off in Settings, and messages must stop when it is false.
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS whatsapp_updates BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS phone_updated_at TIMESTAMPTZ;

ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_phone_format;
ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_phone_format
  CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{6,14}$');
