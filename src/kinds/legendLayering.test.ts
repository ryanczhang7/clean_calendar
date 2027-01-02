import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { blocksAt, parseCss, propertyValue } from "../test/css";

// On a phone the Legend is a bottom sheet inside the top bar, so it paints
// under the bottom bar whatever its own z-index. It has to stop above the bar,
// or its last row, "Manage kinds…", cannot be tapped. jsdom applies no
// stylesheet, so this reads the two files.

const read = (path: string) =>
  parseCss(readFileSync(join(import.meta.dirname, "..", path), "utf8"));

const values = (blocks: ReturnType<typeof read>, name: string, prop: string) =>
  blocksAt(blocks, name).map((b) => propertyValue(b.body, prop));

it("on a phone the legend ends where the bottom bar begins", () => {
  const bar = read("app/AppShell.module.css");
  expect(values(bar, ".bottomnav", "bottom")).toEqual(["0"]);
  expect(values(bar, ".bottomnav", "height")).toEqual([
    "var(--size-bottomnav)",
  ]);
  const legend = read("kinds/KindLegend.module.css");
  expect(values(legend, ".legend", "inset")).toEqual([
    "auto 0 var(--size-bottomnav) 0",
  ]);
});
