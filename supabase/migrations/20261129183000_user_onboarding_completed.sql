ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.users
  SET onboarding_completed = TRUE
  WHERE onboarding_completed = FALSE
    AND (
      jsonb_array_length(interests) > 0
      OR jsonb_array_length(availability) > 0
      OR intro <> ''
    );
