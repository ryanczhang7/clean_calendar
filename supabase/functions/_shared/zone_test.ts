import { assert, assertEquals } from "@std/assert";
import {
  instantToWall,
  offsetMinutes,
  type WallTime,
  wallToInstant,
} from "../../../shared/zone.ts";

// CAL-118 AC-5: the same fixture the Vitest suite runs, under Deno. One
// Deno.test per conversion row, one over every offsets row, and one that the
// fixture carries each class. Every instant is UTC and every zone is named, so
// nothing depends on the host zone.

type Conversion = {
  name: string;
  zone: string;
  wall: WallTime;
  instant: string;
  back: WallTime;
};
type OffsetRow = { zone: string; instant: string; minutes: number };

const fixture: { conversions: Conversion[]; offsets: OffsetRow[] } = JSON.parse(
  await Deno.readTextFile(
    new URL("../../../shared/tests/zone-fixtures.json", import.meta.url),
  ),
);

Deno.test("zone fixture carries AC-1, AC-2 gap and AC-2 overlap rows", () => {
  for (const prefix of ["AC-1", "AC-2 gap", "AC-2 overlap"]) {
    assert(
      fixture.conversions.some((row) => row.name.startsWith(prefix)),
      `no conversion row named ${prefix}`,
    );
  }
});

for (const row of fixture.conversions) {
  Deno.test(`zone conversion: ${row.name}`, () => {
    assertEquals(wallToInstant(row.wall, row.zone).toISOString(), row.instant);
    assertEquals(instantToWall(new Date(row.instant), row.zone), row.back);
  });
}

Deno.test("zone offsets: every settled offset, positive east of UTC", () => {
  const wrong = fixture.offsets
    .map((row) => ({
      ...row,
      got: offsetMinutes(new Date(row.instant), row.zone),
    }))
    .filter((row) => row.got !== row.minutes);
  assertEquals(fixture.offsets.length, 18);
  assertEquals(wrong, []);
});
