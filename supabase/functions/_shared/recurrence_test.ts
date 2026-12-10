import { assertEquals } from "@std/assert";
import {
  expand,
  type Occurrence,
  type Override,
  type Series,
} from "../../../shared/recurrence.ts";

// CAL-023 AC-7: the same fixture the Vitest suite runs, under Deno. One
// Deno.test per case; every instant is UTC, and every zone is the series' own
// (CAL-120: startTz, else recurrence.tz; a dated all-day series reads no zone
// at all), so nothing depends on the host zone.

type WireOccurrence = Omit<Occurrence, "startsAt" | "endsAt"> & {
  startsAt: string;
  endsAt: string;
};

type FixtureCase = {
  name: string;
  series: Omit<Series, "startsAt" | "endsAt"> & {
    startsAt: string;
    endsAt: string;
  };
  overrides: (Omit<Override, "startsAt" | "endsAt"> & {
    startsAt: string | null;
    endsAt: string | null;
  })[];
  range: { start: string; end: string };
  expected: WireOccurrence[];
};

const fixture: { cases: FixtureCase[] } = JSON.parse(
  await Deno.readTextFile(
    new URL("../../../shared/tests/recurrence-fixtures.json", import.meta.url),
  ),
);

const atOrNull = (iso: string | null): Date | null =>
  iso === null ? null : new Date(iso);

function serialise(occurrences: Occurrence[]): WireOccurrence[] {
  return occurrences.map((o) => ({
    ...o,
    startsAt: o.startsAt.toISOString(),
    endsAt: o.endsAt.toISOString(),
  }));
}

Deno.test("recurrence fixture carries a case for every one of AC-1 to AC-6", () => {
  const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-6"].filter(
    (ac) => !fixture.cases.some((c) => c.name.includes(ac)),
  );
  assertEquals(missing, []);
});

// CAL-120 Contract, Block 6 (AC-5): the story's own cases, anchored on the
// start of the name so "AC-1" alone (a v1 case) does not satisfy it.
Deno.test("recurrence fixture carries a case whose name starts with each of CAL-120 AC-1 to CAL-120 AC-4", () => {
  const missing = ["AC-1", "AC-2", "AC-3", "AC-4"]
    .map((ac) => `CAL-120 ${ac}`)
    .filter((prefix) => !fixture.cases.some((c) => c.name.startsWith(prefix)));
  assertEquals(missing, []);
});

for (const c of fixture.cases) {
  Deno.test(`recurrence fixture: ${c.name}`, () => {
    const got = expand(
      {
        ...c.series,
        startsAt: new Date(c.series.startsAt),
        endsAt: new Date(c.series.endsAt),
      },
      c.overrides.map((o) => ({
        ...o,
        startsAt: atOrNull(o.startsAt),
        endsAt: atOrNull(o.endsAt),
      })),
      { start: new Date(c.range.start), end: new Date(c.range.end) },
    );
    assertEquals(serialise(got), c.expected);
  });
}

// CAL-127 Contract, Block 6 (AC-7): the story's own cases, anchored on the
// start of the name. Every case above, these included, runs under both
// runners from the one file.
Deno.test("recurrence fixture carries a case whose name starts with each of CAL-127 AC-1 to CAL-127 AC-6", () => {
  const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-6"]
    .map((ac) => `CAL-127 ${ac}`)
    .filter((prefix) => !fixture.cases.some((c) => c.name.startsWith(prefix)));
  assertEquals(missing, []);
});

// CAL-128 Contract, Block 7 (AC-7): the story's own cases, anchored on the
// start of the name. Weekday and nth/last rules run here from the same file.
Deno.test("recurrence fixture carries a case whose name starts with each of CAL-128 AC-1 to CAL-128 AC-6", () => {
  const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-6"]
    .map((ac) => `CAL-128 ${ac}`)
    .filter((prefix) => !fixture.cases.some((c) => c.name.startsWith(prefix)));
  assertEquals(missing, []);
});

// CAL-129 Contract, Block 6 (AC-6): the story's own cases, anchored on the
// start of the name. Counted rules run here from the same file; AC-6 is this
// check and every case above passing under both runners.
Deno.test("recurrence fixture carries a case whose name starts with each of CAL-129 AC-1 to AC-5 and AC-7", () => {
  const missing = ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5", "AC-7"]
    .map((ac) => `CAL-129 ${ac}`)
    .filter((prefix) => !fixture.cases.some((c) => c.name.startsWith(prefix)));
  assertEquals(missing, []);
});
