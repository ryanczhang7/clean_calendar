import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Event,
  type EventRow,
  fromEventPatch,
  type Kind,
  toEvent,
} from "../data/rows";
import { eventRowFull } from "../test/rows-fixtures";
import {
  addFromToNotes,
  defaultKindId,
  deviceZone,
  END_ERROR,
  type EventFormValue,
  fromOf,
  hasFromField,
  LAST_KIND_KEY,
  moveStart,
  newEventValue,
  patchOf,
  REPEAT_UNTIL_ERROR,
  readLastKind,
  repeatHelper,
  setAllDay,
  setEndZone,
  setStartZone,
  storeLastKind,
  TITLE_ERROR,
  TITLE_MAX,
  toInstants,
  toNewEvent,
  validate,
  valueFromEvent,
} from "./eventForm";

// CAL-012 Contract, Block 1 (AC-2, AC-3, AC-4, AC-5, AC-7). MECHANICAL: the
// copy is voice.md's, the stored shapes are rows.ts's, and every date is
// written out by hand with the local-time constructor - none is computed with
// a date library, so the oracle does not share the implementation's
// arithmetic. Form dates are yyyy-MM-dd and times HH:mm, local; an all-day
// event is stored [D 00:00, D+n 00:00) with ends_at exclusive (CAL-009) and
// shown with its last day inclusive.
//
// CAL-121 (Contract, Blocks 3 to 5) changes what an all-day event is STORED
// as: UTC midnight of startDate to UTC midnight of the day after endDate, with
// both dates. The all-day cases below that named a local midnight were
// rewritten in CAL-121's RED to the UTC midnights, each run in a zone the
// test sets (zoned), so none can pass by the machine being on UTC.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

const CHICAGO = "America/Chicago";
const TOKYO = "Asia/Tokyo";
const LA = "America/Los_Angeles";

/** An instant written in UTC. */
const iso = (s: string) => new Date(s);

/** Set the process zone for `fn`, assert the switch took effect, then
 *  restore the zone NAME in force before - never delete TZ (deleting leaves
 *  the last zone cached; ConfirmPage.test.tsx's inZone). */
function zoned<T>(tz: string, fn: () => T): T {
  const before =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
    return fn();
  } finally {
    process.env.TZ = before;
  }
}

function kind(n: number, name: string, extra: Partial<Kind> = {}): Kind {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name,
    colorLight: "#2E7D32",
    colorDark: "#9BD69B",
    sortOrder: n,
    isDefault: true,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

const GYM = kind(1, "Gym");
const MOVIES = kind(2, "Movies");
const TRAVEL = kind(3, "Travel");

/** Local time on a day of October 2026. */
const oct = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 9, date, hour, minute);

function event(extra: Partial<Event> = {}): Event {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    title: "Dentist",
    kindId: GYM.id,
    startsAt: oct(14, 9, 0),
    endsAt: oct(14, 10, 30),
    allDay: false,
    location: "Clinic",
    notes: null,
    recurrence: null,
    origin: "manual",
    captureJobId: null,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

/** A timed value, 14 Oct 09:00 - 10:30, every other field filled. */
function timedValue(extra: Partial<EventFormValue> = {}): EventFormValue {
  return {
    title: "Dentist",
    kindId: GYM.id,
    allDay: false,
    startDate: "2026-10-14",
    startTime: "09:00",
    endDate: "2026-10-14",
    endTime: "10:30",
    location: "Clinic",
    notes: "",
    repeat: "none",
    repeatEnds: "never",
    repeatUntil: "",
    ...extra,
  };
}

/** An all-day value, 12 - 14 Oct inclusive. */
function allDayValue(extra: Partial<EventFormValue> = {}): EventFormValue {
  return timedValue({
    title: "Trip",
    allDay: true,
    startDate: "2026-10-12",
    endDate: "2026-10-14",
    ...extra,
  });
}

describe("the constants (Block 1, voice.md)", () => {
  it('the title error reads "Give the event a title."', () => {
    expect(TITLE_ERROR).toBe("Give the event a title.");
  });

  it('the end error reads "End must be after start."', () => {
    expect(END_ERROR).toBe("End must be after start.");
  });

  it("a title is at most 120 characters (components.md)", () => {
    expect(TITLE_MAX).toBe(120);
  });

  it('the last kind lives under "cc.lastKind"', () => {
    expect(LAST_KIND_KEY).toBe("cc.lastKind");
  });
});

describe("validate (AC-2, Block 1)", () => {
  it("a valid timed value has no errors: {}", () => {
    expect(validate(timedValue())).toStrictEqual({});
  });

  it("an empty title is the title error, and only that", () => {
    expect(validate(timedValue({ title: "" }))).toStrictEqual({
      title: TITLE_ERROR,
    });
  });

  it("a title of spaces only is still empty", () => {
    expect(validate(timedValue({ title: "   " }))).toStrictEqual({
      title: TITLE_ERROR,
    });
  });

  it("timed, end equal to start is the end error", () => {
    expect(
      validate(timedValue({ startTime: "09:00", endTime: "09:00" })),
    ).toStrictEqual({ end: END_ERROR });
  });

  it("timed, end one minute before start is the end error", () => {
    expect(
      validate(timedValue({ startTime: "09:00", endTime: "08:59" })),
    ).toStrictEqual({ end: END_ERROR });
  });

  it("timed, an earlier end time on a later end date is valid: the instants are compared, not the times", () => {
    expect(
      validate(
        timedValue({
          startDate: "2026-10-14",
          startTime: "22:00",
          endDate: "2026-10-15",
          endTime: "01:00",
        }),
      ),
    ).toStrictEqual({});
  });

  it("timed, a later end time on an earlier end date is the end error", () => {
    expect(
      validate(
        timedValue({
          startDate: "2026-10-14",
          startTime: "09:00",
          endDate: "2026-10-13",
          endTime: "10:00",
        }),
      ),
    ).toStrictEqual({ end: END_ERROR });
  });

  it("all-day, equal dates are one day and valid", () => {
    expect(
      validate(allDayValue({ startDate: "2026-10-14", endDate: "2026-10-14" })),
    ).toStrictEqual({});
  });

  it("all-day, equal dates are valid whatever the hidden times say", () => {
    expect(
      validate(
        allDayValue({
          startDate: "2026-10-14",
          endDate: "2026-10-14",
          startTime: "18:00",
          endTime: "08:00",
        }),
      ),
    ).toStrictEqual({});
  });

  it("all-day, an end date before the start date is the end error", () => {
    expect(
      validate(allDayValue({ startDate: "2026-10-14", endDate: "2026-10-13" })),
    ).toStrictEqual({ end: END_ERROR });
  });

  it("both errors at once: an empty title and an end before the start", () => {
    expect(validate(timedValue({ title: "", endTime: "08:00" }))).toStrictEqual(
      { title: TITLE_ERROR, end: END_ERROR },
    );
  });
});

describe("toInstants (AC-3, Block 1)", () => {
  it("timed: the two local date-times", () => {
    expect(toInstants(timedValue())).toStrictEqual({
      startsAt: oct(14, 9, 0),
      endsAt: oct(14, 10, 30),
    });
  });

  // Rewritten in CAL-121's RED (Block 4): UTC midnights, not local ones.
  it.each([CHICAGO, TOKYO])(
    "all-day 12 - 14 Oct (inclusive) is stored [12 Oct 00:00Z, 15 Oct 00:00Z) on a device in %s",
    (zone) => {
      expect(zoned(zone, () => toInstants(allDayValue()))).toStrictEqual({
        startsAt: iso("2026-10-12T00:00:00.000Z"),
        endsAt: iso("2026-10-15T00:00:00.000Z"),
      });
    },
  );

  it("all-day ignores the hidden times", () => {
    expect(
      zoned(CHICAGO, () =>
        toInstants(allDayValue({ startTime: "14:15", endTime: "16:45" })),
      ),
    ).toStrictEqual({
      startsAt: iso("2026-10-12T00:00:00.000Z"),
      endsAt: iso("2026-10-15T00:00:00.000Z"),
    });
  });

  it("all-day ending 31 Oct is stored ending 1 Nov 00:00Z", () => {
    expect(
      zoned(CHICAGO, () =>
        toInstants(
          allDayValue({ startDate: "2026-10-31", endDate: "2026-10-31" }),
        ),
      ),
    ).toStrictEqual({
      startsAt: iso("2026-10-31T00:00:00.000Z"),
      endsAt: iso("2026-11-01T00:00:00.000Z"),
    });
  });
});

describe("valueFromEvent (AC-3, AC-5, Block 1)", () => {
  // Rewritten in CAL-121's RED (Block 3): the value carries the event's
  // zones, null when the event has none.
  it("a timed event's every field, blank location and notes as empty strings, no zone as null", () => {
    expect(
      valueFromEvent(event({ location: null, notes: null })),
    ).toStrictEqual({
      title: "Dentist",
      kindId: GYM.id,
      allDay: false,
      startDate: "2026-10-14",
      startTime: "09:00",
      endDate: "2026-10-14",
      endTime: "10:30",
      location: "",
      notes: "",
      repeat: "none",
      repeatEnds: "never",
      repeatUntil: "",
      // CAL-139 Block 1: the producers always carry the From key.
      from: "",
      startTz: null,
      endTz: null,
    });
  });

  it("carries location and notes when set", () => {
    const value = valueFromEvent(
      event({ location: "Clinic", notes: "Bring the card" }),
    );
    expect(value.location).toBe("Clinic");
    expect(value.notes).toBe("Bring the card");
  });

  // Deferred verification 3's target: with valueFromEvent showing endsAt's
  // own date this must fail, while toInstants's cases above stay green.
  it("an all-day 12 - 15 Oct (exclusive) event shows startDate 2026-10-12 and endDate 2026-10-14", () => {
    const value = valueFromEvent(
      event({
        title: "Trip",
        allDay: true,
        startsAt: oct(12),
        endsAt: oct(15),
      }),
    );
    expect(value.allDay).toBe(true);
    expect(value.startDate).toBe("2026-10-12");
    expect(value.endDate).toBe("2026-10-14");
  });

  it("a one-day all-day event shows the same start and end date", () => {
    const value = valueFromEvent(
      event({ allDay: true, startsAt: oct(14), endsAt: oct(15) }),
    );
    expect(value.startDate).toBe("2026-10-14");
    expect(value.endDate).toBe("2026-10-14");
  });

  // Rewritten in CAL-121's RED (Blocks 3, 4): a stored row is dated, at UTC
  // midnights, and round-trips in a zone either side of UTC.
  it.each([TOKYO, LA])(
    "round trip on a device in %s: toInstants of a dated all-day event's value is its stored range",
    (zone) => {
      const stored = event({
        allDay: true,
        startsAt: iso("2026-10-12T00:00:00.000Z"),
        endsAt: iso("2026-10-15T00:00:00.000Z"),
        startDate: "2026-10-12",
        endDate: "2026-10-14",
      });
      expect(
        zoned(zone, () => toInstants(valueFromEvent(stored))),
      ).toStrictEqual({
        startsAt: iso("2026-10-12T00:00:00.000Z"),
        endsAt: iso("2026-10-15T00:00:00.000Z"),
      });
    },
  );

  it("round trip: toInstants of a timed event's value is its stored range", () => {
    expect(toInstants(valueFromEvent(event()))).toStrictEqual({
      startsAt: oct(14, 9, 0),
      endsAt: oct(14, 10, 30),
    });
  });
});

describe("newEventValue (AC-1, Block 1)", () => {
  // Rewritten in CAL-121's RED (Block 3): the two zones are the device's.
  it("all-day on 14 Oct: both dates the 14th, times 09:00 / 10:00, both zones the device's, everything else blank", () => {
    expect(
      zoned(TOKYO, () => newEventValue(oct(14), oct(15), true, GYM.id)),
    ).toStrictEqual({
      startTz: TOKYO,
      endTz: TOKYO,
      title: "",
      kindId: GYM.id,
      allDay: true,
      startDate: "2026-10-14",
      startTime: "09:00",
      endDate: "2026-10-14",
      endTime: "10:00",
      location: "",
      notes: "",
      repeat: "none",
      repeatEnds: "never",
      repeatUntil: "",
      // CAL-139 Block 1: the producers always carry the From key.
      from: "",
    });
  });

  it("all-day: the dates are equal even when start and end are the same instant", () => {
    const value = newEventValue(oct(20), oct(20), true, GYM.id);
    expect(value.startDate).toBe("2026-10-20");
    expect(value.endDate).toBe("2026-10-20");
  });

  it("timed 15 Oct 14:00 - 15:00: the dates and times as given, both zones the device's", () => {
    expect(
      zoned(CHICAGO, () =>
        newEventValue(oct(15, 14, 0), oct(15, 15, 0), false, MOVIES.id),
      ),
    ).toStrictEqual({
      startTz: CHICAGO,
      endTz: CHICAGO,
      title: "",
      kindId: MOVIES.id,
      allDay: false,
      startDate: "2026-10-15",
      startTime: "14:00",
      endDate: "2026-10-15",
      endTime: "15:00",
      location: "",
      notes: "",
      repeat: "none",
      repeatEnds: "never",
      repeatUntil: "",
      // CAL-139 Block 1: the producers always carry the From key.
      from: "",
    });
  });

  it("timed 23:00 - 00:00 ends on the next date", () => {
    const value = newEventValue(oct(14, 23, 0), oct(15, 0, 0), false, null);
    expect(value.endDate).toBe("2026-10-15");
    expect(value.endTime).toBe("00:00");
    expect(value.kindId).toBeNull();
  });
});

describe("moveStart keeps the duration (AC-3, Block 1)", () => {
  // Deferred verification 2's target: with moveStart leaving the end where
  // it was this must fail, and the "only the start moves" case stay green.
  it("09:00 - 10:30 on the 14th, start moved to 15 Oct 14:00: end is 15 Oct 15:30", () => {
    const moved = moveStart(timedValue(), "2026-10-15", "14:00");
    expect(moved).toStrictEqual(
      timedValue({
        startDate: "2026-10-15",
        startTime: "14:00",
        endDate: "2026-10-15",
        endTime: "15:30",
      }),
    );
  });

  it("end not after start (10:00 - 09:00): only the start moves", () => {
    const value = timedValue({ startTime: "10:00", endTime: "09:00" });
    expect(moveStart(value, "2026-10-15", "14:00")).toStrictEqual(
      timedValue({
        startDate: "2026-10-15",
        startTime: "14:00",
        endDate: "2026-10-14",
        endTime: "09:00",
      }),
    );
  });

  it("end equal to start: only the start moves", () => {
    const value = timedValue({ startTime: "09:00", endTime: "09:00" });
    const moved = moveStart(value, "2026-10-14", "11:00");
    expect(moved.startTime).toBe("11:00");
    expect(moved.endDate).toBe("2026-10-14");
    expect(moved.endTime).toBe("09:00");
  });

  it("the time alone: 09:00 - 10:30 moved to 11:15 ends 12:45", () => {
    const moved = moveStart(timedValue(), "2026-10-14", "11:15");
    expect(moved.endDate).toBe("2026-10-14");
    expect(moved.endTime).toBe("12:45");
  });

  it("a duration across midnight carries the end across too: 22:00 - 01:00, start moved to 15 Oct 23:30, ends 16 Oct 02:30", () => {
    const value = timedValue({
      startDate: "2026-10-14",
      startTime: "22:00",
      endDate: "2026-10-15",
      endTime: "01:00",
    });
    const moved = moveStart(value, "2026-10-15", "23:30");
    expect(moved.endDate).toBe("2026-10-16");
    expect(moved.endTime).toBe("02:30");
  });

  it("moving the start earlier moves the end earlier: 09:00 - 10:30 to 13 Oct 08:00 ends 13 Oct 09:30", () => {
    const moved = moveStart(timedValue(), "2026-10-13", "08:00");
    expect(moved.endDate).toBe("2026-10-13");
    expect(moved.endTime).toBe("09:30");
  });

  it("all-day 12 - 14 Oct, start moved to the 20th: end date the 22nd", () => {
    const moved = moveStart(allDayValue(), "2026-10-20", "09:00");
    expect(moved.startDate).toBe("2026-10-20");
    expect(moved.endDate).toBe("2026-10-22");
    expect(moved.allDay).toBe(true);
  });

  it("a one-day all-day event read from the store, start moved to the 16th: end date the 16th", () => {
    const value = valueFromEvent(
      event({ allDay: true, startsAt: oct(14), endsAt: oct(15) }),
    );
    const moved = moveStart(value, "2026-10-16", value.startTime);
    expect(moved.startDate).toBe("2026-10-16");
    expect(moved.endDate).toBe("2026-10-16");
  });

  it("touches nothing but the four date and time fields", () => {
    const moved = moveStart(timedValue(), "2026-10-15", "14:00");
    expect(moved.title).toBe("Dentist");
    expect(moved.kindId).toBe(GYM.id);
    expect(moved.location).toBe("Clinic");
    expect(moved.allDay).toBe(false);
  });
});

describe("setAllDay (AC-3, Block 1)", () => {
  it("on: allDay true, dates and times kept", () => {
    expect(setAllDay(timedValue(), true)).toStrictEqual(
      timedValue({ allDay: true }),
    );
  });

  it("off again: back to the timed value, the times having been kept", () => {
    expect(setAllDay(setAllDay(timedValue(), true), false)).toStrictEqual(
      timedValue(),
    );
  });
});

describe("toNewEvent (AC-4, Block 1)", () => {
  it("a timed value becomes the full NewEvent: origin manual, recurrence and captureJobId null, blank notes null", () => {
    expect(toNewEvent(timedValue({ title: "Swim" }), MOVIES.id)).toStrictEqual({
      title: "Swim",
      kindId: MOVIES.id,
      startsAt: oct(14, 9, 0),
      endsAt: oct(14, 10, 30),
      allDay: false,
      location: "Clinic",
      notes: null,
      origin: "manual",
      recurrence: null,
      captureJobId: null,
    });
  });

  it("blank location becomes null; notes kept", () => {
    const made = toNewEvent(
      timedValue({ location: "", notes: "Locker 12" }),
      GYM.id,
    );
    expect(made.location).toBeNull();
    expect(made.notes).toBe("Locker 12");
  });

  // Rewritten in CAL-121's RED (Block 4): UTC midnights, and the dates.
  it("an all-day value is stored with its exclusive end at UTC midnight, and its two dates", () => {
    const made = zoned(CHICAGO, () => toNewEvent(allDayValue(), GYM.id));
    expect(made.allDay).toBe(true);
    expect(made.startsAt).toStrictEqual(iso("2026-10-12T00:00:00.000Z"));
    expect(made.endsAt).toStrictEqual(iso("2026-10-15T00:00:00.000Z"));
    expect([made.startDate, made.endDate]).toStrictEqual([
      "2026-10-12",
      "2026-10-14",
    ]);
  });

  it("the kind is the argument, not the value's", () => {
    expect(toNewEvent(timedValue({ kindId: null }), TRAVEL.id).kindId).toBe(
      TRAVEL.id,
    );
  });
});

describe("patchOf sends only what changed (AC-5, AC-7, Block 1)", () => {
  const ORIGINAL = event({ location: null, notes: null });
  const opened = () => valueFromEvent(ORIGINAL);

  // Deferred verification 1's targets: with patchOf returning every field,
  // each case here must fail.
  it("nothing changed: {}", () => {
    expect(patchOf(ORIGINAL, opened())).toStrictEqual({});
  });

  it("the same title typed again: {}", () => {
    expect(patchOf(ORIGINAL, { ...opened(), title: "Dentist" })).toStrictEqual(
      {},
    );
  });

  it("the title alone: { title }", () => {
    expect(
      patchOf(ORIGINAL, { ...opened(), title: "Dentist at noon" }),
    ).toStrictEqual({ title: "Dentist at noon" });
  });

  it("the kind alone: { kindId }", () => {
    expect(patchOf(ORIGINAL, { ...opened(), kindId: MOVIES.id })).toStrictEqual(
      { kindId: MOVIES.id },
    );
  });

  it("a null kindId (a removed kind kept) never appears in the patch (AC-7)", () => {
    expect(patchOf(ORIGINAL, { ...opened(), kindId: null })).toStrictEqual({});
    expect(
      patchOf(ORIGINAL, { ...opened(), kindId: null, title: "Renamed" }),
    ).toStrictEqual({ title: "Renamed" });
  });

  it("the start time alone: { startsAt }", () => {
    expect(
      patchOf(ORIGINAL, { ...opened(), startTime: "09:15" }),
    ).toStrictEqual({ startsAt: oct(14, 9, 15) });
  });

  it("the end time alone: { endsAt }", () => {
    expect(patchOf(ORIGINAL, { ...opened(), endTime: "11:00" })).toStrictEqual({
      endsAt: oct(14, 11, 0),
    });
  });

  it("the start moved with moveStart: { startsAt, endsAt }", () => {
    expect(
      patchOf(ORIGINAL, moveStart(opened(), "2026-10-15", "14:00")),
    ).toStrictEqual({ startsAt: oct(15, 14, 0), endsAt: oct(15, 15, 30) });
  });

  // Rewritten in CAL-121's RED (Block 5, A.2): a timed original made all day
  // writes all four keys, at UTC midnights.
  it("All day on: { allDay, startsAt, endsAt, startDate, endDate } - the stored instants are the dates' UTC midnights", () => {
    expect(patchOf(ORIGINAL, setAllDay(opened(), true))).toStrictEqual({
      allDay: true,
      startsAt: iso("2026-10-14T00:00:00.000Z"),
      endsAt: iso("2026-10-15T00:00:00.000Z"),
      startDate: "2026-10-14",
      endDate: "2026-10-14",
    });
  });

  it("the location alone, from null: { location }", () => {
    expect(patchOf(ORIGINAL, { ...opened(), location: "Pool" })).toStrictEqual({
      location: "Pool",
    });
  });

  it("the location cleared: { location: null }", () => {
    const withPlace = event({ location: "Pool", notes: null });
    expect(
      patchOf(withPlace, { ...valueFromEvent(withPlace), location: "" }),
    ).toStrictEqual({ location: null });
  });

  it("the notes alone: { notes }", () => {
    expect(
      patchOf(ORIGINAL, { ...opened(), notes: "Bring the card" }),
    ).toStrictEqual({ notes: "Bring the card" });
  });

  it("an all-day event opened and not changed: {} (the inclusive end maps back to the stored one)", () => {
    const trip = event({ allDay: true, startsAt: oct(12), endsAt: oct(15) });
    expect(patchOf(trip, valueFromEvent(trip))).toStrictEqual({});
  });

  it("two fields at once: exactly those two", () => {
    expect(
      patchOf(ORIGINAL, { ...opened(), title: "Swim", notes: "Lane 3" }),
    ).toStrictEqual({ title: "Swim", notes: "Lane 3" });
  });
});

describe("defaultKindId (AC-4, Block 1)", () => {
  it("the last kind, when it is live", () => {
    expect(defaultKindId([GYM, MOVIES, TRAVEL], MOVIES.id)).toBe(MOVIES.id);
  });

  it("a stale last id (no live kind has it): the first live kind", () => {
    expect(
      defaultKindId([GYM, MOVIES], "ffffffff-ffff-4fff-8fff-ffffffffffff"),
    ).toBe(GYM.id);
  });

  it("no last kind: the first live kind", () => {
    expect(defaultKindId([TRAVEL, GYM], null)).toBe(TRAVEL.id);
  });

  it("no live kinds: null, with or without a last kind", () => {
    expect(defaultKindId([], null)).toBeNull();
    expect(defaultKindId([], GYM.id)).toBeNull();
  });
});

describe("the last kind on this device (AC-4, Block 1)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const denied = (): never => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };

  it("reads null on a device that never stored one", () => {
    expect(readLastKind()).toBeNull();
  });

  it('reads what is stored under "cc.lastKind"', () => {
    localStorage.setItem("cc.lastKind", MOVIES.id);
    expect(readLastKind()).toBe(MOVIES.id);
  });

  it('storeLastKind writes the id under "cc.lastKind", and it reads back', () => {
    storeLastKind(TRAVEL.id);
    expect(localStorage.getItem("cc.lastKind")).toBe(TRAVEL.id);
    expect(readLastKind()).toBe(TRAVEL.id);
  });

  it("a storage that throws on read reads as null", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
    expect(readLastKind()).toBeNull();
  });

  it("a storage that throws on write is swallowed", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(denied);
    expect(() => storeLastKind(GYM.id)).not.toThrow();
    // Not vacuous: the write was really attempted, and really threw.
    expect(setItem).toHaveBeenCalledWith("cc.lastKind", GYM.id);
  });
});

describe("moveStart and setAllDay from an empty start (CAL-021 Block 3, AC-2)", () => {
  // The confirm screen blanks a missing start and end (blankMissing). With no
  // previous start there is no duration to keep: the start is set and the
  // end is left exactly as it is - empty stays empty, filled stays filled.
  // Measured in RED: the shipped moveStart already does this (an invalid old
  // start returns `moved`), so these passed on arrival and are earned by the
  // mutate.sh probe recorded in the story's handoff.
  const blankStart = (extra: Partial<EventFormValue> = {}) =>
    timedValue({ startDate: "", startTime: "", ...extra });

  it("timed, start and end both empty: the start is set and the end stays empty", () => {
    const value = blankStart({ endDate: "", endTime: "" });
    expect(moveStart(value, "2026-10-15", "")).toStrictEqual(
      blankStart({ startDate: "2026-10-15", endDate: "", endTime: "" }),
    );
    expect(moveStart(value, "2026-10-15", "14:00")).toStrictEqual(
      blankStart({
        startDate: "2026-10-15",
        startTime: "14:00",
        endDate: "",
        endTime: "",
      }),
    );
  });

  it("timed, start empty and end filled: the start is set and the filled end stays where it was", () => {
    expect(moveStart(blankStart(), "2026-10-20", "08:00")).toStrictEqual(
      timedValue({ startDate: "2026-10-20", startTime: "08:00" }),
    );
  });

  it("timed, start filled and end empty: moving the start leaves the end empty", () => {
    const value = timedValue({ endDate: "", endTime: "" });
    expect(moveStart(value, "2026-10-15", "14:00")).toStrictEqual(
      timedValue({
        startDate: "2026-10-15",
        startTime: "14:00",
        endDate: "",
        endTime: "",
      }),
    );
  });

  it("all day, start and end empty: the start date is set and the end date stays empty", () => {
    const value = allDayValue({ startDate: "", endDate: "" });
    expect(moveStart(value, "2026-10-20", value.startTime)).toStrictEqual(
      allDayValue({ startDate: "2026-10-20", endDate: "" }),
    );
  });

  it("all day, start empty and end filled: the end date stays the 14th", () => {
    const value = allDayValue({ startDate: "" });
    expect(moveStart(value, "2026-10-20", value.startTime)).toStrictEqual(
      allDayValue({ startDate: "2026-10-20", endDate: "2026-10-14" }),
    );
  });

  it("toggling All day with an empty start keeps it (and the end) empty, both ways", () => {
    const value = blankStart({ endDate: "", endTime: "" });
    expect(setAllDay(value, true)).toStrictEqual({ ...value, allDay: true });
    expect(setAllDay(setAllDay(value, true), false)).toStrictEqual(value);
  });
});

// CAL-043 Contract, Block 4 (AC-1 to AC-5). MECHANICAL: each expected value is
// the input with one field changed, the error is END_ERROR (voice.md), blank
// text is null. A date or time input reports "" while cleared or half-typed,
// and the form passes it straight to moveStart. The shipped module already
// does this, so every case passed on arrival and is earned by the mutate.sh
// runs recorded in the story's Deferred verifications.

describe("moveStart with a cleared field, timed (CAL-043 AC-1)", () => {
  it("the start date cleared: only the start date changes, the end stays 10:30 on the 14th, nothing thrown", () => {
    const value = timedValue();
    let moved: EventFormValue | undefined;
    expect(() => {
      moved = moveStart(value, "", "09:00");
    }).not.toThrow();
    expect(moved).toStrictEqual({ ...value, startDate: "" });
  });

  it("the start time cleared: only the start time changes, the end stays 10:30 on the 14th, nothing thrown", () => {
    const value = timedValue();
    let moved: EventFormValue | undefined;
    expect(() => {
      moved = moveStart(value, "2026-10-14", "");
    }).not.toThrow();
    expect(moved).toStrictEqual({ ...value, startTime: "" });
  });

  it("the end time already cleared: moving the start to 15 Oct 09:00 changes only the start, nothing thrown", () => {
    const value = timedValue({ endTime: "" });
    let moved: EventFormValue | undefined;
    expect(() => {
      moved = moveStart(value, "2026-10-15", "09:00");
    }).not.toThrow();
    expect(moved).toStrictEqual({ ...value, startDate: "2026-10-15" });
  });

  it("the end date already cleared: moving the start to 15 Oct 09:00 changes only the start, nothing thrown", () => {
    const value = timedValue({ endDate: "" });
    let moved: EventFormValue | undefined;
    expect(() => {
      moved = moveStart(value, "2026-10-15", "09:00");
    }).not.toThrow();
    expect(moved).toStrictEqual({ ...value, startDate: "2026-10-15" });
  });
});

describe("moveStart with a cleared field, all day (CAL-043 AC-2)", () => {
  it("the start date cleared on a 12 - 14 Oct value: only the start date changes, nothing thrown", () => {
    const value = allDayValue();
    let moved: EventFormValue | undefined;
    expect(() => {
      moved = moveStart(value, "", value.startTime);
    }).not.toThrow();
    expect(moved).toStrictEqual({ ...value, startDate: "" });
  });

  it("the end date already cleared: moving the start to 15 Oct changes only the start, nothing thrown", () => {
    const value = allDayValue({ endDate: "" });
    let moved: EventFormValue | undefined;
    expect(() => {
      moved = moveStart(value, "2026-10-15", value.startTime);
    }).not.toThrow();
    expect(moved).toStrictEqual({ ...value, startDate: "2026-10-15" });
  });
});

describe("validate with a cleared end, timed (CAL-043 AC-3)", () => {
  it("the end date cleared: { end: END_ERROR }, nothing thrown", () => {
    let errors: ReturnType<typeof validate> | undefined;
    expect(() => {
      errors = validate(timedValue({ endDate: "" }));
    }).not.toThrow();
    expect(errors).toStrictEqual({ end: END_ERROR });
  });

  it("the end time cleared: { end: END_ERROR }, nothing thrown", () => {
    let errors: ReturnType<typeof validate> | undefined;
    expect(() => {
      errors = validate(timedValue({ endTime: "" }));
    }).not.toThrow();
    expect(errors).toStrictEqual({ end: END_ERROR });
  });
});

describe("moveStart on an all-day value that already ends before it starts (CAL-043 AC-4)", () => {
  it("start 12 Oct, end 10 Oct: moving the start to 15 Oct leaves the end on 10 Oct", () => {
    const value = allDayValue({ endDate: "2026-10-10" });
    expect(moveStart(value, "2026-10-15", value.startTime)).toStrictEqual({
      ...value,
      startDate: "2026-10-15",
      endDate: "2026-10-10",
    });
  });
});

describe("location and notes of spaces only are blank (CAL-043 AC-5)", () => {
  const spaces = () => timedValue({ location: "   ", notes: "   " });

  it("toNewEvent stores both as null", () => {
    expect(toNewEvent(spaces(), GYM.id)).toStrictEqual({
      title: "Dentist",
      kindId: GYM.id,
      startsAt: oct(14, 9, 0),
      endsAt: oct(14, 10, 30),
      allDay: false,
      location: null,
      notes: null,
      origin: "manual",
      recurrence: null,
      captureJobId: null,
    });
  });

  it("patchOf against a stored row with both null, and nothing else different, is {}", () => {
    const stored = event({ location: null, notes: null });
    const patch = patchOf(stored, spaces());
    expect(patch).not.toHaveProperty("location");
    expect(patch).not.toHaveProperty("notes");
    // The whole patch, so the absence above cannot be vacuous.
    expect(patch).toStrictEqual({});
  });
});

// CAL-024 Contract, Block 1 (AC-1, AC-2). MECHANICAL: the helper copy is
// components.md's ("Every Tuesday") with date-fns' English names, the error
// is voice.md's "Event form" line, and the stored recurrence is rows.ts's
// shape. The device zone is read from the same Intl expression the Contract
// names, never written as a literal, so the suite holds in any zone.

const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A zone guaranteed not to be the device's, for "stored elsewhere" cases. */
const OTHER_TZ =
  DEVICE_TZ === "Pacific/Auckland" ? "Europe/Oslo" : "Pacific/Auckland";

/** Weekly, ending on the given date (or never). */
const weekly = (until: string | null): Partial<EventFormValue> =>
  until === null
    ? { repeat: "weekly", repeatEnds: "never", repeatUntil: "" }
    : { repeat: "weekly", repeatEnds: "on", repeatUntil: until };

describe("REPEAT_UNTIL_ERROR (CAL-024 AC-2, voice.md)", () => {
  it('reads "The series must end after it starts."', () => {
    expect(REPEAT_UNTIL_ERROR).toBe("The series must end after it starts.");
  });
});

describe("repeatHelper - the Repeat field's helper text (CAL-024 AC-1, Block 1)", () => {
  it('weekly on a start of Wednesday 14 October 2026 reads "Every Wednesday"', () => {
    expect(repeatHelper(timedValue({ repeat: "weekly" }))).toBe(
      "Every Wednesday",
    );
  });

  it('weekly takes the weekday of the START date: Tuesday 13 October reads "Every Tuesday"', () => {
    expect(
      repeatHelper(
        timedValue({
          repeat: "weekly",
          startDate: "2026-10-13",
          endDate: "2026-10-20",
        }),
      ),
    ).toBe("Every Tuesday");
  });

  it('yearly on 14 October reads "Every year on 14 October"', () => {
    expect(repeatHelper(timedValue({ repeat: "yearly" }))).toBe(
      "Every year on 14 October",
    );
  });

  it('yearly on 1 March writes the day unpadded: "Every year on 1 March"', () => {
    expect(
      repeatHelper(
        allDayValue({
          repeat: "yearly",
          startDate: "2026-03-01",
          endDate: "2026-03-01",
        }),
      ),
    ).toBe("Every year on 1 March");
  });

  it('daily reads "Every day"', () => {
    expect(repeatHelper(timedValue({ repeat: "daily" }))).toBe("Every day");
  });

  it('"none" (Does not repeat) has no helper: null', () => {
    expect(repeatHelper(timedValue())).toBeNull();
    expect(
      repeatHelper(
        timedValue({
          repeat: "none",
          repeatEnds: "on",
          repeatUntil: "2026-11-30",
        }),
      ),
    ).toBeNull();
  });
});

describe("validate: the series' end (CAL-024 AC-2, Block 1)", () => {
  it("Ends on a date before the start date is the repeat-until error, and only that", () => {
    expect(validate(timedValue(weekly("2026-10-13")))).toStrictEqual({
      repeatUntil: REPEAT_UNTIL_ERROR,
    });
  });

  it('Ends "On date" with no date given is the repeat-until error', () => {
    expect(validate(timedValue(weekly("")))).toStrictEqual({
      repeatUntil: REPEAT_UNTIL_ERROR,
    });
  });

  it("Ends on the start date itself is valid: a series of one", () => {
    expect(validate(timedValue(weekly("2026-10-14")))).toStrictEqual({});
  });

  it("Ends on 30 November 2026 is valid", () => {
    expect(validate(timedValue(weekly("2026-11-30")))).toStrictEqual({});
  });

  it('Ends "Never" ignores whatever date is held', () => {
    expect(
      validate(
        timedValue({
          repeat: "weekly",
          repeatEnds: "never",
          repeatUntil: "2026-01-01",
        }),
      ),
    ).toStrictEqual({});
  });

  it('"Does not repeat" ignores a stale Ends-on date entirely', () => {
    expect(
      validate(
        timedValue({
          repeat: "none",
          repeatEnds: "on",
          repeatUntil: "2026-01-01",
        }),
      ),
    ).toStrictEqual({});
    expect(
      validate(timedValue({ repeat: "none", repeatEnds: "on" })),
    ).toStrictEqual({});
  });

  it("compares against the start date for an all-day event too: before is refused, the same day is not", () => {
    // allDayValue starts 12 Oct.
    expect(
      validate(allDayValue({ ...weekly("2026-10-11"), repeat: "yearly" })),
    ).toStrictEqual({ repeatUntil: REPEAT_UNTIL_ERROR });
    expect(
      validate(allDayValue({ ...weekly("2026-10-12"), repeat: "daily" })),
    ).toStrictEqual({});
  });

  it("sits beside the other errors: an empty title, an end before the start and an early series end at once", () => {
    expect(
      validate(
        timedValue({
          title: "",
          endTime: "08:00",
          ...weekly("2026-10-01"),
        }),
      ),
    ).toStrictEqual({
      title: TITLE_ERROR,
      end: END_ERROR,
      repeatUntil: REPEAT_UNTIL_ERROR,
    });
  });
});

describe("toNewEvent: the stored recurrence (CAL-024 AC-2, Block 1)", () => {
  it("Weekly, Ends on 30 November 2026: { freq: weekly, until: 2026-11-30, tz: the device zone }", () => {
    expect(
      toNewEvent(timedValue(weekly("2026-11-30")), GYM.id).recurrence,
    ).toStrictEqual({ freq: "weekly", until: "2026-11-30", tz: DEVICE_TZ });
  });

  it("the rest of the NewEvent is what it was: only recurrence is new", () => {
    expect(
      toNewEvent(timedValue({ title: "Swim", ...weekly(null) }), MOVIES.id),
    ).toStrictEqual({
      title: "Swim",
      kindId: MOVIES.id,
      startsAt: oct(14, 9, 0),
      endsAt: oct(14, 10, 30),
      allDay: false,
      location: "Clinic",
      notes: null,
      origin: "manual",
      recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
      captureJobId: null,
    });
  });

  it('Ends "Never" stores until null, whatever date is held', () => {
    expect(
      toNewEvent(
        timedValue({
          repeat: "daily",
          repeatEnds: "never",
          repeatUntil: "2026-11-30",
        }),
        GYM.id,
      ).recurrence,
    ).toStrictEqual({ freq: "daily", until: null, tz: DEVICE_TZ });
  });

  it("Yearly carries its freq through", () => {
    expect(
      toNewEvent(allDayValue({ repeat: "yearly" }), GYM.id).recurrence,
    ).toStrictEqual({ freq: "yearly", until: null, tz: DEVICE_TZ });
  });

  it('"Does not repeat" stores null, even with an Ends-on date held', () => {
    expect(toNewEvent(timedValue(), GYM.id).recurrence).toBeNull();
    expect(
      toNewEvent(
        timedValue({
          repeat: "none",
          repeatEnds: "on",
          repeatUntil: "2026-11-30",
        }),
        GYM.id,
      ).recurrence,
    ).toBeNull();
  });
});

describe("valueFromEvent: the series' repeat settings (CAL-024 AC-6, Block 1)", () => {
  it("a weekly series ending 30 November: Weekly, Ends on, 2026-11-30", () => {
    const value = valueFromEvent(
      event({
        recurrence: { freq: "weekly", until: "2026-11-30", tz: DEVICE_TZ },
      }),
    );
    expect([value.repeat, value.repeatEnds, value.repeatUntil]).toStrictEqual([
      "weekly",
      "on",
      "2026-11-30",
    ]);
  });

  it('a yearly series with no end: Yearly, Ends "never", repeatUntil ""', () => {
    const value = valueFromEvent(
      event({ recurrence: { freq: "yearly", until: null, tz: OTHER_TZ } }),
    );
    expect([value.repeat, value.repeatEnds, value.repeatUntil]).toStrictEqual([
      "yearly",
      "never",
      "",
    ]);
  });

  // Rewritten in CAL-121's RED (Block 3): no zone on the event, null zones.
  it("a daily series keeps every other field as before", () => {
    expect(
      valueFromEvent(
        event({
          location: null,
          recurrence: { freq: "daily", until: null, tz: DEVICE_TZ },
        }),
      ),
    ).toStrictEqual({
      startTz: null,
      endTz: null,
      title: "Dentist",
      kindId: GYM.id,
      allDay: false,
      startDate: "2026-10-14",
      startTime: "09:00",
      endDate: "2026-10-14",
      endTime: "10:30",
      location: "",
      notes: "",
      repeat: "daily",
      repeatEnds: "never",
      repeatUntil: "",
      // CAL-139 Block 1: the producers always carry the From key.
      from: "",
    });
  });

  it("an occurrence shows its own date and time with the series' repeat settings (Blocks 3 and 7)", () => {
    const value = valueFromEvent(
      event({
        startsAt: new Date(2026, 10, 18, 9, 0),
        endsAt: new Date(2026, 10, 18, 10, 30),
        recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
        occurrenceDate: "2026-11-18",
      }),
    );
    expect(value.startDate).toBe("2026-11-18");
    expect(value.startTime).toBe("09:00");
    expect(value.repeat).toBe("weekly");
    expect(value.repeatEnds).toBe("never");
  });

  it("round trip: toNewEvent of a device-zone series' value stores its recurrence back", () => {
    const recurrence = {
      freq: "weekly" as const,
      until: "2026-11-30",
      tz: DEVICE_TZ,
    };
    expect(
      toNewEvent(valueFromEvent(event({ recurrence })), GYM.id).recurrence,
    ).toStrictEqual(recurrence);
  });
});

describe("patchOf: recurrence only when it changed (CAL-024 AC-2, Block 1)", () => {
  const SERIES = event({
    location: null,
    notes: null,
    recurrence: { freq: "weekly", until: "2026-11-30", tz: DEVICE_TZ },
  });
  const opened = () => valueFromEvent(SERIES);

  it("a series opened and not changed: {} - an equal recurrence is not a change", () => {
    expect(patchOf(SERIES, opened())).toStrictEqual({});
  });

  it("a series with a title change: { title } alone", () => {
    expect(patchOf(SERIES, { ...opened(), title: "Swim" })).toStrictEqual({
      title: "Swim",
    });
  });

  it('a series set to "Does not repeat": { recurrence: null }', () => {
    expect(patchOf(SERIES, { ...opened(), repeat: "none" })).toStrictEqual({
      recurrence: null,
    });
  });

  it("a series' end moved: the whole new recurrence", () => {
    expect(
      patchOf(SERIES, { ...opened(), repeatUntil: "2026-12-31" }),
    ).toStrictEqual({
      recurrence: { freq: "weekly", until: "2026-12-31", tz: DEVICE_TZ },
    });
  });

  it('a series set to end "Never": until null', () => {
    expect(patchOf(SERIES, { ...opened(), repeatEnds: "never" })).toStrictEqual(
      {
        recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
      },
    );
  });

  it("a series' freq changed: the new freq", () => {
    expect(patchOf(SERIES, { ...opened(), repeat: "daily" })).toStrictEqual({
      recurrence: { freq: "daily", until: "2026-11-30", tz: DEVICE_TZ },
    });
  });

  it("a series stored in another zone, opened and not changed: tz is compared too, so the patch re-zones it to the device's", () => {
    const elsewhere = event({
      location: null,
      notes: null,
      recurrence: { freq: "weekly", until: null, tz: OTHER_TZ },
    });
    expect(patchOf(elsewhere, valueFromEvent(elsewhere))).toStrictEqual({
      recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
    });
  });

  it("a one-off event made weekly: { recurrence }", () => {
    const original = event({ location: null, notes: null });
    expect(
      patchOf(original, { ...valueFromEvent(original), ...weekly(null) }),
    ).toStrictEqual({
      recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
    });
  });

  it("a one-off event left one-off: no recurrence key at all", () => {
    const original = event({ location: null, notes: null });
    const patch = patchOf(original, {
      ...valueFromEvent(original),
      title: "Swim",
    });
    expect("recurrence" in patch).toBe(false);
  });
});

describe("the stored zone is the device's at the time of saving (CAL-024 AC-2, Block 1)", () => {
  // Restored to the zone NAME in force before, never by deleting TZ (see
  // ConfirmPage.test.tsx's inZone: deleting leaves the last zone cached).
  function inZone<T>(tz: string, fn: () => T): T {
    const before =
      process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.TZ = tz;
    try {
      return fn();
    } finally {
      process.env.TZ = before;
    }
  }

  it.each(["Pacific/Auckland", "Europe/Rome"])(
    "with the device in %s, toNewEvent stores that zone - so no fixed zone can pass in both",
    (zone) => {
      const [device, stored] = inZone(zone, () => [
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        toNewEvent(timedValue(weekly(null)), GYM.id).recurrence?.tz,
      ]);
      // The instrument first: the zone switch took effect.
      expect(device).toBe(zone);
      expect(stored).toBe(device);
    },
  );
});

describe("validate with a cleared start date, all-day (CAL-100 AC-1, AC-2)", () => {
  // MECHANICAL (CAL-100 Contract, Block 4). A cleared <input type="date">
  // reports "", and "" is not a date: an all-day value whose start is cleared
  // gets the same answer the timed path gives, { end: END_ERROR }, and nothing
  // is thrown. toStrictEqual, so an extra key is a failure too.
  it("an all-day event with its start date cleared is refused with the end error, and nothing is thrown (AC-1)", () => {
    let errors: ReturnType<typeof validate> | undefined;
    expect(() => {
      errors = validate(allDayValue({ startDate: "", endDate: "2026-10-14" }));
    }).not.toThrow();
    expect(errors).toStrictEqual({ end: END_ERROR });
  });

  it("an all-day weekly series with its start date and its until date cleared gets both the end error and the series-end error (AC-2)", () => {
    expect(
      validate(
        allDayValue({ startDate: "", endDate: "2026-10-14", ...weekly("") }),
      ),
    ).toStrictEqual({ end: END_ERROR, repeatUntil: REPEAT_UNTIL_ERROR });
  });
});

describe("an all-day end date before the start, where the end date has no midnight (CAL-100 R-1)", () => {
  // CAL-100 R-1 (diff review round 1, Should fix 1). In Africa/Cairo the
  // clocks go from 00:00 to 01:00 on 2026-04-24 (tz 2026b), so that day has no
  // local midnight. An all-day event's end instant is the local midnight
  // AFTER its last day (CAL-009: [D 00:00, D+n 00:00), endsAt exclusive), so
  // ending on 2026-04-24 must end at 25 Apr 00:00 +03:00, which is
  // 2026-04-24T21:00:00.000Z - written out by hand, not computed with a date
  // library. And an end date one day before the start is refused there as
  // everywhere else.
  // Restored to the zone NAME in force before, never by deleting TZ, as the
  // CAL-024 block above does.
  function inZone<T>(tz: string, fn: () => T): T {
    const before =
      process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.TZ = tz;
    try {
      return fn();
    } finally {
      process.env.TZ = before;
    }
  }

  it("with the device in Africa/Cairo, an all-day event ending 24 Apr 2026 and starting 25 Apr 2026 is refused with the end error", () => {
    const [device, errors] = inZone("Africa/Cairo", () => [
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      validate(allDayValue({ startDate: "2026-04-25", endDate: "2026-04-24" })),
    ]);
    // The instrument first: the zone switch took effect.
    expect(device).toBe("Africa/Cairo");
    expect(errors).toStrictEqual({ end: END_ERROR });
  });

  // Rewritten in CAL-121's RED (Block 4): an all-day end is the UTC midnight
  // after the last day, so it no longer needs a local midnight to exist.
  it("with the device in Africa/Cairo, an all-day event whose last day is 24 Apr 2026 ends at 25 Apr 00:00Z, whatever Cairo's clock does that night", () => {
    const [device, endsAt] = inZone("Africa/Cairo", () => [
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      toInstants(
        allDayValue({ startDate: "2026-04-23", endDate: "2026-04-24" }),
      ).endsAt.toISOString(),
    ]);
    expect(device).toBe("Africa/Cairo");
    expect(endsAt).toBe("2026-04-25T00:00:00.000Z");
  });
});

// --- CAL-121 Contract, Blocks 3 to 5 -----------------------------------------
//
// MECHANICAL (AC-1, AC-2, AC-6) and SETTLED (AC-4: design principle 2, PO
// decision 4; Block 5's worked example read out). Every expected instant is
// written in UTC by hand. Every case that tells a stored row from a placed
// one, or the device's clock from the event's zone, sets the process zone
// itself (zoned) and uses one zone west of UTC and one east.

/** Block 3's example event: 4 Dec 02:00Z to 03:30Z, both zones Chicago -
 *  3 December 20:00 to 21:30 in Chicago, 4 December 11:00 in Tokyo. */
const chicagoEvening = (extra: Partial<Event> = {}) =>
  event({
    title: "Call",
    location: null,
    notes: null,
    startsAt: iso("2026-12-04T02:00:00.000Z"),
    endsAt: iso("2026-12-04T03:30:00.000Z"),
    startTz: CHICAGO,
    endTz: CHICAGO,
    ...extra,
  });

describe("CAL-121 AC-1: a new all-day event is saved by its dates (Block 4)", () => {
  it.each([CHICAGO, TOKYO])(
    "saved on a device in %s, 3 to 5 December is startDate 2026-12-03, endDate 2026-12-05, from 3 Dec 00:00Z to 6 Dec 00:00Z, both zones the device's",
    (zone) => {
      const made = zoned(zone, () => {
        const value = {
          ...newEventValue(
            new Date(2026, 11, 3),
            new Date(2026, 11, 4),
            true,
            GYM.id,
          ),
          title: "Trip",
          endDate: "2026-12-05",
        };
        return toNewEvent(value, GYM.id);
      });
      expect(made).toStrictEqual({
        title: "Trip",
        kindId: GYM.id,
        startsAt: iso("2026-12-03T00:00:00.000Z"),
        endsAt: iso("2026-12-06T00:00:00.000Z"),
        allDay: true,
        location: null,
        notes: null,
        origin: "manual",
        recurrence: null,
        captureJobId: null,
        startDate: "2026-12-03",
        endDate: "2026-12-05",
        startTz: zone,
        endTz: zone,
      });
    },
  );

  it.each([CHICAGO, TOKYO, LA])(
    "toInstants of an all-day 3 to 5 December on a device in %s is 3 Dec 00:00Z to 6 Dec 00:00Z: the device's zone is not read",
    (zone) => {
      expect(
        zoned(zone, () =>
          toInstants(
            allDayValue({ startDate: "2026-12-03", endDate: "2026-12-05" }),
          ),
        ),
      ).toStrictEqual({
        startsAt: iso("2026-12-03T00:00:00.000Z"),
        endsAt: iso("2026-12-06T00:00:00.000Z"),
      });
    },
  );

  it("a repeating all-day event is saved dated from its first save, its recurrence.tz the value's startTz", () => {
    const made = zoned(TOKYO, () =>
      toNewEvent(
        allDayValue({
          startDate: "2026-12-03",
          endDate: "2026-12-03",
          startTz: CHICAGO,
          endTz: CHICAGO,
          ...weekly(null),
        }),
        GYM.id,
      ),
    );
    expect([
      made.startsAt.toISOString(),
      made.endsAt.toISOString(),
      made.startDate,
      made.endDate,
      made.startTz,
      made.recurrence,
    ]).toStrictEqual([
      "2026-12-03T00:00:00.000Z",
      "2026-12-04T00:00:00.000Z",
      "2026-12-03",
      "2026-12-03",
      CHICAGO,
      { freq: "weekly", until: null, tz: CHICAGO },
    ]);
  });
});

describe("CAL-121 AC-2: a new timed event is saved in its zone (Block 4)", () => {
  it("Block 4's example: 14:00 to 15:00 on 3 December on a device in Chicago is 20:00Z to 21:00Z, both zones Chicago, no date key", () => {
    const made = zoned(CHICAGO, () =>
      toNewEvent(
        {
          ...newEventValue(
            new Date(2026, 11, 3, 14),
            new Date(2026, 11, 3, 15),
            false,
            GYM.id,
          ),
          title: "Swim",
        },
        GYM.id,
      ),
    );
    expect(made).toStrictEqual({
      title: "Swim",
      kindId: GYM.id,
      startsAt: iso("2026-12-03T20:00:00.000Z"),
      endsAt: iso("2026-12-03T21:00:00.000Z"),
      allDay: false,
      location: null,
      notes: null,
      origin: "manual",
      recurrence: null,
      captureJobId: null,
      startTz: CHICAGO,
      endTz: CHICAGO,
    });
  });

  it("a value in Chicago saved on a device in Tokyo: the instants are Chicago's wall times (20:00Z), not Tokyo's (05:00Z)", () => {
    const value = timedValue({
      startDate: "2026-12-03",
      startTime: "14:00",
      endDate: "2026-12-03",
      endTime: "15:00",
      startTz: CHICAGO,
      endTz: CHICAGO,
    });
    expect(zoned(TOKYO, () => toInstants(value))).toStrictEqual({
      startsAt: iso("2026-12-03T20:00:00.000Z"),
      endsAt: iso("2026-12-03T21:00:00.000Z"),
    });
  });

  it("each side by its own zone; a null zone is the device's clock and its key is absent from the new event", () => {
    const value = timedValue({
      title: "Flight",
      startDate: "2026-12-03",
      startTime: "14:00",
      endDate: "2026-12-04",
      endTime: "09:00",
      startTz: CHICAGO,
      endTz: null,
    });
    const made = zoned(TOKYO, () => toNewEvent(value, GYM.id));
    expect(made.startsAt).toStrictEqual(iso("2026-12-03T20:00:00.000Z"));
    // 4 December 09:00 on the device's (Tokyo's) clock.
    expect(made.endsAt).toStrictEqual(iso("2026-12-04T00:00:00.000Z"));
    expect(made.startTz).toBe(CHICAGO);
    expect("endTz" in made).toBe(false);
    expect("startDate" in made).toBe(false);
    expect("endDate" in made).toBe(false);
  });

  it("a wall time in Chicago's spring-forward gap (8 March 02:30) moves forward, as wallToInstant does: 08:30Z", () => {
    const value = timedValue({
      startDate: "2026-03-08",
      startTime: "02:30",
      endDate: "2026-03-08",
      endTime: "04:00",
      startTz: CHICAGO,
      endTz: CHICAGO,
    });
    expect(zoned(LA, () => toInstants(value))).toStrictEqual({
      startsAt: iso("2026-03-08T08:30:00.000Z"),
      endsAt: iso("2026-03-08T09:00:00.000Z"),
    });
  });

  it("never throws: a cleared end time with a zone gives an invalid end, the start still in its zone, and validate answers the end error", () => {
    const value = timedValue({
      startDate: "2026-12-03",
      startTime: "14:00",
      endDate: "2026-12-03",
      endTime: "",
      startTz: CHICAGO,
      endTz: CHICAGO,
    });
    zoned(TOKYO, () => {
      let got: ReturnType<typeof toInstants> | undefined;
      expect(() => {
        got = toInstants(value);
      }).not.toThrow();
      expect(got?.startsAt).toStrictEqual(iso("2026-12-03T20:00:00.000Z"));
      expect(Number.isNaN(got?.endsAt.getTime())).toBe(true);
      expect(validate(value)).toStrictEqual({ end: END_ERROR });
      expect(
        validate({ ...value, endTime: "15:00", endDate: "" }),
      ).toStrictEqual({ end: END_ERROR });
    });
  });

  it.each([CHICAGO, TOKYO])(
    "newEventValue on a device in %s carries that zone on both sides",
    (zone) => {
      const value = zoned(zone, () =>
        newEventValue(
          new Date(2026, 11, 3, 14),
          new Date(2026, 11, 3, 15),
          false,
          GYM.id,
        ),
      );
      expect([value.startTz, value.endTz]).toStrictEqual([zone, zone]);
    },
  );

  it("a repeating timed event's recurrence.tz is the value's startTz, not the device's", () => {
    const made = zoned(TOKYO, () =>
      toNewEvent(
        timedValue({ startTz: CHICAGO, endTz: CHICAGO, ...weekly(null) }),
        GYM.id,
      ),
    );
    expect(made.recurrence).toStrictEqual({
      freq: "weekly",
      until: null,
      tz: CHICAGO,
    });
  });
});

describe("CAL-121 valueFromEvent: the form shows an event in its own zone (Block 3)", () => {
  it.each([TOKYO, LA])(
    "Block 3's example on a device in %s: 3 December, 20:00 to 21:30, both zones Chicago",
    (zone) => {
      const value = zoned(zone, () => valueFromEvent(chicagoEvening()));
      expect(value).toStrictEqual({
        title: "Call",
        kindId: GYM.id,
        allDay: false,
        startDate: "2026-12-03",
        startTime: "20:00",
        endDate: "2026-12-03",
        endTime: "21:30",
        location: "",
        notes: "",
        repeat: "none",
        repeatEnds: "never",
        repeatUntil: "",
        // CAL-139 Block 1: the producers always carry the From key.
        from: "",
        startTz: CHICAGO,
        endTz: CHICAGO,
      });
    },
  );

  it("a zone this runtime does not know, or none, is null, and that side is read on the device's clock", () => {
    const value = zoned(TOKYO, () =>
      valueFromEvent(chicagoEvening({ startTz: "Mars/Olympus", endTz: null })),
    );
    expect([value.startTz, value.endTz]).toStrictEqual([null, null]);
    // 4 December 11:00 to 12:30 in Tokyo.
    expect([
      value.startDate,
      value.startTime,
      value.endDate,
      value.endTime,
    ]).toStrictEqual(["2026-12-04", "11:00", "2026-12-04", "12:30"]);
  });

  it.each([TOKYO, LA])(
    "a dated all-day event on a device in %s: its own dates, times 00:00, its zones - and the stored row and the placed row give the same value",
    (zone) => {
      zoned(zone, () => {
        const stored = event({
          title: "Trip",
          allDay: true,
          startsAt: iso("2026-12-03T00:00:00.000Z"),
          endsAt: iso("2026-12-06T00:00:00.000Z"),
          startDate: "2026-12-03",
          endDate: "2026-12-05",
          startTz: LA,
          endTz: LA,
        });
        const placedRow = {
          ...stored,
          startsAt: new Date(2026, 11, 3),
          endsAt: new Date(2026, 11, 6),
        };
        const value = valueFromEvent(stored);
        expect([
          value.allDay,
          value.startDate,
          value.startTime,
          value.endDate,
          value.endTime,
          value.startTz,
          value.endTz,
        ]).toStrictEqual([
          true,
          "2026-12-03",
          "00:00",
          "2026-12-05",
          "00:00",
          LA,
          LA,
        ]);
        expect(valueFromEvent(placedRow)).toStrictEqual(value);
      });
    },
  );
});

describe("CAL-121 AC-4: a timed event toggled to all day and back keeps its days in its own zone, and its zone (Block 5, worked)", () => {
  it.each([TOKYO, LA])(
    "on a device in %s: toggled to all day and saved, it is 3 December - the day it was on in Chicago",
    (zone) => {
      const patch = zoned(zone, () => {
        const original = chicagoEvening();
        return patchOf(original, setAllDay(valueFromEvent(original), true));
      });
      expect(patch).toStrictEqual({
        allDay: true,
        startsAt: iso("2026-12-03T00:00:00.000Z"),
        endsAt: iso("2026-12-04T00:00:00.000Z"),
        startDate: "2026-12-03",
        endDate: "2026-12-03",
      });
    },
  );

  it.each([TOKYO, LA])(
    "on a device in %s: that all-day event toggled back to timed, 20:00 to 21:30, is saved at Chicago's wall time (02:00Z), dates cleared, no zone key",
    (zone) => {
      const patch = zoned(zone, () => {
        const original = chicagoEvening({
          allDay: true,
          startsAt: iso("2026-12-03T00:00:00.000Z"),
          endsAt: iso("2026-12-04T00:00:00.000Z"),
          startDate: "2026-12-03",
          endDate: "2026-12-03",
        });
        return patchOf(original, {
          ...setAllDay(valueFromEvent(original), false),
          startTime: "20:00",
          endTime: "21:30",
        });
      });
      expect(patch).toStrictEqual({
        allDay: false,
        startsAt: iso("2026-12-04T02:00:00.000Z"),
        endsAt: iso("2026-12-04T03:30:00.000Z"),
        startDate: null,
        endDate: null,
      });
    },
  );
});

describe("CAL-121 patchOf: what a save of an existing event writes (Block 5)", () => {
  it.each([TOKYO, LA])(
    "A.2 on a device in %s: a dated all-day event with only its last day moved writes all four keys, at UTC midnights",
    (zone) => {
      const patch = zoned(zone, () => {
        const original = event({
          title: "Trip",
          allDay: true,
          startsAt: iso("2026-12-03T00:00:00.000Z"),
          endsAt: iso("2026-12-06T00:00:00.000Z"),
          startDate: "2026-12-03",
          endDate: "2026-12-05",
          startTz: LA,
          endTz: LA,
        });
        return patchOf(original, {
          ...valueFromEvent(original),
          endDate: "2026-12-06",
        });
      });
      expect(patch).toStrictEqual({
        startsAt: iso("2026-12-03T00:00:00.000Z"),
        endsAt: iso("2026-12-07T00:00:00.000Z"),
        startDate: "2026-12-03",
        endDate: "2026-12-06",
      });
    },
  );

  it("A.3: a timed event in Chicago opened in Tokyo with its end moved to 22:00 writes only endsAt, at Chicago's 22:00 (04:00Z)", () => {
    const patch = zoned(TOKYO, () => {
      const original = chicagoEvening();
      return patchOf(original, {
        ...valueFromEvent(original),
        endTime: "22:00",
      });
    });
    expect(patch).toStrictEqual({ endsAt: iso("2026-12-04T04:00:00.000Z") });
  });

  it("a timed series stored in Chicago (startTz = recurrence.tz), opened in Tokyo and saved unchanged: {} - no recurrence re-zoned to the device", () => {
    const patch = zoned(TOKYO, () => {
      const series = chicagoEvening({
        recurrence: { freq: "weekly", until: null, tz: CHICAGO },
      });
      return patchOf(series, valueFromEvent(series));
    });
    expect(patch).toStrictEqual({});
  });

  it("B: an all-day occurrence moved to the next day in the form writes the device's midnights, never a date key", () => {
    zoned(TOKYO, () => {
      const occurrence = event({
        title: "Bins",
        location: null,
        allDay: true,
        recurrence: { freq: "weekly", until: null, tz: LA },
        startTz: LA,
        endTz: LA,
        startsAt: new Date(2026, 11, 10),
        endsAt: new Date(2026, 11, 11),
        startDate: "2026-12-10",
        endDate: "2026-12-10",
        occurrenceDate: "2026-12-10",
      });
      expect(
        patchOf(occurrence, {
          ...valueFromEvent(occurrence),
          startDate: "2026-12-11",
          endDate: "2026-12-11",
        }),
      ).toStrictEqual({
        startsAt: new Date(2026, 11, 11),
        endsAt: new Date(2026, 11, 12),
      });
    });
  });
});

describe("CAL-121 AC-6: an existing all-day event opened and saved unchanged gives {} (Blocks 2, 5)", () => {
  // Block 2's rows. A: saved by this story's form in Los Angeles (UTC
  // midnights); B: saved by v1 in Los Angeles (LA midnights). "Placed" is
  // what the views hold: the device's midnights of the dates, built here by
  // hand with the local constructor (Block 0), not by placed().
  const rowA = () =>
    event({
      title: "Row A",
      location: null,
      allDay: true,
      startsAt: iso("2026-12-03T00:00:00.000Z"),
      endsAt: iso("2026-12-04T00:00:00.000Z"),
      startDate: "2026-12-03",
      endDate: "2026-12-03",
      startTz: LA,
      endTz: LA,
    });
  const rowB = () =>
    event({
      ...rowA(),
      title: "Row B",
      startsAt: iso("2026-12-03T08:00:00.000Z"),
      endsAt: iso("2026-12-04T08:00:00.000Z"),
    });
  const placedOf = (row: Event): Event => ({
    ...row,
    startsAt: new Date(2026, 11, 3),
    endsAt: new Date(2026, 11, 4),
  });

  it.each([
    ["row A stored", TOKYO, rowA],
    ["row A stored", LA, rowA],
    ["row A placed", TOKYO, () => placedOf(rowA())],
    ["row A placed", LA, () => placedOf(rowA())],
    ["row B stored", TOKYO, rowB],
    ["row B stored", LA, rowB],
    ["row B placed", TOKYO, () => placedOf(rowB())],
    ["row B placed", LA, () => placedOf(rowB())],
  ] as const)("%s, on a device in %s: {}", (_label, zone, make) => {
    const patch = zoned(zone, () => {
      const e = make();
      return patchOf(e, valueFromEvent(e));
    });
    expect(patch).toStrictEqual({});
  });

  it.each([
    // [device, the zone the series was saved in]
    [TOKYO, LA],
    [LA, TOKYO],
  ])(
    "a dated all-day series' placed occurrence, on a device in %s (series saved in %s): {}",
    (zone, savedIn) => {
      const patch = zoned(zone, () => {
        // As CAL-120's occurrencesIn places it: the occurrence's own dates
        // on the device's midnights, the series' zones and recurrence.
        const occurrence = event({
          title: "Bins",
          location: null,
          allDay: true,
          recurrence: { freq: "weekly", until: null, tz: savedIn },
          startTz: savedIn,
          endTz: savedIn,
          startsAt: new Date(2026, 11, 10),
          endsAt: new Date(2026, 11, 11),
          startDate: "2026-12-10",
          endDate: "2026-12-10",
          occurrenceDate: "2026-12-10",
        });
        return patchOf(occurrence, valueFromEvent(occurrence));
      });
      expect(patch).toStrictEqual({});
    },
  );
});

// CAL-123 Contract, Block 1 (AC-2, AC-3, AC-6). SETTLED, computed: every
// instant below is the one Block 1 lists, written out in UTC by hand, and
// every case that depends on the device zone sets it with `zoned`, which
// asserts the switch took. Block 9: the 33 existing patchOf call sites above
// were read in RED; each builds its value with valueFromEvent(original) or
// timedValue(), so none has a string zone the original lacks.

const NEW_YORK = "America/New_York";

/** Block 1's AC-2 example: 10 December 2026, 14:00 to 15:00 in Chicago. */
const chicagoAfternoon = (extra: Partial<Event> = {}) =>
  event({
    title: "Call",
    location: null,
    notes: null,
    startsAt: iso("2026-12-10T20:00:00.000Z"),
    endsAt: iso("2026-12-10T21:00:00.000Z"),
    startTz: CHICAGO,
    endTz: CHICAGO,
    ...extra,
  });

/** The four date and time strings of a value. */
const wall = (v: EventFormValue) => [
  v.startDate,
  v.startTime,
  v.endDate,
  v.endTime,
];

describe("CAL-123 deviceZone is exported and read per call (Block 1)", () => {
  it.each([CHICAGO, TOKYO])("on a device in %s it is that zone", (zone) => {
    expect(zoned(zone, () => deviceZone())).toBe(zone);
  });
});

describe("CAL-123 AC-2: changing the start zone keeps the wall time and moves the instants (Block 1)", () => {
  it("Chicago 14:00 to 15:00 on 10 December, start zone set to Tokyo with Same ticked: both zones Tokyo, the same four strings, instants 05:00Z and 06:00Z", () => {
    zoned(CHICAGO, () => {
      const opened = valueFromEvent(chicagoAfternoon());
      expect(wall(opened)).toStrictEqual([
        "2026-12-10",
        "14:00",
        "2026-12-10",
        "15:00",
      ]);
      const changed = setStartZone(opened, TOKYO, true);
      expect(changed).toStrictEqual({
        ...opened,
        startTz: TOKYO,
        endTz: TOKYO,
      });
      expect(toInstants(changed)).toStrictEqual({
        startsAt: iso("2026-12-10T05:00:00.000Z"),
        endsAt: iso("2026-12-10T06:00:00.000Z"),
      });
    });
  });

  it("with Same unticked only startTz changes; endTz and every other field stay", () => {
    zoned(CHICAGO, () => {
      const opened = valueFromEvent(chicagoAfternoon());
      expect(setStartZone(opened, TOKYO, false)).toStrictEqual({
        ...opened,
        startTz: TOKYO,
      });
    });
  });

  it("a value with no zones of its own gets the chosen zone on both sides with Same ticked", () => {
    const changed = setStartZone(timedValue(), TOKYO, true);
    expect(changed).toStrictEqual({
      ...timedValue(),
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });

  it("AC-2's save: patchOf(original, changed) is exactly the two Tokyo instants and both zone keys", () => {
    const patch = zoned(CHICAGO, () => {
      const original = chicagoAfternoon();
      return patchOf(
        original,
        setStartZone(valueFromEvent(original), TOKYO, true),
      );
    });
    expect(patch).toStrictEqual({
      startsAt: iso("2026-12-10T05:00:00.000Z"),
      endsAt: iso("2026-12-10T06:00:00.000Z"),
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });
});

describe("CAL-123 AC-3: changing the end zone changes only the end zone (Block 1)", () => {
  it("setEndZone on the Tokyo value with New York: endTz New York, startTz still Tokyo, nothing else", () => {
    zoned(CHICAGO, () => {
      const tokyo = setStartZone(
        valueFromEvent(chicagoAfternoon()),
        TOKYO,
        true,
      );
      expect(setEndZone(tokyo, NEW_YORK)).toStrictEqual({
        ...tokyo,
        endTz: NEW_YORK,
      });
    });
  });

  it("saved: the end zone alone changed writes endsAt (15:00 New York, 20:00Z) and endTz, and no start key", () => {
    const patch = zoned(CHICAGO, () => {
      const original = chicagoAfternoon();
      return patchOf(original, setEndZone(valueFromEvent(original), NEW_YORK));
    });
    expect(patch).toStrictEqual({
      endsAt: iso("2026-12-10T20:00:00.000Z"),
      endTz: NEW_YORK,
    });
  });
});

describe("CAL-123 patchOf: when a zone key is written (Block 1)", () => {
  it("a string value zone different from the original's makes a key; a null value zone never does", () => {
    zoned(CHICAGO, () => {
      const original = chicagoAfternoon();
      const opened = valueFromEvent(original);
      // The presence: a string zone the original does not have.
      expect(
        patchOf(original, { ...opened, startTz: CHICAGO, endTz: TOKYO }),
      ).toStrictEqual({
        endsAt: iso("2026-12-10T06:00:00.000Z"),
        endTz: TOKYO,
      });
      // The absence: null zones read on the device's clock (Chicago), so the
      // instants are unchanged and no zone key appears.
      expect(
        patchOf(original, { ...opened, startTz: null, endTz: null }),
      ).toStrictEqual({});
    });
  });

  it("an original stored with no zone, given the device's zone in the value: the key is written, the instants are not", () => {
    const patch = zoned(CHICAGO, () => {
      // As a row saved before CAL-118 reads: no zone key at all.
      const original = event({
        title: "Call",
        location: null,
        notes: null,
        startsAt: iso("2026-12-10T20:00:00.000Z"),
        endsAt: iso("2026-12-10T21:00:00.000Z"),
      });
      expect("startTz" in original).toBe(false);
      return patchOf(original, {
        ...valueFromEvent(original),
        startTz: CHICAGO,
        endTz: CHICAGO,
      });
    });
    expect(patch).toStrictEqual({ startTz: CHICAGO, endTz: CHICAGO });
  });

  it("allDay is not read: a zone changed and then hidden by All day is still saved", () => {
    const patch = zoned(CHICAGO, () => {
      const original = chicagoAfternoon();
      return patchOf(
        original,
        setAllDay(setStartZone(valueFromEvent(original), TOKYO, true), true),
      );
    });
    expect(patch).toStrictEqual({
      allDay: true,
      startsAt: iso("2026-12-10T00:00:00.000Z"),
      endsAt: iso("2026-12-11T00:00:00.000Z"),
      startDate: "2026-12-10",
      endDate: "2026-12-10",
      startTz: TOKYO,
      endTz: TOKYO,
    });
  });

  it("never for an occurrence: the same zone change on an occurrence of a series writes no zone key, where the one-off writes both", () => {
    zoned(CHICAGO, () => {
      const oneOff = chicagoAfternoon();
      const occurrence = chicagoAfternoon({
        recurrence: { freq: "weekly", until: null, tz: CHICAGO },
        occurrenceDate: "2026-12-10",
      });
      const oneOffPatch = patchOf(
        oneOff,
        setStartZone(valueFromEvent(oneOff), TOKYO, true),
      );
      expect([oneOffPatch.startTz, oneOffPatch.endTz]).toStrictEqual([
        TOKYO,
        TOKYO,
      ]);
      const occurrencePatch = patchOf(
        occurrence,
        setStartZone(valueFromEvent(occurrence), TOKYO, true),
      );
      expect("startTz" in occurrencePatch).toBe(false);
      expect("endTz" in occurrencePatch).toBe(false);
    });
  });
});

describe("CAL-123 moveStart works on instants in the value's own zones (Block 1)", () => {
  it("device Tokyo, both zones Chicago, 7 March 22:00 to 8 March 01:00 (three real hours across Chicago's spring-forward), start moved to 8 March 00:00: the end is 04:00, not the device clock's 03:00", () => {
    const value = timedValue({
      startDate: "2026-03-07",
      startTime: "22:00",
      endDate: "2026-03-08",
      endTime: "01:00",
      startTz: CHICAGO,
      endTz: CHICAGO,
    });
    const moved = zoned(TOKYO, () => moveStart(value, "2026-03-08", "00:00"));
    expect(moved).toStrictEqual({
      ...value,
      startDate: "2026-03-08",
      startTime: "00:00",
      endDate: "2026-03-08",
      endTime: "04:00",
    });
  });

  // Statement of intent, not a control (Block 1): today's device-clock
  // arithmetic gives the same 19:40, so this passes on arrival. Earned in
  // GATES by writing the new end back in the START zone (it then reads
  // 16:40) - see the handoff.
  it("the flight, 10:05 Los Angeles to 18:40 New York on 10 December, moved to an 11:05 start ends at 19:40 New York", () => {
    const value = timedValue({
      startDate: "2026-12-10",
      startTime: "10:05",
      endDate: "2026-12-10",
      endTime: "18:40",
      startTz: LA,
      endTz: NEW_YORK,
    });
    const moved = zoned(CHICAGO, () => moveStart(value, "2026-12-10", "11:05"));
    expect(moved).toStrictEqual({
      ...value,
      startTime: "11:05",
      endDate: "2026-12-10",
      endTime: "19:40",
    });
  });
});

describe("CAL-123 AC-6: the end error is judged on instants, each side in its zone (Block 1; passes on arrival, DV-2)", () => {
  const flight = (
    start: [string, string],
    end: [string, string],
  ): EventFormValue =>
    timedValue({
      startDate: "2026-12-10",
      startTime: start[0],
      startTz: start[1],
      endDate: "2026-12-10",
      endTime: end[0],
      endTz: end[1],
    });

  it.each([CHICAGO, TOKYO])(
    "on a device in %s: 10:05 Los Angeles to 18:40 New York has no end error (the criterion's example)",
    (zone) => {
      const value = flight(["10:05", LA], ["18:40", NEW_YORK]);
      expect(zoned(zone, () => validate(value).end)).toBeUndefined();
    },
  );

  it.each([CHICAGO, TOKYO])(
    "on a device in %s: 23:00 Tokyo (14:00Z) to 10:00 Los Angeles (18:00Z) has no end error, though the end's wall time is before the start's",
    (zone) => {
      const value = flight(["23:00", TOKYO], ["10:00", LA]);
      expect(zoned(zone, () => validate(value).end)).toBeUndefined();
    },
  );

  it.each([CHICAGO, TOKYO])(
    "on a device in %s: 10:00 Los Angeles (18:00Z) to 12:00 New York (17:00Z) is the end error, though the end's wall time is after the start's",
    (zone) => {
      const value = flight(["10:00", LA], ["12:00", NEW_YORK]);
      expect(zoned(zone, () => validate(value).end)).toBe(END_ERROR);
    },
  );
});

// CAL-130 Contract Block 4. The rule type widens to v2 (`"monthly"` and four
// optional keys); the v1 form makes the smallest change that cannot destroy a
// rule. Every event below is read from a stored row through `toEvent`, as the
// app reads it, and every rule's tz is the row's start_tz (Europe/London), so
// a title-only edit is the only change the form could see.

/** Block 1's every-key rule. */
const EVERY_KEY_RULE = {
  freq: "weekly",
  interval: 2,
  byWeekday: [1, 4],
  monthly: "last",
  until: "2027-06-30",
  count: 10,
  tz: "Europe/London",
};

const LAST_FRIDAY_RULE = {
  freq: "monthly",
  monthly: "last",
  until: null,
  tz: "Europe/London",
};

/** Block 2's AC-3 list: rules the parser refuses. */
const MALFORMED_RULES: [string, Record<string, unknown>][] = [
  ['an unknown freq ("hourly")', { freq: "hourly", until: null, tz: "UTC" }],
  ["an interval of 0", { freq: "weekly", interval: 0, until: null, tz: "UTC" }],
  [
    "a byWeekday entry of 9",
    { freq: "weekly", byWeekday: [1, 9], until: null, tz: "UTC" },
  ],
  ["a count of 0", { freq: "weekly", count: 0, until: null, tz: "UTC" }],
  ["a count of null", { freq: "weekly", count: null, until: null, tz: "UTC" }],
  [
    'a monthly value "first"',
    { freq: "monthly", monthly: "first", until: null, tz: "UTC" },
  ],
];

const stored = (recurrence: Record<string, unknown>): Event =>
  toEvent({
    ...eventRowFull,
    recurrence: recurrence as EventRow["recurrence"],
  });

describe("CAL-130 Block 4: a monthly series in the v1 form", () => {
  it('opens with repeat "monthly", and a title-only edit saves only the title', () => {
    const event = stored(LAST_FRIDAY_RULE);
    expect(valueFromEvent(event).repeat).toBe("monthly");
    expect(
      patchOf(event, { ...valueFromEvent(event), title: "x" }),
    ).toStrictEqual({ title: "x" });
  });

  it('the Repeat helper for "monthly" reads "Every month"', () => {
    expect(repeatHelper(timedValue({ repeat: "monthly" }))).toBe("Every month");
  });
});

describe("CAL-130 AC-3: saving some other field does not overwrite a malformed stored rule (Block 4)", () => {
  it.each(MALFORMED_RULES)(
    "%s: a title-only edit patches only the title, and no recurrence column is sent",
    (_, rule) => {
      const event = stored(rule);
      const patch = patchOf(event, { ...valueFromEvent(event), title: "x" });
      expect(patch).toStrictEqual({ title: "x" });
      expect(fromEventPatch(patch)).toStrictEqual({ title: "x" });
    },
  );

  it("the every-key rule: a title-only edit patches only the title", () => {
    const event = stored(EVERY_KEY_RULE);
    const patch = patchOf(event, { ...valueFromEvent(event), title: "x" });
    expect(patch).toStrictEqual({ title: "x" });
    expect(fromEventPatch(patch)).toStrictEqual({ title: "x" });
  });
});

// CAL-139 Contract, Blocks 0 and 1 (AC-2, AC-4, AC-7; the domain half of
// AC-3). MECHANICAL: To IS `location`, From is `details.from`, and the domain
// functions read and write From the same way for every kind - only the form
// decides what is shown. A flight kind is decided by its booking type, never
// its name, so the flight kind here is "Kind 8" with the flight template and
// a kind NAMED "Flights" has none (Block 0).

const FLIGHT_KIND = kind(8, "Kind 8", { template: "flight" });
const NAMED_FLIGHTS = kind(9, "Flights", { template: null });

/** A flight: kind 8, To (location) "JFK", the stored From as given. */
const flightEvent = (extra: Partial<Event> = {}): Event =>
  event({
    title: "Flight home",
    kindId: FLIGHT_KIND.id,
    location: "JFK",
    details: { from: "SFO" },
    ...extra,
  });

describe("CAL-139 fromOf: the stored From (Block 1)", () => {
  it.each([
    ["{ from: 'SFO' }", { from: "SFO" }, "SFO"],
    ["null", null, ""],
    ["undefined", undefined, ""],
    ["{}", {}, ""],
    ["{ from: 7 }", { from: 7 }, ""],
    ["{ from: null }", { from: null }, ""],
    [
      "{ from: '  SFO ' } (as stored, not trimmed)",
      { from: "  SFO " },
      "  SFO ",
    ],
    ["{ from: 'SFO', gate: 'B4' }", { from: "SFO", gate: "B4" }, "SFO"],
  ])(
    "details %s: fromOf reads the From the row expects",
    (_name, details, expected) => {
      expect(fromOf(details)).toBe(expected);
    },
  );
});

describe("CAL-139 hasFromField: a flight kind is decided by its booking type, never its name (Blocks 0, 1)", () => {
  it.each([
    ['"Kind 8" with the flight template', FLIGHT_KIND, true],
    ['a kind NAMED "Flights" with no template', NAMED_FLIGHTS, false],
    ["a hotel kind", kind(10, "Kind 10", { template: "hotel" }), false],
    ["a movie kind", kind(11, "Kind 11", { template: "movie" }), false],
    ["a kind with no template key at all", GYM, false],
    [
      'a template the registry does not know ("Flight", capitalised)',
      kind(12, "Kind 12", { template: "Flight" }),
      false,
    ],
    ["no kind (removed, or not in the list)", undefined, false],
  ])("%s: hasFromField is the row's answer", (_name, k, expected) => {
    expect(hasFromField(k)).toBe(expected);
  });
});

describe("CAL-139 addFromToNotes: the line Add to notes appends (Block 4)", () => {
  it.each([
    ["", "SFO", "From: SFO"],
    ["   \n", "SFO", "From: SFO"],
    ["Window seat", "SFO", "Window seat\n\nFrom: SFO"],
    ["Window seat\n", "SFO", "Window seat\n\nFrom: SFO"],
    ["Window seat\n\nFrom: SFO", "SFO", "Window seat\n\nFrom: SFO"],
    ["From: SFO\nWindow seat", "SFO", "From: SFO\nWindow seat\n\nFrom: SFO"],
    [
      "Window seat",
      "San Francisco (SFO)",
      "Window seat\n\nFrom: San Francisco (SFO)",
    ],
  ])("notes %j, From %j gives %j", (notes, from, expected) => {
    expect(addFromToNotes(notes, from)).toBe(expected);
  });
});

describe("CAL-139 the producers carry From (Block 1)", () => {
  it("valueFromEvent reads details.from into from, and keeps To as location", () => {
    const value = valueFromEvent(flightEvent());
    expect(value.from).toBe("SFO");
    expect(value.location).toBe("JFK");
  });

  it.each([
    ["null", null],
    ["{}", {}],
    ["{ from: 7 }", { from: 7 }],
  ])(
    'valueFromEvent of details %s has from "", as an own key',
    (_name, details) => {
      const value = valueFromEvent(flightEvent({ details }));
      expect(Object.hasOwn(value, "from")).toBe(true);
      expect(value.from).toBe("");
    },
  );

  it('valueFromEvent of an event with no details key has from "", as an own key', () => {
    const value = valueFromEvent(event());
    expect(Object.hasOwn(value, "from")).toBe(true);
    expect(value.from).toBe("");
  });

  it("valueFromEvent keeps a stored From exactly as stored, not trimmed", () => {
    expect(
      valueFromEvent(flightEvent({ details: { from: " SFO " } })).from,
    ).toBe(" SFO ");
  });

  it('newEventValue has from "", as an own key, for any kind', () => {
    const value = newEventValue(
      oct(15, 14),
      oct(15, 15),
      false,
      FLIGHT_KIND.id,
    );
    expect(Object.hasOwn(value, "from")).toBe(true);
    expect(value.from).toBe("");
  });
});

describe("CAL-139 AC-2: From SFO and To JFK saved are location JFK and details.from SFO (Block 1)", () => {
  it("toNewEvent of a flight value with From SFO and To JFK: location JFK, details { from: SFO }, and no other new key", () => {
    const made = toNewEvent(
      timedValue({
        title: "Flight home",
        kindId: FLIGHT_KIND.id,
        location: "JFK",
        from: "SFO",
      }),
      FLIGHT_KIND.id,
    );
    expect(made).toStrictEqual({
      title: "Flight home",
      kindId: FLIGHT_KIND.id,
      startsAt: oct(14, 9, 0),
      endsAt: oct(14, 10, 30),
      allDay: false,
      location: "JFK",
      notes: null,
      origin: "manual",
      recurrence: null,
      captureJobId: null,
      details: { from: "SFO" },
    });
  });

  it("a non-blank From is stored as typed, untrimmed, as Location is", () => {
    const made = toNewEvent(
      timedValue({ kindId: FLIGHT_KIND.id, location: " JFK", from: " SFO " }),
      FLIGHT_KIND.id,
    );
    expect(made.details).toStrictEqual({ from: " SFO " });
    expect(made.location).toBe(" JFK");
  });

  it.each([
    ['""', ""],
    ['"   " (blank)', "   "],
    ["absent", undefined],
  ])("a From of %s adds no details key at all, not null", (_name, from) => {
    const value =
      from === undefined
        ? timedValue({ kindId: FLIGHT_KIND.id, location: "JFK" })
        : timedValue({ kindId: FLIGHT_KIND.id, location: "JFK", from });
    const made = toNewEvent(value, FLIGHT_KIND.id);
    expect(Object.hasOwn(made, "details")).toBe(false);
  });

  it("the domain does not know the kind: a From typed under a flight kind and then a non-flight kind is created WITH its From (Block 0)", () => {
    const made = toNewEvent(
      timedValue({ kindId: GYM.id, location: "JFK", from: "SFO" }),
      GYM.id,
    );
    expect(made.details).toStrictEqual({ from: "SFO" });
    expect(made.location).toBe("JFK");
  });

  it("patchOf of a flight with no place yet, From SFO and To JFK entered: exactly { location: JFK, details: { from: SFO } }", () => {
    const original = flightEvent({ location: null, details: null });
    expect(
      patchOf(original, {
        ...valueFromEvent(original),
        location: "JFK",
        from: "SFO",
      }),
    ).toStrictEqual({ location: "JFK", details: { from: "SFO" } });
  });

  it("the saved row read back: valueFromEvent of the event the patch made has from SFO and location JFK", () => {
    const original = flightEvent({ location: null, details: null });
    const patch = patchOf(original, {
      ...valueFromEvent(original),
      location: "JFK",
      from: "SFO",
    });
    const saved = valueFromEvent({ ...original, ...patch });
    expect([saved.location, saved.from]).toStrictEqual(["JFK", "SFO"]);
  });
});

describe("CAL-139 patchOf: when and how details is written (Block 1)", () => {
  it("From SFO -> OAK with another details key: the whole object, the other key kept", () => {
    const original = flightEvent({ details: { from: "SFO", gate: "B4" } });
    expect(
      patchOf(original, { ...valueFromEvent(original), from: "OAK" }),
    ).toStrictEqual({ details: { from: "OAK", gate: "B4" } });
  });

  it("From cleared with another details key: the from key removed, the other kept", () => {
    const original = flightEvent({ details: { from: "SFO", gate: "B4" } });
    expect(
      patchOf(original, { ...valueFromEvent(original), from: "" }),
    ).toStrictEqual({ details: { gate: "B4" } });
  });

  it.each([
    ['""', ""],
    ['"   " (blank)', "   "],
  ])(
    "From %s on details { from: SFO }: details {}, never null",
    (_name, from) => {
      const original = flightEvent({ details: { from: "SFO" } });
      expect(
        patchOf(original, { ...valueFromEvent(original), from }),
      ).toStrictEqual({ details: {} });
    },
  );

  it("a blank From on an event whose details is null writes no details key", () => {
    const original = flightEvent({ details: null });
    const patch = patchOf(original, {
      ...valueFromEvent(original),
      from: "  ",
    });
    expect(Object.hasOwn(patch, "details")).toBe(false);
  });

  it("an occurrence may change its From: the same rule, details written (AC-6's patch)", () => {
    const original = flightEvent({
      occurrenceDate: "2026-10-14",
      recurrence: {
        freq: "weekly",
        until: null,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    expect(
      patchOf(original, { ...valueFromEvent(original), from: "OAK" }),
    ).toStrictEqual({ details: { from: "OAK" } });
  });

  it("the domain does not know the kind: a changed From under a non-flight kind is still written (Block 0)", () => {
    const original = event({ kindId: GYM.id, details: { from: "SFO" } });
    expect(
      patchOf(original, { ...valueFromEvent(original), from: "OAK" }),
    ).toStrictEqual({ details: { from: "OAK" } });
  });

  it("a value with no from key at all is a blank From: on details { from: SFO } it clears it", () => {
    const original = flightEvent({ details: { from: "SFO" } });
    const { from: _dropped, ...withoutFrom } = valueFromEvent(original);
    expect(patchOf(original, withoutFrom)).toStrictEqual({ details: {} });
  });
});

// AC-7 passes on arrival: today's patchOf never names `details`. DV-2
// (Owner: GATES) earns it by making the From comparison always-false.
describe("CAL-139 AC-7: a flight opened and saved with no change gives {} (Block 1; passes on arrival, DV-2)", () => {
  it.each([
    ["null", { details: null }],
    ["absent", {}],
    ["{}", { details: {} }],
    ["{ from: SFO }", { details: { from: "SFO" } }],
    ["{ from: SFO, gate: B4 }", { details: { from: "SFO", gate: "B4" } }],
  ])("details %s: patchOf(e, valueFromEvent(e)) is {}", (_name, extra) => {
    const { details: _stored, ...base } = flightEvent();
    const e: Event = { ...base, ...extra };
    expect(patchOf(e, valueFromEvent(e))).toStrictEqual({});
  });
});

describe("CAL-139 AC-4 after saving: a flight moved to a non-flight kind keeps its From (Blocks 1, 7)", () => {
  it("the patch is { kindId } alone, and the saved row's value still has from SFO and location JFK", () => {
    const original = flightEvent();
    const patch = patchOf(original, {
      ...valueFromEvent(original),
      kindId: GYM.id,
    });
    expect(patch).toStrictEqual({ kindId: GYM.id });
    const saved: Event = { ...original, ...patch };
    const reopened = valueFromEvent(saved);
    expect([reopened.kindId, reopened.location, reopened.from]).toStrictEqual([
      GYM.id,
      "JFK",
      "SFO",
    ]);
  });

  it("and moved back to a flight kind: the patch is { kindId } alone and From is SFO again", () => {
    const saved = flightEvent({ kindId: GYM.id });
    const patch = patchOf(saved, {
      ...valueFromEvent(saved),
      kindId: FLIGHT_KIND.id,
    });
    expect(patch).toStrictEqual({ kindId: FLIGHT_KIND.id });
    expect(valueFromEvent({ ...saved, ...patch }).from).toBe("SFO");
  });
});
