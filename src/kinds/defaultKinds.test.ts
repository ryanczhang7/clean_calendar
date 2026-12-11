import { describe, expect, it } from "vitest";
import { fromNewKind } from "../data/rows";
import { DEFAULT_KINDS } from "./defaultKinds";

// CAL-006 AC-1, Contract Block 2. Settled: the eleven rows are written out
// by hand from kinds-palette.md's table (via Block 2), never imported or
// derived from it.

const EXPECTED = [
  {
    name: "Movies",
    colorLight: "#7E3FB8",
    colorDark: "#CFA8F0",
    sortOrder: 1,
    isDefault: true,
    template: "movie",
  },
  {
    name: "Entertainment",
    colorLight: "#BD8200",
    colorDark: "#F5CC6A",
    sortOrder: 2,
    isDefault: true,
    template: null,
  },
  {
    name: "Flights",
    colorLight: "#0B6E80",
    colorDark: "#7AD4E4",
    sortOrder: 3,
    isDefault: true,
    template: "flight",
  },
  {
    name: "Hotel stays",
    colorLight: "#5147C9",
    colorDark: "#B3AEF7",
    sortOrder: 4,
    isDefault: true,
    template: "hotel",
  },
  {
    name: "Other travel",
    colorLight: "#0D7265",
    colorDark: "#74D3C2",
    sortOrder: 5,
    isDefault: true,
    template: null,
  },
  {
    name: "Restaurant reservations",
    colorLight: "#BF4A17",
    colorDark: "#F5A47C",
    sortOrder: 6,
    isDefault: true,
    template: null,
  },
  {
    name: "Birthdays",
    colorLight: "#C2185B",
    colorDark: "#F39BBE",
    sortOrder: 7,
    isDefault: true,
    template: null,
  },
  {
    name: "Gym",
    colorLight: "#2E7D32",
    colorDark: "#9BD69B",
    sortOrder: 8,
    isDefault: true,
    template: null,
  },
  {
    name: "Work / meetings",
    colorLight: "#2A5BD7",
    colorDark: "#A3C0FA",
    sortOrder: 9,
    isDefault: true,
    template: null,
  },
  {
    name: "Appointments",
    colorLight: "#7D5234",
    colorDark: "#D8B297",
    sortOrder: 10,
    isDefault: true,
    template: null,
  },
  {
    name: "Social / personal",
    colorLight: "#5E7114",
    colorDark: "#C9D66B",
    sortOrder: 11,
    isDefault: true,
    template: null,
  },
];

describe("DEFAULT_KINDS (AC-1)", () => {
  it("lists the palette's eleven kinds, in its order, with exactly its names, hexes, sort orders and booking types", () => {
    expect(DEFAULT_KINDS).toStrictEqual(EXPECTED);
  });

  it("has exactly eleven entries", () => {
    expect(DEFAULT_KINDS).toHaveLength(11);
  });

  it("carries only the six NewKind fields, booking type included - no id, no stamps", () => {
    for (const kind of DEFAULT_KINDS) {
      expect(Object.keys(kind).sort()).toStrictEqual([
        "colorDark",
        "colorLight",
        "isDefault",
        "name",
        "sortOrder",
        "template",
      ]);
    }
  });
});

// CAL-137 AC-4, Contract Block 4. SETTLED: read out of kinds-palette.md,
// "v2 (2026-12-03)" ("Flights -> Flight, Hotel stays -> Hotel stay, Movies ->
// Movie, the other eight -> None"), written out here by hand - never derived
// from shared/kindTemplates.ts or from migration 0007. One assertion per kind,
// so a failure names it.
const BOOKING_TYPE: readonly (readonly [string, string | null])[] = [
  ["Movies", "movie"],
  ["Entertainment", null],
  ["Flights", "flight"],
  ["Hotel stays", "hotel"],
  ["Other travel", null],
  ["Restaurant reservations", null],
  ["Birthdays", null],
  ["Gym", null],
  ["Work / meetings", null],
  ["Appointments", null],
  ["Social / personal", null],
];

describe("a first sign-in seeds Flights, Hotel stays and Movies with their booking types and the other eight with none (CAL-137 AC-4)", () => {
  it.each(BOOKING_TYPE)(
    "the seeded kind %s carries booking type %s, as a key of its own",
    (name, template) => {
      const entry = DEFAULT_KINDS.find((k) => k.name === name);
      expect(entry).toBeDefined();
      expect(Object.hasOwn(entry ?? {}, "template")).toBe(true);
      expect(entry?.template).toBe(template);
    },
  );

  it("the eleven insert bodies the seed sends carry template movie, null, flight, hotel, then seven nulls", () => {
    const bodies = DEFAULT_KINDS.map((k) => fromNewKind(k));
    expect(bodies.map((b) => b.template)).toStrictEqual([
      "movie",
      null,
      "flight",
      "hotel",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("every one of the eleven insert bodies has the same six columns, template among them", () => {
    for (const body of DEFAULT_KINDS.map((k) => fromNewKind(k))) {
      expect(Object.keys(body).sort()).toStrictEqual([
        "color_dark",
        "color_light",
        "is_default",
        "name",
        "sort_order",
        "template",
      ]);
    }
  });
});
