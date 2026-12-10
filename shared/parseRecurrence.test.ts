import { describe, expect, it } from "vitest";
import { expand, parseRecurrence, type Series } from "./recurrence.ts";

// CAL-130 Contract Block 1: ONE parser for a stored `recurrence` jsonb value,
// used by the client (src/data/rows.ts) and the scheduler
// (supabase/functions/send-reminders/materialise.ts). MECHANICAL: every row
// below is the Contract's, read out. A rule is either returned WHOLE - the
// stored value restricted to the eight known keys, no default filled in, no
// entry dropped, sorted or de-duplicated, an absent key making no key - or it
// is malformed and the parser returns null. `toStrictEqual` is the comparison
// throughout because it tells an absent key from one holding `undefined`.

const EVERY_KEY = {
  freq: "weekly",
  interval: 2,
  byWeekday: [1, 4],
  monthly: "last",
  until: "2027-06-30",
  count: 10,
  tz: "Europe/London",
};

const WEEKLY = { freq: "weekly", until: null, tz: "UTC" };
const DAILY = { freq: "daily", until: null, tz: "UTC" };
const MONTHLY = { freq: "monthly", until: null, tz: "UTC" };

/** Accepted, and returned `toStrictEqual` to the stored value. */
const ACCEPTED: [string, Record<string, unknown>][] = [
  ["v1 daily", { freq: "daily", until: null, tz: "UTC" }],
  [
    "v1 weekly with an until",
    { freq: "weekly", until: "2026-12-31", tz: "Europe/London" },
  ],
  ["v1 yearly", { freq: "yearly", until: null, tz: "America/Chicago" }],
  [
    "every 2 weeks on Monday and Thursday, 4 times",
    {
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 4],
      count: 4,
      until: null,
      tz: "UTC",
    },
  ],
  ['monthly "date"', { ...MONTHLY, monthly: "date" }],
  ['monthly "nth"', { ...MONTHLY, monthly: "nth" }],
  ['monthly "last"', { ...MONTHLY, monthly: "last" }],
  ["the every-key rule (until and count together)", EVERY_KEY],
  ["interval 1", { ...WEEKLY, interval: 1 }],
  ["interval 99", { ...WEEKLY, interval: 99 }],
  ["count 1", { ...WEEKLY, count: 1 }],
  ["count 999", { ...WEEKLY, count: 999 }],
  ["byWeekday []", { ...WEEKLY, byWeekday: [] }],
  ["byWeekday [0] (Sunday)", { ...WEEKLY, byWeekday: [0] }],
  ["byWeekday [6] (Saturday)", { ...WEEKLY, byWeekday: [6] }],
  ["byWeekday [1, 1] (a repeat is kept)", { ...WEEKLY, byWeekday: [1, 1] }],
];

/** Malformed: the parser returns null. */
const MALFORMED: [string, unknown][] = [
  // not a plain object
  ["null", null],
  ["a string", "weekly"],
  ["a number", 7],
  ["an empty array", []],
  ["an array holding a rule", [WEEKLY]],
  // freq
  ["freq missing", { until: null, tz: "UTC" }],
  ['freq "hourly"', { ...WEEKLY, freq: "hourly" }],
  ['freq "WEEKLY"', { ...WEEKLY, freq: "WEEKLY" }],
  ["freq 1", { ...WEEKLY, freq: 1 }],
  // tz
  ["tz missing", { freq: "weekly", until: null }],
  ["tz 0", { ...WEEKLY, tz: 0 }],
  // until
  ["until missing", { freq: "weekly", tz: "UTC" }],
  ["until 20261231", { ...WEEKLY, until: 20261231 }],
  // interval
  ["interval 0", { ...WEEKLY, interval: 0 }],
  ["interval 100", { ...WEEKLY, interval: 100 }],
  ["interval -1", { ...WEEKLY, interval: -1 }],
  ["interval 1.5", { ...WEEKLY, interval: 1.5 }],
  ['interval "2"', { ...WEEKLY, interval: "2" }],
  ["interval null", { ...WEEKLY, interval: null }],
  ["interval NaN", { ...WEEKLY, interval: Number.NaN }],
  ["interval true", { ...WEEKLY, interval: true }],
  // byWeekday
  ["byWeekday [9]", { ...WEEKLY, byWeekday: [9] }],
  ["byWeekday [1, 9]", { ...WEEKLY, byWeekday: [1, 9] }],
  ["byWeekday [-1]", { ...WEEKLY, byWeekday: [-1] }],
  ["byWeekday [7]", { ...WEEKLY, byWeekday: [7] }],
  ["byWeekday [1.5]", { ...WEEKLY, byWeekday: [1.5] }],
  ['byWeekday ["1"]', { ...WEEKLY, byWeekday: ["1"] }],
  ["byWeekday 1 (not an array)", { ...WEEKLY, byWeekday: 1 }],
  ["byWeekday null", { ...WEEKLY, byWeekday: null }],
  ["byWeekday [9] on a daily rule", { ...DAILY, byWeekday: [9] }],
  // monthly
  ['monthly "first"', { ...MONTHLY, monthly: "first" }],
  ["monthly 1", { ...MONTHLY, monthly: 1 }],
  ["monthly null", { ...MONTHLY, monthly: null }],
  ['monthly "first" on a weekly rule', { ...WEEKLY, monthly: "first" }],
  // count
  ["count 0", { ...WEEKLY, count: 0 }],
  ["count 1000", { ...WEEKLY, count: 1000 }],
  ["count 1.5", { ...WEEKLY, count: 1.5 }],
  ['count "4"', { ...WEEKLY, count: "4" }],
  ["count null", { ...WEEKLY, count: null }],
  ["count true", { ...WEEKLY, count: true }],
];

describe("parseRecurrence returns a well-formed rule whole (CAL-130 AC-1, AC-2, Block 1)", () => {
  it.each(ACCEPTED)(
    "%s is returned exactly as stored, as a new object",
    (_, stored) => {
      const parsed = parseRecurrence(stored);
      expect(parsed).toStrictEqual(stored);
      expect(parsed).not.toBe(stored);
    },
  );

  it("a v1 rule gains no key: no interval, byWeekday, monthly or count appears, not even as undefined", () => {
    const parsed = parseRecurrence({
      tz: "Europe/London",
      freq: "weekly",
      until: "2026-12-31",
    });
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed as object).sort()).toStrictEqual([
      "freq",
      "tz",
      "until",
    ]);
  });

  it("a key the format does not name is dropped and every known key is kept", () => {
    expect(parseRecurrence({ ...EVERY_KEY, byDay: ["MO"] })).toStrictEqual(
      EVERY_KEY,
    );
  });

  it("byWeekday comes back in the stored order, unsorted and not de-duplicated", () => {
    const stored = { ...WEEKLY, byWeekday: [4, 1, 4] };
    expect(parseRecurrence(stored)).toStrictEqual({
      ...WEEKLY,
      byWeekday: [4, 1, 4],
    });
  });

  it("the stored value is not modified", () => {
    const stored = { ...EVERY_KEY, byWeekday: [1, 4], byDay: ["MO"] };
    parseRecurrence(stored);
    expect(stored).toStrictEqual({
      ...EVERY_KEY,
      byWeekday: [1, 4],
      byDay: ["MO"],
    });
  });
});

describe("parseRecurrence refuses a malformed rule with null (CAL-130 AC-3, Block 1)", () => {
  it.each(MALFORMED)("%s is malformed: null", (_, stored) => {
    expect(parseRecurrence(stored)).toBeNull();
  });
});

describe("a rule the parser accepts never makes the expander throw (CAL-130 Block 1, inherited item 1)", () => {
  // occurrencesIn (src/sync/useOccurrences.ts) has no catch: the parser is
  // what keeps expand's RangeError out of a render.
  const range = {
    start: new Date("2026-11-01T00:00:00.000Z"),
    end: new Date("2026-12-01T00:00:00.000Z"),
  };

  it.each(ACCEPTED)(
    "%s expands over November 2026 without throwing",
    (_, stored) => {
      const recurrence = parseRecurrence(stored);
      expect(recurrence).not.toBeNull();
      const series: Series = {
        id: "s-1",
        title: "Series",
        kindId: "k-1",
        startsAt: new Date("2026-11-02T10:00:00.000Z"),
        endsAt: new Date("2026-11-02T11:00:00.000Z"),
        allDay: false,
        location: null,
        notes: null,
        recurrence: recurrence as NonNullable<typeof recurrence>,
      };
      expect(() => expand(series, [], range)).not.toThrow();
    },
  );
});
