import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blocksAt,
  type CssBlock,
  declaredAt,
  parseCss,
  propertyValue,
} from "../test/css";

// CAL-184 AC-4: the event sheet and the bottom bar take their z-index from
// tokens.md's Z-order, the sheet above the bar. That they then paint in that
// order is e2e/sheet-layering.spec.ts's to show; jsdom applies no stylesheet.

const read = (path: string) =>
  parseCss(readFileSync(join(import.meta.dirname, "..", path), "utf8"));

/** Every z-index `blocks` declare, in order. */
const zIndexes = (blocks: CssBlock[]) =>
  blocks
    .map((b) => propertyValue(b.body, "z-index"))
    .filter((value) => value !== null);

/** Whether a rule styles the `.sheet` element itself, in any selector of its list. */
const stylesSheet = (block: CssBlock) =>
  block.prelude
    .split(",")
    .some((selector) => /\.sheet(?![\w-])[^\s>+~]*$/.test(selector));

describe("CAL-184 AC-4: the event sheet is layered above the bottom bar", () => {
  it("the sheet's z-index outside any media query is var(--z-sheet)", () => {
    const sheet = blocksAt(read("events/EventSheet.module.css"), ".sheet");
    expect(zIndexes(sheet)).toEqual(["var(--z-sheet)"]);
  });

  it("no media query gives the sheet another z-index", () => {
    const inMedia = read("events/EventSheet.module.css")
      .filter((b) => b.prelude.startsWith("@media"))
      .map((media) => media.children.filter(stylesSheet))
      .filter((rules) => rules.length > 0);
    expect(
      inMedia.length,
      "@media blocks that style .sheet",
    ).toBeGreaterThanOrEqual(2);
    expect(zIndexes(inMedia.flat())).toEqual([]);
  });

  it("the bottom bar's z-index is var(--z-topbar)", () => {
    const bar = blocksAt(read("app/AppShell.module.css"), ".bottomnav");
    expect(zIndexes(bar)).toEqual(["var(--z-topbar)"]);
  });

  it("--z-sheet is a larger whole number than --z-topbar", () => {
    const root = declaredAt(read("styles/tokens.css"), ":root");
    const sheet = root?.get("--z-sheet");
    const topbar = root?.get("--z-topbar");
    expect(sheet, "--z-sheet").toMatch(/^[0-9]+$/);
    expect(topbar, "--z-topbar").toMatch(/^[0-9]+$/);
    expect(Number(sheet)).toBeGreaterThan(Number(topbar));
  });
});
