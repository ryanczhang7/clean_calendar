import { afterAll, describe, expect, it, vi } from "vitest";
import {
  deletedLabel,
  deletedSeriesLabel,
  landedStart,
  movedLabel,
  moveEvent,
  moveToDay,
  moveToSlot,
  resizeBy,
  resizedLabel,
  type Span,
  STEP_MINUTES,
  seriesSpan,
  spanPatch,
} from "./moveEvent";

// CAL-013 Contract, Block 1 (AC-1, and the arithmetic of AC-2 and AC-3).
// MECHANICAL: every expected instant is one of Block 1's worked examples, or
// a contrast case a plausible wrong implementation fails, with the wrong
// value it would give written beside it. Every instant is built with the
// local-time constructor.
//
// The zone is pinned HERE, not left to the machine: Sun 1 Nov 2026 02:00
// America/Chicago ends daylight saving, and every DST contrast below
// (elapsed-ms all-day moves, wall-time timed moves, +24h day moves) gives
// the right answer by accident in UTC, where a CI runner usually is -
// measured with node in both zones (story Handoff, negative controls).
// Node re-reads TZ on assignment; the first case checks that it did.
vi.stubEnv("TZ", "America/Chicago");
afterAll(() => {
  vi.unstubAllEnvs();
});

/** Local time, `month` 1..12. */
const at = (month: number, date: number, hour = 0, minute = 0) =>
  new Date(2026, month - 1, date, hour, minute);

const timed = (startsAt: Date, endsAt: Date) => ({
  startsAt,
  endsAt,
  allDay: false,
});
const allDay = (startsAt: Date, endsAt: Date) => ({
  startsAt,
  endsAt,
  allDay: true,
});
const span = (startsAt: Date, endsAt: Date): Span => ({ startsAt, endsAt });

describe("the zone these cases are written for", () => {
  it("is one where Sun 1 Nov 2026 ends daylight saving: 31 Oct is UTC-5, 2 Nov is UTC-6", () => {
    expect(at(10, 31, 12).getTimezoneOffset()).toBe(300);
    expect(at(11, 2, 12).getTimezoneOffset()).toBe(360);
  });
});

describe("STEP_MINUTES (components.md, Event chip: nudge and resize step)", () => {
  it("is 15", () => {
    expect(STEP_MINUTES).toBe(15);
  });
});

describe("moveEvent keeps the duration (AC-1, Block 1)", () => {
  it("a timed 14 Oct 09:00 - 10:30 moved to 15 Oct 14:00 is 15 Oct 14:00 - 15:30", () => {
    expect(
      moveEvent(timed(at(10, 14, 9), at(10, 14, 10, 30)), at(10, 15, 14)),
    ).toStrictEqual(span(at(10, 15, 14), at(10, 15, 15, 30)));
  });

  it("a timed move keeps the ELAPSED duration across the DST change: 30 Oct 23:00 - 31 Oct 03:00 (4 h) moved to 31 Oct 23:00 ends 1 Nov 02:00, not 03:00", () => {
    expect(
      moveEvent(timed(at(10, 30, 23), at(10, 31, 3)), at(10, 31, 23)),
    ).toStrictEqual(span(at(10, 31, 23), at(11, 1, 2)));
  });

  it("a timed event spanning the DST change (31 Oct 22:00 - 1 Nov 02:00, 5 h elapsed) moved to 2 Nov 09:00 ends 14:00, not 13:00", () => {
    expect(
      moveEvent(timed(at(10, 31, 22), at(11, 1, 2)), at(11, 2, 9)),
    ).toStrictEqual(span(at(11, 2, 9), at(11, 2, 14)));
  });

  it("an all-day [12 Oct, 15 Oct) - three days - moved to 20 Oct is [20 Oct, 23 Oct)", () => {
    expect(moveEvent(allDay(at(10, 12), at(10, 15)), at(10, 20))).toStrictEqual(
      span(at(10, 20), at(10, 23)),
    );
  });

  it("an all-day newStart is read as its calendar day: [12 Oct, 15 Oct) moved to 20 Oct 15:30 is [20 Oct, 23 Oct)", () => {
    expect(
      moveEvent(allDay(at(10, 12), at(10, 15)), at(10, 20, 15, 30)),
    ).toStrictEqual(span(at(10, 20), at(10, 23)));
  });

  it("Block 1's DST example: all-day [30 Oct, 2 Nov) moved to 31 Oct is [31 Oct, 3 Nov), both at local midnight", () => {
    const moved = moveEvent(allDay(at(10, 30), at(11, 2)), at(10, 31));
    expect(moved).toStrictEqual(span(at(10, 31), at(11, 3)));
    expect(moved.endsAt.getHours()).toBe(0);
  });

  it("an all-day [29 Oct, 31 Oct) moved onto the DST change (to 31 Oct) keeps two calendar days: [31 Oct, 2 Nov), not ending 1 Nov 23:00", () => {
    expect(moveEvent(allDay(at(10, 29), at(10, 31)), at(10, 31))).toStrictEqual(
      span(at(10, 31), at(11, 2)),
    );
  });

  it("an all-day [31 Oct, 2 Nov) moved off the DST change (to 5 Nov) keeps two calendar days: [5 Nov, 7 Nov), not ending 7 Nov 01:00", () => {
    expect(moveEvent(allDay(at(10, 31), at(11, 2)), at(11, 5))).toStrictEqual(
      span(at(11, 5), at(11, 7)),
    );
  });

  it("returns exactly { startsAt, endsAt } and leaves its input alone", () => {
    const input = timed(at(10, 14, 9), at(10, 14, 10, 30));
    const moved = moveEvent(input, at(10, 15, 14));
    expect(Object.keys(moved).sort()).toStrictEqual(["endsAt", "startsAt"]);
    expect(input).toStrictEqual(timed(at(10, 14, 9), at(10, 14, 10, 30)));
  });
});

describe("moveToDay: the date changes, the time of day stays (AC-2 month drop, AC-3 Alt+arrows; Block 1)", () => {
  it("14 Oct 09:00 - 10:30 moved to 16 Oct is 16 Oct 09:00 - 10:30", () => {
    expect(
      moveToDay(timed(at(10, 14, 9), at(10, 14, 10, 30)), at(10, 16)),
    ).toStrictEqual(span(at(10, 16, 9), at(10, 16, 10, 30)));
  });

  it("only the day's date counts: moved to 16 Oct 18:45 it is still 16 Oct 09:00 - 10:30", () => {
    expect(
      moveToDay(timed(at(10, 14, 9), at(10, 14, 10, 30)), at(10, 16, 18, 45)),
    ).toStrictEqual(span(at(10, 16, 9), at(10, 16, 10, 30)));
  });

  it("the wall time is kept across the DST change: 31 Oct 09:00 - 10:00 moved to 2 Nov is 2 Nov 09:00 - 10:00, not 08:00", () => {
    expect(
      moveToDay(timed(at(10, 31, 9), at(10, 31, 10)), at(11, 2)),
    ).toStrictEqual(span(at(11, 2, 9), at(11, 2, 10)));
  });

  it("an event crossing midnight keeps its length: 14 Oct 22:00 - 15 Oct 01:00 moved to 16 Oct is 16 Oct 22:00 - 17 Oct 01:00", () => {
    expect(
      moveToDay(timed(at(10, 14, 22), at(10, 15, 1)), at(10, 16)),
    ).toStrictEqual(span(at(10, 16, 22), at(10, 17, 1)));
  });

  it("an all-day [12 Oct, 15 Oct) moved to 20 Oct is [20 Oct, 23 Oct)", () => {
    expect(moveToDay(allDay(at(10, 12), at(10, 15)), at(10, 20))).toStrictEqual(
      span(at(10, 20), at(10, 23)),
    );
  });
});

describe("moveToSlot: a timed event starts at the slot (AC-2 time-grid drop, Block 1, PO decision 2)", () => {
  it("14 Oct 09:00 - 10:30 dropped on 15 Oct 14:00 is 15 Oct 14:00 - 15:30", () => {
    expect(
      moveToSlot(timed(at(10, 14, 9), at(10, 14, 10, 30)), at(10, 15, 14)),
    ).toStrictEqual(span(at(10, 15, 14), at(10, 15, 15, 30)));
  });

  it("an all-day [14 Oct, 15 Oct) dropped on 16 Oct 14:00 stays all-day on that day: [16 Oct, 17 Oct)", () => {
    expect(
      moveToSlot(allDay(at(10, 14), at(10, 15)), at(10, 16, 14)),
    ).toStrictEqual(span(at(10, 16), at(10, 17)));
  });
});

describe("resizeBy: the end moves by 15 minutes, never closer than 15 to the start (AC-3, Block 1)", () => {
  it("10:00 - 11:15 lengthened by 15 is 10:00 - 11:30", () => {
    expect(
      resizeBy(timed(at(10, 14, 10), at(10, 14, 11, 15)), 15),
    ).toStrictEqual(span(at(10, 14, 10), at(10, 14, 11, 30)));
  });

  it("10:00 - 10:30 shortened by 15 is 10:00 - 10:15", () => {
    expect(
      resizeBy(timed(at(10, 14, 10), at(10, 14, 10, 30)), -15),
    ).toStrictEqual(span(at(10, 14, 10), at(10, 14, 10, 15)));
  });

  it("10:00 - 10:15 shortened by 15 is null: it would end at its start", () => {
    expect(resizeBy(timed(at(10, 14, 10), at(10, 14, 10, 15)), -15)).toBeNull();
  });

  it("10:00 - 10:20 shortened by 15 is null: 10:05 is after the start but less than 15 minutes after it", () => {
    expect(resizeBy(timed(at(10, 14, 10), at(10, 14, 10, 20)), -15)).toBeNull();
  });

  it("an all-day event is never resized: null", () => {
    expect(resizeBy(allDay(at(10, 14), at(10, 15)), 15)).toBeNull();
  });
});

describe("the toast copy (voice.md, Toasts; Block 1; PO decision 5)", () => {
  it('a timed move reads "Moved to Wed 14 Oct, 10:00" - no "today", though 14 Oct is today in every suite', () => {
    expect(movedLabel(span(at(10, 14, 10), at(10, 14, 11)), false)).toBe(
      "Moved to Wed 14 Oct, 10:00",
    );
  });

  it('hours and minutes are two digits: "Moved to Mon 2 Nov, 09:05"', () => {
    expect(movedLabel(span(at(11, 2, 9, 5), at(11, 2, 10)), false)).toBe(
      "Moved to Mon 2 Nov, 09:05",
    );
  });

  it('an all-day move has no time: "Moved to Wed 14 Oct"', () => {
    expect(movedLabel(span(at(10, 14), at(10, 15)), true)).toBe(
      "Moved to Wed 14 Oct",
    );
  });

  it('a resize reads the new end: "Now ends at 11:30"', () => {
    expect(resizedLabel(span(at(10, 14, 10), at(10, 14, 11, 30)))).toBe(
      "Now ends at 11:30",
    );
  });

  it('a resize end before 10:00 is two digits: "Now ends at 09:05"', () => {
    expect(resizedLabel(span(at(10, 14, 8, 50), at(10, 14, 9, 5)))).toBe(
      "Now ends at 09:05",
    );
  });

  it('a delete reads "Deleted Dinner at Nopa"', () => {
    expect(deletedLabel("Dinner at Nopa")).toBe("Deleted Dinner at Nopa");
  });
});

// CAL-025 Contract, Block 5 (AC-6, PO decision 6). "All events in the
// series" with a time change moves the SERIES by the wall-clock delta the
// shown occurrence moved by (calendar days plus local minutes-of-day, PO
// decision 8) - never to the occurrence's absolute dates. Start and
// end each take their own delta, so a resize of the occurrence resizes the
// series. MECHANICAL: AC-6's worked example is the story's own number.
describe("seriesSpan moves the series by the occurrence's delta (CAL-025 Block 5, AC-6)", () => {
  // The series starts Wed 4 Nov 2026 10:00 - 11:00; its 18 November
  // occurrence is dropped on 20 November, keeping its time.
  const SERIES = span(at(11, 4, 10), at(11, 4, 11));
  const SHOWN = span(at(11, 18, 10), at(11, 18, 11));

  it("the 18 November occurrence moved to 20 November moves a 4 November series to 6 November 10:00 - 11:00", () => {
    expect(
      seriesSpan(SERIES, SHOWN, span(at(11, 20, 10), at(11, 20, 11))),
    ).toStrictEqual(span(at(11, 6, 10), at(11, 6, 11)));
  });

  it("is not the occurrence's own dates (the mutation 'return next' gives 20 November)", () => {
    const next = span(at(11, 20, 10), at(11, 20, 11));
    const out = seriesSpan(SERIES, SHOWN, next);
    expect(out.startsAt.getTime()).not.toBe(next.startsAt.getTime());
    expect(out.startsAt).toStrictEqual(at(11, 6, 10));
  });

  it("a move earlier works the same way: 18 to 16 November puts the series on 2 November", () => {
    expect(
      seriesSpan(SERIES, SHOWN, span(at(11, 16, 10), at(11, 16, 11))),
    ).toStrictEqual(span(at(11, 2, 10), at(11, 2, 11)));
  });

  it("a time change on the same day moves the series' time: 10:00 -> 14:30 gives 4 November 14:30 - 15:30", () => {
    expect(
      seriesSpan(SERIES, SHOWN, span(at(11, 18, 14, 30), at(11, 18, 15, 30))),
    ).toStrictEqual(span(at(11, 4, 14, 30), at(11, 4, 15, 30)));
  });

  it("start and end take their own deltas: only the end later by 30 minutes lengthens the series to 11:30", () => {
    expect(
      seriesSpan(SERIES, SHOWN, span(at(11, 18, 10), at(11, 18, 11, 30))),
    ).toStrictEqual(span(at(11, 4, 10), at(11, 4, 11, 30)));
  });

  it("an unchanged span leaves the series where it is", () => {
    expect(seriesSpan(SERIES, SHOWN, SHOWN)).toStrictEqual(SERIES);
  });

  // PO decision 8: the delta is WALL-CLOCK (calendar days plus local
  // minutes-of-day), not milliseconds. Wed 28 Oct 10:00 CDT -> Mon 2 Nov
  // 10:00 CST crosses the 1 Nov DST end: 5 days but 121 elapsed hours.
  // Measured with node in America/Chicago, outside the framework: the
  // millisecond rule gives Mon 12 Oct 11:00 - 12:00 (CDT), the wall-clock
  // rule 10:00 - 11:00. The other cases here sit in November, after the
  // change, where the two rules agree.
  it("across the 1 November DST end it keeps the wall-clock time: a 7 Oct series whose 28 Oct occurrence goes to Mon 2 Nov starts Mon 12 Oct 10:00 - 11:00, not 11:00 - 12:00", () => {
    const series = span(at(10, 7, 10), at(10, 7, 11));
    const shown = span(at(10, 28, 10), at(10, 28, 11));
    const next = span(at(11, 2, 10), at(11, 2, 11));
    expect(next.startsAt.getTime() - shown.startsAt.getTime()).toBe(
      121 * 60 * 60 * 1000,
    );
    const out = seriesSpan(series, shown, next);
    expect(out).toStrictEqual(span(at(10, 12, 10), at(10, 12, 11)));
    expect(out.startsAt.getHours()).toBe(10);
  });

  it("returns new Dates and touches none of its inputs", () => {
    const series = span(at(11, 4, 10), at(11, 4, 11));
    const shown = span(at(11, 18, 10), at(11, 18, 11));
    const next = span(at(11, 20, 10), at(11, 20, 11));
    const out = seriesSpan(series, shown, next);
    expect(out.startsAt).not.toBe(series.startsAt);
    expect(out.endsAt).not.toBe(series.endsAt);
    expect(series).toStrictEqual(span(at(11, 4, 10), at(11, 4, 11)));
    expect(shown).toStrictEqual(span(at(11, 18, 10), at(11, 18, 11)));
    expect(next).toStrictEqual(span(at(11, 20, 10), at(11, 20, 11)));
  });
});

// CAL-077 Contract, Block 2 (AC-1..4): after "All events in the series"
// moves a yearly series, the acted-on occurrence lands on the moved series
// row's date and time, `k` years on, where `k` is the shown occurrence's year
// minus the series row's year. Added on the return to RED (R-1): the page
// tests use one all-day fixture with k = 2 and a moved row that stays in
// 2026, so neither the time of day nor the year arithmetic was pinned.
// MECHANICAL; every instant is local-time, in the zone pinned above.
describe("landedStart: a moved yearly series' occurrence lands on the moved row, k years on (CAL-077 Block 2)", () => {
  it("keeps the time of day: a 25 Feb 2026 09:00 row moved to 4 Mar 2026 09:00, shown in 2028, lands 4 Mar 2028 09:00", () => {
    const out = landedStart(
      "yearly",
      new Date(2026, 1, 25, 9, 0),
      new Date(2026, 2, 4, 9, 0),
      new Date(2028, 1, 25, 9, 0),
      new Date(2028, 2, 3, 9, 0),
    );
    expect(out.getTime()).toBe(new Date(2028, 2, 4, 9, 0).getTime());
  });

  it("adds k to the moved row's year across New Year: a 31 Dec 2026 row moved to 1 Jan 2027, shown 31 Dec 2028, lands 1 Jan 2029, not 1 Jan 2028", () => {
    const out = landedStart(
      "yearly",
      new Date(2026, 11, 31),
      new Date(2027, 0, 1),
      new Date(2028, 11, 31),
      new Date(2029, 0, 1),
    );
    expect(out.getTime()).toBe(new Date(2029, 0, 1).getTime());
  });
});

describe("deletedSeriesLabel (CAL-025 Block 5, AC-5; voice.md Toasts)", () => {
  it('reads "Deleted Spin and all its occurrences"', () => {
    expect(deletedSeriesLabel("Spin")).toBe(
      "Deleted Spin and all its occurrences",
    );
  });

  it("keeps the title verbatim, spaces included", () => {
    expect(deletedSeriesLabel("Dinner at Nopa")).toBe(
      "Deleted Dinner at Nopa and all its occurrences",
    );
  });
});

// CAL-121 Contract, Block 6 (AC-5). MECHANICAL: a DATED all-day event (both
// dates strings) moves by its dates. `newStart` is read as a day on the
// device's clock; the length is the days from startDate to endDate by
// calendar arithmetic on the two strings, never from the instants; the
// result is exactly four keys - the new dates and the device's local
// midnights of them (a PLACED span). spanPatch turns a span into the write:
// UTC midnights of the dates (Block 0, placed to stored), or the two instants
// alone when the span carries no dates. Every expected instant is written
// out in UTC by hand. This file's zone is America/Chicago (above), which is
// west of UTC; the east-of-UTC case sets Asia/Tokyo itself.

/** A dated all-day event: its dates, and the instants it is held with. */
const dated = (
  startDate: string,
  endDate: string,
  startsAt: Date,
  endsAt: Date,
) => ({ startsAt, endsAt, allDay: true, startDate, endDate });

/** Set the process zone for `fn`, then restore the zone NAME in force
 *  before (never delete TZ - eventForm.test.ts's inZone). */
function inZone<T>(tz: string, fn: () => T): T {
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

const iso = (s: string) => new Date(s);

describe("CAL-121: a dated all-day event moves by its dates (AC-5, Block 6)", () => {
  it("Block 6's example: 30 Oct to 1 Nov dropped on 31 October, across Chicago's 1 November change, is 31 Oct to 2 Nov at the device's midnights - exactly four keys", () => {
    const event = dated("2026-10-30", "2026-11-01", at(10, 30), at(11, 2));
    expect(moveEvent(event, at(10, 31))).toStrictEqual({
      startDate: "2026-10-31",
      endDate: "2026-11-02",
      startsAt: iso("2026-10-31T05:00:00.000Z"),
      endsAt: iso("2026-11-03T06:00:00.000Z"),
    });
  });

  it("...and its write is the dates with their UTC midnights: 31 Oct 00:00Z to 3 Nov 00:00Z", () => {
    const event = dated("2026-10-30", "2026-11-01", at(10, 30), at(11, 2));
    expect(spanPatch(moveEvent(event, at(10, 31)))).toStrictEqual({
      startsAt: iso("2026-10-31T00:00:00.000Z"),
      endsAt: iso("2026-11-03T00:00:00.000Z"),
      startDate: "2026-10-31",
      endDate: "2026-11-02",
    });
  });

  it("across the March change: 6 to 8 March dropped on 7 March is 7 to 9 March, 7 Mar 06:00Z (CST) to 10 Mar 05:00Z (CDT); written 7 Mar 00:00Z to 10 Mar 00:00Z", () => {
    const event = dated("2026-03-06", "2026-03-08", at(3, 6), at(3, 9));
    const moved = moveEvent(event, at(3, 7));
    expect(moved).toStrictEqual({
      startDate: "2026-03-07",
      endDate: "2026-03-09",
      startsAt: iso("2026-03-07T06:00:00.000Z"),
      endsAt: iso("2026-03-10T05:00:00.000Z"),
    });
    expect(spanPatch(moved)).toStrictEqual({
      startsAt: iso("2026-03-07T00:00:00.000Z"),
      endsAt: iso("2026-03-10T00:00:00.000Z"),
      startDate: "2026-03-07",
      endDate: "2026-03-09",
    });
  });

  it("a stored row (UTC midnights) moves the same way: the instants are not read for the day or the length", () => {
    const event = dated(
      "2026-03-06",
      "2026-03-08",
      iso("2026-03-06T00:00:00.000Z"),
      iso("2026-03-09T00:00:00.000Z"),
    );
    expect(moveEvent(event, at(3, 7))).toStrictEqual({
      startDate: "2026-03-07",
      endDate: "2026-03-09",
      startsAt: iso("2026-03-07T06:00:00.000Z"),
      endsAt: iso("2026-03-10T05:00:00.000Z"),
    });
  });

  it("the length is the dates', not the instants': dates 30 Oct to 1 Nov held with one day of instants still move as three days", () => {
    // Deliberately disagreeing instants: only the dates can give 3 days.
    const event = dated("2026-10-30", "2026-11-01", at(10, 30), at(10, 31));
    const moved = moveEvent(event, at(11, 10));
    expect([moved.startDate, moved.endDate]).toStrictEqual([
      "2026-11-10",
      "2026-11-12",
    ]);
  });

  it("newStart is read as its day on the device's clock: dropped on 31 Oct 15:30 is the same move", () => {
    const event = dated("2026-10-30", "2026-11-01", at(10, 30), at(11, 2));
    expect(moveEvent(event, at(10, 31, 15, 30))).toStrictEqual({
      startDate: "2026-10-31",
      endDate: "2026-11-02",
      startsAt: iso("2026-10-31T05:00:00.000Z"),
      endsAt: iso("2026-11-03T06:00:00.000Z"),
    });
  });

  it("moved earlier across the March change: 9 to 10 March dropped on 7 March is 7 to 8 March", () => {
    const event = dated("2026-03-09", "2026-03-10", at(3, 9), at(3, 11));
    expect(moveEvent(event, at(3, 7))).toStrictEqual({
      startDate: "2026-03-07",
      endDate: "2026-03-08",
      startsAt: iso("2026-03-07T06:00:00.000Z"),
      endsAt: iso("2026-03-09T05:00:00.000Z"),
    });
  });

  it("keyboard: moveToDay one day later (right arrow) and seven later (down in the month) moves the dates by that many days, the length kept", () => {
    const event = dated("2026-03-06", "2026-03-07", at(3, 6), at(3, 8));
    expect(moveToDay(event, at(3, 7))).toStrictEqual({
      startDate: "2026-03-07",
      endDate: "2026-03-08",
      startsAt: iso("2026-03-07T06:00:00.000Z"),
      endsAt: iso("2026-03-09T05:00:00.000Z"),
    });
    expect(moveToDay(event, at(3, 13))).toStrictEqual({
      startDate: "2026-03-13",
      endDate: "2026-03-14",
      startsAt: iso("2026-03-13T05:00:00.000Z"),
      endsAt: iso("2026-03-15T05:00:00.000Z"),
    });
  });

  it("moveToSlot: dropped on a week slot (4 Dec 14:00) it stays all day, on 4 December, four keys", () => {
    const event = dated("2026-12-03", "2026-12-03", at(12, 3), at(12, 4));
    expect(moveToSlot(event, at(12, 4, 14))).toStrictEqual({
      startDate: "2026-12-04",
      endDate: "2026-12-04",
      startsAt: iso("2026-12-04T06:00:00.000Z"),
      endsAt: iso("2026-12-05T06:00:00.000Z"),
    });
  });

  it("on a device in Tokyo (east of UTC): 3 December dropped on 5 December is 5 December at Tokyo's midnights, written 5 Dec 00:00Z to 6 Dec 00:00Z", () => {
    inZone("Asia/Tokyo", () => {
      const event = dated(
        "2026-12-03",
        "2026-12-03",
        new Date(2026, 11, 3),
        new Date(2026, 11, 4),
      );
      const moved = moveEvent(event, new Date(2026, 11, 5));
      expect(moved).toStrictEqual({
        startDate: "2026-12-05",
        endDate: "2026-12-05",
        startsAt: iso("2026-12-04T15:00:00.000Z"),
        endsAt: iso("2026-12-05T15:00:00.000Z"),
      });
      expect(spanPatch(moved)).toStrictEqual({
        startsAt: iso("2026-12-05T00:00:00.000Z"),
        endsAt: iso("2026-12-06T00:00:00.000Z"),
        startDate: "2026-12-05",
        endDate: "2026-12-05",
      });
    });
  });
});

describe("CAL-121: spanPatch(span) - the write a span asks for (Block 6)", () => {
  it("a span with no dates is written as its two instants, exactly two keys", () => {
    expect(spanPatch(span(at(10, 20, 7), at(10, 20, 8)))).toStrictEqual({
      startsAt: at(10, 20, 7),
      endsAt: at(10, 20, 8),
    });
  });

  it.each([
    ["both null", { startDate: null, endDate: null }],
    ["startDate null", { startDate: null, endDate: "2026-10-20" }],
    ["endDate null", { startDate: "2026-10-20", endDate: null }],
    ["endDate absent", { startDate: "2026-10-20" }],
  ])(
    "an event with %s (the undo of an event that is not dated) is written as its two instants, exactly two keys",
    (_label, dates) => {
      expect(
        spanPatch({ startsAt: at(10, 20), endsAt: at(10, 21), ...dates }),
      ).toStrictEqual({ startsAt: at(10, 20), endsAt: at(10, 21) });
    },
  );

  it("an event with both dates (the undo of a dated move) is written as its dates and their UTC midnights, whatever instants it holds", () => {
    expect(
      spanPatch({
        startsAt: at(10, 15),
        endsAt: at(10, 16),
        startDate: "2026-10-15",
        endDate: "2026-10-15",
      }),
    ).toStrictEqual({
      startsAt: iso("2026-10-15T00:00:00.000Z"),
      endsAt: iso("2026-10-16T00:00:00.000Z"),
      startDate: "2026-10-15",
      endDate: "2026-10-15",
    });
  });

  // CAL-121 R-3. A timed row can still carry string dates (an all-day series
  // made timed with "All events", then made non-repeating; or a v1 client
  // making a dated all-day event timed). Its undo must restore its instants,
  // not the dates' UTC midnights. Passed as a variable, not a literal: the
  // value is an Event-shaped row with `allDay`, as `move` passes it.
  it("a timed event (allDay false) that still carries both dates is written as its two instants, exactly two keys", () => {
    const leftover = {
      allDay: false,
      startsAt: at(12, 3, 14),
      endsAt: at(12, 3, 15),
      startDate: "2026-12-03",
      endDate: "2026-12-03",
    };
    expect(spanPatch(leftover)).toStrictEqual({
      startsAt: at(12, 3, 14),
      endsAt: at(12, 3, 15),
    });
  });

  it("the UTC midnight after an endDate of 31 December is 1 January of the next year", () => {
    expect(
      spanPatch({
        startsAt: at(12, 31),
        endsAt: new Date(2027, 0, 1),
        startDate: "2026-12-31",
        endDate: "2026-12-31",
      }).endsAt,
    ).toStrictEqual(iso("2027-01-01T00:00:00.000Z"));
  });
});
