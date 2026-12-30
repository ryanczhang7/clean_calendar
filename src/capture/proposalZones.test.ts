import { describe, expect, it } from "vitest";
import type { Zones } from "../../shared/captureSchema";
import { type ReviewZones, reviewZones, zoneCheckName } from "./proposalZones";

// CAL-158 Contract, Block 1 (AC-4, AC-5, AC-6, AC-7, AC-8). Pure. SETTLED:
// the worked cases are Block 1's table, read out row by row and never
// recomputed here; 0.8 is components.md's threshold, "strictly below is low".
// Every case names the device's zone itself, so none depends on the machine's.

const CHICAGO = "America/Chicago";
const LA = "America/Los_Angeles";
const NY = "America/New_York";
const TOKYO = "Asia/Tokyo";

/** The reply's zones, `missing` computed as the capture function does. */
function zones(
  startTz: string | null,
  endTz: string | null,
  confidence: Zones["confidence"] = {},
): Zones {
  const missing: Zones["missing"] = [];
  if (startTz === null) missing.push("startTz");
  if (endTz === null) missing.push("endTz");
  return { startTz, endTz, confidence, missing };
}

function review(
  given: Zones | undefined,
  extra: { allDay?: boolean; flight?: boolean; device?: string | null } = {},
): ReviewZones {
  return reviewZones({
    zones: given,
    allDay: false,
    flight: false,
    device: CHICAGO,
    ...extra,
  });
}

/** What a side that came from the device looks like, on both sides. */
const DEVICE_BOTH: ReviewZones = {
  startTz: CHICAGO,
  endTz: CHICAGO,
  startFromReply: false,
  endFromReply: false,
  startMark: null,
  endMark: null,
  found: false,
};

const FOUND_BOTH = { startFromReply: true, endFromReply: true, found: true };

type Row = [
  label: string,
  flights: boolean[],
  given: Zones | undefined,
  expected: ReviewZones,
  name: string | null,
];

const TABLE: Row[] = [
  [
    "LA (0.9) / NY (0.9): both as given, no marks",
    [false, true],
    zones(LA, NY, { startTz: 0.9, endTz: 0.9 }),
    { ...FOUND_BOTH, startTz: LA, endTz: NY, startMark: null, endMark: null },
    null,
  ],
  [
    "LA (0.8) / LA (0.79): one zone, low on one side, so low on both",
    [false, true],
    zones(LA, LA, { startTz: 0.8, endTz: 0.79 }),
    { ...FOUND_BOTH, startTz: LA, endTz: LA, startMark: "low", endMark: "low" },
    "the time zone",
  ],
  [
    "LA (0.9) / NY (0.5), not a flight: the end is low",
    [false],
    zones(LA, NY, { startTz: 0.9, endTz: 0.5 }),
    { ...FOUND_BOTH, startTz: LA, endTz: NY, startMark: null, endMark: "low" },
    "the time zone",
  ],
  [
    "LA (0.5) / NY (0.9), a flight: the start is low",
    [true],
    zones(LA, NY, { startTz: 0.5, endTz: 0.9 }),
    { ...FOUND_BOTH, startTz: LA, endTz: NY, startMark: "low", endMark: null },
    "the departure time zone",
  ],
  [
    "LA / none, not a flight: both ends LA",
    [false],
    zones(LA, null),
    { ...FOUND_BOTH, startTz: LA, endTz: LA, startMark: null, endMark: null },
    null,
  ],
  [
    "none / NY (0.5), not a flight: both ends NY, both low",
    [false],
    zones(null, NY, { endTz: 0.5 }),
    { ...FOUND_BOTH, startTz: NY, endTz: NY, startMark: "low", endMark: "low" },
    "the time zone",
  ],
  [
    "LA (0.9) / none, a flight: the arrival is assumed to be the device's",
    [true],
    zones(LA, null, { startTz: 0.9 }),
    {
      startTz: LA,
      endTz: CHICAGO,
      startFromReply: true,
      endFromReply: false,
      startMark: null,
      endMark: "assumed",
      found: true,
    },
    "the arrival time zone",
  ],
  [
    "none / none, a flight: both assumed",
    [true],
    zones(null, null),
    { ...DEVICE_BOTH, startMark: "assumed", endMark: "assumed" },
    "the time zone",
  ],
  [
    "no `zones` in the reply, a flight: both assumed",
    [true],
    undefined,
    { ...DEVICE_BOTH, startMark: "assumed", endMark: "assumed" },
    "the time zone",
  ],
  ["none / none, not a flight", [false], zones(null, null), DEVICE_BOTH, null],
  [
    "no `zones` in the reply, not a flight",
    [false],
    undefined,
    DEVICE_BOTH,
    null,
  ],
  [
    "Mars/Olympus / none, not a flight: an unknown id is not found",
    [false],
    zones("Mars/Olympus", null, { startTz: 0.5 }),
    DEVICE_BOTH,
    null,
  ],
];

const CASES = TABLE.flatMap(([label, flights, given, expected, name]) =>
  flights.map(
    (flight) =>
      [
        flights.length === 1
          ? label
          : `${label} (${flight ? "a flight" : "not a flight"})`,
        flight,
        given,
        expected,
        name,
      ] as const,
  ),
);

describe("reviewZones and zoneCheckName: Block 1's worked cases, device in Chicago", () => {
  it.each(CASES)("%s", (_label, flight, given, expected, name) => {
    const result = review(given, { flight });
    expect(result).toStrictEqual(expected);
    expect(zoneCheckName(result, flight)).toBe(name);
  });

  it.each([false, true])(
    "all day, LA (0.5) / NY, flight %s: the reply's zones are ignored, both the device's, nothing marked",
    (flight) => {
      const result = review(zones(LA, NY, { startTz: 0.5 }), {
        allDay: true,
        flight,
      });
      expect(result).toStrictEqual(DEVICE_BOTH);
      expect(zoneCheckName(result, flight)).toBeNull();
    },
  );

  it("all day, a flight with no zones: nothing is marked as assumed", () => {
    expect(review(undefined, { allDay: true, flight: true })).toStrictEqual(
      DEVICE_BOTH,
    );
  });
});

describe("reviewZones: the flight cases the table does not list (Block 1, rules 6 to 8)", () => {
  it("only the arrival found: the departure is the device's and assumed, named as the departure", () => {
    const result = review(zones(null, NY, { endTz: 0.9 }), { flight: true });
    expect(result).toStrictEqual({
      startTz: CHICAGO,
      endTz: NY,
      startFromReply: false,
      endFromReply: true,
      startMark: "assumed",
      endMark: null,
      found: true,
    });
    expect(zoneCheckName(result, true)).toBe("the departure time zone");
  });

  it("a low departure and no arrival: low and assumed, named together as the time zone", () => {
    const result = review(zones(LA, null, { startTz: 0.5 }), { flight: true });
    expect([result.startMark, result.endMark]).toStrictEqual([
      "low",
      "assumed",
    ]);
    expect(zoneCheckName(result, true)).toBe("the time zone");
  });

  it("a low arrival is named as the arrival", () => {
    const result = review(zones(LA, NY, { endTz: 0.5 }), { flight: true });
    expect(zoneCheckName(result, true)).toBe("the arrival time zone");
  });

  it("the departure in the device's own zone and no arrival: equal zones, but only the arrival is assumed", () => {
    // The device's zone was not captured for the arrival, so the low rule for
    // two equal captured zones does not join the marks.
    const result = review(zones(CHICAGO, null, { startTz: 0.5 }), {
      flight: true,
    });
    expect(result).toStrictEqual({
      startTz: CHICAGO,
      endTz: CHICAGO,
      startFromReply: true,
      endFromReply: false,
      startMark: "low",
      endMark: "assumed",
      found: true,
    });
  });

  it("an unknown id on one side of a flight is not found: that side assumed, never low", () => {
    const result = review(
      zones(LA, "Mars/Olympus", { startTz: 0.9, endTz: 0.1 }),
      { flight: true },
    );
    expect([result.endTz, result.endMark]).toStrictEqual([CHICAGO, "assumed"]);
  });
});

describe("reviewZones: what makes a side low (Block 1, rule 8)", () => {
  it("0.79 is low and 0.8 is not, on each side", () => {
    const start = review(zones(LA, NY, { startTz: 0.79, endTz: 0.8 }));
    expect([start.startMark, start.endMark]).toStrictEqual(["low", null]);
    const end = review(zones(LA, NY, { startTz: 0.8, endTz: 0.79 }));
    expect([end.startMark, end.endMark]).toStrictEqual([null, "low"]);
  });

  it("a confidence of 0 is low, and an absent one is not", () => {
    const result = review(zones(LA, NY, { startTz: 0 }));
    expect([result.startMark, result.endMark]).toStrictEqual(["low", null]);
  });

  it("a side filled from the other has the found side's mark, whatever confidence its own empty side carries", () => {
    const result = review(zones(LA, null, { startTz: 0.9, endTz: 0.1 }));
    expect([result.startMark, result.endMark]).toStrictEqual([null, null]);
  });

  it("a low zone that is the device's own is still found and still low", () => {
    const result = review(zones(CHICAGO, CHICAGO, { startTz: 0.79 }));
    expect(result).toStrictEqual({
      ...FOUND_BOTH,
      startTz: CHICAGO,
      endTz: CHICAGO,
      startMark: "low",
      endMark: "low",
    });
  });
});

describe("reviewZones: which ids are used and how they are spelled (Block 1, rules 2 and 3)", () => {
  it("a letter-case spelling becomes the one the database knows", () => {
    const result = review(zones("america/los_angeles", "AMERICA/NEW_YORK"));
    expect([result.startTz, result.endTz]).toStrictEqual([LA, NY]);
  });

  it("two spellings of one id are the same zone, so a low one marks both", () => {
    const result = review(
      zones("america/los_angeles", LA, { startTz: 0.5, endTz: 0.9 }),
    );
    expect(result).toStrictEqual({
      ...FOUND_BOTH,
      startTz: LA,
      endTz: LA,
      startMark: "low",
      endMark: "low",
    });
  });

  it("an id the runtime resolves to a different name is kept as given: Asia/Kolkata, US/Pacific", () => {
    const result = review(zones("Asia/Kolkata", "US/Pacific"));
    expect([result.startTz, result.endTz]).toStrictEqual([
      "Asia/Kolkata",
      "US/Pacific",
    ]);
  });

  // R-3. A runtime may call these places by either of two names, and which one
  // depends on its version, so neither is pinned: the result is the runtime's
  // own, and one of the two spellings the database can know.
  it.each([
    ["asia/kolkata", ["Asia/Kolkata", "Asia/Calcutta"]],
    ["Asia/kolkata", ["Asia/Kolkata", "Asia/Calcutta"]],
    ["ASIA/KOLKATA", ["Asia/Kolkata", "Asia/Calcutta"]],
    ["us/pacific", ["US/Pacific", "America/Los_Angeles"]],
    ["europe/kyiv", ["Europe/Kyiv", "Europe/Kiev"]],
  ])(
    "an id not written properly takes the runtime's name, even when that is another word: %s",
    (given, spellings) => {
      const own = new Intl.DateTimeFormat("en-US", {
        timeZone: given,
      }).resolvedOptions().timeZone;
      const result = review(zones(given, given));
      expect([result.startTz, result.endTz]).toStrictEqual([own, own]);
      expect(spellings).toContain(result.startTz);
    },
  );

  // Node 24 renames only the last of these; the others keep their own name.
  it.each([
    "America/Port-au-Prince",
    "Africa/Dar_es_Salaam",
    "Etc/GMT+5",
    "America/Argentina/ComodRivadavia",
  ])(
    "a properly written id stays as given, whatever is inside its parts: %s",
    (given) => {
      const result = review(zones(given, given));
      expect([result.startTz, result.endTz]).toStrictEqual([given, given]);
    },
  );

  it("a bare offset is not a zone", () => {
    expect(review(zones("+09:00", null))).toStrictEqual(DEVICE_BOTH);
  });

  it("an unknown id beside a good one: the good one is the only one found, so both ends take it", () => {
    const result = review(zones("Mars/Olympus", NY));
    expect(result).toStrictEqual({
      ...FOUND_BOTH,
      startTz: NY,
      endTz: NY,
      startMark: null,
      endMark: null,
    });
  });

  it("`missing` is not read: a side listed there with a usable zone is found", () => {
    const result = review({
      ...zones(LA, TOKYO),
      missing: ["startTz", "endTz"],
    });
    expect([
      result.startTz,
      result.endTz,
      result.startFromReply,
      result.endFromReply,
      result.found,
    ]).toStrictEqual([LA, TOKYO, true, true, true]);
  });
});

describe("reviewZones: a device with no usable zone (Block 1, rule 9)", () => {
  it("a side that would be the device's is null and unmarked, even on a flight", () => {
    const nothing = {
      ...DEVICE_BOTH,
      startTz: null,
      endTz: null,
    };
    expect(review(undefined, { flight: true, device: null })).toStrictEqual(
      nothing,
    );
    expect(review(zones(LA, NY), { allDay: true, device: null })).toStrictEqual(
      nothing,
    );
  });

  it("a flight with only its departure found: the departure stands, the arrival is null and unmarked", () => {
    expect(
      review(zones(LA, null), { flight: true, device: null }),
    ).toStrictEqual({
      startTz: LA,
      endTz: null,
      startFromReply: true,
      endFromReply: false,
      startMark: null,
      endMark: null,
      found: true,
    });
  });
});
