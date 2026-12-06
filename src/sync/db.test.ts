import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import type { ListResult } from "../data/result";
import type { Event, EventOverride, Kind, Reminder } from "../data/rows";
import {
  at,
  byId,
  countingFactory,
  ev,
  freshDb,
  freshName,
  kind,
  override,
  reminder,
  T1,
  T2,
  T3,
  T4,
  T5,
  type V1Cache,
  v1Cache,
} from "../test/cache-fixtures";
import {
  CalendarDb,
  type CalendarDbEnv,
  DB_NAME,
  db,
  type OutboxOp,
} from "./db";
import { EPOCH, hydrate, type SyncRepos } from "./hydrate";

const STAMP_A = "2026-10-14T09:15:02.123456+00:00";

// CAL-014 Contract, Block 1. The cache's schema, version 1: one table per
// synced row type, the reminders table CAL-026 fills, the outbox CAL-015
// fills, and a key-value meta table for the high-water marks. Rows are the
// domain objects of rows.ts - Date fields stay Dates (structured clone), the
// server's stamps stay its exact strings.

const opened: CalendarDb[] = [];
function track(d: CalendarDb): CalendarDb {
  opened.push(d);
  return d;
}

afterEach(() => {
  for (const d of opened.splice(0)) d.close();
});

/** Each table's primary key and secondary indexes, as Dexie parsed them. */
function schemaOf(d: CalendarDb) {
  return Object.fromEntries(
    d.tables.map((t) => [
      t.name,
      {
        primKey: t.schema.primKey.keyPath,
        auto: t.schema.primKey.auto,
        indexes: t.schema.indexes.map((i) => i.keyPath).sort(),
      },
    ]),
  );
}

describe("the app's database (Block 1)", () => {
  it('is named "clean-calendar", and importing it opens nothing', () => {
    expect(DB_NAME).toBe("clean-calendar");
    expect(db).toBeInstanceOf(CalendarDb);
    expect(db.name).toBe("clean-calendar");
    expect(db.isOpen()).toBe(false);
  });

  it("constructing a CalendarDb does not open it; the first query does", async () => {
    const { factory, opens } = countingFactory();
    const d = track(
      new CalendarDb("cal-014-lazy", { indexedDB: factory, IDBKeyRange }),
    );
    // Dexie opens on a later tick; give an eager open the time to show.
    await new Promise((done) => setTimeout(done, 30));
    expect(d.isOpen()).toBe(false);
    expect(opens()).toBe(0);
    await d.kinds.count();
    expect(d.isOpen()).toBe(true);
    expect(opens()).toBeGreaterThan(0);
  });
});

describe("the schema, version 2 (Block 1; CAL-119 Block 5)", () => {
  it("has exactly the six tables, each with its primary key and indexes", () => {
    const d = track(freshDb());
    expect(d.verno).toBe(2);
    expect(schemaOf(d)).toStrictEqual({
      kinds: { primKey: "id", auto: false, indexes: ["updatedAt"] },
      events: {
        primKey: "id",
        auto: false,
        indexes: ["endsAt", "startDate", "startsAt", "updatedAt"],
      },
      overrides: {
        primKey: "id",
        auto: false,
        indexes: ["eventId", "updatedAt"],
      },
      reminders: { primKey: "id", auto: false, indexes: ["eventId"] },
      outbox: { primKey: "seq", auto: true, indexes: [] },
      meta: { primKey: "key", auto: false, indexes: [] },
    });
  });

  it("exposes each table as a property of the same name", () => {
    const d = track(freshDb());
    expect(d.kinds.name).toBe("kinds");
    expect(d.events.name).toBe("events");
    expect(d.overrides.name).toBe("overrides");
    expect(d.reminders.name).toBe("reminders");
    expect(d.outbox.name).toBe("outbox");
    expect(d.meta.name).toBe("meta");
  });
});

describe("rows are stored as domain objects (Block 1)", () => {
  it("an event's startsAt and endsAt come back as Dates at the same instant, every other field byte for byte", async () => {
    const d = track(freshDb());
    const row = ev(1, at(10, 14, 9, 30), at(10, 14, 10, 45), {
      title: "Dentist",
      location: "Main St",
      notes: "bring card",
      recurrence: {
        freq: "weekly",
        until: "2026-12-31",
        tz: "America/Chicago",
      },
      updatedAt: "2026-10-14T09:15:02.123456+00:00",
      deletedAt: "2026-10-14T09:15:02.123456+00:00",
    });
    await d.events.put(row);
    const back = await d.events.get(row.id);
    expect(back?.startsAt).toBeInstanceOf(Date);
    expect(back?.endsAt).toBeInstanceOf(Date);
    expect(back).toStrictEqual(row);
  });

  it("an override's Date and null instants both survive", async () => {
    const d = track(freshDb());
    const moved = override(1, "2026-10-14", {
      startsAt: at(10, 14, 11),
      endsAt: at(10, 14, 12),
      allDay: false,
    });
    const cancelled = override(2, "2026-10-21", { cancelled: true });
    await d.overrides.bulkPut([moved, cancelled]);
    const back = await d.overrides.get(moved.id);
    expect(back?.startsAt).toBeInstanceOf(Date);
    expect(back).toStrictEqual(moved);
    expect(await d.overrides.get(cancelled.id)).toStrictEqual(cancelled);
  });

  it("a kind, live or soft-deleted, round-trips exactly", async () => {
    const d = track(freshDb());
    const live = kind(1);
    const gone = kind(2, { deletedAt: "2026-10-14T09:15:02.123456+00:00" });
    await d.kinds.bulkPut([live, gone]);
    expect(await d.kinds.get(live.id)).toStrictEqual(live);
    expect(await d.kinds.get(gone.id)).toStrictEqual(gone);
  });

  it("the outbox numbers its operations 1, 2, … in the order they were added", async () => {
    const d = track(freshDb());
    const op = (id: string): OutboxOp => ({
      op: "update",
      table: "events",
      id,
      patch: { title: "x" },
      baseUpdatedAt: STAMP_A,
      clientTs: "2026-10-14T09:00:00.000Z",
      status: "queued",
    });
    await d.outbox.add(op("a"));
    await d.outbox.add(op("b"));
    const rows = await d.outbox.toArray();
    expect(rows.map((r) => [r.seq, r.id])).toStrictEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("meta holds string values by key", async () => {
    const d = track(freshDb());
    await d.meta.put({ key: "mark:kinds", value: STAMP_A });
    expect(await d.meta.get("mark:kinds")).toStrictEqual({
      key: "mark:kinds",
      value: STAMP_A,
    });
  });

  it("a reminder row is stored by id and found by its eventId", async () => {
    const d = track(freshDb());
    const r = {
      id: "30000000-0000-4000-8000-000000000001",
      eventId: ev(1, at(10, 1), at(10, 1, 1)).id,
      minutesBefore: 15,
      sentAt: null,
      occurrenceDate: null,
      // CAL-026 Block 2: db.reminders holds rows.ts's Reminder.
      deletedAt: null,
      createdAt: STAMP_A,
      updatedAt: STAMP_A,
    };
    await d.reminders.put(r);
    expect(
      await d.reminders.where("eventId").equals(r.eventId).toArray(),
    ).toStrictEqual([r]);
  });
});

// CAL-015 Contract, Block 1: the outbox record filled in - `baseUpdatedAt`
// (AC-1's name), a status, the error a 4xx left, and a restore op. No schema
// change: the record is stored whole under `++seq`.
describe("the outbox record (CAL-015 Block 1)", () => {
  it("a failed restore op with its error round-trips exactly, numbered after a queued insert", async () => {
    const d = track(freshDb());
    const insert: OutboxOp = {
      op: "insert",
      table: "kinds",
      id: "a",
      patch: { name: "Climbing" },
      baseUpdatedAt: null,
      clientTs: "2026-10-21T09:00:00.000Z",
      status: "queued",
    };
    const restore: OutboxOp = {
      op: "restore",
      table: "events",
      id: "b",
      patch: null,
      baseUpdatedAt: STAMP_A,
      clientTs: "2026-10-21T09:00:01.000Z",
      status: "failed",
      error: { code: "22P02", message: "invalid input", http: 400 },
    };
    await d.outbox.add(insert);
    await d.outbox.add(restore);
    expect(await d.outbox.toArray()).toStrictEqual([
      { ...insert, seq: 1 },
      { ...restore, seq: 2 },
    ]);
    expect(d.verno).toBe(2);
  });
});

// --- CAL-119: the cache, version 2 ------------------------------------------------
//
// Contract, Block 5. Each case fills a VERSION 1 cache (plain Dexie, the v1
// schema as a literal: cache-fixtures' `v1Cache`), closes it, and opens the
// same name and factory with the version 2 CalendarDb, whose upgrade runs in
// Dexie's version-change transaction. The device zone is injected as
// Asia/Tokyo, so no expectation depends on the host's zone.
//
// SETTLED - the dates are read out of Block 4's table (13 hours; Auckland
// is the negative control: 12 hours gives 2026-01-14), the zone order is the
// series zone, else the device zone, else null, and which stores and marks
// an upgrade clears or keeps is owner decisions 1 and 2.

const TOKYO = "Asia/Tokyo";
const LONDON = { freq: "weekly" as const, until: null, tz: "Europe/London" };
const PHOBOS = { freq: "daily" as const, until: null, tz: "Mars/Phobos" };
const CLIENT_TS = "2026-10-21T09:00:00.000Z";

const AUCKLAND = {
  startsAt: new Date("2026-01-14T11:00:00Z"),
  endsAt: new Date("2026-01-15T11:00:00Z"),
};
const HONOLULU = {
  startsAt: new Date("2026-03-10T10:00:00Z"),
  endsAt: new Date("2026-03-13T10:00:00Z"),
};
const CHICAGO = {
  startsAt: new Date("2026-03-08T06:00:00Z"),
  endsAt: new Date("2026-03-09T05:00:00Z"),
};
const MALFORMED = {
  startsAt: new Date("2026-07-04T05:00:00Z"),
  endsAt: new Date("2026-07-04T06:00:00Z"),
};
const TIMED = {
  startsAt: new Date("2026-03-15T15:00:00Z"),
  endsAt: new Date("2026-03-15T16:30:00Z"),
};

/** Fills a version 1 cache and closes it, so the next open is the upgrade. */
async function seedV1(
  factory: IDBFactory,
  name: string,
  fill: (v1: V1Cache) => Promise<unknown>,
): Promise<void> {
  const v1 = v1Cache(name, factory);
  await v1.open();
  expect(v1.verno).toBe(1);
  await fill(v1);
  v1.close();
}

function openV2(
  factory: IDBFactory,
  name: string,
  env: CalendarDbEnv = { deviceZone: () => TOKYO },
): CalendarDb {
  return track(new CalendarDb(name, { indexedDB: factory, IDBKeyRange }, env));
}

function ok<T>(rows: T[]): ListResult<T> {
  return { status: "ok", rows };
}

/** Fake repositories: each answers with the rows given, by default none. */
function fakeRepos(answer: {
  events?: Event[];
  overrides?: EventOverride[];
}): SyncRepos & {
  kinds: { listSince: Mock<(since: string) => Promise<ListResult<Kind>>> };
  events: { listSince: Mock<(since: string) => Promise<ListResult<Event>>> };
  overrides: {
    listSince: Mock<(since: string) => Promise<ListResult<EventOverride>>>;
  };
  reminders: {
    listSince: Mock<(since: string) => Promise<ListResult<Reminder>>>;
  };
} {
  return {
    kinds: { listSince: vi.fn(async () => ok<Kind>([])) },
    events: { listSince: vi.fn(async () => ok(answer.events ?? [])) },
    overrides: { listSince: vi.fn(async () => ok(answer.overrides ?? [])) },
    reminders: { listSince: vi.fn(async () => ok<Reminder>([])) },
  };
}

const MARKS = [
  { key: "mark:kinds", value: T1 },
  { key: "mark:events", value: T2 },
  { key: "mark:overrides", value: T3 },
  { key: "mark:reminders", value: T4 },
];

// The v1 cache of AC-2, AC-3 and AC-5: all-day events saved as local
// midnight in three zones plus the malformed row, timed events, overrides,
// a kind, a reminder, four marks and a pending outbox.
const e1Auckland = ev(1, AUCKLAND.startsAt, AUCKLAND.endsAt, { allDay: true });
const e2Honolulu = ev(2, HONOLULU.startsAt, HONOLULU.endsAt, {
  allDay: true,
  recurrence: LONDON,
});
const e3Chicago = ev(3, CHICAGO.startsAt, CHICAGO.endsAt, {
  allDay: true,
  recurrence: PHOBOS,
});
const e4Malformed = ev(4, MALFORMED.startsAt, MALFORMED.endsAt, {
  allDay: true,
});
const e5Timed = ev(5, TIMED.startsAt, TIMED.endsAt);
const e6TimedSeriesDeleted = ev(6, TIMED.startsAt, TIMED.endsAt, {
  recurrence: LONDON,
  deletedAt: T5,
});
const V1_EVENTS = [
  e1Auckland,
  e2Honolulu,
  e3Chicago,
  e4Malformed,
  e5Timed,
  e6TimedSeriesDeleted,
];

const o1Moved = override(1, "2026-03-17", {
  eventId: e2Honolulu.id,
  startsAt: HONOLULU.startsAt,
  endsAt: HONOLULU.endsAt,
});
const o2Cancelled = override(2, "2026-03-24", {
  eventId: e2Honolulu.id,
  cancelled: true,
});
const o3Timed = override(3, "2026-03-22", {
  eventId: e6TimedSeriesDeleted.id,
  startsAt: TIMED.startsAt,
  endsAt: TIMED.endsAt,
});
const V1_OVERRIDES = [o1Moved, o2Cancelled, o3Timed];

const NEW_EVENT_ID = "10000000-0000-4000-8000-000000000099";
const allDayCreate = {
  title: "Trip",
  kindId: kind(1).id,
  startsAt: AUCKLAND.startsAt,
  endsAt: AUCKLAND.endsAt,
  allDay: true,
  location: null,
  notes: null,
  recurrence: null,
  origin: "manual" as const,
  captureJobId: null,
};
const V1_OUTBOX: OutboxOp[] = [
  {
    op: "insert",
    table: "events",
    id: NEW_EVENT_ID,
    patch: allDayCreate,
    baseUpdatedAt: null,
    clientTs: CLIENT_TS,
    status: "queued",
  },
  {
    op: "update",
    table: "events",
    id: e2Honolulu.id,
    patch: { startsAt: CHICAGO.startsAt, endsAt: CHICAGO.endsAt },
    baseUpdatedAt: STAMP_A,
    clientTs: CLIENT_TS,
    status: "queued",
  },
  {
    op: "update",
    table: "events",
    id: e5Timed.id,
    patch: { title: "Renamed" },
    baseUpdatedAt: STAMP_A,
    clientTs: CLIENT_TS,
    status: "failed",
    error: { code: "PGRST116", message: "conflict", http: 409 },
  },
  {
    op: "delete",
    table: "events",
    id: e4Malformed.id,
    patch: null,
    baseUpdatedAt: STAMP_A,
    clientTs: CLIENT_TS,
    status: "queued",
  },
];

/** The outbox after the upgrade: same seqs, same order, dates on two patches. */
const UPGRADED_OUTBOX: OutboxOp[] = [
  {
    ...V1_OUTBOX[0],
    seq: 1,
    patch: { ...allDayCreate, startDate: "2026-01-15", endDate: "2026-01-15" },
  } as OutboxOp,
  {
    ...V1_OUTBOX[1],
    seq: 2,
    patch: {
      startsAt: CHICAGO.startsAt,
      endsAt: CHICAGO.endsAt,
      startDate: "2026-03-08",
      endDate: "2026-03-08",
    },
  } as OutboxOp,
  { ...V1_OUTBOX[2], seq: 3 } as OutboxOp,
  { ...V1_OUTBOX[3], seq: 4 } as OutboxOp,
];

async function seedFullV1(factory: IDBFactory, name: string) {
  await seedV1(factory, name, async (v1) => {
    await v1.kinds.put(kind(1));
    await v1.reminders.put(reminder(1));
    await v1.events.bulkPut(V1_EVENTS);
    await v1.overrides.bulkPut(V1_OVERRIDES);
    for (const op of V1_OUTBOX) await v1.outbox.add(op);
    await v1.meta.bulkPut(MARKS);
  });
}

describe("opening a version 1 cache upgrades every event to dates and zones (CAL-119 AC-2)", () => {
  it("each all-day event has Block 4's dates, each event has its series zone else the device zone, and none is lost", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);

    expect(byId(await d.events.toArray())).toStrictEqual(
      byId([
        {
          ...e1Auckland,
          startDate: "2026-01-15",
          endDate: "2026-01-15",
          startTz: TOKYO,
          endTz: TOKYO,
        },
        {
          ...e2Honolulu,
          startDate: "2026-03-10",
          endDate: "2026-03-12",
          startTz: "Europe/London",
          endTz: "Europe/London",
        },
        {
          ...e3Chicago,
          startDate: "2026-03-08",
          endDate: "2026-03-08",
          startTz: TOKYO,
          endTz: TOKYO,
        },
        {
          ...e4Malformed,
          startDate: "2026-07-04",
          endDate: "2026-07-04",
          startTz: TOKYO,
          endTz: TOKYO,
        },
        {
          ...e5Timed,
          startDate: null,
          endDate: null,
          startTz: TOKYO,
          endTz: TOKYO,
        },
        {
          ...e6TimedSeriesDeleted,
          startDate: null,
          endDate: null,
          startTz: "Europe/London",
          endTz: "Europe/London",
        },
      ]),
    );
    expect(d.verno).toBe(2);
  });

  it("Auckland's all-day event is on the 15th, not the 14th a 12-hour shift would give", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedV1(factory, name, (v1) => v1.events.put(e1Auckland));
    const d = openV2(factory, name);
    const got = await d.events.get(e1Auckland.id);
    expect([got?.startDate, got?.endDate]).toStrictEqual([
      "2026-01-15",
      "2026-01-15",
    ]);
  });

  it("each override gets the dates of its own instants and its series' zone; a cancellation gets four nulls", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);

    expect(byId(await d.overrides.toArray())).toStrictEqual(
      byId([
        {
          ...o1Moved,
          startDate: "2026-03-10",
          endDate: "2026-03-12",
          startTz: "Europe/London",
          endTz: "Europe/London",
        },
        {
          ...o2Cancelled,
          startDate: null,
          endDate: null,
          startTz: null,
          endTz: null,
        },
        {
          ...o3Timed,
          startDate: null,
          endDate: null,
          startTz: "Europe/London",
          endTz: "Europe/London",
        },
      ]),
    );
  });

  it("kinds and reminders are left exactly as they were", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    expect(await d.kinds.toArray()).toStrictEqual([kind(1)]);
    expect(await d.reminders.toArray()).toStrictEqual([reminder(1)]);
  });

  it("the device zone is asked once, when the upgrade runs - not at construction, not on a fresh version 2 open", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedV1(factory, name, (v1) => v1.events.put(e5Timed));
    const zone = vi.fn(() => TOKYO);
    const d = openV2(factory, name, { deviceZone: zone });
    expect(zone).not.toHaveBeenCalled();
    await d.open();
    expect(zone).toHaveBeenCalledTimes(1);

    const fresh = vi.fn(() => TOKYO);
    const f = openV2(new IDBFactory(), freshName(), { deviceZone: fresh });
    await f.open();
    expect(f.verno).toBe(2);
    expect(fresh).not.toHaveBeenCalled();
  });

  it("a device zone that throws counts as null: events with no series zone get null zones, and the open succeeds", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedV1(factory, name, (v1) =>
      v1.events.bulkPut([e1Auckland, e2Honolulu]),
    );
    const d = openV2(factory, name, {
      deviceZone: () => {
        throw new Error("no zone");
      },
    });
    await expect(d.open()).resolves.toBe(d);
    expect(await d.events.get(e1Auckland.id)).toMatchObject({
      startDate: "2026-01-15",
      startTz: null,
      endTz: null,
    });
    expect(await d.events.get(e2Honolulu.id)).toMatchObject({
      startTz: "Europe/London",
      endTz: "Europe/London",
    });
  });

  it("with no env the upgrade uses the runtime's own zone", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedV1(factory, name, (v1) => v1.events.put(e5Timed));
    const d = track(new CalendarDb(name, { indexedDB: factory, IDBKeyRange }));
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(await d.events.get(e5Timed.id)).toMatchObject({
      startTz: zone,
      endTz: zone,
    });
  });
});

describe("opening a version 1 cache upgrades the pending outbox (CAL-119 AC-3)", () => {
  it("a pending all-day create and a patch that moves an all-day event are still queued, in order, each with the dates of its instants", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    expect(await d.outbox.toArray()).toStrictEqual(UPGRADED_OUTBOX);
  });

  it("nothing but the two date keys is added: no zone, no reordered key, the instants still Dates", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    const [create, move] = await d.outbox.toArray();
    expect(Object.keys(create?.patch as object)).toStrictEqual([
      ...Object.keys(allDayCreate),
      "startDate",
      "endDate",
    ]);
    expect(Object.keys(move?.patch as object)).toStrictEqual([
      "startsAt",
      "endsAt",
      "startDate",
      "endDate",
    ]);
    const movePatch = move?.patch as { startsAt?: unknown } | undefined;
    expect(movePatch?.startsAt).toBeInstanceOf(Date);
  });

  it("an op the rules cannot read is left exactly as it was, and the rest of the upgrade still happens", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    const unreadable: OutboxOp = {
      op: "insert",
      table: "events",
      id: NEW_EVENT_ID,
      patch: { ...allDayCreate, startsAt: "not a date" },
      baseUpdatedAt: null,
      clientTs: CLIENT_TS,
      status: "queued",
    };
    await seedV1(factory, name, async (v1) => {
      await v1.events.put(e2Honolulu);
      await v1.outbox.add(unreadable);
      await v1.outbox.add(V1_OUTBOX[1] as OutboxOp);
    });
    const d = openV2(factory, name);
    expect(await d.outbox.toArray()).toStrictEqual([
      { ...unreadable, seq: 1 },
      UPGRADED_OUTBOX[1],
    ]);
    expect(await d.events.get(e2Honolulu.id)).toMatchObject({
      startDate: "2026-03-10",
      endDate: "2026-03-12",
    });
  });
});

describe("a successful upgrade re-pulls events and overrides from the server (CAL-119 owner decision 1)", () => {
  it("deletes mark:events and mark:overrides, and keeps mark:kinds and mark:reminders as they were", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    expect(await d.events.count()).toBe(V1_EVENTS.length);
    expect(await d.meta.get("mark:events")).toBeUndefined();
    expect(await d.meta.get("mark:overrides")).toBeUndefined();
    expect(await d.meta.get("mark:kinds")).toStrictEqual(MARKS[0]);
    expect(await d.meta.get("mark:reminders")).toStrictEqual(MARKS[3]);
  });

  it("the next hydrate asks for events and overrides since EPOCH and the server's zones replace the upgrade's - except on a row with a pending op", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    await d.open();

    const server = (e: Event): Event => ({
      ...e,
      startDate: null,
      endDate: null,
      startTz: "America/Chicago",
      endTz: "America/Chicago",
      updatedAt: T5,
    });
    // e1 is non-repeating, so the upgrade gave it Asia/Tokyo; e5 has a
    // queued op (V1_OUTBOX[2]), so hydrate must not write it.
    const repos = fakeRepos({
      events: [
        {
          ...server(e1Auckland),
          startDate: "2026-01-15",
          endDate: "2026-01-15",
        },
        server(e5Timed),
      ],
    });
    await expect(hydrate(d, repos)).resolves.toStrictEqual({ status: "ok" });

    expect(repos.events.listSince).toHaveBeenCalledWith(EPOCH);
    expect(repos.overrides.listSince).toHaveBeenCalledWith(EPOCH);
    expect(repos.kinds.listSince).toHaveBeenCalledWith(T1);
    expect(repos.reminders.listSince).toHaveBeenCalledWith(T4);
    expect(await d.events.get(e1Auckland.id)).toMatchObject({
      startTz: "America/Chicago",
      endTz: "America/Chicago",
    });
    expect(await d.events.get(e5Timed.id)).toMatchObject({
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });
});

describe("an upgrade that throws part-way keeps the outbox and rebuilds the cache from the server (CAL-119 AC-4)", () => {
  // The fault is a row, not a hook: the second of three cached all-day
  // events has an invalid Date for startsAt, so the day rule throws on it.
  // The third is e2Honolulu, the row V1_OUTBOX[1] moves: with it cached, that
  // op is one step 2 upgrades (Block 4: an update whose cached row is missing
  // is returned unchanged), so the outbox assertion below also shows that
  // step 2 does not depend on step 3's outcome.
  const broken = ev(12, new Date(Number.NaN), HONOLULU.endsAt, {
    allDay: true,
  });
  const V1_FAULTY = [e1Auckland, broken, e2Honolulu];

  async function seedFaultyV1(factory: IDBFactory, name: string) {
    await seedV1(factory, name, async (v1) => {
      await v1.kinds.put(kind(1));
      await v1.reminders.put(reminder(1));
      await v1.events.bulkPut(V1_FAULTY);
      await v1.overrides.bulkPut([o1Moved, o2Cancelled]);
      for (const op of V1_OUTBOX) await v1.outbox.add(op);
      await v1.meta.bulkPut(MARKS);
    });
  }

  it("the faulty row really is in the version 1 cache, with an invalid Date", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFaultyV1(factory, name);
    const v1 = v1Cache(name, factory);
    const row = await v1.events.get(broken.id);
    v1.close();
    expect(row?.startsAt).toBeInstanceOf(Date);
    expect(Number.isNaN(row?.startsAt.getTime())).toBe(true);
  });

  it("the open still succeeds, at version 2", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFaultyV1(factory, name);
    const d = openV2(factory, name);
    await expect(d.open()).resolves.toBe(d);
    expect(d.verno).toBe(2);
  });

  it("the outbox still holds every op it held, in the same order, each upgraded or untouched by the op rules", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFaultyV1(factory, name);
    const d = openV2(factory, name);
    expect(await d.outbox.toArray()).toStrictEqual(UPGRADED_OUTBOX);
  });

  // CAL-119 R-1 (AM-1, owner decision 5): the recovery keeps every cached
  // event and override an outbox op names, exactly as version 1 held it, and
  // clears the rest. Here V1_OUTBOX[1] names e2Honolulu; no op names
  // e1Auckland, the broken row, or either override.
  it("the events and overrides no queued op names are cleared rather than left half-upgraded, the row an op names is kept as version 1 held it, and the two marks are gone", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFaultyV1(factory, name);
    const d = openV2(factory, name);
    expect(await d.events.toArray()).toStrictEqual([e2Honolulu]);
    expect(await d.overrides.toArray()).toStrictEqual([]);
    expect(await d.meta.get("mark:events")).toBeUndefined();
    expect(await d.meta.get("mark:overrides")).toBeUndefined();
  });

  // Diff review round 1, finding 1: offline, the owner edits one event twice
  // (both ops based on the same stamp) or creates an event and then edits it.
  // The drain takes each edit's "unchanged since" token from the cached row,
  // so that row has to survive a failed upgrade - else the second edit goes
  // with the first's stale token and is bounced as "edited elsewhere".
  describe("rows a queued op names survive a failed upgrade, so the drain still has their tokens", () => {
    // Every op here is one step 2 leaves as it is (no instant named, a timed
    // create), so the outbox after the open is exactly the seeded one.
    const created = ev(30, TIMED.startsAt, TIMED.endsAt);
    const twiceEdited = e3Chicago;
    const namedOverride = o1Moved;
    const queued = (
      op: OutboxOp["op"],
      table: OutboxOp["table"],
      id: string,
      patch: unknown,
      baseUpdatedAt: string | null,
    ): OutboxOp => ({
      op,
      table,
      id,
      patch,
      baseUpdatedAt,
      clientTs: CLIENT_TS,
      status: "queued",
    });
    const OUTBOX: OutboxOp[] = [
      queued("update", "events", twiceEdited.id, { title: "One" }, STAMP_A),
      queued("update", "events", twiceEdited.id, { title: "Two" }, STAMP_A),
      queued(
        "insert",
        "events",
        created.id,
        { ...allDayCreate, ...TIMED, allDay: false, title: "New" },
        null,
      ),
      queued("update", "events", created.id, { title: "Renamed" }, null),
      queued(
        "update",
        "event_overrides",
        namedOverride.id,
        { title: "Moved" },
        STAMP_A,
      ),
    ];

    async function seed(factory: IDBFactory, name: string) {
      await seedV1(factory, name, async (v1) => {
        await v1.events.bulkPut([e1Auckland, broken, twiceEdited, created]);
        await v1.overrides.bulkPut([namedOverride, o2Cancelled]);
        for (const o of OUTBOX) await v1.outbox.add(o);
        await v1.meta.bulkPut(MARKS);
      });
    }

    it("an event edited twice while offline is still cached, exactly as version 1 held it", async () => {
      const factory = new IDBFactory();
      const name = freshName();
      await seed(factory, name);
      const d = openV2(factory, name);
      expect(await d.events.get(twiceEdited.id)).toStrictEqual(twiceEdited);
    });

    it("an event created and then edited while offline is still cached, exactly as version 1 held it", async () => {
      const factory = new IDBFactory();
      const name = freshName();
      await seed(factory, name);
      const d = openV2(factory, name);
      expect(await d.events.get(created.id)).toStrictEqual(created);
    });

    it("an override a queued op names is still cached as version 1 held it; every unnamed event and override is gone", async () => {
      const factory = new IDBFactory();
      const name = freshName();
      await seed(factory, name);
      const d = openV2(factory, name);
      expect(byId(await d.events.toArray())).toStrictEqual(
        byId([twiceEdited, created]),
      );
      expect(await d.overrides.toArray()).toStrictEqual([namedOverride]);
    });

    it("the outbox is untouched and both marks are still deleted", async () => {
      const factory = new IDBFactory();
      const name = freshName();
      await seed(factory, name);
      const d = openV2(factory, name);
      expect(await d.outbox.toArray()).toStrictEqual(
        OUTBOX.map((o, i) => ({ ...o, seq: i + 1 })),
      );
      expect(await d.meta.get("mark:events")).toBeUndefined();
      expect(await d.meta.get("mark:overrides")).toBeUndefined();
      expect(await d.meta.get("mark:kinds")).toStrictEqual(MARKS[0]);
    });
  });

  it("kinds, reminders, mark:kinds and mark:reminders are left alone", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFaultyV1(factory, name);
    const d = openV2(factory, name);
    expect(await d.kinds.toArray()).toStrictEqual([kind(1)]);
    expect(await d.reminders.toArray()).toStrictEqual([reminder(1)]);
    expect(await d.meta.get("mark:kinds")).toStrictEqual(MARKS[0]);
    expect(await d.meta.get("mark:reminders")).toStrictEqual(MARKS[3]);
  });

  it("the next hydrate asks for events and overrides since EPOCH and fills both stores with the server's rows", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFaultyV1(factory, name);
    const d = openV2(factory, name);
    await d.open();

    const serverEvents: Event[] = [
      {
        ...e1Auckland,
        startDate: "2026-01-15",
        endDate: "2026-01-15",
        startTz: "America/Chicago",
        endTz: "America/Chicago",
        updatedAt: T5,
      },
      {
        ...e3Chicago,
        startDate: "2026-03-08",
        endDate: "2026-03-08",
        startTz: "America/Chicago",
        endTz: "America/Chicago",
        updatedAt: T5,
      },
    ];
    const serverOverrides: EventOverride[] = [
      {
        ...o2Cancelled,
        startDate: null,
        endDate: null,
        startTz: null,
        endTz: null,
        updatedAt: T5,
      },
    ];
    const repos = fakeRepos({
      events: serverEvents,
      overrides: serverOverrides,
    });
    await expect(hydrate(d, repos)).resolves.toStrictEqual({ status: "ok" });

    expect(repos.events.listSince).toHaveBeenCalledWith(EPOCH);
    expect(repos.overrides.listSince).toHaveBeenCalledWith(EPOCH);
    // e2Honolulu, named by the queued V1_OUTBOX[1], was kept by the recovery
    // (R-1) and is not written by hydrate while its op is pending.
    expect(byId(await d.events.toArray())).toStrictEqual(
      byId([...serverEvents, e2Honolulu]),
    );
    expect(await d.overrides.toArray()).toStrictEqual(serverOverrides);
  });
});

describe("all-day events are found through the startDate index (CAL-119 AC-5)", () => {
  it("after the upgrade, a March range on startDate returns the all-day events that start in March and no timed event", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    const keys = await d.events
      .where("startDate")
      .between("2026-03-01", "2026-03-31", true, true)
      .primaryKeys();
    expect([...keys].sort()).toStrictEqual(
      [e2Honolulu.id, e3Chicago.id].sort(),
    );
  });

  it("an exact startDate finds Auckland's event on the 15th, and nothing on the 14th", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    expect(
      await d.events.where("startDate").equals("2026-01-15").primaryKeys(),
    ).toStrictEqual([e1Auckland.id]);
    expect(await d.events.where("startDate").equals("2026-01-14").count()).toBe(
      0,
    );
  });

  it("only the all-day events are in the index: a timed event's null startDate is not indexed", async () => {
    const factory = new IDBFactory();
    const name = freshName();
    await seedFullV1(factory, name);
    const d = openV2(factory, name);
    const all = await d.events.orderBy("startDate").primaryKeys();
    expect(all).toStrictEqual([
      e1Auckland.id,
      e3Chicago.id,
      e2Honolulu.id,
      e4Malformed.id,
    ]);
  });

  it("on a fresh version 2 cache the index reads the stored startDate property", async () => {
    const d = track(freshDb());
    await d.events.bulkPut([
      { ...e1Auckland, startDate: "2026-01-15", endDate: "2026-01-15" },
      { ...e5Timed, startDate: null, endDate: null },
      e2Honolulu,
    ]);
    expect(
      await d.events
        .where("startDate")
        .aboveOrEqual("2026-01-01")
        .primaryKeys(),
    ).toStrictEqual([e1Auckland.id]);
  });
});
