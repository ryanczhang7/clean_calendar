import { createClient } from "@supabase/supabase-js";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaptureResponse } from "../../shared/captureSchema";
import type { Database } from "../data/database.types";
import { installServer, server, TEST_ORIGIN } from "../test/msw";
import * as captureClientModule from "./captureClient";
import { type CaptureInput, proposeEvent } from "./captureClient";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-020 Contract, Block 1 (AC-2, AC-3, AC-4). `proposeEvent` drives the
// REAL supabase-js 2.117 functions client - the mocked `../lib/supabase` is a
// real client aimed at TEST_ORIGIN (src/test/supabase-mock.ts) - and MSW
// answers `POST http://supabase.test/functions/v1/capture` at the HTTP
// boundary. Measured in RED (2026-10-26, local, functions-js 2.117.3):
//   * invoke("capture", { body }) sends POST /functions/v1/capture with
//     content-type application/json, the JSON body, `apikey` and an
//     `authorization: Bearer ...` header, and no query string;
//   * a non-2xx reply comes back as { data: null, error: FunctionsHttpError }
//     whose `context` is the Response (its JSON body still readable);
//   * a reply carrying `x-relay-error: true` is a FunctionsRelayError, also
//     with the Response as `context`;
//   * a rejected fetch is a FunctionsFetchError;
//   * a 2xx reply is parsed by content type: JSON -> object, else text.
// MECHANICAL: every outcome below is pinned with toStrictEqual.

installServer();

const FN = `${TEST_ORIGIN}/functions/v1/capture`;
const JOB_ID = "0b6c2a7e-3f4d-4c1a-9e2b-7d8f9a0b1c2d";

const RESPONSE: CaptureResponse = {
  proposal: {
    title: "Dinner at Lupa",
    startsAt: "2026-11-03T19:30:00+01:00",
    endsAt: null,
    allDay: false,
    location: "Lupa, Via Roma 1",
    kindName: "Dining",
  },
  confidence: { title: 0.9, startsAt: 0.8 },
  missing: ["endsAt"],
  jobId: JOB_ID,
};

type Seen = {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
};

/** Answer the function with `respond`, recording every request. */
function onCapture(respond: () => Response, origin = TEST_ORIGIN): Seen[] {
  const seen: Seen[] = [];
  server.use(
    http.all(`${origin}/functions/v1/capture`, async ({ request }) => {
      seen.push({
        method: request.method,
        url: new URL(request.url),
        headers: request.headers,
        body: await request.text(),
      });
      return respond();
    }),
  );
  return seen;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("what is sent (Block 1)", () => {
  it("text is POSTed to /functions/v1/capture as the JSON body {text}, exactly", async () => {
    const seen = onCapture(() => HttpResponse.json(RESPONSE));
    await proposeEvent({ text: "Table for two, 3 Nov 19:30" });
    expect(seen).toHaveLength(1);
    const [req] = seen;
    expect(req?.method).toBe("POST");
    expect(req?.url.href).toBe(FN);
    expect(req?.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(req?.body ?? "")).toStrictEqual({
      text: "Table for two, 3 Nov 19:30",
    });
  });

  it("an image is POSTed as the JSON body {image, mime}, exactly, with no text key", async () => {
    const seen = onCapture(() => HttpResponse.json(RESPONSE));
    const input: CaptureInput = { image: "iVBORw0KGgo=", mime: "image/png" };
    await proposeEvent(input);
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0]?.body ?? "")).toStrictEqual({
      image: "iVBORw0KGgo=",
      mime: "image/png",
    });
  });

  it("the request carries a bearer token and the apikey, as the function requires", async () => {
    const seen = onCapture(() => HttpResponse.json(RESPONSE));
    await proposeEvent({ text: "x" });
    expect(seen[0]?.headers.get("authorization")).toMatch(/^Bearer \S+$/);
    expect(seen[0]?.headers.get("apikey")).toBe("test-anon-key");
  });

  it("uses the client it is handed, not the app's", async () => {
    const other = createClient<Database>("http://other.test", "other-key", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const seen = onCapture(
      () => HttpResponse.json(RESPONSE),
      "http://other.test",
    );
    const outcome = await proposeEvent({ text: "x" }, other);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers.get("apikey")).toBe("other-key");
    expect(outcome.status).toBe("ok");
  });
});

describe("a readable reply is ok (AC-2)", () => {
  it("a 200 whose JSON passes captureResponseSchema resolves ok with that response", async () => {
    onCapture(() => HttpResponse.json(RESPONSE));
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "ok",
      response: RESPONSE,
    });
  });

  it("a 200 whose JSON fails the schema (jobId not a uuid) is error unreadable, with no http status", async () => {
    onCapture(() => HttpResponse.json({ ...RESPONSE, jobId: "job-1" }));
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unreadable",
    });
  });

  it("a 200 carrying an extra proposal key (the schema is strict) is error unreadable", async () => {
    onCapture(() =>
      HttpResponse.json({
        ...RESPONSE,
        proposal: { ...RESPONSE.proposal, notes: "extra" },
      }),
    );
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unreadable",
    });
  });

  it("a 200 that is not JSON at all is error unreadable", async () => {
    onCapture(() => HttpResponse.text("<html>ok</html>"));
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unreadable",
    });
  });
});

describe("a refusal is an error with the function's code (AC-4)", () => {
  it.each([
    [502, "upstream"],
    [502, "unreadable"],
    [400, "bad_request"],
    [413, "payload_too_large"],
    [415, "unsupported_media_type"],
    [403, "forbidden"],
    [401, "unauthorized"],
  ] as const)(
    "HTTP %i {error: %j} -> error with that code and http %i",
    async (status, code) => {
      onCapture(() => HttpResponse.json({ error: code }, { status }));
      await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
        status: "error",
        code,
        http: status,
      });
    },
  );

  it('a code the client does not know ("method_not_allowed", 405) is "unknown", keeping the status', async () => {
    onCapture(() =>
      HttpResponse.json({ error: "method_not_allowed" }, { status: 405 }),
    );
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unknown",
      http: 405,
    });
  });

  it('a non-2xx whose body is not JSON (a gateway page) is "unknown", keeping the status', async () => {
    onCapture(
      () =>
        new HttpResponse("<html>Bad gateway</html>", {
          status: 500,
          headers: { "content-type": "text/html" },
        }),
    );
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unknown",
      http: 500,
    });
  });

  it('a non-2xx JSON body without an "error" string is "unknown"', async () => {
    onCapture(() => HttpResponse.json({ message: "nope" }, { status: 400 }));
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unknown",
      http: 400,
    });
  });

  it('a relay error (x-relay-error: true) is "upstream", keeping the status (RED amendment to Block 1)', async () => {
    onCapture(
      () =>
        new HttpResponse("relay", {
          status: 502,
          headers: { "x-relay-error": "true" },
        }),
    );
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "upstream",
      http: 502,
    });
  });
});

describe("no connection is offline (AC-4)", () => {
  it("a fetch that fails (FunctionsFetchError) resolves offline", async () => {
    onCapture(() => HttpResponse.error());
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "offline",
    });
  });

  it("navigator.onLine false resolves offline without sending anything", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const seen = onCapture(() => HttpResponse.json(RESPONSE));
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "offline",
    });
    expect(seen).toHaveLength(0);
  });
});

// CAL-148 Contract Block 5 (AC-8): the v2 reader. `captureProposals` is read
// through a namespace import and cast to Block 5's signature, so its absence
// fails the tests that need it, naming itself, rather than the typecheck gate
// over the whole file. The responses go through `proposeEvent` and MSW, as
// above, so what is read is what the client's schema let through.

type ItemShape = Record<string, unknown>;

function captureProposals(response: unknown): ItemShape[] {
  const fn = (captureClientModule as Record<string, unknown>).captureProposals;
  expect(typeof fn, "captureClient.ts does not export captureProposals").toBe(
    "function",
  );
  return (fn as (r: unknown) => ItemShape[])(response);
}

const ITEM_ONE = {
  proposal: RESPONSE.proposal,
  confidence: RESPONSE.confidence,
  missing: RESPONSE.missing,
  zones: {
    startTz: "Europe/Rome",
    endTz: null,
    confidence: { startTz: 0.8 },
    missing: ["endTz"],
  },
  details: [{ label: "Before you go", value: "Book a taxi" }],
  from: null,
};
const ITEM_TWO = {
  proposal: {
    title: "Flight home",
    startsAt: "2026-11-04T08:10:00",
    endsAt: null,
    allDay: false,
    location: "London Heathrow (LHR)",
    kindName: "Flights",
  },
  confidence: { title: 0.95, kind: 0.9 },
  missing: ["endsAt"],
  zones: {
    startTz: "Europe/Rome",
    endTz: "Europe/London",
    confidence: {},
    missing: [],
  },
  details: [{ label: "Flight number", value: "BA 549", confidence: 0.9 }],
  from: { value: "Rome Fiumicino (FCO)", confidence: 0.8 },
};
const ITEM_THREE = {
  proposal: {
    title: "Hotel check-out",
    startsAt: "2026-11-04T11:00:00",
    endsAt: null,
    allDay: false,
    location: null,
    kindName: null,
  },
  confidence: {},
  missing: ["endsAt", "location", "kind"],
  zones: {
    startTz: null,
    endTz: null,
    confidence: {},
    missing: ["startTz", "endTz"],
  },
  details: [],
  from: null,
};

/** A v2 body, as the function sends it: the first item in the v1 keys. */
const V2_RESPONSE = {
  ...ITEM_ONE,
  jobId: JOB_ID,
  proposals: [ITEM_ONE, ITEM_TWO, ITEM_THREE],
  more: true,
};

describe("CAL-148: the v2 reader (AC-8)", () => {
  it("a v2 body resolves ok with its proposals and more kept by the client's schema", async () => {
    onCapture(() => HttpResponse.json(V2_RESPONSE));
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "ok",
      response: V2_RESPONSE,
    });
  });

  it("captureProposals yields every proposal of a v2 body, in its order", async () => {
    onCapture(() => HttpResponse.json(V2_RESPONSE));
    const outcome = await proposeEvent({ text: "x" });
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(captureProposals(outcome.response)).toStrictEqual([
      ITEM_ONE,
      ITEM_TWO,
      ITEM_THREE,
    ]);
  });

  it("captureProposals yields one item, the response's own three keys, from a v1-shaped body (an old function)", async () => {
    onCapture(() => HttpResponse.json(RESPONSE));
    const outcome = await proposeEvent({ text: "x" });
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(captureProposals(outcome.response)).toStrictEqual([
      {
        proposal: RESPONSE.proposal,
        confidence: RESPONSE.confidence,
        missing: RESPONSE.missing,
      },
    ]);
  });

  it("from a body with no proposals key, the one item carries the zones, details and from the response has, and never jobId or more", async () => {
    const { proposals: _p, more: _m, ...cal142Shaped } = V2_RESPONSE;
    onCapture(() => HttpResponse.json(cal142Shaped));
    const outcome = await proposeEvent({ text: "x" });
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(captureProposals(outcome.response)).toStrictEqual([ITEM_ONE]);
  });

  it("an empty proposals list reads as a v1-shaped body: one item made of the response's own keys", async () => {
    onCapture(() =>
      HttpResponse.json({ ...RESPONSE, proposals: [], more: false }),
    );
    const outcome = await proposeEvent({ text: "x" });
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(captureProposals(outcome.response)).toStrictEqual([
      {
        proposal: RESPONSE.proposal,
        confidence: RESPONSE.confidence,
        missing: RESPONSE.missing,
      },
    ]);
  });

  it("a v2 body with a proposals entry the schema refuses is error unreadable", async () => {
    onCapture(() =>
      HttpResponse.json({
        ...V2_RESPONSE,
        proposals: [ITEM_ONE, { ...ITEM_TWO, missing: ["startTz"] }],
      }),
    );
    await expect(proposeEvent({ text: "x" })).resolves.toStrictEqual({
      status: "error",
      code: "unreadable",
    });
  });
});
