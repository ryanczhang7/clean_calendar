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
// specifier.
//
// Passes on arrival once RED has switched the imports, so it is earned by the
// story's DV-2: mutate.sh points e2e/boot.spec.ts back at @playwright/test and
// this file must fail naming it.

const REPO = join(import.meta.dirname, "..", "..");
const PLAYWRIGHT = "@playwright/test";
/** The one file that may take values from @playwright/test: it builds `test`. */
const FIXTURE = "e2e/fixtures/csp.ts";

/**
 * Every import declaration in `text` that takes a value (not only types) from
 * @playwright/test, and every export declaration that re-exports a value from
 * it (CAL-107 R-2: a helper re-exporting `test` would let a spec escape the
 * fixture), as `path: <the declaration, on one line>`. Empty for the fixture
 * itself.
 */
function valueImportsFromPlaywright(path: string, text: string): string[] {
  if (path === FIXTURE) return [];
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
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
// quarter of its timeout. The parse of ~14 files is milliseconds. No hooks in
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

  test(
    "no tracked file under e2e/ other than the CSP fixture imports a value from @playwright/test (AC-7)",
    async () => {
      const files = (await e2eFiles()).filter((p) => p.endsWith(".ts"));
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
});
