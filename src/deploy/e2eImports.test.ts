// @vitest-environment node
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// CAL-107 AC-7, Contract Block 6. Every browser spec takes `test` from the CSP
// fixture (e2e/fixtures/csp.ts), directly or through e2e/fixtures/session.ts,
// so every one is judged for policy violations. A spec that imports a VALUE
// from @playwright/test (its own `test`, `expect`, ...) would escape that.
//
// The files are listed by the harness (`classify.sh --list test e2e`: tracked
// and not-yet-committed alike, the answer the phase lock uses), and each is
// PARSED with the TypeScript compiler, not matched with a regex: imports span
// lines (e2e/smoke.spec.ts) and `type` can sit on the declaration or on each
// specifier. CAL-110: every script Playwright could run is read (.ts .tsx .mts
// .cts .js .jsx .mjs .cjs, see SCRIPT_KINDS), each parsed in the script kind of
// its extension; before, only `.ts` was read, so a `.js` spec escaped.
// CAL-111: a `require("@playwright/test")` call anywhere in the file, and a
// non-type `import x = require(...)` of it, are rejected too; before, only
// `import` and `export ... from` declarations were read, so a `.cjs` spec
// taking `test` through require escaped.
//
// Passes on arrival once RED has switched the imports, so it is earned by the
// story's DV-2: mutate.sh points e2e/boot.spec.ts back at @playwright/test and
// this file must fail naming it.

const REPO = join(import.meta.dirname, "..", "..");
const PLAYWRIGHT = "@playwright/test";
/** The one file that may take values from @playwright/test: it builds `test`. */
const FIXTURE = "e2e/fixtures/csp.ts";

/**
 * CAL-110. The script kind the parser is given, per extension: the eight of
 * Playwright's default testMatch, `**\/*.@(spec|test).?(c|m)[jt]s?(x)`, which
 * applies because playwright.config.ts sets no testMatch. The kind matters:
 * read as plain TS, a backtick in JSX text opens a template literal that
 * swallows a later import; read as TSX or JS, a `<number>x` type assertion
 * does the same.
 */
const SCRIPT_KINDS: ReadonlyArray<readonly [string, ts.ScriptKind]> = [
  [".mts", ts.ScriptKind.TS],
  [".cts", ts.ScriptKind.TS],
  [".ts", ts.ScriptKind.TS],
  [".tsx", ts.ScriptKind.TSX],
  [".mjs", ts.ScriptKind.JS],
  [".cjs", ts.ScriptKind.JS],
  [".js", ts.ScriptKind.JS],
  [".jsx", ts.ScriptKind.JSX],
];

/**
 * Whether the guard parses `path`: a case-sensitive suffix test over the eight
 * extensions. It does not look for `.spec.` or `.test.`: a helper's re-export
 * is an escape route too (CAL-107 R-2). Anything else the listing returns, the
 * functions.env fixture among them, is never opened.
 */
function isScript(path: string): boolean {
  return SCRIPT_KINDS.some(([ext]) => path.endsWith(ext));
}

/** The kind for `path`'s extension; plain TS for anything else, as before. */
function scriptKind(path: string): ts.ScriptKind {
  return (
    SCRIPT_KINDS.find(([ext]) => path.endsWith(ext))?.[1] ?? ts.ScriptKind.TS
  );
}

/**
 * Every import declaration in `text` that takes a value (not only types) from
 * @playwright/test, and every export declaration that re-exports a value from
 * it (CAL-107 R-2: a helper re-exporting `test` would let a spec escape the
 * fixture), as `path: <the declaration, on one line>`. CAL-111: also every
 * `require("@playwright/test")` call, at any depth (`path: <the call>`), and
 * every non-type `import x = require("@playwright/test")`, exported or not
 * (`path: <the declaration>`). Empty for the fixture itself.
 */
function valueImportsFromPlaywright(path: string, text: string): string[] {
  if (path === FIXTURE) return [];
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path),
  );
  const found: string[] = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const from = statement.moduleSpecifier;
      if (from === undefined || !ts.isStringLiteral(from)) continue;
      if (from.text !== PLAYWRIGHT) continue;
      const names = statement.exportClause;
      const typeOnly =
        statement.isTypeOnly ||
        (names !== undefined &&
          ts.isNamedExports(names) &&
          names.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) {
        found.push(
          `${path}: ${statement.getText(source).replace(/\s+/g, " ")}`,
        );
      }
      continue;
    }
    if (!ts.isImportDeclaration(statement)) continue;
    const from = statement.moduleSpecifier;
    if (!ts.isStringLiteral(from) || from.text !== PLAYWRIGHT) continue;
    const clause = statement.importClause;
    const typeOnly =
      clause !== undefined &&
      (clause.isTypeOnly ||
        (clause.name === undefined &&
          clause.namedBindings !== undefined &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.every((e) => e.isTypeOnly)));
    if (!typeOnly) {
      found.push(`${path}: ${statement.getText(source).replace(/\s+/g, " ")}`);
    }
  }
  // CAL-111: a `require("@playwright/test")` call anywhere in the file, and a
  // non-type `import x = require("@playwright/test")` (exported or not). The
  // walk reads the parsed tree, never the text, so a comment or a string that
  // mentions the call holds none; it visits every node, so a require inside a
  // function, a callback or an expression is reached.
  const isPlaywright = (node: ts.Node | undefined): boolean =>
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    node.text === PLAYWRIGHT;
  const visit = (node: ts.Node): void => {
    const isRequire =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      isPlaywright(node.arguments[0]);
    const isImportEquals =
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isPlaywright(node.moduleReference.expression);
    if (isRequire || isImportEquals) {
      found.push(`${path}: ${node.getText(source).replace(/\s+/g, " ")}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const run = promisify(execFile);

/** The test-classified files under e2e/, from the harness. */
async function e2eFiles(): Promise<string[]> {
  const { stdout } = await run(
    "bash",
    ["scripts/classify.sh", "--list", "test", "e2e"],
    { cwd: REPO, encoding: "utf8" },
  );
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

// Budget. Measured LOCALLY on the Windows/Git Bash dev host at CAL-107 RED
// (2026-12-01): `classify.sh --list test e2e` took 1.4 s from a shell. Not
// measured on CI. 30 s is about 20x that, so the test stays well under a
// quarter of its timeout. The parse of the ~13 scripts is milliseconds. No hooks in
// this file, so no hook budget is needed.
const LIST_BUDGET_MS = 30_000;

describe("only the CSP fixture takes values from @playwright/test (AC-7)", () => {
  test("rejects a spec that imports expect, a type and test from @playwright/test in one declaration (AC-7 control)", () => {
    const found = valueImportsFromPlaywright(
      "e2e/new.spec.ts",
      'import { expect, type Page, test } from "@playwright/test";\n',
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("e2e/new.spec.ts");
  });

  test("accepts a declaration-level type-only import from @playwright/test (AC-7 control)", () => {
    expect(
      valueImportsFromPlaywright(
        "e2e/new.spec.ts",
        'import type { Page } from "@playwright/test";\n',
      ),
    ).toEqual([]);
  });

  test("accepts an import whose every specifier is marked type, and rejects default, namespace and bare imports", () => {
    expect(
      valueImportsFromPlaywright(
        "e2e/a.spec.ts",
        'import { type Locator, type Page } from "@playwright/test";\n',
      ),
    ).toEqual([]);
    for (const line of [
      'import pw from "@playwright/test";',
      'import * as pw from "@playwright/test";',
      'import "@playwright/test";',
      'import {\n  expect,\n  test,\n} from "@playwright/test";',
    ]) {
      expect(
        valueImportsFromPlaywright("e2e/a.spec.ts", `${line}\n`),
        line,
      ).toHaveLength(1);
    }
  });

  test("rejects a value re-export from @playwright/test, named or star (AC-7 control, R-2)", () => {
    for (const line of [
      'export { test, expect } from "@playwright/test";',
      'export * from "@playwright/test";',
      'export * as pw from "@playwright/test";',
      'export { type Page, test } from "@playwright/test";',
      'export {\n  expect,\n  test,\n} from "@playwright/test";',
    ]) {
      const found = valueImportsFromPlaywright("e2e/helpers.ts", `${line}\n`);
      expect(found, line).toHaveLength(1);
      expect(found[0], line).toContain("e2e/helpers.ts");
    }
  });

  test("accepts a type-only re-export from @playwright/test, and re-exports from any other module (AC-7 control, R-2)", () => {
    for (const line of [
      'export type { Page } from "@playwright/test";',
      'export { type Locator, type Page } from "@playwright/test";',
      'export { test, expect } from "./fixtures/csp.ts";',
      'export * from "./fixtures/session.ts";',
      "export { local as other };",
    ]) {
      expect(
        valueImportsFromPlaywright(
          "e2e/helpers.ts",
          `const local = 1;\n${line}\n`,
        ),
        line,
      ).toEqual([]);
    }
  });

  test("ignores imports from other modules, and exempts only e2e/fixtures/csp.ts", () => {
    expect(
      valueImportsFromPlaywright(
        "e2e/a.spec.ts",
        'import { expect, test } from "./fixtures/csp.ts";\n',
      ),
    ).toEqual([]);
    const fixtureLine =
      'import { type BrowserContext, test as base, expect } from "@playwright/test";\n';
    expect(valueImportsFromPlaywright(FIXTURE, fixtureLine)).toEqual([]);
    expect(
      valueImportsFromPlaywright("e2e/fixtures/session.ts", fixtureLine),
    ).toHaveLength(1);
  });

  test("selects every script Playwright could run (.ts .tsx .mts .cts .js .jsx .mjs .cjs) and nothing else, never the functions.env fixture (CAL-110 AC-1)", () => {
    const listed = [
      "e2e/a.spec.ts",
      "e2e/b.spec.js",
      "e2e/c.spec.mts",
      "e2e/d.spec.tsx",
      "e2e/fixtures/functions.env",
      "e2e/README.md",
    ];
    expect(listed.filter(isScript)).toEqual([
      "e2e/a.spec.ts",
      "e2e/b.spec.js",
      "e2e/c.spec.mts",
      "e2e/d.spec.tsx",
    ]);
  });

  test("selects one path for each of the eight extensions, and rejects an upper-case .TS and other near-misses (CAL-110 AC-1, R-1)", () => {
    const listed = [
      "e2e/a.spec.ts",
      "e2e/b.spec.tsx",
      "e2e/c.spec.mts",
      "e2e/d.spec.cts",
      "e2e/e.spec.js",
      "e2e/f.spec.jsx",
      "e2e/g.spec.mjs",
      "e2e/h.spec.cjs",
      "e2e/x.TS",
      "e2e/x.json",
      "e2e/x.spec.ts.snap",
    ];
    expect(listed.filter(isScript)).toEqual([
      "e2e/a.spec.ts",
      "e2e/b.spec.tsx",
      "e2e/c.spec.mts",
      "e2e/d.spec.cts",
      "e2e/e.spec.js",
      "e2e/f.spec.jsx",
      "e2e/g.spec.mjs",
      "e2e/h.spec.cjs",
    ]);
  });

  test("rejects a .js, .mts or .tsx spec that takes test from @playwright/test, parsing each in the script kind of its extension (CAL-110 AC-2)", () => {
    const importLine = 'import { test } from "@playwright/test";\n';
    for (const [path, text] of [
      ["e2e/k.spec.js", importLine],
      ["e2e/k.spec.mts", importLine],
      // K-1: read as plain TS, the backtick in the JSX text opens a template
      // literal that swallows the import on the next line.
      ["e2e/k.spec.tsx", `const label = <p>\`</p>;\n${importLine}`],
      // K-2: read as TSX or JS, the type assertion swallows the import.
      ["e2e/k.spec.mts", `const n = <number>(1 as unknown);\n${importLine}`],
      // R-1: the same K-2 line under .cts, which must be read as TS too.
      ["e2e/k.spec.cts", `const n = <number>(1 as unknown);\n${importLine}`],
    ] as const) {
      const found = valueImportsFromPlaywright(path, text);
      expect(found, `${path}: ${text}`).toHaveLength(1);
      expect(found[0], `${path}: ${text}`).toContain(path);
    }
  });

  test(
    "no tracked file under e2e/ other than the CSP fixture imports a value from @playwright/test (AC-7)",
    async () => {
      const files = (await e2eFiles()).filter(isScript);
      // An empty or wrong listing must not pass: these are known to exist.
      expect(files).toContain("e2e/boot.spec.ts");
      expect(files).toContain(FIXTURE);
      const offenders = files.flatMap((p) =>
        valueImportsFromPlaywright(p, readFileSync(join(REPO, p), "utf8")),
      );
      expect(
        offenders,
        "these files take a value from @playwright/test; take `test` and `expect` from e2e/fixtures/csp.ts (or session.ts) instead",
      ).toEqual([]);
    },
    LIST_BUDGET_MS,
  );

  test("rejects a require of @playwright/test anywhere in the file, in every shape and under .cjs .cts .js and .ts, with one finding naming the path (CAL-111 AC-1)", () => {
    // [path, text, the one finding expected]
    const rows: ReadonlyArray<readonly [string, string, string]> = [
      [
        "e2e/k.spec.cjs",
        'const { test } = require("@playwright/test");',
        'e2e/k.spec.cjs: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.cjs",
        'const pw = require("@playwright/test");',
        'e2e/k.spec.cjs: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.cjs",
        'require("@playwright/test");',
        'e2e/k.spec.cjs: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.cjs",
        'const test = require("@playwright/test").test;',
        'e2e/k.spec.cjs: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.cjs",
        "const pw = require(`@playwright/test`);",
        "e2e/k.spec.cjs: require(`@playwright/test`)",
      ],
      [
        "e2e/k.spec.cjs",
        'function load() { return require("@playwright/test"); }',
        'e2e/k.spec.cjs: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.cts",
        'const { test } = require("@playwright/test");',
        'e2e/k.spec.cts: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.js",
        'const { test } = require("@playwright/test");',
        'e2e/k.spec.js: require("@playwright/test")',
      ],
      [
        "e2e/k.spec.ts",
        'const { test } = require("@playwright/test");',
        'e2e/k.spec.ts: require("@playwright/test")',
      ],
    ];
    expect(
      rows.map(([path, text]) => [
        path,
        text,
        valueImportsFromPlaywright(path, `${text}\n`),
      ]),
    ).toEqual(rows.map(([path, text, finding]) => [path, text, [finding]]));
  });

  test("rejects import = require and export import = require of @playwright/test under .cts, and accepts import type = require (CAL-111 AC-2)", () => {
    // [text, the findings expected under e2e/k.spec.cts]
    const rows: ReadonlyArray<readonly [string, readonly string[]]> = [
      [
        'import pw = require("@playwright/test");',
        ['e2e/k.spec.cts: import pw = require("@playwright/test");'],
      ],
      [
        'export import pw = require("@playwright/test");',
        ['e2e/k.spec.cts: export import pw = require("@playwright/test");'],
      ],
      ['import type pw = require("@playwright/test");', []],
    ];
    expect(
      rows.map(([text]) => [
        text,
        valueImportsFromPlaywright("e2e/k.spec.cts", `${text}\n`),
      ]),
    ).toEqual(rows.map(([text, findings]) => [text, findings]));
  });

  test("accepts a require of another module, require text in a comment or a string, a type-level import(), and a require in the CSP fixture (CAL-111 AC-3)", () => {
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["e2e/k.spec.cjs", 'const { test } = require("./fixtures/csp.ts");'],
      ["e2e/k.spec.cjs", 'const fs = require("node:fs");'],
      ["e2e/k.spec.cjs", '// const { test } = require("@playwright/test");'],
      [
        "e2e/k.spec.cjs",
        "const hint = 'use require(\"@playwright/test\") only in the fixture';",
      ],
      ["e2e/k.spec.cts", 'type P = typeof import("@playwright/test");'],
      [
        "e2e/k.spec.cjs",
        '/** @type {import("@playwright/test").Page} */\nlet page;',
      ],
      [FIXTURE, 'const { test: base } = require("@playwright/test");'],
    ];
    expect(
      rows.map(([path, text]) => [
        path,
        text,
        valueImportsFromPlaywright(path, `${text}\n`),
      ]),
    ).toEqual(rows.map(([path, text]) => [path, text, []]));
  });

  test("accepts a call to any function other than the bare name require with the @playwright/test string, load(...) and require.resolve(...) (CAL-111 R-1)", () => {
    // Block 2, condition 2: the callee must be the bare identifier `require`.
    // Beyond the criteria; added by R-1 so that loosening that check fails.
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["e2e/k.spec.cjs", 'load("@playwright/test");'],
      ["e2e/k.spec.cjs", 'require.resolve("@playwright/test");'],
    ];
    expect(
      rows.map(([path, text]) => [
        path,
        text,
        valueImportsFromPlaywright(path, `${text}\n`),
      ]),
    ).toEqual(rows.map(([path, text]) => [path, text, []]));
  });

  test.each([
    "e2e/k.spec.jsx",
    "e2e/k.spec.js",
    "e2e/k.spec.mjs",
    "e2e/k.spec.cjs",
  ])(
    "rejects the K-1 text under %s, which only a JavaScript script kind parses as an import (CAL-111 AC-5)",
    (path) => {
      const found = valueImportsFromPlaywright(
        path,
        'const label = <p>`</p>;\nimport { test } from "@playwright/test";\n',
      );
      expect(found).toHaveLength(1);
      expect(found[0]).toContain(path);
    },
  );

  test("rejects a default import of @playwright/test beside type-only named specifiers, and accepts the same specifiers with no default name (CAL-112 AC-1)", () => {
    // [text, the findings expected under e2e/k.spec.ts]
    const rows: ReadonlyArray<readonly [string, readonly string[]]> = [
      [
        'import test, { type Page } from "@playwright/test";',
        ['e2e/k.spec.ts: import test, { type Page } from "@playwright/test";'],
      ],
      [
        'import pw, { type Locator, type Page } from "@playwright/test";',
        [
          'e2e/k.spec.ts: import pw, { type Locator, type Page } from "@playwright/test";',
        ],
      ],
      ['import { type Locator, type Page } from "@playwright/test";', []],
    ];
    expect(
      rows.map(([text]) => [
        text,
        valueImportsFromPlaywright("e2e/k.spec.ts", `${text}\n`),
      ]),
    ).toEqual(rows.map(([text, findings]) => [text, findings]));
  });
});
