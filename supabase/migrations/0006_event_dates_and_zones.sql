-- CAL-117 (Contract, Blocks 1 to 4): plain dates and IANA zones on events and
-- overrides, expand-only. A v1 client never names the four new columns; the
-- triggers below complete its writes, and a v2 client's values are stored as
-- written. No transaction control: the backfill test applies this file inside
-- a rolled-back transaction.
--
-- The day rule (Block 2): day(t) is the UTC date of t + 13 hours, correct for
-- a local midnight saved at UTC-10:59 to UTC+13:00. An all-day end is stored
-- exclusive in v1, so end_date is the day before day(ends_at), clamped to
-- start_date for a malformed all-day row shorter than half a day.

-- (1) The eight columns.
alter table public.events
  add column start_date date,
  add column end_date date,
  add column start_tz text,
  add column end_tz text;

alter table public.event_overrides
  add column start_date date,
  add column end_date date,
  add column start_tz text,
  add column end_tz text;

-- (2) The backfill must not move updated_at (the outbox's conflict token).
alter table public.events disable trigger events_set_updated_at;
alter table public.event_overrides disable trigger event_overrides_set_updated_at;

-- (3) Backfill every row, soft-deleted ones included. A series keeps its own
-- zone when the database knows it; everything else gets the home zone.
update public.events
set
  start_tz = case
    when recurrence ->> 'tz' in (select name from pg_catalog.pg_timezone_names)
      then recurrence ->> 'tz'
    else 'America/Chicago'
  end,
  end_tz = case
    when recurrence ->> 'tz' in (select name from pg_catalog.pg_timezone_names)
      then recurrence ->> 'tz'
    else 'America/Chicago'
  end,
  start_date = case
    when all_day
      then ((starts_at + interval '13 hours') at time zone 'UTC')::date
  end,
  end_date = case
    when all_day then greatest(
      ((starts_at + interval '13 hours') at time zone 'UTC')::date,
      ((ends_at + interval '13 hours') at time zone 'UTC')::date - 1
    )
  end;

-- Overrides read the series' zone just backfilled. An override with no times
-- (a cancellation, a title change) keeps four nulls.
update public.event_overrides o
set
  start_tz = case
    when o.starts_at is not null or o.ends_at is not null then e.start_tz
  end,
  end_tz = case
    when o.starts_at is not null or o.ends_at is not null then e.start_tz
  end,
  start_date = case
    when coalesce(o.all_day, e.all_day) and o.starts_at is not null
      then ((o.starts_at + interval '13 hours') at time zone 'UTC')::date
  end,
  end_date = case
    when coalesce(o.all_day, e.all_day) and o.ends_at is not null
      then greatest(
        case
          when o.starts_at is not null
            then ((o.starts_at + interval '13 hours') at time zone 'UTC')::date
        end,
        ((o.ends_at + interval '13 hours') at time zone 'UTC')::date - 1
      )
  end
from public.events e
where e.id = o.event_id;

-- (4)
alter table public.events enable trigger events_set_updated_at;
alter table public.event_overrides enable trigger event_overrides_set_updated_at;

-- (5) A null on either side passes: a timed row has no dates.
alter table public.events
  add constraint events_dates_ordered check (end_date >= start_date);
alter table public.event_overrides
  add constraint event_overrides_dates_ordered check (end_date >= start_date);

-- (6) The triggers (Block 4). A v1 write never names the new columns: on
-- insert they arrive null, on update equal to the stored values. So a date
-- is derived when it is null, or when the instants moved and neither date
-- did. Zones are checked against pg_timezone_names, exactly and
-- case-sensitively, only on insert and when a zone changes; a check
-- constraint cannot do it, because tz database membership is not immutable.
create function public.events_fill_dates_and_zones()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  rederive boolean := false;
begin
  -- 1. Zones: no write leaves or makes a zone null.
  if new.start_tz is null then
    if tg_op = 'UPDATE' and old.start_tz is not null then
      new.start_tz := old.start_tz;
    elsif exists (
      select 1 from pg_catalog.pg_timezone_names z
      where z.name = new.recurrence ->> 'tz'
    ) then
      new.start_tz := new.recurrence ->> 'tz';
    else
      new.start_tz := 'America/Chicago';
    end if;
  end if;
  if new.end_tz is null then
    if tg_op = 'UPDATE' and old.end_tz is not null then
      new.end_tz := old.end_tz;
    else
      new.end_tz := new.start_tz;
    end if;
  end if;

  -- 2. Zone check, on insert and on a changed zone.
  if (tg_op = 'INSERT' or new.start_tz is distinct from old.start_tz)
     and not exists (
       select 1 from pg_catalog.pg_timezone_names z where z.name = new.start_tz
     ) then
    raise exception 'start_tz "%" is not a known IANA time zone', new.start_tz
      using errcode = 'check_violation';
  end if;
  if (tg_op = 'INSERT' or new.end_tz is distinct from old.end_tz)
     and not exists (
       select 1 from pg_catalog.pg_timezone_names z where z.name = new.end_tz
     ) then
    raise exception 'end_tz "%" is not a known IANA time zone', new.end_tz
      using errcode = 'check_violation';
  end if;

  -- 3. Dates, only for an all-day row.
  if new.all_day then
    if tg_op = 'UPDATE' then
      rederive :=
        new.start_date is not distinct from old.start_date
        and new.end_date is not distinct from old.end_date
        and ((new.starts_at, new.ends_at) is distinct from (old.starts_at, old.ends_at)
             or not old.all_day);
    end if;
    if new.start_date is null or rederive then
      new.start_date :=
        ((new.starts_at + interval '13 hours') at time zone 'UTC')::date;
    end if;
    if new.end_date is null or rederive then
      new.end_date := greatest(
        new.start_date,
        ((new.ends_at + interval '13 hours') at time zone 'UTC')::date - 1
      );
    end if;
  end if;

  return new;
end;
$$;

create function public.event_overrides_fill_dates_and_zones()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  series_all_day boolean;
  series_tz text;
  rederive boolean := false;
  dates_unnamed boolean := false;
begin
  -- A missing parent counts as not all-day, in the home zone.
  select e.all_day, e.start_tz into series_all_day, series_tz
  from public.events e
  where e.id = new.event_id;

  -- Whether the write named a date is decided on the write as it arrived,
  -- before step 0 clears anything: step 0's own clearing is not a named date.
  if tg_op = 'UPDATE' then
    dates_unnamed :=
      new.start_date is not distinct from old.start_date
      and new.end_date is not distinct from old.end_date;
  end if;

  -- 0. On update, a cleared instant clears what it set: its date, unless the
  --    write named a different one, and both zones once neither instant is
  --    left, unless the write named different ones (a v1 Undo leaves four
  --    nulls; a v2 write keeps what it wrote).
  if tg_op = 'UPDATE' then
    if old.starts_at is not null and new.starts_at is null
       and new.start_date is not distinct from old.start_date then
      new.start_date := null;
    end if;
    if old.ends_at is not null and new.ends_at is null
       and new.end_date is not distinct from old.end_date then
      new.end_date := null;
    end if;
    if new.starts_at is null and new.ends_at is null
       and new.start_tz is not distinct from old.start_tz
       and new.end_tz is not distinct from old.end_tz then
      new.start_tz := null;
      new.end_tz := null;
    end if;
  end if;

  -- 1. Zones, only for an override that carries a time.
  if new.starts_at is not null or new.ends_at is not null then
    if new.start_tz is null then
      if tg_op = 'UPDATE' and old.start_tz is not null then
        new.start_tz := old.start_tz;
      else
        new.start_tz := coalesce(series_tz, 'America/Chicago');
      end if;
    end if;
    if new.end_tz is null then
      if tg_op = 'UPDATE' and old.end_tz is not null then
        new.end_tz := old.end_tz;
      else
        new.end_tz := new.start_tz;
      end if;
    end if;
  end if;

  -- 2. Zone check, on non-null values, on insert and on a changed zone.
  if new.start_tz is not null
     and (tg_op = 'INSERT' or new.start_tz is distinct from old.start_tz)
     and not exists (
       select 1 from pg_catalog.pg_timezone_names z where z.name = new.start_tz
     ) then
    raise exception 'start_tz "%" is not a known IANA time zone', new.start_tz
      using errcode = 'check_violation';
  end if;
  if new.end_tz is not null
     and (tg_op = 'INSERT' or new.end_tz is distinct from old.end_tz)
     and not exists (
       select 1 from pg_catalog.pg_timezone_names z where z.name = new.end_tz
     ) then
    raise exception 'end_tz "%" is not a known IANA time zone', new.end_tz
      using errcode = 'check_violation';
  end if;

  -- 3. Dates, for an all-day override, each from its own instant.
  if coalesce(new.all_day, series_all_day, false) then
    if tg_op = 'UPDATE' then
      rederive :=
        dates_unnamed
        and ((new.starts_at, new.ends_at) is distinct from (old.starts_at, old.ends_at)
             or not coalesce(old.all_day, series_all_day, false));
    end if;
    if new.starts_at is not null and (new.start_date is null or rederive) then
      new.start_date :=
        ((new.starts_at + interval '13 hours') at time zone 'UTC')::date;
    end if;
    if new.ends_at is not null and (new.end_date is null or rederive) then
      new.end_date := greatest(
        new.start_date,
        ((new.ends_at + interval '13 hours') at time zone 'UTC')::date - 1
      );
    end if;
  end if;

  return new;
end;
$$;

create trigger events_fill_dates_and_zones
  before insert or update on public.events
  for each row execute function public.events_fill_dates_and_zones();

create trigger event_overrides_fill_dates_and_zones
  before insert or update on public.event_overrides
  for each row execute function public.event_overrides_fill_dates_and_zones();
