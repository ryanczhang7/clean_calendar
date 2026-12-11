-- CAL-135 (Contract, Blocks 1 and 3): a kind's booking type and an event's
-- template details, expand-only. Three nullable columns, three named checks,
-- one backfill. No index, default, trigger, policy, grant or publication
-- statement: v1's per-table policies and grants, and 0003's publication
-- (no column list, no row filter), cover a new column the moment it exists.
-- No transaction control: the backfill test applies this file inside a
-- rolled-back transaction.

-- (1) The three columns. A check whose expression is null passes, so SQL
-- NULL is accepted in each.
alter table public.kinds
  add column template text
    constraint kinds_template_known
    check (template in ('flight', 'hotel', 'movie'));

alter table public.events
  add column details jsonb
    constraint events_details_is_object
    check (jsonb_typeof(details) = 'object');

alter table public.event_overrides
  add column details jsonb
    constraint event_overrides_details_is_object
    check (jsonb_typeof(details) = 'object');

-- (2) The backfill must not move updated_at (the outbox's conflict token).
alter table public.kinds disable trigger kinds_set_updated_at;

-- (3) A kind gets its booking type when it is a seeded default whose name is,
-- byte for byte, still the seeded one. deleted_at is not read: a soft-deleted
-- default keeps its booking type for when it is restored (owner, 2026-12-10).
update public.kinds
set template = case name
  when 'Flights' then 'flight'
  when 'Hotel stays' then 'hotel'
  when 'Movies' then 'movie'
end
where is_default
  and name in ('Flights', 'Hotel stays', 'Movies');

alter table public.kinds enable trigger kinds_set_updated_at;
