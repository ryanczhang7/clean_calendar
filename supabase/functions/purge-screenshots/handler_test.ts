import { assert, assertEquals } from "@std/assert";
import {
  CAPTURES_BUCKET,
  handlePurgeScreenshots,
  type PurgeDeps,
  type PurgeSummary,
} from "./handler.ts";

// CAL-177 Contract Block 2 (AC-8 to AC-10). The seam is send-reminders'
// handler_test: every outbound call goes through deps.fetch, answered from a
// routing table keyed by "METHOD url", the FULL url, because the clear's query
// string is where the Contract keeps it from touching another job's path. A
// url the table does not hold is RECORDED as unexpected and then thrown, so a
// swallowed throw still fails the test.
//
// The order is the point: an image whose path was cleared before its delete
// succeeded is a private image nothing names. So each test compares the whole
// ordered list of requests, deletes with the object they name.
//
// Nothing is calibrated. The answers the fake Storage and PostgREST give
// (a delete of an object that is there: 200 and an array of one; of one that is
// not: 200 and `[]`; a clear: 204, no body, whether or not a row matched) were
// measured on the local stack with the service key, 2026-12-23.

const SUPABASE_URL = "http://127.0.0.1:54321";
const SERVICE_KEY = "service-key-test-c177";
const FN_URL = `${SUPABASE_URL}/functions/v1/purge-screenshots`;

const LIST = `POST ${SUPABASE_URL}/rest/v1/rpc/purgeable_capture_images`;
const DELETE = `DELETE ${SUPABASE_URL}/storage/v1/object/captures`;

const J1 = "11111111-1111-4111-8111-111111111111";
const J2 = "22222222-2222-4222-8222-222222222222";
const J3 = "33333333-3333-4333-8333-333333333333";

type Listed = { job_id: string; image_path: string };
const listed = (id: string): Listed => ({
  job_id: id,
  image_path: `${id}.jpg`,
});

/** How a delete and a clear read in the ordered request list. */
const del = (path: string) => `${DELETE} {"prefixes":["${path}"]}`;
const clear = (id: string, path = `${id}.jpg`) =>
  `PATCH ${SUPABASE_URL}/rest/v1/capture_jobs?id=eq.${id}&image_path=eq.${path} {"image_path":null}`;
const list = `${LIST} {}`;

// ---------------------------------------------------------------- the caller

function b64url(text: string): string {
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_")
    .replace(/=+$/, "");
}

function jwt(claims: unknown): string {
  return [
    b64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    b64url(JSON.stringify(claims)),
    "c2lnbmF0dXJlLW5vdC1jaGVja2Vk",
  ].join(".");
}

const SERVICE_JWT = jwt({ iss: "supabase-demo", role: "service_role" });

function request(
  authorization: string | null = `Bearer ${SERVICE_JWT}`,
  method = "POST",
): Request {
  const headers = new Headers();
  if (authorization !== null) headers.set("authorization", authorization);
  return new Request(FN_URL, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : "{}",
  });
}

// ----------------------------------------------------------------- the world

type Call = { method: string; url: string; headers: Headers; body: string };
type Answer = () => Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A transport failure whose message carries the key, as a careless one might. */
function unreachable(): never {
  throw new TypeError(`connection refused (Bearer ${SERVICE_KEY})`);
}
/** An upstream error whose body echoes the key. */
const refusal = (status: number): Answer => () =>
  json({ message: `no: Bearer ${SERVICE_KEY}` }, status);

type WorldOptions = {
  rows?: unknown;
  listAnswer?: Answer;
  /** Per image_path; 200 and an array of one when absent. */
  deletes?: Record<string, Answer>;
  /** Per job id; a 204 when absent. */
  clears?: Record<string, Answer>;
};

function world(opts: WorldOptions = {}) {
  const calls: Call[] = [];
  const unexpected: string[] = [];
  const log: string[] = [];
  const env: Record<string, string> = {
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  };
  const answer = (call: Call): Response => {
    const key = `${call.method} ${call.url}`;
    if (key === LIST) {
      return (opts.listAnswer ?? (() => json(opts.rows ?? [])))();
    }
    if (key === DELETE) {
      const path = (JSON.parse(call.body) as { prefixes: string[] })
        .prefixes[0] ?? "";
      return (opts.deletes?.[path] ??
        (() => json([{ name: path, bucket_id: "captures" }])))();
    }
    const url = new URL(call.url);
    if (
      call.method === "PATCH" &&
      `${url.origin}${url.pathname}` === `${SUPABASE_URL}/rest/v1/capture_jobs`
    ) {
      const id = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
      return (opts.clears?.[id] ??
        (() => new Response(null, { status: 204 })))();
    }
    unexpected.push(key);
    throw new Error(`unexpected fetch ${key}`);
  };
  const deps: PurgeDeps = {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const call: Call = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: await req.text(),
      };
      calls.push(call);
      return answer(call);
    }) as typeof globalThis.fetch,
    env: (name: string) => env[name],
    log: (line: string) => {
      log.push(line);
    },
  };
  return {
    deps,
    calls,
    unexpected,
    log,
    /** Every request sent, in order, with its body (JSON re-spaced). */
    sent: () =>
      calls.map((c) =>
        `${c.method} ${c.url} ${JSON.stringify(JSON.parse(c.body))}`
      ),
  };
}

/** One run: what it answered. Checks what holds for EVERY run. */
async function run(w: ReturnType<typeof world>, req: Request = request()) {
  const res = await handlePurgeScreenshots(req, w.deps);
  assert(
    (res.headers.get("content-type") ?? "").startsWith("application/json"),
    `response ${res.status} is not JSON`,
  );
  const body = await res.json();
  assertEquals(w.unexpected, [], "the handler fetched a URL nobody expected");
  for (const line of w.log) {
    assert(!line.includes(SERVICE_KEY), "a log line carries the service key");
    assert(!line.includes(SERVICE_JWT), "a log line carries the caller's token");
  }
  return { status: res.status, body };
}

const summary = (
  candidates: number,
  removed: number,
  failed: number,
): PurgeSummary => ({ candidates, removed, failed });

/** One line names the job, the step and, when there was one, the status. */
function assertLogged(log: string[], ...words: (string | number)[]) {
  assert(
    log.some((line) =>
      words.every((word) => new RegExp(`\\b${word}\\b`).test(line))
    ),
    `no log line names all of ${words.join(", ")}: ${JSON.stringify(log)}`,
  );
}

// ================================================================ the run

Deno.test("a run asks for the list, then for each job in turn deletes the object and clears the path", async () => {
  assertEquals(CAPTURES_BUCKET, "captures");
  // Received in this order, which is not the order of the ids.
  const w = world({ rows: [listed(J2), listed(J1)] });
  const res = await run(w);
  assertEquals(w.sent(), [
    list,
    del(`${J2}.jpg`),
    clear(J2),
    del(`${J1}.jpg`),
    clear(J1),
  ]);
  assertEquals(res, { status: 200, body: summary(2, 2, 0) });
});

Deno.test("every request carries the service key and a JSON body, and a clear asks for no row back", async () => {
  const w = world({ rows: [listed(J1)] });
  await run(w);
  assertEquals(w.calls.map((c) => c.method), ["POST", "DELETE", "PATCH"]);
  for (const c of w.calls) {
    assertEquals(c.headers.get("apikey"), SERVICE_KEY, c.method);
    assertEquals(
      c.headers.get("authorization"),
      `Bearer ${SERVICE_KEY}`,
      c.method,
    );
    assertEquals(c.headers.get("content-type"), "application/json", c.method);
  }
  assertEquals(w.calls[2]!.headers.get("prefer"), "return=minimal");
});

Deno.test("an empty list answers 200 with zeros and sends nothing more", async () => {
  const w = world({ rows: [] });
  assertEquals(await run(w), { status: 200, body: summary(0, 0, 0) });
  assertEquals(w.sent(), [list]);
});

Deno.test("a path with reserved characters is encoded in the clear, so the filter still names exactly that path", async () => {
  const path = `${J1}.a&id=eq.${J2}#b +%.jpg`;
  const w = world({ rows: [{ job_id: J1, image_path: path }] });
  assertEquals((await run(w)).body, summary(1, 1, 0));
  assertEquals(w.calls.map((c) => c.method), ["POST", "DELETE", "PATCH"]);
  assertEquals(JSON.parse(w.calls[1]!.body), { prefixes: [path] });
  assertEquals([...new URL(w.calls[2]!.url).searchParams], [
    ["id", `eq.${J1}`],
    ["image_path", `eq.${path}`],
  ]);
});

// =================================================================== AC-8

const refusals: [label: string, answer: Answer, status: number | null][] = [
  ["is refused (403)", refusal(403), 403],
  ["fails (500)", refusal(500), 500],
  ["is answered 404", refusal(404), 404],
  ["never gets an answer", unreachable, null],
];

for (const [label, answer, status] of refusals) {
  Deno.test(`AC-8: when the first job's delete ${label}, its path is not cleared and the second job is still purged`, async () => {
    const w = world({
      rows: [listed(J1), listed(J2)],
      deletes: { [`${J1}.jpg`]: answer },
    });
    const res = await run(w);
    assertEquals(w.sent(), [
      list,
      del(`${J1}.jpg`),
      del(`${J2}.jpg`),
      clear(J2),
    ]);
    assertEquals(res, {
      status: 200,
      body: { candidates: 2, removed: 1, failed: 1 },
    });
    assertLogged(w.log, J1, "delete", ...(status === null ? [] : [status]));
  });
}

// =================================================================== AC-9

Deno.test("AC-9: when Storage answers that nothing was there to delete, the path is cleared and the job counts as removed", async () => {
  const w = world({
    rows: [listed(J1)],
    deletes: { [`${J1}.jpg`]: () => json([]) },
  });
  const res = await run(w);
  assertEquals(w.sent(), [list, del(`${J1}.jpg`), clear(J1)]);
  assertEquals(res, { status: 200, body: summary(1, 1, 0) });
});

Deno.test("AC-9: any 2xx is a delete that succeeded, one with no body included", async () => {
  const w = world({
    rows: [listed(J1)],
    deletes: { [`${J1}.jpg`]: () => new Response(null, { status: 204 }) },
  });
  assertEquals((await run(w)).body, summary(1, 1, 0));
  assertEquals(w.sent(), [list, del(`${J1}.jpg`), clear(J1)]);
});

for (
  const [label, answer, status] of [
    ["fails (500)", refusal(500), 500],
    ["never gets an answer", unreachable, null],
  ] as [string, Answer, number | null][]
) {
  Deno.test(`AC-9: when a job's clear ${label}, the job counts as failed, the clear is sent once and the run goes on`, async () => {
    const w = world({
      rows: [listed(J1), listed(J2)],
      clears: { [J1]: answer },
    });
    const res = await run(w);
    assertEquals(w.sent(), [
      list,
      del(`${J1}.jpg`),
      clear(J1),
      del(`${J2}.jpg`),
      clear(J2),
    ]);
    assertEquals(res, { status: 200, body: summary(2, 1, 1) });
    assertLogged(w.log, J1, "clear", ...(status === null ? [] : [status]));
  });
}

// ================================================= the row check (Block 2, 4)

const unusable: [label: string, row: unknown][] = [
  ["names another job's image", { job_id: J1, image_path: `${J3}.jpg` }],
  ["has its id but no dot after it", { job_id: J1, image_path: `${J1}x.jpg` }],
  ["has something before its id", { job_id: J1, image_path: `a/${J1}.jpg` }],
  ["has a null path", { job_id: J1, image_path: null }],
  ["has a list for a path", { job_id: J1, image_path: [`${J1}.jpg`] }],
  ["has no job id", { image_path: "undefined.jpg" }],
  ["has a number for a job id", { job_id: 7, image_path: "7.jpg" }],
  ["is null", null],
  ["is a string", `${J1}.jpg`],
];

for (const [label, row] of unusable) {
  Deno.test(`a listed row that ${label} is never deleted or cleared: it is logged, counts as failed, and the next job is purged`, async () => {
    const w = world({ rows: [row, listed(J2)] });
    const res = await run(w);
    assertEquals(w.sent(), [list, del(`${J2}.jpg`), clear(J2)]);
    assertEquals(res, { status: 200, body: summary(2, 1, 1) });
    assert(w.log.length > 0, "the unusable row was not logged");
  });
}

// ================================================================== AC-10

const strangers: [label: string, authorization: string | null][] = [
  ["no authorization header", null],
  ["a token that is not a JWT", "Bearer not-a-jwt"],
  ["a service-role JWT that is not a bearer token", `Basic ${SERVICE_JWT}`],
  ["the anon key", `Bearer ${jwt({ role: "anon" })}`],
  [
    "the signed-in owner's token",
    `Bearer ${jwt({ role: "authenticated", email: "owner@example.com" })}`,
  ],
];

for (const [label, authorization] of strangers) {
  Deno.test(`AC-10: a request with ${label} is answered 401 and nothing is asked upstream`, async () => {
    const w = world({ rows: [listed(J1)] });
    const res = await run(w, request(authorization));
    assertEquals(res, { status: 401, body: { error: "unauthorized" } });
    assertEquals(w.sent(), []);
  });
}

for (const method of ["GET", "PUT", "DELETE", "OPTIONS"]) {
  Deno.test(`AC-10: a ${method} from the service role is answered 405 and nothing is asked upstream`, async () => {
    const w = world({ rows: [listed(J1)] });
    const res = await run(w, request(undefined, method));
    assertEquals(res, { status: 405, body: { error: "method" } });
    assertEquals(w.calls.length, 0);
  });
}

Deno.test("AC-10: a GET without a service-role token is answered 401, not 405", async () => {
  const w = world();
  assertEquals((await run(w, request(null, "GET"))).status, 401);
  assertEquals(w.calls.length, 0);
});

const unreadable: [label: string, answer: Answer][] = [
  ["is refused (401)", refusal(401)],
  ["fails (500)", refusal(500)],
  ["fails (500) with a list in its body", () => json([listed(J1)], 500)],
  ["never gets an answer", unreachable],
  ["is an object, not an array", () => json({ rows: [listed(J1)] })],
  ["is null", () => json(null)],
  ["is not JSON", () => new Response("<html>", { status: 200 })],
];

for (const [label, answer] of unreadable) {
  Deno.test(`AC-10: when the list ${label}, the answer is 502 and no delete and no clear is sent`, async () => {
    const w = world({ listAnswer: answer });
    const res = await run(w);
    assertEquals(res, { status: 502, body: { error: "upstream" } });
    assertEquals(w.sent(), [list]);
  });
}
