import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

// CAL-106 AC-6's control, Contract Block 5. The same spy as
// shared/captureSchema.jitless.test.ts, in a module graph that does NOT
// import shared/captureSchema.ts. Building a plain `z.object({})` here MUST
// reach zod's `allowsEval` probe (`new F("")`), so the count MUST be at least
// one. If it is zero, either vitest did not give this file a fresh zod (its
// probe answer is cached for the life of the module) or the spy does not see
// zod's `Function` - and then AC-6's zero means nothing.
//
// Do not import zod statically: the spy must be installed first.

const calls = { construct: 0, apply: 0 };

beforeAll(() => {
  const Original = globalThis.Function;
  vi.stubGlobal(
    "Function",
    new Proxy(Original, {
      construct(target, args, newTarget) {
        calls.construct += 1;
        return Reflect.construct(target, args, newTarget);
      },
      apply(target, thisArg, args) {
        calls.apply += 1;
        return Reflect.apply(target, thisArg, args);
      },
    }),
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("zod's eval probe under the AC-6 spy (control)", () => {
  test("a fresh zod building z.object({}) calls the Function constructor at least once", async () => {
    const { z } = await import("zod");
    z.object({});
    expect(
      calls.construct + calls.apply,
      "the spy saw no Function call from a fresh zod: AC-6's zero would mean only that the spy sees nothing",
    ).toBeGreaterThanOrEqual(1);
  });
});
