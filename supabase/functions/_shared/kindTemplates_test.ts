import { assert, assertEquals } from "@std/assert";
import {
  asKindTemplate,
  detailLabelsFor,
  eventFieldsFor,
  GENERAL_DETAIL_LABELS,
  KIND_TEMPLATES,
  TEMPLATE_DETAIL_LABELS,
  TEMPLATE_EVENT_FIELDS,
} from "../../../shared/kindTemplates.ts";

// CAL-136 AC-6: the registry read under Deno, compared export by export with
// the fixture the Vitest suite (shared/kindTemplates.test.ts) reads too. The
// fixture is pinned by literals first (Contract Block 4), so no comparison
// below can pass over an empty file or a loop that runs zero times. AC-5 is
// the Vitest suite's alone.

type Fixture = {
  templates: string[];
  general: string[];
  own: Record<string, string[]>;
  eventFields: Record<string, string[]>;
  unknown: string[];
};

const fixture: Fixture = JSON.parse(
  await Deno.readTextFile(
    new URL("../../../shared/tests/kind-templates-fixtures.json", import.meta.url),
  ),
);

Deno.test("kind templates fixture holds the contract's registry, pinned by literals", () => {
  assertEquals(fixture.templates.length, 3);
  assertEquals(fixture.own.flight.length, 2);
  assertEquals(fixture.own.hotel.length, 3);
  assertEquals(fixture.own.movie.length, 2);
  assertEquals(fixture.general.length, 4);
  assertEquals(fixture.own.flight[0], "Confirmation number");
  assertEquals(fixture.eventFields.flight, ["from"]);
  assert(fixture.unknown.includes("constructor"), "unknown lacks constructor");
  assert(fixture.unknown.includes("__proto__"), "unknown lacks __proto__");
  assert(fixture.unknown.length >= 11, `unknown has ${fixture.unknown.length}`);
});

Deno.test("kind templates: templates and general labels equal the fixture's", () => {
  assertEquals([...KIND_TEMPLATES], fixture.templates);
  assertEquals([...GENERAL_DETAIL_LABELS], fixture.general);
  assertEquals([...detailLabelsFor(null)], fixture.general);
  assertEquals([...detailLabelsFor(undefined)], fixture.general);
});

for (const t of fixture.templates) {
  Deno.test(`kind templates: ${t} equals the fixture (own, asked, event fields)`, () => {
    const template = asKindTemplate(t);
    assertEquals(template, t);
    if (template === null) return;
    assertEquals([...TEMPLATE_DETAIL_LABELS[template]], fixture.own[t]);
    assertEquals([...TEMPLATE_EVENT_FIELDS[template]], fixture.eventFields[t]);
    assertEquals([...detailLabelsFor(t)], [...fixture.own[t], ...fixture.general]);
    assertEquals([...eventFieldsFor(t)], fixture.eventFields[t]);
  });
}

Deno.test("kind templates: every unknown string answers as no template", () => {
  const wrong = fixture.unknown
    .map((s) => ({
      s,
      template: asKindTemplate(s),
      labels: [...detailLabelsFor(s)],
      fields: [...eventFieldsFor(s)],
    }))
    .filter(
      (row) =>
        row.template !== null ||
        JSON.stringify(row.labels) !== JSON.stringify(fixture.general) ||
        row.fields.length !== 0,
    );
  assertEquals(wrong, []);
});
