// CAL-117: events and event_overrides gain plain dates and zones (migration
// 0006). Needs a running local stack with the migrations applied
// (`pnpm exec supabase db reset`).
//
// AC-2, AC-3 and AC-4 put v1 rows in front of 0006 the way the Contract's
// Block 5 pins it: inside ONE transaction that is always rolled back, undo
// 0006, insert v1-shaped rows with fixed ids, apply the migration FILE read
// from disk, read everything back, roll back. The live database is never
// changed by them, and a mutation of the migration file takes effect here
// without `supabase db reset` (DV-1). AC-1 reads the catalog; AC-5, AC-6 and
// AC-7 write through PostgREST against the migrated stack, as a client does.
//
// Every date is read as `::text`, never through a JS Date; every instant as
// `(x at time zone 'UTC')::text`, which does not depend on the session zone.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  anonClient,
  clientFor,
  closeSql,
  LOOKALIKE_EMAIL,
  type LocalEnv,
  loadLocalEnv,
  OTHER_EMAIL,
  OWNER_EMAIL,
  serviceClient,
  sql,
  truncateClientTables,
} from "./helpers";

// Budget: every PostgREST call or statement is one local round trip, as in
// schema.db.test.ts and rls.db.test.ts (30 s, which also covers a cold
// `supabase status` and three sign-ins in beforeAll). The backfill fixture is
// one transaction of about forty statements plus the migration file; its
// budget scales with the rows it inserts and keeps 60 s as the floor
// (measured locally in RED, 2026-12-04: see the story's Handoff).
const BUDGET_MS = 30_000;

/** The migration under test, read from disk by the backfill fixture. */
const MIGRATION = join(
  import.meta.dirname,
  "..",
  "migrations",
  "0006_event_dates_and_zones.sql",
);

/** The owner's home zone (Contract, Block 3; owner, 2026-12-03). */
const HOME = "America/Chicago";

/** Postgres SQLSTATE check_violation, passed through by PostgREST as `code`. */
const CHECK_VIOLATION = "23514";

/** What PostgREST answers for an insert a row-level policy refuses. */
const RLS_REFUSED = "42501";

type Four = {
  start_date: string | null;
  end_date: string | null;
  start_tz: string | null;
  end_tz: string | null;
};

const FOUR_NULLS: Four = {
  start_date: null,
  end_date: null,
  start_tz: null,
  end_tz: null,
};

const FOUR_COLUMNS = "id, start_date, end_date, start_tz, end_tz";

let env: LocalEnv;

beforeAll(async () => {
  env = await loadLocalEnv();
}, BUDGET_MS);

afterAll(async () => {
  await closeSql();
}, BUDGET_MS);

beforeEach(async () => {
  await truncateClientTables(env);
}, BUDGET_MS);

// ---------------------------------------------------------------------------
// The AC-2 rows: Contract, Block 3. SETTLED - read out, not re-derived.

type DayRow = {
  label: string;
  startsAt: string;
  endsAt: string;
  startDate: string;
  endDate: string;
};

// zone, month (offset), starts_at, ends_at one-day, ends_at three-day,
// start_date, end_date one-day, end_date three-day.
const ZONE_LINES: [
  zone: string,
  month: string,
  startsAt: string,
  endsOne: string,
  endsThree: string,
  startDate: string,
  endOne: string,
  endThree: string,
][] = [
  [
    "America/Los_Angeles",
    "Jan (-8)",
    "2026-01-15T08:00:00Z",
    "2026-01-16T08:00:00Z",
    "2026-01-18T08:00:00Z",
    "2026-01-15",
    "2026-01-15",
    "2026-01-17",
  ],
  [
    "America/Los_Angeles",
    "Jul (-7)",
    "2026-07-15T07:00:00Z",
    "2026-07-16T07:00:00Z",
    "2026-07-18T07:00:00Z",
    "2026-07-15",
    "2026-07-15",
    "2026-07-17",
  ],
  [
    "America/Chicago",
    "Jan (-6)",
    "2026-01-15T06:00:00Z",
    "2026-01-16T06:00:00Z",
    "2026-01-18T06:00:00Z",
    "2026-01-15",
    "2026-01-15",
    "2026-01-17",
  ],
  [
    "America/Chicago",
    "Jul (-5)",
    "2026-07-15T05:00:00Z",
    "2026-07-16T05:00:00Z",
    "2026-07-18T05:00:00Z",
    "2026-07-15",
    "2026-07-15",
    "2026-07-17",
  ],
  [
    "Europe/London",
    "Jan (+0)",
    "2026-01-15T00:00:00Z",
    "2026-01-16T00:00:00Z",
    "2026-01-18T00:00:00Z",
    "2026-01-15",
    "2026-01-15",
    "2026-01-17",
  ],
  [
    "Europe/London",
    "Jul (+1)",
    "2026-07-14T23:00:00Z",
    "2026-07-15T23:00:00Z",
    "2026-07-17T23:00:00Z",
    "2026-07-15",
    "2026-07-15",
    "2026-07-17",
  ],
  [
    "Asia/Kolkata",
    "Jan (+5:30)",
    "2026-01-14T18:30:00Z",
    "2026-01-15T18:30:00Z",
    "2026-01-17T18:30:00Z",
    "2026-01-15",
    "2026-01-15",
    "2026-01-17",
  ],
  [
    "Asia/Kolkata",
    "Jul (+5:30)",
    "2026-07-14T18:30:00Z",
    "2026-07-15T18:30:00Z",
    "2026-07-17T18:30:00Z",
    "2026-07-15",
    "2026-07-15",
    "2026-07-17",
  ],
  [
    "Asia/Tokyo",
    "Jan (+9)",
    "2026-01-14T15:00:00Z",
    "2026-01-15T15:00:00Z",
    "2026-01-17T15:00:00Z",
    "2026-01-15",
    "2026-01-15",
    "2026-01-17",
  ],
  [
    "Asia/Tokyo",
    "Jul (+9)",
    "2026-07-14T15:00:00Z",
    "2026-07-15T15:00:00Z",
    "2026-07-17T15:00:00Z",
    "2026-07-15",
    "2026-07-15",
    "2026-07-17",
  ],
  [
    "Pacific/Auckland",
    "Jan (+13, its summer)",
    "2026-01-14T11:00:00Z",
    "2026-01-15T11:00:00Z",
    "2026-01-17T11:00:00Z",
    "2026-01-15",
    "2026-01-15",
    "2026-01-17",
  ],
  [
    "Pacific/Auckland",
    "Jul (+12)",
    "2026-07-14T12:00:00Z",
    "2026-07-15T12:00:00Z",
    "2026-07-17T12:00:00Z",
    "2026-07-15",
    "2026-07-15",
    "2026-07-17",
  ],
];

const AC2_ROWS: DayRow[] = ZONE_LINES.flatMap(
  ([
    zone,
    month,
    startsAt,
    endsOne,
    endsThree,
    startDate,
    endOne,
    endThree,
  ]) => [
    {
      label: `${zone} ${month}, one-day`,
      startsAt,
      endsAt: endsOne,
      startDate,
      endDate: endOne,
    },
    {
      label: `${zone} ${month}, three-day`,
      startsAt,
      endsAt: endsThree,
      startDate,
      endDate: endThree,
    },
  ],
);

/** Control: a shift of 14 hours or more puts Honolulu a day late. */
const HONOLULU: DayRow = {
  label: "Pacific/Honolulu Jan (-10), one-day (control: no overshoot)",
  startsAt: "2026-01-15T10:00:00Z",
  endsAt: "2026-01-16T10:00:00Z",
  startDate: "2026-01-15",
  endDate: "2026-01-15",
};

/** Control: without the greatest() clamp, end_date < start_date. */
const ONE_HOUR: DayRow = {
  label: "a malformed all-day row one hour long (control: the clamp)",
  startsAt: "2026-03-10T09:00:00Z",
  endsAt: "2026-03-10T10:00:00Z",
  startDate: "2026-03-10",
  endDate: "2026-03-10",
};

const DAY_ROWS: DayRow[] = [...AC2_ROWS, HONOLULU, ONE_HOUR];

// ---------------------------------------------------------------------------
// The AC-3 and AC-4 rows: Contract, Block 6.

/** A fixed, recognisable uuid per fixture row. */
const fid = (n: number): string =>
  `00000000-0000-4117-8000-${n.toString().padStart(12, "0")}`;

const KIND_ID = fid(1);
const dayRowId = (i: number): string => fid(100 + i);

type SeriesRow = {
  id: string;
  label: string;
  allDay: boolean;
  startsAt: string;
  endsAt: string;
  recurrence: string | null;
  deleted: boolean;
};

const TOKYO_TIMED_SERIES: SeriesRow = {
  id: fid(201),
  label: "a timed series whose recurrence.tz is Asia/Tokyo",
  allDay: false,
  startsAt: "2026-03-02T01:00:00Z",
  endsAt: "2026-03-02T02:00:00Z",
  recurrence: '{"freq":"weekly","until":null,"tz":"Asia/Tokyo"}',
  deleted: false,
};
const LONDON_ALL_DAY_SERIES: SeriesRow = {
  id: fid(202),
  label: "an all-day series whose recurrence.tz is Europe/London",
  allDay: true,
  startsAt: "2026-07-14T23:00:00Z",
  endsAt: "2026-07-15T23:00:00Z",
  recurrence: '{"freq":"weekly","until":null,"tz":"Europe/London"}',
  deleted: false,
};
const TIMED_SINGLE: SeriesRow = {
  id: fid(203),
  label: "a non-repeating timed event",
  allDay: false,
  startsAt: "2026-04-01T14:00:00Z",
  endsAt: "2026-04-01T15:00:00Z",
  recurrence: null,
  deleted: false,
};
const ALL_DAY_SINGLE: SeriesRow = {
  id: fid(204),
  label: "a non-repeating all-day event",
  allDay: true,
  startsAt: "2026-01-15T06:00:00Z",
  endsAt: "2026-01-16T06:00:00Z",
  recurrence: null,
  deleted: false,
};
const SOFT_DELETED: SeriesRow = {
  id: fid(205),
  label: "a soft-deleted all-day event",
  allDay: true,
  startsAt: "2026-01-14T15:00:00Z",
  endsAt: "2026-01-15T15:00:00Z",
  recurrence: null,
  deleted: true,
};
const UNKNOWN_ZONE_SERIES: SeriesRow = {
  id: fid(206),
  label: "a series whose recurrence.tz is Not/AZone",
  allDay: false,
  startsAt: "2026-05-05T09:00:00Z",
  endsAt: "2026-05-05T10:00:00Z",
  recurrence: '{"freq":"weekly","until":null,"tz":"Not/AZone"}',
  deleted: false,
};

const SERIES_ROWS: SeriesRow[] = [
  TOKYO_TIMED_SERIES,
  LONDON_ALL_DAY_SERIES,
  TIMED_SINGLE,
  ALL_DAY_SINGLE,
  SOFT_DELETED,
  UNKNOWN_ZONE_SERIES,
];

type OverrideRow = {
  id: string;
  eventId: string;
  occurrenceDate: string;
  cancelled: boolean;
  title: string | null;
  startsAt: string | null;
  endsAt: string | null;
};

const TOKYO_TIMES_OVERRIDE: OverrideRow = {
  id: fid(301),
  eventId: TOKYO_TIMED_SERIES.id,
  occurrenceDate: "2026-03-09",
  cancelled: false,
  title: null,
  startsAt: "2026-03-09T03:00:00Z",
  endsAt: "2026-03-09T04:00:00Z",
};
const TOKYO_CANCELLED_OVERRIDE: OverrideRow = {
  id: fid(302),
  eventId: TOKYO_TIMED_SERIES.id,
  occurrenceDate: "2026-03-16",
  cancelled: true,
  title: null,
  startsAt: null,
  endsAt: null,
};
const LONDON_TIMES_OVERRIDE: OverrideRow = {
  id: fid(303),
  eventId: LONDON_ALL_DAY_SERIES.id,
  occurrenceDate: "2026-07-22",
  cancelled: false,
  title: null,
  startsAt: "2026-07-21T23:00:00Z",
  endsAt: "2026-07-22T23:00:00Z",
};
const LONDON_TITLE_OVERRIDE: OverrideRow = {
  id: fid(304),
  eventId: LONDON_ALL_DAY_SERIES.id,
  occurrenceDate: "2026-07-29",
  cancelled: false,
  title: "Renamed occurrence",
  startsAt: null,
  endsAt: null,
};

const OVERRIDE_ROWS: OverrideRow[] = [
  TOKYO_TIMES_OVERRIDE,
  TOKYO_CANCELLED_OVERRIDE,
  LONDON_TIMES_OVERRIDE,
  LONDON_TITLE_OVERRIDE,
];

// ---------------------------------------------------------------------------
// The backfill fixture (Contract, Block 5). Run once, shared by AC-2/3/4.

/** What a row looked like, as text, before or after 0006. */
type Pinned = {
  starts_at: string | null;
  ends_at: string | null;
  updated_at: string;
  recurrence: string | null;
};
type After = Pinned & Four;

type Backfilled = {
  beforeEvents: Map<string, Pinned>;
  afterEvents: Map<string, After>;
  beforeOverrides: Map<string, Pinned>;
  afterOverrides: Map<string, After>;
};

/** Thrown from the `begin` callback so postgres.js rolls everything back. */
class Rollback extends Error {
  constructor(readonly captured: Backfilled) {
    super("rollback");
  }
}

const UNDO_0006 = `
  drop trigger if exists events_fill_dates_and_zones on public.events;
  drop trigger if exists event_overrides_fill_dates_and_zones on public.event_overrides;
  drop function if exists public.events_fill_dates_and_zones();
  drop function if exists public.event_overrides_fill_dates_and_zones();
  alter table public.events drop column if exists start_date, drop column if exists end_date,
    drop column if exists start_tz, drop column if exists end_tz;
  alter table public.event_overrides drop column if exists start_date, drop column if exists end_date,
    drop column if exists start_tz, drop column if exists end_tz;
`;

const PINNED_COLUMNS = `
  id::text as id,
  (starts_at at time zone 'UTC')::text as starts_at,
  (ends_at at time zone 'UTC')::text as ends_at,
  (updated_at at time zone 'UTC')::text as updated_at`;

const FOUR_AS_TEXT = `
  start_date::text as start_date, end_date::text as end_date, start_tz, end_tz`;

async function runBackfill(): Promise<Backfilled> {
  await truncateClientTables(env);
  const eventIds = DAY_ROWS.map((_, i) => dayRowId(i)).concat(
    SERIES_ROWS.map((r) => r.id),
  );
  const overrideIds = OVERRIDE_ROWS.map((r) => r.id);
  try {
    await sql(env).begin(async (tx) => {
      // 1, 2: the schema is 0005's.
      await tx`set local lock_timeout = '10s'`;
      await tx.unsafe(UNDO_0006);
      // 3: v1-shaped rows with fixed ids.
      await tx`insert into public.kinds (id, name, color_light, color_dark)
               values (${KIND_ID}, 'CAL-117 backfill fixture', '#112233', '#445566')`;
      for (const [i, r] of DAY_ROWS.entries()) {
        await tx`insert into public.events
                   (id, title, kind_id, starts_at, ends_at, all_day)
                 values (${dayRowId(i)}, ${r.label.slice(0, 120)}, ${KIND_ID},
                   ${r.startsAt}::timestamptz, ${r.endsAt}::timestamptz, true)`;
      }
      for (const r of SERIES_ROWS) {
        await tx`insert into public.events
                   (id, title, kind_id, starts_at, ends_at, all_day, recurrence, deleted_at)
                 values (${r.id}, ${r.label.slice(0, 120)}, ${KIND_ID},
                   ${r.startsAt}::timestamptz, ${r.endsAt}::timestamptz, ${r.allDay},
                   ${r.recurrence}::text::jsonb,
                   ${r.deleted ? "2026-06-01T00:00:00Z" : null}::timestamptz)`;
      }
      for (const o of OVERRIDE_ROWS) {
        await tx`insert into public.event_overrides
                   (id, event_id, occurrence_date, cancelled, title, starts_at, ends_at)
                 values (${o.id}, ${o.eventId}, ${o.occurrenceDate}::date, ${o.cancelled},
                   ${o.title}, ${o.startsAt}::timestamptz, ${o.endsAt}::timestamptz)`;
      }
      // 4: what each row looked like before, then a session zone that a
      // rule reading it (`starts_at::date`) gets wrong.
      const beforeEvents = await tx.unsafe<(Pinned & { id: string })[]>(
        `select ${PINNED_COLUMNS}, recurrence::text as recurrence
         from public.events where id = any($1::uuid[])`,
        [eventIds],
      );
      const beforeOverrides = await tx.unsafe<(Pinned & { id: string })[]>(
        `select ${PINNED_COLUMNS}, null::text as recurrence
         from public.event_overrides where id = any($1::uuid[])`,
        [overrideIds],
      );
      await tx`set local time zone 'Asia/Tokyo'`;
      // 5: the migration file itself, not a copy of its SQL.
      await tx.unsafe(readFileSync(MIGRATION, "utf8"));
      // 6: everything back, as text.
      const afterEvents = await tx.unsafe<(After & { id: string })[]>(
        `select ${PINNED_COLUMNS}, recurrence::text as recurrence, ${FOUR_AS_TEXT}
         from public.events where id = any($1::uuid[])`,
        [eventIds],
      );
      const afterOverrides = await tx.unsafe<(After & { id: string })[]>(
        `select ${PINNED_COLUMNS}, null::text as recurrence, ${FOUR_AS_TEXT}
         from public.event_overrides where id = any($1::uuid[])`,
        [overrideIds],
      );
      // 7: roll back; the captured values are what the tests assert on.
      throw new Rollback({
        beforeEvents: byId(beforeEvents),
        afterEvents: byId(afterEvents),
        beforeOverrides: byId(beforeOverrides),
        afterOverrides: byId(afterOverrides),
      });
    });
  } catch (e) {
    if (e instanceof Rollback) return e.captured;
    throw e;
  }
  throw new Error("the backfill transaction committed; it must roll back");
}

function byId<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  return new Map(rows.map((r) => [r.id, r]));
}

let backfill: Promise<Backfilled> | undefined;

/** The fixture runs once per file, however many describes ask for it. */
function backfilled(): Promise<Backfilled> {
  backfill ??= runBackfill();
  return backfill;
}

/** The backfill fixture's budget: 60 s floor, scaled by the rows it writes. */
const FIXTURE_BUDGET_MS =
  60_000 *
  Math.max(
    1,
    (DAY_ROWS.length + SERIES_ROWS.length + OVERRIDE_ROWS.length) / 40,
  );

function four(row: After | undefined): Four | undefined {
  if (!row) return undefined;
  return {
    start_date: row.start_date,
    end_date: row.end_date,
    start_tz: row.start_tz,
    end_tz: row.end_tz,
  };
}

// ---------------------------------------------------------------------------
// PostgREST and SQL helpers for AC-5 .. AC-7.

type Written = { id: string | null; code: string | null; message: string };

/** Insert through the service client; a refusal is returned, not thrown. */
async function svcInsert(
  table: "kinds" | "events" | "event_overrides",
  row: Record<string, unknown>,
): Promise<Written> {
  const { data, error } = await serviceClient(env)
    .from(table)
    .insert(row)
    .select("id");
  return {
    id: (data?.[0] as { id: string } | undefined)?.id ?? null,
    code: error?.code ?? null,
    message: error?.message ?? "",
  };
}

/** Insert through the service client; a refusal fails the test, naming it. */
async function mustInsert(
  table: "kinds" | "events" | "event_overrides",
  row: Record<string, unknown>,
): Promise<string> {
  const w = await svcInsert(table, row);
  if (w.code !== null || w.id === null) {
    throw new Error(`insert into ${table} was refused: ${w.code} ${w.message}`);
  }
  return w.id;
}

/** Update one row through the service client; a refusal is returned. */
async function svcUpdate(
  table: "events" | "event_overrides",
  id: string,
  patch: Record<string, unknown>,
): Promise<{ code: string | null; message: string; rows: number }> {
  const { data, error } = await serviceClient(env)
    .from(table)
    .update(patch)
    .eq("id", id)
    .select("id");
  return {
    code: error?.code ?? null,
    message: error?.message ?? "",
    rows: data?.length ?? 0,
  };
}

async function mustUpdate(
  table: "events" | "event_overrides",
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const u = await svcUpdate(table, id, patch);
  if (u.code !== null || u.rows !== 1) {
    throw new Error(
      `update of ${table} ${id} was refused or matched ${u.rows} rows: ` +
        `${u.code} ${u.message}`,
    );
  }
}

/** The four new columns of one row, read as `postgres`, dates as text. */
async function readFour(
  table: "events" | "event_overrides",
  id: string,
): Promise<Four> {
  const rows = await sql(env).unsafe<Four[]>(
    `select ${FOUR_AS_TEXT} from public.${table} where id = $1`,
    [id],
  );
  if (rows.length !== 1) throw new Error(`no ${table} row ${id}`);
  return { ...(rows[0] as Four) };
}

async function countWhere(
  table: "events" | "event_overrides",
  column: string,
  value: string,
): Promise<number> {
  const rows = await sql(env).unsafe<{ n: number }[]>(
    `select count(*)::int as n from public.${table} where ${column} = $1`,
    [value],
  );
  return rows[0]?.n ?? -1;
}

async function countRows(table: "events" | "event_overrides"): Promise<number> {
  const rows = await sql(env).unsafe<{ n: number }[]>(
    `select count(*)::int as n from public.${table}`,
  );
  return rows[0]?.n ?? -1;
}

async function newKind(): Promise<string> {
  return mustInsert("kinds", {
    name: `Kind ${Math.random().toString(36).slice(2, 10)}`,
    color_light: "#112233",
    color_dark: "#445566",
  });
}

const TIMED = {
  starts_at: "2026-11-02T15:00:00Z",
  ends_at: "2026-11-02T16:00:00Z",
};

// ---------------------------------------------------------------------------

describe("AC-1: the new constraints and triggers", () => {
  // CAL-135 Block 7: 0007 adds events_details_is_object, so the complete
  // list names it too (in conname order, after events_dates_ordered).
  it("events has events_dates_ordered CHECK ((end_date >= start_date)) beside its three v1 checks, unchanged, and 0007's events_details_is_object", async () => {
    const rows = await sql(env)<{ conname: string; def: string }[]>`
      select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where conrelid = 'public.events'::regclass and contype = 'c'
      order by conname`;
    expect(rows.map((r) => [r.conname, r.def])).toEqual([
      ["events_check", "CHECK ((ends_at > starts_at))"],
      ["events_dates_ordered", "CHECK ((end_date >= start_date))"],
      [
        "events_details_is_object",
        "CHECK ((jsonb_typeof(details) = 'object'::text))",
      ],
      [
        "events_origin_check",
        "CHECK ((origin = ANY (ARRAY['manual'::text, 'capture'::text])))",
      ],
      [
        "events_title_check",
        "CHECK (((length(title) >= 1) AND (length(title) <= 120)))",
      ],
    ]);
  });

  // CAL-135 Block 7: 0007 adds event_overrides_details_is_object.
  it("event_overrides has exactly two checks, event_overrides_dates_ordered CHECK ((end_date >= start_date)) and 0007's event_overrides_details_is_object", async () => {
    const rows = await sql(env)<{ conname: string; def: string }[]>`
      select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where conrelid = 'public.event_overrides'::regclass and contype = 'c'
      order by conname`;
    expect(rows.map((r) => [r.conname, r.def])).toEqual([
      ["event_overrides_dates_ordered", "CHECK ((end_date >= start_date))"],
      [
        "event_overrides_details_is_object",
        "CHECK ((jsonb_typeof(details) = 'object'::text))",
      ],
    ]);
  });

  it("each table has its fill_dates_and_zones trigger, BEFORE INSERT OR UPDATE FOR EACH ROW (tgtype 23), and its set_updated_at trigger still enabled", async () => {
    const rows = await sql(env)<
      {
        relname: string;
        tgname: string;
        tgtype: number;
        tgenabled: string;
        fn: string;
      }[]
    >`
      select c.relname, t.tgname, t.tgtype, t.tgenabled::text as tgenabled,
             pn.nspname || '.' || p.proname as fn
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_proc p on p.oid = t.tgfoid
      join pg_namespace pn on pn.oid = p.pronamespace
      where t.tgrelid in ('public.events'::regclass, 'public.event_overrides'::regclass)
        and not t.tgisinternal
      order by c.relname, t.tgname`;
    expect(
      rows.map((r) => [r.relname, r.tgname, r.tgtype, r.tgenabled, r.fn]),
    ).toEqual([
      [
        "event_overrides",
        "event_overrides_fill_dates_and_zones",
        23,
        "O",
        "public.event_overrides_fill_dates_and_zones",
      ],
      [
        "event_overrides",
        "event_overrides_set_updated_at",
        19,
        "O",
        "public.set_updated_at",
      ],
      [
        "events",
        "events_fill_dates_and_zones",
        23,
        "O",
        "public.events_fill_dates_and_zones",
      ],
      ["events", "events_set_updated_at", 19, "O", "public.set_updated_at"],
    ]);
  });

  it("both trigger functions are plpgsql, return trigger, run as the invoker and pin search_path to ''", async () => {
    const rows = await sql(env)<
      {
        proname: string;
        lang: string;
        rettype: string;
        secdef: boolean;
        config: string[] | null;
      }[]
    >`
      select p.proname, l.lanname as lang, p.prorettype::regtype::text as rettype,
             p.prosecdef as secdef, p.proconfig as config
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_language l on l.oid = p.prolang
      where n.nspname = 'public'
        and p.proname in ('events_fill_dates_and_zones',
                          'event_overrides_fill_dates_and_zones')
      order by p.proname`;
    expect(
      rows.map((r) => [r.proname, r.lang, r.rettype, r.secdef, r.config]),
    ).toEqual([
      [
        "event_overrides_fill_dates_and_zones",
        "plpgsql",
        "trigger",
        false,
        ['search_path=""'],
      ],
      [
        "events_fill_dates_and_zones",
        "plpgsql",
        "trigger",
        false,
        ['search_path=""'],
      ],
    ]);
  });
});

describe("AC-2: all-day rows are backfilled to their local day", () => {
  let b: Backfilled;
  beforeAll(async () => {
    b = await backfilled();
  }, FIXTURE_BUDGET_MS);

  for (const [i, r] of DAY_ROWS.entries()) {
    it(`${r.label}, saved as ${r.startsAt} to ${r.endsAt}, is backfilled to ${r.startDate} .. ${r.endDate}`, () => {
      const row = b.afterEvents.get(dayRowId(i));
      expect({
        start_date: row?.start_date,
        end_date: row?.end_date,
      }).toEqual({ start_date: r.startDate, end_date: r.endDate });
    });
  }

  it("the backfill leaves every row's starts_at, ends_at and updated_at exactly as inserted", () => {
    const moved: string[] = [];
    for (const [id, before] of b.beforeEvents) {
      const after = b.afterEvents.get(id);
      for (const k of ["starts_at", "ends_at", "updated_at"] as const) {
        if (after?.[k] !== before[k]) {
          moved.push(`${id} ${k}: ${before[k]} -> ${after?.[k]}`);
        }
      }
    }
    expect(b.beforeEvents.size).toBe(DAY_ROWS.length + SERIES_ROWS.length);
    expect(moved).toEqual([]);
  });
});

describe("AC-3: zones are backfilled", () => {
  let b: Backfilled;
  beforeAll(async () => {
    b = await backfilled();
  }, FIXTURE_BUDGET_MS);

  const cases: [row: SeriesRow, expected: Four][] = [
    [
      TOKYO_TIMED_SERIES,
      {
        start_date: null,
        end_date: null,
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      },
    ],
    [
      LONDON_ALL_DAY_SERIES,
      {
        start_date: "2026-07-15",
        end_date: "2026-07-15",
        start_tz: "Europe/London",
        end_tz: "Europe/London",
      },
    ],
    [
      TIMED_SINGLE,
      { start_date: null, end_date: null, start_tz: HOME, end_tz: HOME },
    ],
    [
      ALL_DAY_SINGLE,
      {
        start_date: "2026-01-15",
        end_date: "2026-01-15",
        start_tz: HOME,
        end_tz: HOME,
      },
    ],
    [
      SOFT_DELETED,
      {
        start_date: "2026-01-15",
        end_date: "2026-01-15",
        start_tz: HOME,
        end_tz: HOME,
      },
    ],
    [
      UNKNOWN_ZONE_SERIES,
      { start_date: null, end_date: null, start_tz: HOME, end_tz: HOME },
    ],
  ];

  for (const [row, expected] of cases) {
    it(`${row.label} gets ${expected.start_tz} in both zones and dates ${expected.start_date} .. ${expected.end_date}`, () => {
      expect(four(b.afterEvents.get(row.id))).toEqual(expected);
    });
  }

  it("no row's recurrence value is changed by the backfill", () => {
    const changed: string[] = [];
    for (const [id, before] of b.beforeEvents) {
      const after = b.afterEvents.get(id);
      if (after?.recurrence !== before.recurrence) {
        changed.push(`${id}: ${before.recurrence} -> ${after?.recurrence}`);
      }
    }
    expect(b.beforeEvents.size).toBe(DAY_ROWS.length + SERIES_ROWS.length);
    expect(changed).toEqual([]);
  });
});

describe("AC-4: overrides are backfilled", () => {
  let b: Backfilled;
  beforeAll(async () => {
    b = await backfilled();
  }, FIXTURE_BUDGET_MS);

  it("an override that changed the times of a timed Asia/Tokyo series has Asia/Tokyo twice and no dates", () => {
    expect(four(b.afterOverrides.get(TOKYO_TIMES_OVERRIDE.id))).toEqual({
      start_date: null,
      end_date: null,
      start_tz: "Asia/Tokyo",
      end_tz: "Asia/Tokyo",
    });
  });

  it("an override that only cancelled an occurrence of the Tokyo series keeps four nulls", () => {
    expect(four(b.afterOverrides.get(TOKYO_CANCELLED_OVERRIDE.id))).toEqual(
      FOUR_NULLS,
    );
  });

  it("an override with all_day null and times 2026-07-21T23:00Z .. 2026-07-22T23:00Z on the all-day London series gets 2026-07-22 .. 2026-07-22 and Europe/London twice", () => {
    expect(four(b.afterOverrides.get(LONDON_TIMES_OVERRIDE.id))).toEqual({
      start_date: "2026-07-22",
      end_date: "2026-07-22",
      start_tz: "Europe/London",
      end_tz: "Europe/London",
    });
  });

  it("an override that only renamed an occurrence of the London series keeps four nulls", () => {
    expect(four(b.afterOverrides.get(LONDON_TITLE_OVERRIDE.id))).toEqual(
      FOUR_NULLS,
    );
  });

  it("the backfill leaves every override's starts_at, ends_at and updated_at exactly as inserted", () => {
    const moved: string[] = [];
    for (const [id, before] of b.beforeOverrides) {
      const after = b.afterOverrides.get(id);
      for (const k of ["starts_at", "ends_at", "updated_at"] as const) {
        if (after?.[k] !== before[k]) {
          moved.push(`${id} ${k}: ${before[k]} -> ${after?.[k]}`);
        }
      }
    }
    expect(b.beforeOverrides.size).toBe(OVERRIDE_ROWS.length);
    expect(moved).toEqual([]);
  });
});

describe("AC-5: a v1-shaped write is completed", () => {
  let kindId: string;
  beforeEach(async () => {
    kindId = await newKind();
  }, BUDGET_MS);

  /** A v1 event payload: it never names the four new columns. */
  const v1 = (row: Record<string, unknown>) => ({
    title: "v1 write",
    kind_id: kindId,
    ...row,
  });

  it("an all-day Auckland Jan one-day insert gets 2026-01-15 .. 2026-01-15 and the home zone twice", async () => {
    const id = await mustInsert(
      "events",
      v1({
        all_day: true,
        starts_at: "2026-01-14T11:00:00Z",
        ends_at: "2026-01-15T11:00:00Z",
      }),
    );
    expect(await readFour("events", id)).toEqual({
      start_date: "2026-01-15",
      end_date: "2026-01-15",
      start_tz: HOME,
      end_tz: HOME,
    });
  });

  it("an all-day Kolkata Jul three-day insert gets 2026-07-15 .. 2026-07-17", async () => {
    const id = await mustInsert(
      "events",
      v1({
        all_day: true,
        starts_at: "2026-07-14T18:30:00Z",
        ends_at: "2026-07-17T18:30:00Z",
      }),
    );
    expect(await readFour("events", id)).toEqual({
      start_date: "2026-07-15",
      end_date: "2026-07-17",
      start_tz: HOME,
      end_tz: HOME,
    });
  });

  it("a timed insert gets the home zone twice and no dates", async () => {
    const id = await mustInsert("events", v1(TIMED));
    expect(await readFour("events", id)).toEqual({
      start_date: null,
      end_date: null,
      start_tz: HOME,
      end_tz: HOME,
    });
  });

  it("a series inserted with recurrence.tz Asia/Tokyo gets Asia/Tokyo twice", async () => {
    const id = await mustInsert(
      "events",
      v1({
        ...TIMED,
        recurrence: { freq: "weekly", until: null, tz: "Asia/Tokyo" },
      }),
    );
    expect(await readFour("events", id)).toEqual({
      start_date: null,
      end_date: null,
      start_tz: "Asia/Tokyo",
      end_tz: "Asia/Tokyo",
    });
  });

  it("a v1 update that moves an all-day row's instants to 2026-02-02T15:00Z .. 2026-02-03T15:00Z moves its dates to 2026-02-03 .. 2026-02-03 and keeps its zones", async () => {
    const id = await mustInsert(
      "events",
      v1({
        all_day: true,
        starts_at: "2026-01-14T11:00:00Z",
        ends_at: "2026-01-15T11:00:00Z",
      }),
    );
    await mustUpdate("events", id, {
      starts_at: "2026-02-02T15:00:00Z",
      ends_at: "2026-02-03T15:00:00Z",
    });
    expect(await readFour("events", id)).toEqual({
      start_date: "2026-02-03",
      end_date: "2026-02-03",
      start_tz: HOME,
      end_tz: HOME,
    });
  });

  it("a v1 update that turns a timed row all-day with Chicago-midnight instants derives its dates", async () => {
    const id = await mustInsert("events", v1(TIMED));
    await mustUpdate("events", id, {
      all_day: true,
      starts_at: "2026-05-04T05:00:00Z",
      ends_at: "2026-05-05T05:00:00Z",
    });
    expect(await readFour("events", id)).toEqual({
      start_date: "2026-05-04",
      end_date: "2026-05-04",
      start_tz: HOME,
      end_tz: HOME,
    });
  });

  it("an update that sends start_tz and end_tz null keeps the previous zones, not a re-derived home zone", async () => {
    const id = await mustInsert(
      "events",
      v1({ ...TIMED, start_tz: "Europe/London", end_tz: "Europe/London" }),
    );
    await mustUpdate("events", id, { start_tz: null, end_tz: null });
    expect(await readFour("events", id)).toEqual({
      start_date: null,
      end_date: null,
      start_tz: "Europe/London",
      end_tz: "Europe/London",
    });
  });

  describe("overrides on an all-day series whose recurrence.tz is Asia/Tokyo", () => {
    let seriesId: string;
    beforeEach(async () => {
      seriesId = await mustInsert(
        "events",
        v1({
          all_day: true,
          starts_at: "2026-08-02T15:00:00Z",
          ends_at: "2026-08-03T15:00:00Z",
          recurrence: { freq: "weekly", until: null, tz: "Asia/Tokyo" },
        }),
      );
    }, BUDGET_MS);

    it("an override inserted with times 2026-08-09T15:00Z .. 2026-08-10T15:00Z gets 2026-08-10 .. 2026-08-10 and the series' zone twice", async () => {
      const id = await mustInsert("event_overrides", {
        event_id: seriesId,
        occurrence_date: "2026-08-10",
        starts_at: "2026-08-09T15:00:00Z",
        ends_at: "2026-08-10T15:00:00Z",
      });
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-10",
        end_date: "2026-08-10",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
    });

    it("an override inserted as only a cancellation keeps four nulls", async () => {
      const id = await mustInsert("event_overrides", {
        event_id: seriesId,
        occurrence_date: "2026-08-17",
        cancelled: true,
      });
      expect(await readFour("event_overrides", id)).toEqual(FOUR_NULLS);
    });

    it("a v1 update that moves an override's instants to 2026-08-16T15:00Z .. 2026-08-18T15:00Z moves its dates to 2026-08-17 .. 2026-08-18", async () => {
      const id = await mustInsert("event_overrides", {
        event_id: seriesId,
        occurrence_date: "2026-08-10",
        starts_at: "2026-08-09T15:00:00Z",
        ends_at: "2026-08-10T15:00:00Z",
      });
      await mustUpdate("event_overrides", id, {
        starts_at: "2026-08-16T15:00:00Z",
        ends_at: "2026-08-18T15:00:00Z",
      });
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-17",
        end_date: "2026-08-18",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
    });

    // R-2: the v1 Undo of a moved occurrence (CalendarPage.tsx, scope
    // "occurrence") writes starts_at null and ends_at null back onto the
    // override, naming no other column. Contract Block 4: an override with no
    // times has four nulls, so the moved day's dates and both zones must go.
    it("a v1 update that clears a moved override's times (the Undo) leaves four nulls, not the moved day's dates and zones", async () => {
      const id = await mustInsert("event_overrides", {
        event_id: seriesId,
        occurrence_date: "2026-08-10",
        starts_at: "2026-08-11T15:00:00Z",
        ends_at: "2026-08-12T15:00:00Z",
      });
      // Precondition: the move was completed, so there is something to clear.
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-12",
        end_date: "2026-08-12",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
      await mustUpdate("event_overrides", id, {
        starts_at: null,
        ends_at: null,
      });
      expect(await readFour("event_overrides", id)).toEqual(FOUR_NULLS);
    });

    // R-3, diff review round 2, finding 1: an override that had only an end
    // (the sheet extended the end alone), then was dragged to new times, then
    // the drag was undone - the v1 Undo writes starts_at null and the first
    // ends_at back. The cleared start takes its date with it; the restored end
    // must get its own date back (13-hour day rule: 2026-08-11T15:00Z + 13 h is
    // 2026-08-12, exclusive end, so 2026-08-11), not keep the moved day's.
    it("a v1 Undo that clears a moved override's start and restores its first end leaves no start date and the first end date, not the moved day's", async () => {
      const id = await mustInsert("event_overrides", {
        event_id: seriesId,
        occurrence_date: "2026-08-10",
        ends_at: "2026-08-11T15:00:00Z",
      });
      // Precondition: an end-only override has an end date and no start date.
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: null,
        end_date: "2026-08-11",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
      // The move: a v1 write of both times.
      await mustUpdate("event_overrides", id, {
        starts_at: "2026-08-16T15:00:00Z",
        ends_at: "2026-08-18T15:00:00Z",
      });
      // Precondition: the move re-derived both dates, so the end date differs
      // from the one the Undo must restore.
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-17",
        end_date: "2026-08-18",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
      // The Undo: exactly the two columns the app sends.
      await mustUpdate("event_overrides", id, {
        starts_at: null,
        ends_at: "2026-08-11T15:00:00Z",
      });
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: null,
        end_date: "2026-08-11",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
    });

    // The mirror of the test above: a start-only override, moved, then undone
    // with ends_at null and the first starts_at. It exercises the other
    // clearing clause (ends_at / end_date) and the start branch of the
    // re-derivation, so it can fail on its own.
    it("a v1 Undo that clears a moved override's end and restores its first start leaves the first start date and no end date, not the moved day's", async () => {
      const id = await mustInsert("event_overrides", {
        event_id: seriesId,
        occurrence_date: "2026-08-10",
        starts_at: "2026-08-09T15:00:00Z",
      });
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-10",
        end_date: null,
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
      await mustUpdate("event_overrides", id, {
        starts_at: "2026-08-16T15:00:00Z",
        ends_at: "2026-08-18T15:00:00Z",
      });
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-17",
        end_date: "2026-08-18",
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
      await mustUpdate("event_overrides", id, {
        starts_at: "2026-08-09T15:00:00Z",
        ends_at: null,
      });
      expect(await readFour("event_overrides", id)).toEqual({
        start_date: "2026-08-10",
        end_date: null,
        start_tz: "Asia/Tokyo",
        end_tz: "Asia/Tokyo",
      });
    });
  });
});

describe("AC-6: a v2 write is stored as written", () => {
  let kindId: string;
  beforeEach(async () => {
    kindId = await newKind();
  }, BUDGET_MS);

  // The dates deliberately DISAGREE with the instants (which give
  // 2027-03-10 .. 2027-03-10): a trigger that always derives fails here.
  const V2_WRITTEN: Four = {
    start_date: "2027-03-12",
    end_date: "2027-03-14",
    start_tz: "Asia/Tokyo",
    end_tz: "Europe/London",
  };
  const v2Row = () => ({
    title: "v2 write",
    kind_id: kindId,
    all_day: true,
    starts_at: "2027-03-10T06:00:00Z",
    ends_at: "2027-03-11T06:00:00Z",
    ...V2_WRITTEN,
  });

  it("an all-day insert with dates that disagree with its instants reads back exactly as written", async () => {
    const id = await mustInsert("events", v2Row());
    expect(await readFour("events", id)).toEqual(V2_WRITTEN);
  });

  it("a title-only update leaves the written dates and zones alone", async () => {
    const id = await mustInsert("events", v2Row());
    await mustUpdate("events", id, { title: "v2 renamed" });
    expect(await readFour("events", id)).toEqual(V2_WRITTEN);
  });

  it("an update that changes instants and dates together stores the dates it wrote", async () => {
    const id = await mustInsert("events", v2Row());
    await mustUpdate("events", id, {
      starts_at: "2027-04-01T06:00:00Z",
      ends_at: "2027-04-02T06:00:00Z",
      start_date: "2027-04-05",
      end_date: "2027-04-06",
    });
    expect(await readFour("events", id)).toEqual({
      ...V2_WRITTEN,
      start_date: "2027-04-05",
      end_date: "2027-04-06",
    });
  });

  it("an update of the zones alone stores them and leaves the dates", async () => {
    const id = await mustInsert("events", v2Row());
    await mustUpdate("events", id, {
      start_tz: "America/Chicago",
      end_tz: "Asia/Kolkata",
    });
    expect(await readFour("events", id)).toEqual({
      ...V2_WRITTEN,
      start_tz: "America/Chicago",
      end_tz: "Asia/Kolkata",
    });
  });

  // Contract, Block 4: exact, case-sensitive membership of pg_timezone_names.
  // PST and america/chicago confirmed absent on the local image, 2026-12-04.
  const ACCEPTED = ["America/Chicago", "Asia/Kolkata", "Etc/UTC", "UTC"];
  const REFUSED = ["Mars/Phobos", "america/chicago", "PST", ""];
  const BASE_ZONE = "Europe/London";

  for (const column of ["start_tz", "end_tz"] as const) {
    for (const value of ACCEPTED) {
      it(`an insert with ${column} '${value}' is accepted and stored`, async () => {
        const title = `accept ${column} ${value}`;
        const w = await svcInsert("events", {
          title,
          kind_id: kindId,
          ...TIMED,
          start_tz: BASE_ZONE,
          [column]: value,
        });
        expect({ code: w.code, message: w.message }).toEqual({
          code: null,
          message: "",
        });
        const stored = await readFour("events", w.id as string);
        expect(stored[column]).toBe(value);
      });

      it(`an update setting ${column} to '${value}' is accepted and stored`, async () => {
        const id = await mustInsert("events", {
          title: "zone update",
          kind_id: kindId,
          ...TIMED,
          start_tz: BASE_ZONE,
          end_tz: BASE_ZONE,
        });
        const u = await svcUpdate("events", id, { [column]: value });
        expect({ code: u.code, rows: u.rows }).toEqual({ code: null, rows: 1 });
        expect((await readFour("events", id))[column]).toBe(value);
      });
    }

    for (const value of REFUSED) {
      it(`an insert with ${column} '${value}' is refused as a check violation naming the id, and nothing is stored`, async () => {
        const title = `refuse ${column} '${value}'`;
        const w = await svcInsert("events", {
          title,
          kind_id: kindId,
          ...TIMED,
          start_tz: BASE_ZONE,
          [column]: value,
        });
        expect(w.code).toBe(CHECK_VIOLATION);
        if (value !== "") expect(w.message).toContain(value);
        expect(await countWhere("events", "title", title)).toBe(0);
      });

      it(`an update setting ${column} to '${value}' is refused as a check violation and the stored zone stays`, async () => {
        const id = await mustInsert("events", {
          title: "zone update",
          kind_id: kindId,
          ...TIMED,
          start_tz: BASE_ZONE,
          end_tz: BASE_ZONE,
        });
        const u = await svcUpdate("events", id, { [column]: value });
        expect(u.code).toBe(CHECK_VIOLATION);
        if (value !== "") expect(u.message).toContain(value);
        expect((await readFour("events", id))[column]).toBe(BASE_ZONE);
      });
    }
  }

  it("an override with times written with start_tz 'PST' is refused as a check violation", async () => {
    const eventId = await mustInsert("events", {
      title: "series",
      kind_id: kindId,
      ...TIMED,
    });
    const w = await svcInsert("event_overrides", {
      event_id: eventId,
      occurrence_date: "2026-11-09",
      starts_at: "2026-11-09T15:00:00Z",
      ends_at: "2026-11-09T16:00:00Z",
      start_tz: "PST",
    });
    expect(w.code).toBe(CHECK_VIOLATION);
    expect(w.message).toContain("PST");
  });

  it("an event with end_date before start_date is refused by events_dates_ordered", async () => {
    const w = await svcInsert("events", {
      ...v2Row(),
      start_date: "2027-03-12",
      end_date: "2027-03-11",
    });
    expect(w.code).toBe(CHECK_VIOLATION);
    expect(w.message).toContain("events_dates_ordered");
  });

  it("an event with end_date equal to start_date is accepted", async () => {
    const id = await mustInsert("events", {
      ...v2Row(),
      start_date: "2027-03-12",
      end_date: "2027-03-12",
    });
    expect(await readFour("events", id)).toEqual({
      ...V2_WRITTEN,
      start_date: "2027-03-12",
      end_date: "2027-03-12",
    });
  });

  it("an override with end_date before start_date is refused by event_overrides_dates_ordered", async () => {
    const eventId = await mustInsert("events", v2Row());
    const w = await svcInsert("event_overrides", {
      event_id: eventId,
      occurrence_date: "2027-03-17",
      start_date: "2027-03-18",
      end_date: "2027-03-17",
    });
    expect(w.code).toBe(CHECK_VIOLATION);
    expect(w.message).toContain("event_overrides_dates_ordered");
  });

  it("an override with end_date equal to start_date is accepted", async () => {
    const eventId = await mustInsert("events", v2Row());
    const id = await mustInsert("event_overrides", {
      event_id: eventId,
      occurrence_date: "2027-03-17",
      start_date: "2027-03-18",
      end_date: "2027-03-18",
    });
    expect(await readFour("event_overrides", id)).toEqual({
      start_date: "2027-03-18",
      end_date: "2027-03-18",
      start_tz: null,
      end_tz: null,
    });
  });

  // R-3, diff review round 2, finding 2. Contract Block 4 (amended R-2): a v2
  // write that clears the times and names dates or zones different from the
  // stored ones keeps what it wrote - the clearing applies only to what the
  // write left unchanged.
  it("an override update that clears the times and names new dates and zones stores those dates and zones as written", async () => {
    const eventId = await mustInsert("events", v2Row());
    const id = await mustInsert("event_overrides", {
      event_id: eventId,
      occurrence_date: "2027-03-17",
      starts_at: "2027-03-16T15:00:00Z",
      ends_at: "2027-03-17T15:00:00Z",
    });
    // Precondition: the stored dates and zones differ from those written next.
    expect(await readFour("event_overrides", id)).toEqual({
      start_date: "2027-03-17",
      end_date: "2027-03-17",
      start_tz: "Asia/Tokyo",
      end_tz: "Asia/Tokyo",
    });
    const written: Four = {
      start_date: "2027-03-12",
      end_date: "2027-03-14",
      start_tz: "Europe/London",
      end_tz: "Europe/London",
    };
    await mustUpdate("event_overrides", id, {
      starts_at: null,
      ends_at: null,
      ...written,
    });
    expect(await readFour("event_overrides", id)).toEqual(written);
  });
});

describe("AC-7: row-level security covers the new columns", () => {
  let owner: SupabaseClient;
  let strangers: [label: string, client: SupabaseClient][];

  beforeAll(async () => {
    owner = await clientFor(env, OWNER_EMAIL);
    strangers = [
      [`another e-mail (${OTHER_EMAIL})`, await clientFor(env, OTHER_EMAIL)],
      [
        `the lookalike e-mail (${LOOKALIKE_EMAIL})`,
        await clientFor(env, LOOKALIKE_EMAIL),
      ],
    ];
  }, BUDGET_MS);

  const STORED: Four = {
    start_date: "2027-05-01",
    end_date: "2027-05-01",
    start_tz: "America/Chicago",
    end_tz: "America/Chicago",
  };
  const WRITTEN: Four = {
    start_date: "2027-06-01",
    end_date: "2027-06-02",
    start_tz: "Asia/Tokyo",
    end_tz: "Europe/London",
  };
  const UPDATED: Four = {
    start_date: "2027-06-03",
    end_date: "2027-06-04",
    start_tz: "Asia/Kolkata",
    end_tz: "Etc/UTC",
  };

  for (const table of ["events", "event_overrides"] as const) {
    describe(table, () => {
      let kindId: string;
      let parentId: string;
      let existingId: string;

      /** A new row of `table` carrying the four columns. */
      const rowWith = (cols: Four, n: number): Record<string, unknown> =>
        table === "events"
          ? {
              title: `RLS ${n}`,
              kind_id: kindId,
              all_day: true,
              starts_at: "2027-05-01T05:00:00Z",
              ends_at: "2027-05-02T05:00:00Z",
              ...cols,
            }
          : {
              event_id: parentId,
              occurrence_date: `2027-05-${String(n).padStart(2, "0")}`,
              all_day: true,
              starts_at: "2027-05-01T05:00:00Z",
              ends_at: "2027-05-02T05:00:00Z",
              ...cols,
            };

      beforeEach(async () => {
        kindId = await newKind();
        parentId = await mustInsert("events", {
          title: "RLS parent",
          kind_id: kindId,
          ...TIMED,
        });
        existingId = await mustInsert(table, rowWith(STORED, 1));
      }, BUDGET_MS);

      it(`the owner inserts a ${table} row carrying the four columns, reads them back and updates them`, async () => {
        const ins = await owner
          .from(table)
          .insert(rowWith(WRITTEN, 2))
          .select("id");
        expect({
          code: ins.error?.code ?? null,
          rows: ins.data?.length,
        }).toEqual({ code: null, rows: 1 });
        const id = (ins.data?.[0] as { id: string } | undefined)?.id as string;
        const read = await owner
          .from(table)
          .select(FOUR_COLUMNS)
          .eq("id", id)
          .single();
        expect(read.error).toBeNull();
        expect(read.data).toEqual({ id, ...WRITTEN });
        const upd = await owner
          .from(table)
          .update(UPDATED)
          .eq("id", id)
          .select("id");
        expect({
          code: upd.error?.code ?? null,
          rows: upd.data?.length,
        }).toEqual({ code: null, rows: 1 });
        expect(await readFour(table, id)).toEqual(UPDATED);
      });

      for (const index of [0, 1]) {
        const who = () => {
          const found = strangers[index];
          if (!found) throw new Error(`no stranger client ${index}`);
          return found;
        };
        const label = index === 0 ? "another e-mail" : "the lookalike e-mail";

        it(`${label} selects zero ${table} rows when selecting the four columns`, async () => {
          const { data, error } = await who()[1]
            .from(table)
            .select(FOUR_COLUMNS);
          expect(error).toBeNull();
          expect(data).toEqual([]);
        });

        it(`${label} is refused an insert into ${table} carrying the four columns`, async () => {
          const before = await countRows(table);
          const { error } = await who()[1]
            .from(table)
            .insert(rowWith(WRITTEN, 3));
          expect(error?.code).toBe(RLS_REFUSED);
          expect(await countRows(table)).toBe(before);
        });

        it(`${label} updates zero ${table} rows when writing the four columns, and they stay as stored`, async () => {
          const { data, error } = await who()[1]
            .from(table)
            .update(UPDATED)
            .eq("id", existingId)
            .select("id");
          expect(error).toBeNull();
          expect(data).toEqual([]);
          expect(await readFour(table, existingId)).toEqual(STORED);
        });
      }

      it(`the anon key alone selects zero ${table} rows when selecting the four columns`, async () => {
        const { data, error } = await anonClient(env)
          .from(table)
          .select(FOUR_COLUMNS);
        expect(error).toBeNull();
        expect(data).toEqual([]);
      });
    });
  }
});
