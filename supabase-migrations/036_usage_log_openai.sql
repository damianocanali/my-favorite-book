-- Pictures move from Together to OpenAI (api/_imageModel.js), so usage_log
-- must accept service = 'openai'. 'together' stays: old rows keep it.
--
-- Write-only here: NOT applied. Apply BEFORE the code goes live. Idempotent:
-- safe to re-run. Until it is applied pictures still work, but their cost
-- rows are refused and the admin cost page misses them.

alter table public.usage_log drop constraint if exists usage_log_service_check;
alter table public.usage_log add constraint usage_log_service_check
  check (service in ('anthropic', 'together', 'openai'));
