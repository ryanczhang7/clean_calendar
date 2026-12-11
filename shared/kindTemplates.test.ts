import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { KindTemplate, TemplateEventField } from "./kindTemplates.ts";
import * as registry from "./kindTemplates.ts";
import {
  asKindTemplate,
  detailLabelsFor,
  eventFieldsFor,
  GENERAL_DETAIL_LABELS,
  KIND_TEMPLATES,
  TEMPLATE_DETAIL_LABELS,
  TEMPLATE_EVENT_FIELDS,
} from "./kindTemplates.ts";
import fixture from "./tests/kind-templates-fixtures.json";

// CAL-136. The booking-type registry: which details capture asks for per
// template, and which extra event fields a template adds.
//
// Oracles (Contract Block 7). AC-1 to AC-3 are SETTLED: the expected strings
// below are read out of Contract Block 3 (docs/wiki/design/kind-templates.md,
// "The fixed labels") as literals, never derived from the module or reworded
// from the criteria. AC-4 to AC-6 are MECHANICAL. AC-6 compares every export
// with shared/tests/kind-templates-fixtures.json, the oracle the Deno suite
// (supabase/functions/_shared/kindTemplates_test.ts) reads too, and pins that
// fixture with literals first so the comparison cannot pass over an empty file.
// AC-5's checker is run over a control list before the real lists (Block 5).

const FLIGHT = ["Confirmation number", "Flight number"];
const HOTEL = ["Room type", "Room details", "Guests"];
const MOVIE = ["Screen", "Seats"];
const GENERAL = [
  "Arrive early",
  "What to wear",
  "What to bring",
  "Before you go",
];

describe("the module's surface (Contract Block 1)", () => {
  it("exports exactly the seven names the contract lists, and no default", () => {
    expect(Object.keys(registry).sort()).toEqual([
      "GENERAL_DETAIL_LABELS",
      "KIND_TEMPLATES",
      "TEMPLATE_DETAIL_LABELS",
      "TEMPLATE_EVENT_FIELDS",
      "asKindTemplate",
      "detailLabelsFor",
      "eventFieldsFor",
    ]);
  });

  it("lists the three templates as flight, hotel, movie, in the check constraint's order", () => {
    expect(KIND_TEMPLATES).toEqual(["flight", "hotel", "movie"]);
  });

  // R-1. The two type exports are invisible to Object.keys, so they are pinned
  // here by typecheck: removing `export` from either breaks the import above,
  // and widening TemplateEventField makes the @ts-expect-error line unused.
  it('exports the KindTemplate and TemplateEventField types, with the event field exactly "from"', () => {
    const template: KindTemplate = "flight";
    const field: TemplateEventField = "from";
    // @ts-expect-error "to" is not an event field a template can add
    const widened: TemplateEventField = "to";
    expect([template, field, widened]).toEqual(["flight", "from", "to"]);
  });
});

describe("each template's own details (AC-1)", () => {
  it("a flight captures its confirmation number, then its flight number", () => {
    expect(TEMPLATE_DETAIL_LABELS.flight).toEqual(FLIGHT);
  });

  it("a hotel captures room type, room details and guests, in that order", () => {
    expect(TEMPLATE_DETAIL_LABELS.hotel).toEqual(HOTEL);
  });

  it("a hotel never asks for a confirmation number, in any case", () => {
    const asked = detailLabelsFor("hotel").map((l) => l.toLowerCase());
    const ownLabels = TEMPLATE_DETAIL_LABELS.hotel.map((l) => l.toLowerCase());
    expect(asked).not.toContain("confirmation number");
    expect(ownLabels).not.toContain("confirmation number");
  });

  it("a movie captures its screen, then its seats", () => {
    expect(TEMPLATE_DETAIL_LABELS.movie).toEqual(MOVIE);
  });
});

describe("the four general details come after the template's own (AC-2)", () => {
  it("the general labels are arrive early, what to wear, what to bring, before you go", () => {
    expect(GENERAL_DETAIL_LABELS).toEqual(GENERAL);
  });

  it.each([
    ["flight", [...FLIGHT, ...GENERAL]],
    ["hotel", [...HOTEL, ...GENERAL]],
    ["movie", [...MOVIE, ...GENERAL]],
  ])(
    "a %s asks for its own details first, then the four general ones",
    (template, expected) => {
      expect(detailLabelsFor(template)).toEqual(expected);
    },
  );

  it("with no template (null or undefined) capture asks for the four general details alone", () => {
    expect(detailLabelsFor(null)).toEqual(GENERAL);
    expect(detailLabelsFor(undefined)).toEqual(GENERAL);
  });
});

describe("extra event fields (AC-3)", () => {
  it("a flight adds a from field, and only that", () => {
    expect(eventFieldsFor("flight")).toEqual(["from"]);
    expect(TEMPLATE_EVENT_FIELDS.flight).toEqual(["from"]);
  });

  it("a hotel, a movie and no template add no event field", () => {
    expect(eventFieldsFor("hotel")).toEqual([]);
    expect(eventFieldsFor("movie")).toEqual([]);
    expect(eventFieldsFor(null)).toEqual([]);
    expect(eventFieldsFor(undefined)).toEqual([]);
    expect(TEMPLATE_EVENT_FIELDS.hotel).toEqual([]);
    expect(TEMPLATE_EVENT_FIELDS.movie).toEqual([]);
  });

  it("no template adds a to field: a flight's To is the event's location", () => {
    const all = [...KIND_TEMPLATES, null].flatMap((t) => eventFieldsFor(t));
    expect(all).not.toContain("to");
  });
});

describe("a string that is not a template answers as no template (AC-4)", () => {
  it("each of the three exact template strings is recognised as itself", () => {
    expect(asKindTemplate("flight")).toBe("flight");
    expect(asKindTemplate("hotel")).toBe("hotel");
    expect(asKindTemplate("movie")).toBe("movie");
  });

  it("null, undefined and the empty string are no template", () => {
    expect(asKindTemplate(null)).toBeNull();
    expect(asKindTemplate(undefined)).toBeNull();
    expect(asKindTemplate("")).toBeNull();
  });

  it.each(fixture.unknown)(
    "%j is no template: null, the general details alone, no event field, no throw",
    (s) => {
      expect(asKindTemplate(s)).toBeNull();
      expect(detailLabelsFor(s)).toEqual(GENERAL);
      expect(eventFieldsFor(s)).toEqual([]);
    },
  );

  it.each([
    "constructor",
    "toString",
    "hasOwnProperty",
    "__proto__",
    "valueOf",
  ])("the inherited object property %j is not mistaken for a template", (s) => {
    expect(asKindTemplate(s)).toBeNull();
    expect(detailLabelsFor(s)).toEqual(GENERAL);
    expect(eventFieldsFor(s)).toEqual([]);
  });
});

/**
 * AC-5's checker, test-local so a control can prove it inspects something.
 * One violation per case-insensitive repeat within a list (the second and
 * later occurrences), per label containing ":", "\n" or "\r" (one each), per
 * empty label and per label not equal to its trimmed form.
 */
function labelViolations(lists: readonly (readonly string[])[]): {
  violations: string[];
  inspected: number;
} {
  const violations: string[] = [];
  let inspected = 0;
  for (const list of lists) {
    const seen = new Set<string>();
    for (const label of list) {
      inspected += 1;
      const key = label.toLowerCase();
      if (seen.has(key)) violations.push(`duplicate ${JSON.stringify(label)}`);
      seen.add(key);
      if (label.includes(":"))
        violations.push(`colon ${JSON.stringify(label)}`);
      if (label.includes("\n")) {
        violations.push(`line feed ${JSON.stringify(label)}`);
      }
      if (label.includes("\r")) {
        violations.push(`carriage return ${JSON.stringify(label)}`);
      }
      if (label === "") violations.push("empty label");
      if (label !== label.trim()) {
        violations.push(`untrimmed ${JSON.stringify(label)}`);
      }
    }
  }
  return { violations, inspected };
}

describe("labels can be written into notes as `Label: value` (AC-5)", () => {
  it("control: the checker reports exactly the duplicate, the colon and the line break", () => {
    expect(labelViolations([["Seats", "seats", "Gate: B", "Row\n4"]])).toEqual({
      violations: [
        'duplicate "seats"',
        'colon "Gate: B"',
        'line feed "Row\\n4"',
      ],
      inspected: 4,
    });
  });

  it("control: the checker reports an empty label and labels with outer spaces", () => {
    expect(labelViolations([["", " Guests", "Guests\r"]]).violations).toEqual([
      "empty label",
      'untrimmed " Guests"',
      'carriage return "Guests\\r"',
      'untrimmed "Guests\\r"',
    ]);
  });

  // The four lists capture asks for: each template's, and none's.
  const askedLists = (): (readonly string[])[] =>
    (["flight", "hotel", "movie", null] as const).map((t) =>
      detailLabelsFor(t),
    );

  it("no list capture asks for repeats a label, and no label holds a colon or a line break", () => {
    expect(labelViolations(askedLists()).violations).toEqual([]);
  });

  it("the check read all 23 labels capture asks for (6 + 7 + 6 + 4), not an empty registry", () => {
    expect(labelViolations(askedLists()).inspected).toBe(23);
  });
});

describe("the shared fixture is the one both runtimes read (AC-6)", () => {
  it("the fixture itself holds the contract's registry, pinned by literals", () => {
    expect(fixture.templates).toHaveLength(3);
    expect(fixture.own.flight).toHaveLength(2);
    expect(fixture.own.hotel).toHaveLength(3);
    expect(fixture.own.movie).toHaveLength(2);
    expect(fixture.general).toHaveLength(4);
    expect(fixture.own.flight[0]).toBe("Confirmation number");
    expect(fixture.eventFields.flight).toEqual(["from"]);
    expect(fixture.unknown).toContain("constructor");
    expect(fixture.unknown).toContain("__proto__");
    expect(fixture.unknown.length).toBeGreaterThanOrEqual(11);
  });

  it("the module's templates and general labels equal the fixture's", () => {
    expect(KIND_TEMPLATES).toEqual(fixture.templates);
    expect(GENERAL_DETAIL_LABELS).toEqual(fixture.general);
    expect(detailLabelsFor(null)).toEqual(fixture.general);
  });

  it.each(fixture.templates)(
    "the module's %s entry equals the fixture's: own labels, asked labels, event fields",
    (t) => {
      const template = asKindTemplate(t);
      expect(template).toBe(t);
      if (template === null) return;
      expect(TEMPLATE_DETAIL_LABELS[template]).toEqual(fixture.own[template]);
      expect(TEMPLATE_EVENT_FIELDS[template]).toEqual(
        fixture.eventFields[template],
      );
      expect(detailLabelsFor(t)).toEqual([
        ...fixture.own[template],
        ...fixture.general,
      ]);
      expect(eventFieldsFor(t)).toEqual(fixture.eventFields[template]);
    },
  );
});

/**
 * Every line of a module's text that imports or re-exports another module.
 * Contract Block 6: the registry must import nothing, so it can never load
 * zod ahead of shared/captureSchema.ts.
 */
function importFindings(text: string): string[] {
  const findings = text.split(/\r?\n/).filter(
    (line) =>
      /^\s*import\b/.test(line) ||
      // `from` as a keyword before a module specifier, not the string "from"
      // that Block 1's `export type TemplateEventField = "from";` declares
      /^\s*export\b.*(?<!["'])\bfrom\s*["']/.test(line) ||
      // the closing line of a multi-line `export { ... } from "x"`
      /^\s*\}?\s*from\s*["']/.test(line),
  );
  if (text.includes("import(")) findings.push("import(");
  if (text.includes("require(")) findings.push("require(");
  return findings;
}

const SHARED = import.meta.dirname;

describe("the registry imports nothing, so it never loads zod first (Contract Block 6)", () => {
  it("control: the check fires on shared/captureSchema.ts's zod import", () => {
    const text = readFileSync(join(SHARED, "captureSchema.ts"), "utf8");
    expect(importFindings(text)).toContain('import { z } from "zod";');
  });

  it('control: the check fires on every import shape, and not on the string "from"', () => {
    const offending = [
      'import "zod";',
      'export { z } from "zod";',
      'export * from "./captureSchema.ts";',
      "export {\n  z,\n} from './captureSchema.ts';",
      'const z = await import("zod");',
      'const z = require("zod");',
    ];
    expect(offending.map((t) => importFindings(t).length)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
    const clean = [
      'export type TemplateEventField = "from";',
      'export const TEMPLATE_EVENT_FIELDS = { flight: ["from"] } as const;',
      "export function eventFieldsFor(template: string | null): string[] {",
    ];
    expect(clean.flatMap((t) => importFindings(t))).toEqual([]);
  });

  it("shared/kindTemplates.ts has no import, re-export, dynamic import or require", () => {
    const text = readFileSync(join(SHARED, "kindTemplates.ts"), "utf8");
    expect(text.length).toBeGreaterThan(0);
    expect(importFindings(text)).toEqual([]);
  });
});
