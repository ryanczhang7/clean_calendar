import { assertEquals } from "@std/assert";
import {
  expand,
  type Occurrence,
  type Recurrence,
} from "../../../shared/recurrence.ts";
import {
  occurrenceFireAt,
  payloadForOccurrence,
  WINDOW_MS,
} from "./handler.ts";
import {
  expansionRange,
  liveTemplate,
  LOOKAHEAD_MS,
  LOOKBACK_MS,
  type NewReminder,
  type OccurrenceReminder,
  type OverrideRow,
  plan,
  type SeriesReminderRow,
  type SeriesRow,
  toOverride,
  toRecurrence,
  toSeries,
  zoneOf,
} from "./materialise.ts";

// CAL-029 Contract Block 2: materialise.ts is pure - rows in, a plan out. Every
// instant below is read out of the Contract (Blocks 2, 5 and 6), never
// calibrated, and every zone is the series' recurrence.tz, so nothing depends on
// the host zone. Expected occurrences are written as literals rather than
// computed with `expand`, so a plan that hands `expand` the wrong series (the
// wrong zone, the wrong start) disagrees with something independent of it.

const HOUR = 3_600_000;
const MIN = 60_000;

const UTC_WEEKLY: Recurrence = { freq: "weekly", until: null, tz: "UTC" };
const UTC_DAILY: Recurrence = { freq: "daily", until: null, tz: "UTC" };
const LONDON_WEEKLY: Recurrence = {
  freq: "weekly",
  until: null,
  tz: "Europe/London",
};

/** CAL-130 Block 1's every-key rule: both ends, every v2 key. */
const EVERY_KEY_RULE: Recurrence = {
  freq: "weekly",
  interval: 2,
  byWeekday: [1, 4],
  monthly: "last",
  until: "2027-06-30",
  count: 10,
  tz: "Europe/London",
};

/** Monday 2 November 2026 08:00Z - Block 6's run. */
const MON_0800 = new Date("2026-11-02T08:00:00.000Z");

// ---------------------------------------------------------------- fixtures

function template(
  id: string,
  minutesBefore: number,
  deletedAt: string | null = null,
): SeriesReminderRow {
  return {
    id,
    minutes_before: minutesBefore,
    sent_at: null,
    occurrence_date: null,
    deleted_at: deletedAt,
  };
}

function materialised(
  id: string,
  occurrenceDate: string,
  minutesBefore: number,
  sentAt: string | null = null,
  deletedAt: string | null = null,
): SeriesReminderRow {
  return {
    id,
    minutes_before: minutesBefore,
    sent_at: sentAt,
    occurrence_date: occurrenceDate,
    deleted_at: deletedAt,
  };
}

function override(
  occurrenceDate: string,
  fields: Partial<OverrideRow> = {},
): OverrideRow {
  return {
    occurrence_date: occurrenceDate,
    cancelled: false,
    title: null,
    kind_id: null,
    starts_at: null,
    ends_at: null,
    all_day: null,
    location: null,
    notes: null,
    ...fields,
  };
}

function seriesRow(
  fields: Partial<SeriesRow> & Pick<SeriesRow, "id" | "starts_at" | "ends_at">,
): SeriesRow {
  return {
    title: `Title ${fields.id}`,
    kind_id: "kind-1",
    all_day: false,
    location: null,
    notes: null,
    recurrence: UTC_WEEKLY,
    reminders: [],
    event_overrides: [],
    ...fields,
  };
}

/** The occurrence `expand` returns for `row` on `date`, written out by hand. */
function occ(
  row: SeriesRow,
  date: string,
  startsAt: string,
  endsAt: string,
  fields: Partial<Occurrence> = {},
): Occurrence {
  return {
    seriesId: row.id,
    occurrenceDate: date,
    title: row.title,
    kindId: row.kind_id,
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    allDay: row.all_day,
    location: row.location,
    notes: row.notes,
    ...fields,
  };
}

/** Block 6: weekly, first occurrence Monday 2 November 2026 08:30Z, 30 min. */
const WEEKLY = seriesRow({
  id: "s-weekly",
  starts_at: "2026-11-02T08:30:00+00:00",
  ends_at: "2026-11-02T09:30:00+00:00",
  recurrence: UTC_WEEKLY,
  reminders: [template("t-weekly", 30)],
});

/** Block 6: the same, daily. */
const DAILY = seriesRow({
  id: "s-daily",
  starts_at: "2026-11-02T08:30:00+00:00",
  ends_at: "2026-11-02T09:30:00+00:00",
  recurrence: UTC_DAILY,
  reminders: [template("t-daily", 30)],
});

/** Block 5: weekly 09:00 London from Monday 19 October 2026 (BST). */
const LONDON = seriesRow({
  id: "s-london",
  starts_at: "2026-10-19T08:00:00+00:00",
  ends_at: "2026-10-19T09:00:00+00:00",
  recurrence: LONDON_WEEKLY,
  reminders: [template("t-london", 30)],
});

// ================================================================ constants

Deno.test("LOOKAHEAD_MS is the 48 hours AC-1 names", () => {
  assertEquals(LOOKAHEAD_MS, 48 * HOUR);
});

Deno.test("LOOKBACK_MS is five minutes, equal to the due window WINDOW_MS", () => {
  assertEquals(LOOKBACK_MS, 5 * MIN);
  assertEquals(LOOKBACK_MS, WINDOW_MS);
});

// ================================================================ expansionRange

Deno.test("expansionRange is [now - 5 min, now + 48 h): Monday 08:00 gives 07:55 Monday to 08:00 Wednesday", () => {
  assertEquals(expansionRange(MON_0800), {
    start: new Date("2026-11-02T07:55:00.000Z"),
    end: new Date("2026-11-04T08:00:00.000Z"),
  });
});

Deno.test("expansionRange for Block 5's Saturday run is [09:55Z Saturday, 10:00Z Monday)", () => {
  const now = new Date("2026-10-24T10:00:00.000Z");
  assertEquals(expansionRange(now), {
    start: new Date("2026-10-24T09:55:00.000Z"),
    end: new Date("2026-10-26T10:00:00.000Z"),
  });
  assertEquals(
    now.toISOString(),
    "2026-10-24T10:00:00.000Z",
    "expansionRange changed the Date it was given",
  );
});

// ================================================================ toRecurrence

Deno.test("toRecurrence accepts daily, weekly, monthly and yearly with a tz and an until that is a date or null, and returns a v2 rule whole (CAL-130 Block 5)", () => {
  assertEquals(toRecurrence({ freq: "daily", until: null, tz: "UTC" }), {
    freq: "daily",
    until: null,
    tz: "UTC",
  });
  assertEquals(
    toRecurrence({ freq: "weekly", until: "2026-12-31", tz: "Europe/London" }),
    { freq: "weekly", until: "2026-12-31", tz: "Europe/London" },
  );
  assertEquals(
    toRecurrence({ freq: "yearly", until: null, tz: "America/Chicago" }),
    { freq: "yearly", until: null, tz: "America/Chicago" },
  );
  // CAL-130: a monthly rule and the every-key rule are rules, returned whole.
  assertEquals(
    toRecurrence({ freq: "monthly", monthly: "last", until: null, tz: "UTC" }),
    { freq: "monthly", monthly: "last", until: null, tz: "UTC" },
    "a monthly rule",
  );
  assertEquals(
    toRecurrence({ ...EVERY_KEY_RULE }),
    EVERY_KEY_RULE,
    "the every-key rule",
  );
});

Deno.test("toRecurrence drops a key it does not know - an extra jsonb key does not reach the expander", () => {
  assertEquals(
    toRecurrence({ freq: "weekly", until: null, tz: "UTC", byDay: ["MO"] }),
    { freq: "weekly", until: null, tz: "UTC" },
  );
});

Deno.test("toRecurrence rejects an array, a missing tz, an unknown freq, and every other malformed value as null", () => {
  const cases: [string, unknown][] = [
    ["an array", [{ freq: "weekly", until: null, tz: "UTC" }]],
    ["a missing tz", { freq: "weekly", until: null }],
    ['freq "hourly"', { freq: "hourly", until: null, tz: "UTC" }],
    ["a missing freq", { until: null, tz: "UTC" }],
    ["a numeric tz", { freq: "weekly", until: null, tz: 0 }],
    ["a numeric until", { freq: "weekly", until: 20261231, tz: "UTC" }],
    ["a missing until", { freq: "weekly", tz: "UTC" }],
    ["null", null],
    ["a string", "weekly"],
    ["a number", 7],
    ["an empty array", []],
  ];
  for (const [label, value] of cases) {
    assertEquals(toRecurrence(value), null, `${label} was accepted`);
  }
});

// ================================================================ toSeries / toOverride

Deno.test("toSeries maps the row to camel case, parses the instants, and carries the validated recurrence", () => {
  const row = seriesRow({
    id: "s-1",
    title: "Gym",
    kind_id: "kind-9",
    starts_at: "2026-10-19T08:00:00+00:00",
    ends_at: "2026-10-19T09:00:00+00:00",
    all_day: false,
    location: "Leisure centre",
    notes: "bring a lock",
    recurrence: { freq: "weekly", until: null, tz: "Europe/London" },
  });
  assertEquals(toSeries(row, LONDON_WEEKLY), {
    id: "s-1",
    title: "Gym",
    kindId: "kind-9",
    startsAt: new Date("2026-10-19T08:00:00.000Z"),
    endsAt: new Date("2026-10-19T09:00:00.000Z"),
    allDay: false,
    location: "Leisure centre",
    notes: "bring a lock",
    recurrence: { freq: "weekly", until: null, tz: "Europe/London" },
    startDate: null,
    endDate: null,
    startTz: null,
  });
  const allDay = toSeries(
    seriesRow({
      id: "s-2",
      starts_at: "2026-11-02T00:00:00+00:00",
      ends_at: "2026-11-03T00:00:00+00:00",
      all_day: true,
    }),
    UTC_DAILY,
  );
  assertEquals(allDay.allDay, true);
  assertEquals(allDay.recurrence, UTC_DAILY);
  assertEquals(allDay.location, null);
  assertEquals(allDay.notes, null);
});

Deno.test("toOverride maps to camel case, parses instants, and keeps null as null (null = keep the series value)", () => {
  assertEquals(
    toOverride(override("2026-11-02", {
      title: "Gym (late)",
      kind_id: "kind-2",
      starts_at: "2026-11-02T10:00:00+00:00",
      ends_at: "2026-11-02T11:00:00+00:00",
      all_day: false,
      location: "Pool",
      notes: "moved",
    })),
    {
      occurrenceDate: "2026-11-02",
      cancelled: false,
      title: "Gym (late)",
      kindId: "kind-2",
      startsAt: new Date("2026-11-02T10:00:00.000Z"),
      endsAt: new Date("2026-11-02T11:00:00.000Z"),
      allDay: false,
      location: "Pool",
      notes: "moved",
      startDate: null,
      endDate: null,
    },
  );
  assertEquals(toOverride(override("2026-11-03", { cancelled: true })), {
    occurrenceDate: "2026-11-03",
    cancelled: true,
    title: null,
    kindId: null,
    startsAt: null,
    endsAt: null,
    allDay: null,
    location: null,
    notes: null,
    startDate: null,
    endDate: null,
  });
});

// ================================================================ liveTemplate

Deno.test("liveTemplate is the one embedded reminder with no occurrence_date and no deleted_at", () => {
  const tmpl = template("t-1", 30);
  const row = (reminders: SeriesReminderRow[]) =>
    seriesRow({
      id: "s-1",
      starts_at: "2026-11-02T08:30:00+00:00",
      ends_at: "2026-11-02T09:30:00+00:00",
      reminders,
    });
  assertEquals(liveTemplate(row([])), null, "a series with no reminder");
  assertEquals(
    liveTemplate(row([materialised("m-1", "2026-11-02", 30)])),
    null,
    "a materialised row is not a template",
  );
  assertEquals(
    liveTemplate(row([template("t-1", 30, "2026-11-01T12:00:00+00:00")])),
    null,
    "AC-5: a soft-deleted template is no template",
  );
  assertEquals(
    liveTemplate(row([
      materialised("m-1", "2026-11-02", 15),
      tmpl,
      materialised("m-2", "2026-11-09", 15),
    ])),
    tmpl,
  );
});

// ================================================================ plan: AC-1

Deno.test("AC-1: a weekly series run at Monday 08:00 inserts one row, for Monday's 08:30 occurrence, with the template's minutes_before", () => {
  assertEquals(plan([WEEKLY], MON_0800), {
    inserts: [
      {
        event_id: "s-weekly",
        occurrence_date: "2026-11-02",
        minutes_before: 30,
      },
    ],
    candidates: [],
    skipped: [],
  });
});

Deno.test("AC-1: a daily series run at Monday 08:00 inserts Monday and Tuesday 08:30, and not Wednesday 08:30, which is on the range end", () => {
  assertEquals(plan([DAILY], MON_0800).inserts, [
    { event_id: "s-daily", occurrence_date: "2026-11-02", minutes_before: 30 },
    { event_id: "s-daily", occurrence_date: "2026-11-03", minutes_before: 30 },
  ]);
});

Deno.test("AC-1: a second run inserts nothing - every occurrence already has a row, a soft-deleted one and a sent one included", () => {
  const row: SeriesRow = {
    ...DAILY,
    reminders: [
      template("t-daily", 30),
      materialised(
        "m-mon",
        "2026-11-02",
        30,
        null,
        "2026-11-01T20:00:00+00:00",
      ),
      materialised("m-tue", "2026-11-03", 30, "2026-11-03T08:00:04+00:00"),
    ],
  };
  const p = plan([row], MON_0800);
  assertEquals(
    p.inserts,
    [],
    "a row that exists in any state was inserted again",
  );
  assertEquals(p.skipped, []);
  assertEquals(
    p.candidates.map((c: OccurrenceReminder) => c.id),
    ["m-tue"],
    "the soft-deleted row is not a candidate; the sent one is (isDue decides)",
  );
});

Deno.test("AC-1: inserts only the occurrences without a row, keeping the ones that have one as candidates", () => {
  const row: SeriesRow = {
    ...DAILY,
    reminders: [
      template("t-daily", 30),
      materialised("m-mon", "2026-11-02", 30),
    ],
  };
  const p = plan([row], MON_0800);
  assertEquals(p.inserts, [
    { event_id: "s-daily", occurrence_date: "2026-11-03", minutes_before: 30 },
  ]);
  assertEquals(p.candidates.map((c: OccurrenceReminder) => c.id), ["m-mon"]);
});

Deno.test("AC-1: a candidate is the row's id, minutes_before and sent_at joined to its occurrence", () => {
  const row: SeriesRow = {
    ...WEEKLY,
    location: "Leisure centre",
    reminders: [
      template("t-weekly", 30),
      materialised("m-mon", "2026-11-02", 30, "2026-10-26T08:00:02+00:00"),
    ],
  };
  assertEquals(plan([row], MON_0800).candidates, [
    {
      id: "m-mon",
      minutes_before: 30,
      sent_at: "2026-10-26T08:00:02+00:00",
      occurrence: occ(
        row,
        "2026-11-02",
        "2026-11-02T08:30:00.000Z",
        "2026-11-02T09:30:00.000Z",
      ),
      startTz: "UTC",
    },
  ]);
});

Deno.test("AC-1 / PO decision 2: a candidate's minutes_before is the materialised row's, not the template's", () => {
  const row: SeriesRow = {
    ...WEEKLY,
    reminders: [
      template("t-weekly", 30),
      materialised("m-mon", "2026-11-02", 15),
    ],
  };
  const p = plan([row], MON_0800);
  assertEquals(
    p.candidates.map((c: OccurrenceReminder) => [c.id, c.minutes_before]),
    [["m-mon", 15]],
  );
  assertEquals(p.inserts, []);
});

Deno.test("AC-1: a materialised row whose occurrence is outside the range is not a candidate", () => {
  const row: SeriesRow = {
    ...DAILY,
    reminders: [
      template("t-daily", 30),
      materialised("m-sun", "2026-11-01", 30),
      materialised("m-mon", "2026-11-02", 30),
      materialised("m-tue", "2026-11-03", 30),
      materialised("m-wed", "2026-11-04", 30),
    ],
  };
  const p = plan([row], MON_0800);
  assertEquals(p.candidates.map((c: OccurrenceReminder) => c.id), [
    "m-mon",
    "m-tue",
  ]);
  assertEquals(p.inserts, []);
});

Deno.test("AC-1 (Block 6 lookback control): a daily all-day series is materialised at 08:00 though today's occurrence started at midnight", () => {
  const allDay = seriesRow({
    id: "s-all-day",
    starts_at: "2026-11-02T00:00:00+00:00",
    ends_at: "2026-11-03T00:00:00+00:00",
    all_day: true,
    recurrence: UTC_DAILY,
    reminders: [template("t-all-day", -540)],
  });
  assertEquals(plan([allDay], MON_0800).inserts, [
    {
      event_id: "s-all-day",
      occurrence_date: "2026-11-02",
      minutes_before: -540,
    },
    {
      event_id: "s-all-day",
      occurrence_date: "2026-11-03",
      minutes_before: -540,
    },
    {
      event_id: "s-all-day",
      occurrence_date: "2026-11-04",
      minutes_before: -540,
    },
  ]);
  const later = plan(
    [{
      ...allDay,
      reminders: [
        template("t-all-day", -540),
        materialised("m-mon", "2026-11-02", -540),
      ],
    }],
    new Date("2026-11-02T09:00:00.000Z"),
  );
  assertEquals(later.candidates.map((c: OccurrenceReminder) => c.id), [
    "m-mon",
  ]);
  assertEquals(
    later.candidates[0]!.occurrence.startsAt.toISOString(),
    "2026-11-02T00:00:00.000Z",
  );
});

Deno.test("AC-1 (lookback control): an occurrence that ended 2 minutes ago is still found, so its reminder can fire inside the due window", () => {
  // 08:57-08:58, minutes_before 0, run at 09:00: fires 08:57, inside
  // [08:55, 09:00]. A range starting at `now` would not return it.
  const row = seriesRow({
    id: "s-minute",
    starts_at: "2026-11-02T08:57:00+00:00",
    ends_at: "2026-11-02T08:58:00+00:00",
    recurrence: UTC_DAILY,
    reminders: [
      template("t-minute", 0),
      materialised("m-mon", "2026-11-02", 0),
    ],
  });
  const p = plan([row], new Date("2026-11-02T09:00:00.000Z"));
  assertEquals(p.candidates.map((c: OccurrenceReminder) => c.id), ["m-mon"]);
  assertEquals(p.inserts.map((i: NewReminder) => i.occurrence_date), [
    "2026-11-03",
    "2026-11-04",
  ]);
});

Deno.test("AC-1: several series are planned in row order, each series' inserts in occurrence order", () => {
  const p = plan([DAILY, WEEKLY], MON_0800);
  assertEquals(p.inserts, [
    { event_id: "s-daily", occurrence_date: "2026-11-02", minutes_before: 30 },
    { event_id: "s-daily", occurrence_date: "2026-11-03", minutes_before: 30 },
    { event_id: "s-weekly", occurrence_date: "2026-11-02", minutes_before: 30 },
  ]);
});

Deno.test("plan of no series is empty", () => {
  assertEquals(plan([], MON_0800), {
    inserts: [],
    candidates: [],
    skipped: [],
  });
});

// ================================================================ plan: AC-2

Deno.test("AC-2: a cancelled occurrence gets no row, and a row materialised before the cancellation is not a candidate", () => {
  const row: SeriesRow = {
    ...DAILY,
    reminders: [
      template("t-daily", 30),
      materialised("m-mon", "2026-11-02", 30),
      materialised("m-tue", "2026-11-03", 30),
    ],
    event_overrides: [override("2026-11-03", { cancelled: true })],
  };
  const p = plan([row], MON_0800);
  assertEquals(p.inserts, [], "the cancelled Tuesday was inserted");
  assertEquals(
    p.candidates.map((c: OccurrenceReminder) => c.id),
    ["m-mon"],
    "Tuesday's row was a candidate after Tuesday was cancelled",
  );
  const fresh = plan(
    [{ ...row, reminders: [template("t-daily", 30)] }],
    MON_0800,
  );
  assertEquals(fresh.inserts, [
    { event_id: "s-daily", occurrence_date: "2026-11-02", minutes_before: 30 },
  ]);
});

Deno.test("AC-2: an occurrence moved to 10:00 is still materialised, and its candidate carries the moved start", () => {
  const moved = seriesRow({
    id: "s-moved",
    starts_at: "2026-11-02T09:00:00+00:00",
    ends_at: "2026-11-02T10:00:00+00:00",
    recurrence: UTC_WEEKLY,
    reminders: [template("t-moved", 30)],
    event_overrides: [override("2026-11-02", {
      starts_at: "2026-11-02T10:00:00+00:00",
      ends_at: "2026-11-02T11:00:00+00:00",
      title: "Gym (late)",
    })],
  });
  assertEquals(plan([moved], MON_0800).inserts, [
    { event_id: "s-moved", occurrence_date: "2026-11-02", minutes_before: 30 },
  ]);
  const withRow: SeriesRow = {
    ...moved,
    reminders: [
      template("t-moved", 30),
      materialised("m-mon", "2026-11-02", 30),
    ],
  };
  assertEquals(plan([withRow], MON_0800).candidates, [
    {
      id: "m-mon",
      minutes_before: 30,
      sent_at: null,
      occurrence: occ(
        moved,
        "2026-11-02",
        "2026-11-02T10:00:00.000Z",
        "2026-11-02T11:00:00.000Z",
        { title: "Gym (late)" },
      ),
      startTz: "UTC",
    },
  ]);
});

// ================================================================ plan: AC-4

Deno.test("AC-4: run Saturday 24 October 10:00Z, a 09:00 London weekly series inserts Monday 26 October (after the clocks go back)", () => {
  assertEquals(plan([LONDON], new Date("2026-10-24T10:00:00.000Z")), {
    inserts: [
      {
        event_id: "s-london",
        occurrence_date: "2026-10-26",
        minutes_before: 30,
      },
    ],
    candidates: [],
    skipped: [],
  });
});

Deno.test("AC-4: run Monday 26 October 08:31Z with that row embedded, the candidate's occurrence starts 09:00 GMT = 09:00Z, not 08:00Z", () => {
  const row: SeriesRow = {
    ...LONDON,
    reminders: [
      template("t-london", 30),
      materialised("m-26", "2026-10-26", 30),
    ],
  };
  const p = plan([row], new Date("2026-10-26T08:31:00.000Z"));
  assertEquals(p.inserts, []);
  assertEquals(p.candidates, [
    {
      id: "m-26",
      minutes_before: 30,
      sent_at: null,
      occurrence: occ(
        row,
        "2026-10-26",
        "2026-10-26T09:00:00.000Z",
        "2026-10-26T10:00:00.000Z",
      ),
      startTz: "Europe/London",
    },
  ]);
});

// ================================================================ plan: AC-5

Deno.test("AC-5: a series whose template is soft-deleted inserts nothing and has no candidates, even with a live materialised row", () => {
  const row: SeriesRow = {
    ...DAILY,
    reminders: [
      template("t-daily", 30, "2026-11-01T18:00:00+00:00"),
      materialised("m-mon", "2026-11-02", 30),
    ],
  };
  assertEquals(plan([row], MON_0800), {
    inserts: [],
    candidates: [],
    skipped: [],
  });
});

Deno.test("AC-5: a series with no reminder at all contributes nothing and is not reported as skipped", () => {
  assertEquals(plan([{ ...DAILY, reminders: [] }], MON_0800), {
    inserts: [],
    candidates: [],
    skipped: [],
  });
});

Deno.test("AC-5: a soft-deleted template does not stop the next series being planned", () => {
  const dead: SeriesRow = {
    ...DAILY,
    id: "s-dead",
    reminders: [template("t-dead", 30, "2026-11-01T18:00:00+00:00")],
  };
  assertEquals(plan([dead, WEEKLY], MON_0800).inserts, [
    { event_id: "s-weekly", occurrence_date: "2026-11-02", minutes_before: 30 },
  ]);
});

// ================================================================ plan: skipped

// CAL-130 AC-5 (Contract Block 3): every rule below is one today's narrowing
// parser ACCEPTED - it kept freq, until and tz and dropped the bad key - so the
// series was served as plain weekly. The one parser refuses each.
const UNREADABLE_RULES: [string, Record<string, unknown>][] = [
  ["an interval of 0", { freq: "weekly", interval: 0, until: null, tz: "UTC" }],
  [
    "a byWeekday entry of 9",
    { freq: "weekly", byWeekday: [1, 9], until: null, tz: "UTC" },
  ],
  ["a count of 0", { freq: "weekly", count: 0, until: null, tz: "UTC" }],
  ["a count of null", { freq: "weekly", count: null, until: null, tz: "UTC" }],
  [
    'monthly "first" on a weekly rule',
    { freq: "weekly", monthly: "first", until: null, tz: "UTC" },
  ],
];

/** String(err.message) of what `expand` throws for an unknown zone, read from
 *  the expander itself rather than pinning a runtime's wording. */
function unknownZoneMessage(tz: string): string {
  try {
    expand(
      {
        id: "s-mars",
        title: "x",
        kindId: "k",
        startsAt: new Date("2026-11-02T08:30:00Z"),
        endsAt: new Date("2026-11-02T09:30:00Z"),
        allDay: false,
        location: null,
        notes: null,
        recurrence: { freq: "daily", until: null, tz },
      },
      [],
      { start: MON_0800, end: new Date("2026-11-04T08:00:00Z") },
    );
  } catch (err) {
    return String((err as Error).message);
  }
  return "";
}

Deno.test('CAL-130 AC-5: a series whose rule the scheduler cannot read is skipped with reason "recurrence" and contributes nothing; an unknown zone is still skipped with its message; the healthy series is served', () => {
  const message = unknownZoneMessage("Mars/Olympus");
  assertEquals(
    message.includes("Mars/Olympus"),
    true,
    `expand did not throw a message naming the zone: "${message}"`,
  );
  const mars: SeriesRow = {
    ...DAILY,
    id: "s-mars",
    recurrence: { freq: "daily", until: null, tz: "Mars/Olympus" },
    reminders: [template("t-mars", 30)],
  };
  for (const [label, rule] of UNREADABLE_RULES) {
    const bad: SeriesRow = {
      ...DAILY,
      id: "s-bad",
      recurrence: rule,
      reminders: [
        template("t-bad", 30),
        materialised("m-bad", "2026-11-02", 30),
      ],
    };
    assertEquals(
      plan([bad, mars, WEEKLY], MON_0800),
      {
        inserts: [
          {
            event_id: "s-weekly",
            occurrence_date: "2026-11-02",
            minutes_before: 30,
          },
        ],
        candidates: [],
        skipped: [
          { seriesId: "s-bad", reason: "recurrence" },
          { seriesId: "s-mars", reason: message },
        ],
      },
      `${label}: s-bad must be skipped as "recurrence", with no insert and no candidate`,
    );
  }
});

Deno.test("a series in an unknown zone is skipped with the expander's message, contributes nothing, and the next series is planned", () => {
  const mars: SeriesRow = {
    ...DAILY,
    id: "s-mars",
    recurrence: { freq: "daily", until: null, tz: "Mars/Olympus" },
    reminders: [
      template("t-mars", 30),
      materialised("m-mars", "2026-11-02", 30),
    ],
  };
  // The reason is String(err.message) of what `expand` throws; read it from
  // the expander itself rather than pinning a runtime's wording.
  let message = "";
  try {
    expand(
      {
        id: "s-mars",
        title: "x",
        kindId: "k",
        startsAt: new Date("2026-11-02T08:30:00Z"),
        endsAt: new Date("2026-11-02T09:30:00Z"),
        allDay: false,
        location: null,
        notes: null,
        recurrence: { freq: "daily", until: null, tz: "Mars/Olympus" },
      },
      [],
      { start: MON_0800, end: new Date("2026-11-04T08:00:00Z") },
    );
  } catch (err) {
    message = String((err as Error).message);
  }
  assertEquals(
    message.includes("Mars/Olympus"),
    true,
    `expand did not throw a message naming the zone: "${message}"`,
  );
  assertEquals(plan([mars, WEEKLY], MON_0800), {
    inserts: [
      {
        event_id: "s-weekly",
        occurrence_date: "2026-11-02",
        minutes_before: 30,
      },
    ],
    candidates: [],
    skipped: [{ seriesId: "s-mars", reason: message }],
  });
});

// ================================================================ CAL-125
//
// CAL-125 Contract Blocks 0, 1, 2 and 5: the series read carries start_date,
// end_date and start_tz; `plan` hands them to the expander and labels each
// candidate with Block 0's zone. SETTLED (AC-2): the keys and instants are
// Block 1's, read out, never derived; the v1 reading of each is in the
// assertion message.

const CHICAGO = "America/Chicago";
const TOKYO = "Asia/Tokyo";

// ---------------------------------------------------------------- zoneOf

Deno.test("CAL-125 Block 0: zoneOf is the FIRST non-null candidate when isZone accepts it, else null - it never falls through past an unknown zone", () => {
  assertEquals(zoneOf(TOKYO), TOKYO);
  assertEquals(zoneOf(null, TOKYO), TOKYO, "a null candidate is skipped");
  assertEquals(zoneOf(undefined, null, CHICAGO), CHICAGO);
  assertEquals(zoneOf(TOKYO, CHICAGO), TOKYO, "the first non-null wins");
  assertEquals(
    zoneOf("Mars/Olympus", CHICAGO),
    null,
    "fell through to a later zone past an unknown one (CAL-120 PO decision 3)",
  );
  assertEquals(zoneOf("Mars/Olympus"), null);
  assertEquals(zoneOf("+05:00"), null, "a bare offset is no zone");
  assertEquals(zoneOf(), null);
  assertEquals(zoneOf(null, undefined), null);
});

// ---------------------------------------------------------------- toSeries / toOverride

Deno.test("CAL-125 Block 2: toSeries carries start_date, end_date and start_tz as startDate, endDate and startTz - start_tz verbatim, not through zoneOf", () => {
  const s = toSeries(
    seriesRow({
      id: "s-dated",
      starts_at: "2027-03-13T00:00:00+00:00",
      ends_at: "2027-03-14T00:00:00+00:00",
      all_day: true,
      start_date: "2027-03-13",
      end_date: "2027-03-13",
      start_tz: CHICAGO,
    }),
    UTC_DAILY,
  );
  assertEquals(s.startDate, "2027-03-13");
  assertEquals(s.endDate, "2027-03-13");
  assertEquals(s.startTz, CHICAGO);
  const mars = toSeries(
    seriesRow({
      id: "s-mars",
      starts_at: "2027-03-13T15:00:00+00:00",
      ends_at: "2027-03-13T16:00:00+00:00",
      start_tz: "Mars/Olympus",
    }),
    UTC_DAILY,
  );
  assertEquals(
    mars.startTz,
    "Mars/Olympus",
    "an unknown start_tz must reach the expander, which throws and is skipped",
  );
});

Deno.test("CAL-125 Block 2: toOverride carries start_date and end_date and no zone (Override has none)", () => {
  assertEquals(
    toOverride(override("2027-03-14", {
      start_date: "2027-03-15",
      end_date: "2027-03-15",
      start_tz: CHICAGO,
    })),
    {
      occurrenceDate: "2027-03-14",
      cancelled: false,
      title: null,
      kindId: null,
      startsAt: null,
      endsAt: null,
      allDay: null,
      location: null,
      notes: null,
      startDate: "2027-03-15",
      endDate: "2027-03-15",
    },
  );
});

// ---------------------------------------------------------------- AC-2: the all-day series

/** Block 1's all-day series: daily 13 to 15 March 2027 in Chicago, -540. */
function allDaySeries(
  startsAt: string,
  endsAt: string,
  fields: Partial<SeriesRow> = {},
): SeriesRow {
  return seriesRow({
    id: "s-allday",
    starts_at: startsAt,
    ends_at: endsAt,
    all_day: true,
    start_date: "2027-03-13",
    end_date: "2027-03-13",
    start_tz: CHICAGO,
    recurrence: { freq: "daily", until: "2027-03-15", tz: CHICAGO },
    reminders: [template("t-allday", -540)],
    ...fields,
  });
}
const ALLDAY_SHAPES: [string, SeriesRow][] = [
  [
    "CAL-121 shape",
    allDaySeries("2027-03-13T00:00:00+00:00", "2027-03-14T00:00:00+00:00"),
  ],
  [
    "v1 shape",
    allDaySeries("2027-03-13T06:00:00+00:00", "2027-03-14T06:00:00+00:00"),
  ],
];
/** Holds all three days in [now - 5 min, now + 48 h). */
const MAR13_NOON = new Date("2027-03-13T12:00:00.000Z");
const WITH_ROWS = [
  template("t-allday", -540),
  materialised("m-13", "2027-03-13", -540),
  materialised("m-14", "2027-03-14", -540),
  materialised("m-15", "2027-03-15", -540),
];

Deno.test("CAL-125 AC-2: in both stored shapes the all-day series is materialised under its three dates, 13, 14 and 15 March", () => {
  for (const [shape, series] of ALLDAY_SHAPES) {
    const p = plan([series], MAR13_NOON);
    assertEquals(p.skipped, [], shape);
    assertEquals(
      p.inserts.map((i: NewReminder) => i.occurrence_date),
      ["2027-03-13", "2027-03-14", "2027-03-15"],
      `${shape}: the v1 reading of the CAL-121 shape keys it a day early (2027-03-12 onwards)`,
    );
    assertEquals(
      p.inserts.map((i: NewReminder) => i.minutes_before),
      [-540, -540, -540],
    );
  }
});

Deno.test("CAL-125 AC-2: in both stored shapes the three reminders fire at 09:00 on Chicago's clock across the spring-forward - 15:00Z, 14:00Z, 14:00Z", () => {
  for (const [shape, series] of ALLDAY_SHAPES) {
    const p = plan([{ ...series, reminders: WITH_ROWS }], MAR13_NOON);
    assertEquals(
      p.candidates.map((c: OccurrenceReminder) => c.id),
      ["m-13", "m-14", "m-15"],
      shape,
    );
    assertEquals(
      p.candidates.map((c: OccurrenceReminder) => c.startTz),
      [CHICAGO, CHICAGO, CHICAGO],
      `${shape}: the candidates' zone`,
    );
    assertEquals(
      p.candidates.map((c: OccurrenceReminder) =>
        occurrenceFireAt(c).toISOString()
      ),
      [
        "2027-03-13T15:00:00.000Z",
        "2027-03-14T14:00:00.000Z",
        "2027-03-15T14:00:00.000Z",
      ],
      `${shape}: the v1 reading fires the CAL-121 shape at 09:00Z and the v1 shape's 14 March at 15:00Z (10:00 CDT)`,
    );
    assertEquals(
      p.candidates.map((c: OccurrenceReminder) => c.occurrence.startDate),
      ["2027-03-13", "2027-03-14", "2027-03-15"],
      `${shape}: each occurrence carries its date`,
    );
  }
});

// ---------------------------------------------------------------- AC-2: the timed series

/** Block 1's timed series: weekly 09:00 CST from 7 March 2027, 30 minutes. */
const TIMED = seriesRow({
  id: "s-timed",
  starts_at: "2027-03-07T15:00:00+00:00",
  ends_at: "2027-03-07T16:00:00+00:00",
  start_tz: CHICAGO,
  // Writers keep these equal; split here so the test can tell which is read.
  recurrence: { freq: "weekly", until: null, tz: TOKYO },
  reminders: [template("t-timed", 30)],
});

Deno.test("CAL-125 AC-2: a timed series repeats on its start_tz - keyed 7, 14 and 21 March, not recurrence.tz's 8, 15 and 22", () => {
  const runs: [string, string][] = [
    ["2027-03-07T14:00:00.000Z", "2027-03-07"],
    ["2027-03-14T13:00:00.000Z", "2027-03-14"],
    ["2027-03-21T13:00:00.000Z", "2027-03-21"],
  ];
  for (const [now, key] of runs) {
    const p = plan([TIMED], new Date(now));
    assertEquals(p.skipped, []);
    assertEquals(
      p.inserts.map((i: NewReminder) => i.occurrence_date),
      [key],
      `run at ${now}: the v1 reading (Tokyo) keys the occurrence a day later`,
    );
  }
});

Deno.test("CAL-125 AC-2: the timed series' 14 March reminder fires at 13:30Z (09:00 CDT less 30 min) and is labelled Chicago", () => {
  const p = plan(
    [{
      ...TIMED,
      reminders: [
        template("t-timed", 30),
        materialised("m-14", "2027-03-14", 30),
      ],
    }],
    new Date("2027-03-14T13:30:00.000Z"),
  );
  assertEquals(
    p.candidates.map((c: OccurrenceReminder) => c.id),
    ["m-14"],
    "the v1 reading keys the occurrence 2027-03-15, so m-14 is no candidate",
  );
  const c = p.candidates[0]!;
  assertEquals(c.occurrence.startsAt.toISOString(), "2027-03-14T14:00:00.000Z");
  assertEquals(
    occurrenceFireAt(c).toISOString(),
    "2027-03-14T13:30:00.000Z",
    "v1 reading: 2027-03-14T15:00Z start",
  );
  assertEquals(c.startTz, CHICAGO);
  const payload = payloadForOccurrence(c);
  assertEquals(payload.startTz, CHICAGO);
  assertEquals(
    "startDate" in payload,
    false,
    "a timed payload has a startDate",
  );
});

// ---------------------------------------------------------------- Block 2: overrides

const ALLDAY_WITH_14 = allDaySeries(
  "2027-03-13T00:00:00+00:00",
  "2027-03-14T00:00:00+00:00",
  {
    reminders: [
      template("t-allday", -540),
      materialised("m-14", "2027-03-14", -540),
    ],
  },
);

Deno.test("CAL-125 Block 2 (PO decision 4): an override's own start_tz wins for its occurrence - Tokyo fires at 2027-03-14T00:00Z and labels the payload Tokyo", () => {
  const series: SeriesRow = {
    ...ALLDAY_WITH_14,
    event_overrides: [override("2027-03-14", {
      start_date: "2027-03-14",
      end_date: "2027-03-14",
      start_tz: TOKYO,
    })],
  };
  const p = plan([series], new Date("2027-03-14T00:00:00.000Z"));
  const c = p.candidates.find((x: OccurrenceReminder) => x.id === "m-14");
  assertEquals(c?.startTz, TOKYO, "the series' Chicago was used");
  assertEquals(
    occurrenceFireAt(c!).toISOString(),
    "2027-03-14T00:00:00.000Z",
    "Chicago's reading is 14:00Z",
  );
  const payload = payloadForOccurrence(c!);
  assertEquals(payload.startTz, TOKYO);
  assertEquals(payload.startDate, "2027-03-14");
});

Deno.test("CAL-125 Block 2: an override a v1 client moved a day later stays keyed 14 March, fires at 2027-03-15T14:00Z and carries startDate 2027-03-15", () => {
  const series: SeriesRow = {
    ...ALLDAY_WITH_14,
    event_overrides: [override("2027-03-14", {
      starts_at: "2027-03-15T05:00:00+00:00",
      ends_at: "2027-03-16T05:00:00+00:00",
      start_date: "2027-03-15",
      end_date: "2027-03-15",
      start_tz: CHICAGO,
    })],
  };
  // Planned while the GENERATED 14 March span [14 Mar 00:00Z, 15 Mar 00:00Z)
  // is still in range: `expand` tests the range against the generated span,
  // not the moved one, so a run at the fire instant itself (15 March 14:00Z)
  // no longer finds this occurrence. That limit is shared/recurrence.ts's and
  // v1's, out of this story's scope; see the handoff (Contract Block 2 amended).
  const p = plan([series], new Date("2027-03-14T12:00:00.000Z"));
  const c = p.candidates.find((x: OccurrenceReminder) => x.id === "m-14");
  assertEquals(c?.occurrence.occurrenceDate, "2027-03-14");
  assertEquals(c?.startTz, CHICAGO);
  assertEquals(
    occurrenceFireAt(c!).toISOString(),
    "2027-03-15T14:00:00.000Z",
    "firing by the placed instant (UTC midnight of 15 March) + 540 min gives 2027-03-15T09:00Z",
  );
  const payload = payloadForOccurrence(c!);
  assertEquals(payload.startDate, "2027-03-15");
  assertEquals(payload.startsAt, "2027-03-15T05:00:00.000Z");
});

Deno.test("CAL-125 Block 2 / AC-3: an override with the three new keys null or absent changes nothing about its occurrence's zone or date", () => {
  const variants: [string, OverrideRow][] = [
    ["absent", override("2027-03-14", { title: "Day two" })],
    [
      "null",
      override("2027-03-14", {
        title: "Day two",
        start_date: null,
        end_date: null,
        start_tz: null,
      }),
    ],
  ];
  for (const [label, o] of variants) {
    const p = plan(
      [{ ...ALLDAY_WITH_14, event_overrides: [o] }],
      new Date("2027-03-14T14:00:00.000Z"),
    );
    const c = p.candidates.find((x: OccurrenceReminder) => x.id === "m-14");
    assertEquals(c?.occurrence.title, "Day two", label);
    assertEquals(c?.startTz, CHICAGO, `${label}: the zone changed`);
    assertEquals(c?.occurrence.startDate, "2027-03-14", `${label}: the date`);
    assertEquals(
      occurrenceFireAt(c!).toISOString(),
      "2027-03-14T14:00:00.000Z",
      label,
    );
  }
});

// ---------------------------------------------------------------- Block 5: nulls and unknown zones

Deno.test("CAL-125 Block 5 / AC-3: a series with no new keys repeats on recurrence.tz as before, and its candidates carry recurrence.tz as startTz", () => {
  const row: SeriesRow = {
    ...LONDON,
    reminders: [
      template("t-london", 30),
      materialised("m-26", "2026-10-26", 30),
    ],
  };
  const p = plan([row], new Date("2026-10-26T08:31:00.000Z"));
  assertEquals(p.candidates.map((c: OccurrenceReminder) => c.startTz), [
    "Europe/London",
  ]);
  assertEquals(
    occurrenceFireAt(p.candidates[0]!).toISOString(),
    "2026-10-26T08:30:00.000Z",
  );
});

Deno.test("CAL-125 Block 5: a TIMED series whose start_tz isZone refuses is skipped with the expander's message, and the next series is planned", () => {
  const mars: SeriesRow = {
    ...DAILY,
    id: "s-mars-tz",
    start_tz: "Mars/Olympus",
    reminders: [template("t-mars", 30)],
  };
  let message = "";
  try {
    expand(
      {
        id: "s-mars-tz",
        title: "x",
        kindId: "k",
        startsAt: new Date("2026-11-02T08:30:00Z"),
        endsAt: new Date("2026-11-02T09:30:00Z"),
        allDay: false,
        location: null,
        notes: null,
        recurrence: UTC_DAILY,
        startTz: "Mars/Olympus",
      },
      [],
      { start: MON_0800, end: new Date("2026-11-04T08:00:00Z") },
    );
  } catch (err) {
    message = String((err as Error).message);
  }
  assertEquals(
    message.includes("Mars/Olympus"),
    true,
    `expand did not throw a message naming the zone: "${message}"`,
  );
  const p = plan([mars, WEEKLY], MON_0800);
  assertEquals(p.skipped, [{ seriesId: "s-mars-tz", reason: message }]);
  assertEquals(p.inserts, [
    { event_id: "s-weekly", occurrence_date: "2026-11-02", minutes_before: 30 },
  ]);
});

Deno.test("CAL-125 Block 5: a DATED series whose start_tz isZone refuses is not skipped; its candidates have startTz null - not recurrence.tz - and fire by the occurrence's instant", () => {
  const series = allDaySeries(
    "2027-03-13T00:00:00+00:00",
    "2027-03-14T00:00:00+00:00",
    { start_tz: "Mars/Olympus", reminders: WITH_ROWS },
  );
  const p = plan([series], MAR13_NOON);
  assertEquals(p.skipped, []);
  assertEquals(p.candidates.map((c: OccurrenceReminder) => c.startTz), [
    null,
    null,
    null,
  ], "fell through to recurrence.tz Chicago past the unknown start_tz");
  assertEquals(
    p.candidates.map((c: OccurrenceReminder) =>
      occurrenceFireAt(c).toISOString()
    ),
    [
      "2027-03-13T09:00:00.000Z",
      "2027-03-14T09:00:00.000Z",
      "2027-03-15T09:00:00.000Z",
    ],
  );
  const payload = payloadForOccurrence(p.candidates[1]!);
  assertEquals(payload.startTz, null);
  assertEquals("startDate" in payload, false);
  assertEquals(payload.startsAt, "2027-03-14T00:00:00.000Z");
});

// ================================================================ CAL-130
//
// CAL-130 Contract Block 3: the scheduler reads the one parser's rule and
// hands the expander every key. AC-4 and AC-6 are SETTLED: the dates are
// Block 7's, read out, not derived. Each run sees 48 hours ahead, so one run
// a day at 08:00Z cannot miss an occurrence at 10:00Z; after each run its
// inserts are added to the row as materialised rows, as the database would
// hold them, so a later run does not insert the same date again.

Deno.test("CAL-130 Block 3: toSeries hands the expander the rule it was given, every key", () => {
  const row = seriesRow({
    id: "s-every",
    starts_at: "2026-11-02T10:00:00+00:00",
    ends_at: "2026-11-02T11:00:00+00:00",
    recurrence: EVERY_KEY_RULE,
  });
  assertEquals(toSeries(row, EVERY_KEY_RULE).recurrence, EVERY_KEY_RULE);
});

/** One `plan` per day at 08:00Z from `first` to `last` inclusive. */
function materialiseDaily(
  row: SeriesRow,
  first: string,
  last: string,
): { runs: number; inserts: NewReminder[]; skipped: unknown[] } {
  const inserts: NewReminder[] = [];
  const skipped: unknown[] = [];
  let runs = 0;
  const end = new Date(last).getTime();
  for (let t = new Date(first).getTime(); t <= end; t += 24 * HOUR) {
    const p = plan([row], new Date(t));
    runs += 1;
    skipped.push(...p.skipped);
    for (const ins of p.inserts) {
      inserts.push(ins);
      row.reminders.push(
        materialised(
          `m-${ins.occurrence_date}`,
          ins.occurrence_date,
          ins.minutes_before,
        ),
      );
    }
  }
  return { runs, inserts, skipped };
}

Deno.test("CAL-130 AC-4: every 2 weeks on Monday and Thursday, 4 times - one reminder row for each of 2, 5, 16 and 19 November and no other", () => {
  const row = seriesRow({
    id: "s-custom",
    starts_at: "2026-11-02T10:00:00+00:00",
    ends_at: "2026-11-02T11:00:00+00:00",
    recurrence: {
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 4],
      count: 4,
      until: null,
      tz: "UTC",
    },
    reminders: [template("t-custom", 30)],
  });
  const got = materialiseDaily(
    row,
    "2026-11-01T08:00:00.000Z",
    "2026-12-05T08:00:00.000Z",
  );
  assertEquals(got.runs, 35, "the loop is Block 3's 35 daily runs");
  assertEquals(got.inserts, [
    { event_id: "s-custom", occurrence_date: "2026-11-02", minutes_before: 30 },
    { event_id: "s-custom", occurrence_date: "2026-11-05", minutes_before: 30 },
    { event_id: "s-custom", occurrence_date: "2026-11-16", minutes_before: 30 },
    { event_id: "s-custom", occurrence_date: "2026-11-19", minutes_before: 30 },
  ]);
  assertEquals(got.skipped, [], "no run skips the series");
});

Deno.test("CAL-130 AC-6: the last Friday of every month - one reminder row for each of 30 October, 27 November, 25 December and 29 January and no other", () => {
  const row = seriesRow({
    id: "s-last-friday",
    starts_at: "2026-10-30T10:00:00+00:00",
    ends_at: "2026-10-30T11:00:00+00:00",
    recurrence: { freq: "monthly", monthly: "last", until: null, tz: "UTC" },
    reminders: [template("t-last-friday", 30)],
  });
  const got = materialiseDaily(
    row,
    "2026-10-29T08:00:00.000Z",
    "2027-01-31T08:00:00.000Z",
  );
  assertEquals(got.runs, 95, "the loop is daily from 29 October to 31 January");
  assertEquals(got.inserts, [
    {
      event_id: "s-last-friday",
      occurrence_date: "2026-10-30",
      minutes_before: 30,
    },
    {
      event_id: "s-last-friday",
      occurrence_date: "2026-11-27",
      minutes_before: 30,
    },
    {
      event_id: "s-last-friday",
      occurrence_date: "2026-12-25",
      minutes_before: 30,
    },
    {
      event_id: "s-last-friday",
      occurrence_date: "2027-01-29",
      minutes_before: 30,
    },
  ]);
  assertEquals(got.skipped, [], "no run skips the series");
});
