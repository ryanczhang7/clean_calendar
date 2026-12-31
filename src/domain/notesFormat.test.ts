import { describe, expect, it } from "vitest";
import { notesWithDetails, oneLine } from "./notesFormat";

// CAL-143 Contract, Block 1 (AC-3; kind-templates.md "What is written into
// Notes on save"). SETTLED: every result below is Block 1's table, written out
// by hand and never computed from the module. DV-2 names the first row and the
// empty-notes row; DV-3 the rows with no detail.

type Line = { label: string; value: string };

const D: readonly Line[] = [
  { label: "Flight number", value: "UA 328" },
  { label: "Arrive early", value: "2 hours before" },
];
const BLOCK = "Flight number: UA 328\nArrive early: 2 hours before";

describe("CAL-143 AC-3: notesWithDetails writes the details under the typed notes (Block 1's table)", () => {
  it.each<[string, string, readonly Line[], string]>([
    [
      "Window seat requested",
      "Window seat requested",
      D,
      "Window seat requested\n\nFlight number: UA 328\nArrive early: 2 hours before",
    ],
    ["empty notes: the lines alone, from the first character", "", D, BLOCK],
    ["blank notes: the lines alone", "  \n ", D, BLOCK],
    ["trailing newlines become one blank line", "a\n\n\n", D, `a\n\n${BLOCK}`],
    [
      "Windows line ends inside the text are kept",
      "a\r\nb\r\n",
      D,
      `a\r\nb\n\n${BLOCK}`,
    ],
    ["leading spaces are kept", "  lead", D, `  lead\n\n${BLOCK}`],
    [
      'the line "Add to notes" wrote is text like any other',
      "From: SFO",
      D,
      `From: SFO\n\n${BLOCK}`,
    ],
    ["no detail: the notes exactly as given", "a\n\n\n", [], "a\n\n\n"],
    [
      "a value over two lines, a blank one and one with a colon",
      "",
      [
        { label: "Seats", value: "  H12\r\nH13\n" },
        { label: "Screen", value: "  " },
        { label: "Before you go", value: "ID: photo" },
      ],
      "Seats: H12; H13\nBefore you go: ID: photo",
    ],
  ])("%s", (_name, notes, details, expected) => {
    expect(notesWithDetails(notes, details)).toBe(expected);
  });

  it("details that are all empty count as none: the notes exactly as given", () => {
    expect(
      notesWithDetails("a \n", [
        { label: "Seats", value: "" },
        { label: "Screen", value: " \n " },
      ]),
    ).toBe("a \n");
  });

  it("the order is the caller's, not the registry's", () => {
    expect(notesWithDetails("", [...D].reverse())).toBe(
      "Arrive early: 2 hours before\nFlight number: UA 328",
    );
  });

  it("a line that is already in the notes is written again: nothing is searched for", () => {
    expect(notesWithDetails("Flight number: UA 328", D)).toBe(
      `Flight number: UA 328\n\n${BLOCK}`,
    );
  });
});

describe("CAL-143 oneLine: a value is one line (Block 1)", () => {
  it.each([
    ["one line is trimmed", "  UA 328 ", "UA 328"],
    ["LF", "a\nb", "a; b"],
    ["CR LF", "a\r\nb", "a; b"],
    ["CR alone", "a\rb", "a; b"],
    ["U+2028", "a\u2028b", "a; b"],
    ["U+2029", "a\u2029b", "a; b"],
    [
      "empty parts are dropped and each part trimmed",
      "\n a \n\n \n b\n",
      "a; b",
    ],
    ["spaces inside a part are kept", "a  b\nc", "a  b; c"],
    ["only blank space is empty", " \r\n ", ""],
    ["empty stays empty", "", ""],
  ])("%s", (_name, text, expected) => {
    expect(oneLine(text)).toBe(expected);
  });
});
