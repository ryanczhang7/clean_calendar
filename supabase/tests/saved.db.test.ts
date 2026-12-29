// CAL-153: what the owner saved, beside what was proposed -
// `capture_jobs.saved`, migration 0012 (Contract, Blocks 1 and 2). Needs a
// running local stack with the migrations applied (`pnpm exec supabase db
// reset`).
//
// AC-1: the column's shape, and who may write it. The migration adds no
// policy and no grant: the table's own (0001) cover the new column, and this
// file proves that against the column rather than assuming it. AC-2 and AC-4
// have their stored halves here; what the client sends is pinned in
// src/data/captureJobs.test.ts and src/capture/ConfirmPage.test.tsx.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  anonClient,
  clientFor,
  closeSql,
  insertFixture,
  LOOKALIKE_EMAIL,
  type LocalEnv,
  loadLocalEnv,
  OTHER_EMAIL,
  OWNER_EMAIL,
  serviceClient,
  sql,
  truncateClientTables,
} from "./helpers";

// Budget: every call is one local HTTP round trip or statement. 30 s is the
// other db suites' budget and also covers a cold `supabase status` and three
// sign-ins in beforeAll. It is given to every test and every hook.
const BUDGET_MS = 30_000;

/** Two proposals, the first saved and the second not. */
const SAVED = [
  {
    title: "Dinner with Sam",
    startsAt: "2026-11-03T19:30",
    endsAt: null,
    allDay: false,
    location: "Lupa, Via Roma 1",
    kindName: "Gym",
  },
  null,
];

/** The proposal as the function stores it (handler.ts, JobRow), cut to one. */
const PROPOSED = {
  title: "Dinner at Lupa",
  startsAt: "2026-11-03T19:30",
  endsAt: null,
  allDay: false,
  location: "Lupa, Via Roma 1",
  kindName: "Dining",
  details: [],
  from: null,
  proposals: [
    {
      title: "Dinner at Lupa",
      startsAt: "2026-11-03T19:30",
      endsAt: null,
      allDay: false,
      location: "Lupa, Via Roma 1",
      kindName: "Dining",
      details: [],
      from: null,
      confidence: { title: 0.9, kind: 0.4 },
    },
  ],
};
const CONFIDENCE = { title: 0.9, kind: 0.4 };

let env: LocalEnv;
let owner: SupabaseClient;

beforeAll(async () => {
  env = await loadLocalEnv();
  owner = await clientFor(env, OWNER_EMAIL);
  await clientFor(env, OTHER_EMAIL);
  await clientFor(env, LOOKALIKE_EMAIL);
}, BUDGET_MS);

afterAll(async () => {
  await closeSql();
}, BUDGET_MS);

beforeEach(async () => {
  await truncateClientTables(env);
}, BUDGET_MS);

/** A job as the function leaves it: inserted by the service, no `saved`. */
const insertJob = async () => (await insertFixture(env, "capture_jobs")).id;

/** `saved` as the service role reads it (bypasses the policies). */
async function serviceSaved(id: string): Promise<unknown> {
  const { data, error } = await serviceClient(env)
    .from("capture_jobs")
    .select("saved")
    .eq("id", id)
    .single();
  expect(error).toBeNull();
  return data?.saved;
}

/** Puts SAVED on the job through the service role, and proves it landed. */
async function seedSaved(id: string): Promise<void> {
  const { error } = await serviceClient(env)
    .from("capture_jobs")
    .update({ saved: SAVED })
    .eq("id", id)
    .select("id");
  expect(error).toBeNull();
  expect(await serviceSaved(id)).toEqual(SAVED);
}

describe("CAL-153 AC-1: capture_jobs.saved is nullable jsonb the owner alone can write", () => {
  it(
    "capture_jobs.saved is jsonb, nullable, with no default",
    async () => {
      const rows = await sql(env)<
        {
          data_type: string;
          is_nullable: string;
          column_default: string | null;
        }[]
      >`
      select data_type, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'public' and table_name = 'capture_jobs'
        and column_name = 'saved'`;
      expect(
        rows.map((r) => [r.data_type, r.is_nullable, r.column_default]),
      ).toEqual([["jsonb", "YES", null]]);
    },
    BUDGET_MS,
  );

  it(
    "the owner writes a list of an entry and a null, reads the same back, then clears it to null",
    async () => {
      const id = await insertJob();

      const set = await owner
        .from("capture_jobs")
        .update({ saved: SAVED })
        .eq("id", id)
        .select("id, saved");
      expect(set.error).toBeNull();
      expect(set.data).toEqual([{ id, saved: SAVED }]);
      expect(await serviceSaved(id)).toEqual(SAVED);

      const cleared = await owner
        .from("capture_jobs")
        .update({ saved: null })
        .eq("id", id)
        .select("id, saved");
      expect(cleared.error).toBeNull();
      expect(cleared.data).toEqual([{ id, saved: null }]);
      expect(await serviceSaved(id)).toBeNull();
    },
    BUDGET_MS,
  );

  for (const [label, email] of [
    ["another e-mail", OTHER_EMAIL],
    ["the lookalike e-mail", LOOKALIKE_EMAIL],
  ] as const) {
    it(
      `${label} (${email}) updates zero jobs when writing saved, and the stored value is unchanged`,
      async () => {
        const id = await insertJob();
        await seedSaved(id);
        const { data, error } = await (await clientFor(env, email))
          .from("capture_jobs")
          .update({ saved: [null] })
          .eq("id", id)
          .select("id, saved");
        expect(error).toBeNull();
        expect(data).toEqual([]);
        expect(await serviceSaved(id)).toEqual(SAVED);
      },
      BUDGET_MS,
    );
  }

  it(
    "the anon key alone updates zero jobs when writing saved, and the stored value is unchanged",
    async () => {
      const id = await insertJob();
      await seedSaved(id);
      const { data, error } = await anonClient(env)
        .from("capture_jobs")
        .update({ saved: [null] })
        .eq("id", id)
        .select("id, saved");
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await serviceSaved(id)).toEqual(SAVED);
    },
    BUDGET_MS,
  );
});

describe("CAL-153 AC-2: recording what was saved leaves what was proposed alone", () => {
  it(
    "the owner's confirm with saved keeps the job's proposal and confidence exactly as they were",
    async () => {
      const id = await insertJob();
      const seeded = await serviceClient(env)
        .from("capture_jobs")
        .update({ proposal: PROPOSED, confidence: CONFIDENCE })
        .eq("id", id)
        .select("id");
      expect(seeded.error).toBeNull();

      const confirmed = await owner
        .from("capture_jobs")
        .update({ status: "confirmed", saved: SAVED })
        .eq("id", id)
        .select("id, status");
      expect(confirmed.error).toBeNull();
      expect(confirmed.data).toEqual([{ id, status: "confirmed" }]);

      const after = await serviceClient(env)
        .from("capture_jobs")
        .select("status, saved, proposal, confidence")
        .eq("id", id)
        .single();
      expect(after.error).toBeNull();
      expect(after.data).toEqual({
        status: "confirmed",
        saved: SAVED,
        proposal: PROPOSED,
        confidence: CONFIDENCE,
      });
    },
    BUDGET_MS,
  );
});

describe("CAL-153 AC-4: only a confirm writes saved", () => {
  it(
    "a job as the capture function leaves it, inserted without saved, reads saved null",
    async () => {
      expect(await serviceSaved(await insertJob())).toBeNull();
    },
    BUDGET_MS,
  );

  it(
    "the owner's discard, {status} alone, leaves saved null",
    async () => {
      const id = await insertJob();
      const discarded = await owner
        .from("capture_jobs")
        .update({ status: "discarded" })
        .eq("id", id)
        .select("id, status, saved");
      expect(discarded.error).toBeNull();
      expect(discarded.data).toEqual([
        { id, status: "discarded", saved: null },
      ]);
      expect(await serviceSaved(id)).toBeNull();
    },
    BUDGET_MS,
  );
});
