// CAL-177: which screenshots a purge run may delete (AC-1 to AC-6), and one
// real run against the local stack (AC-7). Needs a running local stack with
// the migrations applied (`pnpm exec supabase db reset`).
//
// The danger here is deleting a private image that is still in use, so every
// "not listed" below has a control beside it as its own test: the same
// fixture, one fact changed, the opposite answer. Without the control a list
// that is always empty would pass.
//
// Settled values, read out of the Contract (Block 1) and not tuned: seven days
// on the server's clock, and fixtures one minute either side of it. Offsets
// are computed in SQL from now(), never from this machine's clock.
//
// Isolation. AC-1 to AC-5 seed and read inside ONE transaction that is always
// rolled back: nothing else can see those rows, now() stands still, and
// whatever the database already held is put back. AC-6 and AC-7 go through the
// API, so their rows are committed: they start from truncated client tables,
// as every other db suite does (the `db` project runs its files one at a time,
// vitest.config.ts), and leave them truncated. AC-7 deletes real objects of
// EVERY listed job, so it first requires the list to be exactly its own
// fixture, and its fetch refuses to delete any object this file did not place.
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TransactionSql } from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  anonClient,
  clientFor,
  closeSql,
  type LocalEnv,
  loadLocalEnv,
  OTHER_EMAIL,
  OWNER_EMAIL,
  serviceClient,
  sql,
  truncateClientTables,
} from "./helpers";

// Budget: local round trips and statements only; the other db suites' 30 s,
// which also covers a cold `supabase status` and two sign-ins in beforeAll.
// Given to every test and every hook in the file.
const BUDGET_MS = 30_000;

const BUCKET = "captures";
const RPC = "purgeable_capture_images";

/** One minute past the seven days: old. */
const OLD = "7 days 1 minute";
/** One minute short of the seven days: recent. */
const RECENT = "6 days 23 hours 59 minutes";

let env: LocalEnv;

beforeAll(async () => {
  env = await loadLocalEnv();
}, BUDGET_MS);

afterAll(async () => {
  await closeSql();
}, BUDGET_MS);

// ---------------------------------------------------------------------------
// Fixtures.

type Db = Pick<TransactionSql, "unsafe">;
type Listed = { job_id: string; image_path: string };

/** A capture job whose row last changed `age` ago (insert fires no updated_at trigger). */
async function seedJob(
  db: Db,
  id: string,
  imagePath: string | null,
  age: string,
): Promise<void> {
  await db.unsafe(
    `insert into public.capture_jobs
       (id, input_kind, input_hash, model, image_path, updated_at)
     values ($1, 'image', $2, 'test', $3, now() - $4::interval)`,
    [id, `cal177-${id}`, imagePath, age],
  );
}

/**
 * An event of `jobId` (null: a hand-made event) whose row last changed `age`
 * ago; `deletedAgo` is the device's deleted_at, null for a live event.
 */
async function seedEvent(
  db: Db,
  jobId: string | null,
  { deletedAgo, age }: { deletedAgo: string | null; age: string },
): Promise<string> {
  const id = randomUUID();
  const kind = randomUUID();
  await db.unsafe(
    `insert into public.kinds (id, name, color_light, color_dark)
     values ($1, $2, '#112233', '#445566')`,
    [kind, `k${kind.slice(0, 23)}`],
  );
  await db.unsafe(
    `insert into public.events
       (id, title, kind_id, starts_at, ends_at, origin, capture_job_id,
        deleted_at, updated_at)
     values ($1, 'CAL-177 fixture', $2, '2026-11-01T09:00:00Z',
        '2026-11-01T10:00:00Z', 'capture', $3,
        now() - $4::interval, now() - $5::interval)`,
    [id, kind, jobId, deletedAgo, age],
  );
  return id;
}

/** The whole list, as the database function returns it. */
async function readList(db: Db): Promise<Listed[]> {
  const rows = await db.unsafe<Listed[]>(
    `select job_id, image_path from public.${RPC}()`,
  );
  return rows.map((r) => ({ job_id: r.job_id, image_path: r.image_path }));
}

class RolledBack extends Error {}

/**
 * The whole list as it reads with exactly the rows `seed` places, in a
 * transaction that is always rolled back.
 */
async function listedWith(
  seed: (tx: TransactionSql) => Promise<void>,
): Promise<Listed[]> {
  let listed: Listed[] | undefined;
  try {
    await sql(env).begin(async (tx) => {
      await tx`delete from public.events`;
      await tx`delete from public.capture_jobs`;
      await seed(tx);
      listed = await readList(tx);
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  if (listed === undefined) throw new Error("the list was never read");
  return listed;
}

/** What the list holds for a job with its own .jpg. */
function entry(id: string, ext = "jpg"): Listed {
  return { job_id: id, image_path: `${id}.${ext}` };
}

// ---------------------------------------------------------------------------

describe("AC-1: a job whose events have all stayed deleted for 7 days is listed", () => {
  it(
    "an old job whose only event was deleted 7 days and a minute ago is listed once, with its image_path",
    async () => {
      const id = randomUUID();
      const listed = await listedWith(async (tx) => {
        await seedJob(tx, id, `${id}.jpg`, OLD);
        await seedEvent(tx, id, { deletedAgo: OLD, age: OLD });
      });
      expect(listed).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );

  it(
    "an old job with two long-deleted events is listed once, not twice",
    async () => {
      const id = randomUUID();
      const listed = await listedWith(async (tx) => {
        await seedJob(tx, id, `${id}.jpg`, OLD);
        await seedEvent(tx, id, { deletedAgo: OLD, age: OLD });
        await seedEvent(tx, id, { deletedAgo: OLD, age: OLD });
      });
      expect(listed).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );

  for (const ext of ["png", "jpg", "webp"]) {
    it(
      `an old job with no live event and a .${ext} image is listed`,
      async () => {
        const id = randomUUID();
        const listed = await listedWith((tx) =>
          seedJob(tx, id, `${id}.${ext}`, OLD),
        );
        expect(listed).toEqual([entry(id, ext)]);
      },
      BUDGET_MS,
    );
  }

  it(
    "live events of another job, or of no job, do not keep a job off the list",
    async () => {
      const id = randomUUID();
      const inUse = randomUUID();
      const listed = await listedWith(async (tx) => {
        await seedJob(tx, id, `${id}.jpg`, OLD);
        await seedEvent(tx, id, { deletedAgo: OLD, age: OLD });
        await seedJob(tx, inUse, null, OLD);
        await seedEvent(tx, inUse, { deletedAgo: null, age: OLD });
        await seedEvent(tx, null, { deletedAgo: null, age: OLD });
      });
      expect(listed).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );

  it(
    "with no jobs the list is empty; with several it is ordered by last change, then id",
    async () => {
      expect(await listedWith(async () => {})).toEqual([]);

      const [low, high] = [randomUUID(), randomUUID()].sort() as [
        string,
        string,
      ];
      const oldest = randomUUID();
      const listed = await listedWith(async (tx) => {
        // Same updated_at to the microsecond: now() stands still in here.
        await seedJob(tx, high, `${high}.jpg`, OLD);
        await seedJob(tx, low, `${low}.jpg`, OLD);
        await seedJob(tx, oldest, `${oldest}.jpg`, "30 days");
      });
      expect(listed).toEqual([entry(oldest), entry(low), entry(high)]);
    },
    BUDGET_MS,
  );
});

describe("AC-2: a live event keeps its job's image, however old everything is", () => {
  /** AC-1's fixture, with or without a second event that is live. */
  function secondEvent(id: string, live: boolean) {
    return async (tx: TransactionSql) => {
      await seedJob(tx, id, `${id}.jpg`, OLD);
      await seedEvent(tx, id, { deletedAgo: OLD, age: OLD });
      if (live) await seedEvent(tx, id, { deletedAgo: null, age: OLD });
    };
  }

  it(
    "a job with one long-deleted event and one live event is not listed",
    async () => {
      expect(await listedWith(secondEvent(randomUUID(), true))).toEqual([]);
    },
    BUDGET_MS,
  );

  it(
    "control: the same job without the live event's row is listed",
    async () => {
      const id = randomUUID();
      expect(await listedWith(secondEvent(id, false))).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );

  /** One event last changed long ago: restored (live), or still deleted. */
  function onlyEvent(id: string, restored: boolean) {
    return async (tx: TransactionSql) => {
      await seedJob(tx, id, `${id}.jpg`, OLD);
      await seedEvent(tx, id, { deletedAgo: restored ? null : OLD, age: OLD });
    };
  }

  it(
    "a job whose only event was restored long ago is not listed",
    async () => {
      expect(await listedWith(onlyEvent(randomUUID(), true))).toEqual([]);
    },
    BUDGET_MS,
  );

  it(
    "control: the same job with that event still deleted is listed",
    async () => {
      const id = randomUUID();
      expect(await listedWith(onlyEvent(id, false))).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );
});

describe("AC-3: the 7 days run from the server's last change to the event, not the device's deleted_at", () => {
  function deletedEvent(id: string, deletedAgo: string, age: string) {
    return async (tx: TransactionSql) => {
      await seedJob(tx, id, `${id}.jpg`, OLD);
      await seedEvent(tx, id, { deletedAgo, age });
    };
  }

  it(
    "a job whose event row last changed 6 days 23:59 ago is not listed, though its deleted_at is 30 days old",
    async () => {
      const id = randomUUID();
      expect(await listedWith(deletedEvent(id, "30 days", RECENT))).toEqual([]);
    },
    BUDGET_MS,
  );

  it(
    "control: the same event with its row last changed 7 days and a minute ago is listed",
    async () => {
      const id = randomUUID();
      expect(await listedWith(deletedEvent(id, "30 days", OLD))).toEqual([
        entry(id),
      ]);
    },
    BUDGET_MS,
  );

  it(
    "control: a deleted_at of one minute ago does not keep off the list an event row last changed 7 days and a minute ago",
    async () => {
      const id = randomUUID();
      expect(await listedWith(deletedEvent(id, "1 minute", OLD))).toEqual([
        entry(id),
      ]);
    },
    BUDGET_MS,
  );

  it(
    "a job with one long-deleted event and one deleted 6 days 23:59 ago is not listed",
    async () => {
      const id = randomUUID();
      const listed = await listedWith(async (tx) => {
        await deletedEvent(id, OLD, OLD)(tx);
        await seedEvent(tx, id, { deletedAgo: RECENT, age: RECENT });
      });
      expect(listed).toEqual([]);
    },
    BUDGET_MS,
  );

  it(
    "a delete that reaches the server now, tapped 30 days ago offline, does not list the job",
    async () => {
      const id = randomUUID();
      const listed = await listedWith(async (tx) => {
        await seedJob(tx, id, `${id}.jpg`, OLD);
        const event = await seedEvent(tx, id, { deletedAgo: null, age: OLD });
        await tx`update public.events
          set deleted_at = now() - interval '30 days' where id = ${event}`;
      });
      expect(listed).toEqual([]);
    },
    BUDGET_MS,
  );
});

describe("AC-4: a job with no event at all goes by its own row's last change", () => {
  it(
    "a job with an image and no event, last changed 7 days and a minute ago, is listed",
    async () => {
      const id = randomUUID();
      const listed = await listedWith((tx) =>
        seedJob(tx, id, `${id}.jpg`, OLD),
      );
      expect(listed).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );

  it(
    "the same job last changed 6 days 23:59 ago is not listed",
    async () => {
      const id = randomUUID();
      const listed = await listedWith((tx) =>
        seedJob(tx, id, `${id}.jpg`, RECENT),
      );
      expect(listed).toEqual([]);
    },
    BUDGET_MS,
  );
});

describe("AC-5: only an image named for its own job is ever listed", () => {
  /** An old job naming `imagePath`, beside a job whose image is in use. */
  function besideOneInUse(id: string, inUse: string, imagePath: string | null) {
    return async (tx: TransactionSql) => {
      await seedJob(tx, inUse, `${inUse}.jpg`, OLD);
      await seedEvent(tx, inUse, { deletedAgo: null, age: RECENT });
      await seedJob(tx, id, imagePath, OLD);
      await seedEvent(tx, id, { deletedAgo: OLD, age: OLD });
    };
  }

  const refused: [
    label: string,
    path: (id: string, inUse: string) => string | null,
  ][] = [
    ["is null", () => null],
    ["is empty", () => ""],
    ["names another job's image, still in use", (_, inUse) => `${inUse}.jpg`],
    ["is its id with no extension", (id) => id],
    ["is its id and a bare dot", (id) => `${id}.`],
    ["has another extension (.gif)", (id) => `${id}.gif`],
    ["has another extension (.jpeg)", (id) => `${id}.jpeg`],
    ["has an upper-case extension", (id) => `${id}.JPG`],
    ["has another character for the dot", (id) => `${id}xjpg`],
    ["has something after the extension", (id) => `${id}.jpg.png`],
    ["ends in a newline", (id) => `${id}.jpg\n`],
    ["has something before the id", (id) => `x${id}.jpg`],
    ["is in a folder", (id) => `old/${id}.jpg`],
    [
      "starts as its own and climbs to another's",
      (id, inUse) => `${id}.jpg/../${inUse}.jpg`,
    ],
  ];

  for (const [label, path] of refused) {
    it(
      `an old job with no live event is not listed when its image_path ${label}`,
      async () => {
        const id = randomUUID();
        const inUse = randomUUID();
        expect(
          await listedWith(besideOneInUse(id, inUse, path(id, inUse))),
        ).toEqual([]);
      },
      BUDGET_MS,
    );
  }

  it(
    "control: the same job naming its own id and .jpg is listed, and the job in use is not",
    async () => {
      const id = randomUUID();
      expect(
        await listedWith(besideOneInUse(id, randomUUID(), `${id}.jpg`)),
      ).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );
});

// ---------------------------------------------------------------------------
// Through the API: these rows are committed.

/** Every object this file placed, removed in afterEach. */
let placed: string[] = [];

async function startClean(): Promise<void> {
  placed = [];
  await truncateClientTables(env);
}

async function leaveClean(): Promise<void> {
  try {
    if (placed.length > 0) {
      const { error } = await serviceClient(env)
        .storage.from(BUCKET)
        .remove(placed);
      if (error) throw error;
    }
  } finally {
    await truncateClientTables(env);
  }
}

describe("AC-6: only the service role is answered", () => {
  let id: string;

  beforeEach(async () => {
    await startClean();
    id = randomUUID();
    await seedJob(sql(env), id, `${id}.jpg`, OLD);
  }, BUDGET_MS);

  afterEach(leaveClean, BUDGET_MS);

  // Measured on the local stack, 2026-12-23, against a throwaway function with
  // the Contract's grants. While the function is absent every caller, the
  // service role included, is answered 404 PGRST202 instead.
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
      `${label} asking for the list is refused (${status}, 42501) and receives no row`,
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
    "control: the service role asking for the same list is answered with the job",
    async () => {
      const answer = await serviceClient(env).rpc(RPC);
      expect(answer.error).toBeNull();
      expect(answer.status).toBe(200);
      expect(answer.data).toEqual([entry(id)]);
    },
    BUDGET_MS,
  );
});

describe("AC-7: one real run removes the image nothing uses and leaves the one in use", () => {
  beforeEach(startClean, BUDGET_MS);
  afterEach(leaveClean, BUDGET_MS);

  /** Distinctive bytes per seed. */
  function bytesOf(seed: number): Uint8Array {
    return Uint8Array.from({ length: 256 }, (_, i) => (i * 31 + seed) & 255);
  }

  async function place(name: string, bytes: Uint8Array): Promise<void> {
    placed.push(name);
    const { error } = await serviceClient(env)
      .storage.from(BUCKET)
      .upload(name, bytes, { contentType: "image/jpeg", upsert: false });
    if (error) throw new Error(`fixture: no object placed: ${error.message}`);
  }

  /** Which of the placed objects one listing of the bucket holds, in `placed` order. */
  async function storedNames(): Promise<string[]> {
    const { data, error } = await serviceClient(env)
      .storage.from(BUCKET)
      .list("", { limit: 1000 });
    expect(error).toBeNull();
    const names = new Set((data ?? []).map((o) => o.name));
    return placed.filter((n) => names.has(n));
  }

  async function storedBytes(name: string): Promise<Uint8Array | null> {
    const { data } = await serviceClient(env)
      .storage.from(BUCKET)
      .download(name);
    return data === null ? null : new Uint8Array(await data.arrayBuffer());
  }

  async function imagePaths(): Promise<Record<string, string | null>> {
    const rows = await sql(env)<{ id: string; image_path: string | null }[]>`
      select id, image_path from public.capture_jobs`;
    return Object.fromEntries(rows.map((r) => [r.id, r.image_path]));
  }

  /** Every event row, whole; and every job row but image_path and updated_at. */
  async function untouchable(): Promise<unknown> {
    const events = await sql(env)<{ row: unknown }[]>`
      select to_jsonb(e) as row from public.events e order by id`;
    const jobs = await sql(env)<{ row: unknown }[]>`
      select to_jsonb(j) - 'image_path' - 'updated_at' as row
      from public.capture_jobs j order by id`;
    return { events: events.map((r) => r.row), jobs: jobs.map((r) => r.row) };
  }

  /**
   * One run of the shipped handler over the real API. It deletes the object of
   * EVERY listed job, so it is not made unless the list is exactly `expected`;
   * and a delete naming an object this file did not place is not sent.
   */
  async function purgeRun(
    expected: Listed[],
  ): Promise<{ status: number; body: unknown }> {
    expect(
      await readList(sql(env)),
      "the purge run was NOT made: the list is not exactly this test's own jobs",
    ).toEqual(expected);

    // Imported here, not at the top, so that AC-1 to AC-6 do not depend on it.
    const { handlePurgeScreenshots } = await import(
      "../functions/purge-screenshots/handler.ts"
    );
    const strangers: string[] = [];
    const guarded: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      if (req.method === "DELETE") {
        const body = (await req.clone().json()) as { prefixes: string[] };
        const foreign = body.prefixes.filter((p) => !placed.includes(p));
        if (foreign.length > 0) {
          strangers.push(...foreign);
          throw new Error(
            "refused: a delete of an object this test never made",
          );
        }
      }
      return fetch(req);
    };
    const vars: Record<string, string> = {
      SUPABASE_URL: env.url,
      SUPABASE_SERVICE_ROLE_KEY: env.serviceKey,
    };
    const res = await handlePurgeScreenshots(
      new Request(`${env.url}/functions/v1/purge-screenshots`, {
        method: "POST",
        headers: { authorization: `Bearer ${env.serviceKey}` },
        body: "{}",
      }),
      { fetch: guarded, env: (name: string) => vars[name], log: () => {} },
    );
    expect(strangers).toEqual([]);
    return { status: res.status, body: await res.json() };
  }

  it(
    "the unused image is deleted and its path cleared; the image in use, its path and every event are as they were",
    async () => {
      const gone = randomUUID();
      const kept = randomUUID();
      await seedJob(sql(env), gone, `${gone}.jpg`, OLD);
      await seedEvent(sql(env), gone, { deletedAgo: OLD, age: OLD });
      await seedJob(sql(env), kept, `${kept}.jpg`, OLD);
      await seedEvent(sql(env), kept, { deletedAgo: OLD, age: OLD });
      await seedEvent(sql(env), kept, { deletedAgo: null, age: OLD });
      await place(`${gone}.jpg`, bytesOf(7));
      await place(`${kept}.jpg`, bytesOf(41));
      expect(await storedNames()).toEqual([`${gone}.jpg`, `${kept}.jpg`]);
      const before = await untouchable();

      expect(await purgeRun([entry(gone)])).toEqual({
        status: 200,
        body: { candidates: 1, removed: 1, failed: 0 },
      });

      // One listing: the absence is read beside an object that is present.
      expect(await storedNames()).toEqual([`${kept}.jpg`]);
      expect(await storedBytes(`${kept}.jpg`)).toEqual(bytesOf(41));
      expect(await imagePaths()).toEqual({
        [gone]: null,
        [kept]: `${kept}.jpg`,
      });
      expect(await untouchable()).toEqual(before);
    },
    BUDGET_MS,
  );
});
