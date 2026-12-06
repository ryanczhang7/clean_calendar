import { afterEach, describe, expect, it, vi } from "vitest";
import type { Event, EventOverride } from "../data/rows";
import { ev, override } from "../test/cache-fixtures";
import {
  allDayDates,
  DAY_SHIFT_MS,
  dayOf,
  deviceZone,
  upgradeEvent,
  upgradeOp,
  upgradeOverride,
  zoneFor,
} from "./cacheUpgrade";
import type { OutboxOp } from "./db";

// CAL-119 Contract, Block 4: the pure rules of the cache's version 2 upgrade.
//
// SETTLED - every expected date below is read out of Block 4's table, never
// derived here: an all-day v1 row holds the local midnight of the device that
// saved it, and the UTC date of that instant plus 13 hours is the device's
// date (architecture, "Data model changes"). The fixtures are UTC instants,
// so nothing depends on the host's zone.
//
// Negative controls (recorded in the story's handoff):
//   - Auckland: a 12-hour shift, or none, gives 2026-01-14 for both dates.
//   - Honolulu: a 14-hour shift gives 2026-03-11 for startDate.
//   - the malformed row: without "never before startDate" endDate is
//     2026-07-03.

const H = 3_600_000;

/** Block 4's table, row for row. */
const TABLE = [
  {
    zone: "Pacific/Auckland, UTC+13, one day",
    startsAt: new Date("2026-01-14T11:00:00Z"),
    endsAt: new Date("2026-01-15T11:00:00Z"),
    startDate: "2026-01-15",
    endDate: "2026-01-15",
  },
  {
    zone: "Pacific/Honolulu, UTC-10, three days",
    startsAt: new Date("2026-03-10T10:00:00Z"),
    endsAt: new Date("2026-03-13T10:00:00Z"),
    startDate: "2026-03-10",
    endDate: "2026-03-12",
  },
  {
    zone: "America/Chicago, across spring-forward",
    startsAt: new Date("2026-03-08T06:00:00Z"),
    endsAt: new Date("2026-03-09T05:00:00Z"),
    startDate: "2026-03-08",
    endDate: "2026-03-08",
  },
  {
    zone: "malformed, shorter than half a day",
    startsAt: new Date("2026-07-04T05:00:00Z"),
    endsAt: new Date("2026-07-04T06:00:00Z"),
    startDate: "2026-07-04",
    endDate: "2026-07-04",
  },
] as const;
const [AUCKLAND, HONOLULU, CHICAGO, MALFORMED] = TABLE;

const TOKYO = "Asia/Tokyo";
const STAMP = "2026-10-16T08:00:00.000001+00:00";

/** A timed instant pair in March, for the "timed gets two null dates" rows. */
const TIMED_START = new Date("2026-03-15T15:00:00Z");
const TIMED_END = new Date("2026-03-15T16:30:00Z");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the day rule: the UTC date of the instant plus 13 hours (Block 4)", () => {
  it("DAY_SHIFT_MS is thirteen hours", () => {
    expect(DAY_SHIFT_MS).toBe(13 * H);
  });

  it.each(TABLE)(
    "an all-day event saved as local midnight in $zone starts on $startDate",
    ({ startsAt, startDate }) => {
      expect(dayOf(startsAt)).toBe(startDate);
    },
  );

  it("Auckland's summer midnight is the 15th: a 12-hour shift, or none, would say the 14th", () => {
    expect(dayOf(new Date("2026-01-14T11:00:00Z"))).toBe("2026-01-15");
    expect(dayOf(new Date("2026-01-14T11:00:00Z"))).not.toBe("2026-01-14");
  });

  it("the day is a YYYY-MM-DD string", () => {
    expect(dayOf(HONOLULU.startsAt)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("an invalid Date throws a RangeError", () => {
    expect(() => dayOf(new Date(Number.NaN))).toThrow(RangeError);
  });

  it.each([
    ["a string", "2026-01-14T11:00:00Z"],
    ["a number", Date.parse("2026-01-14T11:00:00Z")],
    ["null", null],
    ["undefined", undefined],
  ])("%s instead of a Date throws", (_, value) => {
    expect(() => dayOf(value as unknown as Date)).toThrow();
  });

  it("the day does not depend on the device zone: it reads no Intl formatter", () => {
    const spy = vi.spyOn(Intl, "DateTimeFormat");
    expect(dayOf(AUCKLAND.startsAt)).toBe("2026-01-15");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("allDayDates: the exclusive v1 end becomes the inclusive last day (Block 4)", () => {
  it.each(TABLE)(
    "saved in $zone: $startDate to $endDate",
    ({ startsAt, endsAt, startDate, endDate }) => {
      expect(allDayDates(startsAt, endsAt)).toStrictEqual({
        startDate,
        endDate,
      });
    },
  );

  it("an end that lands on the start's day never gives an endDate before startDate", () => {
    const { startDate, endDate } = allDayDates(
      MALFORMED.startsAt,
      MALFORMED.endsAt,
    );
    expect(endDate >= startDate).toBe(true);
    expect(endDate).not.toBe("2026-07-03");
  });
});

describe("zoneFor: the series zone, else the device zone, else null (Block 4)", () => {
  it("a series zone the runtime knows wins over the device zone", () => {
    expect(zoneFor("Europe/London", TOKYO)).toBe("Europe/London");
  });

  it.each([
    ["no recurrence", undefined],
    ["a null zone", null],
    ["a zone the runtime does not know", "Mars/Phobos"],
    ["a bare offset", "+05:00"],
    ["an empty string", ""],
    ["a number", 42],
  ])("%s falls back to the device zone", (_, tz) => {
    expect(zoneFor(tz, TOKYO)).toBe(TOKYO);
  });

  it("no usable series zone and no device zone is null", () => {
    expect(zoneFor(undefined, null)).toBeNull();
    expect(zoneFor("Mars/Phobos", null)).toBeNull();
  });

  it("a usable series zone is kept even when the device zone is unknown", () => {
    expect(zoneFor("Europe/London", null)).toBe("Europe/London");
  });
});

describe("deviceZone: the runtime's zone when it is usable, else null, never a throw (Block 4)", () => {
  it("is the runtime's resolved zone", () => {
    expect(deviceZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("a zone the runtime reports but cannot use is null", () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(
      Intl.DateTimeFormat.prototype,
      "resolvedOptions",
    ).mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone: "Mars/Phobos" };
    });
    expect(deviceZone()).toBeNull();
  });

  it("a runtime whose formatter throws gives null, not an exception", () => {
    vi.spyOn(
      Intl.DateTimeFormat.prototype,
      "resolvedOptions",
    ).mockImplementation(() => {
      throw new Error("no Intl here");
    });
    expect(deviceZone()).toBeNull();
  });
});

describe("upgradeEvent: every cached event gets dates and zones (Block 4, AC-2)", () => {
  it.each(TABLE)(
    "an all-day event saved in $zone gets $startDate to $endDate and the device zone",
    ({ startsAt, endsAt, startDate, endDate }) => {
      const row = ev(1, startsAt, endsAt, { allDay: true });
      expect(upgradeEvent(row, TOKYO)).toStrictEqual({
        ...ev(1, startsAt, endsAt, { allDay: true }),
        startDate,
        endDate,
        startTz: TOKYO,
        endTz: TOKYO,
      });
    },
  );

  it("a timed event gets the device zone and two null dates", () => {
    const row = ev(2, TIMED_START, TIMED_END);
    expect(upgradeEvent(row, TOKYO)).toStrictEqual({
      ...ev(2, TIMED_START, TIMED_END),
      startDate: null,
      endDate: null,
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });

  it("a series takes its recurrence.tz for both zones, timed or all-day", () => {
    const recurrence = {
      freq: "weekly" as const,
      until: null,
      tz: "Europe/London",
    };
    const timed = upgradeEvent(
      ev(3, TIMED_START, TIMED_END, { recurrence }),
      TOKYO,
    );
    expect([timed.startTz, timed.endTz]).toStrictEqual([
      "Europe/London",
      "Europe/London",
    ]);
    const allDay = upgradeEvent(
      ev(4, HONOLULU.startsAt, HONOLULU.endsAt, { allDay: true, recurrence }),
      TOKYO,
    );
    expect(allDay).toMatchObject({
      startDate: "2026-03-10",
      endDate: "2026-03-12",
      startTz: "Europe/London",
      endTz: "Europe/London",
    });
  });

  it("a series whose recurrence.tz the runtime cannot use takes the device zone", () => {
    const row = ev(5, TIMED_START, TIMED_END, {
      recurrence: { freq: "daily", until: null, tz: "Mars/Phobos" },
    });
    const out = upgradeEvent(row, TOKYO);
    expect([out.startTz, out.endTz]).toStrictEqual([TOKYO, TOKYO]);
  });

  it("no usable series zone and an unknown device zone gives null zones, with the four keys still present", () => {
    const out = upgradeEvent(ev(6, TIMED_START, TIMED_END), null);
    expect(out).toStrictEqual({
      ...ev(6, TIMED_START, TIMED_END),
      startDate: null,
      endDate: null,
      startTz: null,
      endTz: null,
    });
  });

  it("a soft-deleted all-day event is upgraded like a live one", () => {
    const row = ev(7, AUCKLAND.startsAt, AUCKLAND.endsAt, {
      allDay: true,
      deletedAt: STAMP,
    });
    expect(upgradeEvent(row, TOKYO)).toMatchObject({
      deletedAt: STAMP,
      startDate: "2026-01-15",
      endDate: "2026-01-15",
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });

  it("every other field is carried untouched, the instants still Dates at the same instant", () => {
    const row = ev(8, CHICAGO.startsAt, CHICAGO.endsAt, {
      allDay: true,
      title: "Spring forward",
      location: "Chicago",
      notes: "n",
      origin: "capture",
      captureJobId: "job",
    });
    const before = structuredClone(row);
    const out = upgradeEvent(row, TOKYO);
    expect(out.startsAt).toBeInstanceOf(Date);
    expect(out.startsAt.getTime()).toBe(CHICAGO.startsAt.getTime());
    expect(out.endsAt.getTime()).toBe(CHICAGO.endsAt.getTime());
    expect(out).toStrictEqual({
      ...before,
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });

  it("an all-day event whose startsAt is not a valid Date throws rather than inventing a day", () => {
    const row = ev(9, new Date(Number.NaN), AUCKLAND.endsAt, { allDay: true });
    expect(() => upgradeEvent(row, TOKYO)).toThrow();
  });
});

describe("upgradeOverride: the override backfill, with the device zone for the home zone (Block 4)", () => {
  const SERIES = {
    freq: "weekly" as const,
    until: null,
    tz: "Europe/London",
  };
  const allDayParent = ev(1, HONOLULU.startsAt, HONOLULU.endsAt, {
    allDay: true,
    recurrence: SERIES,
  });
  const timedParent = ev(1, TIMED_START, TIMED_END, { recurrence: SERIES });

  it("an override that moves an all-day series' occurrence gets its dates by the day rule and the series zone", () => {
    const row = override(1, "2026-01-14", {
      startsAt: AUCKLAND.startsAt,
      endsAt: AUCKLAND.endsAt,
    });
    expect(upgradeOverride(row, allDayParent, TOKYO)).toStrictEqual({
      ...override(1, "2026-01-14", {
        startsAt: AUCKLAND.startsAt,
        endsAt: AUCKLAND.endsAt,
      }),
      startDate: "2026-01-15",
      endDate: "2026-01-15",
      startTz: "Europe/London",
      endTz: "Europe/London",
    });
  });

  it("a cancellation (no instants) gets four nulls, even on an all-day series", () => {
    const row = override(2, "2026-03-17", { cancelled: true });
    expect(upgradeOverride(row, allDayParent, TOKYO)).toStrictEqual({
      ...override(2, "2026-03-17", { cancelled: true }),
      startDate: null,
      endDate: null,
      startTz: null,
      endTz: null,
    });
  });

  it("an override of a timed series gets the series zone and two null dates", () => {
    const row = override(3, "2026-03-15", {
      startsAt: TIMED_START,
      endsAt: TIMED_END,
    });
    expect(upgradeOverride(row, timedParent, TOKYO)).toMatchObject({
      startDate: null,
      endDate: null,
      startTz: "Europe/London",
      endTz: "Europe/London",
    });
  });

  it("the override's own allDay wins over its parent's", () => {
    const row = override(4, "2026-03-08", {
      startsAt: CHICAGO.startsAt,
      endsAt: CHICAGO.endsAt,
      allDay: true,
    });
    expect(upgradeOverride(row, timedParent, TOKYO)).toMatchObject({
      startDate: "2026-03-08",
      endDate: "2026-03-08",
    });
    const timed = override(5, "2026-03-10", {
      startsAt: HONOLULU.startsAt,
      endsAt: HONOLULU.endsAt,
      allDay: false,
    });
    expect(upgradeOverride(timed, allDayParent, TOKYO)).toMatchObject({
      startDate: null,
      endDate: null,
    });
  });

  it("an override with only one instant gets a date and a zone for that side, and null for the other date", () => {
    const row = override(6, "2026-03-10", { startsAt: HONOLULU.startsAt });
    expect(upgradeOverride(row, allDayParent, TOKYO)).toMatchObject({
      startDate: "2026-03-10",
      endDate: null,
      startTz: "Europe/London",
      endTz: "Europe/London",
    });
    const endOnly = override(7, "2026-03-10", { endsAt: HONOLULU.endsAt });
    expect(upgradeOverride(endOnly, allDayParent, TOKYO)).toMatchObject({
      startDate: null,
      endDate: "2026-03-12",
    });
  });

  it("an all-day override's end never falls before its start", () => {
    const row = override(8, "2026-07-04", {
      startsAt: MALFORMED.startsAt,
      endsAt: MALFORMED.endsAt,
      allDay: true,
    });
    expect(upgradeOverride(row, undefined, TOKYO)).toMatchObject({
      startDate: "2026-07-04",
      endDate: "2026-07-04",
    });
  });

  it("a missing parent counts as not all-day with no series zone: the device zone, no dates", () => {
    const row = override(9, "2026-03-10", {
      startsAt: HONOLULU.startsAt,
      endsAt: HONOLULU.endsAt,
    });
    expect(upgradeOverride(row, undefined, TOKYO)).toMatchObject({
      startDate: null,
      endDate: null,
      startTz: TOKYO,
      endTz: TOKYO,
    });
    expect(upgradeOverride(row, undefined, null)).toMatchObject({
      startTz: null,
      endTz: null,
    });
  });
});

// --- outbox ops -----------------------------------------------------------------

const CLIENT_TS = "2026-10-21T09:00:00.000Z";

function op(extra: Partial<OutboxOp>): OutboxOp {
  return {
    seq: 1,
    op: "update",
    table: "events",
    id: ev(1, AUCKLAND.startsAt, AUCKLAND.endsAt).id,
    patch: {},
    baseUpdatedAt: STAMP,
    clientTs: CLIENT_TS,
    status: "queued",
    ...extra,
  };
}

/** Everything but the patch's date keys, in key order: what must not change. */
function shapeWithoutDates(o: OutboxOp) {
  const patch = o.patch as Record<string, unknown>;
  return {
    opKeys: Object.keys(o),
    patchKeys: Object.keys(patch).filter(
      (k) => k !== "startDate" && k !== "endDate",
    ),
  };
}

const NO_EVENTS: ReadonlyMap<string, Event> = new Map();
const NO_OVERRIDES: ReadonlyMap<string, EventOverride> = new Map();

describe("upgradeOp: a queued op gains the dates of its instants and nothing else (Block 4, AC-3)", () => {
  const allDayInsertPatch = {
    title: "Trip",
    kindId: "k",
    startsAt: AUCKLAND.startsAt,
    endsAt: AUCKLAND.endsAt,
    allDay: true,
    location: null,
    notes: null,
    recurrence: null,
    origin: "manual" as const,
    captureJobId: null,
  };

  it("a pending create of an all-day event gains startDate and endDate by the day rule, under the same seq", () => {
    const input = op({
      seq: 7,
      op: "insert",
      baseUpdatedAt: null,
      patch: { ...allDayInsertPatch },
    });
    const expected = structuredClone(input);
    const out = upgradeOp(input, NO_EVENTS, NO_OVERRIDES);
    expect(out).toStrictEqual({
      ...expected,
      patch: {
        ...allDayInsertPatch,
        startDate: "2026-01-15",
        endDate: "2026-01-15",
      },
    });
    expect(shapeWithoutDates(out)).toStrictEqual(shapeWithoutDates(expected));
  });

  it("the upgraded patch's instants are still Dates", () => {
    const out = upgradeOp(
      op({ op: "insert", patch: { ...allDayInsertPatch } }),
      NO_EVENTS,
      NO_OVERRIDES,
    );
    const patch = out.patch as { startsAt: unknown; endsAt: unknown };
    expect(patch.startsAt).toBeInstanceOf(Date);
    expect(patch.endsAt).toBeInstanceOf(Date);
  });

  it("an op never gains a zone (owner decision 4)", () => {
    const out = upgradeOp(
      op({ op: "insert", patch: { ...allDayInsertPatch } }),
      NO_EVENTS,
      NO_OVERRIDES,
    );
    expect(Object.keys(out.patch as object)).not.toContain("startTz");
    expect(Object.keys(out.patch as object)).not.toContain("endTz");
  });

  it("a pending create of a timed event is returned unchanged", () => {
    const input = op({
      op: "insert",
      patch: {
        ...allDayInsertPatch,
        allDay: false,
        startsAt: TIMED_START,
        endsAt: TIMED_END,
      },
    });
    const expected = structuredClone(input);
    expect(upgradeOp(input, NO_EVENTS, NO_OVERRIDES)).toStrictEqual(expected);
  });

  describe("an update to a cached event", () => {
    const cachedAllDay = ev(2, HONOLULU.startsAt, HONOLULU.endsAt, {
      allDay: true,
    });
    const cachedTimed = ev(3, MALFORMED.startsAt, MALFORMED.endsAt);
    const events: ReadonlyMap<string, Event> = new Map([
      [cachedAllDay.id, cachedAllDay],
      [cachedTimed.id, cachedTimed],
    ]);

    it("a patch that moves an all-day event gains both dates of its new instants", () => {
      const input = op({
        seq: 3,
        id: cachedAllDay.id,
        patch: { startsAt: CHICAGO.startsAt, endsAt: CHICAGO.endsAt },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual({
        ...expected,
        patch: {
          startsAt: CHICAGO.startsAt,
          endsAt: CHICAGO.endsAt,
          startDate: "2026-03-08",
          endDate: "2026-03-08",
        },
      });
    });

    // CAL-119 R-2 (owner decision 6): a one-sided patch gains no date at all.
    // Reading the unnamed side from the cache would read the LATER queued
    // state, and the server's trigger stores a named date as written; left
    // without dates, the trigger derives both from the instants it holds.
    it.each([
      ["startsAt", { startsAt: CHICAGO.startsAt }],
      ["endsAt", { endsAt: CHICAGO.endsAt }],
    ])(
      "a patch naming only %s is returned unchanged: no date is read from the cached row",
      (_, patch) => {
        const input = op({ id: cachedAllDay.id, patch });
        const expected = structuredClone(input);
        expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
      },
    );

    it("a patch naming allDay and only startsAt still gains both dates, the end read from the cached row", () => {
      const out = upgradeOp(
        op({
          id: cachedAllDay.id,
          patch: { allDay: true, startsAt: CHICAGO.startsAt },
        }),
        events,
        NO_OVERRIDES,
      );
      expect(out.patch).toStrictEqual({
        allDay: true,
        startsAt: CHICAGO.startsAt,
        startDate: "2026-03-08",
        endDate: "2026-03-12",
      });
    });

    it("a patch that makes a timed event all-day gains both dates, the end never before the start", () => {
      const out = upgradeOp(
        op({ id: cachedTimed.id, patch: { allDay: true } }),
        events,
        NO_OVERRIDES,
      );
      expect(out.patch).toStrictEqual({
        allDay: true,
        startDate: "2026-07-04",
        endDate: "2026-07-04",
      });
    });

    it.each([
      ["names no instant and not allDay", { title: "Renamed" }],
      ["makes the event timed", { allDay: false, startsAt: TIMED_START }],
    ])("a patch that %s is returned unchanged", (_, patch) => {
      const input = op({ id: cachedAllDay.id, patch });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
    });

    it("a patch moving a timed event is returned unchanged", () => {
      const input = op({
        id: cachedTimed.id,
        patch: { startsAt: TIMED_START, endsAt: TIMED_END },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
    });

    it("an update whose cached row is missing is returned unchanged", () => {
      const input = op({
        id: "missing",
        patch: { startsAt: CHICAGO.startsAt, endsAt: CHICAGO.endsAt },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
    });

    it("a patch that already has a date key is returned unchanged", () => {
      const input = op({
        id: cachedAllDay.id,
        patch: { startsAt: CHICAGO.startsAt, startDate: "2026-03-01" },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
    });
  });

  it.each([
    ["a delete", op({ op: "delete", patch: null })],
    ["a restore", op({ op: "restore", patch: null })],
    [
      "a kinds insert",
      op({
        op: "insert",
        table: "kinds",
        patch: { name: "Trips", allDay: true },
      }),
    ],
    [
      "a reminders insert",
      op({
        op: "insert",
        table: "reminders",
        patch: { eventId: "e", minutesBefore: 15 },
      }),
    ],
    [
      "a failed all-day insert that already carries a startDate",
      op({
        op: "insert",
        status: "failed",
        error: { code: "22P02", message: "invalid input", http: 400 },
        patch: {
          startsAt: AUCKLAND.startsAt,
          endsAt: AUCKLAND.endsAt,
          allDay: true,
          startDate: "2026-01-15",
        },
      }),
    ],
  ])("%s is returned unchanged", (_, input) => {
    const expected = structuredClone(input);
    expect(upgradeOp(input, NO_EVENTS, NO_OVERRIDES)).toStrictEqual(expected);
  });

  describe("an event_overrides op", () => {
    const parent = ev(1, HONOLULU.startsAt, HONOLULU.endsAt, {
      allDay: true,
      recurrence: { freq: "weekly", until: null, tz: "Europe/London" },
    });
    const events: ReadonlyMap<string, Event> = new Map([[parent.id, parent]]);
    const cached = override(1, "2026-03-17", {
      startsAt: HONOLULU.startsAt,
      endsAt: HONOLULU.endsAt,
    });
    const overrides: ReadonlyMap<string, EventOverride> = new Map([
      [cached.id, cached],
    ]);

    it("an insert on an all-day series gains the dates of the instants it names", () => {
      const patch = {
        eventId: parent.id,
        occurrenceDate: "2026-01-14",
        cancelled: false,
        title: null,
        kindId: null,
        startsAt: AUCKLAND.startsAt,
        endsAt: AUCKLAND.endsAt,
        allDay: null,
        location: null,
        notes: null,
      };
      const input = op({
        op: "insert",
        table: "event_overrides",
        id: "o-new",
        patch,
      });
      expect(upgradeOp(input, events, NO_OVERRIDES).patch).toStrictEqual({
        ...patch,
        startDate: "2026-01-15",
        endDate: "2026-01-15",
      });
    });

    it("a cancellation insert (no instants) gains no date key", () => {
      const input = op({
        op: "insert",
        table: "event_overrides",
        id: "o-cancel",
        patch: {
          eventId: parent.id,
          occurrenceDate: "2026-03-24",
          cancelled: true,
          startsAt: null,
          endsAt: null,
          allDay: null,
        },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
    });

    it("an insert on a timed or missing parent gains no date key", () => {
      const input = op({
        op: "insert",
        table: "event_overrides",
        id: "o-orphan",
        patch: {
          eventId: "missing",
          occurrenceDate: "2026-03-10",
          cancelled: false,
          startsAt: HONOLULU.startsAt,
          endsAt: HONOLULU.endsAt,
          allDay: null,
        },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, NO_OVERRIDES)).toStrictEqual(expected);
    });

    it("an update naming only startsAt gains startDate only", () => {
      const out = upgradeOp(
        op({
          table: "event_overrides",
          id: cached.id,
          patch: { startsAt: CHICAGO.startsAt },
        }),
        events,
        overrides,
      );
      expect(out.patch).toStrictEqual({
        startsAt: CHICAGO.startsAt,
        startDate: "2026-03-08",
      });
    });

    it("an update naming only endsAt gains endDate, never before the day of the cached start", () => {
      const out = upgradeOp(
        op({
          table: "event_overrides",
          id: cached.id,
          patch: { endsAt: new Date("2026-03-10T10:30:00Z") },
        }),
        events,
        overrides,
      );
      expect(out.patch).toStrictEqual({
        endsAt: new Date("2026-03-10T10:30:00Z"),
        endDate: "2026-03-10",
      });
    });

    it("an update that clears the instant (startsAt: null) gains no date key", () => {
      const input = op({
        table: "event_overrides",
        id: cached.id,
        patch: { startsAt: null, endsAt: null },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, overrides)).toStrictEqual(expected);
    });

    it("an update whose own allDay is false gains no date key", () => {
      const input = op({
        table: "event_overrides",
        id: cached.id,
        patch: { allDay: false, startsAt: CHICAGO.startsAt },
      });
      const expected = structuredClone(input);
      expect(upgradeOp(input, events, overrides)).toStrictEqual(expected);
    });

    it("an override op never gains a zone", () => {
      const out = upgradeOp(
        op({
          table: "event_overrides",
          id: cached.id,
          patch: { startsAt: CHICAGO.startsAt, endsAt: CHICAGO.endsAt },
        }),
        events,
        overrides,
      );
      expect(Object.keys(out.patch as object).sort()).toStrictEqual([
        "endDate",
        "endsAt",
        "startDate",
        "startsAt",
      ]);
    });
  });
});
