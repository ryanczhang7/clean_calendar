// CAL-178: the daily job that calls the edge function `purge-screenshots`.
// Needs a running local stack with the migrations applied (`pnpm exec supabase
// db reset`). Settled values read out of the Contract (Block 1): the job's
// name, schedule and command, the two Vault entry names and the 30000 ms
// timeout. Nothing is calibrated.
//
// Nothing here ever sends a request. pg_net sends a queued request only once
// the transaction that queued it commits, so AC-2 and AC-3 call the function
// inside ONE transaction that is always rolled back: the queued row is there
// to read, and the rollback discards it together with the Vault entries the
// test made (measured on pg_net 0.20.4, 2026-12-23). AC-4's API calls are not
// in it: they are refused, and no committed entry exists for them to use. The
// URL and the key are made up, and nothing listens at that URL.
//
// While the migration is absent every test fails on the missing job or the
// missing function; the refused API callers get 404 PGRST202 then, which is
// not the refusal pinned here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  clientFor,
  closeSql,
  type LocalEnv,
  loadLocalEnv,
  OTHER_EMAIL,
  OWNER_EMAIL,
  sql,
} from "./helpers";

// Budget: local round trips only; the other db suites' 30 s, which also covers
// a cold `supabase status` and two sign-ins. Given to every test and hook.
const BUDGET_MS = 30_000;

const RPC = "invoke_purge_screenshots";
const FN = `public.${RPC}()`;

const URL_ENTRY = "purge_screenshots_url";
const KEY_ENTRY = "send_reminders_key";
const ENTRY_NAMES = [KEY_ENTRY, URL_ENTRY];

/** Made up: nothing answers there, and it is no real key. */
const TEST_URL = "http://127.0.0.1:9/purge-cron-test";
const TEST_KEY = "purge-cron-test-key";

/** Postgres' type oid for bigint, which the driver returns as a string. */
const INT8 = 20;

let env: LocalEnv;

beforeAll(async () => {
  env = await loadLocalEnv();
}, BUDGET_MS);

afterAll(async () => {
  await closeSql();
}, BUDGET_MS);

// ---------------------------------------------------------------------------

type Queued = {
  id: string;
  method: string;
  url: string;
  headers: unknown;
  body: string | null;
  timeout_milliseconds: number;
};

type Call = {
  /** What the function returned: null, or a bigint as the driver gives it. */
  returned: unknown;
  /** The type oid of the returned column. */
  type: number | undefined;
  /** Every queued request that was not queued before the call. */
  added: Queued[];
  /** The queued request whose id is the returned value. */
  byReturnedId: Queued | undefined;
};

class RolledBack extends Error {}

/**
 * One call of the function with exactly the Vault entries in `entries`, in a
 * transaction that is rolled back whatever happens in it: an assertion or an
 * SQL error thrown inside rolls it back too, and is rethrown.
 */
async function callWith(entries: Record<string, string>): Promise<Call> {
  let call: Call | undefined;
  try {
    await sql(env).begin(async (tx) => {
      const [fn] = await tx<{ ok: boolean }[]>`
        select to_regprocedure(${FN}) is not null as ok`;
      expect(fn?.ok, `no function ${FN}`).toBe(true);

      for (const [name, value] of Object.entries(entries)) {
        await tx`select vault.create_secret(${value}, ${name})`;
      }
      // The precondition every case rests on, by name.
      const present = await tx<{ name: string }[]>`
        select name from vault.decrypted_secrets
        where name = any(${ENTRY_NAMES}) order by name`;
      expect(
        present.map((r) => r.name),
        "the Vault entries present are not the ones this case is about",
      ).toEqual(Object.keys(entries).sort());

      const queue = () => tx<Queued[]>`
        select id::text as id, method, url, headers,
          convert_from(body, 'UTF8') as body, timeout_milliseconds
        from net.http_request_queue order by id`;
      const before = new Set((await queue()).map((r) => r.id));

      const answer = await tx<{ returned: unknown }[]>`
        select public.invoke_purge_screenshots() as returned`;
      const returned = answer[0]?.returned;

      const after = await queue();
      call = {
        returned,
        type: answer.columns[0]?.type,
        added: after.filter((r) => !before.has(r.id)),
        byReturnedId: after.find((r) => r.id === String(returned)),
      };
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  if (call === undefined) throw new Error("the function was never called");
  return call;
}

/** No Vault entry may outlive a test: with both, the real job would post. */
async function expectNoEntryLeft(): Promise<void> {
  const left = await sql(env)<{ name: string }[]>`
    select name from vault.secrets where name = any(${ENTRY_NAMES})`;
  expect(
    left.map((r) => r.name),
    "a Vault entry outlived the test",
  ).toEqual([]);
}

// ---------------------------------------------------------------------------

describe("AC-1: one cron job calls the purge once a day", () => {
  it(
    "cron.job holds exactly one purge-screenshots job, active, at 09:17 every day, running public.invoke_purge_screenshots() and nothing else",
    async () => {
      const db = sql(env);
      const [present] = await db<{ ok: boolean }[]>`
        select to_regclass('cron.job') is not null as ok`;
      const jobs = present?.ok
        ? await db<{ schedule: string; active: boolean; command: string }[]>`
            select schedule, active, command
            from cron.job where jobname = 'purge-screenshots'`
        : [];
      expect(jobs, "no job named purge-screenshots in cron.job").toHaveLength(
        1,
      );
      expect(jobs[0]?.schedule).toBe("17 9 * * *");
      expect(jobs[0]?.active).toBe(true);
      expect(jobs[0]?.command).toMatch(
        /^\s*select\s+public\.invoke_purge_screenshots\(\)\s*;?\s*$/i,
      );
    },
    BUDGET_MS,
  );
});

describe("AC-2: with a Vault entry missing the call returns null and queues nothing", () => {
  afterEach(expectNoEntryLeft, BUDGET_MS);

  // The control is AC-3 below: the same call with both entries present queues
  // one request, so "nothing queued" is caused by the missing entry.
  const cases: [label: string, entries: Record<string, string>][] = [
    ["neither entry (the local stack as migrated)", {}],
    [`only ${URL_ENTRY}`, { [URL_ENTRY]: TEST_URL }],
    [`only ${KEY_ENTRY}`, { [KEY_ENTRY]: TEST_KEY }],
  ];

  for (const [label, entries] of cases) {
    it(
      `with ${label} the call raises nothing, returns null and queues no request`,
      async () => {
        const call = await callWith(entries);
        expect(call.added, "the call queued an HTTP request").toEqual([]);
        expect(call.returned).toBeNull();
      },
      BUDGET_MS,
    );
  }
});

describe("AC-3: with both Vault entries the call queues one request to the purge", () => {
  afterEach(expectNoEntryLeft, BUDGET_MS);

  const both = { [URL_ENTRY]: TEST_URL, [KEY_ENTRY]: TEST_KEY };

  it(
    "the call returns a number, and exactly one new request is queued, under that id",
    async () => {
      const call = await callWith(both);
      // A number to Postgres; the driver hands a bigint over as its digits.
      expect(call.type, "the function does not return a bigint").toBe(INT8);
      expect(String(call.returned)).toMatch(/^[1-9]\d*$/);
      expect(call.added.map((r) => r.id)).toEqual([String(call.returned)]);
    },
    BUDGET_MS,
  );

  it(
    "the request under the returned id is a POST of {} to the entry's URL, bearing the entry's key, with 30 s to answer",
    async () => {
      const call = await callWith(both);
      expect(call.byReturnedId).toEqual({
        id: String(call.returned),
        method: "POST",
        url: TEST_URL,
        headers: {
          Authorization: `Bearer ${TEST_KEY}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        timeout_milliseconds: 30_000,
      });
    },
    BUDGET_MS,
  );
});

describe("AC-4: nobody can call it through the API", () => {
  // Measured on the local stack, 2026-12-23, against a throwaway function with
  // the Contract's revoke.
  const refused: [
    label: string,
    client: () => Promise<SupabaseClient>,
    status: number,
  ][] = [
    ["a signed-out caller", async () => anonClient(env), 401],
    ["the signed-in owner", () => clientFor(env, OWNER_EMAIL), 403],
    ["a signed-in non-owner", () => clientFor(env, OTHER_EMAIL), 403],
  ];

  for (const [label, client, status] of refused) {
    it(
      `${label} asking for the function is refused (${status}, 42501)`,
      async () => {
        const answer = await (await client()).rpc(RPC);
        expect({
          status: answer.status,
          code: answer.error?.code,
          data: answer.data,
        }).toEqual({ status, code: "42501", data: null });
      },
      BUDGET_MS,
    );
  }

  it(
    "the function is security definer with an empty search_path",
    async () => {
      const [row] = await sql(env)<
        { definer: boolean; config: string[] | null }[]
      >`
        select prosecdef as definer, proconfig as config
        from pg_proc where oid = to_regprocedure(${FN})`;
      expect(row, `no function ${FN}`).toBeDefined();
      expect(row?.definer).toBe(true);
      expect(row?.config).toEqual(['search_path=""']);
    },
    BUDGET_MS,
  );

  it(
    "none of PUBLIC, anon and authenticated holds execute on the function",
    async () => {
      const [row] = await sql(env)<
        { anon: boolean; authenticated: boolean; everyone: boolean }[]
      >`
        select has_function_privilege('anon', p.oid, 'execute') as anon,
          has_function_privilege('authenticated', p.oid, 'execute')
            as authenticated,
          exists (
            select 1
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where a.grantee = 0 and a.privilege_type = 'EXECUTE'
          ) as everyone
        from pg_proc p where p.oid = to_regprocedure(${FN})`;
      expect(row, `no function ${FN}`).toBeDefined();
      expect(row).toEqual({
        anon: false,
        authenticated: false,
        everyone: false,
      });
    },
    BUDGET_MS,
  );
});
