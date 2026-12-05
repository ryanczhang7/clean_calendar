import { describe, expect, it } from "vitest";
import fixture from "./tests/zone-fixtures.json";
import {
  instantToWall,
  isZone,
  offsetMinutes,
  sameOffset,
  type WallTime,
  wallToInstant,
} from "./zone";

// CAL-118. The fixture is the shared oracle (AC-1, AC-2, the offsets of AC-3,
// and AC-5 with the Deno suite); every number in it is read out of the story's
// Contract Block 6, never re-derived here. The inline cases pin AC-3's
// comparisons, AC-4's mechanical rule and Block 3's bad input. Nothing here
// reads the host zone: every zone is named and every instant is written in UTC.

type Conversion = {
  name: string;
  zone: string;
  wall: WallTime;
  instant: string;
  back: WallTime;
};
type OffsetRow = { zone: string; instant: string; minutes: number };

const conversions: Conversion[] = fixture.conversions;
const offsets: OffsetRow[] = fixture.offsets;

const isGap = (row: Conversion): boolean => row.name.startsWith("AC-2 gap");
const isOverlap = (row: Conversion): boolean =>
  row.name.startsWith("AC-2 overlap");
const exists = (row: Conversion): boolean => !isGap(row);

const JANUARY = new Date("2026-01-15T19:00:00.000Z");
const JULY = new Date("2026-07-15T19:00:00.000Z");

describe("the zone fixture (AC-5)", () => {
  it("carries every row the Contract settles: 26 conversions and 18 offsets", () => {
    expect(conversions).toHaveLength(26);
    expect(offsets).toHaveLength(18);
  });

  it("carries at least one row of each class: AC-1, AC-2 gap and AC-2 overlap", () => {
    const counts = {
      ac1: conversions.filter((r) => r.name.startsWith("AC-1")).length,
      gap: conversions.filter(isGap).length,
      overlap: conversions.filter(isOverlap).length,
    };
    expect(counts).toEqual({ ac1: 17, gap: 5, overlap: 4 });
  });

  it("names every row with its criterion, and back differs from wall only on gap rows", () => {
    const misnamed = conversions.filter(
      (r) => !/^AC-1 |^AC-2 gap|^AC-2 overlap/.test(r.name),
    );
    expect(misnamed).toEqual([]);
    const backMismatch = conversions.filter(
      (r) => isGap(r) === (JSON.stringify(r.back) === JSON.stringify(r.wall)),
    );
    expect(backMismatch.map((r) => r.name)).toEqual([]);
  });
});

describe("a wall time converts to the settled instant (AC-1, AC-2)", () => {
  it.each(conversions.map((r) => [r.name, r] as const))(
    "%s converts to its settled instant",
    (_name, row) => {
      expect(wallToInstant(row.wall, row.zone).toISOString()).toBe(row.instant);
    },
  );

  it.each(conversions.map((r) => [r.name, r] as const))(
    "%s: the settled instant reads back as the settled wall time",
    (_name, row) => {
      expect(instantToWall(new Date(row.instant), row.zone)).toEqual(row.back);
    },
  );
});

describe("a wall time that exists round-trips to itself (AC-1)", () => {
  it.each(conversions.filter(exists).map((r) => [r.name, r] as const))(
    "%s returns the same wall time",
    (_name, row) => {
      expect(
        instantToWall(wallToInstant(row.wall, row.zone), row.zone),
      ).toEqual(row.wall);
    },
  );

  it("covers west and east of UTC, a half-hour offset, winter and summer", () => {
    const zones = new Set(
      conversions.filter((r) => r.name.startsWith("AC-1")).map((r) => r.zone),
    );
    for (const zone of [
      "America/Los_Angeles",
      "Europe/Berlin",
      "Asia/Kolkata",
      "Australia/Adelaide",
    ]) {
      expect(zones.has(zone)).toBe(true);
    }
  });
});

describe("a wall time in a gap moves forward by the gap (AC-2)", () => {
  it.each(conversions.filter(isGap).map((r) => [r.name, r] as const))(
    "%s round-trips to the wall time moved forward, not to itself",
    (_name, row) => {
      const back = instantToWall(wallToInstant(row.wall, row.zone), row.zone);
      expect(back).toEqual(row.back);
      expect(back).not.toEqual(row.wall);
    },
  );

  it("02:30 on spring-forward day in New York is 07:30Z, never 06:30Z nor snapped to 07:00Z", () => {
    const wall: WallTime = {
      year: 2026,
      month: 3,
      day: 8,
      hour: 2,
      minute: 30,
      second: 0,
      ms: 0,
    };
    expect(wallToInstant(wall, "America/New_York").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
  });
});

describe("a wall time that occurs twice gives the earlier instant (AC-2)", () => {
  it("01:30 on fall-back day in New York is 05:30Z (EDT), not 06:30Z (EST)", () => {
    const wall: WallTime = {
      year: 2026,
      month: 11,
      day: 1,
      hour: 1,
      minute: 30,
      second: 0,
      ms: 0,
    };
    expect(wallToInstant(wall, "America/New_York").toISOString()).toBe(
      "2026-11-01T05:30:00.000Z",
    );
  });

  it("the later instant 06:30Z also reads 01:30, and converting that wall time still gives 05:30Z", () => {
    const later = instantToWall(
      new Date("2026-11-01T06:30:00.000Z"),
      "America/New_York",
    );
    expect(later).toEqual({
      year: 2026,
      month: 11,
      day: 1,
      hour: 1,
      minute: 30,
      second: 0,
      ms: 0,
    });
    expect(wallToInstant(later, "America/New_York").toISOString()).toBe(
      "2026-11-01T05:30:00.000Z",
    );
  });
});

describe("instantToWall's shape", () => {
  it("returns exactly the seven WallTime keys", () => {
    const wall = instantToWall(new Date("2026-01-15T12:00:00.000Z"), "UTC");
    expect(Object.keys(wall).sort()).toEqual(
      ["day", "hour", "minute", "month", "ms", "second", "year"].sort(),
    );
  });

  it("reads midnight as hour 0, never 24", () => {
    expect(
      instantToWall(
        new Date("2026-01-15T08:00:00.000Z"),
        "America/Los_Angeles",
      ),
    ).toEqual({
      year: 2026,
      month: 1,
      day: 15,
      hour: 0,
      minute: 0,
      second: 0,
      ms: 0,
    });
  });

  it("keeps the milliseconds of an instant before 1970 in 0-999", () => {
    expect(instantToWall(new Date("1969-07-20T20:17:40.250Z"), "UTC").ms).toBe(
      250,
    );
  });
});

describe("offsetMinutes is the settled offset, positive east of UTC (AC-3)", () => {
  it.each(offsets.map((r) => [r.zone, r.instant, r] as const))(
    "%s at %s",
    (_zone, _instant, row) => {
      expect(offsetMinutes(new Date(row.instant), row.zone)).toBe(row.minutes);
    },
  );
});

describe("sameOffset compares clocks, never ids (AC-3)", () => {
  it("Los Angeles and Vancouver are the same clock in January 2026", () => {
    expect(
      sameOffset(JANUARY, "America/Los_Angeles", "America/Vancouver"),
    ).toBe(true);
  });

  it("Los Angeles and Vancouver are the same clock in July 2026", () => {
    expect(sameOffset(JULY, "America/Los_Angeles", "America/Vancouver")).toBe(
      true,
    );
  });

  it("Phoenix and Denver compare equal in winter", () => {
    expect(sameOffset(JANUARY, "America/Phoenix", "America/Denver")).toBe(true);
  });

  it("Phoenix and Denver compare unequal in summer", () => {
    expect(sameOffset(JULY, "America/Phoenix", "America/Denver")).toBe(false);
  });

  it("Kolkata and Tokyo, two different clocks, compare unequal (negative control)", () => {
    expect(sameOffset(JANUARY, "Asia/Kolkata", "Asia/Tokyo")).toBe(false);
  });
});

describe("isZone (AC-4)", () => {
  it("is true for every id the runtime lists, and the list is not empty", () => {
    const ids = Intl.supportedValuesOf("timeZone");
    expect(ids.length).toBeGreaterThan(300);
    const refused = ids.filter((id) => !isZone(id));
    expect(refused).toEqual([]);
  });

  it("is true for UTC, which the runtime's list does not carry", () => {
    expect(isZone("UTC")).toBe(true);
  });

  it.each([
    ["the empty string", ""],
    ["a POSIX-style zone", "PST8"],
    ["an unknown zone", "Mars/Olympus"],
    ["a bare offset with minutes", "+05:00"],
    ["a bare offset", "-08"],
    ["a zone with leading whitespace", " UTC"],
  ])("is false, without throwing, for %s", (_label, value) => {
    expect(isZone(value)).toBe(false);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 42],
  ])("is false, without throwing, for %s", (_label, value) => {
    expect(isZone(value)).toBe(false);
  });
});

describe("bad input throws RangeError (Contract Block 3)", () => {
  const wall: WallTime = {
    year: 2026,
    month: 1,
    day: 15,
    hour: 9,
    minute: 0,
    second: 0,
    ms: 0,
  };
  const invalid = new Date(Number.NaN);

  it("wallToInstant refuses an unknown zone", () => {
    expect(() => wallToInstant(wall, "Mars/Olympus")).toThrow(RangeError);
  });

  it("instantToWall refuses an unknown zone", () => {
    expect(() => instantToWall(JANUARY, "Mars/Olympus")).toThrow(RangeError);
  });

  it("offsetMinutes refuses an unknown zone", () => {
    expect(() => offsetMinutes(JANUARY, "Mars/Olympus")).toThrow(RangeError);
  });

  it("sameOffset refuses an unknown zone in either position", () => {
    expect(() => sameOffset(JANUARY, "Mars/Olympus", "UTC")).toThrow(
      RangeError,
    );
    expect(() => sameOffset(JANUARY, "UTC", "Mars/Olympus")).toThrow(
      RangeError,
    );
  });

  it("instantToWall refuses an invalid Date", () => {
    expect(() => instantToWall(invalid, "UTC")).toThrow(RangeError);
  });

  it("offsetMinutes refuses an invalid Date", () => {
    expect(() => offsetMinutes(invalid, "UTC")).toThrow(RangeError);
  });

  it("sameOffset refuses an invalid Date", () => {
    expect(() => sameOffset(invalid, "UTC", "UTC")).toThrow(RangeError);
  });
});
