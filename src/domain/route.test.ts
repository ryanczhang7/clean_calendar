import { describe, expect, it } from "vitest";
import { routeOf, shortPlace } from "./route";

// CAL-139 Contract, Block 2: `short(place)` from docs/wiki/design/
// kind-templates.md, "Short place and route", with the owner's reading of
// "cut to 16" (2026-12-17, PO decision 2): sixteen characters kept, then "…"
// (U+2026) as a seventeenth. MECHANICAL: every row below is Block 2's table,
// read out, not derived - the oracle shares nothing with the implementation.
// `route` and the spoken form are CAL-140's and are not asserted here.

const ELLIPSIS = "…";

describe("shortPlace: a three-capital token wins (Block 2, rule 1)", () => {
  it.each([
    ["SFO", "SFO"],
    ["San Francisco (SFO)", "SFO"],
    ["San Francisco (SFO), Terminal 2", "SFO"],
    ["JFK to LAX", "JFK"],
    // A known consequence of rule 1, the design's and not a defect.
    ["NEW YORK", "NEW"],
  ])("%j gives %j", (place, short) => {
    expect(shortPlace(place)).toBe(short);
  });
});

describe("shortPlace: otherwise the text before the first comma, trimmed, cut at 16 (Block 2, rule 2)", () => {
  it.each([
    ["London Heathrow, UK", "London Heathrow"],
    ["Heathrow, London", "Heathrow"],
    ["Paris Charles de Gaulle Airport", `Paris Charles de${ELLIPSIS}`],
    ["abcdefghijklmnop", "abcdefghijklmnop"],
    ["abcdefghijklmnopq", `abcdefghijklmnop${ELLIPSIS}`],
    ["  Oakland  ", "Oakland"],
    ["sfo", "sfo"],
    ["USAF base", "USAF base"],
    ["", ""],
  ])("%j gives %j", (place, short) => {
    expect(shortPlace(place)).toBe(short);
  });

  it("exactly 16 characters is returned whole, 17 keeps 16 and adds the ellipsis as a seventeenth", () => {
    expect(Array.from(shortPlace("abcdefghijklmnop"))).toHaveLength(16);
    const cut = Array.from(shortPlace("abcdefghijklmnopq"));
    expect(cut).toHaveLength(17);
    expect(cut[16]).toBe(ELLIPSIS);
  });

  it("whitespace at the cut is removed before the ellipsis: a 16th character that is a space is not kept", () => {
    // Characters 1-15 "abcdefghijklmno", the 16th a space.
    expect(shortPlace("abcdefghijklmno pqrs")).toBe(
      `abcdefghijklmno${ELLIPSIS}`,
    );
  });

  it("counts code points, so a surrogate pair at the 16th character is kept whole, never cut in half", () => {
    // 15 letters, an emoji (two UTF-16 units, one code point), then more.
    const place = "abcdefghijklmno\u{1F6EB}xyz";
    expect(shortPlace(place)).toBe(`abcdefghijklmno\u{1F6EB}${ELLIPSIS}`);
  });

  it("an emoji-only place of 16 code points (32 UTF-16 units) is not cut", () => {
    const place = "\u{1F6EB}".repeat(16);
    expect(shortPlace(place)).toBe(place);
  });

  it("a comma first gives the empty text before it", () => {
    expect(shortPlace(", London")).toBe("");
  });
});

// CAL-140 Contract, Block 1: `routeOf(from, to)`, the route for the eye and
// for the ear (docs/wiki/design/kind-templates.md, "Short place and route";
// voice.md, "Route"). SETTLED: every row is Block 1's table, read out - not
// derived by calling shortPlace here. The arrow is U+2192 with one space each
// side; "From"/"To" are capitalised in `text` and lower-case in `spoken`; the
// spoken form carries the same short text, ellipsis included. A side is
// absent when its short form is "", so a blank, null, undefined or ", London"
// place is no side at all.
describe("CAL-140 routeOf: both places give 'short(from) → short(to)' and 'from … to …' (AC-1)", () => {
  it.each([
    [
      "San Francisco (SFO), Terminal 2",
      "JFK",
      { text: "SFO → JFK", spoken: "from SFO to JFK" },
    ],
    [
      "Heathrow, London",
      "Paris Charles de Gaulle Airport",
      {
        text: "Heathrow → Paris Charles de…",
        spoken: "from Heathrow to Paris Charles de…",
      },
    ],
    [
      "London Heathrow, UK",
      "San Francisco (SFO)",
      { text: "London Heathrow → SFO", spoken: "from London Heathrow to SFO" },
    ],
  ])("from %j to %j is %j", (from, to, route) => {
    expect(routeOf(from, to)).toStrictEqual(route);
  });

  it("the arrow is U+2192 with one space each side, and the cut side keeps 16 characters then U+2026 as a seventeenth", () => {
    const route = routeOf(
      "Heathrow, London",
      "Paris Charles de Gaulle Airport",
    );
    expect(route?.text.split(" → ")).toStrictEqual([
      "Heathrow",
      `Paris Charles de${ELLIPSIS}`,
    ]);
    const cut = Array.from(route?.text.split(" → ")[1] ?? "");
    expect(cut).toHaveLength(17);
    expect(cut[16]).toBe("…");
  });
});

describe("CAL-140 routeOf: one place gives the one-sided form, none gives null (AC-2)", () => {
  const ABSENT = ["", "  ", null, undefined] as const;

  it.each(ABSENT)(
    "only From: 'SFO' and %j is 'From SFO' / 'from SFO'",
    (to) => {
      expect(routeOf("SFO", to)).toStrictEqual({
        text: "From SFO",
        spoken: "from SFO",
      });
    },
  );

  it.each(ABSENT)("only To: %j and 'JFK' is 'To JFK' / 'to JFK'", (from) => {
    expect(routeOf(from, "JFK")).toStrictEqual({
      text: "To JFK",
      spoken: "to JFK",
    });
  });

  it("a From whose text before the first comma is empty (', London') is no side: with 'JFK' the route is 'To JFK'", () => {
    expect(routeOf(", London", "JFK")).toStrictEqual({
      text: "To JFK",
      spoken: "to JFK",
    });
  });

  it("a To of ', Paris' is no side either: with 'SFO' the route is 'From SFO'", () => {
    expect(routeOf("SFO", ", Paris")).toStrictEqual({
      text: "From SFO",
      spoken: "from SFO",
    });
  });

  it("neither place, in every spelling of absent (\"\", blank, null, undefined, ', London'), is null - no object", () => {
    const pairs: [string | null | undefined, string | null | undefined][] = [];
    for (const from of [...ABSENT, ", London"]) {
      for (const to of [...ABSENT, ", London"]) pairs.push([from, to]);
    }
    const notNull = pairs.filter(([from, to]) => routeOf(from, to) !== null);
    expect(notNull).toStrictEqual([]);
    expect(pairs).toHaveLength(25);
  });
});
