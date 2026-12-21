import { assert, assertEquals } from "@std/assert";
import { expand, type Occurrence } from "../../../shared/recurrence.ts";
import {
  allDayFireAt,
  dueOccurrences,
  dueReminders,
  fireAt,
  handleSendReminders,
  isDue,
  isServiceRole,
  occurrenceFireAt,
  payloadFor,
  payloadForOccurrence,
  type PushOutcome,
  type PushPayload,
  reminderFireAt,
  type ReminderRow,
  type SendDeps,
  SERIES_QUERY,
  type Subscription,
  WINDOW_MS,
} from "./handler.ts";
import type {
  OccurrenceReminder,
  OverrideRow,
  SeriesReminderRow,
  SeriesRow,
} from "./materialise.ts";
import { plan } from "./materialise.ts";

// CAL-028 Contract Block 2 (AC-1 to AC-4). Same seam as capture/handler_test:
// every outbound call goes through deps.fetch, answered from a routing table
// keyed by "METHOD url" - the FULL url, query string included, because the
// query string is where the Contract pins the server-side filters (soft-deleted
// reminder, soft-deleted event, recurring template). The url is compared after
// decodeURIComponent, so whether the implementation percent-encodes `,()!:` is
// its own choice; the parameters and their order are not. A url the table does
// not hold is RECORDED as unexpected and then thrown, so a swallowed throw still
// fails the test.
//
// Every value is read out of the Contract, never calibrated: the 5-minute
// window, the status codes and error strings, the query strings, the PATCH body
// and headers, the log line.

const SUPABASE_URL = "http://127.0.0.1:54321";
const SERVICE_KEY = "service-key-test-7d1e";
const FN_URL = `${SUPABASE_URL}/functions/v1/send-reminders`;

/** `now` for every scenario: 2026-11-03 09:00:00.000 UTC. */
const NOW = new Date("2026-11-03T09:00:00.000Z");
const MIN = 60_000;

const CANDIDATES = `GET ${SUPABASE_URL}/rest/v1/reminders` +
  "?select=id,minutes_before,sent_at,event:events!inner(id,title,starts_at,all_day,location,start_date,start_tz,details,kind:kinds(template,deleted_at))" +
  "&deleted_at=is.null&occurrence_date=is.null&event.deleted_at=is.null&event.recurrence=is.null";
/** CAL-029 Block 4 step 1: the series read, verbatim. */
const SERIES_QUERY_TEXT =
  "select=id,title,kind_id,starts_at,ends_at,all_day,location,notes,recurrence,start_date,end_date,start_tz,details,kind:kinds(template,deleted_at)," +
  "reminders(id,minutes_before,sent_at,occurrence_date,deleted_at)," +
  "event_overrides(occurrence_date,cancelled,title,kind_id,starts_at,ends_at,all_day,location,notes,start_date,end_date,start_tz,details,kind:kinds(template,deleted_at))" +
  "&deleted_at=is.null&recurrence=not.is.null";
const SERIES = `GET ${SUPABASE_URL}/rest/v1/events?${SERIES_QUERY_TEXT}`;
/** CAL-029 Block 4 step 2: the materialisation POST. */
const MATERIALISE =
  `POST ${SUPABASE_URL}/rest/v1/reminders?on_conflict=event_id,occurrence_date`;
const SUBSCRIPTIONS =
  `GET ${SUPABASE_URL}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth`;
const patchKey = (id: string) =>
  `PATCH ${SUPABASE_URL}/rest/v1/reminders?id=eq.${id}`;
const deleteKey = (id: string) =>
  `DELETE ${SUPABASE_URL}/rest/v1/push_subscriptions?id=eq.${id}`;

// ---------------------------------------------------------------- JWTs

function b64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function jwt(claims: unknown): string {
  return [
    b64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    b64url(JSON.stringify(claims)),
    "c2lnbmF0dXJlLW5vdC1jaGVja2Vk",
  ].join(".");
}

/**
 * The shape of a real Supabase service-role JWT. The `n` claim is chosen so
 * the middle segment contains a base64url-only character (`_`) and needs
 * padding restored (length % 4 != 0): a decoder that uses plain `atob` on the
 * segment as-is fails here, which is the point.
 */
const SERVICE_CLAIMS = {
  iss: "supabase-demo",
  role: "service_role",
  exp: 1983812996,
  n: "???>",
};
const SERVICE_JWT = jwt(SERVICE_CLAIMS);
const SERVICE_MIDDLE = SERVICE_JWT.split(".")[1]!;

Deno.test("the test's service-role JWT exercises base64url and missing padding", () => {
  assert(
    SERVICE_MIDDLE.includes("_") || SERVICE_MIDDLE.includes("-"),
    `middle segment ${SERVICE_MIDDLE} has no base64url-only character`,
  );
  assert(SERVICE_MIDDLE.length % 4 !== 0, "middle segment needs no padding");
});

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

// ---------------------------------------------------------------- fixtures

function row(
  id: string,
  startsAt: string,
  minutesBefore: number,
  sentAt: string | null = null,
  event: Partial<ReminderRow["event"]> = {},
): ReminderRow {
  return {
    id,
    minutes_before: minutesBefore,
    sent_at: sentAt,
    event: {
      id: `evt-${id}`,
      title: `Title ${id}`,
      starts_at: startsAt,
      all_day: false,
      location: null,
      ...event,
    },
  };
}

function sub(id: string): Subscription {
  return {
    id,
    endpoint: `https://push.example.test/${id}`,
    p256dh: `p256dh-${id}`,
    auth: `auth-${id}`,
  };
}

// PostgREST returns timestamptz as "+00:00", which is what the rows carry.
/** fire_at 08:54 - due 6 minutes ago: EXCLUDED (the window's lower bound). */
const R_6_AGO = row("r-6-ago", "2026-11-03T09:09:00+00:00", 15);
/** fire_at 09:01 - due in 1 minute: EXCLUDED. */
const R_IN_1 = row("r-in-1", "2026-11-03T09:16:00+00:00", 15);
/** fire_at 08:58, sent at 08:58:05 - already sent for this fire_at: EXCLUDED. */
const R_SENT = row(
  "r-sent",
  "2026-11-03T09:13:00+00:00",
  15,
  "2026-11-03T08:58:05.000+00:00",
);
/**
 * fire_at was 08:48 and it was sent at 08:48:10; the event then moved 10 min
 * later, so fire_at is 08:58 and sent_at < fire_at - 5 min: INCLUDED again.
 */
const R_MOVED = row(
  "r-moved",
  "2026-11-03T09:13:00+00:00",
  15,
  "2026-11-03T08:48:10.000+00:00",
);
/** fire_at 08:56 - due 4 minutes ago: INCLUDED. */
const R_4_AGO = row("r-4-ago", "2026-11-03T09:11:00+00:00", 15);
/** fire_at 09:00 - due exactly now: INCLUDED (upper bound closed). */
const R_NOW = row("r-now", "2026-11-03T09:10:00+00:00", 10);
/** fire_at 08:55 - due exactly 5 minutes ago: INCLUDED (lower bound closed). */
const R_5_AGO = row("r-5-ago", "2026-11-03T09:00:00+00:00", 5);
/** All day, local midnight (London = UTC on this date), -540: fires 09:00. */
const R_ALL_DAY = row("r-all-day", "2026-11-03T00:00:00+00:00", -540, null, {
  all_day: true,
});

/** The whole AC-2 control set, in the order the read returns it. */
const CONTROL_SET = [
  R_6_AGO,
  R_IN_1,
  R_SENT,
  R_MOVED,
  R_4_AGO,
  R_NOW,
  R_5_AGO,
  R_ALL_DAY,
];
const CONTROL_DUE = [R_MOVED, R_4_AGO, R_NOW, R_5_AGO, R_ALL_DAY];

// ---------------------------------------------------------------- the world

type Call = {
  key: string;
  method: string;
  url: string;
  headers: Headers;
  body: string;
};
type Route = (call: Call) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type WorldOptions = {
  reminders?: ReminderRow[];
  candidates?: Route;
  subscriptions?: Subscription[];
  subscriptionsRoute?: Route;
  /** Outcomes per subscription id, consumed in order; exhausted means "sent". */
  outcomes?: Record<string, PushOutcome[]>;
  deleteRoute?: Route;
  /** CAL-086: the `sent_at` PATCH per reminder id; a 204 when absent. */
  patchRoutes?: Record<string, Route>;
  sendPush?: null;
  /** CAL-029: the series read's rows; every run answers it, `[]` by default. */
  series?: SeriesRow[];
  seriesRoute?: Route;
  /** CAL-029: the materialisation POST; 201 with no body by default. */
  materialiseRoute?: Route;
  /** CAL-029: `now` for the run; NOW by default. */
  now?: Date;
};

function world(opts: WorldOptions = {}) {
  const calls: Call[] = [];
  const unexpected: string[] = [];
  const pushes: { sub: Subscription; payload: PushPayload }[] = [];
  const log: string[] = [];
  /** fetches and pushes interleaved, in the order they happened */
  const timeline: string[] = [];
  const env: Record<string, string> = {
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  };
  const subs = opts.subscriptions ?? [sub("sub-a")];
  const routes: Record<string, Route> = {
    [CANDIDATES]: opts.candidates ?? (() => json(opts.reminders ?? [])),
    [SUBSCRIPTIONS]: opts.subscriptionsRoute ?? (() => json(subs)),
    [SERIES]: opts.seriesRoute ?? (() => json(opts.series ?? [])),
    [MATERIALISE]: opts.materialiseRoute ??
      (() => new Response(null, { status: 201 })),
  };
  const patchRoute = (id: string): Route =>
    opts.patchRoutes?.[id] ?? (() => new Response(null, { status: 204 }));
  for (const r of opts.reminders ?? []) {
    routes[patchKey(r.id)] = patchRoute(r.id);
  }
  for (const s of opts.series ?? []) {
    for (const r of s.reminders) {
      routes[patchKey(r.id)] = patchRoute(r.id);
    }
  }
  for (const s of subs) {
    routes[deleteKey(s.id)] = opts.deleteRoute ??
      (() => new Response(null, { status: 204 }));
  }
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = decodeURIComponent(req.url);
    const key = `${req.method} ${url}`;
    const call: Call = {
      key,
      method: req.method,
      url,
      headers: req.headers,
      body: await req.text(),
    };
    calls.push(call);
    timeline.push(key);
    const route = routes[key];
    if (route === undefined) {
      unexpected.push(key);
      throw new Error(`unexpected fetch ${key}`);
    }
    return await route(call);
  }) as typeof globalThis.fetch;
  const queues: Record<string, PushOutcome[]> = {};
  for (const [id, list] of Object.entries(opts.outcomes ?? {})) {
    queues[id] = [...list];
  }
  const sendPush = async (
    s: Subscription,
    payload: PushPayload,
  ): Promise<PushOutcome> => {
    pushes.push({ sub: s, payload });
    timeline.push(`push ${s.id} ${payload.eventId}`);
    await Promise.resolve();
    return queues[s.id]?.shift() ?? { status: "sent" };
  };
  const deps: SendDeps = {
    fetch,
    env: (n: string) => env[n],
    now: () => new Date((opts.now ?? NOW).getTime()),
    sendPush: opts.sendPush === null ? null : sendPush,
    log: (line: string) => {
      log.push(line);
    },
  };
  return {
    deps,
    calls,
    unexpected,
    pushes,
    log,
    timeline,
    keys: () => calls.map((c) => c.key),
    only: (key: string) => {
      const found = calls.filter((c) => c.key === key);
      assertEquals(found.length, 1, `expected exactly one ${key}`);
      return found[0]!;
    },
  };
}

async function run(w: ReturnType<typeof world>, req: Request = request()) {
  const res = await handleSendReminders(req, w.deps);
  assert(
    (res.headers.get("content-type") ?? "").startsWith("application/json"),
    `response ${res.status} has content-type ${
      res.headers.get("content-type")
    }`,
  );
  const body = await res.json();
  assertEquals(w.unexpected, [], "the handler fetched a URL nobody expected");
  return { status: res.status, body };
}

function assertServiceHeaders(call: Call) {
  assertEquals(
    call.headers.get("apikey"),
    SERVICE_KEY,
    `${call.key} without the service key as apikey`,
  );
  assertEquals(
    call.headers.get("authorization"),
    `Bearer ${SERVICE_KEY}`,
    `${call.key} without the service key as bearer`,
  );
}

// ================================================================ AC-1

Deno.test("AC-1: isServiceRole is true only for a bearer JWT whose role claim is exactly service_role", () => {
  assertEquals(isServiceRole(request()), true);
  assertEquals(isServiceRole(request(`bearer ${SERVICE_JWT}`)), true);
  assertEquals(isServiceRole(request(null)), false, "no authorization header");
  assertEquals(
    isServiceRole(request(`Basic ${SERVICE_JWT}`)),
    false,
    "not a bearer scheme",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${jwt({ role: "authenticated" })}`)),
    false,
    "role authenticated",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${jwt({ role: "anon" })}`)),
    false,
    "role anon",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${jwt({ role: "service_role " })}`)),
    false,
    "role with a trailing space is not exactly service_role",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${jwt({ roles: ["service_role"] })}`)),
    false,
    "no role claim",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${jwt(["service_role"])}`)),
    false,
    "payload is an array, not an object",
  );
  assertEquals(
    isServiceRole(request("Bearer aGVhZGVy.!!!not-base64!!!.c2ln")),
    false,
    "middle segment is not base64url",
  );
  assertEquals(
    isServiceRole(request(`Bearer aGVhZGVy.${b64url("not json")}.c2ln`)),
    false,
    "middle segment is not JSON",
  );
  assertEquals(
    isServiceRole(request("Bearer service_role")),
    false,
    "a token with no segments",
  );
});

// CAL-085: the base64url spellings and the three-segment rule, each pinned by
// a fixture whose own property is asserted first.

const CAL085_HEAD = SERVICE_JWT.split(".")[0]!;
const CAL085_ROLE_ONLY = b64url(JSON.stringify({ role: "service_role" }));

Deno.test("CAL-085 AC-1: a service-role JWT whose middle segment has '-' and no '_' is service role and answers 200, not 401", async () => {
  const token = jwt({ ...SERVICE_CLAIMS, n: "~~~>" });
  const middle = token.split(".")[1]!;
  assert(middle.includes("-"), `middle segment ${middle} has no '-'`);
  assert(!middle.includes("_"), `middle segment ${middle} has a '_'`);
  assertEquals(
    isServiceRole(request(`Bearer ${token}`)),
    true,
    "a '-' in the middle segment is not decoded as base64url '+'",
  );
  const { status } = await run(
    world({ reminders: [R_NOW] }),
    request(`Bearer ${token}`),
  );
  assertEquals(status, 200, "a service-role run with a '-' was refused");
});

Deno.test("CAL-085 AC-2: a service-role JWT whose middle segment has length % 4 = 3 is service role (one '=' of padding restored)", () => {
  const token = jwt({ ...SERVICE_CLAIMS, n: "ab" });
  const middle = token.split(".")[1]!;
  assertEquals(
    middle.length % 4,
    3,
    `middle segment ${middle} does not have length % 4 = 3`,
  );
  assertEquals(
    isServiceRole(request(`Bearer ${token}`)),
    true,
    "a middle segment of length % 4 = 3 is not padded correctly",
  );
});

async function assertSegmentCountRefused(token: string, segments: number) {
  const parts = token.split(".");
  assertEquals(parts.length, segments, `${token} has ${parts.length} segments`);
  assertEquals(parts[1], CAL085_ROLE_ONLY, "second segment is not the payload");
  assertEquals(
    CAL085_ROLE_ONLY,
    "eyJyb2xlIjoic2VydmljZV9yb2xlIn0",
    "the AC-3 payload segment is not the measured one",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${CAL085_HEAD}.${CAL085_ROLE_ONLY}.c2ln`)),
    true,
    "positive control: the same payload in a three-segment token is service role",
  );
  assertEquals(
    isServiceRole(request(`Bearer ${token}`)),
    false,
    `a ${segments}-segment token was accepted as service role`,
  );
  const w = world({ reminders: [R_NOW] });
  const { status, body } = await run(w, request(`Bearer ${token}`));
  assertEquals(status, 401, `a ${segments}-segment token was not refused`);
  assertEquals(body, { error: "unauthorized" });
  assertEquals(
    w.keys(),
    [],
    `a ${segments}-segment token read before refusing`,
  );
  assertEquals(w.pushes.length, 0);
}

Deno.test("CAL-085 AC-3: a two-segment token whose second segment is a service_role payload is not service role, 401 and fetches nothing", async () => {
  await assertSegmentCountRefused(`${CAL085_HEAD}.${CAL085_ROLE_ONLY}`, 2);
});

Deno.test("CAL-085 AC-3: a four-segment token whose second segment is a service_role payload is not service role, 401 and fetches nothing", async () => {
  await assertSegmentCountRefused(
    `${CAL085_HEAD}.${CAL085_ROLE_ONLY}.c2ln.c2ln`,
    4,
  );
});

Deno.test("AC-1: a request with no bearer token is 401 unauthorized and fetches nothing", async () => {
  const w = world({ reminders: [R_NOW] });
  const { status, body } = await run(w, request(null));
  assertEquals(status, 401);
  assertEquals(body, { error: "unauthorized" });
  assertEquals(w.keys(), [], "it read before refusing");
  assertEquals(w.pushes.length, 0);
});

Deno.test("AC-1: a signed-in user's JWT (role authenticated) is 401 and fetches nothing", async () => {
  const w = world({ reminders: [R_NOW] });
  const { status, body } = await run(
    w,
    request(`Bearer ${jwt({ role: "authenticated", sub: "u-1" })}`),
  );
  assertEquals(status, 401);
  assertEquals(body, { error: "unauthorized" });
  assertEquals(w.keys(), []);
  assertEquals(w.pushes.length, 0);
});

Deno.test("AC-1: a malformed token is 401 and fetches nothing", async () => {
  for (
    const auth of [
      "Bearer aGVhZGVy.!!!not-base64!!!.c2ln",
      `Bearer aGVhZGVy.${b64url("{role: service_role}")}.c2ln`,
      "Bearer onlyonesegment",
    ]
  ) {
    const w = world({ reminders: [R_NOW] });
    const { status, body } = await run(w, request(auth));
    assertEquals(status, 401, `${auth} was not refused`);
    assertEquals(body, { error: "unauthorized" });
    assertEquals(w.keys(), [], `${auth} read before refusing`);
  }
});

Deno.test("AC-1: the token is checked before the method - a GET without service role is 401, not 405", async () => {
  const w = world();
  const { status } = await run(
    w,
    request(`Bearer ${jwt({ role: "authenticated" })}`, "GET"),
  );
  assertEquals(status, 401);
  assertEquals(w.keys(), []);
});

Deno.test("step 2: a service-role GET is 405 method and fetches nothing", async () => {
  const w = world({ reminders: [R_NOW] });
  const { status, body } = await run(w, request(undefined, "GET"));
  assertEquals(status, 405);
  assertEquals(body, { error: "method" });
  assertEquals(w.keys(), []);
});

Deno.test("step 3: with no VAPID sender the function is 503 and reads nothing, so nothing is marked sent", async () => {
  const w = world({ reminders: [R_NOW], sendPush: null });
  const { status, body } = await run(w);
  assertEquals(status, 503);
  assertEquals(body, { error: "vapid not configured" });
  assertEquals(
    w.keys(),
    [],
    "it read or marked a reminder while misconfigured",
  );
});

Deno.test("step 3: the method is checked before the VAPID sender - a GET with no sender is 405", async () => {
  const w = world({ sendPush: null });
  const { status } = await run(w, request(undefined, "GET"));
  assertEquals(status, 405);
  assertEquals(w.keys(), []);
});

// ================================================================ AC-2

Deno.test("AC-2: WINDOW_MS is five minutes", () => {
  assertEquals(WINDOW_MS, 5 * 60_000);
});

Deno.test("AC-2: fireAt is starts_at minus minutes_before; a negative minutes_before fires after the start", () => {
  assertEquals(
    fireAt("2026-11-03T09:15:00+00:00", 15).toISOString(),
    "2026-11-03T09:00:00.000Z",
  );
  assertEquals(
    fireAt("2026-11-03T09:15:00+00:00", 0).toISOString(),
    "2026-11-03T09:15:00.000Z",
  );
  assertEquals(
    fireAt("2026-11-03T00:00:00+00:00", -540).toISOString(),
    "2026-11-03T09:00:00.000Z",
    "an all-day reminder at -540 fires at 09:00 on the day",
  );
  assertEquals(
    fireAt("2026-11-03T10:00:00+01:00", 1440).toISOString(),
    "2026-11-02T09:00:00.000Z",
    "an offset is honoured and a day before crosses the date",
  );
});

Deno.test("AC-2: isDue is the closed window [now - 5 min, now], re-armed only when sent_at < fire_at - 5 min", () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  const iso = (ms: number) => at(ms).toISOString();
  // never sent
  assertEquals(isDue(at(0), null, NOW), true, "due exactly now");
  assertEquals(isDue(at(-4 * MIN), null, NOW), true, "due 4 minutes ago");
  assertEquals(isDue(at(-5 * MIN), null, NOW), true, "due exactly 5 min ago");
  assertEquals(isDue(at(-5 * MIN - 1), null, NOW), false, "5 min + 1 ms ago");
  assertEquals(isDue(at(-6 * MIN), null, NOW), false, "due 6 minutes ago");
  assertEquals(isDue(at(1), null, NOW), false, "due in 1 ms");
  assertEquals(isDue(at(MIN), null, NOW), false, "due in 1 minute");
  // sent
  const fire = -2 * MIN;
  assertEquals(
    isDue(at(fire), iso(fire + 5_000), NOW),
    false,
    "sent just after this fire_at",
  );
  assertEquals(
    isDue(at(fire), iso(fire - 5 * MIN), NOW),
    false,
    "sent exactly fire_at - 5 min is not strictly before it",
  );
  assertEquals(
    isDue(at(fire), iso(fire - 5 * MIN - 1), NOW),
    true,
    "sent 1 ms before fire_at - 5 min is re-armed",
  );
  assertEquals(
    isDue(at(fire), iso(fire - 10 * MIN), NOW),
    true,
    "sent before the event moved 10 min later",
  );
  assertEquals(
    isDue(at(-6 * MIN), iso(-30 * MIN), NOW),
    false,
    "re-armed but outside the window",
  );
});

Deno.test("AC-2: dueReminders keeps exactly the due rows of the control set, in order", () => {
  assertEquals(
    dueReminders(CONTROL_SET, NOW).map((r: ReminderRow) => r.id),
    CONTROL_DUE.map((r) => r.id),
  );
  assertEquals(dueReminders([], NOW), []);
});

Deno.test("AC-2: the candidates are one read whose query filters out soft-deleted reminders, soft-deleted events, occurrences and recurring templates", async () => {
  const w = world({ reminders: [] });
  await run(w);
  const call = w.only(CANDIDATES);
  assertServiceHeaders(call);
  assertEquals(
    call.url,
    `${SUPABASE_URL}/rest/v1/reminders` +
      "?select=id,minutes_before,sent_at,event:events!inner(id,title,starts_at,all_day,location,start_date,start_tz,details,kind:kinds(template,deleted_at))" +
      "&deleted_at=is.null&occurrence_date=is.null&event.deleted_at=is.null&event.recurrence=is.null",
  );
});

Deno.test("AC-2: in the control set only the due reminders are pushed and marked; 6 min ago, in 1 min and already-sent are not", async () => {
  const w = world({ reminders: CONTROL_SET, subscriptions: [sub("sub-a")] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 5,
    sent: 5,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(
    w.pushes.map((p) => p.payload.eventId),
    CONTROL_DUE.map((r) => r.event.id),
  );
  const patched = w.calls.filter((c) => c.method === "PATCH").map((c) => c.key);
  assertEquals(patched, CONTROL_DUE.map((r) => patchKey(r.id)));
  for (const excluded of [R_6_AGO, R_IN_1, R_SENT]) {
    assert(
      !w.pushes.some((p) => p.payload.eventId === excluded.event.id),
      `${excluded.id} was pushed`,
    );
    assert(!patched.includes(patchKey(excluded.id)), `${excluded.id} marked`);
  }
});

Deno.test("step 5: no due reminder is 200 with zero counts and no read after the series read - no subscriptions read", async () => {
  const w = world({ reminders: [R_6_AGO, R_IN_1, R_SENT] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.keys(), [CANDIDATES, SERIES]);
  assertEquals(w.pushes.length, 0);
});

Deno.test("step 4: a failing candidates read is 502 upstream and the series is not read and nothing is pushed or marked", async () => {
  const cases: [string, Route][] = [
    ["a 500", () => json({ message: "boom" }, 500)],
    ["a 401", () => json({ message: "JWT expired" }, 401)],
    ["a throw", () => {
      throw new TypeError("connection refused");
    }],
    ["an object body", () => json({ rows: [] })],
    ["a non-JSON body", () => new Response("<html>", { status: 200 })],
  ];
  for (const [label, candidates] of cases) {
    const w = world({ reminders: [R_NOW], candidates });
    const res = await handleSendReminders(request(), w.deps);
    assertEquals(res.status, 502, `${label} was not a 502`);
    assertEquals(await res.json(), { error: "upstream" }, label);
    assertEquals(w.keys(), [CANDIDATES], `${label}: read or marked further`);
    assertEquals(w.pushes.length, 0, label);
  }
});

Deno.test("step 6: a failing subscriptions read is 502 upstream and the due reminder is not marked", async () => {
  const cases: [string, Route][] = [
    ["a 500", () => json({ message: "boom" }, 500)],
    ["a throw", () => {
      throw new TypeError("connection refused");
    }],
    ["an object body", () => json({ id: "sub-a" })],
  ];
  for (const [label, subscriptionsRoute] of cases) {
    const w = world({ reminders: [R_NOW], subscriptionsRoute });
    const res = await handleSendReminders(request(), w.deps);
    assertEquals(res.status, 502, `${label} was not a 502`);
    assertEquals(await res.json(), { error: "upstream" }, label);
    assertEquals(w.keys(), [CANDIDATES, SERIES, SUBSCRIPTIONS], label);
    assertEquals(w.pushes.length, 0, label);
  }
});

// ================================================================ AC-3

Deno.test("AC-3: payloadFor is the five fields, startsAt as stored, an empty location as null", () => {
  const base = row("r-1", "2026-11-03T09:15:00+00:00", 15, null, {
    id: "evt-1",
    title: "Dentist",
    location: "12 High Street",
  });
  assertEquals(payloadFor(base), {
    eventId: "evt-1",
    title: "Dentist",
    startsAt: "2026-11-03T09:15:00+00:00",
    allDay: false,
    location: "12 High Street",
    startTz: null,
  });
  assertEquals(
    payloadFor({ ...base, event: { ...base.event, location: "" } }),
    {
      eventId: "evt-1",
      title: "Dentist",
      startsAt: "2026-11-03T09:15:00+00:00",
      allDay: false,
      location: null,
      startTz: null,
    },
  );
  assertEquals(
    payloadFor({ ...base, event: { ...base.event, location: null } }).location,
    null,
  );
  assertEquals(
    payloadFor({ ...base, event: { ...base.event, all_day: true } }).allDay,
    true,
  );
});

Deno.test("AC-3: one due reminder, two subscriptions - two pushes in order with the same payload, then ONE PATCH of sent_at", async () => {
  const r = row("r-1", "2026-11-03T09:10:00+00:00", 10, null, {
    id: "evt-1",
    title: "Dentist",
    location: "",
  });
  const subs = [sub("sub-a"), sub("sub-b")];
  const w = world({ reminders: [r], subscriptions: subs });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 2,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  const expected: PushPayload = {
    eventId: "evt-1",
    title: "Dentist",
    startsAt: "2026-11-03T09:10:00+00:00",
    allDay: false,
    location: null,
    startTz: null,
  };
  assertEquals(w.pushes, [
    { sub: subs[0]!, payload: expected },
    { sub: subs[1]!, payload: expected },
  ]);
  assertEquals(w.timeline, [
    CANDIDATES,
    SERIES,
    SUBSCRIPTIONS,
    "push sub-a evt-1",
    "push sub-b evt-1",
    patchKey("r-1"),
  ]);
  const patch = w.only(patchKey("r-1"));
  assertServiceHeaders(patch);
  assertServiceHeaders(w.only(SUBSCRIPTIONS));
  assertEquals(patch.headers.get("prefer"), "return=minimal");
  assertEquals(patch.headers.get("content-type"), "application/json");
  assertEquals(JSON.parse(patch.body), { sent_at: NOW.toISOString() });
});

Deno.test("AC-3: with zero subscriptions nothing is pushed and the reminder is still marked sent", async () => {
  const w = world({ reminders: [R_NOW], subscriptions: [] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.pushes.length, 0);
  assertEquals(w.keys(), [
    CANDIDATES,
    SERIES,
    SUBSCRIPTIONS,
    patchKey(R_NOW.id),
  ]);
  assertEquals(JSON.parse(w.only(patchKey(R_NOW.id)).body), {
    sent_at: NOW.toISOString(),
  });
});

Deno.test("AC-3: two due reminders are sent in response order, each marked before the next one's pushes", async () => {
  const w = world({
    reminders: [R_4_AGO, R_NOW],
    subscriptions: [sub("sub-a"), sub("sub-b")],
  });
  const { body } = await run(w);
  assertEquals(body, {
    due: 2,
    sent: 4,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.timeline, [
    CANDIDATES,
    SERIES,
    SUBSCRIPTIONS,
    `push sub-a ${R_4_AGO.event.id}`,
    `push sub-b ${R_4_AGO.event.id}`,
    patchKey(R_4_AGO.id),
    `push sub-a ${R_NOW.event.id}`,
    `push sub-b ${R_NOW.event.id}`,
    patchKey(R_NOW.id),
  ]);
});

// ================================================================ AC-4

for (const code of [410, 404] as const) {
  Deno.test(`AC-4: a push answered ${code} deletes that subscription once, is not pushed again this run, and the reminders are still marked`, async () => {
    const w = world({
      reminders: [R_4_AGO, R_NOW],
      subscriptions: [sub("sub-a"), sub("sub-b")],
      // answers gone on EVERY attempt: a second attempt would be a second gone
      outcomes: {
        "sub-a": [
          { status: "gone", code },
          { status: "gone", code },
        ],
      },
    });
    const { status, body } = await run(w);
    assertEquals(status, 200);
    assertEquals(body, {
      due: 2,
      sent: 2,
      pruned: 1,
      failed: 0,
      materialised: 0,
    });
    assertEquals(
      w.pushes.filter((p) => p.sub.id === "sub-a").length,
      1,
      "the gone subscription was pushed again in the same run",
    );
    assertEquals(
      w.pushes.filter((p) => p.sub.id === "sub-b").map((p) =>
        p.payload.eventId
      ),
      [R_4_AGO.event.id, R_NOW.event.id],
    );
    const deletes = w.calls.filter((c) => c.method === "DELETE");
    assertEquals(deletes.map((c) => c.key), [deleteKey("sub-a")]);
    assertServiceHeaders(deletes[0]!);
    assertEquals(
      w.calls.filter((c) => c.method === "PATCH").map((c) => c.key),
      [patchKey(R_4_AGO.id), patchKey(R_NOW.id)],
    );
    assert(
      w.timeline.indexOf(deleteKey("sub-a")) > w.timeline.indexOf(
        `push sub-a ${R_4_AGO.event.id}`,
      ),
      "deleted before it was answered gone",
    );
  });
}

Deno.test("AC-4: any other failure keeps the subscription, logs its id, code and message, and it is pushed for the next reminder", async () => {
  const w = world({
    reminders: [R_4_AGO, R_NOW],
    subscriptions: [sub("sub-a"), sub("sub-b")],
    outcomes: {
      "sub-a": [{ status: "failed", code: 500, message: "Internal Error" }],
    },
  });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 2,
    sent: 3,
    pruned: 0,
    failed: 1,
    materialised: 0,
  });
  assertEquals(w.calls.filter((c) => c.method === "DELETE"), []);
  assertEquals(
    w.pushes.filter((p) => p.sub.id === "sub-a").map((p) => p.payload.eventId),
    [R_4_AGO.event.id, R_NOW.event.id],
  );
  assertEquals(
    w.log.filter((l) => l.includes("sub-a")),
    ["send-reminders: push to sub-a failed: 500 Internal Error"],
  );
  assertEquals(
    w.calls.filter((c) => c.method === "PATCH").map((c) => c.key),
    [patchKey(R_4_AGO.id), patchKey(R_NOW.id)],
  );
});

Deno.test("AC-4: counts over a mixed run - sent, failed, and pruned counting distinct subscriptions", async () => {
  const w = world({
    reminders: [R_4_AGO, R_NOW],
    subscriptions: [sub("sub-a"), sub("sub-b"), sub("sub-c")],
    outcomes: {
      "sub-a": [{ status: "gone", code: 410 }],
      "sub-b": [{ status: "failed", code: null, message: "network down" }],
      "sub-c": [{ status: "sent" }, { status: "gone", code: 404 }],
    },
  });
  const { body } = await run(w);
  // r1: a gone, b failed, c sent; r2: b sent, c gone
  assertEquals(body, {
    due: 2,
    sent: 2,
    pruned: 2,
    failed: 1,
    materialised: 0,
  });
  assertEquals(
    w.calls.filter((c) => c.method === "DELETE").map((c) => c.key),
    [deleteKey("sub-a"), deleteKey("sub-c")],
  );
});

Deno.test("AC-4: a DELETE that fails is logged and changes neither the response nor the marking", async () => {
  const cases: [string, Route][] = [
    ["a 500", () => json({ message: "boom" }, 500)],
    ["a throw", () => {
      throw new TypeError("connection reset");
    }],
  ];
  for (const [label, deleteRoute] of cases) {
    const w = world({
      reminders: [R_NOW],
      subscriptions: [sub("sub-a"), sub("sub-b")],
      outcomes: { "sub-a": [{ status: "gone", code: 410 }] },
      deleteRoute,
    });
    const res = await handleSendReminders(request(), w.deps);
    assertEquals(res.status, 200, label);
    assertEquals(
      await res.json(),
      { due: 1, sent: 1, pruned: 1, failed: 0, materialised: 0 },
      `${label}: the response differs from a successful delete`,
    );
    assertEquals(
      w.calls.filter((c) => c.method === "DELETE").length,
      1,
      label,
    );
    assertEquals(w.only(patchKey(R_NOW.id)).method, "PATCH", label);
    assert(
      w.log.some((l) => l.includes("sub-a")),
      `${label}: the failed delete was not logged with the subscription id`,
    );
  }
});

// ================================================================ CAL-086
//
// CAL-086 Contract Block 2: the run's failure lines, compared whole. Every log
// line is a literal read out of the criteria, never built from the handler's
// template, and `w.log` is compared as an array with assertEquals.

Deno.test("CAL-086 AC-1: a sent_at PATCH that throws is logged by reminder id and the next reminder is still pushed and marked", async () => {
  const w = world({
    reminders: [R_4_AGO, R_NOW],
    subscriptions: [sub("sub-086-ok")],
    patchRoutes: {
      "r-4-ago": () => {
        throw new TypeError("connection reset");
      },
    },
  });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 2,
    sent: 2,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(
    w.timeline,
    [
      CANDIDATES,
      SERIES,
      SUBSCRIPTIONS,
      "push sub-086-ok " + R_4_AGO.event.id,
      patchKey("r-4-ago"),
      "push sub-086-ok " + R_NOW.event.id,
      patchKey("r-now"),
    ],
    "the second reminder was not pushed and then marked after the first PATCH threw",
  );
  assertEquals(
    w.log,
    ["send-reminders: marking reminder r-4-ago sent failed: connection reset"],
    "the thrown sent_at PATCH was not logged as exactly one line naming the reminder",
  );
});

Deno.test("CAL-086 AC-2: a gone subscription whose DELETE answers 204 logs nothing", async () => {
  const w = world({
    reminders: [R_NOW],
    subscriptions: [sub("sub-086-gone")],
    outcomes: { "sub-086-gone": [{ status: "gone", code: 410 }] },
  });
  const { status, body } = await run(w);
  // Positive control: the prune was reached, so an empty log means something.
  assertEquals(
    w.calls.filter((c) => c.method === "DELETE").map((c) => c.key),
    [deleteKey("sub-086-gone")],
    "the run never reached the prune, so its empty log proves nothing",
  );
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 0,
    pruned: 1,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.log, [], "a successful DELETE was logged as a failure");
});

Deno.test("CAL-086 AC-3: a DELETE that throws is logged as exactly its message, not the error's string form", async () => {
  const w = world({
    reminders: [R_NOW],
    subscriptions: [sub("sub-086-reset")],
    outcomes: { "sub-086-reset": [{ status: "gone", code: 410 }] },
    deleteRoute: () => {
      throw new TypeError("connection reset");
    },
  });
  const { status, body } = await run(w);
  assertEquals(
    w.calls.filter((c) => c.method === "DELETE").map((c) => c.key),
    [deleteKey("sub-086-reset")],
  );
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 0,
    pruned: 1,
    failed: 0,
    materialised: 0,
  });
  assertEquals(
    w.log,
    [
      "send-reminders: delete of subscription sub-086-reset failed: connection reset",
    ],
    "the thrown DELETE was not logged as exactly one line with the error's message",
  );
});

// ================================================================ CAL-090
//
// CAL-090 Contract Block 3: a sent_at PATCH that answers non-2xx is logged.
// The log line is a literal read out of AC-1, never built from the handler's
// template, and `w.log` is compared whole with assertEquals.

Deno.test("CAL-090 AC-1: a sent_at PATCH that answers 500 is logged by reminder id and the next reminder is still pushed and marked", async () => {
  const w = world({
    reminders: [R_4_AGO, R_NOW],
    subscriptions: [sub("sub-090-refused")],
    patchRoutes: {
      "r-4-ago": () => new Response(null, { status: 500 }),
      "r-now": () => new Response(null, { status: 204 }),
    },
  });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 2,
    sent: 2,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(
    w.timeline,
    [
      CANDIDATES,
      SERIES,
      SUBSCRIPTIONS,
      "push sub-090-refused " + R_4_AGO.event.id,
      patchKey("r-4-ago"),
      "push sub-090-refused " + R_NOW.event.id,
      patchKey("r-now"),
    ],
    "each reminder was not pushed once and then PATCHed once, the first before the second",
  );
  assertEquals(
    w.log,
    ["send-reminders: marking reminder r-4-ago sent failed: 500"],
    "the refused sent_at PATCH was not logged as exactly one line naming the reminder and its status",
  );
});

Deno.test("CAL-090 AC-2: a sent_at PATCH that answers 200 is a success and logs nothing", async () => {
  const w = world({
    reminders: [R_NOW],
    subscriptions: [sub("sub-090-ok")],
    patchRoutes: {
      "r-now": () => new Response(null, { status: 200 }),
    },
  });
  const { status, body } = await run(w);
  // Positive control: the PATCH was reached, so an empty log means something.
  assertEquals(
    w.calls.filter((c) => c.method === "PATCH").map((c) => c.key),
    [patchKey("r-now")],
    "the run never reached the sent_at PATCH, so its empty log proves nothing",
  );
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 1,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(
    w.log,
    [],
    "a 200 answer to the sent_at PATCH was logged as a failure",
  );
});

Deno.test("CAL-090 R-1: a sent_at PATCH that answers 400 is logged by reminder id", async () => {
  const w = world({
    reminders: [R_NOW],
    subscriptions: [sub("sub-090-bad-request")],
    patchRoutes: {
      "r-now": () => new Response(null, { status: 400 }),
    },
  });
  const { status, body } = await run(w);
  // Positive control: the PATCH was reached, so the log is about that PATCH.
  assertEquals(
    w.calls.filter((c) => c.method === "PATCH").map((c) => c.key),
    [patchKey("r-now")],
    "the run never reached the sent_at PATCH, so its log proves nothing",
  );
  assertEquals(status, 200, "a refused sent_at PATCH changed the run's status");
  assertEquals(
    body,
    {
      due: 1,
      sent: 1,
      pruned: 0,
      failed: 0,
      materialised: 0,
    },
    "a refused sent_at PATCH changed the run's counts",
  );
  assertEquals(
    w.log,
    ["send-reminders: marking reminder r-now sent failed: 400"],
    "a 400 answer to the sent_at PATCH was not logged as exactly one line naming the reminder and its status",
  );
});

// ================================================================ CAL-029
//
// CAL-029 Contract Blocks 3 and 4: the run reads the series after the
// candidates, plans with materialise.ts, POSTs what is missing, then fires the
// plain rows followed by the due materialised rows. Every instant is read out
// of Blocks 5 and 6 or derived from the fixture by hand in a comment; every
// zone is the series' recurrence.tz.

function tmpl(
  id: string,
  minutesBefore: number,
  deletedAt: string | null = null,
): SeriesReminderRow {
  return {
    id,
    minutes_before: minutesBefore,
    sent_at: null,
    occurrence_date: null,
    deleted_at: deletedAt,
  };
}

function mat(
  id: string,
  occurrenceDate: string,
  minutesBefore: number,
  sentAt: string | null = null,
  deletedAt: string | null = null,
): SeriesReminderRow {
  return {
    id,
    minutes_before: minutesBefore,
    sent_at: sentAt,
    occurrence_date: occurrenceDate,
    deleted_at: deletedAt,
  };
}

function ovr(
  occurrenceDate: string,
  fields: Partial<OverrideRow> = {},
): OverrideRow {
  return {
    occurrence_date: occurrenceDate,
    cancelled: false,
    title: null,
    kind_id: null,
    starts_at: null,
    ends_at: null,
    all_day: null,
    location: null,
    notes: null,
    ...fields,
  };
}

function seriesRow(
  fields: Partial<SeriesRow> & Pick<SeriesRow, "id" | "starts_at" | "ends_at">,
): SeriesRow {
  return {
    title: `Title ${fields.id}`,
    kind_id: "kind-1",
    all_day: false,
    location: null,
    notes: null,
    recurrence: { freq: "daily", until: null, tz: "UTC" },
    reminders: [],
    event_overrides: [],
    ...fields,
  };
}

function occurrence(fields: Partial<Occurrence> = {}): Occurrence {
  return {
    seriesId: "s-1",
    occurrenceDate: "2026-11-03",
    title: "Gym",
    kindId: "kind-1",
    startsAt: new Date("2026-11-03T09:10:00.000Z"),
    endsAt: new Date("2026-11-03T10:00:00.000Z"),
    allDay: false,
    location: null,
    notes: null,
    ...fields,
  };
}

function candidate(
  id: string,
  minutesBefore: number,
  sentAt: string | null,
  occ: Occurrence,
): OccurrenceReminder {
  return {
    id,
    minutes_before: minutesBefore,
    sent_at: sentAt,
    occurrence: occ,
  };
}

/**
 * Daily 10:00-11:00Z from Monday 2 November, template 30. At NOW (Tue 09:00Z)
 * the range is [Tue 08:55Z, Thu 09:00Z): Monday's has ended, Tuesday's and
 * Wednesday's are in it, Thursday's starts after the end. Two inserts, none due.
 */
const S_INSERTS = seriesRow({
  id: "s-inserts",
  starts_at: "2026-11-02T10:00:00+00:00",
  ends_at: "2026-11-02T11:00:00+00:00",
  reminders: [tmpl("t-inserts", 30)],
});
const S_INSERTS_BODY = [
  { event_id: "s-inserts", occurrence_date: "2026-11-03", minutes_before: 30 },
  { event_id: "s-inserts", occurrence_date: "2026-11-04", minutes_before: 30 },
];

/**
 * Daily "Gym" 09:10-10:00Z from Monday 2 November, template 30, with Tuesday
 * and Wednesday materialised at 10 minutes. At NOW the occurrences in range
 * are Tuesday's and Wednesday's, both with a row, so nothing is inserted;
 * Tuesday's row fires 09:00 (due now), Wednesday's tomorrow. With the
 * TEMPLATE's 30 minutes Tuesday's would have fired 08:40 - outside the window.
 */
const S_DUE = seriesRow({
  id: "s-due",
  title: "Gym",
  starts_at: "2026-11-02T09:10:00+00:00",
  ends_at: "2026-11-02T10:00:00+00:00",
  location: "Leisure centre",
  reminders: [
    tmpl("t-due", 30),
    mat("m-tue", "2026-11-03", 10),
    mat("m-wed", "2026-11-04", 10),
  ],
});

/** Block 5: weekly 09:00 London from Monday 19 October 2026 (BST). */
const S_LONDON = seriesRow({
  id: "s-london",
  starts_at: "2026-10-19T08:00:00+00:00",
  ends_at: "2026-10-19T09:00:00+00:00",
  recurrence: { freq: "weekly", until: null, tz: "Europe/London" },
  reminders: [tmpl("t-london", 30)],
});

/** What `expand` throws for an unknown zone, read from the expander itself. */
function unknownZoneMessage(tz: string): string {
  try {
    expand(
      {
        id: "probe",
        title: "probe",
        kindId: "k",
        startsAt: new Date("2026-11-02T10:00:00Z"),
        endsAt: new Date("2026-11-02T11:00:00Z"),
        allDay: false,
        location: null,
        notes: null,
        recurrence: { freq: "daily", until: null, tz },
      },
      [],
      { start: NOW, end: new Date(NOW.getTime() + 60 * MIN) },
    );
  } catch (err) {
    return String((err as Error).message);
  }
  throw new Error(`expand accepted the zone ${tz}`);
}

const posts = (w: ReturnType<typeof world>) =>
  w.calls.filter((c) => c.method === "POST");
const patches = (w: ReturnType<typeof world>) =>
  w.calls.filter((c) => c.method === "PATCH").map((c) => c.key);

// ---------------------------------------------------------------- the series read

Deno.test("CAL-029 Block 4: SERIES_QUERY is the series read's query string, verbatim", () => {
  assertEquals(SERIES_QUERY, SERIES_QUERY_TEXT);
});

Deno.test("CAL-029 AC-5: the series read is one GET whose query drops soft-deleted series (deleted_at=is.null) and non-recurring events", async () => {
  const w = world({});
  await run(w);
  const call = w.only(SERIES);
  assertServiceHeaders(call);
  assertEquals(
    call.url,
    `${SUPABASE_URL}/rest/v1/events` +
      "?select=id,title,kind_id,starts_at,ends_at,all_day,location,notes,recurrence,start_date,end_date,start_tz,details,kind:kinds(template,deleted_at)," +
      "reminders(id,minutes_before,sent_at,occurrence_date,deleted_at)," +
      "event_overrides(occurrence_date,cancelled,title,kind_id,starts_at,ends_at,all_day,location,notes,start_date,end_date,start_tz,details,kind:kinds(template,deleted_at))" +
      "&deleted_at=is.null&recurrence=not.is.null",
  );
  assertEquals(
    w.keys(),
    [CANDIDATES, SERIES],
    "the series read is step 5, after the candidates",
  );
});

Deno.test("CAL-029 step 5: a failing series read is 502 upstream before anything is written or pushed", async () => {
  const cases: [string, Route][] = [
    ["a 500", () => json({ message: "boom" }, 500)],
    ["a 401", () => json({ message: "JWT expired" }, 401)],
    ["a throw", () => {
      throw new TypeError("connection refused");
    }],
    ["an object body", () => json({ rows: [] })],
    ["a non-JSON body", () => new Response("<html>", { status: 200 })],
  ];
  for (const [label, seriesRoute] of cases) {
    // a due plain row AND a series with inserts: both must wait for the read
    const w = world({ reminders: [R_NOW], series: [S_INSERTS], seriesRoute });
    const res = await handleSendReminders(request(), w.deps);
    assertEquals(res.status, 502, `${label} was not a 502`);
    assertEquals(await res.json(), { error: "upstream" }, label);
    assertEquals(
      w.keys(),
      [CANDIDATES, SERIES],
      `${label}: wrote or read further`,
    );
    assertEquals(w.pushes.length, 0, `${label}: pushed`);
  }
});

// ---------------------------------------------------------------- AC-1: the POST

Deno.test("CAL-029 AC-1: the missing rows go in ONE POST with on_conflict, ignore-duplicates and the plan as a JSON array", async () => {
  const w = world({ series: [S_INSERTS] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 2,
  });
  assertEquals(
    w.keys(),
    [CANDIDATES, SERIES, MATERIALISE],
    "nothing due: no subscriptions read after the POST",
  );
  const post = w.only(MATERIALISE);
  assertServiceHeaders(post);
  assertEquals(
    post.headers.get("prefer"),
    "resolution=ignore-duplicates,return=minimal",
  );
  assertEquals(post.headers.get("content-type"), "application/json");
  assertEquals(JSON.parse(post.body), S_INSERTS_BODY);
});

Deno.test("CAL-029 AC-1 (Block 6): run at Monday 08:00Z, a weekly 08:30 UTC series materialises one row, Monday's, at the template's 30 minutes", async () => {
  const weekly = seriesRow({
    id: "s-weekly",
    starts_at: "2026-11-02T08:30:00+00:00",
    ends_at: "2026-11-02T09:30:00+00:00",
    recurrence: { freq: "weekly", until: null, tz: "UTC" },
    reminders: [tmpl("t-weekly", 30)],
  });
  const w = world({
    series: [weekly],
    now: new Date("2026-11-02T08:00:00.000Z"),
  });
  const { body } = await run(w);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 1,
  });
  assertEquals(JSON.parse(w.only(MATERIALISE).body), [
    { event_id: "s-weekly", occurrence_date: "2026-11-02", minutes_before: 30 },
  ]);
});

Deno.test("CAL-029 AC-1: a second run, every occurrence already holding a row (one soft-deleted, one sent), makes no POST at all", async () => {
  const again: SeriesRow = {
    ...S_INSERTS,
    reminders: [
      tmpl("t-inserts", 30),
      mat("m-tue", "2026-11-03", 30, null, "2026-11-02T20:00:00+00:00"),
      mat("m-wed", "2026-11-04", 30, "2026-11-02T08:00:00+00:00"),
    ],
  };
  const w = world({ series: [again] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(
    posts(w).map((c) => c.key),
    [],
    "a POST was made with nothing missing",
  );
  assertEquals(w.keys(), [CANDIDATES, SERIES]);
});

Deno.test("CAL-029 AC-1 step 7: a failed POST is logged with the row count and the run still fires what exists", async () => {
  const cases: [string, Route, string][] = [
    ["a 500", () => json({ message: "boom" }, 500), "500"],
    ["a 409", () => json({ message: "conflict" }, 409), "409"],
    ["a throw", () => {
      throw new TypeError("connection refused");
    }, "connection refused"],
  ];
  for (const [label, materialiseRoute, reason] of cases) {
    const w = world({
      reminders: [R_NOW],
      series: [S_INSERTS],
      materialiseRoute,
    });
    const { status, body } = await run(w);
    assertEquals(status, 200, label);
    assertEquals(
      body,
      { due: 1, sent: 1, pruned: 0, failed: 0, materialised: 2 },
      `${label}: materialised is the rows the POST carried`,
    );
    assertEquals(
      w.log,
      [`send-reminders: materialising 2 reminders failed: ${reason}`],
      label,
    );
    assertEquals(
      w.pushes.map((p) => p.payload.eventId),
      [R_NOW.event.id],
      label,
    );
    assertEquals(patches(w), [patchKey(R_NOW.id)], label);
  }
});

// ---------------------------------------------------------------- step 6: skipped

Deno.test("CAL-029 step 6: a malformed recurrence and an unknown zone each log one skipped line, and the next series is still materialised", async () => {
  const bad = seriesRow({
    id: "s-bad",
    starts_at: "2026-11-02T10:00:00+00:00",
    ends_at: "2026-11-02T11:00:00+00:00",
    // CAL-130 AC-5: a rule the scheduler cannot read. "monthly" is a rule now;
    // an interval of 0 is not (today's narrowing parser accepted it).
    recurrence: { freq: "weekly", interval: 0, until: null, tz: "UTC" },
    reminders: [tmpl("t-bad", 30)],
  });
  const mars = seriesRow({
    id: "s-mars",
    starts_at: "2026-11-02T10:00:00+00:00",
    ends_at: "2026-11-02T11:00:00+00:00",
    recurrence: { freq: "daily", until: null, tz: "Mars/Olympus" },
    reminders: [tmpl("t-mars", 30)],
  });
  const message = unknownZoneMessage("Mars/Olympus");
  assert(
    message.includes("Mars/Olympus"),
    `the expander's message: ${message}`,
  );
  const w = world({ series: [bad, mars, S_INSERTS] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(w.log, [
    "send-reminders: series s-bad skipped: recurrence",
    `send-reminders: series s-mars skipped: ${message}`,
  ]);
  assertEquals(JSON.parse(w.only(MATERIALISE).body), S_INSERTS_BODY);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 2,
  });
});

// ---------------------------------------------------------------- AC-3: firing

Deno.test("CAL-029 AC-3: payloadForOccurrence is the series id and the occurrence's fields, startsAt as toISOString, an empty location as null", () => {
  const o = occurrence({
    seriesId: "s-1",
    title: "Gym (late)",
    startsAt: new Date("2026-11-03T10:00:00Z"),
    location: "Pool",
  });
  assertEquals(payloadForOccurrence(candidate("m-1", 30, null, o)), {
    eventId: "s-1",
    title: "Gym (late)",
    startsAt: "2026-11-03T10:00:00.000Z",
    allDay: false,
    location: "Pool",
    startTz: null,
  });
  assertEquals(
    payloadForOccurrence(candidate("m-1", 30, null, { ...o, location: "" }))
      .location,
    null,
  );
  assertEquals(
    payloadForOccurrence(candidate("m-1", 30, null, { ...o, location: null }))
      .location,
    null,
  );
  assertEquals(
    payloadForOccurrence(candidate("m-1", 30, null, { ...o, allDay: true }))
      .allDay,
    true,
  );
});

Deno.test("CAL-029 AC-3: a due materialised row pushes the occurrence's start and the series id, then PATCHes its own row", async () => {
  const subs = [sub("sub-a"), sub("sub-b")];
  const w = world({ series: [S_DUE], subscriptions: subs });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 2,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  const expected: PushPayload = {
    eventId: "s-due",
    title: "Gym",
    startsAt: "2026-11-03T09:10:00.000Z",
    allDay: false,
    location: "Leisure centre",
    startTz: "UTC",
  };
  assertEquals(w.pushes, [
    { sub: subs[0]!, payload: expected },
    { sub: subs[1]!, payload: expected },
  ]);
  assertEquals(w.timeline, [
    CANDIDATES,
    SERIES,
    SUBSCRIPTIONS,
    "push sub-a s-due",
    "push sub-b s-due",
    patchKey("m-tue"),
  ]);
  const patch = w.only(patchKey("m-tue"));
  assertServiceHeaders(patch);
  assertEquals(patch.headers.get("prefer"), "return=minimal");
  assertEquals(JSON.parse(patch.body), { sent_at: NOW.toISOString() });
});

Deno.test("CAL-029 step 8: plain rows fire first in response order, then the materialised rows", async () => {
  const w = world({
    reminders: [R_4_AGO, R_NOW],
    series: [S_DUE],
    subscriptions: [sub("sub-a")],
  });
  const { body } = await run(w);
  assertEquals(body, {
    due: 3,
    sent: 3,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.pushes.map((p) => p.payload.eventId), [
    R_4_AGO.event.id,
    R_NOW.event.id,
    "s-due",
  ]);
  assertEquals(patches(w), [
    patchKey(R_4_AGO.id),
    patchKey(R_NOW.id),
    patchKey("m-tue"),
  ]);
});

// ---------------------------------------------------------------- dueOccurrences

Deno.test("CAL-029: dueOccurrences fires at the occurrence start minus the ROW's minutes_before, in the closed window, in order", () => {
  // NOW 09:00. Starts 09:10: 10 min fires 09:00 (due), 30 min fires 08:40 (not).
  const at0910 = occurrence({ startsAt: new Date("2026-11-03T09:10:00Z") });
  const c10 = candidate("c-10", 10, null, at0910);
  const c30 = candidate("c-30", 30, null, at0910);
  const c14 = candidate("c-14", 14, null, at0910); // 08:56, due
  const c15 = candidate("c-15", 15, null, at0910); // 08:55, due (closed)
  const c16 = candidate("c-16", 16, null, at0910); // 08:54, not
  const c9 = candidate("c-9", 9, null, at0910); // 09:01, not
  assertEquals(
    dueOccurrences([c30, c10, c16, c15, c9, c14], NOW).map((
      c: OccurrenceReminder,
    ) => c.id),
    ["c-10", "c-15", "c-14"],
  );
  assertEquals(dueOccurrences([], NOW), []);
});

Deno.test("CAL-029: dueOccurrences re-arms only when sent_at is before fire_at - 5 min, as isDue", () => {
  const at0910 = occurrence({ startsAt: new Date("2026-11-03T09:10:00Z") });
  const sentJustAfter = candidate(
    "c-a",
    10,
    "2026-11-03T09:00:00.000Z",
    at0910,
  );
  const sentBeforeMove = candidate(
    "c-b",
    10,
    "2026-11-03T08:50:00.000Z",
    at0910,
  );
  assertEquals(
    dueOccurrences([sentJustAfter, sentBeforeMove], NOW).map((
      c: OccurrenceReminder,
    ) => c.id),
    ["c-b"],
  );
});

// ---------------------------------------------------------------- AC-2 at the handler

Deno.test("CAL-029 AC-2: an occurrence moved to 10:00 fires at 09:30, not at the series' 08:30", async () => {
  const moved = seriesRow({
    id: "s-moved",
    title: "Gym",
    starts_at: "2026-11-02T09:00:00+00:00",
    ends_at: "2026-11-02T10:00:00+00:00",
    recurrence: { freq: "weekly", until: null, tz: "UTC" },
    reminders: [tmpl("t-moved", 30), mat("m-mon", "2026-11-02", 30)],
    event_overrides: [ovr("2026-11-02", {
      starts_at: "2026-11-02T10:00:00+00:00",
      ends_at: "2026-11-02T11:00:00+00:00",
    })],
  });
  const early = world({
    series: [moved],
    now: new Date("2026-11-02T08:30:00.000Z"),
  });
  const r1 = await run(early);
  assertEquals(
    r1.body,
    { due: 0, sent: 0, pruned: 0, failed: 0, materialised: 0 },
    "fired at the unmoved 08:30",
  );
  assertEquals(early.pushes.length, 0);

  const late = world({
    series: [moved],
    now: new Date("2026-11-02T09:30:00.000Z"),
  });
  const r2 = await run(late);
  assertEquals(r2.body, {
    due: 1,
    sent: 1,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(late.pushes.map((p) => p.payload), [{
    eventId: "s-moved",
    title: "Gym",
    startsAt: "2026-11-02T10:00:00.000Z",
    allDay: false,
    location: null,
    startTz: "UTC",
  }]);
  assertEquals(patches(late), [patchKey("m-mon")]);
});

Deno.test("CAL-029 AC-2: a cancelled occurrence's materialised row does not fire", async () => {
  const cancelled: SeriesRow = {
    ...S_DUE,
    event_overrides: [ovr("2026-11-03", { cancelled: true })],
  };
  const w = world({ series: [cancelled] });
  const { body } = await run(w);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.pushes.length, 0);
  assertEquals(posts(w).length, 0, "the cancelled occurrence was materialised");
  assertEquals(w.keys(), [CANDIDATES, SERIES]);
});

// ---------------------------------------------------------------- AC-4 at the handler

Deno.test("CAL-029 AC-4: run Saturday 24 October 10:00Z, the 09:00 London series materialises Monday 26 October at 30 minutes", async () => {
  const w = world({
    series: [S_LONDON],
    now: new Date("2026-10-24T10:00:00.000Z"),
  });
  const { body } = await run(w);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 1,
  });
  assertEquals(JSON.parse(w.only(MATERIALISE).body), [
    { event_id: "s-london", occurrence_date: "2026-10-26", minutes_before: 30 },
  ]);
});

Deno.test("CAL-029 AC-4: run Monday 26 October 08:31Z, that row fires for 09:00 GMT (fire_at 08:30Z); UTC expansion would fire 07:30Z and miss it", async () => {
  const withRow: SeriesRow = {
    ...S_LONDON,
    reminders: [tmpl("t-london", 30), mat("m-26", "2026-10-26", 30)],
  };
  const now = new Date("2026-10-26T08:31:00.000Z");
  const w = world({ series: [withRow], now });
  const { body } = await run(w);
  assertEquals(body, {
    due: 1,
    sent: 1,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.pushes.map((p) => p.payload.startsAt), [
    "2026-10-26T09:00:00.000Z",
  ]);
  assertEquals(w.pushes.map((p) => p.payload.eventId), ["s-london"]);
  assertEquals(patches(w), [patchKey("m-26")]);
  // the instant itself, and the control: UTC expansion's 08:00Z occurrence
  const london = candidate(
    "m-26",
    30,
    null,
    occurrence({
      seriesId: "s-london",
      occurrenceDate: "2026-10-26",
      startsAt: new Date("2026-10-26T09:00:00Z"),
      endsAt: new Date("2026-10-26T10:00:00Z"),
    }),
  );
  assertEquals(
    fireAt(london.occurrence.startsAt.toISOString(), 30).toISOString(),
    "2026-10-26T08:30:00.000Z",
  );
  const utc = candidate("m-26-utc", 30, null, {
    ...london.occurrence,
    startsAt: new Date("2026-10-26T08:00:00Z"),
  });
  assertEquals(
    dueOccurrences([london, utc], now).map((c: OccurrenceReminder) => c.id),
    ["m-26"],
  );
});

// ---------------------------------------------------------------- AC-5 at the handler

Deno.test("CAL-029 AC-5: a soft-deleted template fires nothing and materialises nothing, though a live row is due; restored, it fires", async () => {
  const deleted: SeriesRow = {
    ...S_DUE,
    reminders: [
      tmpl("t-due", 30, "2026-11-02T20:00:00+00:00"),
      mat("m-tue", "2026-11-03", 10),
    ],
  };
  const w = world({ series: [deleted] });
  const { body } = await run(w);
  assertEquals(body, {
    due: 0,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(w.pushes.length, 0);
  assertEquals(w.keys(), [CANDIDATES, SERIES], "wrote, or read subscriptions");

  // the positive twin: the same rows with the template live (PO decision 3)
  const restored: SeriesRow = {
    ...deleted,
    reminders: [tmpl("t-due", 30), mat("m-tue", "2026-11-03", 10)],
  };
  const w2 = world({ series: [restored] });
  const r2 = await run(w2);
  assertEquals(r2.body, {
    due: 1,
    sent: 1,
    pruned: 0,
    failed: 0,
    materialised: 1,
  });
  assertEquals(JSON.parse(w2.only(MATERIALISE).body), [
    { event_id: "s-due", occurrence_date: "2026-11-04", minutes_before: 30 },
  ]);
  assertEquals(w2.pushes.map((p) => p.payload.eventId), ["s-due"]);
});

// ================================================================ CAL-125
//
// CAL-125 Contract Blocks 0, 1, 4 and 5: an all-day reminder with a start date
// and a usable zone is DATED - it fires, and its payload links, by that date
// on that zone's wall clock; every other reminder is v1's, by its instant.
//
// SETTLED (AC-1, AC-2): every instant is read out of Block 1's tables, never
// derived. Each has its v1 reading beside it, in the assertion message; where
// the two readings coincide the test says so, because that row cannot fail on
// the v1 reading. MECHANICAL (AC-3, AC-4): key presence and absence, `null`
// against absent, exactly.

const TOKYO = "Asia/Tokyo";
const CHICAGO = "America/Chicago";

/** A non-repeating all-day reminder row carrying the new columns. */
function allDayRow(
  id: string,
  startsAt: string,
  startDate: string | null,
  startTz: string | null,
  minutesBefore = -540,
  sentAt: string | null = null,
): ReminderRow {
  return row(id, startsAt, minutesBefore, sentAt, {
    all_day: true,
    start_date: startDate,
    start_tz: startTz,
  });
}

/** One run of the handler with `rows` as the candidates read, at `now`. */
async function runAt(rows: ReminderRow[], now: string) {
  const w = world({ reminders: rows, now: new Date(now) });
  const { status, body } = await run(w);
  assertEquals(status, 200, `the run at ${now} did not answer 200`);
  return { w, body };
}

/** `instant` as a calendar date on the wall clock of `zone`. */
function dateIn(instant: string, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

// ---------------------------------------------------------------- Block 1: allDayFireAt

Deno.test("CAL-125 Block 1: allDayFireAt counts minutes_before back from 00:00 on start_date, on the WALL CLOCK of the zone (Block 1's measured table)", () => {
  // [startDate, zone, minutesBefore, fires at, the v1 reading of a CAL-121
  // row (starts_at UTC midnight) or "" where the table gives none]
  const table: [string, string, number, string, string][] = [
    [
      "2026-12-10",
      TOKYO,
      -540,
      "2026-12-10T00:00:00.000Z",
      "2026-12-10T09:00:00.000Z",
    ],
    [
      "2026-12-10",
      CHICAGO,
      -540,
      "2026-12-10T15:00:00.000Z",
      "2026-12-10T09:00:00.000Z (03:00 in Chicago)",
    ],
    [
      "2026-12-10",
      CHICAGO,
      1440,
      "2026-12-09T06:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
    ],
    ["2027-03-13", CHICAGO, -540, "2027-03-13T15:00:00.000Z", ""],
    ["2027-03-14", CHICAGO, -540, "2027-03-14T14:00:00.000Z", ""],
    ["2027-03-15", CHICAGO, -540, "2027-03-15T14:00:00.000Z", ""],
    ["2026-11-01", CHICAGO, -540, "2026-11-01T15:00:00.000Z", ""],
    ["2027-03-14", CHICAGO, -150, "2027-03-14T08:30:00.000Z", ""],
  ];
  const wrong: string[] = [];
  for (const [date, zone, before, expected, v1] of table) {
    const got = allDayFireAt(date, zone, before).toISOString();
    if (got !== expected) {
      wrong.push(
        `${date} ${zone} ${before}: ${got}, expected ${expected}` +
          (v1 === "" ? "" : ` (the v1 reading is ${v1})`),
      );
    }
  }
  assertEquals(wrong, [], wrong.join("\n"));
});

Deno.test("CAL-125 Block 1: 'At time' on an all-day event is 09:00 on the clock on both clock-change days, not nine elapsed hours after midnight", () => {
  // v1 fired nine elapsed hours after local midnight: 10:00 CDT (15:00Z) on
  // 14 March 2027 and 08:00 CST (14:00Z) on 1 November 2026.
  assertEquals(
    allDayFireAt("2027-03-14", CHICAGO, -540).toISOString(),
    "2027-03-14T14:00:00.000Z",
    "spring forward: 09:00 CDT, not v1's 15:00Z (10:00 CDT)",
  );
  assertEquals(
    allDayFireAt("2026-11-01", CHICAGO, -540).toISOString(),
    "2026-11-01T15:00:00.000Z",
    "fall back: 09:00 CST, not v1's 14:00Z (08:00 CST)",
  );
});

// ---------------------------------------------------------------- AC-1: reminderFireAt

/** AC-1's rows: all day, start_date 2026-12-10, start_tz Tokyo, -540. */
const AC1_A = allDayRow(
  "ac1-a",
  "2026-12-10T00:00:00+00:00",
  "2026-12-10",
  TOKYO,
);
const AC1_B = allDayRow(
  "ac1-b",
  "2026-12-09T15:00:00+00:00",
  "2026-12-10",
  TOKYO,
);
const AC1_C = allDayRow(
  "ac1-c",
  "2026-12-10T06:00:00+00:00",
  "2026-12-10",
  TOKYO,
);

Deno.test("CAL-125 AC-1: rows A (CAL-121 shape) and C (v1 saved in Chicago, zone since set to Tokyo) fire at 2026-12-10T00:00:00.000Z", () => {
  assertEquals(
    reminderFireAt(AC1_A).toISOString(),
    "2026-12-10T00:00:00.000Z",
    "row A: the v1 reading fires at 09:00Z",
  );
  assertEquals(
    reminderFireAt(AC1_C).toISOString(),
    "2026-12-10T00:00:00.000Z",
    "row C: the v1 reading fires at 15:00Z",
  );
});

Deno.test("CAL-125 AC-1: row B (v1 saved in Tokyo) fires at 2026-12-10T00:00:00.000Z - this row CANNOT fail on the v1 reading", () => {
  // Row B CANNOT fail on the v1 reading: Tokyo's midnight plus 540 minutes is
  // the same 00:00Z. It is here so that both stored shapes are pinned.
  assertEquals(
    reminderFireAt(AC1_B).toISOString(),
    "2026-12-10T00:00:00.000Z",
    "row B (the v1 reading coincides)",
  );
});

Deno.test("CAL-125 AC-1: dueReminders decides with reminderFireAt - at 00:00Z rows A, B and C are due; at 09:00Z (v1's moment for A) and 15:00Z (v1's for C) none is", () => {
  const rows = [AC1_A, AC1_B, AC1_C];
  assertEquals(
    dueReminders(rows, new Date("2026-12-10T00:00:00.000Z")).map((r) => r.id),
    ["ac1-a", "ac1-b", "ac1-c"],
  );
  assertEquals(
    dueReminders(rows, new Date("2026-12-10T09:00:00.000Z")).map((r) => r.id),
    [],
    "v1 fires row A here",
  );
  assertEquals(
    dueReminders(rows, new Date("2026-12-10T15:00:00.000Z")).map((r) => r.id),
    [],
    "v1 fires row C here",
  );
});

// ---------------------------------------------------------------- AC-1: the runs

/** What row A pushes: midnight of 10 December IN `zone` (PO decision 2). */
function datedPayload(
  r: ReminderRow,
  startsAt: string,
  startTz: string,
  startDate: string,
): PushPayload {
  return {
    eventId: r.event.id,
    title: r.event.title,
    startsAt,
    allDay: true,
    location: null,
    startTz,
    startDate,
  };
}

Deno.test("CAL-125 AC-1: row A in Tokyo is pushed in the run at 00:00Z and in no other - 23:59Z, 00:01Z after sending, and v1's 09:00Z with sent_at null or set", async () => {
  const before = await runAt([AC1_A], "2026-12-09T23:59:00Z");
  assertEquals(before.body.due, 0, "pushed at 23:59Z, a minute early");
  assertEquals(before.w.pushes.length, 0);

  const at = await runAt([AC1_A], "2026-12-10T00:00:00Z");
  assertEquals(at.body, {
    due: 1,
    sent: 1,
    pruned: 0,
    failed: 0,
    materialised: 0,
  }, "not pushed at 00:00Z = 09:00 Tokyo; the v1 reading fires at 09:00Z");
  assertEquals(at.w.pushes.map((p) => p.payload), [
    datedPayload(AC1_A, "2026-12-09T15:00:00.000Z", TOKYO, "2026-12-10"),
  ]);
  assertEquals(patches(at.w), [patchKey("ac1-a")]);
  assertEquals(JSON.parse(at.w.only(patchKey("ac1-a")).body), {
    sent_at: "2026-12-10T00:00:00.000Z",
  });

  const sent = "2026-12-10T00:00:00.000Z";
  const after = await runAt(
    [{ ...AC1_A, sent_at: sent }],
    "2026-12-10T00:01:00Z",
  );
  assertEquals(after.body.due, 0, "pushed again at 00:01Z after sending");

  for (const sentAt of [null, sent]) {
    const v1 = await runAt(
      [{ ...AC1_A, sent_at: sentAt }],
      "2026-12-10T09:00:00Z",
    );
    assertEquals(
      v1.body.due,
      0,
      `pushed at 09:00Z (v1's moment) with sent_at ${sentAt}`,
    );
    assertEquals(v1.w.pushes.length, 0);
  }
});

Deno.test("CAL-125 AC-1: row A with start_tz Chicago is pushed in the run at 15:00Z (09:00 CST) and in no other", async () => {
  const a = allDayRow(
    "ac1-a-chi",
    "2026-12-10T00:00:00+00:00",
    "2026-12-10",
    CHICAGO,
  );
  const before = await runAt([a], "2026-12-10T14:59:00Z");
  assertEquals(before.body.due, 0, "pushed at 14:59Z, a minute early");

  const at = await runAt([a], "2026-12-10T15:00:00Z");
  assertEquals(at.body.due, 1, "not pushed at 15:00Z = 09:00 in Chicago");
  // PO decision 2: midnight of 10 December in Chicago, 06:00Z - a v1 worker
  // in Chicago reads that as 10 December; the stored 00:00Z would open the 9th.
  assertEquals(at.w.pushes.map((p) => p.payload), [
    datedPayload(a, "2026-12-10T06:00:00.000Z", CHICAGO, "2026-12-10"),
  ]);
  assertEquals(patches(at.w), [patchKey("ac1-a-chi")]);

  const after = await runAt(
    [{ ...a, sent_at: "2026-12-10T15:00:00.000Z" }],
    "2026-12-10T15:01:00Z",
  );
  assertEquals(after.body.due, 0, "pushed again at 15:01Z after sending");

  // 09:00Z is the v1 reading (UTC midnight + 540 min): 03:00 in Chicago.
  for (const sentAt of [null, "2026-12-09T15:00:00.000Z"]) {
    const v1 = await runAt([{ ...a, sent_at: sentAt }], "2026-12-10T09:00:00Z");
    assertEquals(
      v1.body.due,
      0,
      `pushed at 09:00Z = 03:00 in Chicago (v1's moment) with sent_at ${sentAt}`,
    );
  }
});

Deno.test("CAL-125 AC-1: row C is pushed at 00:00Z and not at 15:00Z, its v1 moment", async () => {
  for (const r of [AC1_C]) {
    const at = await runAt([r], "2026-12-10T00:00:00Z");
    assertEquals(at.body.due, 1, `${r.id} not pushed at 00:00Z`);
    assertEquals(
      at.w.pushes.map((p) => p.payload),
      [
        datedPayload(r, "2026-12-09T15:00:00.000Z", TOKYO, "2026-12-10"),
      ],
      `${r.id}: startsAt is midnight of start_date in Tokyo, not the stored instant`,
    );
  }
  const v1 = await runAt([AC1_C], "2026-12-10T15:00:00Z");
  assertEquals(v1.body.due, 0, "row C pushed at 15:00Z, its v1 moment");
});

Deno.test("CAL-125 AC-1: row B is pushed at 00:00Z with the dated payload - B's v1 moment IS 00:00Z, so this run CANNOT fail on the v1 reading of the fire time", async () => {
  const at = await runAt([AC1_B], "2026-12-10T00:00:00Z");
  assertEquals(at.body.due, 1, "ac1-b not pushed at 00:00Z");
  assertEquals(at.w.pushes.map((p) => p.payload), [
    datedPayload(AC1_B, "2026-12-09T15:00:00.000Z", TOKYO, "2026-12-10"),
  ]);
  assertEquals(patches(at.w), [patchKey("ac1-b")]);
});

// ---------------------------------------------------------------- AC-4: payloadFor

Deno.test("CAL-125 AC-4: a dated payload's startsAt is midnight of startDate in startTz, so a v1 worker in that zone opens the right day", () => {
  const cases: [ReminderRow, string][] = [
    [AC1_A, "2026-12-09T15:00:00.000Z"],
    [AC1_B, "2026-12-09T15:00:00.000Z"],
    [AC1_C, "2026-12-09T15:00:00.000Z"],
    [
      { ...AC1_A, event: { ...AC1_A.event, start_tz: CHICAGO } },
      "2026-12-10T06:00:00.000Z",
    ],
  ];
  for (const [r, startsAt] of cases) {
    const p = payloadFor(r);
    assertEquals(p.startsAt, startsAt, `${r.id} in ${r.event.start_tz}`);
    assertEquals("startDate" in p, true, `${r.id}: no startDate key`);
    assertEquals(p.startDate, "2026-12-10");
    assertEquals(p.startTz, r.event.start_tz);
    assertEquals(
      dateIn(p.startsAt, p.startTz!),
      p.startDate,
      `${r.id}: startsAt read in startTz is not startDate`,
    );
  }
});

Deno.test("CAL-125 AC-4: payloadFor carries startTz ALWAYS (null when no usable zone) and startDate ONLY on a dated reminder (Block 4's table)", () => {
  const T = "2026-11-03T09:15:00+00:00";
  const v1 = (r: ReminderRow) => ({
    eventId: r.event.id,
    title: r.event.title,
    startsAt: r.event.starts_at,
    allDay: r.event.all_day,
    location: null,
  });
  const cases: [string, ReminderRow, string | null][] = [
    ["timed, no zone", row("p-1", T, 15), null],
    ["timed, start_tz null", row("p-2", T, 15, null, { start_tz: null }), null],
    [
      "timed, Los Angeles",
      row("p-3", T, 15, null, { start_tz: "America/Los_Angeles" }),
      "America/Los_Angeles",
    ],
    [
      "timed, a zone isZone refuses",
      row("p-4", T, 15, null, { start_tz: "Mars/Olympus" }),
      null,
    ],
    [
      "timed, with a start_date as well",
      row("p-5", T, 15, null, { start_date: "2026-11-03", start_tz: TOKYO }),
      TOKYO,
    ],
    [
      "all day, date and zone null",
      allDayRow("p-6", "2026-11-03T00:00:00+00:00", null, null),
      null,
    ],
    [
      "all day, date but no zone",
      allDayRow("p-7", "2026-11-03T00:00:00+00:00", "2026-11-03", null),
      null,
    ],
    [
      "all day, zone but no date",
      allDayRow("p-8", "2026-11-03T00:00:00+00:00", null, TOKYO),
      TOKYO,
    ],
    [
      "all day, date and a zone isZone refuses",
      allDayRow(
        "p-9",
        "2026-11-03T00:00:00+00:00",
        "2026-11-03",
        "Mars/Olympus",
      ),
      null,
    ],
  ];
  for (const [label, r, startTz] of cases) {
    const p = payloadFor(r);
    assertEquals(
      p,
      { ...v1(r), startTz },
      `${label}: not v1's keys plus startTz ${startTz}`,
    );
    assertEquals("startTz" in p, true, `${label}: startTz is absent, not null`);
    assertEquals("startDate" in p, false, `${label}: carries a startDate key`);
  }
});

Deno.test("CAL-125 AC-4 (the epic's done-when, PO decision 5): a Los Angeles flight at 10:05 Pacific, 30 minutes before, is pushed at 16:35Z and not 16:34Z, by its instant", async () => {
  const flight = row("flight", "2026-10-13T17:05:00+00:00", 30, null, {
    id: "evt-flight",
    title: "Flight",
    start_tz: "America/Los_Angeles",
  });
  const early = await runAt([flight], "2026-10-13T16:34:00Z");
  assertEquals(early.body.due, 0, "pushed at 16:34Z");
  const at = await runAt([flight], "2026-10-13T16:35:00Z");
  assertEquals(at.body.due, 1, "not pushed at 16:35Z");
  const p = at.w.pushes[0]!.payload;
  assertEquals(p, {
    eventId: "evt-flight",
    title: "Flight",
    startsAt: "2026-10-13T17:05:00+00:00",
    allDay: false,
    location: null,
    startTz: "America/Los_Angeles",
  });
  assertEquals("startDate" in p, false);
});

// ---------------------------------------------------------------- AC-3: rows with nulls

Deno.test("CAL-125 AC-3: an all-day row with null date and zone, with only one of them, or with a zone isZone refuses, fires exactly as v1 (starts_at + 540 min)", () => {
  const S = "2026-11-03T00:00:00+00:00";
  const cases: ReminderRow[] = [
    allDayRow("n-1", S, null, null),
    allDayRow("n-2", S, "2026-11-03", null),
    allDayRow("n-3", S, null, TOKYO),
    allDayRow("n-4", S, "2026-11-03", "Mars/Olympus"),
    // the v1 shape with no new key at all
    row("n-5", S, -540, null, { all_day: true }),
  ];
  for (const r of cases) {
    assertEquals(
      reminderFireAt(r).toISOString(),
      "2026-11-03T09:00:00.000Z",
      `${r.id} (${r.event.start_date}, ${r.event.start_tz}) did not fire as v1`,
    );
  }
  assertEquals(
    dueReminders(cases, NOW).map((r) => r.id),
    ["n-1", "n-2", "n-3", "n-4", "n-5"],
  );
});

Deno.test("CAL-125 AC-3: a run with a dated row, a null row and a row whose zone isZone refuses answers 200 and pushes all three", async () => {
  const nullRow = allDayRow("n-null", "2026-12-09T15:00:00+00:00", null, null);
  const mars = allDayRow(
    "n-mars",
    "2026-12-09T15:00:00+00:00",
    "2026-12-10",
    "Mars/Olympus",
  );
  const { w, body } = await runAt(
    [nullRow, AC1_A, mars],
    "2026-12-10T00:00:00Z",
  );
  assertEquals(body, {
    due: 3,
    sent: 3,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  assertEquals(patches(w), [
    patchKey("n-null"),
    patchKey("ac1-a"),
    patchKey("n-mars"),
  ]);
  const [pNull, pA, pMars] = w.pushes.map((p) => p.payload);
  assertEquals(pNull, {
    eventId: "evt-n-null",
    title: "Title n-null",
    startsAt: "2026-12-09T15:00:00+00:00",
    allDay: true,
    location: null,
    startTz: null,
  });
  assertEquals("startDate" in pNull!, false);
  assertEquals(pA!.startDate, "2026-12-10");
  assertEquals(pMars, {
    ...pNull!,
    eventId: "evt-n-mars",
    title: "Title n-mars",
  });
  assertEquals("startDate" in pMars!, false);
});

// ---------------------------------------------------------------- AC-2 / AC-4: occurrences

function withZone(
  c: OccurrenceReminder,
  startTz: string | null,
): OccurrenceReminder {
  return { ...c, startTz };
}

Deno.test("CAL-125 Block 1: occurrenceFireAt is allDayFireAt for a dated occurrence and fireAt for every other", () => {
  const dated = occurrence({
    allDay: true,
    occurrenceDate: "2027-03-14",
    startDate: "2027-03-14",
    endDate: "2027-03-14",
    startsAt: new Date("2027-03-14T00:00:00Z"),
    endsAt: new Date("2027-03-15T00:00:00Z"),
  });
  const c = candidate("m-14", -540, null, dated);
  assertEquals(
    occurrenceFireAt(withZone(c, CHICAGO)).toISOString(),
    "2027-03-14T14:00:00.000Z",
    "a dated occurrence: 09:00 CDT; the v1 reading (instant + 540) is 09:00Z",
  );
  assertEquals(
    occurrenceFireAt(withZone(c, null)).toISOString(),
    "2027-03-14T09:00:00.000Z",
    "no zone: not dated, fires by the instant",
  );
  assertEquals(
    occurrenceFireAt(c).toISOString(),
    "2027-03-14T09:00:00.000Z",
    "no startTz key (a v1 candidate): fires by the instant",
  );
  const { startDate: _s, endDate: _e, ...undated } = dated;
  assertEquals(
    occurrenceFireAt(withZone(candidate("m-u", -540, null, undated), CHICAGO))
      .toISOString(),
    "2027-03-14T09:00:00.000Z",
    "all day without a startDate: not dated",
  );
  const timed = occurrence({ startsAt: new Date("2027-03-14T14:00:00Z") });
  assertEquals(
    occurrenceFireAt(withZone(candidate("m-t", 30, null, timed), CHICAGO))
      .toISOString(),
    "2027-03-14T13:30:00.000Z",
    "timed: by its instant, whatever the zone",
  );
  assertEquals(
    dueOccurrences(
      [withZone(c, CHICAGO)],
      new Date("2027-03-14T14:00:00.000Z"),
    ).map((x) => x.id),
    ["m-14"],
  );
  assertEquals(
    dueOccurrences(
      [withZone(c, CHICAGO)],
      new Date("2027-03-14T09:00:00.000Z"),
    ).map((x) => x.id),
    [],
    "fired at the v1 reading's 09:00Z",
  );
});

Deno.test("CAL-125 AC-4: payloadForOccurrence carries startTz always and startDate only on a dated occurrence (Block 4's table)", () => {
  const timed = candidate("m-t", 30, null, occurrence());
  assertEquals(payloadForOccurrence(withZone(timed, "Europe/London")), {
    eventId: "s-1",
    title: "Gym",
    startsAt: "2026-11-03T09:10:00.000Z",
    allDay: false,
    location: null,
    startTz: "Europe/London",
  }, "a timed occurrence");

  const datedOcc = occurrence({
    allDay: true,
    occurrenceDate: "2027-03-14",
    startDate: "2027-03-14",
    endDate: "2027-03-14",
    startsAt: new Date("2027-03-14T00:00:00Z"),
    endsAt: new Date("2027-03-15T00:00:00Z"),
  });
  const dated = payloadForOccurrence(
    withZone(candidate("m-d", -540, null, datedOcc), CHICAGO),
  );
  assertEquals(dated, {
    eventId: "s-1",
    title: "Gym",
    startsAt: "2027-03-14T06:00:00.000Z",
    allDay: true,
    location: null,
    startTz: CHICAGO,
    startDate: "2027-03-14",
  }, "a dated occurrence: startsAt is midnight of 14 March in Chicago (CST)");
  assertEquals(dateIn(dated.startsAt, CHICAGO), "2027-03-14");

  const notDated: [string, OccurrenceReminder, string | null][] = [
    [
      "dated occurrence, startTz null",
      withZone(candidate("m-1", -540, null, datedOcc), null),
      null,
    ],
    [
      "dated occurrence, no startTz key",
      candidate("m-2", -540, null, datedOcc),
      null,
    ],
  ];
  const { startDate: _s, endDate: _e, ...undatedOcc } = datedOcc;
  notDated.push([
    "all day without a startDate",
    withZone(candidate("m-3", -540, null, undatedOcc), CHICAGO),
    CHICAGO,
  ]);
  for (const [label, c, startTz] of notDated) {
    const p = payloadForOccurrence(c);
    assertEquals(p, {
      eventId: "s-1",
      title: "Gym",
      startsAt: "2027-03-14T00:00:00.000Z",
      allDay: true,
      location: null,
      startTz,
    }, label);
    assertEquals("startDate" in p, false, `${label}: carries startDate`);
  }
});

// ---------------------------------------------------------------- AC-2 at the handler

/** Block 1's all-day series: daily 13-15 March 2027, Chicago, template -540. */
function allDaySeries(startsAt: string, endsAt: string): SeriesRow {
  return seriesRow({
    id: "s-allday",
    title: "Conference",
    starts_at: startsAt,
    ends_at: endsAt,
    all_day: true,
    start_date: "2027-03-13",
    end_date: "2027-03-13",
    start_tz: CHICAGO,
    recurrence: { freq: "daily", until: "2027-03-15", tz: CHICAGO },
    reminders: [
      tmpl("t-allday", -540),
      mat("m-13", "2027-03-13", -540),
      mat("m-14", "2027-03-14", -540),
      mat("m-15", "2027-03-15", -540),
    ],
  });
}
const ALLDAY_CAL121 = allDaySeries(
  "2027-03-13T00:00:00+00:00",
  "2027-03-14T00:00:00+00:00",
);
const ALLDAY_V1 = allDaySeries(
  "2027-03-13T06:00:00+00:00",
  "2027-03-14T06:00:00+00:00",
);

Deno.test("CAL-125 AC-2: across the spring-forward in Chicago, both stored shapes of the all-day series push the 14 March reminder at 14:00Z (09:00 CDT) with startDate and startTz", async () => {
  for (
    const [shape, series] of [["CAL-121", ALLDAY_CAL121], [
      "v1",
      ALLDAY_V1,
    ]] as const
  ) {
    const w = world({
      series: [series],
      now: new Date("2027-03-14T14:00:00Z"),
    });
    const { status, body } = await run(w);
    assertEquals(status, 200, shape);
    assertEquals(body, {
      due: 1,
      sent: 1,
      pruned: 0,
      failed: 0,
      materialised: 0,
    }, `${shape}: not pushed at 09:00 CDT`);
    assertEquals(w.pushes.map((p) => p.payload), [{
      eventId: "s-allday",
      title: "Conference",
      startsAt: "2027-03-14T06:00:00.000Z",
      allDay: true,
      location: null,
      startTz: CHICAGO,
      startDate: "2027-03-14",
    }], shape);
    assertEquals(patches(w), [patchKey("m-14")], shape);
  }
  // The v1 shape's v1 reading pushes 14 March at 15:00Z (10:00 CDT).
  const w = world({
    series: [ALLDAY_V1],
    now: new Date("2027-03-14T15:00:00Z"),
  });
  const { body } = await run(w);
  assertEquals(body.due, 0, "the v1 shape pushed at 15:00Z = 10:00 CDT");
});

// ================================================================ CAL-141
//
// CAL-141 Contract Blocks 1 to 3 (AC-1, AC-4): a flight's reminder carries
// `from`, the flight's From verbatim, or "" when the flight has none; any other
// event's payload has NO `from` key. Every row is read out of Block 3's two
// tables; nothing is calibrated. A kind's NAME is in no fixture, because no
// query selects it: "a kind named Flights with no template" is
// `template: null`.
//
// The fixtures carry `details` and `kind`, which the row types gain in GREEN.
// They are added through `withKeys`, whose spread is not excess-checked, and
// the payload's `from` is read through `fromKey`, which names no new type: so
// this file type-checks against today's source and every assertion below runs
// in RED (Contract Block 6, as amended by RED).

type KindFixture = { template: string | null; deleted_at: string | null };
type FlightKeys = { details?: unknown; kind?: KindFixture | null };

const FLIGHT_KIND: KindFixture = { template: "flight", deleted_at: null };
const NO_TEMPLATE_KIND: KindFixture = { template: null, deleted_at: null };
const HOTEL_KIND: KindFixture = { template: "hotel", deleted_at: null };
const MOVIE_KIND: KindFixture = { template: "movie", deleted_at: null };
const CAPITALISED_KIND: KindFixture = { template: "Flight", deleted_at: null };
const REMOVED_FLIGHT_KIND: KindFixture = {
  template: "flight",
  deleted_at: "2026-12-01T00:00:00Z",
};

/** `base` with the keys CAL-141 adds to a row, typed as `base`. */
function withKeys<T extends object>(base: T, keys: FlightKeys): T {
  return { ...base, ...keys };
}

/** A non-repeating reminder due at NOW (09:10 start, 10 minutes before). */
function flightRow(
  keys: FlightKeys,
  event: Partial<ReminderRow["event"]> = {},
  id = "r-flight",
): ReminderRow {
  const base = row(id, "2026-11-03T09:10:00+00:00", 10, null, {
    id: `evt-${id}`,
    title: "Flight to New York",
    location: "JFK",
    ...event,
  });
  return { ...base, event: withKeys(base.event, keys) };
}

/** Whether the payload HAS a `from` key, and its value: `""` and an absent key
 *  are both falsy, so presence is asserted on its own (Contract Block 5). */
function fromKey(p: PushPayload): { present: boolean; value: unknown } {
  return { present: "from" in p, value: (p as Record<string, unknown>).from };
}
const carries = (value: string) => ({ present: true, value });
const NO_FROM_KEY = { present: false, value: undefined };

// ---------------------------------------------------------------- AC-1, payloadFor

Deno.test("CAL-141 AC-1: a live flight's payload is CAL-125's seven keys plus from, the flight's From (SFO -> JFK)", () => {
  const expected: PushPayload & { from: string } = {
    eventId: "evt-r-flight",
    title: "Flight to New York",
    startsAt: "2026-11-03T09:10:00+00:00",
    allDay: false,
    location: "JFK",
    startTz: null,
    from: "SFO",
  };
  assertEquals(
    payloadFor(flightRow({ details: { from: "SFO" }, kind: FLIGHT_KIND })),
    expected,
  );
});

for (
  const from of ["San Francisco (SFO)", "  SFO  "]
) {
  Deno.test(`CAL-141 AC-1: a flight's From is sent verbatim, never shortened or trimmed: ${
    JSON.stringify(from)
  }`, () => {
    const p = payloadFor(flightRow({ details: { from }, kind: FLIGHT_KIND }));
    assertEquals(fromKey(p), carries(from));
  });
}

for (
  const [label, keys] of [
    ["details null", { details: null, kind: FLIGHT_KIND }],
    ["details {}", { details: {}, kind: FLIGHT_KIND }],
    ['details {from: ""}', { details: { from: "" }, kind: FLIGHT_KIND }],
    ["details {from: 5}", { details: { from: 5 }, kind: FLIGHT_KIND }],
    ['details ["SFO"] (an array)', { details: ["SFO"], kind: FLIGHT_KIND }],
    ['details "SFO" (a string)', { details: "SFO", kind: FLIGHT_KIND }],
    ["no details key", { kind: FLIGHT_KIND }],
  ] as [string, FlightKeys][]
) {
  Deno.test(`CAL-141 AC-1: a flight with no From still carries the from key, as "" (never null, never dropped): ${label}`, () => {
    const p = payloadFor(flightRow(keys));
    assertEquals(fromKey(p), carries(""), label);
    assertEquals(p.location, "JFK", `${label}: the To is still the location`);
  });
}

for (
  const [label, keys] of [
    ["a kind with no template", { kind: NO_TEMPLATE_KIND }],
    ["a hotel kind", { kind: HOTEL_KIND }],
    ["a movie kind", { kind: MOVIE_KIND }],
    ['template "Flight" (capitalised: not a template the registry knows)', {
      kind: CAPITALISED_KIND,
    }],
    ["a removed flight kind (deleted_at set)", { kind: REMOVED_FLIGHT_KIND }],
    ["kind null (the embed came back empty)", { kind: null }],
    ["no kind key", {}],
  ] as [string, FlightKeys][]
) {
  Deno.test(`CAL-141 AC-1: an event that is not a live flight has NO from key, though its details hold {from: "SFO"}: ${label}`, () => {
    const p = payloadFor(
      flightRow({ details: { from: "SFO" }, ...keys }),
    );
    assertEquals(fromKey(p), NO_FROM_KEY, label);
  });
}

for (
  const [label, kind] of [
    ["a kind with no template", { kind: NO_TEMPLATE_KIND }],
    ["a hotel kind", { kind: HOTEL_KIND }],
    ["kind null", { kind: null }],
    ["no kind key", {}],
  ] as [string, FlightKeys][]
) {
  Deno.test(`CAL-141 AC-1: an event that is not a flight and has no From has NO from key (not "" either): ${label}`, () => {
    for (
      const [detailsLabel, details] of [
        ["details null", { details: null }],
        ["details {}", { details: {} }],
        ["no details key", {}],
      ] as [string, FlightKeys][]
    ) {
      const p = payloadFor(flightRow({ ...details, ...kind }));
      assertEquals(fromKey(p), NO_FROM_KEY, `${label}, ${detailsLabel}`);
    }
  });
}

Deno.test("CAL-141 AC-1: a flight with a From and no To carries from, and location null as CAL-125 sends it (null and \"\")", () => {
  for (const location of [null, ""]) {
    const p = payloadFor(
      flightRow({ details: { from: "SFO" }, kind: FLIGHT_KIND }, { location }),
    );
    assertEquals(fromKey(p), carries("SFO"), `location ${location}`);
    assertEquals(p.location, null, `location ${JSON.stringify(location)}`);
  }
});

Deno.test("CAL-141 AC-1: a flight with a To and no From carries from \"\" beside its location; with neither, from \"\" and location null", () => {
  const toOnly: PushPayload & { from: string } = {
    eventId: "evt-r-flight",
    title: "Flight to New York",
    startsAt: "2026-11-03T09:10:00+00:00",
    allDay: false,
    location: "JFK",
    startTz: null,
    from: "",
  };
  assertEquals(payloadFor(flightRow({ details: {}, kind: FLIGHT_KIND })), toOnly);
  assertEquals(
    payloadFor(flightRow({ details: {}, kind: FLIGHT_KIND }, { location: null })),
    { ...toOnly, location: null },
  );
});

Deno.test("CAL-141 AC-1: an all-day flight carries from too, undated (v1) and dated (CAL-125)", () => {
  const undated = payloadFor(
    flightRow({ details: { from: "SFO" }, kind: FLIGHT_KIND }, {
      all_day: true,
    }),
  );
  assertEquals(undated.allDay, true);
  assertEquals(fromKey(undated), carries("SFO"), "undated all-day");
  const dated = payloadFor(
    flightRow({ details: { from: "SFO" }, kind: FLIGHT_KIND }, {
      all_day: true,
      starts_at: "2026-11-03T00:00:00+00:00",
      start_date: "2026-11-03",
      start_tz: "UTC",
    }),
  );
  assertEquals(dated.startDate, "2026-11-03");
  assertEquals(fromKey(dated), carries("SFO"), "dated all-day");
});

Deno.test("CAL-141 AC-1 (routed): the candidates read's details and kind reach deps.sendPush - a flight carries from, a hotel holding a From and a kindless event do not", async () => {
  const flight = flightRow({ details: { from: "SFO" }, kind: FLIGHT_KIND });
  const hotel = flightRow(
    { details: { from: "SFO" }, kind: HOTEL_KIND },
    { title: "Hotel", location: "Midtown" },
    "r-hotel",
  );
  const plain = flightRow({}, { title: "Dentist", location: null }, "r-plain");
  const w = world({ reminders: [flight, hotel, plain] });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 3,
    sent: 3,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  const expected: PushPayload & { from: string } = {
    eventId: "evt-r-flight",
    title: "Flight to New York",
    startsAt: "2026-11-03T09:10:00+00:00",
    allDay: false,
    location: "JFK",
    startTz: null,
    from: "SFO",
  };
  assertEquals(w.pushes.map((p) => p.payload.eventId), [
    "evt-r-flight",
    "evt-r-hotel",
    "evt-r-plain",
  ]);
  assertEquals(w.pushes[0]!.payload, expected);
  assertEquals(fromKey(w.pushes[1]!.payload), NO_FROM_KEY, "the hotel");
  assertEquals(fromKey(w.pushes[2]!.payload), NO_FROM_KEY, "the kindless event");
});

// ---------------------------------------------------------------- AC-4, plan then payloadForOccurrence

/** The occurrence date every AC-4 row is about: Tuesday, due at NOW. */
const D = "2026-11-03";

/**
 * Daily "Flight to New York" 09:10-10:00Z to JFK from Monday 2 November, its
 * details {from: "SFO"} on a flight kind, with Tuesday (D) and Wednesday
 * materialised at 10 minutes: at NOW Tuesday's row fires 09:00 (due), as
 * S_DUE's does.
 */
function flightSeries(
  overrides: OverrideRow[] = [],
  keys: FlightKeys = { details: { from: "SFO" }, kind: FLIGHT_KIND },
): SeriesRow {
  return withKeys(
    seriesRow({
      id: "s-flight",
      title: "Flight to New York",
      starts_at: "2026-11-02T09:10:00+00:00",
      ends_at: "2026-11-02T10:00:00+00:00",
      location: "JFK",
      reminders: [
        tmpl("t-flight", 30),
        mat("m-tue", D, 10),
        mat("m-wed", "2026-11-04", 10),
      ],
      event_overrides: overrides,
    }),
    keys,
  );
}

function occurrencePayload(series: SeriesRow, id = "m-tue"): PushPayload {
  const c = plan([series], NOW).candidates.find((x) => x.id === id);
  assert(c !== undefined, `plan gave no candidate ${id}`);
  return payloadForOccurrence(c);
}

for (
  const [label, series, expected] of [
    ["no override row for D", flightSeries(), carries("SFO")],
    [
      'an override with details {from: "OAK"}, kind_id null',
      flightSeries([withKeys(ovr(D), { details: { from: "OAK" } })]),
      carries("OAK"),
    ],
    [
      "an override with details null that changed another field (the title)",
      flightSeries([
        withKeys(ovr(D, { title: "Flight to Newark" }), { details: null }),
      ]),
      carries("SFO"),
    ],
    [
      "an override with details {} (replaces the series' object whole: no From)",
      flightSeries([withKeys(ovr(D), { details: {} })]),
      carries(""),
    ],
    [
      'an override with details {from: "OAK"} that moves the occurrence to a hotel kind',
      flightSeries([
        withKeys(ovr(D, { kind_id: "kind-hotel" }), {
          details: { from: "OAK" },
          kind: HOTEL_KIND,
        }),
      ]),
      NO_FROM_KEY,
    ],
    [
      "a series of a kind with no template, an override with details null that moves the occurrence to a flight kind",
      flightSeries([
        withKeys(ovr(D, { kind_id: "kind-flight" }), {
          details: null,
          kind: FLIGHT_KIND,
        }),
      ], { details: { from: "SFO" }, kind: NO_TEMPLATE_KIND }),
      carries("SFO"),
    ],
    [
      "an override that sets kind_id but whose kind embed came back null (Block 2: not a flight)",
      flightSeries([
        withKeys(ovr(D, { kind_id: "kind-gone" }), {
          details: { from: "OAK" },
          kind: null,
        }),
      ]),
      NO_FROM_KEY,
    ],
  ] as [string, SeriesRow, ReturnType<typeof fromKey>][]
) {
  Deno.test(`CAL-141 AC-4: an occurrence's reminder carries the From its override gives it: ${label}`, () => {
    assertEquals(fromKey(occurrencePayload(series)), expected, label);
  });
}

Deno.test("CAL-141 AC-4: the override's other field still applies beside the series' From (details null keeps the From, not the title)", () => {
  const p = occurrencePayload(
    flightSeries([
      withKeys(ovr(D, { title: "Flight to Newark" }), { details: null }),
    ]),
  );
  assertEquals(p.title, "Flight to Newark");
  assertEquals(fromKey(p), carries("SFO"));
});

Deno.test("CAL-141 AC-4: a different date's override changes nothing for D - Tuesday carries the series' SFO, Wednesday its override's OAK", () => {
  const series = flightSeries([
    withKeys(ovr("2026-11-04"), { details: { from: "OAK" } }),
  ]);
  assertEquals(fromKey(occurrencePayload(series, "m-tue")), carries("SFO"));
  assertEquals(fromKey(occurrencePayload(series, "m-wed")), carries("OAK"));
});

Deno.test("CAL-141 AC-4 (routed): an override that changed Tuesday's From to OAK - the series read's details and kind reach deps.sendPush as from OAK", async () => {
  const w = world({
    series: [flightSeries([withKeys(ovr(D), { details: { from: "OAK" } })])],
  });
  const { status, body } = await run(w);
  assertEquals(status, 200);
  assertEquals(body, {
    due: 1,
    sent: 1,
    pruned: 0,
    failed: 0,
    materialised: 0,
  });
  const expected: PushPayload & { from: string } = {
    eventId: "s-flight",
    title: "Flight to New York",
    startsAt: "2026-11-03T09:10:00.000Z",
    allDay: false,
    location: "JFK",
    startTz: "UTC",
    from: "OAK",
  };
  assertEquals(w.pushes.map((p) => p.payload), [expected]);
  assertEquals(patches(w), [patchKey("m-tue")]);
});
