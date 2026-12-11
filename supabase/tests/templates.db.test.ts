// CAL-135: kinds gain a booking type (`kinds.template`) and events and
// overrides a details object (`events.details`, `event_overrides.details`),
// migration 0007. Needs a running local stack with the migrations applied
// (`pnpm exec supabase db reset`).
//
// AC-1 and AC-4 read the catalog, write through PostgREST as a client does,
// and write refusals through direct SQL so the constraint is named. Every
// refusal asserts SQLSTATE 23514 EXACTLY (Contract, Block 2): before 0007 the
// column is unknown and the answer is 42703 / PGRST204, so "some error" would
// pass over nothing.
//
// AC-2 and AC-3 put v1-shaped kinds in front of 0007 the way zones.db.test.ts
// does for 0006 (Contract, Block 4): inside ONE transaction that is always
// rolled back, undo 0007, insert the rows with fixed ids, apply the migration
// FILE read from disk, read everything back, roll back. The live database is
// never changed, and a mutation of the file takes effect here without a
// `supabase db reset` (DV-1).
//
// AC-5 is zones.db.test.ts's AC-7 shape over the three new columns; AC-6 is a
// catalog reading of the supabase_realtime publication (Block 6).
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
// zones.db.test.ts (30 s, which also covers a cold `supabase status` and
// three sign-ins in beforeAll). The backfill fixture is one transaction of a
// few statements per row plus the migration file; its budget keeps
// zones.db.test.ts's measured 60 s floor and scales with the rows it inserts
// (see the story's Handoff for the timings this run measured).
const BUDGET_MS = 30_000;

/** The migration under test, read from disk by the backfill fixture. */
const MIGRATION = join(
  import.meta.dirname,
  "..",
  "migrations",
  "0007_kind_templates.sql",
);

/** Postgres SQLSTATE check_violation, passed through by PostgREST as `code`. */
const CHECK_VIOLATION = "23514";

/** What PostgREST answers for an insert a row-level policy refuses. */
const RLS_REFUSED = "42501";

/** The three named checks of Contract, Block 1. */
const TEMPLATE_CHECK = "kinds_template_known";
const DETAILS_CHECK = {
  events: "events_details_is_object",
  event_overrides: "event_overrides_details_is_object",
} as const;

/** How pg_get_constraintdef renders them (measured in RED, see Handoff). */
const TEMPLATE_CHECK_DEF =
  "CHECK ((template = ANY (ARRAY['flight'::text, 'hotel'::text, 'movie'::text])))";
const DETAILS_CHECK_DEF = "CHECK ((jsonb_typeof(details) = 'object'::text))";

type DetailsTable = "events" | "event_overrides";
const DETAILS_TABLES: readonly DetailsTable[] = ["events", "event_overrides"];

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
// Helpers.

let serial = 0;
const next = (): number => ++serial;

/** A refusal (or its absence) from direct SQL, reduced to what is asserted. */
type Refusal = { code: string | null; constraint: string | null };

async function sqlRefusal(run: () => Promise<unknown>): Promise<Refusal> {
  try {
    await run();
    return { code: null, constraint: null };
  } catch (e) {
    const err = e as { code?: unknown; constraint_name?: unknown };
    return {
      code: typeof err.code === "string" ? err.code : String(e),
      constraint:
        typeof err.constraint_name === "string" ? err.constraint_name : null,
    };
  }
}

/** A kind inserted as `postgres` (bypasses RLS), naming no new column. */
async function sqlKind(): Promise<string> {
  const rows = await sql(env)<{ id: string }[]>`
    insert into public.kinds (name, color_light, color_dark)
    values (${`CAL-135 kind ${next()}`}, '#112233', '#445566')
    returning id::text as id`;
  return (rows[0] as { id: string }).id;
}

/** An event inserted as `postgres`, naming no new column. */
async function sqlEvent(kindId: string): Promise<string> {
  const rows = await sql(env)<{ id: string }[]>`
    insert into public.events (title, kind_id, starts_at, ends_at)
    values (${`CAL-135 event ${next()}`}, ${kindId}::uuid,
            '2026-11-02T15:00:00Z', '2026-11-02T16:00:00Z')
    returning id::text as id`;
  return (rows[0] as { id: string }).id;
}

/** A distinct occurrence date per call, so (event_id, occurrence_date) stays unique. */
function occurrence(n: number): string {
  const d = new Date(Date.UTC(2027, 0, 1) + (n % 3650) * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** A new row of `table`, naming no new column, through the service client. */
function plainRow(
  table: "kinds" | DetailsTable,
  parents: { kindId?: string; eventId?: string },
): Record<string, unknown> {
  const n = next();
  switch (table) {
    case "kinds":
      return {
        name: `CAL-135 kind ${n}`,
        color_light: "#112233",
        color_dark: "#445566",
      };
    case "events":
      return {
        title: `CAL-135 event ${n}`,
        kind_id: parents.kindId,
        starts_at: "2026-11-02T15:00:00Z",
        ends_at: "2026-11-02T16:00:00Z",
      };
    case "event_overrides":
      return { event_id: parents.eventId, occurrence_date: occurrence(n) };
  }
}

/** The parents a `details` row needs: a kind, and for an override an event. */
async function parentsFor(
  table: DetailsTable,
): Promise<{ kindId: string; eventId?: string }> {
  const kindId = await sqlKind();
  if (table === "events") return { kindId };
  return { kindId, eventId: await sqlEvent(kindId) };
}

type Written = { id: string | null; code: string | null; message: string };

/** Insert through the service client; a refusal is returned, not thrown. */
async function svcInsert(
  table: "kinds" | DetailsTable,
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

/** Update one row through the service client; a refusal is returned. */
async function svcUpdate(
  table: "kinds" | DetailsTable,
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

/** `kinds.template` of one row, read as `postgres`. */
async function readTemplate(id: string): Promise<string | null> {
  const rows = await sql(env)<{ template: string | null }[]>`
    select template from public.kinds where id = ${id}::uuid`;
  if (rows.length !== 1) throw new Error(`no kinds row ${id}`);
  return (rows[0] as { template: string | null }).template;
}

/**
 * `details` of one row, read as `postgres`: whether it is SQL NULL, its
 * top-level JSON type, and its value parsed from the stored text. SQL NULL
 * and the JSON literal null are therefore two different answers.
 */
type DetailsRead = { sqlNull: boolean; type: string | null; value: unknown };

async function readDetails(
  table: DetailsTable,
  id: string,
): Promise<DetailsRead> {
  const rows = await sql(env).unsafe<
    { sql_null: boolean; type: string | null; text: string | null }[]
  >(
    `select details is null as sql_null, jsonb_typeof(details) as type,
            details::text as text
     from public.${table} where id = $1::uuid`,
    [id],
  );
  if (rows.length !== 1) throw new Error(`no ${table} row ${id}`);
  const r = rows[0] as {
    sql_null: boolean;
    type: string | null;
    text: string | null;
  };
  return {
    sqlNull: r.sql_null,
    type: r.type,
    value: r.text === null ? null : JSON.parse(r.text),
  };
}

const SQL_NULL: DetailsRead = { sqlNull: true, type: null, value: null };
const object = (value: Record<string, unknown>): DetailsRead => ({
  sqlNull: false,
  type: "object",
  value,
});

async function countWhereId(
  table: "kinds" | DetailsTable,
  id: string,
): Promise<number> {
  const rows = await sql(env).unsafe<{ n: number }[]>(
    `select count(*)::int as n from public.${table} where id = $1::uuid`,
    [id],
  );
  return rows[0]?.n ?? -1;
}

async function countRows(table: "kinds" | DetailsTable): Promise<number> {
  const rows = await sql(env).unsafe<{ n: number }[]>(
    `select count(*)::int as n from public.${table}`,
  );
  return rows[0]?.n ?? -1;
}

/** One column of the catalog: name, data_type, is_nullable, column_default. */
async function describeColumn(
  table: string,
  column: string,
): Promise<[string, string, string, string | null][]> {
  const rows = await sql(env)<
    {
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }[]
  >`
    select column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table}
      and column_name = ${column}`;
  return rows.map((r) => [
    r.column_name,
    r.data_type,
    r.is_nullable,
    r.column_default,
  ]);
}

async function checkDef(
  table: string,
  conname: string,
): Promise<[string, string][]> {
  const rows = await sql(env)<{ conname: string; def: string }[]>`
    select conname, pg_get_constraintdef(oid) as def from pg_constraint
    where conrelid = ${`public.${table}`}::regclass and contype = 'c'
      and conname = ${conname}`;
  return rows.map((r) => [r.conname, r.def]);
}

// ---------------------------------------------------------------------------
// AC-1: kinds.template.

const TEMPLATES = ["flight", "hotel", "movie"] as const;

/** Contract, Block 2, first table: every refused spelling. */
const REFUSED_TEMPLATES: [label: string, value: string][] = [
  ["'Flight' (case)", "Flight"],
  ["'FLIGHT' (case)", "FLIGHT"],
  ["'flights' (the kind's name, not the key)", "flights"],
  ["' flight' (leading space)", " flight"],
  ["'flight ' (trailing space)", "flight "],
  ["'' (empty)", ""],
  ["'train' (unknown)", "train"],
  ["'hotel stay' (unknown)", "hotel stay"],
];

describe("AC-1: kinds has a nullable template limited to flight, hotel and movie", () => {
  it("kinds.template is text, nullable, with no default", async () => {
    expect(await describeColumn("kinds", "template")).toEqual([
      ["template", "text", "YES", null],
    ]);
  });

  it(`kinds has the check ${TEMPLATE_CHECK} ${TEMPLATE_CHECK_DEF}`, async () => {
    expect(await checkDef("kinds", TEMPLATE_CHECK)).toEqual([
      [TEMPLATE_CHECK, TEMPLATE_CHECK_DEF],
    ]);
  });

  it("a kind inserted without naming template is stored with template null", async () => {
    const w = await svcInsert("kinds", plainRow("kinds", {}));
    expect(w.code).toBeNull();
    expect(await readTemplate(w.id as string)).toBeNull();
  });

  it("a kind inserted with template null is stored with template null", async () => {
    const w = await svcInsert("kinds", {
      ...plainRow("kinds", {}),
      template: null,
    });
    expect({ code: w.code, message: w.message }).toEqual({
      code: null,
      message: "",
    });
    expect(await readTemplate(w.id as string)).toBeNull();
  });

  for (const template of TEMPLATES) {
    it(`a kind inserted with template '${template}' is stored as '${template}'`, async () => {
      const w = await svcInsert("kinds", {
        ...plainRow("kinds", {}),
        template,
      });
      expect({ code: w.code, message: w.message }).toEqual({
        code: null,
        message: "",
      });
      expect(await readTemplate(w.id as string)).toBe(template);
    });
  }

  it("a kind's template is updated through flight, hotel, movie and back to null, each read back", async () => {
    const w = await svcInsert("kinds", plainRow("kinds", {}));
    const id = w.id as string;
    const seen: (string | null)[] = [];
    for (const value of [...TEMPLATES, null]) {
      const u = await svcUpdate("kinds", id, { template: value });
      expect({ code: u.code, message: u.message, rows: u.rows }).toEqual({
        code: null,
        message: "",
        rows: 1,
      });
      seen.push(await readTemplate(id));
    }
    expect(seen).toEqual(["flight", "hotel", "movie", null]);
  });

  for (const [label, value] of REFUSED_TEMPLATES) {
    it(`a kind inserted with template ${label} is refused by ${TEMPLATE_CHECK} and not stored`, async () => {
      const id = crypto.randomUUID();
      const r = await sqlRefusal(
        () => sql(env)`
          insert into public.kinds (id, name, color_light, color_dark, template)
          values (${id}::uuid, ${`CAL-135 refused ${next()}`}, '#112233',
                  '#445566', ${value})`,
      );
      expect(r).toEqual({ code: CHECK_VIOLATION, constraint: TEMPLATE_CHECK });
      expect(await countWhereId("kinds", id)).toBe(0);
    });

    it(`a kind updated to template ${label} is refused by ${TEMPLATE_CHECK} and keeps 'hotel'`, async () => {
      const id = await sqlKind();
      await sql(
        env,
      )`update public.kinds set template = 'hotel' where id = ${id}::uuid`;
      const r = await sqlRefusal(
        () =>
          sql(
            env,
          )`update public.kinds set template = ${value} where id = ${id}::uuid`,
      );
      expect(r).toEqual({ code: CHECK_VIOLATION, constraint: TEMPLATE_CHECK });
      expect(await readTemplate(id)).toBe("hotel");
    });
  }

  it("through PostgREST, a kind inserted with template 'train' is refused with 23514 naming kinds_template_known", async () => {
    const w = await svcInsert("kinds", {
      ...plainRow("kinds", {}),
      template: "train",
    });
    expect({
      code: w.code,
      namesCheck: w.message.includes(TEMPLATE_CHECK),
      id: w.id,
    }).toEqual({ code: CHECK_VIOLATION, namesCheck: true, id: null });
  });
});

// ---------------------------------------------------------------------------
// AC-4: events.details and event_overrides.details.

/** Contract, Block 2, second table: the accepted objects. */
const ACCEPTED_OBJECTS: [label: string, value: Record<string, unknown>][] = [
  ['{"from":"SFO"}', { from: "SFO" }],
  ["{} (the empty object)", {}],
  [
    '{"from":"SFO","anything":[1,{"a":null}]} (no key, type or depth checked)',
    { from: "SFO", anything: [1, { a: null }] },
  ],
];

/** Contract, Block 2, second table: the refused JSON values, as JSON text. */
const REFUSED_DETAILS: [label: string, json: string][] = [
  ["the empty array []", "[]"],
  ['the array [{"from":"SFO"}]', '[{"from":"SFO"}]'],
  ['the string "SFO"', '"SFO"'],
  ["the number 7", "7"],
  ["the boolean true", "true"],
  ["the JSON literal null (not SQL NULL)", "null"],
];

describe("AC-4: events and event_overrides have a nullable details that must be a JSON object", () => {
  for (const table of DETAILS_TABLES) {
    const check = DETAILS_CHECK[table];

    describe(table, () => {
      it(`${table}.details is jsonb, nullable, with no default`, async () => {
        expect(await describeColumn(table, "details")).toEqual([
          ["details", "jsonb", "YES", null],
        ]);
      });

      it(`${table} has the check ${check} ${DETAILS_CHECK_DEF}`, async () => {
        expect(await checkDef(table, check)).toEqual([
          [check, DETAILS_CHECK_DEF],
        ]);
      });

      it(`a ${table} row inserted without naming details is stored with SQL NULL`, async () => {
        const w = await svcInsert(
          table,
          plainRow(table, await parentsFor(table)),
        );
        expect(w.code).toBeNull();
        expect(await readDetails(table, w.id as string)).toEqual(SQL_NULL);
      });

      it(`a ${table} row inserted with details null through PostgREST is stored as SQL NULL, not the JSON literal`, async () => {
        const w = await svcInsert(table, {
          ...plainRow(table, await parentsFor(table)),
          details: null,
        });
        expect({ code: w.code, message: w.message }).toEqual({
          code: null,
          message: "",
        });
        expect(await readDetails(table, w.id as string)).toEqual(SQL_NULL);
      });

      for (const [label, value] of ACCEPTED_OBJECTS) {
        it(`a ${table} row inserted with details ${label} reads back deep-equal`, async () => {
          const w = await svcInsert(table, {
            ...plainRow(table, await parentsFor(table)),
            details: value,
          });
          expect({ code: w.code, message: w.message }).toEqual({
            code: null,
            message: "",
          });
          expect(await readDetails(table, w.id as string)).toEqual(
            object(value),
          );
        });

        it(`a ${table} row updated to details ${label} reads back deep-equal`, async () => {
          const w = await svcInsert(
            table,
            plainRow(table, await parentsFor(table)),
          );
          const u = await svcUpdate(table, w.id as string, { details: value });
          expect({ code: u.code, message: u.message, rows: u.rows }).toEqual({
            code: null,
            message: "",
            rows: 1,
          });
          expect(await readDetails(table, w.id as string)).toEqual(
            object(value),
          );
        });
      }

      it(`a ${table} row's details set back to null through PostgREST reads back as SQL NULL`, async () => {
        const w = await svcInsert(table, {
          ...plainRow(table, await parentsFor(table)),
          details: { from: "SFO" },
        });
        expect(w.code).toBeNull();
        const u = await svcUpdate(table, w.id as string, { details: null });
        expect({ code: u.code, rows: u.rows }).toEqual({ code: null, rows: 1 });
        expect(await readDetails(table, w.id as string)).toEqual(SQL_NULL);
      });

      for (const [label, json] of REFUSED_DETAILS) {
        it(`a ${table} row inserted with details ${label} is refused by ${check} and not stored`, async () => {
          const parents = await parentsFor(table);
          const id = crypto.randomUUID();
          const r = await sqlRefusal(() =>
            table === "events"
              ? sql(env)`
                  insert into public.events
                    (id, title, kind_id, starts_at, ends_at, details)
                  values (${id}::uuid, 'CAL-135 refused', ${parents.kindId as string}::uuid,
                    '2026-11-02T15:00:00Z', '2026-11-02T16:00:00Z',
                    ${json}::text::jsonb)`
              : sql(env)`
                  insert into public.event_overrides
                    (id, event_id, occurrence_date, details)
                  values (${id}::uuid, ${parents.eventId as string}::uuid,
                    ${occurrence(next())}::date, ${json}::text::jsonb)`,
          );
          expect(r).toEqual({ code: CHECK_VIOLATION, constraint: check });
          expect(await countWhereId(table, id)).toBe(0);
        });

        it(`a ${table} row updated to details ${label} is refused by ${check} and keeps its object`, async () => {
          const w = await svcInsert(table, {
            ...plainRow(table, await parentsFor(table)),
            details: { from: "ORD" },
          });
          const id = w.id as string;
          expect(w.code).toBeNull();
          const r = await sqlRefusal(() =>
            sql(env).unsafe(
              `update public.${table} set details = $1::text::jsonb where id = $2::uuid`,
              [json, id],
            ),
          );
          expect(r).toEqual({ code: CHECK_VIOLATION, constraint: check });
          expect(await readDetails(table, id)).toEqual(object({ from: "ORD" }));
        });
      }

      it(`through PostgREST, a ${table} row inserted with details [] is refused with 23514 naming ${check}`, async () => {
        const before = await countRows(table);
        const w = await svcInsert(table, {
          ...plainRow(table, await parentsFor(table)),
          details: [],
        });
        expect({
          code: w.code,
          namesCheck: w.message.includes(check),
          id: w.id,
        }).toEqual({ code: CHECK_VIOLATION, namesCheck: true, id: null });
        // parentsFor writes only parents (a kind, an event), never a row of
        // this table, so the count of this table is unchanged by the refusal.
        expect(await countRows(table)).toBe(before);
      });
    });
  }

  it("details is not checked against the kind's template, and an override's details are independent of its series'", async () => {
    // A kind with booking type flight; an event of it whose details carry
    // keys no template names; an override of that event with other details.
    const kindId = await sqlKind();
    await sql(
      env,
    )`update public.kinds set template = 'flight' where id = ${kindId}::uuid`;
    const ev = await svcInsert("events", {
      ...plainRow("events", { kindId }),
      details: { cuisine: "thai" },
    });
    expect(ev.code).toBeNull();
    const ov = await svcInsert("event_overrides", {
      ...plainRow("event_overrides", { eventId: ev.id as string }),
      details: { from: "JFK", to: "SFO" },
    });
    expect(ov.code).toBeNull();
    expect({
      event: await readDetails("events", ev.id as string),
      override: await readDetails("event_overrides", ov.id as string),
    }).toEqual({
      event: object({ cuisine: "thai" }),
      override: object({ from: "JFK", to: "SFO" }),
    });
  });
});

// ---------------------------------------------------------------------------
// AC-2 and AC-3: the backfill (Contract, Blocks 3 and 4). SETTLED - the names
// and the mappings are read out of Block 3 and kinds-palette.md, written
// literally here, never imported from src/.

/** One v1-shaped kind in front of 0007, and the template it must end with. */
type KindFixture = {
  label: string;
  id: string;
  name: string;
  isDefault: boolean;
  deleted: boolean;
  expected: "flight" | "hotel" | "movie" | null;
};

/** A fixed updated_at in the past, so "unchanged" cannot hold by accident. */
const FIXED_UPDATED_AT = "2026-06-01 12:00:00";
const DELETED_AT = "2026-06-02T00:00:00Z";

const fixtureId = (run: "a" | "b", i: number): string =>
  `00000135-0000-4000-80${run === "a" ? "0a" : "0b"}-${String(i).padStart(12, "0")}`;

/** Run A (AC-2): the eleven defaults exactly as v1 seeded them, all live. */
const RUN_A: KindFixture[] = (
  [
    ["Movies", "movie"],
    ["Entertainment", null],
    ["Flights", "flight"],
    ["Hotel stays", "hotel"],
    ["Other travel", null],
    ["Restaurant reservations", null],
    ["Birthdays", null],
    ["Gym", null],
    ["Work / meetings", null],
    ["Appointments", null],
    ["Social / personal", null],
  ] as const
).map(([name, expected], i) => ({
  label: `the seeded default ${name}`,
  id: fixtureId("a", i),
  name,
  isDefault: true,
  deleted: false,
  expected,
}));

/** Run B (AC-3 and the edges): Contract, Block 4's table, row for row. */
const RUN_B: KindFixture[] = (
  [
    [
      "a default renamed from Flights to Air travel",
      "Air travel",
      true,
      false,
      null,
    ],
    ["a kind the owner added named Flights", "Flights", false, false, null],
    ["the soft-deleted default Movies", "Movies", true, true, "movie"],
    [
      "a kind the owner added named Movies after deleting the default",
      "Movies",
      false,
      false,
      null,
    ],
    [
      "a default renamed only in case, from Hotel stays to hotel stays",
      "hotel stays",
      true,
      false,
      null,
    ],
    [
      "an untouched, soft-deleted default Hotel stays (the positive control)",
      "Hotel stays",
      true,
      true,
      "hotel",
    ],
  ] as const
).map(([label, name, isDefault, deleted, expected], i) => ({
  label,
  id: fixtureId("b", i),
  name,
  isDefault,
  deleted,
  expected,
}));

/** What a row looked like after 0007, read as text. */
type KindAfter = {
  id: string;
  name: string;
  is_default: boolean;
  deleted: boolean;
  template: string | null;
  updated_at: string;
};

type Backfilled = {
  before: Map<string, string>;
  after: Map<string, KindAfter>;
  tgenabled: string[];
};

/** Thrown from the `begin` callback so postgres.js rolls everything back. */
class Rollback extends Error {
  constructor(readonly captured: Backfilled) {
    super("rollback");
  }
}

/** Undo 0007: dropping a column drops its check with it. */
const UNDO_0007 = `
  alter table public.kinds drop column if exists template;
  alter table public.events drop column if exists details;
  alter table public.event_overrides drop column if exists details;
`;

async function runBackfill(rows: readonly KindFixture[]): Promise<Backfilled> {
  await truncateClientTables(env);
  const ids = rows.map((r) => r.id);
  try {
    await sql(env).begin(async (tx) => {
      // 1, 2: the schema is 0006's.
      await tx`set local lock_timeout = '10s'`;
      await tx.unsafe(UNDO_0007);
      // 3: v1-shaped kinds with fixed ids, naming no new column.
      for (const r of rows) {
        await tx`insert into public.kinds
                   (id, name, color_light, color_dark, is_default, deleted_at, updated_at)
                 values (${r.id}::uuid, ${r.name}, '#112233', '#445566', ${r.isDefault},
                   ${r.deleted ? DELETED_AT : null}::timestamptz,
                   ${FIXED_UPDATED_AT}::text::timestamp at time zone 'UTC')`;
      }
      // 4: each row's updated_at before, as text.
      const before = await tx<{ id: string; updated_at: string }[]>`
        select id::text as id, (updated_at at time zone 'UTC')::text as updated_at
        from public.kinds where id = any(${ids}::uuid[])`;
      // 5: the migration file itself, not a copy of its SQL.
      await tx.unsafe(readFileSync(MIGRATION, "utf8"));
      // 6: everything back, as text.
      const after = await tx<KindAfter[]>`
        select id::text as id, name, is_default, deleted_at is not null as deleted,
               template, (updated_at at time zone 'UTC')::text as updated_at
        from public.kinds where id = any(${ids}::uuid[])`;
      const tg = await tx<{ tgenabled: string }[]>`
        select tgenabled::text as tgenabled from pg_trigger
        where tgrelid = 'public.kinds'::regclass and tgname = 'kinds_set_updated_at'`;
      // 7: roll back; the captured values are what the tests assert on.
      throw new Rollback({
        before: new Map(before.map((b) => [b.id, b.updated_at])),
        after: new Map(after.map((a) => [a.id, { ...a }])),
        tgenabled: tg.map((t) => t.tgenabled),
      });
    });
  } catch (e) {
    if (e instanceof Rollback) return e.captured;
    throw e;
  }
  throw new Error("the backfill transaction committed; it must roll back");
}

/** The fixture's budget: 60 s floor, scaled by the rows it writes. */
const fixtureBudget = (rows: readonly KindFixture[]): number =>
  60_000 * Math.max(1, rows.length / 40);

function backfillSuite(title: string, rows: readonly KindFixture[]): void {
  describe(title, () => {
    let captured: Backfilled;
    beforeAll(async () => {
      captured = await runBackfill(rows);
    }, fixtureBudget(rows));

    for (const r of rows) {
      it(`${r.label} (is_default ${r.isDefault}, ${r.deleted ? "deleted" : "live"}) has template ${r.expected === null ? "null" : `'${r.expected}'`}`, () => {
        const a = captured.after.get(r.id);
        expect(
          a && {
            name: a.name,
            is_default: a.is_default,
            deleted: a.deleted,
            template: a.template,
          },
        ).toEqual({
          name: r.name,
          is_default: r.isDefault,
          deleted: r.deleted,
          template: r.expected,
        });
      });
    }

    it("the backfill leaves every kind's updated_at exactly as inserted", () => {
      const moved = rows
        .map((r) => ({
          name: r.name,
          before: captured.before.get(r.id),
          after: captured.after.get(r.id)?.updated_at,
        }))
        .filter((m) => m.before !== FIXED_UPDATED_AT || m.after !== m.before);
      expect(moved).toEqual([]);
    });

    it("kinds_set_updated_at is enabled again after the migration (tgenabled 'O')", () => {
      expect(captured.tgenabled).toEqual(["O"]);
    });
  });
}

describe("AC-2: the eleven default kinds as v1 seeded them", () => {
  backfillSuite("run A", RUN_A);
});

describe("AC-3: a renamed default, an added Flights, a soft-deleted Movies", () => {
  backfillSuite("run B", RUN_B);
});

// ---------------------------------------------------------------------------
// AC-5: row-level security over the new columns (Contract, Block 5), in the
// shape of zones.db.test.ts's AC-7. Every stranger call names the new column,
// so before 0007 it meets the unknown-column error rather than passing on the
// v1 policy alone.

type RlsCase = {
  table: "kinds" | DetailsTable;
  column: "template" | "details";
  stored: unknown;
  written: unknown;
  updated: unknown;
};

const RLS_CASES: RlsCase[] = [
  {
    table: "kinds",
    column: "template",
    stored: "hotel",
    written: "flight",
    updated: "movie",
  },
  {
    table: "events",
    column: "details",
    stored: { from: "ORD" },
    written: { from: "SFO" },
    updated: { from: "SFO", to: "JFK" },
  },
  {
    table: "event_overrides",
    column: "details",
    stored: { from: "ORD" },
    written: { from: "SFO" },
    updated: { from: "SFO", to: "JFK" },
  },
];

/** The new column of one row, read as `postgres` (SQL NULL reads as null). */
async function readColumn(c: RlsCase, id: string): Promise<unknown> {
  if (c.table === "kinds") return readTemplate(id);
  const d = await readDetails(c.table, id);
  return d.sqlNull ? null : d.value;
}

describe("AC-5: row-level security answers on the new columns as on v1's", () => {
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

  for (const c of RLS_CASES) {
    describe(`${c.table}.${c.column}`, () => {
      let kindId: string;
      let eventId: string;
      let existingId: string;

      /** A new row of the table carrying the new column. */
      const rowWith = (value: unknown): Record<string, unknown> => ({
        ...plainRow(c.table, { kindId, eventId }),
        [c.column]: value,
      });

      beforeEach(async () => {
        kindId = await sqlKind();
        eventId = await sqlEvent(kindId);
        const w = await svcInsert(c.table, rowWith(c.stored));
        if (w.code !== null || w.id === null) {
          throw new Error(
            `fixture insert into ${c.table} carrying ${c.column} was refused: ${w.code} ${w.message}`,
          );
        }
        existingId = w.id;
      }, BUDGET_MS);

      it(`the owner inserts a ${c.table} row carrying ${c.column}, reads it back, updates it and clears it`, async () => {
        const ins = await owner
          .from(c.table)
          .insert(rowWith(c.written))
          .select("id");
        expect({
          code: ins.error?.code ?? null,
          rows: ins.data?.length,
        }).toEqual({ code: null, rows: 1 });
        const id = (ins.data?.[0] as { id: string } | undefined)?.id as string;
        const read = await owner
          .from(c.table)
          .select(`id, ${c.column}`)
          .eq("id", id)
          .single();
        expect(read.error).toBeNull();
        expect(read.data).toEqual({ id, [c.column]: c.written });
        const upd = await owner
          .from(c.table)
          .update({ [c.column]: c.updated })
          .eq("id", id)
          .select("id");
        expect({
          code: upd.error?.code ?? null,
          rows: upd.data?.length,
        }).toEqual({ code: null, rows: 1 });
        expect(await readColumn(c, id)).toEqual(c.updated);
        const clr = await owner
          .from(c.table)
          .update({ [c.column]: null })
          .eq("id", id)
          .select("id");
        expect({
          code: clr.error?.code ?? null,
          rows: clr.data?.length,
        }).toEqual({ code: null, rows: 1 });
        expect(await readColumn(c, id)).toBeNull();
      });

      for (const index of [0, 1]) {
        const who = () => {
          const found = strangers[index];
          if (!found) throw new Error(`no stranger client ${index}`);
          return found;
        };
        const label = index === 0 ? "another e-mail" : "the lookalike e-mail";

        it(`${label} selects zero ${c.table} rows when selecting ${c.column}`, async () => {
          const { data, error } = await who()[1]
            .from(c.table)
            .select(`id, ${c.column}`);
          expect(error).toBeNull();
          expect(data).toEqual([]);
        });

        it(`${label} is refused an insert into ${c.table} carrying ${c.column}`, async () => {
          const before = await countRows(c.table);
          const { error } = await who()[1]
            .from(c.table)
            .insert(rowWith(c.written));
          expect(error?.code).toBe(RLS_REFUSED);
          expect(await countRows(c.table)).toBe(before);
        });

        it(`${label} updates zero ${c.table} rows when writing ${c.column}, and it stays as stored`, async () => {
          const { data, error } = await who()[1]
            .from(c.table)
            .update({ [c.column]: c.updated })
            .eq("id", existingId)
            .select("id");
          expect(error).toBeNull();
          expect(data).toEqual([]);
          expect(await readColumn(c, existingId)).toEqual(c.stored);
        });
      }

      it(`the anon key alone selects zero ${c.table} rows when selecting ${c.column}`, async () => {
        const { data, error } = await anonClient(env)
          .from(c.table)
          .select(`id, ${c.column}`);
        expect(error).toBeNull();
        expect(data).toEqual([]);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// AC-6: the supabase_realtime publication (Contract, Block 6). A catalog
// reading: no websocket. 0003 published the three tables with no column list
// and no row filter, so a later column is published with no DDL of 0007's.

describe("AC-6: the Realtime publication delivers the new columns like any other", () => {
  for (const [table, column] of [
    ["kinds", "template"],
    ["events", "details"],
    ["event_overrides", "details"],
  ] as const) {
    it(`supabase_realtime publishes ${table}.${column}, every other column of ${table}, and no row filter`, async () => {
      const pub = await sql(env)<
        { attnames: string[]; rowfilter: string | null }[]
      >`
        select attnames, rowfilter from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public'
          and tablename = ${table}`;
      const cols = await sql(env)<{ column_name: string }[]>`
        select column_name from information_schema.columns
        where table_schema = 'public' and table_name = ${table}`;
      expect(pub.length).toBe(1);
      const p = pub[0] as { attnames: string[]; rowfilter: string | null };
      expect(p.attnames).toContain(column);
      expect({
        attnames: [...p.attnames].sort(),
        rowfilter: p.rowfilter,
      }).toEqual({
        attnames: cols.map((r) => r.column_name).sort(),
        rowfilter: null,
      });
    });
  }
});
