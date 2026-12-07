import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Event,
  EventOverride,
  Kind,
  NewReminder,
  Reminder,
} from "../data/rows";
import {
  at,
  ev,
  freshDb,
  kind,
  override,
  reminder,
  T1,
  T2,
} from "../test/cache-fixtures";
import {
  asRepos,
  type FakeRepos,
  fakeRepos,
  NEW_EVENT,
  NEW_KIND,
  NOW,
  NOW_TS,
  okRow,
  ops,
  opsWithoutSeq,
  S9,
  U1,
  U2,
} from "../test/outbox-fixtures";
import type { CalendarDb, OutboxOp } from "./db";
import { eventsInRange } from "./eventsStore";
import {
  discardOp,
  enqueueDelete,
  enqueueInsert,
  enqueueRestore,
  enqueueUpdate,
  failedCount,
  newId,
  nowTs,
  queuedCount,
  retryOp,
} from "./outbox";
import { createOutboxOverrideActions } from "./overrideActions";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-015 AC-1, Contract Blocks 2 and 4. MECHANICAL: the exact cache row and
// the exact op (minus `seq`) after each enqueue, in seq order. The cache is a
// real CalendarDb over a fresh fake-indexeddb factory; the client clock is
// pinned with a Date-only fake (fake-indexeddb schedules on real timers, so
// nothing else is faked) and `crypto.randomUUID` answers U1, U2 in turn.

let db: CalendarDb;
let repos: FakeRepos;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = freshDb();
  repos = fakeRepos();
  vi.spyOn(crypto, "randomUUID")
    .mockReturnValueOnce(U1)
    .mockReturnValueOnce(U2);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A cached event with the server stamp T1. */
const CACHED: Event = ev(1, at(10, 22, 9), at(10, 22, 10), {
  title: "Dentist",
  location: "Main St",
  updatedAt: T1,
});
const CACHED_KIND: Kind = kind(1, { name: "Gym", updatedAt: T1 });

describe("newId() and nowTs() (Block 2)", () => {
  it("newId() is crypto.randomUUID()", () => {
    expect(newId()).toBe(U1);
    expect(newId()).toBe(U2);
  });

  it("nowTs() is the client clock as an ISO string", () => {
    expect(nowTs()).toBe(NOW_TS);
  });
});

describe("enqueueInsert (AC-1, Block 2)", () => {
  it("an event: the cache row is the input with the new id, the client stamp as createdAt and updatedAt, not deleted - and it is returned", async () => {
    const want: Event = {
      ...NEW_EVENT,
      id: U1,
      createdAt: NOW_TS,
      updatedAt: NOW_TS,
      deletedAt: null,
    };
    await expect(enqueueInsert(db, "events", NEW_EVENT)).resolves.toStrictEqual(
      want,
    );
    expect(await db.events.get(U1)).toStrictEqual(want);
    expect(await db.events.count()).toBe(1);
  });

  it("an event: queues exactly one insert op carrying the input as its patch, no base stamp, queued", async () => {
    await enqueueInsert(db, "events", NEW_EVENT);
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "insert",
        table: "events",
        id: U1,
        patch: NEW_EVENT,
        baseUpdatedAt: null,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
    expect((await ops(db))[0]?.seq).toBe(1);
  });

  it("a kind: the cache row and one insert op, the same way", async () => {
    const want: Kind = {
      ...NEW_KIND,
      id: U1,
      createdAt: NOW_TS,
      updatedAt: NOW_TS,
      deletedAt: null,
    };
    await expect(enqueueInsert(db, "kinds", NEW_KIND)).resolves.toStrictEqual(
      want,
    );
    expect(await db.kinds.get(U1)).toStrictEqual(want);
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "insert",
        table: "kinds",
        id: U1,
        patch: NEW_KIND,
        baseUpdatedAt: null,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });
});

describe("enqueueUpdate (AC-1, Block 2)", () => {
  it("applies the patch to the cached row and returns it - updatedAt stays the server's stamp", async () => {
    await db.events.put(CACHED);
    const patch = { title: "Dentist (moved)", startsAt: at(10, 23, 9) };
    const want: Event = { ...CACHED, ...patch };
    await expect(
      enqueueUpdate(db, "events", CACHED.id, patch),
    ).resolves.toStrictEqual(want);
    const row = await db.events.get(CACHED.id);
    expect(row).toStrictEqual(want);
    // The contrast a naive optimistic write fails: it re-stamps the row.
    expect(row?.updatedAt).toBe(T1);
  });

  it("queues one update op: the patch as given, the cached stamp as baseUpdatedAt", async () => {
    await db.events.put(CACHED);
    await enqueueUpdate(db, "events", CACHED.id, { notes: "Bring card" });
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "update",
        table: "events",
        id: CACHED.id,
        patch: { notes: "Bring card" },
        baseUpdatedAt: T1,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });

  it("a row the cache does not hold: resolves null and queues nothing", async () => {
    await expect(
      enqueueUpdate(db, "events", CACHED.id, { title: "x" }),
    ).resolves.toBeNull();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.events.count()).toBe(0);
  });

  it("a kind: patched in the cache, one update op with its stamp", async () => {
    await db.kinds.put(CACHED_KIND);
    await expect(
      enqueueUpdate(db, "kinds", CACHED_KIND.id, { name: "Workouts" }),
    ).resolves.toStrictEqual({ ...CACHED_KIND, name: "Workouts" });
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "update",
        table: "kinds",
        id: CACHED_KIND.id,
        patch: { name: "Workouts" },
        baseUpdatedAt: T1,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });
});

describe("enqueueDelete and enqueueRestore (AC-1, Block 2)", () => {
  it("delete: the cached row is marked deleted at the client stamp and leaves every view at once", async () => {
    await db.events.put(CACHED);
    const want: Event = { ...CACHED, deletedAt: NOW_TS };
    await expect(enqueueDelete(db, "events", CACHED.id)).resolves.toStrictEqual(
      want,
    );
    const rows = await db.events.toArray();
    expect(rows).toStrictEqual([want]);
    // The contrast: a delete that leaves the row live keeps it in the range.
    expect(eventsInRange(rows, at(10, 19), at(10, 26))).toStrictEqual([]);
  });

  it("delete: queues one delete op with no patch and the cached stamp", async () => {
    await db.events.put(CACHED);
    await enqueueDelete(db, "events", CACHED.id);
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "delete",
        table: "events",
        id: CACHED.id,
        patch: null,
        baseUpdatedAt: T1,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });

  it("restore: the cached row is live again, and one restore op is queued", async () => {
    const deleted = { ...CACHED, deletedAt: T1, updatedAt: T2 };
    await db.events.put(deleted);
    await expect(
      enqueueRestore(db, "events", CACHED.id),
    ).resolves.toStrictEqual({ ...deleted, deletedAt: null });
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "restore",
        table: "events",
        id: CACHED.id,
        patch: null,
        baseUpdatedAt: T2,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });

  it("delete or restore of a row the cache does not hold: null, nothing queued", async () => {
    await expect(enqueueDelete(db, "events", CACHED.id)).resolves.toBeNull();
    await expect(
      enqueueRestore(db, "kinds", CACHED_KIND.id),
    ).resolves.toBeNull();
    expect(await db.outbox.count()).toBe(0);
  });

  it("a kind delete marks the cached kind deleted and queues a delete op", async () => {
    await db.kinds.put(CACHED_KIND);
    await expect(
      enqueueDelete(db, "kinds", CACHED_KIND.id),
    ).resolves.toStrictEqual({ ...CACHED_KIND, deletedAt: NOW_TS });
    expect((await opsWithoutSeq(db)).map((o) => [o.op, o.table])).toStrictEqual(
      [["delete", "kinds"]],
    );
  });
});

describe("one op per action, in order, nothing coalesced (AC-1)", () => {
  it("create, edit, edit and delete of one new event: four ops in seq order, the cache row carrying every change", async () => {
    const created = await enqueueInsert(db, "events", NEW_EVENT);
    await enqueueUpdate(db, "events", created.id, { title: "Swim, lane 3" });
    await enqueueUpdate(db, "events", created.id, { location: "Pool" });
    await enqueueDelete(db, "events", created.id);
    const all = await ops(db);
    expect(all.map((o) => o.seq)).toStrictEqual([1, 2, 3, 4]);
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "insert",
        table: "events",
        id: U1,
        patch: NEW_EVENT,
        baseUpdatedAt: null,
        clientTs: NOW_TS,
        status: "queued",
      },
      {
        op: "update",
        table: "events",
        id: U1,
        patch: { title: "Swim, lane 3" },
        baseUpdatedAt: NOW_TS,
        clientTs: NOW_TS,
        status: "queued",
      },
      {
        op: "update",
        table: "events",
        id: U1,
        patch: { location: "Pool" },
        baseUpdatedAt: NOW_TS,
        clientTs: NOW_TS,
        status: "queued",
      },
      {
        op: "delete",
        table: "events",
        id: U1,
        patch: null,
        baseUpdatedAt: NOW_TS,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
    expect(await db.events.get(U1)).toStrictEqual({
      ...NEW_EVENT,
      id: U1,
      title: "Swim, lane 3",
      location: "Pool",
      createdAt: NOW_TS,
      updatedAt: NOW_TS,
      deletedAt: NOW_TS,
    });
  });
});

/** Puts an op straight into the outbox and returns its seq. */
async function put(op: OutboxOp): Promise<number> {
  return db.outbox.add(op);
}
const queuedOp = (id: string, extra: Partial<OutboxOp> = {}): OutboxOp => ({
  op: "update",
  table: "events",
  id,
  patch: { title: "Mine" },
  baseUpdatedAt: T1,
  clientTs: NOW_TS,
  status: "queued",
  ...extra,
});
const ERROR = { code: "23514", message: "check violated", http: 400 };

describe("queuedCount and failedCount (Block 2)", () => {
  it("count the ops by status: none, then two queued and one failed", async () => {
    expect([await queuedCount(db), await failedCount(db)]).toStrictEqual([
      0, 0,
    ]);
    await put(queuedOp("a"));
    await put(queuedOp("b", { status: "failed", error: ERROR }));
    await put(queuedOp("c", { table: "kinds" }));
    expect([await queuedCount(db), await failedCount(db)]).toStrictEqual([
      2, 1,
    ]);
  });
});

describe("retryOp (AC-5, Block 4)", () => {
  it("puts a failed op back to queued with its error removed, everything else unchanged", async () => {
    const failed = queuedOp(CACHED.id, { status: "failed", error: ERROR });
    const seq = await put(failed);
    await retryOp(db, seq);
    const back = await db.outbox.get(seq);
    expect(back).toStrictEqual({ ...queuedOp(CACHED.id), seq });
    expect(back !== undefined && "error" in back).toBe(false);
  });

  // CAL-066 AC-2, Contract Block 2: a seq the outbox does not hold is a no-op.
  // The expected records are written out rather than snapshotted before the
  // call: a snapshot of a wrongly emptied outbox would agree with itself.
  it("a seq the outbox does not hold resolves and leaves every op as it was, with no record lacking a table", async () => {
    const seqA = await put(queuedOp(CACHED.id));
    const seqB = await put(queuedOp("b", { status: "failed", error: ERROR }));
    expect(await db.outbox.get(42)).toBeUndefined();
    await expect(retryOp(db, 42)).resolves.toBeUndefined();
    expect(await ops(db)).toStrictEqual([
      { ...queuedOp(CACHED.id), seq: seqA },
      { ...queuedOp("b", { status: "failed", error: ERROR }), seq: seqB },
    ]);
    expect(
      (await db.outbox.toArray()).filter((o) => !("table" in o)),
    ).toStrictEqual([]);
  });
});

describe("discardOp (AC-5, Block 4)", () => {
  it("an update: the op is removed and the server copy, fetched once by id, replaces the cache row", async () => {
    await db.events.put({ ...CACHED, title: "Mine" });
    const server: Event = { ...CACHED, title: "Theirs", updatedAt: S9 };
    repos.events.get.mockResolvedValue(okRow(server));
    const seq = await put(
      queuedOp(CACHED.id, { status: "failed", error: ERROR }),
    );
    await put(queuedOp("other"));
    await discardOp(db, seq, asRepos(repos));
    expect(repos.events.get).toHaveBeenCalledTimes(1);
    expect(repos.events.get).toHaveBeenCalledWith(CACHED.id);
    expect(await db.events.get(CACHED.id)).toStrictEqual(server);
    expect((await ops(db)).map((o) => o.id)).toStrictEqual(["other"]);
  });

  it("an insert: the op and the cache row are both removed, and nothing is fetched", async () => {
    const created = await enqueueInsert(db, "events", NEW_EVENT);
    const [op] = await ops(db);
    await db.outbox.update(op?.seq ?? 0, { status: "failed", error: ERROR });
    await discardOp(db, op?.seq ?? 0, asRepos(repos));
    expect(await db.events.get(created.id)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
    expect(repos.events.get).not.toHaveBeenCalled();
  });

  it("a fetch that is not ok removes the op and leaves the cache row as it is", async () => {
    const mine = { ...CACHED, title: "Mine" };
    await db.events.put(mine);
    const seq = await put(
      queuedOp(CACHED.id, { status: "failed", error: ERROR }),
    );
    await discardOp(db, seq, asRepos(repos)); // get answers offline
    expect(await db.outbox.count()).toBe(0);
    expect(await db.events.get(CACHED.id)).toStrictEqual(mine);
  });

  it("a kind's op is restored from the kinds repository, not the events one", async () => {
    await db.kinds.put({ ...CACHED_KIND, name: "Mine" });
    const server: Kind = { ...CACHED_KIND, name: "Theirs", updatedAt: S9 };
    repos.kinds.get.mockResolvedValue(okRow(server));
    const seq = await put(
      queuedOp(CACHED_KIND.id, {
        table: "kinds",
        patch: { name: "Mine" },
        status: "failed",
        error: ERROR,
      }),
    );
    await discardOp(db, seq, asRepos(repos));
    expect(repos.kinds.get).toHaveBeenCalledWith(CACHED_KIND.id);
    expect(repos.events.get).not.toHaveBeenCalled();
    expect(await db.kinds.get(CACHED_KIND.id)).toStrictEqual(server);
  });

  // CAL-066 AC-3, Contract Block 3: a seq the outbox does not hold resolves,
  // calls no repository and touches no table. The spy list's length is pinned
  // (events 5, kinds 4, overrides 3, reminders 5) so a loop over nothing
  // cannot pass.
  it("a seq the outbox does not hold resolves, calls no repository and leaves the cache and the outbox unchanged", async () => {
    await db.events.put(CACHED);
    await db.kinds.put(CACHED_KIND);
    const seqA = await put(queuedOp(CACHED.id));
    expect(await db.outbox.get(42)).toBeUndefined();
    await expect(discardOp(db, 42, asRepos(repos))).resolves.toBeUndefined();
    const spies = Object.values(repos).flatMap((r) => Object.values(r));
    expect(spies).toHaveLength(17);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await db.events.toArray()).toStrictEqual([CACHED]);
    expect(await db.kinds.toArray()).toStrictEqual([CACHED_KIND]);
    expect(await db.overrides.toArray()).toStrictEqual([]);
    expect(await db.reminders.toArray()).toStrictEqual([]);
    expect(await ops(db)).toStrictEqual([
      { ...queuedOp(CACHED.id), seq: seqA },
    ]);
  });
});

// CAL-056 AC-5, Contract Block 2: the third table. An override op is only
// ever an insert or an update (an override has no deleted_at), and discardOp
// treats it exactly as the other two tables: an insert's cache row goes with
// it, an update's row is replaced by the overrides repository's get(id).
describe("discardOp on event_overrides (CAL-056 AC-5, Block 2)", () => {
  const CACHED_OVERRIDE: EventOverride = override(1, "2026-10-27", {
    title: "Mine",
    updatedAt: T1,
  });

  it("an override insert: the op and the cached override are both removed, and nothing is fetched", async () => {
    await db.overrides.put(CACHED_OVERRIDE);
    const { id, createdAt: _c, updatedAt: _u, ...input } = CACHED_OVERRIDE;
    const seq = await put(
      queuedOp(id, {
        op: "insert",
        table: "event_overrides",
        patch: input,
        baseUpdatedAt: null,
        status: "failed",
        error: ERROR,
      }),
    );
    await put(queuedOp("other"));
    await discardOp(db, seq, asRepos(repos));
    expect(await db.overrides.get(id)).toBeUndefined();
    expect((await ops(db)).map((o) => o.id)).toStrictEqual(["other"]);
    expect(repos.overrides.get).not.toHaveBeenCalled();
    expect(repos.events.get).not.toHaveBeenCalled();
    expect(repos.kinds.get).not.toHaveBeenCalled();
  });

  it("an override update: the op is removed and the overrides repository's copy, fetched once by id, replaces the cached override", async () => {
    await db.overrides.put(CACHED_OVERRIDE);
    const server: EventOverride = {
      ...CACHED_OVERRIDE,
      title: "Theirs",
      cancelled: true,
      updatedAt: S9,
    };
    repos.overrides.get.mockResolvedValue(okRow(server));
    const seq = await put(
      queuedOp(CACHED_OVERRIDE.id, {
        table: "event_overrides",
        patch: { title: "Mine" },
        status: "failed",
        error: ERROR,
      }),
    );
    await discardOp(db, seq, asRepos(repos));
    expect(repos.overrides.get.mock.calls).toStrictEqual([
      [CACHED_OVERRIDE.id],
    ]);
    expect(repos.events.get).not.toHaveBeenCalled();
    expect(repos.kinds.get).not.toHaveBeenCalled();
    expect(await db.overrides.get(CACHED_OVERRIDE.id)).toStrictEqual(server);
    expect(await db.outbox.count()).toBe(0);
  });

  it("an override update whose fetch is not ok: the op is removed and the cached override is left as it is", async () => {
    await db.overrides.put(CACHED_OVERRIDE);
    const seq = await put(
      queuedOp(CACHED_OVERRIDE.id, {
        table: "event_overrides",
        status: "failed",
        error: ERROR,
      }),
    );
    await discardOp(db, seq, asRepos(repos)); // get answers offline
    expect(repos.overrides.get.mock.calls).toStrictEqual([
      [CACHED_OVERRIDE.id],
    ]);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.overrides.get(CACHED_OVERRIDE.id)).toStrictEqual(
      CACHED_OVERRIDE,
    );
  });

  it("an override can be neither deleted nor restored through the outbox: the third table is not in their table type", () => {
    // Never called: the claim is the compile-time one. Each line below is a
    // type error today and must stay one - widening enqueueDelete's or
    // enqueueRestore's table type makes the directive unused, and tsc fails.
    const attempts = () => [
      // @ts-expect-error - Block 2: no delete op on event_overrides
      enqueueDelete(db, "event_overrides", CACHED_OVERRIDE.id),
      // @ts-expect-error - Block 2: no restore op on event_overrides
      enqueueRestore(db, "event_overrides", CACHED_OVERRIDE.id),
    ];
    expect(typeof attempts).toBe("function");
  });
});

// CAL-026 Contract, Block 5: the fourth table. A reminder has a deletedAt, so
// it may be inserted, updated, deleted and restored through the outbox, as an
// event may; discardOp treats it as the other tables (AC-4) - an insert's cache
// row goes with it, any other op's row is replaced by the reminders
// repository's get(id).
describe("the outbox on reminders (CAL-026 AC-1 to AC-4, Block 5)", () => {
  const CACHED_REMINDER: Reminder = reminder(1, {
    minutesBefore: 15,
    updatedAt: T1,
  });
  const NEW_REMINDER: NewReminder = {
    eventId: CACHED_REMINDER.eventId,
    minutesBefore: 30,
    sentAt: null,
    occurrenceDate: null,
  };

  it("enqueueInsert: the cache row is the input with the new id, the client stamp, deletedAt null; one insert op carries the input", async () => {
    const want: Reminder = {
      ...NEW_REMINDER,
      id: U1,
      deletedAt: null,
      createdAt: NOW_TS,
      updatedAt: NOW_TS,
    };
    await expect(
      enqueueInsert(db, "reminders", NEW_REMINDER),
    ).resolves.toStrictEqual(want);
    expect(await db.reminders.toArray()).toStrictEqual([want]);
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "insert",
        table: "reminders",
        id: U1,
        patch: NEW_REMINDER,
        baseUpdatedAt: null,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });

  it("enqueueUpdate: the patch lands on the cached reminder, updatedAt untouched, and one update op is based on the cached stamp", async () => {
    await db.reminders.put(CACHED_REMINDER);
    await expect(
      enqueueUpdate(db, "reminders", CACHED_REMINDER.id, { minutesBefore: 5 }),
    ).resolves.toStrictEqual({ ...CACHED_REMINDER, minutesBefore: 5 });
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "update",
        table: "reminders",
        id: CACHED_REMINDER.id,
        patch: { minutesBefore: 5 },
        baseUpdatedAt: T1,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
  });

  it("enqueueDelete then enqueueRestore: deletedAt is the client stamp, then null again; a delete op and a restore op, both with no patch", async () => {
    await db.reminders.put(CACHED_REMINDER);
    await expect(
      enqueueDelete(db, "reminders", CACHED_REMINDER.id),
    ).resolves.toStrictEqual({ ...CACHED_REMINDER, deletedAt: NOW_TS });
    await expect(
      enqueueRestore(db, "reminders", CACHED_REMINDER.id),
    ).resolves.toStrictEqual(CACHED_REMINDER);
    expect(await db.reminders.toArray()).toStrictEqual([CACHED_REMINDER]);
    expect(
      (await opsWithoutSeq(db)).map((o) => [o.op, o.table, o.patch]),
    ).toStrictEqual([
      ["delete", "reminders", null],
      ["restore", "reminders", null],
    ]);
  });

  it("discardOp on a reminder insert: the op and the cached reminder are both removed, and nothing is fetched", async () => {
    await db.reminders.put(CACHED_REMINDER);
    const seq = await put(
      queuedOp(CACHED_REMINDER.id, {
        op: "insert",
        table: "reminders",
        patch: NEW_REMINDER,
        baseUpdatedAt: null,
        status: "failed",
        error: ERROR,
      }),
    );
    await put(queuedOp("other"));
    await discardOp(db, seq, asRepos(repos));
    expect(await db.reminders.get(CACHED_REMINDER.id)).toBeUndefined();
    expect((await ops(db)).map((o) => o.id)).toStrictEqual(["other"]);
    expect(repos.reminders.get).not.toHaveBeenCalled();
    expect(repos.events.get).not.toHaveBeenCalled();
  });

  it.each([
    ["update", { minutesBefore: 5 }],
    ["delete", null],
    ["restore", null],
  ] as const)(
    "discardOp on a reminder %s: the op is removed and the reminders repository's copy, fetched once by id, replaces the cached reminder",
    async (op, patch) => {
      await db.reminders.put({ ...CACHED_REMINDER, minutesBefore: 5 });
      const server: Reminder = {
        ...CACHED_REMINDER,
        minutesBefore: 20,
        updatedAt: S9,
      };
      repos.reminders.get.mockResolvedValue(okRow(server));
      const seq = await put(
        queuedOp(CACHED_REMINDER.id, {
          op,
          table: "reminders",
          patch,
          status: "failed",
          error: ERROR,
        }),
      );
      await discardOp(db, seq, asRepos(repos));
      expect(repos.reminders.get.mock.calls).toStrictEqual([
        [CACHED_REMINDER.id],
      ]);
      expect(repos.events.get).not.toHaveBeenCalled();
      expect(repos.overrides.get).not.toHaveBeenCalled();
      expect(await db.reminders.get(CACHED_REMINDER.id)).toStrictEqual(server);
      expect(await db.outbox.count()).toBe(0);
    },
  );

  it("discardOp on a reminder update whose fetch is not ok: the op is removed and the cached reminder is left as it is", async () => {
    const mine = { ...CACHED_REMINDER, minutesBefore: 5 };
    await db.reminders.put(mine);
    const seq = await put(
      queuedOp(CACHED_REMINDER.id, {
        table: "reminders",
        patch: { minutesBefore: 5 },
        status: "failed",
        error: ERROR,
      }),
    );
    await discardOp(db, seq, asRepos(repos)); // get answers offline
    expect(repos.reminders.get.mock.calls).toStrictEqual([
      [CACHED_REMINDER.id],
    ]);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.reminders.get(CACHED_REMINDER.id)).toStrictEqual(mine);
  });
});

// --- CAL-120 R-1: the cached copy's dates follow its instants --------------
//
// Contract Block 10 (amended in RED, R-1). An instants-only local update - a
// patch naming startsAt, endsAt or allDay and no date - rewrites the cached
// row's startDate/endDate as migration 0006's triggers would on the server
// (the day rule of cacheUpgrade.ts's allDayDates: the UTC date of the
// instant + 13 h; the end is the day before that of endsAt, never before
// startDate; an override's nulled instant clears its date). What is QUEUED is
// the patch as given, exactly as before. Every expected date below is worked
// out from that rule by hand, not read from code; the Tokyo instants are
// chosen so a plain UTC-date reading gives the OLD dates (15:00Z on 4 Nov is
// Tokyo's 5 Nov).

const CHICAGO = "America/Chicago";
const TOKYO = "Asia/Tokyo";
const iso = (s: string) => new Date(s);

/** A weekly all-day series dated 4 Nov 2026, saved in `tz` at those instants. */
function datedSeries(startsAt: string, endsAt: string, tz: string): Event {
  return ev(1, iso(startsAt), iso(endsAt), {
    title: "Bins",
    allDay: true,
    recurrence: { freq: "weekly", until: null, tz },
    startDate: "2026-11-04",
    endDate: "2026-11-04",
    startTz: tz,
    endTz: tz,
    updatedAt: T1,
  });
}

/** Saved in Chicago: 4 Nov 00:00 to 5 Nov 00:00 CST. */
const BINS_CHICAGO = datedSeries(
  "2026-11-04T06:00:00.000Z",
  "2026-11-05T06:00:00.000Z",
  CHICAGO,
);
/** Saved in Tokyo: 4 Nov 00:00 to 5 Nov 00:00 JST. */
const BINS_TOKYO = datedSeries(
  "2026-11-03T15:00:00.000Z",
  "2026-11-04T15:00:00.000Z",
  TOKYO,
);

/** The 11 Nov occurrence of BINS_CHICAGO, already moved to 12 Nov and synced
 *  (so the server's trigger gave it dates and zones). Its own allDay is null:
 *  it is all-day because its series is. */
const MOVED_TO_12: EventOverride = override(1, "2026-11-11", {
  eventId: BINS_CHICAGO.id,
  startsAt: iso("2026-11-12T06:00:00.000Z"),
  endsAt: iso("2026-11-13T06:00:00.000Z"),
  startDate: "2026-11-12",
  endDate: "2026-11-12",
  startTz: CHICAGO,
  endTz: CHICAGO,
  updatedAt: T1,
});

describe("CAL-120 R-1: an instants-only update keeps the cached event's dates in step with its instants (Block 10)", () => {
  it("moving a dated all-day series from Tokyo's 4 Nov to 5 Nov: the cached row and the returned row are dated 2026-11-05, and the queued patch is the instants alone", async () => {
    await db.events.put(BINS_TOKYO);
    const patch = {
      startsAt: iso("2026-11-04T15:00:00.000Z"),
      endsAt: iso("2026-11-05T15:00:00.000Z"),
    };
    const want: Event = {
      ...BINS_TOKYO,
      ...patch,
      startDate: "2026-11-05",
      endDate: "2026-11-05",
    };
    const returned = await enqueueUpdate(db, "events", BINS_TOKYO.id, patch);
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "update",
        table: "events",
        id: BINS_TOKYO.id,
        patch,
        baseUpdatedAt: T1,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
    const row = await db.events.get(BINS_TOKYO.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([
      "2026-11-05",
      "2026-11-05",
    ]);
    expect(row).toStrictEqual(want);
    expect(returned).toStrictEqual(want);
  });

  it("an end-only patch that stretches a Chicago-saved series to three days: startDate stays 2026-11-04, endDate becomes 2026-11-06", async () => {
    await db.events.put(BINS_CHICAGO);
    const patch = { endsAt: iso("2026-11-07T06:00:00.000Z") };
    await enqueueUpdate(db, "events", BINS_CHICAGO.id, patch);
    const row = await db.events.get(BINS_CHICAGO.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([
      "2026-11-04",
      "2026-11-06",
    ]);
    expect(row).toStrictEqual({
      ...BINS_CHICAGO,
      ...patch,
      endDate: "2026-11-06",
    });
    expect((await ops(db))[0]?.patch).toStrictEqual(patch);
  });

  it("a timed row made all-day by {allDay, startsAt, endsAt}: its null dates become 2026-11-04 and 2026-11-04", async () => {
    const timed = ev(
      2,
      iso("2026-11-04T15:00:00.000Z"),
      iso("2026-11-04T16:00:00.000Z"),
      {
        startDate: null,
        endDate: null,
        startTz: CHICAGO,
        endTz: CHICAGO,
        updatedAt: T1,
      },
    );
    await db.events.put(timed);
    const patch = {
      allDay: true,
      startsAt: iso("2026-11-04T06:00:00.000Z"),
      endsAt: iso("2026-11-05T06:00:00.000Z"),
    };
    await enqueueUpdate(db, "events", timed.id, patch);
    const row = await db.events.get(timed.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([
      "2026-11-04",
      "2026-11-04",
    ]);
    expect(row).toStrictEqual({
      ...timed,
      ...patch,
      startDate: "2026-11-04",
      endDate: "2026-11-04",
    });
    expect((await ops(db))[0]?.patch).toStrictEqual(patch);
  });
});

describe("CAL-120 R-1: an instants-only update keeps the cached override's dates in step with its instants (Block 10)", () => {
  it("moving an already-moved occurrence again, 12 to 13 Nov (override allDay null, its series all-day): the cached override is dated 2026-11-13, and the queued patch is the instants alone", async () => {
    await db.events.put(BINS_CHICAGO);
    await db.overrides.put(MOVED_TO_12);
    const patch = {
      startsAt: iso("2026-11-13T06:00:00.000Z"),
      endsAt: iso("2026-11-14T06:00:00.000Z"),
    };
    const returned = await enqueueUpdate(
      db,
      "event_overrides",
      MOVED_TO_12.id,
      patch,
    );
    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "update",
        table: "event_overrides",
        id: MOVED_TO_12.id,
        patch,
        baseUpdatedAt: T1,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
    const want: EventOverride = {
      ...MOVED_TO_12,
      ...patch,
      startDate: "2026-11-13",
      endDate: "2026-11-13",
    };
    const row = await db.overrides.get(MOVED_TO_12.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([
      "2026-11-13",
      "2026-11-13",
    ]);
    expect(row).toStrictEqual(want);
    expect(returned).toStrictEqual(want);
  });

  it("the Undo that nulls both instants clears both dates: the cached override's startDate and endDate are null", async () => {
    await db.events.put(BINS_CHICAGO);
    await db.overrides.put(MOVED_TO_12);
    const patch = { startsAt: null, endsAt: null };
    await enqueueUpdate(db, "event_overrides", MOVED_TO_12.id, patch);
    const row = await db.overrides.get(MOVED_TO_12.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([null, null]);
    expect((await ops(db))[0]?.patch).toStrictEqual(patch);
  });

  it("an end-only patch on an override with no instants (local midnight 14 Nov, Chicago): endDate becomes 2026-11-13 and startDate stays null", async () => {
    const titled = override(2, "2026-11-11", {
      eventId: BINS_CHICAGO.id,
      title: "Bins (late)",
      startDate: null,
      endDate: null,
      startTz: null,
      endTz: null,
      updatedAt: T1,
    });
    await db.events.put(BINS_CHICAGO);
    await db.overrides.put(titled);
    const patch = { endsAt: iso("2026-11-14T06:00:00.000Z") };
    await enqueueUpdate(db, "event_overrides", titled.id, patch);
    const row = await db.overrides.get(titled.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([null, "2026-11-13"]);
    expect((await ops(db))[0]?.patch).toStrictEqual(patch);
  });

  it("through setOverride, the action a month-view move of one occurrence uses (an update inside its own transaction): the cached override is dated 2026-11-13", async () => {
    await db.events.put(BINS_CHICAGO);
    await db.overrides.put(MOVED_TO_12);
    const actions = createOutboxOverrideActions(
      db,
      { run: vi.fn() },
      () => false,
    );
    await actions.setOverride(BINS_CHICAGO.id, "2026-11-11", {
      startsAt: iso("2026-11-13T06:00:00.000Z"),
      endsAt: iso("2026-11-14T06:00:00.000Z"),
    });
    const row = await db.overrides.get(MOVED_TO_12.id);
    expect([row?.startDate, row?.endDate]).toStrictEqual([
      "2026-11-13",
      "2026-11-13",
    ]);
    expect((await ops(db)).map((o) => o.patch)).toStrictEqual([
      {
        startsAt: iso("2026-11-13T06:00:00.000Z"),
        endsAt: iso("2026-11-14T06:00:00.000Z"),
      },
    ]);
  });
});
