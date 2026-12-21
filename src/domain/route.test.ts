import { describe, expect, it } from "vitest";
import { shortPlace } from "./route";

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
