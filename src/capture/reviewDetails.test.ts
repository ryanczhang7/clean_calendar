import { describe, expect, it } from "vitest";
import type { CaptureDetail } from "../../shared/captureSchema";
import {
  addDetail,
  detailChoices,
  type ReviewDetail,
  reviewDetails,
} from "./reviewDetails";

// CAL-143 Contract, Block 2 (AC-1, AC-2, AC-5, AC-6). SETTLED: the eleven
// labels in their one order, written out by hand here and nowhere else, and
// the 0.8 threshold (0.79 low, 0.8 and absent plain). MECHANICAL: the rest.
// Inputs are frozen, so a function that sorts or pushes in place throws.

const ORDER = [
  "Confirmation number",
  "Flight number",
  "Room type",
  "Room details",
  "Guests",
  "Screen",
  "Seats",
  "Arrive early",
  "What to wear",
  "What to bring",
  "Before you go",
];
const GENERAL = [
  "Arrive early",
  "What to wear",
  "What to bring",
  "Before you go",
];

const captured = (...details: CaptureDetail[]): readonly CaptureDetail[] =>
  Object.freeze(details.map((d) => Object.freeze(d)));

const line = (label: string, value = "x", low = false): ReviewDetail =>
  Object.freeze({ label, value, low });
const lines = (...list: ReviewDetail[]): readonly ReviewDetail[] =>
  Object.freeze(list);

describe("CAL-143 reviewDetails: the lines the review opens with (Block 2)", () => {
  it("a reply with no details key, or an empty list, has no lines", () => {
    expect(reviewDetails(undefined)).toStrictEqual([]);
    expect(reviewDetails([])).toStrictEqual([]);
  });

  it("AC-1: all eleven labels fed backwards come out in the one order", () => {
    const reply = captured(
      ...[...ORDER].reverse().map((label) => ({ label, value: `${label} v` })),
    );
    expect(reviewDetails(reply)).toStrictEqual(
      ORDER.map((label) => ({ label, value: `${label} v`, low: false })),
    );
  });

  it("AC-2: below 0.8 is low; 0.8, above it and no confidence are not", () => {
    expect(
      reviewDetails(
        captured(
          { label: "Confirmation number", value: "a", confidence: 0.79 },
          { label: "Flight number", value: "b", confidence: 0.8 },
          { label: "Room type", value: "c" },
          { label: "Guests", value: "d", confidence: 0 },
          { label: "Seats", value: "e", confidence: 1 },
        ),
      ),
    ).toStrictEqual([
      { label: "Confirmation number", value: "a", low: true },
      { label: "Flight number", value: "b", low: false },
      { label: "Room type", value: "c", low: false },
      { label: "Guests", value: "d", low: true },
      { label: "Seats", value: "e", low: false },
    ]);
  });

  it("a value is made one line, and one that comes out empty has no line", () => {
    expect(
      reviewDetails(
        captured(
          { label: "Seats", value: "  H12\r\nH13\n" },
          { label: "Screen", value: " \n " },
          { label: "Guests", value: "" },
        ),
      ),
    ).toStrictEqual([{ label: "Seats", value: "H12; H13", low: false }]);
  });

  it("a label that is not one of the eleven, to the letter, has no line", () => {
    expect(
      reviewDetails(
        captured(
          { label: "Gate", value: "B12" },
          { label: "flight number", value: "UA 1" },
          { label: " Flight number", value: "UA 2" },
          { label: "toString", value: "UA 3" },
          { label: "Seats", value: "H12" },
        ),
      ),
    ).toStrictEqual([{ label: "Seats", value: "H12", low: false }]);
  });

  it("a label given twice keeps its first line, with that line's mark", () => {
    expect(
      reviewDetails(
        captured(
          { label: "Seats", value: "H12", confidence: 0.5 },
          { label: "Seats", value: "J1", confidence: 0.9 },
        ),
      ),
    ).toStrictEqual([{ label: "Seats", value: "H12", low: true }]);
  });

  it("a label given twice, empty the first time, keeps the second: the first was no line", () => {
    expect(
      reviewDetails(
        captured(
          { label: "Seats", value: " ", confidence: 0.5 },
          { label: "Seats", value: "J1" },
        ),
      ),
    ).toStrictEqual([{ label: "Seats", value: "J1", low: false }]);
  });
});

describe('CAL-143 detailChoices: what "Add a detail" offers (AC-6, Block 2)', () => {
  it.each<[string, string | null | undefined, string[]]>([
    ["flight", "flight", ["Confirmation number", "Flight number", ...GENERAL]],
    ["hotel", "hotel", ["Room type", "Room details", "Guests", ...GENERAL]],
    ["movie", "movie", ["Screen", "Seats", ...GENERAL]],
    ["no booking type", null, GENERAL],
    ["no kind", undefined, GENERAL],
    ["a booking type nobody knows", "cruise", GENERAL],
  ])("%s, with no line shown", (_name, template, expected) => {
    expect(detailChoices(template, [])).toStrictEqual(expected);
  });

  it("a label already on screen is not offered, whichever booking type it is of", () => {
    expect(
      detailChoices(
        "flight",
        lines(line("Flight number"), line("Room type"), line("What to wear")),
      ),
    ).toStrictEqual([
      "Confirmation number",
      "Arrive early",
      "What to bring",
      "Before you go",
    ]);
  });

  it("a line whose value is empty is still on screen", () => {
    expect(
      detailChoices("movie", lines(line("Screen", ""), line("Seats", ""))),
    ).toStrictEqual(GENERAL);
  });

  it("everything on screen: nothing is left to offer", () => {
    expect(
      detailChoices(null, lines(...GENERAL.map((l) => line(l)))),
    ).toStrictEqual([]);
  });
});

describe("CAL-143 addDetail: a label takes its place in the one order (AC-5, Block 2)", () => {
  it.each<[string, string, string[]]>([
    [
      "between two",
      "Flight number",
      ["Confirmation number", "Flight number", "Arrive early"],
    ],
    [
      "between two, a label of another booking type",
      "Seats",
      ["Confirmation number", "Seats", "Arrive early"],
    ],
    [
      "last",
      "Before you go",
      ["Confirmation number", "Arrive early", "Before you go"],
    ],
  ])("%s", (_name, label, expected) => {
    const shown = lines(line("Confirmation number"), line("Arrive early"));
    expect(
      addDetail(shown, label, []).map((d: ReviewDetail) => d.label),
    ).toStrictEqual(expected);
  });

  it("first, before a line of its own booking type", () => {
    expect(
      addDetail(lines(line("Flight number")), "Confirmation number", []),
    ).toStrictEqual([
      { label: "Confirmation number", value: "", low: false },
      { label: "Flight number", value: "x", low: false },
    ]);
  });

  it("one capture did not find opens empty and unmarked; the others keep what the owner typed", () => {
    expect(
      addDetail(lines(line("Seats", "typed", true)), "Screen", [
        line("Seats", "H12", true),
      ]),
    ).toStrictEqual([
      { label: "Screen", value: "", low: false },
      { label: "Seats", value: "typed", low: true },
    ]);
  });

  it("one capture found and the owner removed comes back with its value and its mark", () => {
    const found = lines(line("Screen", "7", false), line("Seats", "H12", true));
    expect(addDetail(lines(line("Screen", "8")), "Seats", found)).toStrictEqual(
      [
        { label: "Screen", value: "8", low: false },
        { label: "Seats", value: "H12", low: true },
      ],
    );
  });

  it("a label already shown changes nothing, not even back to its captured value", () => {
    expect(
      addDetail(lines(line("Seats", "typed")), "Seats", [
        line("Seats", "H12", true),
      ]),
    ).toStrictEqual([{ label: "Seats", value: "typed", low: false }]);
  });
});
