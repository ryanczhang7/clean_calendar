-- CAL-145 (Contract, Blocks 1 and 2): a kind's icon, expand-only. One
-- nullable text column and one backfill. No check: the column holds a key of
-- src/kinds/icons.ts, but any text is stored as written and the app decides
-- what draws (PO decision 2). No index, default, trigger, policy, grant or
-- publication statement: v1's per-table policies and grants, and 0003's
-- publication (no column list), cover a new column the moment it exists.
-- No transaction control: the backfill test applies this file inside a
-- rolled-back transaction.

-- (1) The column.
alter table public.kinds add column icon text;

-- (2) The backfill must not move updated_at (the outbox's conflict token).
alter table public.kinds disable trigger kinds_set_updated_at;

-- (3) A kind gets its icon when it is a seeded default whose name is, byte for
-- byte, still the seeded one (docs/wiki/design/kind-icons.md, "Defaults for
-- the eleven seeded kinds"). deleted_at is not read: a soft-deleted default
-- keeps its icon for when it is restored (PO decision 4).
update public.kinds
set icon = case name
  when 'Movies' then 'clapperboard'
  when 'Entertainment' then 'ticket'
  when 'Flights' then 'plane'
  when 'Hotel stays' then 'bed'
  when 'Other travel' then 'train'
  when 'Restaurant reservations' then 'utensils'
  when 'Birthdays' then 'cake'
  when 'Gym' then 'dumbbell'
  when 'Work / meetings' then 'briefcase'
  when 'Appointments' then 'stethoscope'
  when 'Social / personal' then 'users'
end
where is_default
  and name in (
    'Movies',
    'Entertainment',
    'Flights',
    'Hotel stays',
    'Other travel',
    'Restaurant reservations',
    'Birthdays',
    'Gym',
    'Work / meetings',
    'Appointments',
    'Social / personal'
  );

alter table public.kinds enable trigger kinds_set_updated_at;
