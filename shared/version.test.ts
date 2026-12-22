import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "./version.ts";

/** The released version: git tag `v1.0.0` without the `v` (CAL-156, settled). */
const RELEASED_VERSION = "1.0.0";

const MANIFEST_PATH = join(import.meta.dirname, "..", "package.json");

/**
 * The root manifest's `version`, read from disk rather than imported. Fails
 * the calling test when the field is missing or not a string, so nothing is
 * ever compared against `undefined`.
 */
function manifestVersion(): string {
  const parsed: unknown = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("version" in parsed)) {
    throw new Error(`package.json at ${MANIFEST_PATH} has no "version" field`);
  }
  const version: unknown = parsed.version;
  if (typeof version !== "string") {
    throw new Error(
      `package.json "version" is not a string: ${JSON.stringify(version)}`,
    );
  }
  return version;
}

describe("APP_VERSION", () => {
  it("is a plain major.minor.patch version", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("package.json declares the released version 1.0.0", () => {
    expect(manifestVersion()).toBe(RELEASED_VERSION);
  });

  it("shared/version.ts declares the released version 1.0.0", () => {
    expect(APP_VERSION).toBe(RELEASED_VERSION);
  });

  it("shared/version.ts and package.json declare the same version", () => {
    const fromManifest = manifestVersion();
    expect(
      APP_VERSION,
      `shared/version.ts APP_VERSION is "${APP_VERSION}" but package.json version is "${fromManifest}"`,
    ).toBe(fromManifest);
  });
});
