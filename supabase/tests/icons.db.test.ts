// CAL-145: kinds gain an icon key (`kinds.icon`), migration 0008. Needs a
// running local stack with the migrations applied (`pnpm exec supabase db
// reset`).
//
// AC-1 reads the catalog and writes through PostgREST as a client does. The
// column has NO check (Contract, Block 1; PO decision 2): any text is stored
// exactly as written, a key the icon set does not have included, and the app
// decides what draws.
//
// AC-2 and AC-3 put pre-0008 kinds in front of 0008 the way
// templates.db.test.ts does for 0007 (Contract, Block 3): inside ONE
// transaction that is always rolled back, undo 0008, insert the rows with
// fixed ids, apply the migration FILE read from disk, read everything back,
// roll back. The live database is never changed, and a mutation of the file
// takes effect here without a `supabase db reset` (DV-1).
//
// AC-6 is templates.db.test.ts's AC-5 shape over kinds.icon alone. Every call
// names `icon` in its select or body, so before 0008 it meets the
// unknown-column error rather than passing on the v1 policy alone, and every
// refusal asserts its code exactly.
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
// templates.db.test.ts (30 s, which also covers a cold `supabase status` and
// three sign-ins in beforeAll). The backfill fixture is one transaction of a
// few statements per row plus the migration file; its budget keeps
// templates.db.test.ts's 60 s floor and scales with the rows it inserts (see
// the story's Handoff for the timings this run measured).
const BUDGET_MS = 30_000;

/** The migration under test, read from disk by the backfill fixture. */
const MIGRATION = join(
  import.meta.dirname,
  "..",
  "migrations",
  "0008_kind_icons.sql",
);

/** What PostgREST answers for an insert a row-level policy refuses. */
const RLS_REFUSED = "42501";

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

/** A new kinds row naming no icon, for the service client or a signed-in one. */
function plainKind(): Record<string, unknown> {
  return {
    name: `CAL-145 kind ${next()}`,
    color_light: "#112233",
    color_dark: "#445566",
  };
}

/** A kind inserted as `postgres` (bypasses RLS), naming no icon. */
async function sqlKind(): Promise<string> {
  const rows = await sql(env)<{ id: string }[]>`
    insert into public.kinds (name, color_light, color_dark)
    values (${`CAL-145 kind ${next()}`}, '#112233', '#445566')
    returning id::text as id`;
  return (rows[0] as { id: string }).id;
}

type Written = { id: string | null; code: string | null; message: string };

/** Insert through the service client; a refusal is returned, not thrown. */
async function svcInsert(row: Record<string, unknown>): Promise<Written> {
  const { data, error } = await serviceClient(env)
    .from("kinds")
    .insert(row)
    .select("id");
  return {
    id: (data?.[0] as { id: string } | undefined)?.id ?? null,
    code: error?.code ?? null,
    message: error?.message ?? "",
  };
}

/** Update one kind through the service client; a refusal is returned. */
async function svcUpdate(
  id: string,
  patch: Record<string, unknown>,
): Promise<{ code: string | null; message: string; rows: number }> {
  const { data, error } = await serviceClient(env)
    .from("kinds")
    .update(patch)
    .eq("id", id)
    .select("id");
  return {
    code: error?.code ?? null,
    message: error?.message ?? "",
    rows: data?.length ?? 0,
  };
}

/** `kinds.icon` of one row, read as `postgres`. */
async function readIcon(id: string): Promise<string | null> {
  const rows = await sql(env)<{ icon: string | null }[]>`
    select icon from public.kinds where id = ${id}::uuid`;
  if (rows.length !== 1) throw new Error(`no kinds row ${id}`);
  return (rows[0] as { icon: string | null }).icon;
}

async function countKinds(): Promise<number> {
  const rows = await sql(env)<{ n: number }[]>`
    select count(*)::int as n from public.kinds`;
  return rows[0]?.n ?? -1;
}

const OK = { code: null, message: "" };

// ---------------------------------------------------------------------------
// AC-1: kinds.icon, text, nullable, no default, no check.

/** Keys the icon set does not have, each stored exactly as written. */
const UNCHECKED: [label: string, value: string][] = [
  ["'rocket' (a Lucide name that is not one of the forty)", "rocket"],
  ["'Plane' (a key in the wrong case)", "Plane"],
  ["'' (the empty string)", ""],
];

describe("AC-1: kinds has a nullable icon text column, with no default and no check", () => {
  it("kinds.icon is text, nullable, with no default; no check constraint, no index names it", async () => {
    const column = await sql(env)<
      {
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    >`
      select column_name, data_type, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'public' and table_name = 'kinds'
        and column_name = 'icon'`;
    const checks = await sql(env)<{ conname: string; def: string }[]>`
      select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where conrelid = 'public.kinds'::regclass and contype = 'c'
        and pg_get_constraintdef(oid) ~ '\\micon\\M'`;
    const indexes = await sql(env)<{ indexname: string }[]>`
      select indexname from pg_indexes
      where schemaname = 'public' and tablename = 'kinds'
        and indexdef ~ '\\micon\\M'`;
    expect({
      column: column.map((r) => [
        r.column_name,
        r.data_type,
        r.is_nullable,
        r.column_default,
      ]),
      checks: checks.map((c) => [c.conname, c.def]),
      indexes: indexes.map((i) => i.indexname),
    }).toEqual({
      column: [["icon", "text", "YES", null]],
      checks: [],
      indexes: [],
    });
  });

  it("a kind inserted without naming icon is stored with icon null", async () => {
    const w = await svcInsert(plainKind());
    expect({ code: w.code, message: w.message }).toEqual(OK);
    expect(await readIcon(w.id as string)).toBeNull();
  });

  it("a kind inserted with icon 'plane' reads back 'plane'", async () => {
    const w = await svcInsert({ ...plainKind(), icon: "plane" });
    expect({ code: w.code, message: w.message }).toEqual(OK);
    expect(await readIcon(w.id as string)).toBe("plane");
  });

  it("a kind's icon is updated to 'cake', then to null, each read back", async () => {
    const w = await svcInsert({ ...plainKind(), icon: "plane" });
    expect({ code: w.code, message: w.message }).toEqual(OK);
    const id = w.id as string;
    const seen: (string | null)[] = [];
    for (const value of ["cake", null]) {
      const u = await svcUpdate(id, { icon: value });
      expect({ code: u.code, message: u.message, rows: u.rows }).toEqual({
        ...OK,
        rows: 1,
      });
      seen.push(await readIcon(id));
    }
    expect(seen).toEqual(["cake", null]);
  });

  for (const [label, value] of UNCHECKED) {
    it(`a kind inserted with icon ${label} is stored exactly as written`, async () => {
      const w = await svcInsert({ ...plainKind(), icon: value });
      expect({ code: w.code, message: w.message }).toEqual(OK);
      expect(await readIcon(w.id as string)).toBe(value);
    });

    it(`a kind updated to icon ${label} is stored exactly as written`, async () => {
      const id = await sqlKind();
      const u = await svcUpdate(id, { icon: value });
      expect({ code: u.code, message: u.message, rows: u.rows }).toEqual({
        ...OK,
        rows: 1,
      });
      expect(await readIcon(id)).toBe(value);
    });
  }
});

// ---------------------------------------------------------------------------
// AC-2 and AC-3: the backfill (Contract, Blocks 2 and 3). SETTLED - the eleven
// names and their icon keys are read out of docs/wiki/design/kind-icons.md,
// "Defaults for the eleven seeded kinds", and written literally here, never
// imported from src/ or derived from the migration.

/** One pre-0008 kind in front of 0008, and the icon it must end with. */
type KindFixture = {
  label: string;
  id: string;
  name: string;
  isDefault: boolean;
  deleted: boolean;
  template: "flight" | null;
  expected: string | null;
};

/** A fixed updated_at in the past, so "unchanged" cannot hold by accident. */
const FIXED_UPDATED_AT = "2026-06-01 12:00:00";
const DELETED_AT = "2026-06-02T00:00:00Z";

const fixtureId = (run: "a" | "b", i: number): string =>
  `00000145-0000-4000-80${run === "a" ? "0a" : "0b"}-${String(i).padStart(12, "0")}`;

/** Run A (AC-2): the eleven defaults exactly as v1 seeded them, all live. */
const RUN_A: KindFixture[] = (
  [
    ["Movies", "clapperboard"],
    ["Entertainment", "ticket"],
    ["Flights", "plane"],
    ["Hotel stays", "bed"],
    ["Other travel", "train"],
    ["Restaurant reservations", "utensils"],
    ["Birthdays", "cake"],
    ["Gym", "dumbbell"],
    ["Work / meetings", "briefcase"],
    ["Appointments", "stethoscope"],
    ["Social / personal", "users"],
  ] as const
).map(([name, expected], i) => ({
  label: `the seeded default ${name}`,
  id: fixtureId("a", i),
  name,
  isDefault: true,
  deleted: false,
  // Block 3: one row carries a booking type, and must still carry it after.
  template: name === "Flights" ? "flight" : null,
  expected,
}));

/** Run B (AC-3 and the edges): Contract, Block 3's table, row for row. */
const RUN_B: KindFixture[] = (
  [
    [
      "a default renamed from Flights to Air travel",
      "Air travel",
      true,
      false,
      null,
    ],
    [
      "a kind the owner added with a seeded name, Flights",
      "Flights",
      false,
      false,
      null,
    ],
    [
      "a kind the owner added with its own name, Climbing",
      "Climbing",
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
    ["the soft-deleted default Movies", "Movies", true, true, "clapperboard"],
    [
      "a kind the owner added named Movies after deleting the default",
      "Movies",
      false,
      false,
      null,
    ],
    [
      "an untouched, soft-deleted default Hotel stays (the positive control)",
      "Hotel stays",
      true,
      true,
      "bed",
    ],
  ] as const
).map(([label, name, isDefault, deleted, expected], i) => ({
  label,
  id: fixtureId("b", i),
  name,
  isDefault,
  deleted,
  template: null,
  expected,
}));

/** What a row looked like after 0008, read as text. */
type KindAfter = {
  id: string;
  name: string;
  is_default: boolean;
  deleted: boolean;
  template: string | null;
  icon: string | null;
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

/** Undo 0008: the schema is 0007's. */
const UNDO_0008 = "alter table public.kinds drop column if exists icon;";

async function runBackfill(rows: readonly KindFixture[]): Promise<Backfilled> {
  await truncateClientTables(env);
  const ids = rows.map((r) => r.id);
  try {
    await sql(env).begin(async (tx) => {
      // 1, 2: the schema is 0007's.
      await tx`set local lock_timeout = '10s'`;
      await tx.unsafe(UNDO_0008);
      // 3: pre-0008 kinds with fixed ids, naming no icon.
      for (const r of rows) {
        await tx`insert into public.kinds
                   (id, name, color_light, color_dark, is_default, deleted_at,
                    template, updated_at)
                 values (${r.id}::uuid, ${r.name}, '#112233', '#445566', ${r.isDefault},
                   ${r.deleted ? DELETED_AT : null}::timestamptz, ${r.template},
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
               template, icon, (updated_at at time zone 'UTC')::text as updated_at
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
      it(`${r.label} (is_default ${r.isDefault}, ${r.deleted ? "deleted" : "live"}) has icon ${r.expected === null ? "null" : `'${r.expected}'`}, its template unchanged`, () => {
        const a = captured.after.get(r.id);
        expect(
          a && {
            name: a.name,
            is_default: a.is_default,
            deleted: a.deleted,
            template: a.template,
            icon: a.icon,
          },
        ).toEqual({
          name: r.name,
          is_default: r.isDefault,
          deleted: r.deleted,
          template: r.template,
          icon: r.expected,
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

describe("AC-2: the eleven default kinds as v1 seeded them get the design's icons", () => {
  backfillSuite("run A", RUN_A);
});

describe("AC-3: a renamed default and an owner-added kind get null; a soft-deleted default keeps its name's icon", () => {
  backfillSuite("run B", RUN_B);
});

// ---------------------------------------------------------------------------
// AC-6: row-level security on kinds.icon (Contract, Block 4), in the shape of
// templates.db.test.ts's AC-5. The row the strangers try is made by
// `postgres` naming no icon, so the fixture cannot fail before 0008; its icon
// is set inside the one test that needs a stored value, by an assertion.

describe("AC-6: row-level security answers on kinds.icon as on v1's columns", () => {
  let owner: SupabaseClient;
  let strangers: [label: string, client: SupabaseClient][];
  let existingId: string;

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

  beforeEach(async () => {
    existingId = await sqlKind();
  }, BUDGET_MS);

  it("the owner inserts a kind carrying icon plane, reads it back, updates it to cake and clears it", async () => {
    const ins = await owner
      .from("kinds")
      .insert({ ...plainKind(), icon: "plane" })
      .select("id");
    expect({ code: ins.error?.code ?? null, rows: ins.data?.length }).toEqual({
      code: null,
      rows: 1,
    });
    const id = (ins.data?.[0] as { id: string } | undefined)?.id as string;
    const read = await owner
      .from("kinds")
      .select("id, icon")
      .eq("id", id)
      .single();
    expect(read.error).toBeNull();
    expect(read.data).toEqual({ id, icon: "plane" });
    const upd = await owner
      .from("kinds")
      .update({ icon: "cake" })
      .eq("id", id)
      .select("id, icon");
    expect({ code: upd.error?.code ?? null, data: upd.data }).toEqual({
      code: null,
      data: [{ id, icon: "cake" }],
    });
    expect(await readIcon(id)).toBe("cake");
    const clr = await owner
      .from("kinds")
      .update({ icon: null })
      .eq("id", id)
      .select("id, icon");
    expect({ code: clr.error?.code ?? null, data: clr.data }).toEqual({
      code: null,
      data: [{ id, icon: null }],
    });
    expect(await readIcon(id)).toBeNull();
  });

  for (const index of [0, 1]) {
    const who = () => {
      const found = strangers[index];
      if (!found) throw new Error(`no stranger client ${index}`);
      return found;
    };
    const label = index === 0 ? "another e-mail" : "the lookalike e-mail";

    it(`${label} selects zero kinds rows when selecting icon, with no error`, async () => {
      const { data, error } = await who()[1].from("kinds").select("id, icon");
      expect({ code: error?.code ?? null, data }).toEqual({
        code: null,
        data: [],
      });
    });

    it(`${label} is refused an insert of a kind carrying icon with ${RLS_REFUSED}, and no row is written`, async () => {
      const before = await countKinds();
      const { error } = await who()[1]
        .from("kinds")
        .insert({ ...plainKind(), icon: "plane" });
      expect(error?.code ?? null).toBe(RLS_REFUSED);
      expect(await countKinds()).toBe(before);
    });

    it(`${label} updates zero kinds rows when writing icon, and the stored icon stays 'bed'`, async () => {
      const set = await svcUpdate(existingId, { icon: "bed" });
      expect({ code: set.code, message: set.message, rows: set.rows }).toEqual({
        ...OK,
        rows: 1,
      });
      const { data, error } = await who()[1]
        .from("kinds")
        .update({ icon: "cake" })
        .eq("id", existingId)
        .select("id");
      expect({ code: error?.code ?? null, data }).toEqual({
        code: null,
        data: [],
      });
      expect(await readIcon(existingId)).toBe("bed");
    });
  }

  it("the anon key alone selects zero kinds rows when selecting icon, with no error", async () => {
    const { data, error } = await anonClient(env)
      .from("kinds")
      .select("id, icon");
    expect({ code: error?.code ?? null, data }).toEqual({
      code: null,
      data: [],
    });
  });
});
