import { beforeAll, describe, expect, it } from "vitest";
import {
  aliasZone,
  formatOffset,
  listZones,
  searchZones,
  ZONE_ALIASES,
  type ZoneEntry,
  zoneCity,
  zoneEntry,
  zoneLabel,
} from "./zoneList";

// CAL-122. Contract Blocks 1-6. Block 6 decides what may be pinned:
// literal values for the pure functions and for every search over HAND-BUILT
// entries; against the real Intl only offsets and membership, and never a
// hand-written generic name, a list length, a position in the real list, or
// whether the runtime spells a zone one way or the other.

const JAN = new Date("2026-01-15T12:00:00Z");
const JUL = new Date("2026-07-15T12:00:00Z");
const DOT = " · "; // space, U+00B7 MIDDLE DOT, space
const OFFSET_STRING = /^(GMT|UTC)([+\-−]\d|$)/;

// The generic name's oracle is Intl itself (Block 2 options, Block 6).
function intlGenericName(zone: string, at: Date): string | undefined {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longGeneric",
  })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
}

// A hand-built entry. Search reads only data, so these depend on no ICU.
function fx(
  zone: string,
  city: string,
  genericName: string | null,
  offsetMinutes: number,
  offset: string,
  aliases: readonly string[] = [],
): ZoneEntry {
  const label =
    genericName === null
      ? `${city}${DOT}${offset}`
      : `${city}${DOT}${genericName}${DOT}${offset}`;
  return {
    zone,
    city,
    genericName,
    offsetMinutes,
    offset,
    label,
    aliases,
  };
}

const LA = fx(
  "America/Los_Angeles",
  "Los Angeles",
  "Pacific Time",
  -480,
  "GMT-8",
  ["San Francisco", "Seattle", "Las Vegas", "San Diego"],
);
const TOKYO = fx("Asia/Tokyo", "Tokyo", "Japan Standard Time", 540, "GMT+9", [
  "Osaka",
  "Kyoto",
]);
const KOLKATA = fx(
  "Asia/Kolkata",
  "Kolkata",
  "India Standard Time",
  330,
  "GMT+5:30",
  ["Mumbai", "Delhi", "Bangalore", "Kolkata"],
);
const CALCUTTA = fx(
  "Asia/Calcutta",
  "Calcutta",
  "India Standard Time",
  330,
  "GMT+5:30",
  ["Mumbai", "Delhi", "Bangalore", "Kolkata"],
);
const LONDON = fx("Europe/London", "London", "United Kingdom Time", 0, "GMT", [
  "Edinburgh",
  "Manchester",
]);
const ADELAIDE = fx(
  "Australia/Adelaide",
  "Adelaide",
  "Central Australia Time",
  630,
  "GMT+10:30",
);
const DARWIN = fx(
  "Australia/Darwin",
  "Darwin",
  "Australian Central Standard Time",
  570,
  "GMT+9:30",
);
const BUENOS_AIRES = fx(
  "America/Argentina/Buenos_Aires",
  "Buenos Aires",
  "Argentina Standard Time",
  -180,
  "GMT-3",
);
const SAO_PAULO = fx(
  "America/Sao_Paulo",
  "São Paulo",
  "Brasilia Standard Time",
  -180,
  "GMT-3",
);
const ISTANBUL = fx(
  "Europe/Istanbul",
  "Istanbul",
  "Türkiye Standard Time",
  180,
  "GMT+3",
);

const FIXTURE: readonly ZoneEntry[] = [
  LA,
  TOKYO,
  KOLKATA,
  LONDON,
  ADELAIDE,
  DARWIN,
  BUENOS_AIRES,
  SAO_PAULO,
  ISTANBUL,
];

function zonesOf(
  entries: readonly ZoneEntry[],
  query: string,
  device: string | null = null,
): string[] {
  return searchZones(entries, query, device).map((m) => m.entry.zone);
}

function sortedZonesOf(entries: readonly ZoneEntry[], query: string): string[] {
  return zonesOf(entries, query).sort();
}

// ---------------------------------------------------------------------------
describe("AC-1: a zone's label is city, generic name and offset at the instant", () => {
  it.each([
    ["America/Los_Angeles", "Los Angeles"],
    ["America/Argentina/Buenos_Aires", "Buenos Aires"],
    ["America/Port-au-Prince", "Port-au-Prince"],
    ["Etc/UTC", "UTC"],
    ["Asia/Tokyo", "Tokyo"],
  ])(
    "the city of %s is the last segment with underscores as spaces: %s",
    (zone, city) => {
      expect(zoneCity(zone)).toBe(city);
    },
  );

  it.each([
    [-480, "GMT-8"],
    [-420, "GMT-7"],
    [330, "GMT+5:30"],
    [345, "GMT+5:45"],
    [-210, "GMT-3:30"],
    [840, "GMT+14"],
    [540, "GMT+9"],
    [0, "GMT"],
  ])("an offset of %i minutes is written %s", (minutes, text) => {
    expect(formatOffset(minutes)).toBe(text);
  });

  // R-3 (diff review round 1, finding 3): before standard time an offset has
  // seconds, so offsetMinutes is fractional. Contract Block 2, amended:
  // truncate toward zero to whole minutes first; a result of 0 or -0 is "GMT".
  it.each([
    [-44.5, "GMT-0:44"],
    [-25.35, "GMT-0:25"],
    [-296.0333333333333, "GMT-4:56"],
    [59.99, "GMT+0:59"],
    [330.9, "GMT+5:30"],
    [-0.5, "GMT"],
    [0.5, "GMT"],
  ])(
    "an offset of %s minutes, not a whole number, is written in whole minutes truncated toward zero: %s",
    (minutes, text) => {
      expect(formatOffset(minutes)).toBe(text);
    },
  );

  it("Los Angeles in January reads GMT-8, with Intl's generic name between city and offset", () => {
    const name = intlGenericName("America/Los_Angeles", JAN);
    expect(name).toBeTruthy();
    expect(name).not.toMatch(OFFSET_STRING);
    expect(zoneLabel("America/Los_Angeles", JAN)).toBe(
      `Los Angeles${DOT}${name}${DOT}GMT-8`,
    );
  });

  it("Los Angeles in July reads GMT-7: the offset is taken at the instant given", () => {
    const name = intlGenericName("America/Los_Angeles", JUL);
    expect(name).toBeTruthy();
    expect(zoneLabel("America/Los_Angeles", JUL)).toBe(
      `Los Angeles${DOT}${name}${DOT}GMT-7`,
    );
    expect(zoneEntry("America/Los_Angeles", JAN).offsetMinutes).toBe(-480);
    expect(zoneEntry("America/Los_Angeles", JUL).offsetMinutes).toBe(-420);
    expect(zoneEntry("America/Los_Angeles", JAN).offset).not.toBe(
      zoneEntry("America/Los_Angeles", JUL).offset,
    );
  });

  it("a zone entry carries the id as given, the city, Intl's generic name, the offset and the label", () => {
    const name = intlGenericName("America/Los_Angeles", JAN);
    expect(zoneEntry("America/Los_Angeles", JAN)).toEqual({
      zone: "America/Los_Angeles",
      city: "Los Angeles",
      genericName: name,
      offsetMinutes: -480,
      offset: "GMT-8",
      label: `Los Angeles${DOT}${name}${DOT}GMT-8`,
      aliases: ["San Francisco", "Seattle", "Las Vegas", "San Diego"],
    });
  });

  it("Tokyo reads GMT+9 and Kolkata reads GMT+5:30, each label city first", () => {
    const tokyo = zoneLabel("Asia/Tokyo", JAN);
    expect(tokyo.startsWith(`Tokyo${DOT}`)).toBe(true);
    expect(tokyo.endsWith(`${DOT}GMT+9`)).toBe(true);
    const kolkata = zoneLabel("Asia/Kolkata", JAN);
    expect(kolkata.startsWith(`Kolkata${DOT}`)).toBe(true);
    expect(kolkata.endsWith(`${DOT}GMT+5:30`)).toBe(true);
  });

  it("Etc/UTC has no generic name (Intl gives an offset string) and is labelled 'UTC · GMT'", () => {
    expect(zoneEntry("Etc/UTC", JAN)).toEqual({
      zone: "Etc/UTC",
      city: "UTC",
      genericName: null,
      offsetMinutes: 0,
      offset: "GMT",
      label: `UTC${DOT}GMT`,
      aliases: [],
    });
  });

  it("zoneLabel is the label of zoneEntry", () => {
    expect(zoneLabel("Asia/Tokyo", JUL)).toBe(
      zoneEntry("Asia/Tokyo", JUL).label,
    );
  });

  it("an unknown zone or an invalid date is refused with a RangeError", () => {
    expect(() => zoneEntry("Mars/Olympus_Mons", JAN)).toThrow(RangeError);
    expect(() => zoneLabel("Mars/Olympus_Mons", JAN)).toThrow(RangeError);
    expect(() => zoneEntry("Asia/Tokyo", new Date(Number.NaN))).toThrow(
      RangeError,
    );
  });
});

// ---------------------------------------------------------------------------
describe("AC-2: the real zone list is found by city, id, generic name, offset and alias", () => {
  let real: ZoneEntry[];
  beforeAll(() => {
    real = listZones(JAN);
  });

  it.each([
    ["city", "TOK", "Asia/Tokyo"],
    ["city with an accented query", "Tōkyō", "Asia/Tokyo"],
    ["IANA id", "America/LOS", "America/Los_Angeles"],
    ["generic name", "Pácific", "America/Los_Angeles"],
    ["offset +9", "+9", "Asia/Tokyo"],
    ["offset gmt-8", "GMT-8", "America/Los_Angeles"],
    ["alias", "San FRANCISCO", "America/Los_Angeles"],
  ])("searching by %s (%s) finds %s", (_kind, query, zone) => {
    expect(zonesOf(real, query)).toContain(zone);
  });

  it("the real list offers a UTC row under one spelling or the other", () => {
    expect(real.some((e) => e.zone === "UTC" || e.zone === "Etc/UTC")).toBe(
      true,
    );
  });
});

describe("AC-2: search over hand-built entries, case and accents ignored on both sides", () => {
  it("a city query is folded: case, surrounding space", () => {
    expect(zonesOf(FIXTURE, "  TOK ")).toEqual(["Asia/Tokyo"]);
  });

  it("an IANA id query matches with '/' and '_' read as spaces", () => {
    expect(zonesOf(FIXTURE, "america/argentina")).toEqual([
      "America/Argentina/Buenos_Aires",
    ]);
    expect(zonesOf(FIXTURE, "AMERICA LOS")).toEqual(["America/Los_Angeles"]);
    expect(zonesOf(FIXTURE, "buenos_aires")).toEqual([
      "America/Argentina/Buenos_Aires",
    ]);
  });

  it("a generic name query matches the generic name", () => {
    expect(zonesOf(FIXTURE, "pacific")).toEqual(["America/Los_Angeles"]);
  });

  it("an accented haystack is found by an unaccented query, and an accented query by either", () => {
    expect(zonesOf(FIXTURE, "turkiye")).toEqual(["Europe/Istanbul"]);
    expect(zonesOf(FIXTURE, "TÜRKIYE")).toEqual(["Europe/Istanbul"]);
    expect(zonesOf(FIXTURE, "sao paulo")).toEqual(["America/Sao_Paulo"]);
    expect(zonesOf(FIXTURE, "SÃO")).toEqual(["America/Sao_Paulo"]);
  });

  it.each([
    ["gmt-8", ["America/Los_Angeles"]],
    ["UTC-8", ["America/Los_Angeles"]],
    ["-08:00", ["America/Los_Angeles"]],
    ["-8", ["America/Los_Angeles"]],
    ["gmt+5:30", ["Asia/Kolkata"]],
    ["utc+5:30", ["Asia/Kolkata"]],
    ["+05:30", ["Asia/Kolkata"]],
    ["gmt+9", ["Asia/Tokyo", "Australia/Darwin"]],
    ["+10:30", ["Australia/Adelaide"]],
    // Widened in return R-1 (owner decision 6): "gmt+0" is a substring of
    // the prefixed padded spellings "gmt+03:00", "gmt+05:30", "gmt+09:00"
    // and "gmt+09:30", as the design's prefix rule implies.
    [
      "gmt+0",
      [
        "Europe/London",
        "Europe/Istanbul",
        "Asia/Kolkata",
        "Asia/Tokyo",
        "Australia/Darwin",
      ],
    ],
    [
      "utc+0",
      [
        "Europe/London",
        "Europe/Istanbul",
        "Asia/Kolkata",
        "Asia/Tokyo",
        "Australia/Darwin",
      ],
    ],
    ["+00:00", ["Europe/London"]],
  ])("the offset query %s finds exactly %j", (query, zones) => {
    expect(sortedZonesOf(FIXTURE, query)).toEqual([...zones].sort());
  });

  // R-1 (diff review round 1, finding 1; owner decision 6): an offset typed
  // with a "gmt"/"utc" prefix AND a padded hour ("UTC+05:30", Intl's
  // "GMT+00:00" shape) finds its zone. Contract Block 5, haystack 5, amended.
  it.each([
    ["utc+05:30", ["Asia/Kolkata"]],
    ["gmt+05:30", ["Asia/Kolkata"]],
    ["UTC+05:30", ["Asia/Kolkata"]],
    ["GMT+09:00", ["Asia/Tokyo"]],
    ["gmt+09", ["Asia/Tokyo", "Australia/Darwin"]],
    ["utc-08:00", ["America/Los_Angeles"]],
    ["Gmt-08", ["America/Los_Angeles"]],
    ["gmt+00:00", ["Europe/London"]],
    ["UTC+00:00", ["Europe/London"]],
  ])(
    "the offset query %s, typed with a prefix and a padded hour, finds exactly %j",
    (query, zones) => {
      expect(sortedZonesOf(FIXTURE, query)).toEqual([...zones].sort());
    },
  );

  it("a prefixed padded offset finds a row the runtime spells Asia/Calcutta, with no alias", () => {
    expect(searchZones([CALCUTTA, TOKYO], "gmt+05:30", null)).toEqual([
      { entry: CALCUTTA, alias: null },
    ]);
    expect(searchZones([CALCUTTA, TOKYO], "UTC+05:30", null)).toEqual([
      { entry: CALCUTTA, alias: null },
    ]);
  });

  // R-6 (diff review round 2, finding 3): an offset pasted with the
  // typographic minus U+2212 (as OFFSET_STRING above already accepts) finds
  // what the ASCII hyphen finds. Contract Block 5, "Folding", amended.
  it.each([
    ["UTC−08:00", "utc-08:00"],
    ["−8", "-8"],
    ["GMT−8", "gmt-8"],
    ["−08:00", "-08:00"],
  ])(
    "an offset typed with the typographic minus, %s, finds the rows the ASCII hyphen finds (%s): the UTC-8 zone",
    (query, ascii) => {
      expect(zonesOf(FIXTURE, query)).toEqual(["America/Los_Angeles"]);
      expect(zonesOf(FIXTURE, query)).toEqual(zonesOf(FIXTURE, ascii));
    },
  );

  // R-3 (diff review round 1, finding 3): the offset spellings are built from
  // the same whole minutes as the offset text, so no decimal is searchable.
  it("a zone whose offset is not a whole number of minutes is searched by whole minutes, with no decimal in any spelling", () => {
    const monrovia1971 = fx(
      "Africa/Monrovia",
      "Monrovia",
      "Greenwich Mean Time",
      -44.5,
      "GMT-0:44",
    );
    expect(zonesOf([monrovia1971], "gmt-0:44")).toEqual(["Africa/Monrovia"]);
    expect(zonesOf([monrovia1971], "-00:44")).toEqual(["Africa/Monrovia"]);
    expect(zonesOf([monrovia1971], ".")).toEqual([]);
  });

  // R-5 (diff review round 2, finding 2): the spellings truncate toward
  // zero, as the label does ("GMT+0:59"), and do not round: at 59.99
  // minutes rounding would give "+01:00".
  it("an offset of 59.99 minutes is found by +00:59, as its label reads, and not by +01:00", () => {
    const almostAnHour = fx(
      "Etc/Almost_An_Hour",
      "Almost An Hour",
      null,
      59.99,
      "GMT+0:59",
    );
    expect(zonesOf([almostAnHour], "+00:59")).toEqual(["Etc/Almost_An_Hour"]);
    expect(zonesOf([almostAnHour], "gmt+0:59")).toEqual(["Etc/Almost_An_Hour"]);
    expect(zonesOf([almostAnHour], "+01:00")).toEqual([]);
    expect(zonesOf([almostAnHour], "gmt+1")).toEqual([]);
  });

  // R-2 (diff review round 1, finding 2): a hyphen in a city or id folds to a
  // space on the text haystacks and on a text copy of the query; the offset
  // spellings still read the query with its hyphen, where it is the sign.
  const PORT_AU_PRINCE = fx(
    "America/Port-au-Prince",
    "Port-au-Prince",
    "Eastern Time",
    -300,
    "GMT-5",
  );
  const BLANC_SABLON = fx(
    "America/Blanc-Sablon",
    "Blanc-Sablon",
    "Atlantic Time",
    -240,
    "GMT-4",
  );
  const SHANGHAI = fx(
    "Asia/Shanghai",
    "Shanghai",
    "China Standard Time",
    480,
    "GMT+8",
    ["Beijing"],
  );
  const HYPHENS: readonly ZoneEntry[] = [
    ...FIXTURE,
    PORT_AU_PRINCE,
    BLANC_SABLON,
    SHANGHAI,
  ];

  it.each([
    ["port au prince", "America/Port-au-Prince"],
    ["PORT AU", "America/Port-au-Prince"],
    ["port-au-prince", "America/Port-au-Prince"],
    ["america port au prince", "America/Port-au-Prince"],
    ["blanc sablon", "America/Blanc-Sablon"],
  ])(
    "a hyphenated city is found when typed with spaces or hyphens: %s finds exactly %s",
    (query, zone) => {
      expect(zonesOf(HYPHENS, query)).toEqual([zone]);
    },
  );

  it("a hyphenated city typed with spaces is a city-start match with no alias", () => {
    expect(searchZones(HYPHENS, "Port au Prince", null)).toEqual([
      { entry: PORT_AU_PRINCE, alias: null },
    ]);
  });

  it("a hyphen in the query stays the sign for offsets: -8 finds the UTC-8 zone and not the UTC+8 one", () => {
    expect(sortedZonesOf(HYPHENS, "-8")).toEqual(["America/Los_Angeles"]);
  });

  it("a query of a hyphen alone finds exactly the zones west of UTC, by offset", () => {
    expect(sortedZonesOf(HYPHENS, "-")).toEqual(
      [
        "America/Los_Angeles",
        "America/Port-au-Prince",
        "America/Blanc-Sablon",
        "America/Argentina/Buenos_Aires",
        "America/Sao_Paulo",
      ].sort(),
    );
  });

  it("'gmt' and 'utc' match every zone, as the design's rule implies", () => {
    expect(zonesOf(FIXTURE, "gmt")).toHaveLength(FIXTURE.length);
    expect(zonesOf(FIXTURE, "UTC")).toHaveLength(FIXTURE.length);
  });

  it("an alias query finds its zone and reports the alias that matched", () => {
    const [m, ...rest] = searchZones(FIXTURE, "san francisco", null);
    expect(rest).toEqual([]);
    expect(m?.entry.zone).toBe("America/Los_Angeles");
    expect(m?.alias).toBe("San Francisco");
    expect(searchZones(FIXTURE, "SEATTLE", null)).toEqual([
      { entry: LA, alias: "Seattle" },
    ]);
  });

  it("the first alias in table order is reported when several start with the query", () => {
    expect(searchZones([LA], "san", null)).toEqual([
      { entry: LA, alias: "San Francisco" },
    ]);
  });

  it("no alias is reported when the city or another haystack matches at least as well", () => {
    expect(searchZones([LA], "los", null)).toEqual([
      { entry: LA, alias: null },
    ]);
    expect(searchZones([KOLKATA], "kolkata", null)).toEqual([
      { entry: KOLKATA, alias: null },
    ]);
  });

  it("'kolkata' finds a row the runtime spells Asia/Calcutta, through the Kolkata alias", () => {
    expect(searchZones([CALCUTTA, TOKYO], "Kolkata", null)).toEqual([
      { entry: CALCUTTA, alias: "Kolkata" },
    ]);
    expect(searchZones([CALCUTTA], "mumbai", null)).toEqual([
      { entry: CALCUTTA, alias: "Mumbai" },
    ]);
  });
});

describe("AC-2: the list always offers a UTC row (owner decision 2)", () => {
  it("adds Etc/UTC when the ids have neither UTC nor Etc/UTC, sorted by offset", () => {
    const list = listZones(JAN, ["Asia/Tokyo"]);
    expect(list.map((e) => e.zone)).toEqual(["Etc/UTC", "Asia/Tokyo"]);
    expect(list[0]?.label).toBe(`UTC${DOT}GMT`);
    expect(list[0]?.offsetMinutes).toBe(0);
    expect(list[1]?.offsetMinutes).toBe(540);
  });

  it("adds nothing when the ids contain UTC", () => {
    expect(listZones(JAN, ["UTC", "Asia/Tokyo"]).map((e) => e.zone)).toEqual([
      "UTC",
      "Asia/Tokyo",
    ]);
  });

  it("adds nothing when the ids contain Etc/UTC", () => {
    expect(listZones(JAN, ["Etc/UTC"]).map((e) => e.zone)).toEqual(["Etc/UTC"]);
  });

  it("an empty list of ids gives the UTC row alone", () => {
    const list = listZones(JAN, []);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual(zoneEntry("Etc/UTC", JAN));
  });

  it("orders by offset, then city A-Z, then id, and keeps both UTC spellings", () => {
    expect(
      listZones(JAN, [
        "Asia/Tokyo",
        "UTC",
        "Europe/London",
        "Etc/UTC",
        "America/Los_Angeles",
      ]).map((e) => e.zone),
    ).toEqual([
      "America/Los_Angeles",
      "Europe/London",
      "Etc/UTC",
      "UTC",
      "Asia/Tokyo",
    ]);
  });

  it("builds every row at the instant given", () => {
    const [la] = listZones(JUL, ["America/Los_Angeles", "UTC"]);
    expect(la?.zone).toBe("America/Los_Angeles");
    expect(la?.offset).toBe("GMT-7");
  });

  it("a 'utc' search puts the UTC row first, then the zones it matches by offset", () => {
    expect(zonesOf(listZones(JAN, ["Asia/Tokyo"]), "utc")).toEqual([
      "Etc/UTC",
      "Asia/Tokyo",
    ]);
  });
});

// ---------------------------------------------------------------------------
describe("AC-3: results are ordered by rank, then device zone, then offset, then city", () => {
  // Query "san": three city-starts (rank 1), an alias and a city word start
  // (rank 2), one inside a word (rank 3), one non-match.
  const SANTO_DOMINGO = fx(
    "America/Santo_Domingo",
    "Santo Domingo",
    "Atlantic Time",
    -240,
    "GMT-4",
  );
  const SAN_LUIS = fx(
    "America/Argentina/San_Luis",
    "San Luis",
    "Argentina Time",
    -180,
    "GMT-3",
  );
  const SANTIAGO = fx(
    "America/Santiago",
    "Santiago",
    "Chile Time",
    -180,
    "GMT-3",
  );
  const PUERTO = fx(
    "America/Puerto_San_Carlos",
    "Puerto San Carlos",
    "Central Time",
    -360,
    "GMT-6",
  );
  const BUSAN = fx("Asia/Busan", "Busan", "Korean Standard Time", 540, "GMT+9");
  const SAN: readonly ZoneEntry[] = [
    BUSAN,
    TOKYO,
    SANTIAGO,
    PUERTO,
    LA,
    SAN_LUIS,
    SANTO_DOMINGO,
  ];
  const NO_DEVICE = [
    "America/Santo_Domingo", // rank 1, -240
    "America/Argentina/San_Luis", // rank 1, -180, "san luis" < "santiago"
    "America/Santiago", // rank 1, -180
    "America/Los_Angeles", // rank 2 (alias), -480
    "America/Puerto_San_Carlos", // rank 2 (city word start), -360
    "Asia/Busan", // rank 3 (inside a word), +540
  ];

  it("a city that starts with the query precedes a word start, which precedes a match inside a word", () => {
    expect(zonesOf(SAN, "san")).toEqual(NO_DEVICE);
  });

  it("an alias that starts with the query ranks with word starts, not with city starts", () => {
    const result = searchZones(SAN, "san", null);
    const la = result.findIndex((m) => m.entry.zone === "America/Los_Angeles");
    expect(la).toBe(3);
    expect(result[la]?.alias).toBe("San Francisco");
    expect(result.filter((m) => m.alias !== null)).toHaveLength(1);
  });

  it("the device zone comes first within its rank", () => {
    expect(zonesOf(SAN, "san", "America/Santiago")).toEqual([
      "America/Santiago",
      "America/Santo_Domingo",
      "America/Argentina/San_Luis",
      "America/Los_Angeles",
      "America/Puerto_San_Carlos",
      "Asia/Busan",
    ]);
    expect(zonesOf(SAN, "san", "America/Puerto_San_Carlos")).toEqual([
      "America/Santo_Domingo",
      "America/Argentina/San_Luis",
      "America/Santiago",
      "America/Puerto_San_Carlos",
      "America/Los_Angeles",
      "Asia/Busan",
    ]);
  });

  it("the device zone is not promoted across ranks", () => {
    expect(zonesOf(SAN, "san", "Asia/Busan")).toEqual(NO_DEVICE);
  });

  it("a device zone that matches nothing, is unlisted or is null promotes nothing", () => {
    expect(zonesOf(SAN, "san", "Asia/Tokyo")).toEqual(NO_DEVICE);
    expect(zonesOf(SAN, "san", "Mars/Olympus_Mons")).toEqual(NO_DEVICE);
    expect(zonesOf(SAN, "san", null)).toEqual(NO_DEVICE);
  });

  it("a word start after a hyphen is rank 2, ahead of a match inside a word", () => {
    const auckland = fx(
      "Pacific/Auckland",
      "Auckland",
      "New Zealand Time",
      780,
      "GMT+13",
    );
    const portAuPrince = fx(
      "America/Port-au-Prince",
      "Port-au-Prince",
      "Eastern Time",
      -300,
      "GMT-5",
    );
    const nauru = fx("Pacific/Nauru", "Nauru", "Nauru Time", 720, "GMT+12");
    expect(zonesOf([nauru, portAuPrince, auckland], "au")).toEqual([
      "Pacific/Auckland",
      "America/Port-au-Prince",
      "Pacific/Nauru",
    ]);
  });

  // R-4 (diff review round 2, finding 1): rank 1 compares the city with the
  // text copy of the query, so a city typed with a hyphen still starts it.
  it("a city typed with a hyphen is a city-start match, ahead of an alias word start at an earlier offset", () => {
    const sanJuan = fx(
      "America/Puerto_Rico",
      "San Juan",
      "Atlantic Time",
      -240,
      "GMT-4",
    );
    expect(searchZones([LA, sanJuan], "san-", null)).toEqual([
      { entry: sanJuan, alias: null },
      { entry: LA, alias: "San Francisco" },
    ]);
  });

  it("a generic name word start is rank 2, ahead of a match on the id", () => {
    const honolulu = fx(
      "Pacific/Honolulu",
      "Honolulu",
      "Hawaii-Aleutian Time",
      -600,
      "GMT-10",
    );
    expect(zonesOf([honolulu, LA], "pacific")).toEqual([
      "America/Los_Angeles",
      "Pacific/Honolulu",
    ]);
  });

  it("an empty query returns every entry, no alias, device first then offset then city then id", () => {
    const utc = fx("UTC", "UTC", null, 0, "GMT");
    const etcUtc = fx("Etc/UTC", "UTC", null, 0, "GMT");
    const entries = [TOKYO, utc, LONDON, etcUtc, LA];
    const result = searchZones(entries, "   ", null);
    expect(result.map((m) => m.entry.zone)).toEqual([
      "America/Los_Angeles",
      "Europe/London",
      "Etc/UTC",
      "UTC",
      "Asia/Tokyo",
    ]);
    expect(result.every((m) => m.alias === null)).toBe(true);
    expect(zonesOf(entries, "", "Asia/Tokyo")).toEqual([
      "Asia/Tokyo",
      "America/Los_Angeles",
      "Europe/London",
      "Etc/UTC",
      "UTC",
    ]);
  });

  it("the order of the entries passed in does not change the result, and they are not mutated", () => {
    const frozen = Object.freeze(SAN.map((e) => Object.freeze({ ...e })));
    const before = JSON.stringify(frozen);
    expect(zonesOf(frozen, "san")).toEqual(NO_DEVICE);
    expect(zonesOf([...SAN].reverse(), "san")).toEqual(NO_DEVICE);
    expect(JSON.stringify(frozen)).toBe(before);
  });
});

// ---------------------------------------------------------------------------
describe("AC-4: a search that matches nothing is empty and never throws", () => {
  it("a query that matches no haystack gives an empty list", () => {
    expect(searchZones(FIXTURE, "zzzz", null)).toEqual([]);
    expect(searchZones(FIXTURE, "zzzz", "Asia/Tokyo")).toEqual([]);
  });

  it("a query that matches nothing in the real list gives an empty list", () => {
    expect(searchZones(listZones(JAN), "qqqxxz", null)).toEqual([]);
  });

  it.each(["(", "[", "\\", "*", ".*", "?", "a|b", "^$", ")("])(
    "the regex-special query %j is plain text: nothing throws and nothing matches",
    (query) => {
      expect(() => searchZones(FIXTURE, query, null)).not.toThrow();
      expect(searchZones(FIXTURE, query, null)).toEqual([]);
    },
  );

  it("'+' is plain text too: it matches the zones at or east of UTC (gmt+0, +05:30, ...) and nothing throws", () => {
    expect(() => searchZones(FIXTURE, "+", null)).not.toThrow();
    expect(sortedZonesOf(FIXTURE, "+")).toEqual(
      [
        "Asia/Tokyo",
        "Asia/Kolkata",
        "Europe/London",
        "Australia/Adelaide",
        "Australia/Darwin",
        "Europe/Istanbul",
      ].sort(),
    );
  });

  it("an empty list of entries gives an empty list, with or without a query or device zone", () => {
    expect(searchZones([], "tok", "Asia/Tokyo")).toEqual([]);
    expect(searchZones([], "", null)).toEqual([]);
  });

  it("a null device zone is accepted", () => {
    expect(() => searchZones(FIXTURE, "tok", null)).not.toThrow();
    expect(zonesOf(FIXTURE, "tok", null)).toEqual(["Asia/Tokyo"]);
  });
});

// ---------------------------------------------------------------------------
describe("AC-5: every alias resolves to a zone the runtime lists", () => {
  it("the table is the design's 28-entry seed plus Kolkata, in order", () => {
    expect(ZONE_ALIASES.map(([a, z]) => [a, z])).toEqual([
      ["San Francisco", "America/Los_Angeles"],
      ["Seattle", "America/Los_Angeles"],
      ["Las Vegas", "America/Los_Angeles"],
      ["San Diego", "America/Los_Angeles"],
      ["Dallas", "America/Chicago"],
      ["Houston", "America/Chicago"],
      ["Austin", "America/Chicago"],
      ["Boston", "America/New_York"],
      ["Washington", "America/New_York"],
      ["Miami", "America/New_York"],
      ["Atlanta", "America/New_York"],
      ["Salt Lake City", "America/Denver"],
      ["Montreal", "America/Toronto"],
      ["Ottawa", "America/Toronto"],
      ["Mumbai", "Asia/Kolkata"],
      ["Delhi", "Asia/Kolkata"],
      ["Bangalore", "Asia/Kolkata"],
      ["Kolkata", "Asia/Kolkata"],
      ["Beijing", "Asia/Shanghai"],
      ["Osaka", "Asia/Tokyo"],
      ["Kyoto", "Asia/Tokyo"],
      ["Munich", "Europe/Berlin"],
      ["Frankfurt", "Europe/Berlin"],
      ["Milan", "Europe/Rome"],
      ["Venice", "Europe/Rome"],
      ["Barcelona", "Europe/Madrid"],
      ["Geneva", "Europe/Zurich"],
      ["Edinburgh", "Europe/London"],
      ["Manchester", "Europe/London"],
    ]);
  });

  it("every alias resolves to a member of the runtime's zone list", () => {
    const ids = Intl.supportedValuesOf("timeZone");
    const unresolved: string[] = [];
    for (const [alias] of ZONE_ALIASES) {
      const zone = aliasZone(alias, ids);
      if (zone === null || !ids.includes(zone))
        unresolved.push(`${alias} -> ${zone}`);
    }
    expect(unresolved).toEqual([]);
  });

  it.each(["Mumbai", "Kolkata"])(
    "%s resolves to whichever spelling of the Indian zone the list carries, or to nothing",
    (alias) => {
      expect(aliasZone(alias, ["Asia/Kolkata"])).toBe("Asia/Kolkata");
      expect(aliasZone(alias, ["Asia/Calcutta"])).toBe("Asia/Calcutta");
      expect(aliasZone(alias, [])).toBeNull();
    },
  );

  it("an alias resolves only when its target is listed, and only as spelled in the table", () => {
    expect(aliasZone("San Francisco", ["America/Los_Angeles"])).toBe(
      "America/Los_Angeles",
    );
    expect(aliasZone("San Francisco", ["Asia/Tokyo"])).toBeNull();
    expect(aliasZone("Paris", ["Europe/Paris"])).toBeNull();
    expect(aliasZone("mumbai", ["Asia/Kolkata"])).toBeNull();
  });

  it("an entry carries the aliases of its zone in table order, under either Indian spelling", () => {
    const india = ["Mumbai", "Delhi", "Bangalore", "Kolkata"];
    expect(zoneEntry("Asia/Kolkata", JAN).aliases).toEqual(india);
    expect(zoneEntry("Asia/Calcutta", JAN).aliases).toEqual(india);
    expect(zoneEntry("Asia/Tokyo", JAN).aliases).toEqual(["Osaka", "Kyoto"]);
    expect(zoneEntry("Europe/Paris", JAN).aliases).toEqual([]);
  });
});
