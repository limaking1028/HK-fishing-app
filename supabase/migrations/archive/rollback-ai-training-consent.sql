begin;

drop function if exists public.ai_training_consent_set(boolean, text);
drop function if exists public.ai_training_consent_get();
drop table if exists public.ai_training_consent;

commit;
