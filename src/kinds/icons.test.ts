import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ICON_KEYS,
  ICONS,
  type IconDef,
  type IconKey,
  type IconNode,
  type IconTag,
  isIconKey,
} from "./icons";

// CAL-144 AC-1, AC-4, AC-5; Contract Blocks 1, 3 and 4 (pinned by RED,
// 2026-12-16). AC-1 is settled by the design page: the forty keys, their
// plain names and their upstream names are read out of the table in
// docs/wiki/design/kind-icons.md at test time, never retyped here. AC-4 and
// AC-5 are mechanical. That the path data and the licence text are the
// pinned release's, byte for byte, is DV-2 (GATES), not this file.

const REPO = join(import.meta.dirname, "..", "..");
const DESIGN = "docs/wiki/design/kind-icons.md";
const LICENCES = "public/third-party-licences.txt";
const MODULE = "src/kinds/icons.ts";

/** Contract Block 4: the release the orchestrator pinned before RED. */
const PINNED_VERSION = "1.93.0";
const PINNED_INTEGRITY =
  "sha512-8DDSwY2UG8jX19WMYLoLbpKphvJiRDcTua4E6S/vk6/HeMh6HupR49I5+UwYzIHvzS54Uoj+m719+O3cwzv09w==";

function read(path: string): string {
  return readFileSync(join(REPO, path), "utf8");
}

interface Row {
  key: string;
  name: string;
  lucide: string;
}

/** The triples of `## The icons (40)`, in table order (Contract Block 1). */
function designTable(): Row[] {
  const text = read(DESIGN);
  const start = text.indexOf("## The icons (40)");
  const end = text.indexOf("## Defaults for the eleven seeded kinds");
  if (start < 0 || end < start) {
    throw new Error(`${DESIGN}: the icons table's headings were not found`);
  }
  const rows: Row[] = [];
  for (const m of text
    .slice(start, end)
    .matchAll(/`([a-z0-9-]+)` — ([^—·|]+?) — `([a-z0-9-]+)`/g)) {
    rows.push({ key: m[1] ?? "", name: m[2] ?? "", lucide: m[3] ?? "" });
  }
  return rows;
}

// Type-level pins (Contract Block 1). Each line is a compile error, caught by
// the typecheck gate, when the export has another shape.
/** IconTag is exactly these seven: a missing or an extra member fails. */
const TAGS = {
  path: true,
  circle: true,
  rect: true,
  line: true,
  polyline: true,
  polygon: true,
  ellipse: true,
} satisfies Record<IconTag, true>;
/** IconKey is a union of literals, not `string` (ICON_KEYS is `as const`). */
const KEY_IS_LITERAL: string extends IconKey ? false : true = true;

/** Block 1: the geometry attributes a node may carry, and nothing else. */
const GEOMETRY = new Set([
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "width",
  "height",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
]);

describe("the icon keys are the design table's (AC-1)", () => {
  it("parses forty distinct rows from the design page, plane first and wrench last", () => {
    const rows = designTable();
    expect(rows).toHaveLength(40);
    expect(rows[0]?.key).toBe("plane");
    expect(rows[39]?.key).toBe("wrench");
    expect(new Set(rows.map((r) => r.key)).size).toBe(40);
    expect(new Set(rows.map((r) => r.name)).size).toBe(40);
    expect(new Set(rows.map((r) => r.lucide)).size).toBe(40);
  });

  it("lists exactly the design table's keys, in the table's order", () => {
    expect([...ICON_KEYS]).toEqual(designTable().map((r) => r.key));
  });

  it("gives each key the design table's plain name and upstream name", () => {
    const actual = designTable().map((r) => {
      const def: IconDef | undefined = Object.hasOwn(ICONS, r.key)
        ? ICONS[r.key as IconKey]
        : undefined;
      return { key: r.key, name: def?.name, lucide: def?.lucide };
    });
    expect(actual).toEqual(
      designTable().map((r) => ({
        key: r.key,
        name: r.name,
        lucide: r.lucide,
      })),
    );
  });

  it("holds an icon for every key and for nothing else", () => {
    expect(Object.keys(ICONS).sort()).toEqual([...ICON_KEYS].sort());
  });

  it("recognises every key of the set as an icon key", () => {
    // Compiles only while isIconKey is a type guard (`value is IconKey`).
    const narrow = (v: unknown): IconKey | null => (isIconKey(v) ? v : null);
    expect(narrow("plane")).toBe("plane");
    expect(ICON_KEYS.filter((k) => !isIconKey(k))).toEqual([]);
    expect(isIconKey("plane")).toBe(true);
    expect(KEY_IS_LITERAL).toBe(true);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["the empty string", ""],
    ["a number", 42],
    ["a key in the wrong case", "Plane"],
    ["the upstream name home", "home"],
    ["the upstream name bed-double", "bed-double"],
    ["constructor", "constructor"],
    ["toString", "toString"],
    ["__proto__", "__proto__"],
    ["hasOwnProperty", "hasOwnProperty"],
  ])("does not take %s for an icon key", (_label, value) => {
    expect(isIconKey(value)).toBe(false);
  });
});

describe("an icon's nodes carry geometry and nothing else (Block 1)", () => {
  it("draws every icon with at least one node of a known tag, whose attributes are non-empty geometry", () => {
    const violations: string[] = [];
    for (const key of ICON_KEYS) {
      const nodes: readonly IconNode[] = ICONS[key].nodes;
      if (nodes.length === 0) violations.push(`${key}: no nodes`);
      nodes.forEach(([tag, attrs], i) => {
        if (!Object.hasOwn(TAGS, tag)) {
          violations.push(`${key}[${i}]: tag ${String(tag)}`);
        }
        const names = Object.keys(attrs);
        if (names.length === 0) violations.push(`${key}[${i}]: no attributes`);
        for (const name of names) {
          const value: unknown = attrs[name];
          if (!GEOMETRY.has(name)) {
            violations.push(`${key}[${i}]: attribute ${name}`);
          }
          if (typeof value !== "string" || value.length === 0) {
            violations.push(`${key}[${i}]: ${name}=${JSON.stringify(value)}`);
          }
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("imports nothing, so the data module loads on its own", () => {
    const source = read(MODULE);
    const importing = source
      .split("\n")
      .filter(
        (line) =>
          /^\s*import[\s{*"']/.test(line) ||
          /^\s*export\b.*\bfrom\s*["']/.test(line),
      );
    expect(importing).toEqual([]);
    expect(source).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
  });
});

interface Comparison {
  /** How many pairs were compared: n(n-1)/2. */
  compared: number;
  /** Every pair of keys whose whole node lists are equal. */
  same: [string, string][];
}

/**
 * AC-4: two icons have "the same path data" when their whole node lists are
 * equal as JSON (Contract Block 1). Local to the test, and proved to fail
 * below on fixtures before it is trusted over the set.
 */
function samePathData(
  defs: Readonly<Record<string, Pick<IconDef, "nodes">>>,
): Comparison {
  const keys = Object.keys(defs);
  const json = keys.map((k) => JSON.stringify(defs[k]?.nodes));
  const same: [string, string][] = [];
  let compared = 0;
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      compared += 1;
      if (json[i] === json[j]) same.push([keys[i] ?? "", keys[j] ?? ""]);
    }
  }
  return { compared, same };
}

describe("no two icons share their path data (AC-4)", () => {
  const a: IconNode[] = [
    ["path", { d: "M12 2v20" }],
    ["circle", { cx: "12", cy: "12", r: "4" }],
  ];

  it("control: the comparison reports two icons whose node lists are equal", () => {
    const b: IconNode[] = [
      ["path", { d: "M12 2v20" }],
      ["circle", { cx: "12", cy: "12", r: "4" }],
    ];
    expect(samePathData({ first: { nodes: a }, second: { nodes: b } })).toEqual(
      { compared: 1, same: [["first", "second"]] },
    );
  });

  it("control: the comparison reports nothing for two icons one character apart", () => {
    const b: IconNode[] = [
      ["path", { d: "M12 2v21" }],
      ["circle", { cx: "12", cy: "12", r: "4" }],
    ];
    expect(samePathData({ first: { nodes: a }, second: { nodes: b } })).toEqual(
      { compared: 1, same: [] },
    );
  });

  it("finds no pair among the forty with the same path data", () => {
    expect(samePathData(ICONS)).toEqual({ compared: 780, same: [] });
  });
});

/** Whitespace runs collapsed, so line wrapping cannot decide a comparison. */
function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const SOURCE_LINE =
  /^Source: lucide-static@(\d+\.\d+\.\d+) \(npm registry\), integrity (sha512-[A-Za-z0-9+/]+={0,2})$/;

const ISC_GRANT =
  "Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.";
const ISC_DISCLAIMER =
  'THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.';

interface Licences {
  lines: string[];
  /** Index of the one `Source:` line. */
  source: number;
  /** Everything after the `Source:` line: the copied LICENSE (Block 3, item 4). */
  licence: string;
}

function licences(): Licences {
  const lines = read(LICENCES).split("\n");
  const source = lines.findIndex((l) => SOURCE_LINE.test(l));
  return {
    lines,
    source,
    licence: source < 0 ? "" : lines.slice(source + 1).join("\n"),
  };
}

/** The licence's paragraphs, each with its whitespace collapsed. */
function paragraphs(text: string): string[] {
  return text
    .split(/\n[ \t]*\n/)
    .map(collapse)
    .filter((p) => p.length > 0);
}

describe("the licence travels with the icons (AC-5)", () => {
  it("is plain text with LF line endings", () => {
    expect(read(LICENCES)).not.toContain("\r");
  });

  it("opens with its heading, then a Lucide icons section saying what was taken from where", () => {
    const { lines, source } = licences();
    expect(lines[0]).toBe("Third-party licences");
    const section = lines.indexOf("Lucide icons");
    expect(section).toBeGreaterThan(0);
    expect(source).toBeGreaterThan(section);
    expect(collapse(lines.slice(section + 1, source).join("\n"))).toContain(
      "src/kinds/icons.ts",
    );
  });

  it("names the pinned release and its integrity on exactly one Source line", () => {
    const { lines } = licences();
    expect(lines.filter((l) => l.startsWith("Source:"))).toEqual([
      `Source: lucide-static@${PINNED_VERSION} (npm registry), integrity ${PINNED_INTEGRITY}`,
    ]);
    expect(lines.filter((l) => SOURCE_LINE.test(l))).toHaveLength(1);
  });

  it("holds the ISC permission grant in full, after the Source line", () => {
    expect(collapse(licences().licence)).toContain(ISC_GRANT);
  });

  it("holds the ISC warranty disclaimer in full, after the Source line", () => {
    expect(collapse(licences().licence)).toContain(ISC_DISCLAIMER);
  });

  it("carries a copyright line naming Lucide, and mentions Feather, in the copied licence", () => {
    const parts = paragraphs(licences().licence);
    expect(parts.filter((p) => /copyright \(c\).*lucide/i.test(p))).not.toEqual(
      [],
    );
    expect(parts.filter((p) => /feather/i.test(p))).not.toEqual([]);
  });

  it("points at the licence file from the icon module's header, at the same release", () => {
    const text = read(MODULE);
    const end = text.indexOf("*/");
    expect(end).toBeGreaterThan(0);
    const header = text.slice(0, end + 2);
    expect(header.trimStart().startsWith("/*")).toBe(true);
    expect(header).toMatch(/\bLucide\b/);
    expect(header).toMatch(/\bISC\b/);
    expect(header).toContain(LICENCES);
    const versions = [
      ...collapse(header).matchAll(/lucide-static@(\d+\.\d+\.\d+)/g),
    ].map((m) => m[1]);
    const fileVersion = SOURCE_LINE.exec(
      licences().lines[licences().source] ?? "",
    )?.[1];
    expect(fileVersion).toBe(PINNED_VERSION);
    expect(versions).not.toEqual([]);
    expect(versions.filter((v) => v !== fileVersion)).toEqual([]);
  });
});
