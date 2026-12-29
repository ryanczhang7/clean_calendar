// CAL-154: the corrections read, against a real PostgREST (Contract Block 6).
// Needs a running local stack with the migrations applied (`pnpm exec supabase
// db reset`).
//
// A capture goes on without examples when this read fails (AC-5), so a query
// PostgREST refuses or misreads would never show in the app. The Deno tests pin
// the query's text; only this file says that the text means the 50 newest
// confirmed jobs with a saved record. Row security on the table is pinned in
// rls.db.test.ts and saved.db.test.ts and is not repeated.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  clientFor,
  closeSql,
  type LocalEnv,
  loadLocalEnv,
  OWNER_EMAIL,
  serviceClient,
  TEST_PASSWORD,
  truncateClientTables,
} from "./helpers";

// Budget: the other db suites' 30 s, which covers a cold `supabase status` and
// the sign-ins in beforeAll. It is given to every test and every hook.
const BUDGET_MS = 30_000;

let env: LocalEnv;
let ownerToken: string;

beforeAll(async () => {
  env = await loadLocalEnv();
  // Makes the user; it does not hand out the token.
  await clientFor(env, OWNER_EMAIL);
  const auth = createClient(env.url, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await auth.auth.signInWithPassword({
    email: OWNER_EMAIL,
    password: TEST_PASSWORD,
  });
  expect(error).toBeNull();
  ownerToken = data.session?.access_token ?? "";
  expect(ownerToken).not.toBe("");
}, BUDGET_MS);

afterAll(async () => {
  await closeSql();
}, BUDGET_MS);

beforeEach(async () => {
  await truncateClientTables(env);
}, BUDGET_MS);

/** What the function reads, as the signed-in owner, over the real API. */
async function read(): Promise<unknown[]> {
  // Imported here, not at the top, so that a missing module fails the tests
  // that need it and not the file.
  const { readCorrections } = await import(
    "../functions/capture/corrections.ts"
  );
  return readCorrections({
    fetch,
    supabaseUrl: env.url,
    headers: { apikey: env.anonKey, authorization: `Bearer ${ownerToken}` },
    // The test is of the query. A slow stack must not read as a wrong one.
    timeoutMs: 20_000,
  });
}

const fields = (title: string, kindName: string) => ({
  title,
  startsAt: "2026-10-05T18:00:00",
  endsAt: null,
  allDay: false,
  location: "Studio 4",
  kindName,
});

/** The `{proposal, saved}` of a job whose one event was corrected. */
function pair(title: string) {
  const proposed = { ...fields(title, "Work"), details: [], from: null };
  return {
    proposal: { ...proposed, proposals: [{ ...proposed, confidence: {} }] },
    saved: [fields(title, "Gym")],
  };
}

type Seed = {
  title: string;
  /** Minutes after a fixed instant: larger is newer. */
  created: number;
  updated?: number;
  status?: "proposed" | "confirmed" | "discarded";
  recorded?: boolean;
};

const at = (minutes: number) =>
  new Date(Date.UTC(2026, 9, 1) + minutes * 60_000).toISOString();

/** Inserts the jobs through the service role, and proves that they landed. */
async function seed(jobs: Seed[]): Promise<void> {
  const { data, error } = await serviceClient(env)
    .from("capture_jobs")
    .insert(
      jobs.map((job) => {
        const { proposal, saved } = pair(job.title);
        return {
          input_kind: "text",
          input_hash: `cal154-${job.title}`,
          model: "test",
          status: job.status ?? "confirmed",
          created_at: at(job.created),
          updated_at: at(job.updated ?? job.created),
          proposal,
          saved: job.recorded === false ? null : saved,
        };
      }),
    )
    .select("id");
  expect(error).toBeNull();
  expect(data).toHaveLength(jobs.length);
}

describe("CAL-154 AC-1: the corrections read returns the newest confirmed, recorded jobs", () => {
  it(
    "the newest capture comes first although an older one was updated last, each row being proposal and saved alone",
    async () => {
      await seed([
        { title: "Newer", created: 20, updated: 20 },
        { title: "Older, updated last", created: 10, updated: 30 },
      ]);
      const { data } = await serviceClient(env)
        .from("capture_jobs")
        .select("input_hash")
        .order("updated_at", { ascending: false });
      expect(
        data?.map((r) => r.input_hash),
        "the fixture does not tell created_at from updated_at",
      ).toEqual(["cal154-Older, updated last", "cal154-Newer"]);

      expect(await read()).toEqual([
        pair("Newer"),
        pair("Older, updated last"),
      ]);
    },
    BUDGET_MS,
  );

  it(
    "a discarded job, a job still proposed and a confirmed job with nothing recorded do not come back",
    async () => {
      await seed([
        { title: "Discarded", created: 50, status: "discarded" },
        { title: "Proposed", created: 40, status: "proposed" },
        { title: "Not recorded", created: 30, recorded: false },
        { title: "Newer", created: 20 },
        { title: "Older", created: 10 },
      ]);
      expect(await read()).toEqual([pair("Newer"), pair("Older")]);
    },
    BUDGET_MS,
  );

  it(
    "of 51 such jobs the 50 newest come back, and newer jobs that do not count take none of the 50 places",
    async () => {
      const titles = Array.from({ length: 51 }, (_, i) => `Job ${i}`);
      await seed([
        ...titles.map((title, i) => ({ title, created: i })),
        { title: "Discarded", created: 100, status: "discarded" },
        { title: "Not recorded", created: 101, recorded: false },
      ]);
      const rows = await read();
      expect(rows).toHaveLength(50);
      expect(rows).toEqual(titles.slice(1).reverse().map(pair));
    },
    BUDGET_MS,
  );
});
