import { assert, assertEquals, assertMatch } from "@std/assert";
import { handleCapture, MAX_TEXT_CHARS } from "./handler.ts";

// CAL-018 Contract Block 2 (AC-1 to AC-6). Every outbound call goes through
// deps.fetch, and the stub here answers from a routing table keyed by
// "METHOD origin+path". A URL the table does not hold is RECORDED as unexpected
// and then thrown - recorded, because the handler is allowed to catch a throw
// (a Gemini network failure is a 502, not a crash), and a swallowed throw must
// still fail the test. Every scenario asserts the exact sequence of calls.
//
// Settled values are read out of the Contract, never calibrated: the URLs, the
// status codes and error strings per step, the 20,000-unit limit, the SHA-256
// vectors (computed with `sha256sum`, independent of crypto.subtle).

const SUPABASE_URL = "http://127.0.0.1:54321";
const GEMINI_BASE = "http://127.0.0.1:9999";
const ANON = "anon-key-test";
const GEMINI_KEY = "gem-key-test-5f3a9c";
const OWNER_JWT = "Bearer owner-jwt";
const JOB_ID = "3f1c9a52-6b7e-4d2a-9c11-0a5b2e7d8f40";
const KIND_NAMES = ["Work", "Doctor", "Family"];

const OWNER = `POST ${SUPABASE_URL}/rest/v1/rpc/is_owner`;
const KINDS = `GET ${SUPABASE_URL}/rest/v1/kinds`;
const GEMINI =
  `POST ${GEMINI_BASE}/v1beta/models/gemini-3.8-flash:generateContent`;
const JOBS = `POST ${SUPABASE_URL}/rest/v1/capture_jobs`;
// CAL-154 Contract Block 4: the corrections read, beside the kinds read. The same
// path as JOBS, by GET.
const CORRECTIONS = `GET ${SUPABASE_URL}/rest/v1/capture_jobs`;

const TEXT =
  "Hi Sam, your dentist check-up is booked for Tuesday 3 November at 09:30, " +
  "12 High Street. Reply to change it. Ref QX-77812";

const GOOD_REPLY = {
  proposal: {
    title: "Dentist check-up",
    startsAt: "2026-11-03T09:30:00",
    endsAt: null,
    allDay: false,
    location: "12 High Street",
    kindName: "Doctor",
  },
  confidence: { title: 0.9, startsAt: 0.85, location: 0.8, kind: 0.6 },
  missing: ["endsAt"],
};

/**
 * CAL-126 Contract Block 3, the "key absent" row: what the function answers
 * under `zones` for a reply that states no zone (GOOD_REPLY has none).
 */
const NO_ZONES = {
  startTz: null,
  endTz: null,
  confidence: {},
  missing: ["startTz", "endTz"],
};

/**
 * CAL-142 Contract Block 3, the "keys absent" row: what the function answers
 * under `details` and `from` for a reply with neither (GOOD_REPLY has neither).
 * Block 7: every whole 200 body gains these two keys.
 */
const NO_DETAILS = { details: [], from: null };

/**
 * CAL-142 PO decision 9 and Block 3 step 8: the stored proposal for GOOD_REPLY
 * is the six-key proposal plus `details` and `from`, always both. Block 7:
 * every whole job-row comparison's `proposal` becomes this.
 */
const GOOD_ROW_PROPOSAL = {
  ...GOOD_REPLY.proposal,
  ...NO_DETAILS,
  // CAL-148 Contract Block 3, step 8 (PO decision 7): the stored proposal
  // gains `proposals`, one nine-key entry per returned proposal.
  proposals: [
    {
      ...GOOD_REPLY.proposal,
      ...NO_DETAILS,
      confidence: GOOD_REPLY.confidence,
    },
  ],
};

/**
 * CAL-148 Contract Block 3, step 9: the whole 200 body for a capture whose
 * returned items are `items` - the first in the v1 position, then `jobId`,
 * the list and `more`. Block 9: every whole 200 body comparison goes through
 * this, so a one-event body is `v2Body([item])`.
 */
function v2Body(items: Record<string, unknown>[], more = false) {
  return { ...items[0], jobId: JOB_ID, proposals: items, more };
}

type Call = {
  key: string;
  url: URL;
  headers: Headers;
  signal: AbortSignal;
  body: string;
};

type Route = (call: Call) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * CAL-148 Contract Block 3 (PO decision 10): the model's reply is an envelope
 * `{ events: [...] }`, one entry per event. Block 9: every place a one-event
 * reply was fed is now fed `events(thatReply)`.
 */
function events(...replies: unknown[]): string {
  return JSON.stringify({ events: replies });
}

/** Gemini's generateContent envelope around one text part. */
function geminiEnvelope(text: string): Response {
  return json({
    candidates: [
      {
        content: { role: "model", parts: [{ text }] },
        finishReason: "STOP",
      },
    ],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 60 },
  });
}

type WorldOptions = {
  owner?: Route;
  kinds?: Route;
  /** CAL-154: the confirmed jobs' `{proposal, saved}`; none by default. */
  corrections?: Route;
  gemini?: Route;
  jobs?: Route;
  env?: Record<string, string | undefined>;
  geminiKey?: string;
};

/**
 * One fake world: the routing table, the env table, and a clock that moves
 * ONLY while Gemini is being called, by 1234.6 ms - so latency_ms is 1235
 * however many times the handler reads the clock elsewhere.
 */
function world(opts: WorldOptions = {}) {
  let t = 10_000;
  const calls: Call[] = [];
  const unexpected: string[] = [];
  const envTable: Record<string, string | undefined> = opts.env ?? {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: ANON,
    GEMINI_API_KEY: GEMINI_KEY,
    GEMINI_API_BASE: GEMINI_BASE,
  };
  const geminiKey = opts.geminiKey ?? GEMINI;
  const routes: Record<string, Route> = {
    [OWNER]: opts.owner ?? (() => json(true)),
    [KINDS]: opts.kinds ?? (() => json(KIND_NAMES.map((name) => ({ name })))),
    [CORRECTIONS]: opts.corrections ?? (() => json([])),
    [geminiKey]: async (call) => {
      t += 1234.6;
      return await (opts.gemini ??
        (() => geminiEnvelope(events(GOOD_REPLY))))(call);
    },
    [JOBS]: opts.jobs ??
      ((call) => json([{ ...JSON.parse(call.body), id: JOB_ID }], 201)),
  };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const key = `${req.method} ${url.origin}${url.pathname}`;
    const call: Call = {
      key,
      url,
      headers: req.headers,
      signal: req.signal,
      body: await req.text(),
    };
    calls.push(call);
    const route = routes[key];
    if (route === undefined) {
      unexpected.push(`${req.method} ${req.url}`);
      throw new Error(`unexpected fetch ${req.method} ${req.url}`);
    }
    return await route(call);
  }) as typeof globalThis.fetch;
  return {
    deps: { fetch, env: (n: string) => envTable[n], now: () => t },
    calls,
    keys: () => calls.map((c) => c.key),
    unexpected,
    call: (key: string) => {
      const found = calls.filter((c) => c.key === key);
      assertEquals(found.length, 1, `expected exactly one ${key}`);
      return found[0]!;
    },
  };
}

function post(
  body: unknown,
  authorization: string | null = OWNER_JWT,
): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (authorization !== null) headers.set("authorization", authorization);
  return new Request(`${SUPABASE_URL}/functions/v1/capture`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function run(w: ReturnType<typeof world>, req: Request) {
  const res = await handleCapture(req, w.deps);
  assert(
    (res.headers.get("content-type") ?? "").startsWith("application/json"),
    `response ${res.status} has content-type ${
      res.headers.get("content-type")
    }`,
  );
  // CAL-047 AC-2: every reply the handler produces is readable cross-origin.
  assertEquals(
    res.headers.get("access-control-allow-origin"),
    "*",
    `response ${res.status} has no Access-Control-Allow-Origin: *, so the browser cannot read it`,
  );
  const body = await res.json();
  assertEquals(w.unexpected, [], "the handler fetched a URL nobody expected");
  return { status: res.status, body };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function jobBody(w: ReturnType<typeof world>): Record<string, unknown> {
  return JSON.parse(w.call(JOBS).body);
}

// ---------------------------------------------------------------- step 1

Deno.test("a GET is 405 and fetches nothing", async () => {
  const w = world();
  const res = await handleCapture(
    new Request(`${SUPABASE_URL}/functions/v1/capture`, {
      method: "GET",
      headers: { authorization: OWNER_JWT },
    }),
    w.deps,
  );
  assertEquals(res.status, 405);
  assert(
    (res.headers.get("content-type") ?? "").startsWith("application/json"),
  );
  // CAL-047 AC-2: this test bypasses run(), so it asserts the header itself.
  assertEquals(
    res.headers.get("access-control-allow-origin"),
    "*",
    "response 405 has no Access-Control-Allow-Origin: *, so the browser cannot read it",
  );
  assertEquals(w.keys(), []);
});

// ---------------------------------------------------------------- CAL-047 AC-1

/** The CAL-047 Contract Block 1 ALLOWED_HEADERS, read out of the contract. */
const CORS_ALLOWED_HEADERS = [
  "authorization",
  "x-client-info",
  "apikey",
  "content-type",
  "x-retry-count",
  "traceparent",
  "tracestate",
  "baggage",
];

Deno.test("CAL-047 AC-1: the browser's CORS preflight is 204 with allow-origin *, every allowed header and POST, and fetches nothing", async () => {
  const w = world();
  const res = await handleCapture(
    new Request(`${SUPABASE_URL}/functions/v1/capture`, {
      method: "OPTIONS",
      headers: {
        origin: "https://clean-calendar.pages.dev",
        "access-control-request-method": "POST",
        "access-control-request-headers":
          "authorization,apikey,content-type,x-client-info",
      },
    }),
    w.deps,
  );
  assertEquals(
    res.status,
    204,
    `the preflight was refused with ${res.status}; the browser will never send the POST`,
  );
  assertEquals(res.headers.get("access-control-allow-origin"), "*");
  const allowHeaders = (res.headers.get("access-control-allow-headers") ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
  const notAllowed = CORS_ALLOWED_HEADERS.filter(
    (h) => !allowHeaders.includes(h),
  );
  assertEquals(
    notAllowed,
    [],
    `the preflight does not allow ${notAllowed.join(", ")}`,
  );
  const allowMethods = (res.headers.get("access-control-allow-methods") ?? "")
    .split(",")
    .map((m) => m.trim().toUpperCase());
  assert(
    allowMethods.includes("POST"),
    `the preflight's allow-methods is ${
      res.headers.get("access-control-allow-methods")
    }, which does not name POST`,
  );
  assertEquals(w.keys(), [], "the preflight fetched something");
  assertEquals(w.unexpected, []);
});

// ---------------------------------------------------------------- AC-4, 401

Deno.test("AC-4: no Authorization header is 401 unauthorized; Gemini is never called and no job row is written", async () => {
  const w = world();
  const { status, body } = await run(w, post({ text: TEXT }, null));
  assertEquals(status, 401);
  assertEquals(body, { error: "unauthorized" });
  assertEquals(w.keys(), []);
});

Deno.test("AC-4: a Basic Authorization header is 401, not a bearer token", async () => {
  const w = world();
  const { status, body } = await run(
    w,
    post({ text: TEXT }, "Basic dXNlcjpwYXNz"),
  );
  assertEquals(status, 401);
  assertEquals(body, { error: "unauthorized" });
  assertEquals(w.keys(), []);
});

Deno.test("AC-4: the bearer check comes before the body check: no token and an empty text is 401, not 400", async () => {
  const w = world();
  const { status } = await run(w, post({ text: "" }, null));
  assertEquals(status, 401);
  assertEquals(w.keys(), []);
});

// ---------------------------------------------------------------- AC-6, 400

for (
  const [name, body] of [
    ["an empty text", { text: "" }],
    ["a whitespace-only text", { text: "   " }],
    ["a text of 20,001 characters", { text: "a".repeat(20_001) }],
    [
      "a text of 20,001 UTF-16 units (10,000 emoji and one letter, 10,001 code points)",
      { text: "\u{1F642}".repeat(10_000) + "a" },
    ],
    ["a body that is not JSON", "text=hello"],
    ["a text that is a number", { text: 5 }],
    ["a body with no text", { note: TEXT }],
  ] as const
) {
  Deno.test(`AC-6: ${name} is 400 bad_request; nothing is fetched, so Gemini is not called and no job row is written`, async () => {
    const w = world();
    const res = await run(w, post(body));
    assertEquals(res.status, 400);
    assertEquals(res.body, { error: "bad_request" });
    assertEquals(w.keys(), []);
  });
}

Deno.test("AC-6: the limit is 20,000, exported as MAX_TEXT_CHARS", () => {
  assertEquals(MAX_TEXT_CHARS, 20_000);
});

Deno.test("AC-6: a text of exactly 20,000 characters is accepted and reaches Gemini", async () => {
  const w = world();
  const { status } = await run(w, post({ text: "a".repeat(20_000) }));
  assertEquals(status, 200);
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
});

Deno.test("AC-6: 10,000 emoji are 20,000 UTF-16 units and are accepted (String.length, the client's measure)", async () => {
  const w = world();
  const { status } = await run(w, post({ text: "\u{1F642}".repeat(10_000) }));
  assertEquals(status, 200);
});

// ---------------------------------------------------------------- AC-4, 403

Deno.test("AC-4: a valid JWT for someone other than the owner is 403 forbidden; Gemini is never called and no job row is written", async () => {
  const w = world({ owner: () => json(false) });
  const { status, body } = await run(w, post({ text: TEXT }, "Bearer x-jwt"));
  assertEquals(status, 403);
  assertEquals(body, { error: "forbidden" });
  assertEquals(w.keys(), [OWNER]);
});

Deno.test("AC-4: an owner check that errors (500) is 403, and Gemini is never called", async () => {
  const w = world({ owner: () => json({ message: "boom" }, 500) });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 403);
  assertEquals(body, { error: "forbidden" });
  assertEquals(w.keys(), [OWNER]);
});

Deno.test("CAL-052 AC-3: an owner check answering 200 with an HTML body is 403 forbidden; Gemini is never called and no job row is written", async () => {
  const w = world({
    owner: () =>
      new Response("<html>ok</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(
    status,
    403,
    "an HTML 200 from the owner check let the capture through",
  );
  assertEquals(body, { error: "forbidden" });
  assertEquals(w.keys(), [OWNER]);
});

Deno.test("the body check comes before the owner check: a bad body from a stranger is 400 and nothing is fetched", async () => {
  const w = world({ owner: () => json(false) });
  const { status } = await run(w, post({ text: "" }, "Bearer x-jwt"));
  assertEquals(status, 400);
  assertEquals(w.keys(), []);
});

// ---------------------------------------------------------------- step 5

Deno.test("live kinds are read with the anon key and the caller's JWT, not deleted, in sort order", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  const call = w.call(KINDS);
  // CAL-142 Contract Block 7 (PO decision 7): the template too, same door.
  assertEquals(call.url.searchParams.get("select"), "name,template");
  assertEquals(call.url.searchParams.get("deleted_at"), "is.null");
  assertEquals(call.url.searchParams.get("order"), "sort_order.asc");
  assertEquals(call.headers.get("apikey"), ANON);
  assertEquals(call.headers.get("authorization"), OWNER_JWT);
});

Deno.test("a kinds read that fails is 502 upstream, before Gemini and without a job row", async () => {
  const w = world({ kinds: () => json({ message: "down" }, 503) });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 502);
  assertEquals(body, { error: "upstream" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS]);
});

// ---------------------------------------------------------------- AC-1

Deno.test("AC-1: the owner's capture returns 200 with the proposal, confidence, missing and the job row's id", async () => {
  const w = world();
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 200);
  // CAL-126 Contract Block 7: the 200 body gains `zones`.
  // CAL-142 Contract Block 7: and `details` and `from`.
  // CAL-148 Block 9: and `proposals` (this one item) and `more: false`.
  assertEquals(
    body,
    v2Body([{ ...GOOD_REPLY, zones: NO_ZONES, ...NO_DETAILS }]),
  );
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
});

Deno.test("AC-1: Gemini is called once, at {GEMINI_API_BASE}/v1beta/models/gemini-3.8-flash:generateContent, with the key in x-goog-api-key and not in the URL", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  const call = w.call(GEMINI);
  assertEquals(call.headers.get("x-goog-api-key"), GEMINI_KEY);
  assertEquals(call.url.search, "", "the Gemini URL carries a query string");
  assert(!call.url.href.includes(GEMINI_KEY), "the key is in the Gemini URL");
});

Deno.test("AC-1: the Gemini request asks for application/json against a responseSchema", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  const req = JSON.parse(w.call(GEMINI).body);
  assertEquals(req.generationConfig.responseMimeType, "application/json");
  assertEquals(typeof req.generationConfig.responseSchema, "object");
  assert(req.generationConfig.responseSchema !== null);
  assert(!Array.isArray(req.generationConfig.responseSchema));
});

Deno.test("AC-1: the prompt contains the shared text and every live kind name", async () => {
  const w = world({
    kinds: () =>
      json([{ name: "Physio & Rehab" }, { name: "Kids' clubs" }, {
        name: "Work",
      }]),
  });
  await run(w, post({ text: TEXT }));
  const req = JSON.parse(w.call(GEMINI).body);
  const prompt = req.contents[0].parts[0].text as string;
  assert(prompt.includes(TEXT), "the prompt does not contain the text");
  for (const name of ["Physio & Rehab", "Kids' clubs", "Work"]) {
    assert(prompt.includes(name), `the prompt does not name the kind ${name}`);
  }
});

Deno.test("AC-1: without GEMINI_API_BASE the call goes to https://generativelanguage.googleapis.com", async () => {
  const w = world({
    env: { SUPABASE_URL, SUPABASE_ANON_KEY: ANON, GEMINI_API_KEY: GEMINI_KEY },
    geminiKey:
      "POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
  });
  const { status } = await run(w, post({ text: TEXT }));
  assertEquals(status, 200);
  assertEquals(w.calls.length, 5);
});

Deno.test("AC-1: the Gemini key appears in no response and in no job row", async () => {
  const w = world();
  const { body } = await run(w, post({ text: TEXT }));
  assert(!JSON.stringify(body).includes(GEMINI_KEY));
  assert(!w.call(JOBS).body.includes(GEMINI_KEY));
  for (const c of w.calls.filter((c) => c.key !== GEMINI)) {
    assertEquals(c.headers.get("x-goog-api-key"), null, `${c.key} got the key`);
  }
});

// ---------------------------------------------------------------- AC-5

Deno.test("AC-5: a successful capture's job row is input_kind text, the SHA-256 hex of the text, the model, proposed, and latency_ms", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  assertEquals(jobBody(w), {
    input_kind: "text",
    input_hash: await sha256Hex(TEXT),
    model: "gemini-3.8-flash",
    proposal: GOOD_ROW_PROPOSAL, // CAL-142 Block 7
    confidence: GOOD_REPLY.confidence,
    status: "proposed",
    error: null,
    latency_ms: 1235,
  });
});

Deno.test('AC-5: the hash of "abc" is the published SHA-256 vector ba7816bf...15ad', async () => {
  const w = world();
  await run(w, post({ text: "abc" }));
  assertEquals(
    jobBody(w).input_hash,
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

Deno.test("AC-5: the hash is over the UTF-8 bytes of the text (Café at 10:00)", async () => {
  const w = world();
  await run(w, post({ text: "Café at 10:00" }));
  // sha256sum of the UTF-8 bytes. UTF-16LE would give 6ecd3bc5..., and
  // dropping the accent 3514093c...
  assertEquals(
    jobBody(w).input_hash,
    "1fb8e92d1e4f708105860d69dda58fde848e4feac16884d3c68e7e895270f8b4",
  );
});

Deno.test("AC-5: the text itself appears in no field of the job row", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  const raw = w.call(JOBS).body;
  assert(!raw.includes(TEXT), "the job row carries the input text");
  assert(!raw.includes("QX-77812"), "the job row carries part of the text");
});

Deno.test("AC-5: the job row is posted with the anon key, the caller's JWT and Prefer: return=representation", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  const call = w.call(JOBS);
  assertEquals(call.headers.get("apikey"), ANON);
  assertEquals(call.headers.get("authorization"), OWNER_JWT);
  assert(
    (call.headers.get("prefer") ?? "").includes("return=representation"),
    `Prefer was ${call.headers.get("prefer")}`,
  );
});

Deno.test("a job row insert that fails is 502 upstream", async () => {
  const w = world({ jobs: () => json({ message: "denied" }, 403) });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 502);
  assertEquals(body, { error: "upstream" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
});

Deno.test("a job row insert that succeeds but returns no id is 502 upstream", async () => {
  const w = world({ jobs: () => json([{}], 201) });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 502);
  assertEquals(body, { error: "upstream" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
});

// ---------------------------------------------------------------- AC-2

async function captureWith(
  proposal: Record<string, unknown>,
  missing: string[],
  kinds: string[] = KIND_NAMES,
) {
  const reply = {
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, ...proposal },
    missing,
  };
  const w = world({
    kinds: () => json(kinds.map((name) => ({ name }))),
    gemini: () => geminiEnvelope(events(reply)),
  });
  const res = await run(w, post({ text: TEXT }));
  assertEquals(res.status, 200);
  return { body: res.body, row: jobBody(w) };
}

Deno.test("AC-2: a kindName that is not one of the owner's live kinds becomes null and kind is added to missing", async () => {
  const { body, row } = await captureWith({ kindName: "Gym" }, ["endsAt"]);
  assertEquals(body.proposal.kindName, null);
  assertEquals(body.missing, ["endsAt", "kind"]);
  assertEquals((row.proposal as { kindName: unknown }).kindName, null);
});

Deno.test("AC-2: when the model already listed kind as missing, it is not listed twice", async () => {
  const { body } = await captureWith({ kindName: "Gym" }, ["kind", "endsAt"]);
  assertEquals(body.proposal.kindName, null);
  assertEquals(body.missing, ["kind", "endsAt"]);
});

Deno.test("AC-2: an owner with no live kinds gets kindName null and kind missing whatever the model said", async () => {
  const { body } = await captureWith({ kindName: "Doctor" }, [], []);
  assertEquals(body.proposal.kindName, null);
  assertEquals(body.missing, ["kind"]);
});

Deno.test("AC-2: a kind matched ignoring case and surrounding spaces is replaced by its stored spelling", async () => {
  const { body, row } = await captureWith({ kindName: "  dOCTOR " }, []);
  assertEquals(body.proposal.kindName, "Doctor");
  assertEquals(body.missing, []);
  assertEquals((row.proposal as { kindName: unknown }).kindName, "Doctor");
});

Deno.test("AC-2: a kindName the model left null stays null and does not add kind to missing", async () => {
  const { body } = await captureWith({ kindName: null }, []);
  assertEquals(body.proposal.kindName, null);
  assertEquals(body.missing, []);
});

Deno.test("AC-2: missing keeps the model's order and loses duplicates", async () => {
  const { body } = await captureWith({ kindName: "Gym" }, [
    "location",
    "title",
    "location",
  ]);
  assertEquals(body.missing, ["location", "title", "kind"]);
});

// ---------------------------------------------------------------- AC-3

async function unreadable(replyText: string) {
  const w = world({ gemini: () => geminiEnvelope(replyText) });
  const res = await run(w, post({ text: TEXT }));
  assertEquals(res.status, 502);
  assertEquals(res.body, { error: "unreadable" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  const row = jobBody(w);
  assertEquals(row.input_kind, "text");
  assertEquals(row.input_hash, await sha256Hex(TEXT));
  assertEquals(row.model, "gemini-3.8-flash");
  assertEquals(row.status, "discarded");
  assertEquals(row.proposal, null);
  assertEquals(row.confidence, null);
  assertEquals(row.latency_ms, 1235);
  assert(!w.call(JOBS).body.includes(TEXT), "the job row carries the text");
  assertEquals(typeof row.error, "string");
  return row.error as string;
}

Deno.test("AC-3: a reply that is not JSON is 502 unreadable and the job row records 'unreadable: not json'", async () => {
  assertEquals(
    await unreadable('{"proposal": {"title": "Dentist"'),
    "unreadable: not json",
  );
});

Deno.test("AC-3: a reply missing proposal.location is 502 unreadable and the row's error names the path", async () => {
  const { location: _dropped, ...proposal } = GOOD_REPLY.proposal;
  const error = await unreadable(events({ ...GOOD_REPLY, proposal }));
  assertMatch(error, /^unreadable: /);
  assert(error !== "unreadable: not json");
  assert(error.includes("location"), `error ${error} does not name location`);
  // CAL-148 Block 3, 7c/7d: the one event is dropped, so every event is
  // unreadable; the reason names the entry's index and the path inside it.
  assertMatch(error, /^unreadable: events\.0\.proposal\.location: /);
});

Deno.test("AC-3: a confidence of 1.5 is 502 unreadable and the row's error names confidence", async () => {
  const error = await unreadable(
    events({ ...GOOD_REPLY, confidence: { title: 1.5 } }),
  );
  assertMatch(error, /^unreadable: /);
  assert(error.includes("confidence"), `error ${error} does not name it`);
  assertMatch(error, /^unreadable: events\.0\.confidence\.title: /); // CAL-148 7d
});

Deno.test("AC-3: a confidence of -0.1 is 502 unreadable", async () => {
  const error = await unreadable(
    events({ ...GOOD_REPLY, confidence: { kind: -0.1 } }),
  );
  assertMatch(error, /^unreadable: /);
  assertMatch(error, /^unreadable: events\.0\.confidence\.kind: /); // CAL-148 7d
});

Deno.test("AC-3: a proposal with an extra key is 502 unreadable", async () => {
  const error = await unreadable(
    events({
      ...GOOD_REPLY,
      proposal: { ...GOOD_REPLY.proposal, notes: "x" },
    }),
  );
  assertMatch(error, /^unreadable: /);
  assertMatch(error, /^unreadable: events\.0\.proposal: /); // CAL-148 7d
});

Deno.test("AC-3: a reply with no candidate at all is 502 unreadable", async () => {
  const w = world({ gemini: () => json({ candidates: [] }) });
  const res = await run(w, post({ text: TEXT }));
  assertEquals(res.status, 502);
  assertEquals(res.body, { error: "unreadable" });
  const row = jobBody(w);
  assertEquals(row.status, "discarded");
  assertMatch(String(row.error), /^unreadable: /);
});

// ---------------------------------------------------------------- step 6

Deno.test("a Gemini 500 is 502 upstream, with a discarded job row recording 'upstream 500'", async () => {
  const w = world({ gemini: () => json({ error: { code: 500 } }, 500) });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 502);
  assertEquals(body, { error: "upstream" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  const row = jobBody(w);
  assertEquals(row.status, "discarded");
  assertEquals(row.error, "upstream 500");
  assertEquals(row.model, "gemini-3.8-flash");
  assertEquals(row.confidence, null);
  assertEquals(row.proposal, null);
  assertEquals(row.input_hash, await sha256Hex(TEXT));
  assertEquals(row.latency_ms, 1235);
  assert(!w.call(JOBS).body.includes(TEXT));
});

Deno.test("a Gemini 429 records 'upstream 429'", async () => {
  const w = world({ gemini: () => json({ error: { code: 429 } }, 429) });
  const { status } = await run(w, post({ text: TEXT }));
  assertEquals(status, 502);
  assertEquals(jobBody(w).error, "upstream 429");
});

Deno.test("a Gemini network failure is 502 upstream, with a discarded job row recording 'upstream fetch'", async () => {
  const w = world({
    gemini: () => {
      throw new TypeError("connection refused");
    },
  });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 502);
  assertEquals(body, { error: "upstream" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  const row = jobBody(w);
  assertEquals(row.status, "discarded");
  assertEquals(row.error, "upstream fetch");
  assertEquals(row.confidence, null);
  assertEquals(row.proposal, null);
  assertEquals(row.latency_ms, 1235);
});

// ================================================================ CAL-019
//
// CAL-019 Contract Blocks 1, 2 and 4: the image path. Settled values are read
// out of the Contract, never calibrated: the three MIME strings, 4,194,304
// decoded bytes accepted / 4,194,305 refused, 400/413/415 and their error
// strings, the part order and snake_case field names, and the SHA-256 vectors
// (computed with `sha256sum` over the raw bytes, independent of crypto.subtle).
//
// The new exports are read through a namespace import, not named imports: Deno
// type-checks the whole test graph before running anything, so one missing
// named export would take every CAL-018 test dark with it. Read this way, the
// absence is a runtime assertion failure in exactly the test that needs it.

import * as handlerModule from "./handler.ts";

const PNG = "image/png";
/** base64 of the three bytes "abc"; the Contract's settled vector. */
const ABC_B64 = "YWJj";
const ABC_BYTES_SHA256 =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
/** sha256 of the STRING "YWJj" - what a hash over the base64 would give. */
const ABC_STRING_SHA256 =
  "35d95694d3f160215db293c7899daa5907837838fb4b8119ed713e32446c1266";
/** base64 of the bytes ff fe 00 80: '/' in the alphabet, '==' padding, non-UTF-8 bytes. */
const BINARY_B64 = "//4AgA==";
/**
 * sha256sum of the raw bytes ff fe 00 80. Re-encoding atob()'s binary string
 * as UTF-8 before hashing gives f033f57b...; the hash of the base64 string is
 * different again.
 */
const BINARY_BYTES_SHA256 =
  "5a741968f40e57485ed6e1a1af381adeb2714223c35acedf1ad0670e42df2eb5";
/** base64 of "Booking ref QX-77812 screenshot" - distinctive decoded bytes. */
const SCREENSHOT_B64 = "Qm9va2luZyByZWYgUVgtNzc4MTIgc2NyZWVuc2hvdA==";

/** Standard, padded base64 of `bytes`, built in chunks (btoa per 24,576 bytes). */
function base64Of(bytes: Uint8Array): string {
  const CHUNK = 3 * 8192; // a multiple of 3, so only the last chunk pads
  let out = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += btoa(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return out;
}

/** A fake "image" of exactly `n` decoded bytes (the MIME type is not sniffed). */
function imageOfBytes(n: number): string {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return base64Of(bytes);
}

const MAX_IMAGE_BYTES_SETTLED = 4 * 1024 * 1024; // 4,194,304
// Built once per file, not per test.
const AT_LIMIT_B64 = imageOfBytes(MAX_IMAGE_BYTES_SETTLED);
const OVER_LIMIT_B64 = imageOfBytes(MAX_IMAGE_BYTES_SETTLED + 1);

type GeminiBody = {
  contents: { role: string; parts: Record<string, unknown>[] }[];
  generationConfig: Record<string, unknown>;
};

function geminiBody(w: ReturnType<typeof world>): GeminiBody {
  return JSON.parse(w.call(GEMINI).body);
}

/** The prompt text part of an image request, after checking the part shape. */
function imagePromptPart(req: GeminiBody): string {
  assertEquals(req.contents.length, 1, "one user turn");
  const parts = req.contents[0]!.parts;
  assertEquals(
    parts.length,
    2,
    `expected [image, prompt], got ${parts.length} parts`,
  );
  assertEquals(
    Object.keys(parts[1]!),
    ["text"],
    "the second part is the prompt text part",
  );
  assertEquals(typeof parts[1]!.text, "string");
  return parts[1]!.text as string;
}

// ---------------------------------------------------------------- exports

Deno.test("CAL-019 AC-2: the image limit is 4 * 1024 * 1024 decoded bytes, exported as MAX_IMAGE_BYTES", () => {
  assertEquals(
    (handlerModule as Record<string, unknown>).MAX_IMAGE_BYTES,
    4_194_304,
  );
});

Deno.test("CAL-019 AC-2: the accepted MIME types are exactly image/png, image/jpeg, image/webp, exported as IMAGE_MIME_TYPES", () => {
  const types = (handlerModule as Record<string, unknown>).IMAGE_MIME_TYPES;
  assert(Array.isArray(types), `IMAGE_MIME_TYPES is ${String(types)}`);
  assertEquals([...types], ["image/png", "image/jpeg", "image/webp"]);
});

// ---------------------------------------------------------------- AC-1

for (const mime of ["image/png", "image/jpeg", "image/webp"]) {
  Deno.test(`CAL-019 AC-1: an owner's ${mime} capture returns 200 with the proposal and the job id, after owner, kinds, Gemini, row`, async () => {
    const w = world();
    const { status, body } = await run(w, post({ image: ABC_B64, mime }));
    assertEquals(status, 200);
    // CAL-126 Contract Block 7: the 200 body gains `zones`.
    // CAL-142 Contract Block 7: and `details` and `from`.
    // CAL-148 Block 9: and `proposals` (this one item) and `more: false`.
    assertEquals(
      body,
      v2Body([{ ...GOOD_REPLY, zones: NO_ZONES, ...NO_DETAILS }]),
    );
    assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  });

  Deno.test(`CAL-019 AC-1: a ${mime} capture sends Gemini [inline_data {mime_type ${mime}, the base64 as received}, the prompt text]`, async () => {
    const w = world();
    await run(w, post({ image: BINARY_B64, mime }));
    const req = geminiBody(w);
    assertEquals(req.contents[0]!.role, "user");
    assertEquals(
      req.contents[0]!.parts[0],
      { inline_data: { mime_type: mime, data: BINARY_B64 } },
      "the first part is the image, byte for byte",
    );
    imagePromptPart(req);
  });
}

Deno.test("CAL-019 AC-1: the image request asks for application/json against the same responseSchema at temperature 1 as a text request", async () => {
  const wi = world();
  await run(wi, post({ image: ABC_B64, mime: PNG }));
  const wt = world();
  await run(wt, post({ text: TEXT }));
  assertEquals(
    geminiBody(wi).generationConfig,
    geminiBody(wt).generationConfig,
  );
  assertEquals(
    geminiBody(wi).generationConfig.responseMimeType,
    "application/json",
  );
});

Deno.test("CAL-019 AC-1: the image request's prompt part names every live kind and carries no <<< text delimiter", async () => {
  const kinds = ["Physio & Rehab", "Kids' clubs", "Work"];
  const w = world({ kinds: () => json(kinds.map((name) => ({ name }))) });
  await run(w, post({ image: ABC_B64, mime: PNG }));
  const prompt = imagePromptPart(geminiBody(w));
  for (const name of kinds) {
    assert(prompt.includes(name), `the prompt does not name the kind ${name}`);
  }
  assert(
    !prompt.includes("<<<"),
    "the image prompt carries the text prompt's <<< delimiter",
  );
});

Deno.test("CAL-019 AC-1: the Gemini key travels in x-goog-api-key on an image capture, not in the URL", async () => {
  const w = world();
  await run(w, post({ image: ABC_B64, mime: PNG }));
  const call = w.call(GEMINI);
  assertEquals(call.headers.get("x-goog-api-key"), GEMINI_KEY);
  assertEquals(call.url.search, "");
});

Deno.test("CAL-019 AC-2: an image of exactly 4,194,304 decoded bytes is accepted and the whole base64 reaches Gemini unchanged", async () => {
  const w = world();
  const { status } = await run(w, post({ image: AT_LIMIT_B64, mime: PNG }));
  assertEquals(status, 200);
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  const part = geminiBody(w).contents[0]!.parts[0] as {
    inline_data?: { mime_type?: unknown; data?: unknown };
  };
  assertEquals(part.inline_data?.mime_type, PNG);
  assert(
    part.inline_data?.data === AT_LIMIT_B64,
    "the inline_data payload is not the received base64, byte for byte",
  );
});

Deno.test("CAL-019 AC-1: the reply is handled as for text: a kind matched ignoring case takes its stored spelling", async () => {
  const reply = {
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, kindName: "  dOCTOR " },
    missing: [],
  };
  const w = world({ gemini: () => geminiEnvelope(events(reply)) });
  const { status, body } = await run(w, post({ image: ABC_B64, mime: PNG }));
  assertEquals(status, 200);
  assertEquals(body.proposal.kindName, "Doctor");
});

Deno.test("CAL-019 AC-1: the reply is handled as for text: an unknown kind becomes null and kind is added to missing", async () => {
  const reply = {
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, kindName: "Gym" },
  };
  const w = world({ gemini: () => geminiEnvelope(events(reply)) });
  const { status, body } = await run(w, post({ image: ABC_B64, mime: PNG }));
  assertEquals(status, 200);
  assertEquals(body.proposal.kindName, null);
  assertEquals(body.missing, ["endsAt", "kind"]);
});

Deno.test("CAL-019 AC-1: an unreadable reply to an image is 502 unreadable with a discarded image row", async () => {
  const w = world({ gemini: () => geminiEnvelope("not json at all") });
  const { status, body } = await run(w, post({ image: ABC_B64, mime: PNG }));
  assertEquals(status, 502);
  assertEquals(body, { error: "unreadable" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  const row = jobBody(w);
  assertEquals(row.input_kind, "image");
  assertEquals(row.input_hash, ABC_BYTES_SHA256);
  assertEquals(row.status, "discarded");
  assertEquals(row.error, "unreadable: not json");
  assertEquals(row.proposal, null);
  assertEquals(row.latency_ms, 1235);
});

Deno.test("CAL-019 AC-1: a Gemini 500 on an image is 502 upstream with an image row recording 'upstream 500'", async () => {
  const w = world({ gemini: () => json({ error: { code: 500 } }, 500) });
  const { status, body } = await run(w, post({ image: ABC_B64, mime: PNG }));
  assertEquals(status, 502);
  assertEquals(body, { error: "upstream" });
  const row = jobBody(w);
  assertEquals(row.input_kind, "image");
  assertEquals(row.error, "upstream 500");
  assertEquals(row.status, "discarded");
});

// ---------------------------------------------------------------- AC-4

Deno.test("CAL-019 AC-4: an image capture's job row is input_kind image, the SHA-256 of the decoded bytes (abc -> ba7816bf...), the model, proposed, latency_ms", async () => {
  const w = world();
  await run(w, post({ image: ABC_B64, mime: PNG }));
  assertEquals(jobBody(w), {
    input_kind: "image",
    input_hash: ABC_BYTES_SHA256,
    model: "gemini-3.8-flash",
    proposal: GOOD_ROW_PROPOSAL, // CAL-142 Block 7
    confidence: GOOD_REPLY.confidence,
    status: "proposed",
    error: null,
    latency_ms: 1235,
  });
});

Deno.test('CAL-019 AC-4: the image hash is NOT the SHA-256 of the base64 string "YWJj" (35d95694...)', async () => {
  const w = world();
  await run(w, post({ image: ABC_B64, mime: PNG }));
  const hash = jobBody(w).input_hash;
  assert(
    hash !== ABC_STRING_SHA256,
    "input_hash is the SHA-256 of the base64 string, not of the decoded bytes",
  );
  assertEquals(hash, ABC_BYTES_SHA256);
});

Deno.test("CAL-019 AC-4: the hash is over the raw decoded bytes ff fe 00 80, not a UTF-8 re-encoding of them", async () => {
  const w = world();
  await run(w, post({ image: BINARY_B64, mime: "image/webp" }));
  assertEquals(jobBody(w).input_hash, BINARY_BYTES_SHA256);
});

Deno.test("CAL-019 AC-4: neither the base64 nor the decoded bytes appear in any field of the job row", async () => {
  const w = world();
  await run(w, post({ image: SCREENSHOT_B64, mime: PNG }));
  const raw = w.call(JOBS).body;
  assert(!raw.includes(SCREENSHOT_B64), "the job row carries the base64");
  assert(!raw.includes("QX-77812"), "the job row carries the decoded bytes");
  assert(!raw.includes("screenshot"), "the job row carries the decoded bytes");
  assertEquals(Object.keys(JSON.parse(raw)).sort(), [
    "confidence",
    "error",
    "input_hash",
    "input_kind",
    "latency_ms",
    "model",
    "proposal",
    "status",
  ]);
});

// ---------------------------------------------------------------- AC-2, 413

Deno.test("CAL-019 AC-2: an image of 4,194,305 decoded bytes is 413 payload_too_large and nothing is fetched", async () => {
  // Same base64 length as the accepted 4,194,304-byte image (5,592,408
  // chars): only the decoded length tells them apart.
  assertEquals(OVER_LIMIT_B64.length, AT_LIMIT_B64.length);
  const w = world();
  const { status, body } = await run(
    w,
    post({ image: OVER_LIMIT_B64, mime: PNG }),
  );
  assertEquals(status, 413);
  assertEquals(body, { error: "payload_too_large" });
  assertEquals(w.keys(), []);
});

Deno.test("CAL-019 AC-2: an oversized image from a non-owner is 413, before the owner check", async () => {
  const w = world({ owner: () => json(false) });
  const { status } = await run(
    w,
    post({ image: OVER_LIMIT_B64, mime: PNG }, "Bearer x-jwt"),
  );
  assertEquals(status, 413);
  assertEquals(w.keys(), []);
});

// ---------------------------------------------------------------- AC-2, 415

for (
  const [name, mime] of [
    ["image/gif", "image/gif"],
    ["application/pdf", "application/pdf"],
    ["an upper-case IMAGE/PNG", "IMAGE/PNG"],
    ["image/png with a parameter", "image/png; charset=binary"],
    ["image/png with a leading space", " image/png"],
    ["image/jpg (not image/jpeg)", "image/jpg"],
    ["an empty mime", ""],
    ["a mime that is a number", 5],
    ["a null mime", null],
  ] as const
) {
  Deno.test(`CAL-019 AC-2: ${name} is 415 unsupported_media_type and nothing is fetched`, async () => {
    const w = world();
    const res = await run(w, post({ image: ABC_B64, mime }));
    assertEquals(res.status, 415);
    assertEquals(res.body, { error: "unsupported_media_type" });
    assertEquals(w.keys(), []);
  });
}

Deno.test("CAL-019 AC-2: an image with no mime at all is 415 and nothing is fetched", async () => {
  const w = world();
  const res = await run(w, post({ image: ABC_B64 }));
  assertEquals(res.status, 415);
  assertEquals(res.body, { error: "unsupported_media_type" });
  assertEquals(w.keys(), []);
});

// ---------------------------------------------------------------- AC-5, 400

// Each rejected string is paired with the nearest string that IS strict
// standard base64 and must be accepted. The pair is the control: it proves the
// 400 comes from the one character or rule that differs, not from a handler
// that refuses every image (which is exactly what the pre-CAL-019 handler does).
for (
  const [name, image, control] of [
    ["an empty string", "", "YWJj"],
    ["CRLF line breaks inside (MIME-style)", "YWJj\r\nYWJj\r\n", "YWJjYWJj"],
    ["spaces inside", "YWJj    YWJj", "YWJjYWJj"],
    ["a URL-safe '-'", "YW-j", "YW+j"],
    ["a URL-safe '_'", "YW_j", "YW/j"],
    ["URL-safe '-_' where standard is '+/'", "-_8A", "+/8A"],
    ["a length of 5", "YWJjY", "YWJj"],
    ["an unpadded final group (length 3)", "YWI", "YWI="],
    ["a '!'", "YWJ!", "YWJj"],
    ["a non-ASCII letter", "YWJ\u00e9", "YWJj"],
    ["'=' in the middle of a group", "YW=jYWJj", "YWJjYWJj"],
    ["a padded group followed by more data", "YQ==YWJj", "YWJjYQ=="],
    ["three '=' of padding", "Y===", "YQ=="],
    ["nothing but padding", "====", "YWJj"],
  ] as const
) {
  Deno.test(`CAL-019 AC-5: base64 with ${name} is 400 bad_request and nothing is fetched (while ${JSON.stringify(control)} is accepted)`, async () => {
    const w = world();
    const res = await run(w, post({ image, mime: PNG }));
    assertEquals(res.status, 400);
    assertEquals(res.body, { error: "bad_request" });
    assertEquals(w.keys(), []);
    const ok = await run(world(), post({ image: control, mime: PNG }));
    assertEquals(
      ok.status,
      200,
      `the control ${JSON.stringify(control)} was refused`,
    );
  });
}

for (
  const [name, image] of [
    ["a number", 5],
    ["null", null],
    ["an array", [ABC_B64]],
    ["an object", { data: ABC_B64 }],
  ] as const
) {
  Deno.test(`CAL-019 AC-5: an image that is ${name}, not a string, is 400 bad_request and nothing is fetched (while the string is accepted)`, async () => {
    const w = world();
    const res = await run(w, post({ image, mime: PNG }));
    assertEquals(res.status, 400);
    assertEquals(res.body, { error: "bad_request" });
    assertEquals(w.keys(), []);
    const ok = await run(world(), post({ image: ABC_B64, mime: PNG }));
    assertEquals(ok.status, 200, "the control image string was refused");
  });
}

Deno.test("CAL-019 AC-5: valid base64 using every alphabet character, '+' and '/' included, is accepted", async () => {
  const w = world();
  const all =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const { status } = await run(w, post({ image: all, mime: PNG }));
  assertEquals(status, 200);
});

Deno.test("CAL-019 AC-5: one '=' of padding is accepted (YWI= is the two bytes 'ab')", async () => {
  const w = world();
  const { status } = await run(w, post({ image: "YWI=", mime: PNG }));
  assertEquals(status, 200);
  // sha256sum of the two bytes "ab"
  assertEquals(
    jobBody(w).input_hash,
    "fb8e20fc2e4c3f248c60c39bd652f3c1347298bb977b8b4d5903b85055620603",
  );
});

// ---------------------------------------------------------------- check order

Deno.test("CAL-019 order: no bearer token and a bad image is 401, not 400", async () => {
  const w = world();
  const { status } = await run(
    w,
    post({ image: "!!!!", mime: "image/gif" }, null),
  );
  assertEquals(status, 401);
  assertEquals(w.keys(), []);
});

Deno.test("CAL-019 order: an image that is not a string with an unsupported mime is 400, not 415", async () => {
  const w = world();
  const { status } = await run(w, post({ image: 5, mime: "image/gif" }));
  assertEquals(status, 400);
  assertEquals(w.keys(), []);
  // Control: the same mime with a string image is 415, so the 400 above is
  // the string check coming first, not an absent MIME check.
  const control = await run(
    world(),
    post({ image: ABC_B64, mime: "image/gif" }),
  );
  assertEquals(control.status, 415);
});

Deno.test("CAL-019 order: base64 that does not decode with an unsupported mime is 415, not 400", async () => {
  const w = world();
  const { status } = await run(w, post({ image: "!!!!", mime: "image/gif" }));
  assertEquals(status, 415);
  assertEquals(w.keys(), []);
});

Deno.test("CAL-019 order: an oversized image with an unsupported mime is 415, not 413", async () => {
  const w = world();
  const { status } = await run(
    w,
    post({ image: OVER_LIMIT_B64, mime: "image/gif" }),
  );
  assertEquals(status, 415);
  assertEquals(w.keys(), []);
});

Deno.test("CAL-019 order: a 5.6 MB string that is not base64 is 400, not 413", async () => {
  const notBase64 = "A".repeat(5_600_000) + "!!!!";
  const w = world();
  const { status, body } = await run(w, post({ image: notBase64, mime: PNG }));
  assertEquals(status, 400);
  assertEquals(body, { error: "bad_request" });
  assertEquals(w.keys(), []);
  // Control: the same length of valid base64 (4,200,003 decoded bytes) is
  // 413, so the 400 above is the base64 check coming first, not an absent
  // size check.
  const sameLength = "A".repeat(notBase64.length);
  const control = await run(world(), post({ image: sameLength, mime: PNG }));
  assertEquals(control.status, 413);
});

Deno.test("CAL-019 order: a valid image from a non-owner is 403 after the owner check, and Gemini is never called", async () => {
  const w = world({ owner: () => json(false) });
  const { status, body } = await run(
    w,
    post({ image: ABC_B64, mime: PNG }, "Bearer x-jwt"),
  );
  assertEquals(status, 403);
  assertEquals(body, { error: "forbidden" });
  assertEquals(w.keys(), [OWNER]);
});

Deno.test("CAL-019 order: a bad image from a non-owner is 400 and nothing is fetched", async () => {
  const w = world({ owner: () => json(false) });
  const { status } = await run(
    w,
    post({ image: "YW-j", mime: PNG }, "Bearer x-jwt"),
  );
  assertEquals(status, 400);
  assertEquals(w.keys(), []);
  // Control: a good image from the same stranger reaches the owner check.
  const cw = world({ owner: () => json(false) });
  const control = await run(
    cw,
    post({ image: "YW+j", mime: PNG }, "Bearer x-jwt"),
  );
  assertEquals(control.status, 403);
  assertEquals(cw.keys(), [OWNER]);
});

// ---------------------------------------------------------------- AC-3

Deno.test("CAL-019 AC-3: with both text and image only the image is sent: the user's text is in no part of the Gemini request", async () => {
  const w = world();
  const { status } = await run(
    w,
    post({ text: TEXT, image: ABC_B64, mime: PNG }),
  );
  assertEquals(status, 200);
  const raw = w.call(GEMINI).body;
  assert(!raw.includes(TEXT), "the Gemini request carries the user's text");
  assert(
    !raw.includes("QX-77812"),
    "the Gemini request carries part of the user's text",
  );
  const req = geminiBody(w);
  assertEquals(req.contents[0]!.parts[0], {
    inline_data: { mime_type: PNG, data: ABC_B64 },
  });
  imagePromptPart(req);
});

Deno.test("CAL-019 AC-3: with both text and image the job row is the image's: input_kind image and the hash of the decoded bytes, not of the text", async () => {
  const w = world();
  await run(w, post({ text: TEXT, image: ABC_B64, mime: PNG }));
  const row = jobBody(w);
  assertEquals(row.input_kind, "image");
  assertEquals(row.input_hash, ABC_BYTES_SHA256);
  assert(row.input_hash !== (await sha256Hex(TEXT)), "the row hashes the text");
});

Deno.test("CAL-019 AC-3: when image is present the text is ignored entirely, so an empty, blank, non-string or over-long text does not make it 400", async () => {
  for (const text of ["", "   ", 5, "a".repeat(20_001)]) {
    const w = world();
    const { status } = await run(w, post({ text, image: ABC_B64, mime: PNG }));
    assertEquals(
      status,
      200,
      `text ${JSON.stringify(text).slice(0, 20)} made it ${status}`,
    );
  }
});

Deno.test("CAL-019 AC-3: a valid text does not rescue a bad image: text plus undecodable base64 is 400", async () => {
  const w = world();
  const { status } = await run(
    w,
    post({ text: TEXT, image: "YW-j", mime: PNG }),
  );
  assertEquals(status, 400);
  assertEquals(w.keys(), []);
});

Deno.test("CAL-019 AC-3: an image key holding null takes the image path, so text plus image null is 400, not a text capture", async () => {
  const w = world();
  const { status } = await run(
    w,
    post({ text: TEXT, image: null, mime: PNG }),
  );
  assertEquals(status, 400);
  assertEquals(w.keys(), []);
});

Deno.test("CAL-019: a text body with a stray mime and no image key is still a text capture", async () => {
  const w = world();
  const { status } = await run(w, post({ text: TEXT, mime: PNG }));
  assertEquals(status, 200);
  assertEquals(jobBody(w).input_kind, "text");
  assertEquals(geminiBody(w).contents[0]!.parts.length, 1);
});

// ---------------------------------------------------------------- CAL-050

Deno.test("CAL-050 AC-1: the job row is posted as application/json, and its body parses as JSON", async () => {
  const w = world();
  const { status } = await run(w, post({ text: TEXT }));
  assertEquals(status, 200);
  const call = w.call(JOBS);
  const type = call.headers.get("content-type") ?? "";
  // A charset parameter is legitimate; the media type is what PostgREST reads.
  assert(
    type.toLowerCase().startsWith("application/json"),
    "the job-row POST is not application/json: " + JSON.stringify(type),
  );
  const row = JSON.parse(call.body);
  assertEquals(row.status, "proposed");
});

for (const raw of ["null", "42", '"text"']) {
  Deno.test(`CAL-050 AC-2: a JSON body of ${raw} is 400 bad_request with the CORS header, and nothing is fetched`, async () => {
    const w = world();
    const res = await run(w, post(raw));
    assertEquals(res.status, 400);
    assertEquals(res.body, { error: "bad_request" });
    assertEquals(w.calls.length, 0, `fetched ${JSON.stringify(w.keys())}`);
  });
}

Deno.test("CAL-050 AC-3: a Gemini 200 whose body is not JSON is 502 unreadable with a discarded job row", async () => {
  const w = world({
    gemini: () =>
      new Response("<html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  });
  const res = await run(w, post({ text: TEXT }));
  assertEquals(res.status, 502);
  assertEquals(res.body, { error: "unreadable" });
  assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);
  const row = jobBody(w);
  assertEquals(row.input_kind, "text");
  assertEquals(row.input_hash, await sha256Hex(TEXT));
  assertEquals(row.model, "gemini-3.8-flash");
  assertEquals(row.status, "discarded");
  assertEquals(row.proposal, null);
  assertEquals(row.confidence, null);
  assertEquals(row.error, "unreadable: not json");
});

for (const method of ["PUT", "PATCH", "DELETE"]) {
  Deno.test(`CAL-050 AC-4: a ${method} with a valid bearer and text is 405 method_not_allowed, and nothing is fetched`, async () => {
    const w = world();
    const res = await run(
      w,
      new Request(`${SUPABASE_URL}/functions/v1/capture`, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: OWNER_JWT,
        },
        body: JSON.stringify({ text: TEXT }),
      }),
    );
    assertEquals(res.status, 405);
    assertEquals(res.body, { error: "method_not_allowed" });
    assertEquals(w.calls.length, 0, `fetched ${JSON.stringify(w.keys())}`);
  });
}

Deno.test("CAL-050 AC-5: a kindName the model left null still loses the model's duplicate missing entries", async () => {
  const { body, row } = await captureWith({ kindName: null }, [
    "title",
    "kind",
    "title",
  ]);
  assertEquals(body.proposal.kindName, null);
  assertEquals(body.missing, ["title", "kind"]);
  assertEquals((row.proposal as { kindName: unknown }).kindName, null);
});

// ================================================================ CAL-126
//
// CAL-126 Contract Blocks 1, 3 and 5: the zones the reply states, carried in a
// new top-level `zones` key of the 200 body. Every expected `zones` value is
// READ OUT of Block 3's worked-example table (or, where a row is marked so,
// out of Block 3's rules and PO decision 2), never derived from isZone: the
// runtime resolves "PST", so a rule written as plain isZone would keep it and
// AC-2 would be false. Every 200 assertion here is the WHOLE body, so "the
// rest of the proposal is kept" and "each zone on its own side" are part of
// every check.

import { captureResponseSchema as v1CaptureResponseSchema } from "./tests/captureSchema.v1.0.0.ts";

/** A capture of TEXT whose model reply is GOOD_REPLY plus `zones` (omitted when undefined). */
async function captureWithZones(zones: unknown) {
  const reply = zones === undefined ? GOOD_REPLY : { ...GOOD_REPLY, zones };
  const w = world({ gemini: () => geminiEnvelope(events(reply)) });
  const res = await run(w, post({ text: TEXT }));
  return { status: res.status, body: res.body, row: jobBody(w), w };
}

/** The whole 200 body for GOOD_REPLY (kind-mapped: unchanged) with these zones. */
function bodyWithZones(zones: unknown) {
  // CAL-142 Contract Block 7: the 200 body gains `details` and `from`.
  // CAL-148 Block 9: and `proposals` and `more`.
  return v2Body([{ ...GOOD_REPLY, zones, ...NO_DETAILS }]);
}

// Block 3, row 1 (AC-1): two different zones and two different confidences,
// so a swap of the sides is visible (DV-2).
const AC1_REPLY_ZONES = {
  startTz: "America/Los_Angeles",
  endTz: "America/New_York",
  confidence: { startTz: 0.9, endTz: 0.7 },
};
const AC1_RESPONSE_ZONES = {
  startTz: "America/Los_Angeles",
  endTz: "America/New_York",
  confidence: { startTz: 0.9, endTz: 0.7 },
  missing: [],
};

// Block 3, row 2 (AC-2, "PST").
const PST_REPLY_ZONES = {
  startTz: "PST",
  endTz: "America/New_York",
  confidence: { startTz: 0.9, endTz: 0.7 },
};
const PST_RESPONSE_ZONES = {
  startTz: null,
  endTz: "America/New_York",
  confidence: { endTz: 0.7 },
  missing: ["startTz"],
};

// ---------------------------------------------------------------- AC-1

Deno.test("CAL-126 AC-1: a reply stating Los Angeles for the start and New York for the end answers both zones and both confidences, each on its own side", async () => {
  const { status, body } = await captureWithZones(AC1_REPLY_ZONES);
  assertEquals(status, 200);
  assertEquals(body, bodyWithZones(AC1_RESPONSE_ZONES));
});

Deno.test("CAL-126 AC-1: a zone the rule accepts is carried as the model spelled it - US/Pacific is not canonicalised, a lower-case id is not repaired", async () => {
  // Block 3: "spelled as the model wrote it (not canonicalised, not trimmed)";
  // the recorded limit: a lower-case id passes the rule and keeps its case.
  const { status, body } = await captureWithZones({
    startTz: "US/Pacific",
    endTz: "america/new_york",
  });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: "US/Pacific",
      endTz: "america/new_york",
      confidence: {},
      missing: [],
    }),
  );
});

Deno.test("CAL-126 AC-1: UTC and Asia/Kolkata are both kept, though neither is in this ICU's supportedValuesOf list", async () => {
  // Block 3, row 7.
  const { status, body } = await captureWithZones({
    startTz: "UTC",
    endTz: "Asia/Kolkata",
  });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: "UTC",
      endTz: "Asia/Kolkata",
      confidence: {},
      missing: [],
    }),
  );
});

// CAL-142 Contract Block 7: title corrected. The stored proposal is no longer
// the bare six keys: it carries `details` and `from` (CAL-142 PO decision 9).
// The zones are still not recorded, and the two zone needles below still pin it.
Deno.test("CAL-126 AC-1: a reply with zones leaves no zone in the job row - the six-key proposal plus details and from, the five-key confidence, and no zone anywhere", async () => {
  // PO decision 3: the zones travel in the reply only.
  const { row, w } = await captureWithZones(AC1_REPLY_ZONES);
  assertEquals(row, {
    input_kind: "text",
    input_hash: await sha256Hex(TEXT),
    model: "gemini-3.8-flash",
    proposal: GOOD_ROW_PROPOSAL, // CAL-142 Block 7
    confidence: GOOD_REPLY.confidence,
    status: "proposed",
    error: null,
    latency_ms: 1235,
  });
  const raw = w.call(JOBS).body;
  assert(!raw.includes("America/"), "the job row carries a zone");
  assert(!raw.includes("Tz"), "the job row carries a zone key");
});

// ---------------------------------------------------------------- AC-2

Deno.test('CAL-126 AC-2: a start zone of "PST" is null and listed as missing, its confidence dropped; the end zone, its confidence and the proposal are kept', async () => {
  const { status, body } = await captureWithZones(PST_REPLY_ZONES);
  assertEquals(status, 200);
  assertEquals(body, bodyWithZones(PST_RESPONSE_ZONES));
});

Deno.test('CAL-126 AC-2: an end zone of "GMT-8" is null and listed as missing; the start zone America/Chicago and the proposal are kept', async () => {
  // Block 3, row 3.
  const { status, body } = await captureWithZones({
    startTz: "America/Chicago",
    endTz: "GMT-8",
  });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: "America/Chicago",
      endTz: null,
      confidence: {},
      missing: ["endTz"],
    }),
  );
});

Deno.test("CAL-126 AC-2: an end zone of '' is null and listed as missing, its confidence dropped; the start zone Europe/London, its confidence and the proposal are kept", async () => {
  // Not a table row: AC-2's third string with the other side valid, as Block
  // 6 asks. The expectation follows Block 3's two rule bullets.
  const { status, body } = await captureWithZones({
    startTz: "Europe/London",
    endTz: "",
    confidence: { startTz: 0.8, endTz: 0.4 },
  });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: "Europe/London",
      endTz: null,
      confidence: { startTz: 0.8 },
      missing: ["endTz"],
    }),
  );
});

Deno.test("CAL-126 AC-2: two empty zones are both null and both missing, in startTz, endTz order", async () => {
  // Block 3, row 4.
  const { status, body } = await captureWithZones({ startTz: "", endTz: "" });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: null,
      endTz: null,
      confidence: {},
      missing: ["startTz", "endTz"],
    }),
  );
});

Deno.test('CAL-126 AC-2: "EST", a legacy id with no slash that the runtime resolves, is null like PST; the other side is kept', async () => {
  // PO decision 2: the slash rule refuses EST, CET, Japan; they fall to "no zone".
  const { status, body } = await captureWithZones({
    startTz: "America/Denver",
    endTz: "EST",
    confidence: { startTz: 0.6, endTz: 0.95 },
  });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: "America/Denver",
      endTz: null,
      confidence: { startTz: 0.6 },
      missing: ["endTz"],
    }),
  );
});

Deno.test('CAL-126 AC-2: "America/San_Francisco", shaped like a region id but unknown to the runtime, is null and listed as missing, its confidence dropped; the end zone, its confidence and the proposal are kept', async () => {
  // R-1: the slash half of the rule alone would keep this; only the
  // runtime-known half rejects it. Deno 2.9.7 throws "Invalid time zone
  // specified: America/San_Francisco" for it.
  const { status, body } = await captureWithZones({
    startTz: "America/San_Francisco",
    endTz: "America/New_York",
    confidence: { startTz: 0.85, endTz: 0.7 },
  });
  assertEquals(status, 200);
  assertEquals(
    body,
    bodyWithZones({
      startTz: null,
      endTz: "America/New_York",
      confidence: { endTz: 0.7 },
      missing: ["startTz"],
    }),
  );
});

Deno.test("CAL-126 AC-2: a nulled zone leaves the kind mapping alone - an unknown kind still becomes null with kind missing, beside the zone's own missing", async () => {
  const reply = {
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, kindName: "Gym" },
    zones: PST_REPLY_ZONES,
  };
  const w = world({ gemini: () => geminiEnvelope(events(reply)) });
  const { status, body } = await run(w, post({ text: TEXT }));
  assertEquals(status, 200);
  assertEquals(
    body,
    v2Body([{
      proposal: { ...GOOD_REPLY.proposal, kindName: null },
      confidence: GOOD_REPLY.confidence,
      missing: ["endsAt", "kind"],
      zones: PST_RESPONSE_ZONES,
      ...NO_DETAILS, // CAL-142 Block 7
    }]), // CAL-148 Block 9
  );
});

// ---------------------------------------------------------------- AC-3

Deno.test("CAL-126 AC-3: a reply with no zones key at all is accepted with both zones null and both missing", async () => {
  // Block 3, "key absent".
  const { status, body } = await captureWithZones(undefined);
  assertEquals(status, 200);
  assertEquals(body, bodyWithZones(NO_ZONES));
});

for (
  const [name, zones] of [
    ["an empty zones object", {}],
    ["both zones null", { startTz: null, endTz: null }],
  ] as const
) {
  Deno.test(`CAL-126 AC-3: a reply with ${name} is accepted with both zones null and both missing`, async () => {
    // Block 3, row 6: "the same" as key absent.
    const { status, body } = await captureWithZones(zones);
    assertEquals(status, 200);
    assertEquals(body, bodyWithZones(NO_ZONES));
  });
}

Deno.test("CAL-126 AC-3: an image capture whose reply states no zone answers the same zones as a text capture", async () => {
  const w = world();
  const { status, body } = await run(w, post({ image: ABC_B64, mime: PNG }));
  assertEquals(status, 200);
  assertEquals(body, bodyWithZones(NO_ZONES));
});

// ------------------------------------------- Block 1: a wrong type is unreadable

for (
  const [name, zones, path] of [
    ['zones that is the string "x"', "x", "zones"],
    ["a start zone that is the number 5", { startTz: 5 }, "zones"],
    [
      "a zone confidence of 1.5",
      { startTz: "Europe/Paris", confidence: { startTz: 1.5 } },
      "zones",
    ],
    [
      "a zone confidence keyed title",
      { startTz: "Europe/Paris", confidence: { title: 0.5 } },
      "zones",
    ],
  ] as const
) {
  Deno.test(`CAL-126: a reply with ${name} is 502 unreadable, not a 200 with the zone nulled`, async () => {
    // Block 1: only a STRING that is not a zone is nulled; a wrong type fails
    // geminiReplySchema like any other wrong-typed field.
    const error = await unreadable(events({ ...GOOD_REPLY, zones }));
    assertMatch(error, /^unreadable: /);
    assert(error.includes(path), `error ${error} does not name ${path}`);
    // CAL-148 7d: the one event is dropped; the reason is indexed into events.
    assert(
      error.startsWith(`unreadable: events.0.${path}`),
      `error ${error} does not begin unreadable: events.0.${path}`,
    );
  });
}

// ---------------------------------------------------------------- AC-6

/** `git rev-parse v1.0.0:shared/captureSchema.ts` (Contract Block 5), read out. */
const V1_SCHEMA_BLOB = "f335d17d3b052409352f2f8387d5ddf3633711c4";

Deno.test("CAL-126 AC-6: the v1 schema fixture is byte-for-byte shared/captureSchema.ts at tag v1.0.0 (git blob f335d17d)", async () => {
  const bytes = await Deno.readFile(
    new URL("./tests/captureSchema.v1.0.0.ts", import.meta.url),
  );
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const object = new Uint8Array(header.length + bytes.length);
  object.set(header, 0);
  object.set(bytes, header.length);
  const digest = await crypto.subtle.digest("SHA-1", object);
  const blob = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  assertEquals(
    blob,
    V1_SCHEMA_BLOB,
    "tests/captureSchema.v1.0.0.ts is not the schema a v1 client was built with",
  );
});

for (
  const [name, zones, expected] of [
    [
      "both zones and both confidences (AC-1's reply)",
      AC1_REPLY_ZONES,
      AC1_RESPONSE_ZONES,
    ],
    [
      "a nulled PST start zone (AC-2's reply)",
      PST_REPLY_ZONES,
      PST_RESPONSE_ZONES,
    ],
  ] as const
) {
  Deno.test(`CAL-126 AC-6: the v2 body for ${name} parses under the v1.0.0 client schema, which reads the same proposal`, async () => {
    const { status, body } = await captureWithZones(zones);
    assertEquals(status, 200);
    // It must be the v2 body that is parsed: without zones this proves nothing.
    assert(
      Object.hasOwn(body, "zones"),
      "the 200 body has no zones key, so this is not the v2 response",
    );
    assertEquals(body.zones, expected);
    const parsed = v1CaptureResponseSchema.safeParse(body);
    assert(
      parsed.success,
      `a v1 client refuses the v2 response: ${
        JSON.stringify(parsed.error?.issues)
      }`,
    );
    // CAL-142 Block 7: `details` and `from` are v2-only too, and v1 strips them.
    // CAL-148 Block 9: `proposals` and `more` are v2-only too.
    const {
      zones: _v2Only,
      details: _d,
      from: _f,
      proposals: _p,
      more: _m,
      ...v1Part
    } = body;
    assertEquals(parsed.data, v1Part);
  });
}

// ================================================================ CAL-142
//
// CAL-142 Contract Block 3: the kinds read gains `template`, and the 200 body
// gains `details` (the proposed kind's registry labels only, cleaned, one per
// label, in registry order) and `from` (a flight kind's departure place, or
// null). Every expected value is READ OUT of Block 3's worked-example table or,
// where a test says so, out of Block 3's numbered rules - never derived from
// the registry by the test. Every 200 assertion is the WHOLE body, so "the
// proposal is otherwise kept" and the order of the details are part of every
// check (Block 6: AC-2, AC-5 and AC-8 mechanical; AC-3, AC-4, AC-6, AC-7
// settled).

/** Block 3's owner kinds, as the read returns them. */
const CAL142_KINDS = [
  { name: "Flights", template: "flight" },
  { name: "Hotel stays", template: "hotel" },
  { name: "Movies", template: "movie" },
  { name: "Work", template: null },
];

type Cal142Options = { image?: boolean; kinds?: unknown[] };

/**
 * A capture whose model reply is GOOD_REPLY with `kindName` and `extra` (keys
 * whose value is undefined are absent from the reply's JSON), against
 * Block 3's kinds unless `kinds` is given.
 */
async function cal142Capture(
  kindName: string | null,
  extra: Record<string, unknown>,
  opts: Cal142Options = {},
) {
  const reply = {
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, kindName },
    ...extra,
  };
  const w = world({
    kinds: () => json(opts.kinds ?? CAL142_KINDS),
    gemini: () => geminiEnvelope(events(reply)),
  });
  const res = await run(
    w,
    post(opts.image === true ? { image: ABC_B64, mime: PNG } : { text: TEXT }),
  );
  assertEquals(
    res.status,
    200,
    `the capture answered ${res.status} ${JSON.stringify(res.body)}`,
  );
  return { body: res.body, row: jobBody(w), w };
}

/** The whole 200 body for GOOD_REPLY mapped to `kindName`, no zones, these details and From. */
function cal142Body(
  kindName: string | null,
  details: unknown[],
  from: unknown,
  missing: string[] = GOOD_REPLY.missing,
) {
  // CAL-148 Block 9: the one item, then `jobId`, `proposals` and `more`.
  return v2Body([{
    proposal: { ...GOOD_REPLY.proposal, kindName },
    confidence: GOOD_REPLY.confidence,
    missing,
    zones: NO_ZONES,
    details,
    from,
  }]);
}

// Block 3, row 1 (AC-2): three details out of registry order, three different
// confidences, so a wrong order (DV-2) and a swapped confidence both show.
const CAL142_FLIGHT_DETAILS = [
  { label: "Arrive early", value: "2 hours before", confidence: 0.6 },
  { label: "Flight number", value: "UA 328", confidence: 0.95 },
  { label: "Confirmation number", value: "K7QX2M", confidence: 0.9 },
];
const CAL142_FLIGHT_FROM = { value: "San Francisco (SFO)", confidence: 0.7 };
const CAL142_FLIGHT_ANSWER = [
  { label: "Confirmation number", value: "K7QX2M", confidence: 0.9 },
  { label: "Flight number", value: "UA 328", confidence: 0.95 },
  { label: "Arrive early", value: "2 hours before", confidence: 0.6 },
];
const CAL142_FLIGHT_FROM_ANSWER = {
  value: "San Francisco (SFO)",
  confidence: 0.7,
};

// Block 3, row 2 (AC-3): every rule at once, under Movies.
const CAL142_MOVIE_DETAILS = [
  { label: "Seats", value: "" },
  { label: "seats ", value: "H12,\r\nH13", confidence: 0.9 },
  { label: "Seats", value: "J1", confidence: 0.5 },
  { label: "Flight number", value: "UA 328", confidence: 0.9 },
  { label: "Popcorn", value: "large", confidence: 0.9 },
  { label: "Screen", value: " \n " },
  { label: "What to bring", value: "Photo ID\nand the booking email" },
];
const CAL142_MOVIE_ANSWER = [
  { label: "Seats", value: "H12, H13", confidence: 0.9 },
  { label: "What to bring", value: "Photo ID and the booking email" },
];

// ---------------------------------------------------------------- AC-1, step 5

for (const image of [false, true]) {
  const which = image ? "image" : "text";
  Deno.test(`CAL-142 AC-1: the ${which} prompt the function sends names each kind's labels from the template it read, asks a flight kind for from.value, and gives Work no line`, async () => {
    const w = world({ kinds: () => json(CAL142_KINDS) });
    await run(
      w,
      post(image ? { image: ABC_B64, mime: PNG } : { text: TEXT }),
    );
    const parts = geminiBody(w).contents[0]!.parts;
    const lines = String(parts[parts.length - 1]!.text).split("\n");
    for (
      const line of [
        "- When kindName is Flights, details may also use: Confirmation number; Flight number.",
        "- When kindName is Flights, also give from.value: the place the flight departs from (an airport or a city), with from.confidence from 0 to 1. The place it arrives at stays in location.",
        "- When kindName is Hotel stays, details may also use: Room type; Room details; Guests.",
        "- When kindName is Movies, details may also use: Screen; Seats.",
      ]
    ) {
      assert(
        lines.includes(line),
        `the ${which} prompt has no line, exactly:\n${line}\n---\n${
          lines.join("\n")
        }`,
      );
    }
    assertEquals(
      lines.filter((l) => l.startsWith("- When kindName is Work,")),
      [],
      "the prompt has a line of its own for Work, whose template is null",
    );
  });
}

// ---------------------------------------------------------------- AC-2

Deno.test("CAL-142 AC-2: a flight's three details given out of registry order come back in the registry's order, each with its own confidence, beside the flight's From", async () => {
  // Block 3, row 1.
  const { body } = await cal142Capture("Flights", {
    details: CAL142_FLIGHT_DETAILS,
    from: CAL142_FLIGHT_FROM,
  });
  assertEquals(
    body,
    cal142Body("Flights", CAL142_FLIGHT_ANSWER, CAL142_FLIGHT_FROM_ANSWER),
  );
});

Deno.test("CAL-142 AC-2: an image capture answers the same details and From as a text capture", async () => {
  const { body } = await cal142Capture("Flights", {
    details: CAL142_FLIGHT_DETAILS,
    from: CAL142_FLIGHT_FROM,
  }, { image: true });
  assertEquals(
    body,
    cal142Body("Flights", CAL142_FLIGHT_ANSWER, CAL142_FLIGHT_FROM_ANSWER),
  );
});

Deno.test("CAL-142 AC-2: a label matched ignoring case and surrounding spaces takes the registry's spelling (PO decision 5)", async () => {
  const { body } = await cal142Capture("Flights", {
    details: [
      { label: " flight NUMBER ", value: "UA 328", confidence: 0.95 },
      { label: "arrive early", value: "2 hours before" },
    ],
  });
  assertEquals(
    body,
    cal142Body("Flights", [
      { label: "Flight number", value: "UA 328", confidence: 0.95 },
      { label: "Arrive early", value: "2 hours before" },
    ], null),
  );
});

Deno.test("CAL-142 AC-2: the template is that of the kind row the mapping took its spelling from - the first match in the order read", async () => {
  // Block 3 step 7: `FLIGHTS` maps to the first row, `Flights` (a flight),
  // not to the later `flights` (a movie).
  const { body } = await cal142Capture("FLIGHTS", {
    details: [
      { label: "Seats", value: "H12" },
      { label: "Flight number", value: "UA 328" },
    ],
    from: { value: "SFO" },
  }, {
    kinds: [
      { name: "Flights", template: "flight" },
      { name: "flights", template: "movie" },
    ],
  });
  assertEquals(
    body,
    cal142Body(
      "Flights",
      [{ label: "Flight number", value: "UA 328" }],
      { value: "SFO" },
    ),
  );
});

// ---------------------------------------------------------------- AC-3

Deno.test("CAL-142 AC-3: under Movies the unknown and the empty are dropped, the first Seats wins, line breaks become spaces, and the proposal is otherwise kept", async () => {
  // Block 3, row 2.
  const { body } = await cal142Capture("Movies", {
    details: CAL142_MOVIE_DETAILS,
  });
  assertEquals(body, cal142Body("Movies", CAL142_MOVIE_ANSWER, null));
  // Block 6: the proposal, confidence, missing and zones are those of the
  // same reply without details.
  const plain = await cal142Capture("Movies", {});
  // CAL-148 Block 9: `proposals` carries each item's details, so it leaves
  // the comparison with them; `more` with it.
  const { details: _d, from: _f, proposals: _p, more: _m, ...rest } = body;
  const {
    details: _pd,
    from: _pf,
    proposals: _pp,
    more: _pm,
    ...plainRest
  } = plain.body;
  assertEquals(rest, plainRest);
});

Deno.test("CAL-142 AC-3: a label Movies is not asked for - another kind's (Flight number) or none's (Popcorn) - is dropped (Block 3 rule 2)", async () => {
  const { body } = await cal142Capture("Movies", {
    details: [
      { label: "Popcorn", value: "large", confidence: 0.9 },
      { label: "Flight number", value: "UA 328", confidence: 0.9 },
      { label: "Seats", value: "H12", confidence: 0.9 },
    ],
  });
  assertEquals(
    body,
    cal142Body(
      "Movies",
      [{ label: "Seats", value: "H12", confidence: 0.9 }],
      null,
    ),
  );
});

Deno.test("CAL-142 AC-3: a detail whose value is empty, blank, null or absent is dropped (Block 3 rules 1 and 3)", async () => {
  const { body } = await cal142Capture("Movies", {
    details: [
      { label: "Screen", value: " \n " },
      { label: "What to wear" },
      { label: "What to bring", value: null, confidence: 0.9 },
      { label: "Arrive early", value: "" },
      { label: "Seats", value: "H12", confidence: 0.9 },
    ],
  });
  assertEquals(
    body,
    cal142Body(
      "Movies",
      [{ label: "Seats", value: "H12", confidence: 0.9 }],
      null,
    ),
  );
});

Deno.test("CAL-142 AC-3: of two details with the same label, ignoring case and spaces, the first wins with its own confidence (Block 3 rule 4)", async () => {
  const { body } = await cal142Capture("Movies", {
    details: [
      { label: "Seats", value: "H12", confidence: 0.9 },
      { label: "seats ", value: "J1", confidence: 0.5 },
      { label: "SEATS", value: "K3" },
    ],
  });
  assertEquals(
    body,
    cal142Body(
      "Movies",
      [{ label: "Seats", value: "H12", confidence: 0.9 }],
      null,
    ),
  );
});

Deno.test("CAL-142 AC-3: an empty Seats before Seats H12 does not win: the empty is dropped before the first is chosen", async () => {
  const { body } = await cal142Capture("Movies", {
    details: [
      { label: "Seats", value: "" },
      { label: "Seats", value: "H12", confidence: 0.8 },
    ],
  });
  assertEquals(
    body,
    cal142Body(
      "Movies",
      [{ label: "Seats", value: "H12", confidence: 0.8 }],
      null,
    ),
  );
});

Deno.test("CAL-142 AC-3: each run of line breaks in a value becomes one space and the value is trimmed (Block 3 rule 1)", async () => {
  const { body } = await cal142Capture("Movies", {
    details: [
      {
        label: "What to bring",
        value: "Photo ID\r\n\r\nand the booking email",
      },
      { label: "Seats", value: "H12,\r\nH13", confidence: 0.9 },
      { label: "Screen", value: " Screen 7\n" },
    ],
  });
  assertEquals(
    body,
    cal142Body("Movies", [
      { label: "Screen", value: "Screen 7" },
      { label: "Seats", value: "H12, H13", confidence: 0.9 },
      { label: "What to bring", value: "Photo ID and the booking email" },
    ], null),
  );
});

// ---------------------------------------------------------------- AC-4

Deno.test("CAL-142 AC-4, AC-6: a hotel's confirmation number is not in the response, its Guests are, and its From is null", async () => {
  // Block 3, row 3.
  const { body } = await cal142Capture("Hotel stays", {
    details: [
      { label: "Confirmation number", value: "HX-9912", confidence: 0.99 },
      { label: "Guests", value: "2 adults", confidence: 0.9 },
    ],
    from: { value: "SFO", confidence: 0.9 },
  });
  assertEquals(
    body,
    cal142Body(
      "Hotel stays",
      [{ label: "Guests", value: "2 adults", confidence: 0.9 }],
      null,
    ),
  );
});

Deno.test("CAL-142 AC-4: the same confirmation number under Flights is kept - it is the kind that drops it, not the label", async () => {
  const { body } = await cal142Capture("Flights", {
    details: [
      { label: "Confirmation number", value: "HX-9912", confidence: 0.99 },
      { label: "Guests", value: "2 adults", confidence: 0.9 },
    ],
  });
  assertEquals(
    body,
    cal142Body(
      "Flights",
      [{ label: "Confirmation number", value: "HX-9912", confidence: 0.99 }],
      null,
    ),
  );
});

// ---------------------------------------------------------------- AC-5

for (const image of [false, true]) {
  Deno.test(`CAL-142 AC-5: ${image ? "an image" : "a text"} capture whose reply has no details key and no from is accepted with details [] and from null`, async () => {
    // Block 3, "keys absent".
    const { body } = await cal142Capture("Flights", {}, { image });
    assertEquals(body, cal142Body("Flights", [], null));
  });
}

for (
  const [name, extra] of [
    ["details null and from null", { details: null, from: null }],
    ["details [] and from {}", { details: [], from: {} }],
    ["from with a null value", { from: { value: null, confidence: 0.4 } }],
  ] as const
) {
  Deno.test(`CAL-142 AC-5: a reply with ${name} is accepted with details [] and from null, as with the keys absent`, async () => {
    // Block 1: absent, null and empty are the same thing.
    const { body } = await cal142Capture("Flights", extra);
    assertEquals(body, cal142Body("Flights", [], null));
  });
}

// ---------------------------------------------------------------- AC-6

Deno.test("CAL-142 AC-6: under Work, a kind with no booking type, only the general details are kept and the From is null", async () => {
  // Block 3, row 4.
  const { body } = await cal142Capture("Work", {
    details: [
      { label: "Screen", value: "Screen 7", confidence: 0.9 },
      {
        label: "Before you go",
        value: "Bring the signed form",
        confidence: 0.8,
      },
    ],
    from: { value: "Home" },
  });
  assertEquals(
    body,
    cal142Body("Work", [
      {
        label: "Before you go",
        value: "Bring the signed form",
        confidence: 0.8,
      },
    ], null),
  );
});

for (
  const [said, missing] of [
    ["Trips", ["endsAt", "kind"]],
    [null, ["endsAt"]],
  ] as const
) {
  Deno.test(`CAL-142 AC-6: with no kind (the model said ${JSON.stringify(said)}), only the general details are kept and the From is null`, async () => {
    // Block 3, row 5 (PO decision 4: no kind at all is asked the general four).
    const { body } = await cal142Capture(said, {
      details: [
        { label: "Flight number", value: "UA 328", confidence: 0.9 },
        { label: "What to wear", value: "Smart casual" },
      ],
      from: { value: "SFO", confidence: 0.9 },
    });
    assertEquals(
      body,
      cal142Body(
        null,
        [{ label: "What to wear", value: "Smart casual" }],
        null,
        [...missing],
      ),
    );
  });
}

Deno.test("CAL-142 AC-6: a kind whose row says template cruise, which the registry does not know, keeps the general details only and its From is null", async () => {
  // Block 3, row 9.
  const { body } = await cal142Capture("Cruises", {
    details: [
      { label: "Flight number", value: "UA 328" },
      { label: "Arrive early", value: "1 hour" },
    ],
    from: { value: "Dock 4" },
  }, { kinds: [...CAL142_KINDS, { name: "Cruises", template: "cruise" }] });
  assertEquals(
    body,
    cal142Body("Cruises", [{ label: "Arrive early", value: "1 hour" }], null),
  );
});

Deno.test("CAL-142 AC-6: a kind row whose template is not a string reads as no booking type", async () => {
  // Block 3 step 5: "anything else (absent, null, a number) is null".
  const { body } = await cal142Capture("Flights", {
    details: CAL142_FLIGHT_DETAILS,
    from: CAL142_FLIGHT_FROM,
  }, { kinds: [{ name: "Flights", template: 5 }] });
  assertEquals(
    body,
    cal142Body(
      "Flights",
      [{ label: "Arrive early", value: "2 hours before", confidence: 0.6 }],
      null,
    ),
  );
});

Deno.test("CAL-142 AC-6: a flight's From that is only blank and line breaks is null", async () => {
  // Block 3, row 7.
  const { body } = await cal142Capture("Flights", {
    from: { value: " \n ", confidence: 0.9 },
  });
  assertEquals(body, cal142Body("Flights", [], null));
});

Deno.test("CAL-142 AC-6: a flight keeps its From, its line break a space, with no confidence key when the model gave none", async () => {
  // Block 3, row 8: so "from is always null" does not pass.
  const { body } = await cal142Capture("Flights", {
    from: { value: "San\nFrancisco" },
  });
  assertEquals(body, cal142Body("Flights", [], { value: "San Francisco" }));
});

// ------------------------------------------- Block 1: a wrong type is unreadable

for (
  const [name, extra, path] of [
    ['details that is the string "x"', { details: "x" }, "details"],
    [
      "a detail whose value is the number 5",
      { details: [{ label: "Seats", value: 5 }] },
      "details",
    ],
    [
      "a detail confidence of 1.5",
      { details: [{ label: "Seats", value: "H12", confidence: 1.5 }] },
      "details",
    ],
    ['from that is the string "SFO"', { from: "SFO" }, "from"],
    [
      "a from.confidence of -0.1",
      { from: { value: "SFO", confidence: -0.1 } },
      "from",
    ],
  ] as const
) {
  Deno.test(`CAL-142: a reply with ${name} is 502 unreadable, not a 200 with the detail dropped (PO decision 6)`, async () => {
    const error = await unreadable(events({ ...GOOD_REPLY, ...extra }));
    assertMatch(error, /^unreadable: /);
    assert(error.includes(path), `error ${error} does not name ${path}`);
    // CAL-148 7d: the one event is dropped; the reason is indexed into events.
    assert(
      error.startsWith(`unreadable: events.0.${path}`),
      `error ${error} does not begin unreadable: events.0.${path}`,
    );
  });
}

// ---------------------------------------------------------------- AC-7

for (
  const [name, kindName, extra] of [
    [
      "a flight with three details and a From (Block 3, row 1)",
      "Flights",
      { details: CAL142_FLIGHT_DETAILS, from: CAL142_FLIGHT_FROM },
    ],
    [
      "the AC-3 reply under Movies (Block 3, row 2)",
      "Movies",
      { details: CAL142_MOVIE_DETAILS },
    ],
  ] as const
) {
  Deno.test(`CAL-142 AC-7: the v2 body for ${name} parses under the v1.0.0 client schema, which reads the same proposal, confidence and missing`, async () => {
    const { body } = await cal142Capture(kindName, extra);
    // It must be the v2 body that is parsed: without both keys this proves nothing.
    assert(
      Object.hasOwn(body, "details") && Object.hasOwn(body, "from"),
      `the 200 body lacks details or from, so this is not the v2 response: ${
        JSON.stringify(Object.keys(body))
      }`,
    );
    const parsed = v1CaptureResponseSchema.safeParse(body);
    assert(
      parsed.success,
      `a v1 client refuses the v2 response: ${
        JSON.stringify(parsed.error?.issues)
      }`,
    );
    assertEquals(parsed.data.proposal, body.proposal);
    assertEquals(parsed.data.confidence, body.confidence);
    assertEquals(parsed.data.missing, body.missing);
  });
}

// ---------------------------------------------------------------- AC-8

Deno.test("CAL-142 AC-8: the job row's stored proposal is the six keys plus the answered details and From; its confidence is unchanged and no zone is recorded", async () => {
  const { body, row, w } = await cal142Capture("Flights", {
    details: CAL142_FLIGHT_DETAILS,
    from: CAL142_FLIGHT_FROM,
    zones: AC1_REPLY_ZONES,
  });
  assertEquals(row, {
    input_kind: "text",
    input_hash: await sha256Hex(TEXT),
    model: "gemini-3.8-flash",
    proposal: {
      ...GOOD_REPLY.proposal,
      kindName: "Flights",
      details: CAL142_FLIGHT_ANSWER,
      from: CAL142_FLIGHT_FROM_ANSWER,
      // CAL-148 Block 3, step 8: one nine-key entry per returned proposal.
      proposals: [{
        ...GOOD_REPLY.proposal,
        kindName: "Flights",
        details: CAL142_FLIGHT_ANSWER,
        from: CAL142_FLIGHT_FROM_ANSWER,
        confidence: GOOD_REPLY.confidence,
      }],
    },
    confidence: GOOD_REPLY.confidence,
    status: "proposed",
    error: null,
    latency_ms: 1235,
  });
  const stored = row.proposal as { details: unknown; from: unknown };
  assertEquals(
    stored.details,
    body.details,
    "stored details differ from answered",
  );
  assertEquals(stored.from, body.from, "stored From differs from answered");
  const raw = w.call(JOBS).body;
  assert(!raw.includes("America/"), "the job row carries a zone");
  assert(!raw.includes("Tz"), "the job row carries a zone key");
});

Deno.test("CAL-142 AC-8: for a reply with neither key the stored proposal carries details [] and from null - both, always", async () => {
  const { row } = await cal142Capture("Flights", {});
  assertEquals(row.proposal, {
    ...GOOD_REPLY.proposal,
    kindName: "Flights",
    details: [],
    from: null,
    // CAL-148 Block 3, step 8: one nine-key entry per returned proposal.
    proposals: [{
      ...GOOD_REPLY.proposal,
      kindName: "Flights",
      details: [],
      from: null,
      confidence: GOOD_REPLY.confidence,
    }],
  });
});

// ================================================================ CAL-148
//
// CAL-148 Contract Block 3: the model's reply is `{ events: [...] }` and the
// function answers every readable event, at most MAX_PROPOSALS of them, as
// items - the first in the v1 position, all of them under `proposals`, and
// `more` when there were more than ten readable events. Block 8: every
// criterion is MECHANICAL. Whole bodies and whole rows are compared, the
// `error` strings by their prefix up to the path (never zod's message), the
// cap read out of the architecture (10), and the nothing-found item read out
// of Block 3, 7g. MAX_PROPOSALS is read through `handlerModule`, so its
// absence fails one test rather than type-checking the file dark.

/** Block 3, 7f: settled by the architecture, "Capture, later items". */
const CAL148_CAP = 10;

// AC-1's two events differ in every field that can differ (Block 8): kind
// (and the second's spelling needs the mapping), confidence, missing, zones,
// details and From - so an item built from the wrong event fails.
const CAL148_FLIGHT = {
  proposal: {
    title: "Flight to Tokyo",
    startsAt: "2026-11-03T11:05:00",
    endsAt: null,
    allDay: false,
    location: "Tokyo Narita (NRT)",
    kindName: "Flights",
  },
  confidence: { title: 0.95, startsAt: 0.9, location: 0.85, kind: 0.9 },
  missing: ["endsAt"],
  zones: {
    startTz: "America/Los_Angeles",
    endTz: "Asia/Tokyo",
    confidence: { startTz: 0.9, endTz: 0.8 },
  },
  details: [{ label: "Flight number", value: "UA 837", confidence: 0.95 }],
  from: { value: "San Francisco (SFO)", confidence: 0.7 },
};
const CAL148_FLIGHT_ITEM = {
  proposal: CAL148_FLIGHT.proposal,
  confidence: CAL148_FLIGHT.confidence,
  missing: ["endsAt"],
  zones: {
    startTz: "America/Los_Angeles",
    endTz: "Asia/Tokyo",
    confidence: { startTz: 0.9, endTz: 0.8 },
    missing: [],
  },
  details: [{ label: "Flight number", value: "UA 837", confidence: 0.95 }],
  from: { value: "San Francisco (SFO)", confidence: 0.7 },
};

const CAL148_HOTEL = {
  proposal: {
    title: "Hotel Gracery Shinjuku",
    startsAt: "2026-11-04",
    endsAt: "2026-11-07",
    allDay: true,
    location: "Shinjuku, Tokyo",
    kindName: " hotel STAYS ",
  },
  confidence: {
    title: 0.8,
    startsAt: 0.7,
    endsAt: 0.65,
    location: 0.9,
    kind: 0.5,
  },
  missing: [],
  zones: { startTz: "Asia/Tokyo", confidence: { startTz: 0.6 } },
  details: [
    { label: "Flight number", value: "UA 838", confidence: 0.9 },
    { label: "Guests", value: "2 adults", confidence: 0.85 },
  ],
  from: { value: "SFO", confidence: 0.4 },
};
/** A hotel: its kind's stored spelling, no Flight number, and no From. */
const CAL148_HOTEL_ITEM = {
  proposal: { ...CAL148_HOTEL.proposal, kindName: "Hotel stays" },
  confidence: CAL148_HOTEL.confidence,
  missing: [],
  zones: {
    startTz: "Asia/Tokyo",
    endTz: null,
    confidence: { startTz: 0.6 },
    missing: ["endTz"],
  },
  details: [{ label: "Guests", value: "2 adults", confidence: 0.85 }],
  from: null,
};

/** A third, with a kind the owner does not have and nothing else. */
const CAL148_DINNER = {
  proposal: {
    title: "Dinner at Gonpachi",
    startsAt: "2026-11-05T19:00:00",
    endsAt: null,
    allDay: false,
    location: "Gonpachi Nishi-Azabu",
    kindName: "Gym",
  },
  confidence: { title: 0.7, startsAt: 0.75 },
  missing: ["endsAt"],
};
const CAL148_DINNER_ITEM = {
  proposal: { ...CAL148_DINNER.proposal, kindName: null },
  confidence: CAL148_DINNER.confidence,
  missing: ["endsAt", "kind"],
  zones: NO_ZONES,
  ...NO_DETAILS,
};

/** AC-5's unreadable event: the hotel with a title that is a number. */
const CAL148_BAD = {
  ...CAL148_HOTEL,
  proposal: { ...CAL148_HOTEL.proposal, title: 7 },
};

/** Block 3, 7g: the nothing-found item, built by the handler. */
const CAL148_NOTHING_ITEM = {
  proposal: {
    title: null,
    startsAt: null,
    endsAt: null,
    allDay: false,
    location: null,
    kindName: null,
  },
  confidence: {},
  missing: ["title", "startsAt", "endsAt", "location", "kind"],
  zones: NO_ZONES,
  ...NO_DETAILS,
};

/** Block 3, step 8: the row's entry for an item - nine keys, no zones, no missing. */
function cal148RowEntry(item: {
  proposal: Record<string, unknown>;
  confidence: unknown;
  details: unknown;
  from: unknown;
}) {
  return {
    ...item.proposal,
    details: item.details,
    from: item.from,
    confidence: item.confidence,
  };
}

/** `n` copies of GOOD_REPLY titled "Event 1" ... "Event n", in that order. */
function cal148Numbered(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, title: `Event ${i + 1}` },
  }));
}

/** A capture against Block 3's kinds whose model reply is `{ events: replies }`. */
async function cal148Capture(
  replies: unknown[],
  opts: { image?: boolean } = {},
) {
  const w = world({
    kinds: () => json(CAL142_KINDS),
    gemini: () => geminiEnvelope(events(...replies)),
  });
  const res = await run(
    w,
    post(opts.image === true ? { image: ABC_B64, mime: PNG } : { text: TEXT }),
  );
  return { status: res.status, body: res.body, row: jobBody(w), w };
}

function cal148Titles(list: unknown): unknown[] {
  assert(Array.isArray(list), `proposals is ${JSON.stringify(list)}`);
  return list.map((i) =>
    (i as { proposal?: { title?: unknown } }).proposal
      ?.title
  );
}

// ---------------------------------------------------------------- the cap

Deno.test("CAL-148 AC-3: the cap is exported as MAX_PROPOSALS, and it is 10", () => {
  assertEquals(
    (handlerModule as Record<string, unknown>).MAX_PROPOSALS,
    CAL148_CAP,
  );
});

// ---------------------------------------------------------------- AC-1

Deno.test("CAL-148 AC-1: a reply holding a flight and a hotel answers both, each with its own kind, confidence, missing, zones, details and From, the first also in the v1 keys", async () => {
  const { status, body } = await cal148Capture([CAL148_FLIGHT, CAL148_HOTEL]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_FLIGHT_ITEM, CAL148_HOTEL_ITEM]));
});

Deno.test("CAL-148 AC-1: the proposals come in the reply's order - the hotel first when the reply gives it first", async () => {
  const { status, body } = await cal148Capture([CAL148_HOTEL, CAL148_FLIGHT]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_HOTEL_ITEM, CAL148_FLIGHT_ITEM]));
});

Deno.test("CAL-148 AC-1: an image capture answers the same two proposals as a text capture", async () => {
  const { status, body } = await cal148Capture([CAL148_FLIGHT, CAL148_HOTEL], {
    image: true,
  });
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_FLIGHT_ITEM, CAL148_HOTEL_ITEM]));
});

// ---------------------------------------------------------------- AC-2

Deno.test("CAL-148 AC-2: a reply holding one event answers a list of one, and the v1 keys are that one item", async () => {
  const { status, body } = await cal148Capture([CAL148_FLIGHT]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_FLIGHT_ITEM]));
  const { jobId: _j, proposals, more: _m, ...v1Keys } = body;
  assertEquals(proposals.length, 1);
  assertEquals(proposals[0], v1Keys, "proposals[0] is not the v1 keys");
});

// ---------------------------------------------------------------- AC-3

for (
  const [count, returned, more] of [
    [CAL148_CAP, CAL148_CAP, false],
    [CAL148_CAP + 1, CAL148_CAP, true],
    [CAL148_CAP + 2, CAL148_CAP, true],
  ] as const
) {
  Deno.test(`CAL-148 AC-3: a reply holding ${count} events answers the first ${returned}, by title, with more: ${more}`, async () => {
    const { status, body } = await cal148Capture(cal148Numbered(count));
    assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
    assertEquals(
      cal148Titles(body.proposals),
      Array.from({ length: returned }, (_, i) => `Event ${i + 1}`),
      "the proposals are not the first ten events in the reply's order",
    );
    assertEquals(body.more, more);
    assertEquals(body.proposal.title, "Event 1");
  });
}

Deno.test("CAL-148 AC-3: twelve events of which two are unreadable answer the ten readable ones and more: false - the cap counts after the drops", async () => {
  const replies: unknown[] = cal148Numbered(12);
  replies[2] = {
    ...GOOD_REPLY,
    proposal: { ...GOOD_REPLY.proposal, title: 7 },
  };
  replies[7] = { ...GOOD_REPLY, confidence: { title: 1.5 } };
  const { status, body, row } = await cal148Capture(replies);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(cal148Titles(body.proposals), [
    "Event 1",
    "Event 2",
    "Event 4",
    "Event 5",
    "Event 6",
    "Event 7",
    "Event 9",
    "Event 10",
    "Event 11",
    "Event 12",
  ]);
  assertEquals(body.more, false);
  assertEquals(row.status, "proposed");
  assert(
    String(row.error).startsWith("dropped 2 of 12: events.2.proposal.title: "),
    `the row's error is ${JSON.stringify(row.error)}`,
  );
});

// ---------------------------------------------------------------- AC-4

for (const image of [false, true]) {
  Deno.test(`CAL-148 AC-4: ${image ? "an image" : "a text"} capture whose reply holds no event is v1's nothing-found answer: a 200 whose v1 keys are every field null and all five missing`, async () => {
    const { status, body } = await cal148Capture([], { image });
    assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
    assertEquals(body, v2Body([CAL148_NOTHING_ITEM]));
  });
}

Deno.test("CAL-148 AC-4: the nothing-found answer parses under the v1.0.0 client schema", async () => {
  const { body } = await cal148Capture([]);
  const parsed = v1CaptureResponseSchema.safeParse(body);
  assert(
    parsed.success,
    `a v1 client refuses it: ${JSON.stringify(parsed.error?.issues)}`,
  );
  assertEquals(parsed.data as unknown, {
    proposal: CAL148_NOTHING_ITEM.proposal,
    confidence: {},
    missing: CAL148_NOTHING_ITEM.missing,
    jobId: JOB_ID,
  });
});

Deno.test("CAL-148 AC-4: the nothing-found row is proposed, with no error, storing the all-null proposal once in the v1 place and once in the list", async () => {
  const { row } = await cal148Capture([]);
  assertEquals(row, {
    input_kind: "text",
    input_hash: await sha256Hex(TEXT),
    model: "gemini-3.8-flash",
    proposal: {
      ...CAL148_NOTHING_ITEM.proposal,
      ...NO_DETAILS,
      proposals: [cal148RowEntry(CAL148_NOTHING_ITEM)],
    },
    confidence: {},
    status: "proposed",
    error: null,
    latency_ms: 1235,
  });
});

// ---------------------------------------------------------------- AC-5

Deno.test("CAL-148 AC-5: one of three events failing validation leaves the other two, in order, and the row records that one of three was dropped and why", async () => {
  const { status, body, row } = await cal148Capture([
    CAL148_FLIGHT,
    CAL148_BAD,
    CAL148_DINNER,
  ]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_FLIGHT_ITEM, CAL148_DINNER_ITEM]));
  assertEquals(row.status, "proposed");
  assert(
    String(row.error).startsWith("dropped 1 of 3: events.1.proposal.title: "),
    `the row's error is ${JSON.stringify(row.error)}`,
  );
  assertEquals(
    (row.proposal as { proposals?: unknown }).proposals,
    [cal148RowEntry(CAL148_FLIGHT_ITEM), cal148RowEntry(CAL148_DINNER_ITEM)],
  );
});

Deno.test("CAL-148 AC-5: when the first event is the unreadable one, the v1 keys are the first readable event", async () => {
  const { status, body, row } = await cal148Capture([
    CAL148_BAD,
    CAL148_FLIGHT,
  ]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_FLIGHT_ITEM]));
  assert(
    String(row.error).startsWith("dropped 1 of 2: events.0.proposal.title: "),
    `the row's error is ${JSON.stringify(row.error)}`,
  );
});

Deno.test("CAL-148 AC-5: an entry that is not an object at all is dropped, its reason naming only its index", async () => {
  const { status, body, row } = await cal148Capture([5, CAL148_FLIGHT]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  assertEquals(body, v2Body([CAL148_FLIGHT_ITEM]));
  assert(
    String(row.error).startsWith("dropped 1 of 2: events.0: "),
    `the row's error is ${JSON.stringify(row.error)}`,
  );
});

Deno.test("CAL-148 AC-5 (PO decision 5): every event unreadable is 502 unreadable with a discarded row naming the first failure, not nothing found", async () => {
  const error = await unreadable(
    events(CAL148_BAD, { ...CAL148_FLIGHT, confidence: { title: 1.5 } }),
  );
  assertMatch(error, /^unreadable: events\.0\.proposal\.title: /);
});

// ------------------------------------------- Block 3, 7b: not an envelope

for (
  const [name, reply, prefix] of [
    [
      "the old one-event shape, with no events key (PO decision 10)",
      JSON.stringify(GOOD_REPLY),
      "unreadable: events: ",
    ],
    [
      "events that is not an array",
      JSON.stringify({ events: GOOD_REPLY }),
      "unreadable: events: ",
    ],
    ["the JSON null", "null", "unreadable: (root): "],
  ] as const
) {
  Deno.test(`CAL-148: a reply holding ${name} is 502 unreadable and the row's error begins ${JSON.stringify(prefix)}`, async () => {
    const error = await unreadable(reply);
    assert(
      error.startsWith(prefix),
      `the row's error is ${JSON.stringify(error)}`,
    );
  });
}

// ---------------------------------------------------------------- AC-7

Deno.test("CAL-148 AC-7: a v2 body holding three proposals parses under the v1.0.0 client schema and yields the first, after the kind mapping", async () => {
  const { status, body } = await cal148Capture([
    CAL148_HOTEL,
    CAL148_FLIGHT,
    CAL148_DINNER,
  ]);
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  // The v1 parse comes first, so a list placed where v1 refuses it (inside
  // `proposal`, DV-3) fails HERE, at the parse, and not at the guard below.
  const parsed = v1CaptureResponseSchema.safeParse(body);
  assert(
    parsed.success,
    `a v1 client refuses the v2 response: ${
      JSON.stringify(parsed.error?.issues)
    }`,
  );
  // It must be the v2 body that was parsed: without the list this proves nothing.
  assertEquals(
    cal148Titles(body.proposals),
    ["Hotel Gracery Shinjuku", "Flight to Tokyo", "Dinner at Gonpachi"],
    "this is not a three-proposal v2 body",
  );
  assertEquals(parsed.data as unknown, {
    proposal: CAL148_HOTEL_ITEM.proposal,
    confidence: CAL148_HOTEL_ITEM.confidence,
    missing: CAL148_HOTEL_ITEM.missing,
    jobId: JOB_ID,
  });
});

// ---------------------------------------------------------------- AC-9

Deno.test("CAL-148 AC-9: one call writes one job row holding every proposal - the first in the v1 place, a nine-key entry each in the list, no zones and no more", async () => {
  const { row, w } = await cal148Capture([
    CAL148_FLIGHT,
    CAL148_HOTEL,
    CAL148_DINNER,
  ]);
  assertEquals(
    w.calls.filter((c) => c.key === JOBS).length,
    1,
    "not exactly one job row insert",
  );
  assertEquals(row, {
    input_kind: "text",
    input_hash: await sha256Hex(TEXT),
    model: "gemini-3.8-flash",
    proposal: {
      ...CAL148_FLIGHT_ITEM.proposal,
      details: CAL148_FLIGHT_ITEM.details,
      from: CAL148_FLIGHT_ITEM.from,
      proposals: [
        cal148RowEntry(CAL148_FLIGHT_ITEM),
        cal148RowEntry(CAL148_HOTEL_ITEM),
        cal148RowEntry(CAL148_DINNER_ITEM),
      ],
    },
    confidence: CAL148_FLIGHT.confidence,
    status: "proposed",
    error: null,
    latency_ms: 1235,
  });
  const raw = w.call(JOBS).body;
  assert(!raw.includes("Tz"), "the job row carries a zone key");
  assert(!raw.includes('"more"'), "the job row carries more");
});

Deno.test("CAL-148 AC-9: the row's list holds the same ten proposals the response does when the reply holds twelve", async () => {
  const { status, body, row } = await cal148Capture(cal148Numbered(12));
  assertEquals(status, 200, `answered ${status} ${JSON.stringify(body)}`);
  const stored = (row.proposal as { proposals?: unknown } | null)?.proposals;
  assert(Array.isArray(stored), `the row's proposals is ${String(stored)}`);
  assertEquals(
    stored.map((e) => (e as { title?: unknown }).title),
    cal148Titles(body.proposals),
  );
  assertEquals(stored.length, CAL148_CAP);
});

// ================================================================ CAL-154
//
// The owner's recent corrections, read beside the kinds and shown to the model
// as examples (Contract Block 4). What is selected and how it is written is
// corrections_test.ts; here it is only that the read is made, that what it
// returns reaches both prompts, and that a capture never depends on it. Every
// expected line is written out, not built by the code under test.

/** A test that fails on a timer it leaves behind. Deno 2.9's default does not. */
function strictTest(name: string, fn: () => Promise<void>) {
  Deno.test({ name, sanitizeOps: true, sanitizeResources: true, fn });
}

const CAL154_FIELDS = {
  title: "Spin class",
  startsAt: "2026-10-05T18:00:00",
  endsAt: null,
  allDay: false,
  location: "Studio 4",
  kindName: "Work",
};

/** A confirmed job of one proposal, as the read returns it. */
function cal154Job(
  proposed: Record<string, unknown>,
  saved: Record<string, unknown>,
) {
  const p = { ...CAL154_FIELDS, ...proposed };
  const stored = { ...p, details: [], from: null };
  return {
    proposal: { ...stored, proposals: [{ ...stored, confidence: {} }] },
    saved: [{ ...p, ...saved }],
  };
}

/** Newest first: a kind and a title corrected, one untouched, one dead kind, a place. */
const CAL154_JOBS = [
  cal154Job({}, { title: "Spin with Ana", kindName: "Family" }),
  cal154Job({ title: "Untouched lunch" }, {}),
  cal154Job({ title: "Swimming" }, { kindName: "Gym" }),
  cal154Job({ title: "Check-up" }, { location: "12 High Street" }),
];
const CAL154_LINES = [
  '{"event":"Spin class","changes":{"title":{"proposed":"Spin class","saved":"Spin with Ana"},"kindName":{"proposed":"Work","saved":"Family"}}}',
  '{"event":"Check-up","changes":{"location":{"proposed":"Studio 4","saved":"12 High Street"}}}',
];

const cal154Post = (image: boolean) =>
  post(image ? { image: ABC_B64, mime: PNG } : { text: TEXT });

/** The prompt part of the one Gemini request. */
function cal154Prompt(w: ReturnType<typeof world>): string {
  const parts = geminiBody(w).contents[0]!.parts;
  return String(parts[parts.length - 1]!.text);
}

for (const image of [false, true]) {
  const which = image ? "image" : "text";
  Deno.test(`CAL-154 AC-2: the ${which} prompt the function sends shows the owner's corrections, one line each, newest first, before the message; an untouched job and a kind that is not live (AC-3) are not shown`, async () => {
    const w = world({ corrections: () => json(CAL154_JOBS) });
    const { status, body } = await run(w, cal154Post(image));
    assertEquals(status, 200);
    const prompt = cal154Prompt(w);
    const lines = prompt.split("\n");
    const open = lines.indexOf("<<<");
    const close = lines.indexOf(">>>");
    assert(
      lines.some((l) => l.includes('{"event":')),
      `the ${which} prompt carries no example at all`,
    );
    assertEquals(lines.slice(open + 1, close), CAL154_LINES);
    assert(
      close < lines.findIndex((l) => l.startsWith("Message:")),
      "the examples are not before the message",
    );
    assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);

    // Block 4: neither the response nor the job row changes.
    const plain = world();
    assertEquals(body, (await run(plain, cal154Post(image))).body);
    assertEquals(jobBody(w), jobBody(plain));
  });
}

Deno.test("CAL-154 AC-1: the corrections are read with the anon key and the caller's JWT: confirmed jobs with a saved record, newest capture first, 50 of them, and nothing else is asked", async () => {
  const w = world();
  await run(w, post({ text: TEXT }));
  const call = w.call(CORRECTIONS);
  assertEquals([...call.url.searchParams].sort(), [
    ["limit", "50"],
    ["order", "created_at.desc"],
    ["saved", "not.is.null"],
    ["select", "proposal,saved"],
    ["status", "eq.confirmed"],
  ]);
  assertEquals(call.headers.get("apikey"), ANON);
  assertEquals(call.headers.get("authorization"), OWNER_JWT);
  assertEquals(call.body, "");
});

Deno.test("CAL-154 Block 4: the corrections are asked for beside the kinds, before the kinds have answered", async () => {
  let askedWhenKindsAnswered: string[] = [];
  const w = world({
    kinds: async () => {
      await new Promise((r) => setTimeout(r, 25));
      askedWhenKindsAnswered = w.keys();
      return json(KIND_NAMES.map((name) => ({ name })));
    },
  });
  assertEquals((await run(w, post({ text: TEXT }))).status, 200);
  assertEquals(askedWhenKindsAnswered, [OWNER, KINDS, CORRECTIONS]);
});

const cal154Never = () => new Promise<Response>(() => {});

for (
  const [how, kinds] of [
    ["answers 503", () => json({ message: "down" }, 503)],
    ["throws", () => {
      throw new TypeError("connection refused");
    }],
    ["answers something that is not a list", () => json({ name: "Work" })],
  ] as [string, Route][]
) {
  strictTest(
    `CAL-154 Block 4: a kinds read that ${how} is 502 at once, and the corrections read still waiting is stopped: its request aborted, no timer left`,
    async () => {
      const w = world({ kinds, corrections: cal154Never });
      const started = performance.now();
      const { status, body } = await run(w, post({ text: TEXT }));
      const took = performance.now() - started;
      assertEquals(status, 502);
      assertEquals(body, { error: "upstream" });
      assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS]);
      assert(took < 1_000, `the 502 waited ${Math.round(took)} ms`);
      assertEquals(
        w.call(CORRECTIONS).signal.aborted,
        true,
        "the corrections request is still running after the answer",
      );
    },
  );
}

for (
  const [how, corrections] of [
    ["answers 503", () => json({ message: "down" }, 503)],
    ["throws", () => {
      throw new TypeError("connection refused");
    }],
    [
      "answers a body that is not JSON",
      () => new Response("<html>", { status: 200 }),
    ],
    ["answers an object", () => json({ rows: CAL154_JOBS })],
    ["never answers", cal154Never],
  ] as [string, Route][]
) {
  strictTest(
    `CAL-154 AC-5: when the corrections read ${how}, the capture is still a 200 with the ordinary prompt and job row`,
    async () => {
      const w = world({ corrections });
      const started = performance.now();
      const { status, body } = await run(w, post({ text: TEXT }));
      const took = performance.now() - started;
      assertEquals(status, 200);
      assertEquals(w.keys(), [OWNER, KINDS, CORRECTIONS, GEMINI, JOBS]);

      const plain = world();
      assertEquals(body, (await run(plain, post({ text: TEXT }))).body);
      assertEquals(cal154Prompt(w), cal154Prompt(plain));
      assertEquals(jobBody(w), jobBody(plain));
      // The limit is 2,000 ms (Block 1). The upper bound is slack for a slow
      // runner: a read that is never given up does not end at all.
      assert(took < 10_000, `the capture took ${Math.round(took)} ms`);
      if (how === "never answers") {
        assert(took > 1_900, `gave up after ${Math.round(took)} ms, not 2,000`);
      }
    },
  );
}
