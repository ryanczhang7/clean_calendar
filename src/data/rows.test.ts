import { describe, expect, test } from "vitest";
import {
  asKindTemplate,
  detailLabelsFor,
  eventFieldsFor,
  GENERAL_DETAIL_LABELS,
} from "../../shared/kindTemplates";
import {
  reminderFull,
  reminderNulls,
  reminderRowFull,
  reminderRowNulls,
} from "../test/realtime-fixtures";
import { roundTripMismatches } from "../test/roundtrip";
import {
  eventFull,
  eventNulls,
  eventRowFull,
  eventRowNulls,
  kindFull,
  kindNulls,
  kindRowFull,
  kindRowNulls,
  overrideFull,
  overrideNulls,
  overrideRowFull,
  overrideRowNulls,
} from "../test/rows-fixtures";
import {
  fromEvent,
  fromEventOverride,
  fromEventOverridePatch,
  fromEventPatch,
  fromKind,
  fromKindPatch,
  fromNewEvent,
  fromNewEventOverride,
  fromNewKind,
  fromNewReminder,
  fromReminderPatch,
  toEvent,
  toEventOverride,
  toKind,
  toReminder,
} from "./rows";

const EVENT_INSTANTS = ["starts_at", "ends_at"] as const;

describe("kinds rows map to camelCase domain objects and back (AC-1)", () => {
  test("a full kinds row maps to the camelCase Kind with every column", () => {
    expect(toKind(kindRowFull)).toStrictEqual(kindFull);
  });

  test("a kinds row with every nullable column null maps to nulls", () => {
    expect(toKind(kindRowNulls)).toStrictEqual(kindNulls);
  });

  test("bookkeeping stamps stay the server's exact strings, microseconds and +00:00 included", () => {
    const kind = toKind(kindRowFull);
    expect(kind.updatedAt).toBe("2026-10-14T09:15:02.123456+00:00");
    expect(kind.createdAt).toBe("2026-10-01T08:00:00.654321+00:00");
    expect(kind.deletedAt).toBe("2026-10-14T09:15:02.123456+00:00");
    expect(kind.updatedAt).not.toBeInstanceOf(Date);
  });

  test.each([
    ["full", kindRowFull],
    ["nulls", kindRowNulls],
  ])(
    "a %s kinds row survives fromKind(toKind(row)) byte for byte",
    (_, row) => {
      expect(roundTripMismatches(row, fromKind(toKind(row)), [])).toStrictEqual(
        [],
      );
    },
  );
});

describe("events rows map to camelCase domain objects and back (AC-1)", () => {
  test("a full events row maps to the camelCase Event with Date event times", () => {
    expect(toEvent(eventRowFull)).toStrictEqual(eventFull);
  });

  test("an events row with every nullable column null maps to nulls", () => {
    expect(toEvent(eventRowNulls)).toStrictEqual(eventNulls);
  });

  test("event times are Date instances; the stamps are strings, not Dates", () => {
    const event = toEvent(eventRowFull);
    expect(event.startsAt).toBeInstanceOf(Date);
    expect(event.endsAt).toBeInstanceOf(Date);
    expect(event.startsAt.getTime()).toBe(Date.parse("2026-10-20T09:00:00Z"));
    expect(event.endsAt.getTime()).toBe(Date.parse("2026-10-20T10:30:00Z"));
    expect(event.updatedAt).toBe("2026-10-14T09:15:02.123456+00:00");
    expect(event.updatedAt).not.toBeInstanceOf(Date);
    expect(event.createdAt).not.toBeInstanceOf(Date);
    expect(event.deletedAt).not.toBeInstanceOf(Date);
  });

  test.each([
    ["full", eventRowFull],
    ["nulls", eventRowNulls],
  ])(
    "a %s events row survives fromEvent(toEvent(row)): byte for byte, event times as instants",
    (_, row) => {
      expect(
        roundTripMismatches(row, fromEvent(toEvent(row)), EVENT_INSTANTS),
      ).toStrictEqual([]);
    },
  );

  test("fromEvent writes the event times as toISOString()", () => {
    const row = fromEvent(eventFull);
    expect(row.starts_at).toBe("2026-10-20T09:00:00.000Z");
    expect(row.ends_at).toBe("2026-10-20T10:30:00.000Z");
  });

  test("a recurrence with no end date survives the round trip", () => {
    const row = {
      ...eventRowFull,
      recurrence: { freq: "yearly", until: null, tz: "UTC" },
    };
    expect(toEvent(row).recurrence).toStrictEqual({
      freq: "yearly",
      until: null,
      tz: "UTC",
    });
    expect(
      roundTripMismatches(row, fromEvent(toEvent(row)), EVENT_INSTANTS),
    ).toStrictEqual([]);
  });

  test.each(["daily", "yearly"] as const)(
    "a %s recurrence is kept exactly and survives the round trip (CAL-035 AC-3)",
    (freq) => {
      const recurrence = { freq, until: null, tz: "Europe/London" };
      const row = { ...eventRowFull, recurrence };
      expect(toEvent(row).recurrence).toStrictEqual({
        freq,
        until: null,
        tz: "Europe/London",
      });
      expect(
        roundTripMismatches(row, fromEvent(toEvent(row)), EVENT_INSTANTS),
      ).toStrictEqual([]);
    },
  );

  test.each([
    // CAL-130 Block 5: "monthly" is a frequency now; an unknown one is "hourly".
    ["an unknown freq", { freq: "hourly", until: null, tz: "UTC" }],
    ["a missing tz", { freq: "daily", until: null }],
    ["a non-string tz", { freq: "daily", until: null, tz: 1 }],
    ["a missing freq", { until: null, tz: "UTC" }],
    ["a bare string", "weekly"],
    ["a number", 7],
    ["an array", [{ freq: "daily", until: null, tz: "UTC" }]],
  ])(
    "a malformed recurrence (%s) maps to null and does not throw",
    (_, recurrence) => {
      const row = { ...eventRowFull, recurrence };
      expect(toEvent(row).recurrence).toBeNull();
    },
  );
});

// CAL-130 Contract Block 2. The row mapping reads a stored rule through the
// one parser (shared/recurrence.ts) and writes `event.recurrence` back as it
// is. "Mapped and back" is fromEvent(toEvent(row)) (## Notes, Testability).

/** Block 1's every-key rule: both ends, every v2 key. */
const EVERY_KEY_RULE = {
  freq: "weekly",
  interval: 2,
  byWeekday: [1, 4],
  monthly: "last",
  until: "2027-06-30",
  count: 10,
  tz: "Europe/London",
};

const MONTHLY_NTH_RULE = {
  freq: "monthly",
  interval: 3,
  monthly: "nth",
  count: 12,
  until: null,
  tz: "America/Chicago",
};

describe("a v2 rule survives the row mapping whole (CAL-130 AC-1, Block 2)", () => {
  test.each([
    ["the every-key rule", EVERY_KEY_RULE],
    ["every 3 months on the nth weekday, 12 times", MONTHLY_NTH_RULE],
  ])(
    "%s: toEvent keeps every key, and fromEvent(toEvent(row)) writes back what was stored",
    (_, rule) => {
      const row = { ...eventRowFull, recurrence: rule };
      expect(toEvent(row).recurrence).toStrictEqual(rule);
      expect(
        roundTripMismatches(row, fromEvent(toEvent(row)), EVENT_INSTANTS),
      ).toStrictEqual([]);
    },
  );
});

describe("a v1 rule is written back unchanged, key for key (CAL-130 AC-2, Block 2)", () => {
  test.each([
    ["daily", { tz: "UTC", freq: "daily", until: null }],
    [
      "weekly with an until",
      { tz: "Europe/London", freq: "weekly", until: "2026-12-31" },
    ],
    ["yearly", { tz: "America/Chicago", freq: "yearly", until: null }],
  ])(
    "a v1 %s rule maps and writes back with exactly freq, tz and until",
    (_, rule) => {
      const row = { ...eventRowFull, recurrence: rule };
      expect(toEvent(row).recurrence).toStrictEqual(rule);
      const back = fromEvent(toEvent(row));
      expect(roundTripMismatches(row, back, EVENT_INSTANTS)).toStrictEqual([]);
      expect(
        Object.keys(back.recurrence as Record<string, unknown>).sort(),
      ).toStrictEqual(["freq", "tz", "until"]);
    },
  );
});

describe("a malformed rule keeps the event, shown as not repeating (CAL-130 AC-3, Block 2)", () => {
  test.each([
    ['an unknown freq ("hourly")', { freq: "hourly", until: null, tz: "UTC" }],
    [
      "an interval of 0",
      { freq: "weekly", interval: 0, until: null, tz: "UTC" },
    ],
    [
      "a byWeekday entry of 9",
      { freq: "weekly", byWeekday: [1, 9], until: null, tz: "UTC" },
    ],
    ["a count of 0", { freq: "weekly", count: 0, until: null, tz: "UTC" }],
    [
      "a count of null",
      { freq: "weekly", count: null, until: null, tz: "UTC" },
    ],
    [
      'a monthly value "first"',
      { freq: "monthly", monthly: "first", until: null, tz: "UTC" },
    ],
  ])(
    "%s: toEvent does not throw, every other field is as stored, and recurrence is null",
    (_, rule) => {
      const row = { ...eventRowFull, recurrence: rule };
      expect(toEvent(row)).toStrictEqual({ ...eventFull, recurrence: null });
    },
  );
});

describe("event_overrides rows map to camelCase domain objects and back (AC-1)", () => {
  test("a full event_overrides row maps to the camelCase EventOverride", () => {
    expect(toEventOverride(overrideRowFull)).toStrictEqual(overrideFull);
  });

  test("an event_overrides row with every nullable column null maps to nulls", () => {
    expect(toEventOverride(overrideRowNulls)).toStrictEqual(overrideNulls);
  });

  test("occurrenceDate stays a YYYY-MM-DD string, never a Date; the times are Dates", () => {
    const o = toEventOverride(overrideRowFull);
    expect(o.occurrenceDate).toBe("2026-10-27");
    expect(o.occurrenceDate).not.toBeInstanceOf(Date);
    expect(o.startsAt).toBeInstanceOf(Date);
    expect(o.endsAt).toBeInstanceOf(Date);
    expect(o.updatedAt).toBe("2026-10-14T09:15:02.123456+00:00");
    expect(o.updatedAt).not.toBeInstanceOf(Date);
  });

  test.each([
    ["full", overrideRowFull],
    ["nulls", overrideRowNulls],
  ])(
    "a %s event_overrides row survives fromEventOverride(toEventOverride(row))",
    (_, row) => {
      expect(
        roundTripMismatches(
          row,
          fromEventOverride(toEventOverride(row)),
          EVENT_INSTANTS,
        ),
      ).toStrictEqual([]);
    },
  );
});

describe("patches carry only the columns the caller named", () => {
  test("an empty kinds patch maps to an empty body", () => {
    expect(fromKindPatch({})).toStrictEqual({});
  });

  test("an undefined value in a kinds patch is dropped, not sent", () => {
    const body = fromKindPatch({ name: "Renamed", sortOrder: undefined });
    expect(body).toStrictEqual({ name: "Renamed" });
    expect(Object.keys(body)).toStrictEqual(["name"]);
  });

  test("every kinds patch field maps to its snake_case column", () => {
    expect(
      fromKindPatch({
        name: "Gym",
        colorLight: "#000001",
        colorDark: "#000002",
        sortOrder: 7,
        isDefault: false,
      }),
    ).toStrictEqual({
      name: "Gym",
      color_light: "#000001",
      color_dark: "#000002",
      sort_order: 7,
      is_default: false,
    });
  });

  test("an events patch writes Date fields as ISO strings and keeps an explicit null", () => {
    expect(
      fromEventPatch({
        startsAt: new Date("2026-10-20T10:00:00Z"),
        recurrence: null,
        captureJobId: null,
        title: undefined,
      }),
    ).toStrictEqual({
      starts_at: "2026-10-20T10:00:00.000Z",
      recurrence: null,
      capture_job_id: null,
    });
  });

  test("every events patch field maps to its own snake_case column (CAL-035 AC-1)", () => {
    expect(
      fromEventPatch({
        title: "Patch title",
        kindId: "kind-patch",
        startsAt: new Date("2026-11-02T08:15:00Z"),
        endsAt: new Date("2026-11-02T09:45:00Z"),
        allDay: true,
        location: "Patch location",
        notes: "Patch notes",
        recurrence: {
          freq: "weekly",
          until: "2026-12-31",
          tz: "Europe/London",
        },
        origin: "capture",
        captureJobId: "capture-job-patch",
      }),
    ).toStrictEqual({
      title: "Patch title",
      kind_id: "kind-patch",
      starts_at: "2026-11-02T08:15:00.000Z",
      ends_at: "2026-11-02T09:45:00.000Z",
      all_day: true,
      location: "Patch location",
      notes: "Patch notes",
      recurrence: { freq: "weekly", until: "2026-12-31", tz: "Europe/London" },
      origin: "capture",
      capture_job_id: "capture-job-patch",
    });
  });

  test("every event_overrides patch field maps to its own snake_case column (CAL-035 AC-2)", () => {
    expect(
      fromEventOverridePatch({
        eventId: "event-override-patch",
        occurrenceDate: "2026-11-03",
        cancelled: true,
        title: "Override title",
        kindId: "kind-override-patch",
        startsAt: new Date("2026-11-03T13:00:00Z"),
        endsAt: new Date("2026-11-03T14:20:00Z"),
        allDay: false,
        location: "Override location",
        notes: "Override notes",
      }),
    ).toStrictEqual({
      event_id: "event-override-patch",
      occurrence_date: "2026-11-03",
      cancelled: true,
      title: "Override title",
      kind_id: "kind-override-patch",
      starts_at: "2026-11-03T13:00:00.000Z",
      ends_at: "2026-11-03T14:20:00.000Z",
      all_day: false,
      location: "Override location",
      notes: "Override notes",
    });
  });

  test("an empty events patch maps to an empty body", () => {
    expect(fromEventPatch({})).toStrictEqual({});
  });

  test("an event_overrides patch maps only the named fields, null times kept as null", () => {
    expect(
      fromEventOverridePatch({ cancelled: true, startsAt: null, kindId: null }),
    ).toStrictEqual({ cancelled: true, starts_at: null, kind_id: null });
    expect(fromEventOverridePatch({})).toStrictEqual({});
  });
});

// CAL-026 Contract, Block 2: the reminders mapper moves into rows.ts from
// realtime.ts and gains deleted_at. The stamps stay strings, as on every
// other table; minutes_before may be negative (CAL-057's all-day "At time").
describe("reminders rows map to camelCase domain objects (CAL-026 Block 2)", () => {
  test("a full reminders row - sent, for one occurrence, soft-deleted - maps to the camelCase Reminder with every column", () => {
    expect(toReminder(reminderRowFull)).toStrictEqual(reminderFull);
  });

  test("a reminders row with every nullable column null maps to nulls: the live, unsent template", () => {
    expect(toReminder(reminderRowNulls)).toStrictEqual(reminderNulls);
  });

  test("the stamps stay the server's exact strings, microseconds and +00:00 included; occurrence_date stays a date string", () => {
    const r = toReminder(reminderRowFull);
    expect(r.deletedAt).toBe("2026-10-20T09:00:00.000003+00:00");
    expect(r.sentAt).toBe("2026-10-20T08:45:00.000007+00:00");
    expect(r.updatedAt).toBe("2026-10-14T09:15:02.123456+00:00");
    expect(r.occurrenceDate).toBe("2026-10-20");
  });

  test("a negative minutes_before is kept as it is", () => {
    expect(
      toReminder({ ...reminderRowNulls, minutes_before: -540 }).minutesBefore,
    ).toBe(-540);
  });

  test("fromNewReminder writes the four insert columns only - no id, no stamps, no deleted_at", () => {
    expect(
      fromNewReminder({
        eventId: reminderFull.eventId,
        minutesBefore: 30,
        sentAt: null,
        occurrenceDate: null,
      }),
    ).toStrictEqual({
      event_id: reminderFull.eventId,
      minutes_before: 30,
      sent_at: null,
      occurrence_date: null,
    });
  });

  test("fromNewReminder keeps a sent per-occurrence reminder's values", () => {
    expect(
      fromNewReminder({
        eventId: reminderFull.eventId,
        minutesBefore: -540,
        sentAt: "2026-10-20T08:45:00.000007+00:00",
        occurrenceDate: "2026-10-20",
      }),
    ).toStrictEqual({
      event_id: reminderFull.eventId,
      minutes_before: -540,
      sent_at: "2026-10-20T08:45:00.000007+00:00",
      occurrence_date: "2026-10-20",
    });
  });

  test("fromReminderPatch maps minutesBefore to minutes_before, and nothing else", () => {
    expect(fromReminderPatch({ minutesBefore: 10 })).toStrictEqual({
      minutes_before: 10,
    });
    expect(fromReminderPatch({ minutesBefore: 0 })).toStrictEqual({
      minutes_before: 0,
    });
  });

  test("an empty or undefined reminders patch maps to an empty body", () => {
    expect(fromReminderPatch({})).toStrictEqual({});
    expect(fromReminderPatch({ minutesBefore: undefined })).toStrictEqual({});
  });
});

// CAL-119 AC-1, Contract Blocks 2, 3 and 8. MECHANICAL: `undefined` is "not
// mentioned" and produces no key; `null` and a string are carried as they
// are. The four values in the FULL fixtures all differ, so a swapped pair
// (start/end, date/zone) cannot round trip.
const EVENT_DATE_ZONE_COLUMNS = [
  "start_date",
  "end_date",
  "start_tz",
  "end_tz",
] as const;
const DATE_ZONE_FIELDS = ["startDate", "endDate", "startTz", "endTz"] as const;
// CAL-137 Block 7: the fixtures now carry `details`, which a v1 client did
// not know either, so "v1-shaped" leaves it out with the four date and zone
// fields; otherwise the body below would gain a key from the fixture, not
// from the mapper.
const V1_EVENT_FIELDS = [...DATE_ZONE_FIELDS, "details"] as const;

/** A copy of `value` without the named keys: what a v1-shaped row looks like. */
function without<T extends object>(value: T, keys: readonly string[]): T {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  ) as T;
}

/** The keys among the four that `value` has at all, present-but-null included. */
function dateZoneKeysOf(value: object, keys: readonly string[]): string[] {
  return keys.filter((key) => Object.hasOwn(value, key));
}

describe("dates and zones map between a row and an Event (CAL-119 AC-1)", () => {
  test("a full events row maps start_date, end_date, start_tz and end_tz to startDate, endDate, startTz and endTz", () => {
    const event = toEvent(eventRowFull);
    expect({
      startDate: event.startDate,
      endDate: event.endDate,
      startTz: event.startTz,
      endTz: event.endTz,
    }).toStrictEqual({
      startDate: "2026-10-20",
      endDate: "2026-10-22",
      startTz: "Europe/London",
      endTz: "America/New_York",
    });
  });

  test("fromEvent(toEvent(row)) gives back the four columns, each under its own name", () => {
    const row = fromEvent(toEvent(eventRowFull));
    expect({
      start_date: row.start_date,
      end_date: row.end_date,
      start_tz: row.start_tz,
      end_tz: row.end_tz,
    }).toStrictEqual({
      start_date: "2026-10-20",
      end_date: "2026-10-22",
      start_tz: "Europe/London",
      end_tz: "America/New_York",
    });
  });

  test("an events row whose four columns are null maps to four nulls, and back to four nulls", () => {
    const event = toEvent(eventRowNulls);
    expect(dateZoneKeysOf(event, DATE_ZONE_FIELDS)).toStrictEqual([
      ...DATE_ZONE_FIELDS,
    ]);
    expect([
      event.startDate,
      event.endDate,
      event.startTz,
      event.endTz,
    ]).toStrictEqual([null, null, null, null]);
    const row = fromEvent(event);
    expect([
      row.start_date,
      row.end_date,
      row.start_tz,
      row.end_tz,
    ]).toStrictEqual([null, null, null, null]);
  });

  test("a v1-shaped events row (no date or zone columns) maps to an Event with no such keys at all", () => {
    const v1Row = without(eventRowFull, EVENT_DATE_ZONE_COLUMNS);
    const event = toEvent(v1Row);
    expect(dateZoneKeysOf(event, DATE_ZONE_FIELDS)).toStrictEqual([]);
    expect(event).toStrictEqual(without(eventFull, DATE_ZONE_FIELDS));
  });

  test("fromEvent writes an Event that has none of the four fields as four null columns: a full row", () => {
    const row = fromEvent(without(eventFull, DATE_ZONE_FIELDS));
    expect(dateZoneKeysOf(row, EVENT_DATE_ZONE_COLUMNS)).toStrictEqual([
      ...EVENT_DATE_ZONE_COLUMNS,
    ]);
    expect([
      row.start_date,
      row.end_date,
      row.start_tz,
      row.end_tz,
    ]).toStrictEqual([null, null, null, null]);
  });

  test("fromNewEvent of a v1-shaped event writes the same body as before, key for key, with no date or zone column", () => {
    const body = fromNewEvent(without(eventFull, V1_EVENT_FIELDS));
    expect(Object.keys(body)).toStrictEqual([
      "title",
      "kind_id",
      "starts_at",
      "ends_at",
      "all_day",
      "location",
      "notes",
      "recurrence",
      "origin",
      "capture_job_id",
    ]);
  });

  test("fromNewEvent writes each of the four columns it is given, and only those", () => {
    const base = without(eventFull, DATE_ZONE_FIELDS);
    expect(fromNewEvent({ ...base, startTz: "Asia/Tokyo" })).toMatchObject({
      start_tz: "Asia/Tokyo",
    });
    expect(
      dateZoneKeysOf(
        fromNewEvent({ ...base, startTz: "Asia/Tokyo" }),
        EVENT_DATE_ZONE_COLUMNS,
      ),
    ).toStrictEqual(["start_tz"]);
    const all = fromNewEvent(
      {
        ...base,
        startDate: "2026-10-20",
        endDate: "2026-10-22",
        startTz: "Europe/London",
        endTz: null,
      },
      "client-chosen-id",
    );
    expect(all).toMatchObject({
      id: "client-chosen-id",
      start_date: "2026-10-20",
      end_date: "2026-10-22",
      start_tz: "Europe/London",
      end_tz: null,
    });
  });

  test("fromNewEvent leaves out a field that is present but undefined", () => {
    const body = fromNewEvent({
      ...without(eventFull, DATE_ZONE_FIELDS),
      startDate: undefined,
      endTz: undefined,
    });
    expect(dateZoneKeysOf(body, EVENT_DATE_ZONE_COLUMNS)).toStrictEqual([]);
  });

  test("an events patch maps the four fields to their columns, keeps an explicit null, and drops what it does not name", () => {
    expect(
      fromEventPatch({
        startDate: "2026-03-08",
        endDate: "2026-03-09",
        startTz: "America/Chicago",
        endTz: "Pacific/Auckland",
      }),
    ).toStrictEqual({
      start_date: "2026-03-08",
      end_date: "2026-03-09",
      start_tz: "America/Chicago",
      end_tz: "Pacific/Auckland",
    });
    expect(fromEventPatch({ startDate: null, endTz: undefined })).toStrictEqual(
      { start_date: null },
    );
    expect(fromEventPatch({ title: "x" })).toStrictEqual({ title: "x" });
  });
});

describe("dates and zones map between a row and an EventOverride (CAL-119 AC-1)", () => {
  test("a full event_overrides row maps its four columns to startDate, endDate, startTz and endTz", () => {
    const o = toEventOverride(overrideRowFull);
    expect({
      startDate: o.startDate,
      endDate: o.endDate,
      startTz: o.startTz,
      endTz: o.endTz,
    }).toStrictEqual({
      startDate: "2026-10-27",
      endDate: "2026-10-28",
      startTz: "Europe/London",
      endTz: "Asia/Tokyo",
    });
  });

  test("fromEventOverride(toEventOverride(row)) gives back the four columns, each under its own name", () => {
    const row = fromEventOverride(toEventOverride(overrideRowFull));
    expect({
      start_date: row.start_date,
      end_date: row.end_date,
      start_tz: row.start_tz,
      end_tz: row.end_tz,
    }).toStrictEqual({
      start_date: "2026-10-27",
      end_date: "2026-10-28",
      start_tz: "Europe/London",
      end_tz: "Asia/Tokyo",
    });
  });

  test("an event_overrides row whose four columns are null maps to four nulls, and back to four nulls", () => {
    const o = toEventOverride(overrideRowNulls);
    expect(dateZoneKeysOf(o, DATE_ZONE_FIELDS)).toStrictEqual([
      ...DATE_ZONE_FIELDS,
    ]);
    expect([o.startDate, o.endDate, o.startTz, o.endTz]).toStrictEqual([
      null,
      null,
      null,
      null,
    ]);
    const row = fromEventOverride(o);
    expect([
      row.start_date,
      row.end_date,
      row.start_tz,
      row.end_tz,
    ]).toStrictEqual([null, null, null, null]);
  });

  test("a v1-shaped event_overrides row maps to an EventOverride with no date or zone keys at all", () => {
    const o = toEventOverride(
      without(overrideRowFull, EVENT_DATE_ZONE_COLUMNS),
    );
    expect(dateZoneKeysOf(o, DATE_ZONE_FIELDS)).toStrictEqual([]);
    expect(o).toStrictEqual(without(overrideFull, DATE_ZONE_FIELDS));
  });

  test("fromEventOverride writes an override that has none of the four fields as four null columns", () => {
    const row = fromEventOverride(without(overrideFull, DATE_ZONE_FIELDS));
    expect(dateZoneKeysOf(row, EVENT_DATE_ZONE_COLUMNS)).toStrictEqual([
      ...EVENT_DATE_ZONE_COLUMNS,
    ]);
    expect([
      row.start_date,
      row.end_date,
      row.start_tz,
      row.end_tz,
    ]).toStrictEqual([null, null, null, null]);
  });

  test("fromNewEventOverride of a v1-shaped override writes the same body as before, key for key", () => {
    const body = fromNewEventOverride(without(overrideFull, V1_EVENT_FIELDS));
    expect(Object.keys(body)).toStrictEqual([
      "event_id",
      "occurrence_date",
      "cancelled",
      "title",
      "kind_id",
      "starts_at",
      "ends_at",
      "all_day",
      "location",
      "notes",
    ]);
  });

  test("fromNewEventOverride writes each of the four columns it is given, null included, and only those", () => {
    const base = without(overrideFull, DATE_ZONE_FIELDS);
    const body = fromNewEventOverride({
      ...base,
      startDate: "2026-10-27",
      endTz: null,
    });
    expect(dateZoneKeysOf(body, EVENT_DATE_ZONE_COLUMNS)).toStrictEqual([
      "start_date",
      "end_tz",
    ]);
    expect(body).toMatchObject({ start_date: "2026-10-27", end_tz: null });
  });

  test("an event_overrides patch maps the four fields to their columns and drops what it does not name", () => {
    expect(
      fromEventOverridePatch({
        startDate: "2026-11-03",
        endDate: "2026-11-04",
        startTz: "Europe/London",
        endTz: "Asia/Tokyo",
      }),
    ).toStrictEqual({
      start_date: "2026-11-03",
      end_date: "2026-11-04",
      start_tz: "Europe/London",
      end_tz: "Asia/Tokyo",
    });
    expect(
      fromEventOverridePatch({ endDate: null, startTz: undefined }),
    ).toStrictEqual({ end_date: null });
  });
});

// --- CAL-137: booking types on kinds, details on events and overrides --------
//
// Contract Blocks 2, 3 and 7. MECHANICAL, CAL-119's rule: `undefined` is "not
// mentioned" and makes no key; `null` and a value are carried as they are.
// The fixtures: kindRowFull is named "Work" and carries "flight" (so a mapper
// that read the name could not pass); the series carries {from: "SFO"} and its
// override {from: "LAX"} (so an override that took its series' could not).

// CAL-145 Block 7: a v1-shaped kind names neither later column.
const KIND_V1_FIELDS = ["template", "icon"] as const;
const DETAILS = ["details"] as const;

/** Details deeper than one key, so "carried whole" is not one string compare. */
const NESTED_DETAILS = {
  from: "SFO",
  seat: { row: 12, letter: "C", aisle: true },
  legs: [{ to: "JFK" }, { to: "LHR", overnight: null }],
  note: "",
};

describe("a kind's booking type maps between a row and a Kind and back (CAL-137 AC-1)", () => {
  test("toKind carries template exactly as the row has it: flight on a kind named Work", () => {
    const kind = toKind(kindRowFull);
    expect(kind.template).toBe("flight");
    expect(kind).toStrictEqual(kindFull);
  });

  test("toKind carries a null template as null, under its own key", () => {
    const kind = toKind(kindRowNulls);
    expect(Object.hasOwn(kind, "template")).toBe(true);
    expect(kind.template).toBeNull();
  });

  test("toKind does not reconstruct a template from the name: a row named Flights with template null maps to null", () => {
    expect(
      toKind({ ...kindRowNulls, name: "Flights", template: null }).template,
    ).toBeNull();
  });

  test.each([
    ["flight", kindRowFull],
    ["null", kindRowNulls],
  ])(
    "a kind row with template %s survives fromKind(toKind(row)) with template among its columns",
    (_, row) => {
      const back = fromKind(toKind(row));
      expect(Object.hasOwn(back, "template")).toBe(true);
      expect(back.template).toBe(row.template);
      expect(roundTripMismatches(row, back, [])).toStrictEqual([]);
    },
  );

  test("a v1-shaped kinds row (no template column) maps to a Kind with no template key at all", () => {
    const kind = toKind(without(kindRowFull, KIND_V1_FIELDS));
    expect(Object.hasOwn(kind, "template")).toBe(false);
    expect(kind).toStrictEqual(without(kindFull, KIND_V1_FIELDS));
  });

  test("fromKind writes a Kind that has no template key as a full row with template null", () => {
    const row = fromKind(without(kindFull, KIND_V1_FIELDS));
    expect(Object.hasOwn(row, "template")).toBe(true);
    expect(row.template).toBeNull();
  });

  test("fromNewKind of a v1-shaped kind writes the same body as before, key for key, with no template column", () => {
    expect(
      Object.keys(fromNewKind(without(kindFull, KIND_V1_FIELDS))),
    ).toStrictEqual([
      "name",
      "color_light",
      "color_dark",
      "sort_order",
      "is_default",
    ]);
    expect(
      Object.hasOwn(
        fromNewKind({
          ...without(kindFull, KIND_V1_FIELDS),
          template: undefined,
        }),
        "template",
      ),
    ).toBe(false);
  });

  test("fromNewKind writes the template it is given, a null included, and the client's id beside it", () => {
    expect(fromNewKind(kindFull)).toMatchObject({ template: "flight" });
    const body = fromNewKind(kindNulls, "client-chosen-id");
    expect(Object.hasOwn(body, "template")).toBe(true);
    expect(body).toMatchObject({ id: "client-chosen-id", template: null });
  });

  test("a kinds patch naming template writes it; template null writes null", () => {
    expect(fromKindPatch({ template: "hotel" })).toStrictEqual({
      template: "hotel",
    });
    expect(fromKindPatch({ template: null })).toStrictEqual({ template: null });
  });

  test("renaming a kind sends no template: a patch that does not name it, or names it undefined, has no such key", () => {
    expect(fromKindPatch({ name: "Air travel" })).toStrictEqual({
      name: "Air travel",
    });
    expect(
      fromKindPatch({ name: "Air travel", template: undefined }),
    ).toStrictEqual({ name: "Air travel" });
  });
});

describe("an event's and an override's details map between a row and the domain and back (CAL-137 AC-2)", () => {
  test("toEvent carries details whole: {from: SFO}, under its own key", () => {
    const event = toEvent(eventRowFull);
    expect(event.details).toStrictEqual({ from: "SFO" });
    expect(event).toStrictEqual(eventFull);
  });

  test("toEventOverride carries the override's own details, not its series'", () => {
    const o = toEventOverride(overrideRowFull);
    expect(o.details).toStrictEqual({ from: "LAX" });
    expect(o).toStrictEqual(overrideFull);
  });

  test("a null details maps to null under its own key, on an event and on an override", () => {
    const event = toEvent(eventRowNulls);
    const o = toEventOverride(overrideRowNulls);
    expect(Object.hasOwn(event, "details")).toBe(true);
    expect(event.details).toBeNull();
    expect(Object.hasOwn(o, "details")).toBe(true);
    expect(o.details).toBeNull();
  });

  test.each([
    ["{from: SFO}", eventRowFull],
    ["null", eventRowNulls],
  ])(
    "an events row with details %s survives fromEvent(toEvent(row)) with details among its columns",
    (_, row) => {
      const back = fromEvent(toEvent(row));
      expect(Object.hasOwn(back, "details")).toBe(true);
      expect(back.details).toStrictEqual(row.details);
      expect(roundTripMismatches(row, back, EVENT_INSTANTS)).toStrictEqual([]);
    },
  );

  test.each([
    ["{from: LAX}", overrideRowFull],
    ["null", overrideRowNulls],
  ])(
    "an event_overrides row with details %s survives fromEventOverride(toEventOverride(row)) with details among its columns",
    (_, row) => {
      const back = fromEventOverride(toEventOverride(row));
      expect(Object.hasOwn(back, "details")).toBe(true);
      expect(back.details).toStrictEqual(row.details);
      expect(roundTripMismatches(row, back, EVENT_INSTANTS)).toStrictEqual([]);
    },
  );

  test("a nested details object is carried whole, every key and value, none added, dropped or renamed, both ways", () => {
    const row = { ...eventRowFull, details: NESTED_DETAILS };
    expect(toEvent(row).details).toStrictEqual(NESTED_DETAILS);
    expect(fromEvent(toEvent(row)).details).toStrictEqual(NESTED_DETAILS);
    expect(
      roundTripMismatches(row, fromEvent(toEvent(row)), EVENT_INSTANTS),
    ).toStrictEqual([]);
    const oRow = { ...overrideRowFull, details: NESTED_DETAILS };
    expect(toEventOverride(oRow).details).toStrictEqual(NESTED_DETAILS);
    expect(fromEventOverride(toEventOverride(oRow)).details).toStrictEqual(
      NESTED_DETAILS,
    );
  });

  test.each([
    ["an array", [{ from: "SFO" }]],
    ["a string", "SFO"],
    ["a number", 7],
    ["a boolean", true],
  ])(
    "details that are %s at run time map to null, and every other field is as stored",
    (_, details) => {
      expect(toEvent({ ...eventRowFull, details })).toStrictEqual({
        ...eventFull,
        details: null,
      });
      expect(toEventOverride({ ...overrideRowFull, details })).toStrictEqual({
        ...overrideFull,
        details: null,
      });
    },
  );

  test("a v1-shaped events row (no details column) maps to an Event with no details key at all", () => {
    const event = toEvent(without(eventRowFull, DETAILS));
    expect(Object.hasOwn(event, "details")).toBe(false);
    expect(event).toStrictEqual(without(eventFull, DETAILS));
  });

  test("a v1-shaped event_overrides row maps to an EventOverride with no details key at all", () => {
    const o = toEventOverride(without(overrideRowFull, DETAILS));
    expect(Object.hasOwn(o, "details")).toBe(false);
    expect(o).toStrictEqual(without(overrideFull, DETAILS));
  });

  test("fromEvent and fromEventOverride write an absent details as null: a full row", () => {
    const row = fromEvent(without(eventFull, DETAILS));
    expect(Object.hasOwn(row, "details")).toBe(true);
    expect(row.details).toBeNull();
    const oRow = fromEventOverride(without(overrideFull, DETAILS));
    expect(Object.hasOwn(oRow, "details")).toBe(true);
    expect(oRow.details).toBeNull();
  });

  test("fromNewEvent and fromNewEventOverride write the details they are given, a null included", () => {
    expect(fromNewEvent(eventFull)).toMatchObject({
      details: { from: "SFO" },
    });
    const body = fromNewEvent(eventNulls, "client-chosen-id");
    expect(Object.hasOwn(body, "details")).toBe(true);
    expect(body).toMatchObject({ id: "client-chosen-id", details: null });
    expect(fromNewEventOverride(overrideFull)).toMatchObject({
      details: { from: "LAX" },
    });
    const oBody = fromNewEventOverride(overrideNulls);
    expect(Object.hasOwn(oBody, "details")).toBe(true);
    expect(oBody.details).toBeNull();
  });

  test("fromNewEvent and fromNewEventOverride leave out a details that is present but undefined", () => {
    expect(
      Object.hasOwn(
        fromNewEvent({ ...eventFull, details: undefined }),
        "details",
      ),
    ).toBe(false);
    expect(
      Object.hasOwn(
        fromNewEventOverride({ ...overrideFull, details: undefined }),
        "details",
      ),
    ).toBe(false);
  });

  test("an events patch naming details writes it whole; details null writes null (how a client clears it)", () => {
    expect(fromEventPatch({ details: { from: "SFO" } })).toStrictEqual({
      details: { from: "SFO" },
    });
    expect(fromEventPatch({ details: NESTED_DETAILS })).toStrictEqual({
      details: NESTED_DETAILS,
    });
    expect(fromEventPatch({ details: null })).toStrictEqual({ details: null });
  });

  test("an events patch that does not mention details does not write it", () => {
    expect(fromEventPatch({ title: "Flight to Boston" })).toStrictEqual({
      title: "Flight to Boston",
    });
    expect(
      fromEventPatch({ title: "Flight to Boston", details: undefined }),
    ).toStrictEqual({ title: "Flight to Boston" });
  });

  test("an event_overrides patch naming details writes it; details null writes null", () => {
    expect(fromEventOverridePatch({ details: { from: "LAX" } })).toStrictEqual({
      details: { from: "LAX" },
    });
    expect(fromEventOverridePatch({ details: null })).toStrictEqual({
      details: null,
    });
  });

  test("an event_overrides patch that does not mention details does not write it", () => {
    expect(fromEventOverridePatch({ cancelled: true })).toStrictEqual({
      cancelled: true,
    });
    expect(
      fromEventOverridePatch({ cancelled: true, details: undefined }),
    ).toStrictEqual({ cancelled: true });
  });
});

describe("a booking type the registry does not know is kept, and the kind behaves as having none (CAL-137 AC-3)", () => {
  test.each(["train", "Flight"])(
    "a row with template %s maps to a Kind holding exactly that string, every other field mapped",
    (template) => {
      expect(toKind({ ...kindRowFull, template })).toStrictEqual({
        ...kindFull,
        template,
      });
    },
  );

  test.each(["train", "Flight"])(
    "the kind with template %s is asked of the registry and answers none: no booking type, no event fields, the four general labels",
    (template) => {
      const kind = toKind({ ...kindRowFull, template });
      expect(kind.template).toBe(template);
      expect(asKindTemplate(kind.template)).toBeNull();
      expect(eventFieldsFor(kind.template)).toStrictEqual([]);
      expect(detailLabelsFor(kind.template)).toStrictEqual(
        GENERAL_DETAIL_LABELS,
      );
    },
  );

  test.each(["train", "Flight"])(
    "a kind with template %s survives fromKind(toKind(row)): the unknown string is written back as it came",
    (template) => {
      const row = { ...kindRowFull, template };
      expect(fromKind(toKind(row)).template).toBe(template);
      expect(roundTripMismatches(row, fromKind(toKind(row)), [])).toStrictEqual(
        [],
      );
    },
  );
});

// --- CAL-145: a kind's icon key ----------------------------------------------
//
// Contract Blocks 5 and 7, AC-4. MECHANICAL, CAL-119's rule again: `undefined`
// is "not mentioned" and makes no key; `null` and a value are carried as they
// are. "Kept as written" is string identity: no trim, no case change, no check
// against the forty keys (rows.ts does not know them). The fixtures:
// kindRowFull is named "Work" and carries "cake", where the design's default
// for "Work / meetings" is "briefcase", so a mapper that read the name, the
// booking type or DEFAULT_KINDS could not pass.

/** Keys the icon set does not have: a real Lucide name, a case, the empty string. */
const UNKNOWN_ICONS = ["rocket", "Plane", ""] as const;

describe("a kind's icon maps between a row and a Kind and back (CAL-145 AC-4)", () => {
  test("toKind carries icon exactly as the row has it: cake on a kind named Work", () => {
    const kind = toKind(kindRowFull);
    expect(kind.icon).toBe("cake");
    expect(kind).toStrictEqual(kindFull);
  });

  test("toKind carries a null icon as null, under its own key", () => {
    const kind = toKind(kindRowNulls);
    expect(Object.hasOwn(kind, "icon")).toBe(true);
    expect(kind.icon).toBeNull();
  });

  test("toKind does not reconstruct an icon from the name: a default row named Flights with icon null maps to null, under its own key", () => {
    const kind = toKind({
      ...kindRowNulls,
      name: "Flights",
      is_default: true,
      template: "flight",
      icon: null,
    });
    expect(Object.hasOwn(kind, "icon")).toBe(true);
    expect(kind.icon).toBeNull();
  });

  test.each([
    ["cake", kindRowFull],
    ["null", kindRowNulls],
  ])(
    "a kind row with icon %s survives fromKind(toKind(row)) with icon among its columns",
    (_, row) => {
      const back = fromKind(toKind(row));
      expect(Object.hasOwn(back, "icon")).toBe(true);
      expect(back.icon).toBe(row.icon);
      expect(roundTripMismatches(row, back, [])).toStrictEqual([]);
    },
  );

  test.each(UNKNOWN_ICONS)(
    "a row with icon %j, a key the icon set does not have, maps to a Kind holding exactly that string, every other field mapped",
    (icon) => {
      expect(toKind({ ...kindRowFull, icon })).toStrictEqual({
        ...kindFull,
        icon,
      });
    },
  );

  test.each(UNKNOWN_ICONS)(
    "a kind with icon %j survives fromKind(toKind(row)): the unknown string is written back as it came",
    (icon) => {
      const row = { ...kindRowFull, icon };
      const back = fromKind(toKind(row));
      expect(back.icon).toBe(icon);
      expect(roundTripMismatches(row, back, [])).toStrictEqual([]);
    },
  );

  test("fromKind writes a Kind that has no icon key as a full row with icon null, its template kept", () => {
    const row = fromKind(without(kindFull, ["icon"]));
    expect(Object.hasOwn(row, "icon")).toBe(true);
    expect(row.icon).toBeNull();
    expect(row.template).toBe("flight");
  });

  test("fromNewKind writes the icon it is given, a null included, and the client's id beside it", () => {
    expect(fromNewKind(kindFull)).toMatchObject({ icon: "cake" });
    const body = fromNewKind(kindNulls, "client-chosen-id");
    expect(Object.hasOwn(body, "icon")).toBe(true);
    expect(body).toMatchObject({ id: "client-chosen-id", icon: null });
  });

  test("fromNewKind of a kind that names a template and no icon writes the template and no icon column, key for key", () => {
    expect(fromNewKind(kindFull)).toMatchObject({ icon: "cake" });
    expect(Object.keys(fromNewKind(without(kindFull, ["icon"])))).toStrictEqual(
      [
        "name",
        "color_light",
        "color_dark",
        "sort_order",
        "is_default",
        "template",
      ],
    );
    expect(
      Object.hasOwn(fromNewKind({ ...kindFull, icon: undefined }), "icon"),
    ).toBe(false);
  });

  test("a kinds patch naming icon writes it; icon null writes null", () => {
    expect(fromKindPatch({ icon: "cake" })).toStrictEqual({ icon: "cake" });
    expect(fromKindPatch({ icon: null })).toStrictEqual({ icon: null });
  });

  test("renaming a kind sends no icon: a patch that does not name it, or names it undefined, has no such key", () => {
    expect(fromKindPatch({ icon: "plane" })).toStrictEqual({ icon: "plane" });
    expect(fromKindPatch({ name: "Air travel" })).toStrictEqual({
      name: "Air travel",
    });
    expect(
      fromKindPatch({ name: "Air travel", icon: undefined }),
    ).toStrictEqual({ name: "Air travel" });
  });
});
