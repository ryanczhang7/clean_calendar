import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

// CAL-106 AC-6, Contract Block 5. Under the production policy
// (`script-src 'self'`, no 'unsafe-eval') every `new Function(...)` is refused
// and reported as a Content-Security-Policy violation, even when the caller
// catches the throw. zod 4 makes two such calls unless told not to: the
// `allowsEval` probe the first time a `z.object` is built, and the generated
// fast-path parser on the first parse. `shared/captureSchema.ts` is the only
// client module that imports zod, so if IT switches zod to jitless before its
// own first schema, the app never calls the Function constructor.
//
// This file must not import zod or ./captureSchema.ts statically: the spy has
// to be in place before zod's module body and the schemas' constructors run.
// Vitest gives this file a module graph of its own, so zod is evaluated fresh
// by the dynamic import below. Whether that isolation (and this spy) holds is
// what shared/zodEvalProbe.control.test.ts shows: the same spy, without this
// module, MUST count at least one call.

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

const RESPONSE = {
  proposal: {
    title: "Dentist check-up",
    startsAt: "2026-11-03T09:30:00+00:00",
    endsAt: "2026-11-03T10:00:00+00:00",
    allDay: false,
    location: "12 High Street",
    kindName: "Doctor",
  },
  confidence: { title: 0.95, startsAt: 0.9, endsAt: 0.6 },
  missing: ["kind"],
  jobId: "3f1c9a52-6b7e-4d2a-9c11-0a5b2e7d8f40",
};

describe("shared/captureSchema.ts under a policy without 'unsafe-eval' (AC-6)", () => {
  test("importing the capture schema and parsing a valid response never calls the Function constructor", async () => {
    const { captureResponseSchema } = await import("./captureSchema.ts");
    const parsed = captureResponseSchema.safeParse(RESPONSE);

    expect(parsed.success, "the valid response parses").toBe(true);
    expect(
      calls,
      "zod called the Function constructor (the allowsEval probe or the JIT parser): a CSP violation on every page load",
    ).toEqual({ construct: 0, apply: 0 });
  });

  test("the spy sees a Function constructor call made through the global (instrument check)", () => {
    const before = calls.construct;
    new Function("");
    expect(calls.construct).toBe(before + 1);
  });
});
