import { describe, expect, it } from "vitest";
import type { EventFormValue } from "./eventForm";
import { lastsText, rowHelpers, yourTime, zoneShortLabel } from "./zoneText";

// CAL-165 Contract, Block 1 (AC-2, AC-3, AC-4). SETTLED: every string and
// every worked example below is read out of Block 1 (time-zones.md "Zone
// label" and "Row helpers"; voice.md "Time zone"), never derived. No test
// here sets process.env.TZ: the device zone is an argument, so each example
// holds whatever zone the run has. The one exception is the runtime-zone
// case in rowHelpers, which asks the runtime for its zone and passes it in.

const CHICAGO = "America/Chicago";
const LA = "America/Los_Angeles";
const NY = "America/New_York";
const TOKYO = "Asia/Tokyo";
const MEXICO_CITY = "America/Mexico_City";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A timed form value; only the date/time/zone fields matter here. */
function timed(
  start: [date: string, time: string, zone: string | null],
  end: [date: string, time: string, zone: string | null],
): EventFormValue {
  return {
    title: "Flight",
    kindId: null,
    allDay: false,
    startDate: start[0],
    startTime: start[1],
    startTz: start[2],
    endDate: end[0],
    endTime: end[1],
    endTz: end[2],
    location: "",
    notes: "",
    repeat: "none",
    repeatEnds: "never",
    repeatUntil: "",
  };
}

/** The epic's flight: 10 Dec 2026, 10:05 Los Angeles to 18:40 New York. */
const FLIGHT = timed(["2026-12-10", "10:05", LA], ["2026-12-10", "18:40", NY]);
/** One zone at both ends: equal offsets, so no length. */
const TOKYO_HOUR = timed(
  ["2026-12-10", "14:00", TOKYO],
  ["2026-12-10", "15:00", TOKYO],
);

describe("zoneShortLabel (AC-2): the city and the offset the zone has at that instant", () => {
  it("names Los Angeles GMT-8 in January and GMT-7 in July", () => {
    expect(zoneShortLabel(LA, new Date("2026-01-15T12:00:00Z"))).toBe(
      "Los Angeles · GMT-8",
    );
    expect(zoneShortLabel(LA, new Date("2026-07-15T12:00:00Z"))).toBe(
      "Los Angeles · GMT-7",
    );
  });

  it("separates city and offset with U+00B7 and a space each side", () => {
    const label = zoneShortLabel(LA, new Date("2026-01-15T12:00:00Z"));
    expect(label.indexOf(" · ")).toBe("Los Angeles".length);
  });

  it("writes a half-hour offset as GMT+5:30, whichever spelling of Kolkata the runtime has", () => {
    const at = new Date("2026-01-15T12:00:00Z");
    expect(zoneShortLabel("Asia/Kolkata", at)).toBe("Kolkata · GMT+5:30");
    expect(zoneShortLabel("Asia/Calcutta", at)).toBe("Calcutta · GMT+5:30");
  });

  it("names UTC as 'UTC · GMT', never GMT+0", () => {
    expect(zoneShortLabel("Etc/UTC", new Date("2026-01-15T12:00:00Z"))).toBe(
      "UTC · GMT",
    );
  });
});

describe("yourTime (AC-3): the device-zone time, compared by offset", () => {
  it("is the device time alone when the device's date is the zone's date", () => {
    // 19:05 Thursday in Tokyo, 04:05 Thursday in Chicago.
    expect(yourTime(new Date("2026-12-10T10:05:00Z"), TOKYO, CHICAGO)).toBe(
      "04:05 your time",
    );
  });

  it("adds the weekday and date when the device's calendar date differs", () => {
    // 09:00 Thursday in Tokyo, 18:00 Wednesday 9 Dec in Chicago.
    expect(yourTime(new Date("2026-12-10T00:00:00Z"), TOKYO, CHICAGO)).toBe(
      "18:00 Wed 9 Dec your time",
    );
  });

  it("compares offsets, not ids: Mexico City on a Chicago device has no text in December and '13:00 your time' in July", () => {
    // The control: one pair of ids, both answers. An id comparison gives a
    // text in both months; a module that returns null always fails July.
    expect(
      yourTime(new Date("2026-12-10T18:00:00Z"), MEXICO_CITY, CHICAGO),
    ).toBeNull();
    expect(
      yourTime(new Date("2026-07-10T18:00:00Z"), MEXICO_CITY, CHICAGO),
    ).toBe("13:00 your time");
  });
});

describe("lastsText: the real length in days, hours and minutes", () => {
  it("states minutes, hours, and both, leaving out the zero parts", () => {
    expect(lastsText(45 * MIN)).toBe("Lasts 45 min");
    expect(lastsText(2 * HOUR)).toBe("Lasts 2 h");
    expect(lastsText(5 * HOUR + 35 * MIN)).toBe("Lasts 5 h 35 min");
  });

  it("counts whole days of 24 real hours, singular and plural", () => {
    expect(lastsText(DAY + 3 * HOUR)).toBe("Lasts 1 day 3 h");
    expect(lastsText(2 * DAY)).toBe("Lasts 2 days");
    expect(lastsText(DAY + 5 * MIN)).toBe("Lasts 1 day 5 min");
  });

  it("rounds down to whole minutes, and has no text under a minute", () => {
    expect(lastsText(5 * HOUR + 35 * MIN + 59_999)).toBe("Lasts 5 h 35 min");
    expect(lastsText(MIN)).toBe("Lasts 1 min");
    expect(lastsText(MIN - 1)).toBeNull();
    expect(lastsText(0)).toBeNull();
  });
});

describe("rowHelpers (AC-4): the Starts and Ends helpers of a form value", () => {
  it("states the flight's real length when its two zones' offsets differ, and none for an hour in Tokyo", () => {
    expect(rowHelpers(FLIGHT, CHICAGO)).toEqual({
      start: "12:05 your time",
      end: "17:40 your time · Lasts 5 h 35 min",
    });
    // The absence, beside the presence: both ends in Tokyo, equal offsets.
    // 14:00 Tokyo is 23:00 Wed 9 Dec in Chicago; 15:00 is 00:00 Thu 10 Dec,
    // the same date as Tokyo's.
    expect(rowHelpers(TOKYO_HOUR, CHICAGO)).toEqual({
      start: "23:00 Wed 9 Dec your time",
      end: "00:00 your time",
    });
  });

  it("drops a side's 'your time' when that side is on the device's clock, and keeps the length", () => {
    expect(rowHelpers(FLIGHT, LA)).toEqual({
      start: null,
      end: "15:40 your time · Lasts 5 h 35 min",
    });
    expect(rowHelpers(FLIGHT, NY)).toEqual({
      start: "13:05 your time",
      end: "Lasts 5 h 35 min",
    });
  });

  it("states a length for an event in one zone that spans its clock change", () => {
    // New York leaves daylight time at 02:00 on 1 Nov 2026: 00:30 EDT is
    // 04:30Z, 03:00 EST is 08:00Z. Ids equal, offsets differ, so "Lasts".
    const overnight = timed(
      ["2026-11-01", "00:30", NY],
      ["2026-11-01", "03:00", NY],
    );
    expect(rowHelpers(overnight, CHICAGO)).toEqual({
      start: "23:30 Sat 31 Oct your time",
      end: "02:00 your time · Lasts 3 h 30 min",
    });
  });

  it("states no length when the end is not after the start", () => {
    // 08:40 New York (13:40Z) is before 10:05 Los Angeles (18:05Z).
    const backwards = timed(
      ["2026-12-10", "10:05", LA],
      ["2026-12-10", "08:40", NY],
    );
    expect(rowHelpers(backwards, CHICAGO)).toEqual({
      start: "12:05 your time",
      end: "07:40 your time",
    });
  });

  it("has no start helper and no length when the start instant is invalid", () => {
    const noStart = timed(["2026-12-10", "", LA], ["2026-12-10", "18:40", NY]);
    expect(rowHelpers(noStart, CHICAGO)).toEqual({
      start: null,
      end: "17:40 your time",
    });
  });

  it("has no helpers for an all-day value, nor when the device zone is unknown", () => {
    expect(rowHelpers({ ...FLIGHT, allDay: true }, CHICAGO)).toEqual({
      start: null,
      end: null,
    });
    expect(rowHelpers(FLIGHT, null)).toEqual({ start: null, end: null });
  });

  it("reads a side with no zone on the device's clock, so that side has no 'your time'", () => {
    const runtime = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const deviceStart = timed(
      ["2026-12-10", "10:05", null],
      ["2026-12-10", "18:40", NY],
    );
    expect(rowHelpers(deviceStart, runtime).start).toBeNull();
  });
});
