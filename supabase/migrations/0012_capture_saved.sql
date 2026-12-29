-- CAL-153 (Contract, Block 1): what the owner saved, beside what was proposed.
-- One entry per proposal of the capture, in the proposals' order, null for each
-- one not saved. Null for the whole column means nothing was recorded, never
-- "saved unchanged". Expand-only: nullable, no default. No policy and no grant:
-- 0001's owner-only update policy and table grants cover the new column.
alter table public.capture_jobs add column saved jsonb;
