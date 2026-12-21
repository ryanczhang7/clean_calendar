import { assert, assertEquals } from "@std/assert";
import {
  buildGeminiRequest,
  callGemini,
  DEFAULT_GEMINI_API_BASE,
  GEMINI_MODEL,
  geminiResponseSchema,
  geminiUrl,
} from "./gemini.ts";

// CAL-142 Contract Block 8: `buildPrompt` and `buildImagePrompt` take the kinds
// as `{ name, template }` rows. The tests written before CAL-142 pass names;
// the two local wrappers (`buildPrompt` here, `buildImagePrompt` below, both
// over the `promptModule` namespace import) turn each name into
// `{ name, template: null }`, so those call sites stay as they were. A named
// import would bind the old signature and fail deno-check at GREEN.

/** CAL-142 Block 4's `PromptKind`. */
type PromptKindShape = { name: string; template: string | null };

function promptExport(
  name: "buildPrompt" | "buildImagePrompt",
): (...args: unknown[]) => string {
  const fn = (promptModule as Record<string, unknown>)[name];
  assertEquals(typeof fn, "function", `prompt.ts does not export ${name}`);
  return fn as (...args: unknown[]) => string;
}

function asRows(kindNames: readonly string[]): PromptKindShape[] {
  return kindNames.map((name) => ({ name, template: null }));
}

function buildPrompt(text: string, kindNames: readonly string[]): string {
  return promptExport("buildPrompt")(text, asRows(kindNames));
}

// CAL-018 Contract Block 3 (AC-1). URL, model, headers and generationConfig
// keys are SETTLED: read out of the Contract and the Gemini REST reference,
// not calibrated. The reply path is candidates[0].content.parts[0].text.

const BASE = "http://127.0.0.1:9999";
const KEY = "gem-key-test-5f3a9c";
const URL_ = `${BASE}/v1beta/models/gemini-3.8-flash:generateContent`;
const FIELDS = ["title", "startsAt", "endsAt", "location", "kind"];

type Seen = { method: string; url: string; headers: Headers; body: string };

/** A fetch that records each call and answers with `reply`; the clock moves 250 ms inside it. */
function stub(reply: () => Response) {
  let t = 5_000;
  const seen: Seen[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: await req.text(),
    });
    t += 250;
    return reply();
  }) as typeof globalThis.fetch;
  return { fetch, seen, now: () => t };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function lower(v: unknown): string {
  return String(v).toLowerCase();
}

/**
 * CAL-148 Contract Block 2: the response schema is `{ events: ARRAY of
 * <one event> }`, and the per-event object is what every earlier assertion
 * on the schema's `properties` and `required` read at the top level (Block
 * 9). Reached lazily, so a schema without `events` fails the tests that read
 * it, each naming the absence, rather than the whole file at load.
 */
function eventItem(): Record<string, unknown> {
  const events = (geminiResponseSchema as {
    properties?: Record<string, { items?: unknown } | undefined>;
  }).properties?.events;
  assert(
    events !== undefined && typeof events.items === "object" &&
      events.items !== null,
    "the Gemini response schema has no events.items, so the model is not asked for a list of events",
  );
  return events.items as Record<string, unknown>;
}

Deno.test("the model is gemini-3.8-flash and the default base is Google's API host", () => {
  assertEquals(GEMINI_MODEL, "gemini-3.8-flash");
  assertEquals(
    DEFAULT_GEMINI_API_BASE,
    "https://generativelanguage.googleapis.com",
  );
});

Deno.test("geminiUrl is {base}/v1beta/models/gemini-3.8-flash:generateContent", () => {
  assertEquals(geminiUrl(BASE), URL_);
  assertEquals(
    geminiUrl("https://generativelanguage.googleapis.com"),
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
  );
});

Deno.test("geminiUrl drops a trailing slash on the base rather than doubling it", () => {
  assertEquals(geminiUrl(`${BASE}/`), URL_);
});

Deno.test("the request is one user turn carrying the prompt, asking for JSON against the schema at temperature 1", () => {
  const req = buildGeminiRequest("PROMPT TEXT");
  assertEquals(req.contents, [
    { role: "user", parts: [{ text: "PROMPT TEXT" }] },
  ]);
  assertEquals(req.generationConfig.responseMimeType, "application/json");
  assertEquals(req.generationConfig.temperature, 1);
  assertEquals(req.generationConfig.responseSchema, geminiResponseSchema);
});

// CAL-126 Contract Block 7: corrected in place - the response schema gains
// `zones` as a property and as a required key (Block 2). CAL-142 Block 7 (AC-9):
// corrected again - it gains `details` and `from` the same way.
// CAL-148 Block 9: corrected in place - the six keys are each event's, one
// level down at `properties.events.items`.
Deno.test("each event of the response schema requires proposal, confidence, missing, zones, details and from", () => {
  const s = eventItem() as {
    type: string;
    properties: Record<string, unknown>;
    required: string[];
  };
  assertEquals(lower(s.type), "object");
  assertEquals(Object.keys(s.properties).sort(), [
    "confidence",
    "details",
    "from",
    "missing",
    "proposal",
    "zones",
  ]);
  assertEquals([...s.required].sort(), [
    "confidence",
    "details",
    "from",
    "missing",
    "proposal",
    "zones",
  ]);
});

Deno.test("the response schema's proposal has exactly the six proposal fields", () => {
  const p = (eventItem() as {
    properties: { proposal: { type: string; properties: object } };
  }).properties.proposal;
  assertEquals(lower(p.type), "object");
  assertEquals(Object.keys(p.properties).sort(), [
    "allDay",
    "endsAt",
    "kindName",
    "location",
    "startsAt",
    "title",
  ]);
});

Deno.test("the response schema's confidence is keyed by the capture vocabulary, and missing is an array of it", () => {
  const props = (eventItem() as {
    properties: {
      confidence: { properties: object };
      missing: { type: string; items: { enum: string[] } };
    };
  }).properties;
  assertEquals(
    Object.keys(props.confidence.properties).sort(),
    [...FIELDS].sort(),
  );
  assertEquals(lower(props.missing.type), "array");
  assertEquals([...props.missing.items.enum].sort(), [...FIELDS].sort());
});

Deno.test("callGemini makes exactly one POST to the model URL with the key in x-goog-api-key and a JSON body", async () => {
  const s = stub(() => json({ candidates: [] }));
  await callGemini({
    prompt: "the prompt",
    apiKey: KEY,
    base: BASE,
    fetch: s.fetch,
    now: s.now,
  });
  assertEquals(s.seen.length, 1);
  const call = s.seen[0]!;
  assertEquals(call.method, "POST");
  assertEquals(call.url, URL_);
  assertEquals(call.headers.get("x-goog-api-key"), KEY);
  assert(
    (call.headers.get("content-type") ?? "").startsWith("application/json"),
    `content-type was ${call.headers.get("content-type")}`,
  );
  assert(!call.url.includes(KEY), "the key is in the URL");
  assertEquals(JSON.parse(call.body), buildGeminiRequest("the prompt"));
});

Deno.test("a 200 reply yields the text of candidates[0].content.parts[0] and the latency around the call", async () => {
  const s = stub(() =>
    json({
      candidates: [{
        content: { role: "model", parts: [{ text: '{"a":1}' }] },
        finishReason: "STOP",
      }],
    })
  );
  const out = await callGemini({
    prompt: "p",
    apiKey: KEY,
    base: BASE,
    fetch: s.fetch,
    now: s.now,
  });
  assertEquals(out, { kind: "reply", text: '{"a":1}', latencyMs: 250 });
});

Deno.test("a 200 with no candidate is a reply with empty text, which the handler's schema step rejects", async () => {
  for (const body of [{ candidates: [] }, {}, { candidates: [{}] }]) {
    const s = stub(() => json(body));
    const out = await callGemini({
      prompt: "p",
      apiKey: KEY,
      base: BASE,
      fetch: s.fetch,
      now: s.now,
    });
    assertEquals(
      out,
      { kind: "reply", text: "", latencyMs: 250 },
      `for ${JSON.stringify(body)}`,
    );
  }
});

Deno.test("a non-2xx is an http outcome carrying the status", async () => {
  const s = stub(() => json({ error: { code: 503 } }, 503));
  const out = await callGemini({
    prompt: "p",
    apiKey: KEY,
    base: BASE,
    fetch: s.fetch,
    now: s.now,
  });
  assertEquals(out, { kind: "http", status: 503, latencyMs: 250 });
});

Deno.test("a fetch that throws is a network outcome, not an exception", async () => {
  const s = stub(() => {
    throw new TypeError("connection refused");
  });
  const out = await callGemini({
    prompt: "p",
    apiKey: KEY,
    base: BASE,
    fetch: s.fetch,
    now: s.now,
  });
  assertEquals(out, { kind: "network", latencyMs: 250 });
});

Deno.test("the prompt contains the text verbatim and every kind name verbatim", () => {
  const text = "Table for 4 at Rosa's, Fri 7pm.\nConfirmation #A1-22";
  const kinds = ["Work", "Physio & Rehab", "Kids' clubs"];
  const prompt = buildPrompt(text, kinds);
  assert(prompt.includes(text), "the prompt does not contain the text");
  for (const k of kinds) assert(prompt.includes(k), `no kind ${k}`);
});

Deno.test("a prompt for an owner with no kinds still carries the text", () => {
  const prompt = buildPrompt("Dentist Tue 9:30", []);
  assert(prompt.includes("Dentist Tue 9:30"));
});

// ================================================================ CAL-019
//
// CAL-019 Contract Blocks 2 and 3: the image part and the image prompt. The
// new exports and the widened signatures are reached through namespace
// imports, cast to the Contract's shapes: Deno type-checks the whole test
// graph first, so a named import of a missing export, or a second argument the
// current signature lacks, would take every existing test dark. Read this way,
// each absence fails exactly the test that needs it, at run time.

import * as geminiModule from "./gemini.ts";
import * as promptModule from "./prompt.ts";

/** Contract Block 2's InlineImage: the base64 exactly as received. */
type InlineImageShape = { mimeType: string; data: string };

const buildGeminiRequestWithImage = geminiModule
  .buildGeminiRequest as unknown as (
    prompt: string,
    image?: InlineImageShape,
  ) => {
    contents: { role: string; parts: Record<string, unknown>[] }[];
    generationConfig: Record<string, unknown>;
  };

const callGeminiWithImage = geminiModule.callGemini as unknown as (
  args: Parameters<typeof callGemini>[0] & { image?: InlineImageShape },
) => ReturnType<typeof callGemini>;

// CAL-142 Block 8: corrected in place - the names travel as template-less rows.
function buildImagePrompt(kindNames: readonly string[]): string {
  return promptExport("buildImagePrompt")(asRows(kindNames));
}

const IMAGE: InlineImageShape = { mimeType: "image/webp", data: "//4AgA==" };

Deno.test("CAL-019 AC-1: with an image the request's parts are exactly [inline_data {mime_type, data}, the prompt text], image first", () => {
  const req = buildGeminiRequestWithImage("PROMPT TEXT", IMAGE);
  assertEquals(req.contents, [
    {
      role: "user",
      parts: [
        { inline_data: { mime_type: "image/webp", data: "//4AgA==" } },
        { text: "PROMPT TEXT" },
      ],
    },
  ]);
});

Deno.test("CAL-019 AC-1: an image request keeps the text request's generationConfig while its parts gain the image", () => {
  const withImage = buildGeminiRequestWithImage("P", IMAGE);
  assertEquals(
    withImage.generationConfig,
    buildGeminiRequest("P").generationConfig,
  );
  assertEquals(
    withImage.contents[0]!.parts.length,
    2,
    "the image argument was ignored",
  );
});

Deno.test("CAL-019 AC-1: the inline data is the base64 as given, not re-encoded or trimmed", () => {
  const data = "Qm9va2luZyByZWYgUVgtNzc4MTIgc2NyZWVuc2hvdA==";
  const req = buildGeminiRequestWithImage("P", { mimeType: "image/png", data });
  const part = req.contents[0]!.parts[0] as {
    inline_data?: { mime_type: string; data: string };
  };
  assert(part.inline_data !== undefined, "the first part is not inline_data");
  assert(part.inline_data.data === data, `data was ${part.inline_data.data}`);
  assertEquals(part.inline_data.mime_type, "image/png");
});

Deno.test("CAL-019: an explicitly undefined image builds a text-only request, one text part and nothing else", () => {
  assertEquals(buildGeminiRequestWithImage("P", undefined).contents, [
    { role: "user", parts: [{ text: "P" }] },
  ]);
  assertEquals(
    buildGeminiRequestWithImage("P", undefined),
    buildGeminiRequest("P"),
  );
});

Deno.test("CAL-019 AC-1: callGemini with an image posts [inline_data, text] to the same URL with the same key header", async () => {
  const s = stub(() => json({ candidates: [] }));
  await callGeminiWithImage({
    prompt: "the prompt",
    image: { mimeType: "image/jpeg", data: "YWJj" },
    apiKey: KEY,
    base: BASE,
    fetch: s.fetch,
    now: s.now,
  });
  assertEquals(s.seen.length, 1);
  const call = s.seen[0]!;
  assertEquals(call.method, "POST");
  assertEquals(call.url, URL_);
  assertEquals(call.headers.get("x-goog-api-key"), KEY);
  const body = JSON.parse(call.body);
  assertEquals(body.contents, [
    {
      role: "user",
      parts: [
        { inline_data: { mime_type: "image/jpeg", data: "YWJj" } },
        { text: "the prompt" },
      ],
    },
  ]);
  assertEquals(body.generationConfig, buildGeminiRequest("x").generationConfig);
});

Deno.test("CAL-019 AC-1: the image prompt names every kind verbatim", () => {
  const kinds = ["Work", "Physio & Rehab", "Kids' clubs"];
  const prompt = buildImagePrompt(kinds);
  for (const k of kinds) assert(prompt.includes(k), `no kind ${k}`);
});

Deno.test("CAL-019 AC-1: the image prompt has no <<< >>> text delimiters, since it carries no user text", () => {
  const prompt = buildImagePrompt(["Work"]);
  assert(!prompt.includes("<<<"), "the image prompt carries <<<");
  assert(!prompt.includes(">>>"), "the image prompt carries >>>");
});

Deno.test("CAL-019 AC-1: the image prompt tells the model the event is in the attached image", () => {
  const prompt = buildImagePrompt(["Work"]);
  assert(
    /image|screenshot/i.test(prompt),
    "the image prompt never mentions the image or screenshot",
  );
});

Deno.test("CAL-019 AC-1: the image prompt for an owner with no kinds is still a prompt, and differs from one with kinds", () => {
  const none = buildImagePrompt([]);
  assertEquals(typeof none, "string");
  assert(none.length > 0, "the image prompt is empty");
  assert(none !== buildImagePrompt(["Work"]), "the kinds make no difference");
});

Deno.test("CAL-050 AC-3: a 200 whose body is not JSON resolves as a reply with empty text, and does not reject", async () => {
  const s = stub(() =>
    new Response("<html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    })
  );
  const out = await callGemini({
    prompt: "p",
    apiKey: KEY,
    base: BASE,
    fetch: s.fetch,
    now: s.now,
  });
  assertEquals(out, { kind: "reply", text: "", latencyMs: 250 });
  assertEquals(s.seen.length, 1);
});

// ================================================================ CAL-051
//
// CAL-051 (EPIC-05 audit, G13/G16/G20): the response schema's CONTENT, not
// only its keys. The self-comparison in the generationConfig test above pins
// the wiring; these pin what the model is held to. All four pass on arrival
// against the shipped schema and are earned by mutants (story, "Deferred
// verifications"). AC-4 derives its expectation from the zod proposalSchema,
// so it is a mirror check and not a second hand-written list.

import { proposalSchema } from "../../../shared/captureSchema.ts";

type SchemaProp = {
  type?: string;
  nullable?: boolean;
  minimum?: number;
  maximum?: number;
};

// CAL-148 Block 9: read lazily from each event of the schema (eventItem).
const cal051Proposal = () =>
  (eventItem() as {
    properties: {
      proposal: { properties: Record<string, SchemaProp>; required: string[] };
    };
  }).properties.proposal;

const cal051Confidence = () =>
  (eventItem() as {
    properties: { confidence: { properties: Record<string, SchemaProp> } };
  }).properties.confidence;

Deno.test("CAL-051 AC-1: title, startsAt, endsAt, location and kindName are nullable STRINGs, and allDay is a BOOLEAN that is not nullable", () => {
  const props = cal051Proposal().properties;
  for (const key of ["title", "startsAt", "endsAt", "location", "kindName"]) {
    assertEquals(
      { key, type: props[key]?.type, nullable: props[key]?.nullable },
      { key, type: "STRING", nullable: true },
      `proposal.${key} must be a STRING the model may answer null for`,
    );
  }
  assertEquals(
    { type: props.allDay?.type, nullable: props.allDay?.nullable === true },
    { type: "BOOLEAN", nullable: false },
    "proposal.allDay must be a BOOLEAN the model may not answer null for",
  );
});

Deno.test("CAL-051 AC-2: every confidence property is a NUMBER bounded to 0..1", () => {
  const props = cal051Confidence().properties;
  for (const key of FIELDS) {
    assertEquals(
      {
        key,
        type: props[key]?.type,
        minimum: props[key]?.minimum,
        maximum: props[key]?.maximum,
      },
      { key, type: "NUMBER", minimum: 0, maximum: 1 },
      `confidence.${key} must be a NUMBER with minimum 0 and maximum 1`,
    );
  }
});

Deno.test("CAL-051 AC-3: the proposal's required list is exactly the six proposal fields", () => {
  // Order-insensitive: sorted on both sides. A duplicate would still fail,
  // because the arrays are compared element by element after sorting.
  assertEquals([...cal051Proposal().required].sort(), [
    "allDay",
    "endsAt",
    "kindName",
    "location",
    "startsAt",
    "title",
  ]);
});

Deno.test("CAL-051 AC-4: the response schema marks a proposal key nullable exactly when the shared zod proposalSchema accepts null for it", () => {
  const shape = proposalSchema.shape as Record<
    string,
    { safeParse(v: unknown): { success: boolean } }
  >;
  const zodKeys = Object.keys(shape).sort();
  assertEquals(
    Object.keys(cal051Proposal().properties).sort(),
    zodKeys,
    "the response schema's proposal keys differ from proposalSchema's",
  );
  const expected = Object.fromEntries(
    zodKeys.map((k) => [k, shape[k].safeParse(null).success]),
  );
  // The probe itself must discriminate: a safeParse that always answered the
  // same would make the mirror check below vacuous.
  assert(
    Object.values(expected).includes(true) &&
      Object.values(expected).includes(false),
    `proposalSchema's null probe does not discriminate: ${
      JSON.stringify(expected)
    }`,
  );
  const actual = Object.fromEntries(
    zodKeys.map((k) => [k, cal051Proposal().properties[k]?.nullable === true]),
  );
  assertEquals(
    actual,
    expected,
    "response-schema nullability (actual) does not mirror proposalSchema's acceptance of null (expected)",
  );
});

// ================================================================ CAL-069
//
// CAL-069 (EPIC-05 re-audit, G41/G29): the type tags of confidence itself and
// of missing's items. Both pass on arrival against the shipped schema and are
// earned by mutants (story, "Deferred verifications" 1 and 2). A Gemini ARRAY
// schema has one `items` schema for every element, so AC-2's "every item" is
// that one tag.

Deno.test("CAL-069 AC-1: the response schema's confidence is an OBJECT", () => {
  const schema = eventItem() as {
    properties: { confidence: { type: string } };
  };
  assertEquals(lower(schema.properties.confidence.type), "object");
});

Deno.test("CAL-069 AC-2: the response schema's missing array holds STRINGs", () => {
  const schema = eventItem() as {
    properties: { missing: { items: { type: string } } };
  };
  assertEquals(lower(schema.properties.missing.items.type), "string");
});

// ================================================================ CAL-101
//
// CAL-101 (EPIC-05 audit P7 and Question 2): the rule lines the two prompts
// share. Each needle is a conjunction of regexes on ONE line of the prompt,
// so one rule's words cannot satisfy another rule's check (Contract Blocks 3
// and 4). Every test passes on arrival against the shipped prompt.ts and is
// earned by its AC's mutant (story, "Handoff: RED -> GREEN"). The text below
// is embedded in the text prompt, so it carries none of the needle words.

const CAL101_TEXT = "Dentist Tue 9:30";

/** The prompt's lines that match every one of `needles`. */
function cal101Lines(prompt: string, needles: readonly RegExp[]): string[] {
  return prompt.split("\n").filter((line) =>
    needles.every((re) => re.test(line))
  );
}

function cal101AssertLine(
  prompt: string,
  needles: readonly RegExp[],
  bug: string,
): string {
  const hits = cal101Lines(prompt, needles);
  assert(
    hits.length > 0,
    `${bug}: no line matches all of ${needles.join(" ")}\n---\n${prompt}`,
  );
  return hits[0];
}

const CAL101_PROMPTS: [string, (kinds: readonly string[]) => string][] = [
  ["text", (kinds) => buildPrompt(CAL101_TEXT, kinds)],
  ["image", (kinds) => buildImagePrompt(kinds)],
];

// AC-1: today's date is not known to the model.
const CAL101_AC1 = [
  /\btoday/i,
  /\b(not known|unknown|do not know|don't know)\b/i,
];
// AC-2: null for an unstated field, rather than invent one - on the same line.
const CAL101_AC2 = [
  /\bnull\b/,
  /\b(does not state|not stated|unstated)\b/i,
  /\binvent/i,
];
// AC-3: kindName is restricted, and null is allowed - on the same line.
const CAL101_AC3 = [/\bkindName\b/, /\bnull\b/];
// AC-4: an all-day event uses the date only and sets allDay to true.
const CAL101_AC4 = [
  /\ball[- ]day\b/i,
  /\b(date only|only the date)\b/i,
  /\ballDay\b/,
  /\btrue\b/,
];

for (const [which, build] of CAL101_PROMPTS) {
  Deno.test(`CAL-101 AC-1: the ${which} prompt tells the model today's date is not known to it`, () => {
    cal101AssertLine(
      build(["Work"]),
      CAL101_AC1,
      `the ${which} prompt never says today's date is unknown, so the model may guess one`,
    );
  });

  Deno.test(`CAL-101 AC-2: the ${which} prompt tells the model to return null for a field the message does not state, never invent one`, () => {
    cal101AssertLine(
      build(["Work"]),
      CAL101_AC2,
      `the ${which} prompt never says to return null for an unstated field rather than invent it`,
    );
  });

  Deno.test(`CAL-101 AC-3: the ${which} prompt for kinds Work and Gym says kindName is one of those names or null`, () => {
    const prompt = build(["Work", "Gym"]);
    const line = cal101AssertLine(
      prompt,
      CAL101_AC3,
      `the ${which} prompt with kinds never says kindName may be null`,
    );
    const lines = prompt.split("\n");
    const at = lines.indexOf(line);
    assertEquals(
      lines.slice(at + 1, at + 3),
      ["- Work", "- Gym"],
      `the ${which} prompt's kindName rule is not followed by the listed kind names`,
    );
  });

  Deno.test(`CAL-101 AC-3: the ${which} prompt for no kinds says kindName must be null`, () => {
    cal101AssertLine(
      build([]),
      [...CAL101_AC3, /\bmust be null\b/],
      `the ${which} prompt for an owner with no kinds never says kindName must be null`,
    );
  });

  Deno.test(`CAL-101 AC-4: the ${which} prompt says an all-day event uses the date only and sets allDay to true`, () => {
    cal101AssertLine(
      build(["Work"]),
      CAL101_AC4,
      `the ${which} prompt never says an all-day event is date-only with allDay true`,
    );
  });
}

// ================================================================ CAL-126
//
// CAL-126 Contract Blocks 2 and 4: the zone fields of the response schema
// (AC-5) and the prompt's zone rule lines (AC-4). Both are MECHANICAL.
//
// AC-5's expectation is derived from the shared zod schema - the keys of
// `replyZonesSchema.shape` and `ZONE_FIELDS` - never from a second typed list.
// The new shared exports are read through a namespace import, cast at run
// time: Deno type-checks the whole test graph first, so a named import of an
// export GREEN has not written yet would take every test in this file dark.
// Read this way, the absence fails exactly the tests that need it.
//
// AC-4's lines are SETTLED: read out of Contract Block 4 verbatim, and asserted
// as whole lines (`split("\n").includes`), so a reworded line fails.

import * as sharedCaptureSchema from "../../../shared/captureSchema.ts";

type ZodLike = { safeParse(v: unknown): { success: boolean } };

/** An export of shared/captureSchema.ts that CAL-126 adds, or a failed assertion naming it. */
function sharedExport<T>(name: string): T {
  const value = (sharedCaptureSchema as Record<string, unknown>)[name];
  assert(
    value !== undefined,
    `shared/captureSchema.ts does not export ${name}`,
  );
  return value as T;
}

function zoneFields(): readonly string[] {
  return sharedExport<readonly string[]>("ZONE_FIELDS");
}

function replyZonesShape(): Record<string, ZodLike> {
  return sharedExport<{ shape: Record<string, ZodLike> }>("replyZonesSchema")
    .shape;
}

type ZonesSchemaProp = {
  type?: string;
  properties?: Record<string, SchemaProp & { properties?: object }>;
  required?: string[];
};

/** The response schema's `zones` property, or a failed assertion saying it is absent. */
function zonesProp(): ZonesSchemaProp {
  const props = (eventItem() as {
    properties: Record<string, unknown>;
  }).properties;
  const zones = props.zones as ZonesSchemaProp | undefined;
  assert(
    zones !== undefined,
    "the Gemini response schema has no zones property, so the model is never asked for a zone",
  );
  return zones;
}

Deno.test("CAL-126 AC-5: the response schema's zones is an OBJECT whose properties are exactly the keys of the shared replyZonesSchema", () => {
  const zones = zonesProp();
  assertEquals(lower(zones.type), "object");
  assertEquals(
    Object.keys(zones.properties ?? {}).sort(),
    Object.keys(replyZonesShape()).sort(),
    "the response schema's zones keys differ from replyZonesSchema's",
  );
});

Deno.test("CAL-126 AC-5: the response schema's zones.confidence is an OBJECT keyed by exactly ZONE_FIELDS, each a NUMBER bounded to 0..1", () => {
  const confidence = zonesProp().properties?.confidence as
    | { type?: string; properties?: Record<string, SchemaProp> }
    | undefined;
  assert(confidence !== undefined, "zones has no confidence property");
  assertEquals(lower(confidence.type), "object");
  const fields = zoneFields();
  assertEquals(
    Object.keys(confidence.properties ?? {}).sort(),
    [...fields].sort(),
    "zones.confidence is not keyed by ZONE_FIELDS",
  );
  for (const key of fields) {
    const p = confidence.properties?.[key];
    assertEquals(
      { key, type: p?.type, minimum: p?.minimum, maximum: p?.maximum },
      { key, type: "NUMBER", minimum: 0, maximum: 1 },
      `zones.confidence.${key} must be a NUMBER with minimum 0 and maximum 1`,
    );
  }
});

Deno.test("CAL-126 AC-5: each zone field is a STRING marked nullable exactly as the shared replyZonesSchema accepts null for it", () => {
  const zones = zonesProp();
  const shape = replyZonesShape();
  const fields = zoneFields();
  assert(fields.length === 2, `ZONE_FIELDS is ${JSON.stringify(fields)}`);
  const expected = Object.fromEntries(
    fields.map((k) => [
      k,
      { type: "STRING", nullable: shape[k]?.safeParse(null).success === true },
    ]),
  );
  // The mirror only means something if the zod side really accepts null; a
  // replyZonesSchema that refused null would make "nullable: false" match.
  for (const k of fields) {
    assert(
      expected[k]!.nullable,
      `replyZonesSchema.${k} does not accept null (Contract Block 1 says it does)`,
    );
  }
  const actual = Object.fromEntries(
    fields.map((k) => [
      k,
      {
        type: zones.properties?.[k]?.type,
        nullable: zones.properties?.[k]?.nullable === true,
      },
    ]),
  );
  assertEquals(
    actual,
    expected,
    "response-schema zone fields (actual) do not mirror replyZonesSchema (expected)",
  );
});

Deno.test("CAL-126 AC-5: the response schema's zones object requires exactly ZONE_FIELDS, so the model is asked for both keys every time", () => {
  assertEquals(
    [...(zonesProp().required ?? [])].sort(),
    [...zoneFields()].sort(),
  );
});

// AC-4: Contract Block 4, verbatim. Each is one whole line of both prompts.
const CAL126_STARTS_AT_LINE =
  "- startsAt and endsAt are ISO-8601 date-times as written or implied by the message, without inventing a time zone: give the clock time the message writes, with no UTC offset and never converted to another zone; for an all-day event use the date only and set allDay to true.";
const CAL126_ZONES_LINE =
  "- zones.startTz and zones.endTz are the IANA time zone ids of startsAt and endsAt, like America/Los_Angeles. Give one only when the message states a time zone (PST is America/Los_Angeles) or names a place that fixes it (an airport, a city, an address); otherwise null.";
const CAL126_ZONE_CONFIDENCE_LINE =
  "- zones.confidence rates startTz and endTz from 0 to 1, for each one you gave.";
/** The line Block 4 replaces; it must be gone. */
const CAL126_OLD_STARTS_AT_LINE =
  "- startsAt and endsAt are ISO-8601 date-times as written or implied by the message, without inventing a time zone; for an all-day event use the date only and set allDay to true.";
/** The unchanged `missing` rule, which the zone-confidence line follows. */
const CAL126_MISSING_LINE =
  "- missing lists every one of title, startsAt, endsAt, location and kind that you could not find.";

const CAL126_PROMPTS: [string, () => string][] = [
  ["text prompt with kinds", () => buildPrompt(CAL101_TEXT, ["Work", "Gym"])],
  ["text prompt with no kinds", () => buildPrompt(CAL101_TEXT, [])],
  ["image prompt with kinds", () => buildImagePrompt(["Work", "Gym"])],
  ["image prompt with no kinds", () => buildImagePrompt([])],
];

for (const [which, build] of CAL126_PROMPTS) {
  Deno.test(`CAL-126 AC-4: the ${which} tells the model to give the clock time as written, with no UTC offset, still without inventing a time zone`, () => {
    const lines = build().split("\n");
    assert(
      lines.includes(CAL126_STARTS_AT_LINE),
      `the ${which} has no line, exactly:\n${CAL126_STARTS_AT_LINE}\n---\n${
        lines.join("\n")
      }`,
    );
    assert(
      lines.some((line) => line.includes("without inventing a time zone")),
      `the ${which} lost the sentence forbidding an invented zone`,
    );
    assert(
      !lines.includes(CAL126_OLD_STARTS_AT_LINE),
      `the ${which} still carries the pre-CAL-126 startsAt line`,
    );
  });

  Deno.test(`CAL-126 AC-4: the ${which} asks for an IANA zone only when the message states one or names a place, otherwise null, directly after the startsAt line`, () => {
    const lines = build().split("\n");
    const at = lines.indexOf(CAL126_ZONES_LINE);
    assert(
      at >= 0,
      `the ${which} has no line, exactly:\n${CAL126_ZONES_LINE}\n---\n${
        lines.join("\n")
      }`,
    );
    assertEquals(
      lines[at - 1],
      CAL126_STARTS_AT_LINE,
      `the ${which}'s zones line does not directly follow the startsAt line`,
    );
  });

  // CAL-142 Block 7: corrected in place. Block 4 puts the details rule lines
  // after this one, so it is no longer the last of the rules; it is followed
  // directly by the first of them. (It still directly follows `missing`.)
  Deno.test(`CAL-126 AC-4: the ${which} asks for a confidence for each zone given, as the rule directly after missing and directly before the details rules`, () => {
    const lines = build().split("\n");
    const at = lines.indexOf(CAL126_ZONE_CONFIDENCE_LINE);
    assert(
      at >= 0,
      `the ${which} has no line, exactly:\n${CAL126_ZONE_CONFIDENCE_LINE}\n---\n${
        lines.join("\n")
      }`,
    );
    assertEquals(
      lines[at - 1],
      CAL126_MISSING_LINE,
      `the ${which}'s zone-confidence line does not directly follow the missing line`,
    );
    assertEquals(
      lines[at + 1],
      CAL142_DETAILS_LINE,
      `the ${which}'s zone-confidence line is not directly followed by the details rule`,
    );
  });
}

// ================================================================ CAL-142
//
// CAL-142 Contract Blocks 2 and 4. AC-9 (the response schema's `details` and
// `from`) is MECHANICAL and read against the shared modules: the property keys
// against `replyDetailSchema.shape` and `replyFromSchema.shape`, the label enum
// against the registry, with an 11-entry literal pin so the derivation cannot
// be empty. AC-1 (the prompt's details lines) is SETTLED: each line is Block
// 4's literal, asserted as a whole line of both prompts.
//
// The new shared exports are read through `sharedExport` (above), so an absent
// one fails naming itself; the prompt builders through `promptExport` (top of
// the file), so the rows signature does not have to exist to type-check.

import {
  GENERAL_DETAIL_LABELS,
  KIND_TEMPLATES,
  TEMPLATE_DETAIL_LABELS,
} from "../../../shared/kindTemplates.ts";

type Cal142SchemaProp = SchemaProp & {
  enum?: string[];
  items?: Cal142SchemaProp;
  properties?: Record<string, Cal142SchemaProp>;
  required?: string[];
};

/** The response schema's `details` or `from`, or a failed assertion saying it is absent. */
function cal142Prop(key: "details" | "from"): Cal142SchemaProp {
  const props = (eventItem() as {
    properties: Record<string, unknown>;
  }).properties;
  const prop = props[key] as Cal142SchemaProp | undefined;
  assert(
    prop !== undefined,
    `the Gemini response schema has no ${key} property, so the model is never asked for ${key}`,
  );
  return prop;
}

function cal142Shape(name: string): Record<string, unknown> {
  return sharedExport<{ shape: Record<string, unknown> }>(name).shape;
}

// ---------------------------------------------------------------- AC-9

Deno.test("CAL-142 AC-9: the response schema's details is an ARRAY of OBJECTs whose properties are exactly the keys of the shared replyDetailSchema", () => {
  const details = cal142Prop("details");
  assertEquals(lower(details.type), "array");
  assertEquals(lower(details.items?.type), "object");
  assertEquals(
    Object.keys(details.items?.properties ?? {}).sort(),
    Object.keys(cal142Shape("replyDetailSchema")).sort(),
    "the response schema's detail keys differ from replyDetailSchema's",
  );
});

Deno.test("CAL-142 AC-9: the response schema's from is an OBJECT whose properties are exactly the keys of the shared replyFromSchema", () => {
  const from = cal142Prop("from");
  assertEquals(lower(from.type), "object");
  assertEquals(
    Object.keys(from.properties ?? {}).sort(),
    Object.keys(cal142Shape("replyFromSchema")).sort(),
    "the response schema's from keys differ from replyFromSchema's",
  );
});

Deno.test("CAL-142 AC-9: a detail's label is a STRING enum of every registry label, each once - the templates' own in KIND_TEMPLATES order, then the general four (11: Confirmation number ... Before you go)", () => {
  const label = cal142Prop("details").items?.properties?.label;
  assert(label !== undefined, "a detail in the response schema has no label");
  assertEquals(label.type, "STRING");
  const expected = [
    ...KIND_TEMPLATES.flatMap((t) => TEMPLATE_DETAIL_LABELS[t]),
    ...GENERAL_DETAIL_LABELS,
  ];
  // Literal pin (Contract Block 2): the derivation cannot quietly be empty.
  assertEquals(expected.length, 11, `the registry gives ${expected}`);
  assertEquals(expected[0], "Confirmation number");
  assertEquals(expected[10], "Before you go");
  assertEquals(
    label.enum,
    expected,
    "the response schema's label enum is not the registry's labels in registry order",
  );
});

Deno.test("CAL-142 AC-9: each confidence of details and from is a NUMBER bounded to 0..1; a detail's value is a STRING; from.value is a STRING the model may answer null for", () => {
  const detail = cal142Prop("details").items?.properties ?? {};
  const from = cal142Prop("from").properties ?? {};
  for (
    const [where, p] of [
      ["details[].confidence", detail.confidence],
      ["from.confidence", from.confidence],
    ] as const
  ) {
    assertEquals(
      { where, type: p?.type, minimum: p?.minimum, maximum: p?.maximum },
      { where, type: "NUMBER", minimum: 0, maximum: 1 },
      `${where} must be a NUMBER with minimum 0 and maximum 1`,
    );
  }
  assertEquals(detail.value?.type, "STRING", "details[].value is not a STRING");
  assertEquals(
    { type: from.value?.type, nullable: from.value?.nullable },
    { type: "STRING", nullable: true },
    "from.value must be a STRING the model may answer null for",
  );
});

// R-1 (diff review round 1, finding 1): the inner `required` lists of Contract
// Block 2 were unpinned, so deleting either left every suite green.
Deno.test("CAL-142 AC-9 (R-1): a detail requires exactly label, value and confidence, and from requires exactly value", () => {
  assertEquals(
    [...(cal142Prop("details").items?.required ?? [])].sort(),
    ["confidence", "label", "value"],
    "details.items.required is not exactly label, value and confidence, so the model may omit part of a detail",
  );
  assertEquals(
    [...(cal142Prop("from").required ?? [])].sort(),
    ["value"],
    "from.required is not exactly [value], so the model may omit from.value",
  );
});

// ---------------------------------------------------------------- AC-1

// Contract Block 4, verbatim. Each is one whole line of both prompts.
const CAL142_DETAILS_LINE =
  "- details lists extra facts the message states, for the event's notes, each with a label, a value and a confidence from 0 to 1. Use only the labels the lines below allow for the kindName you chose, spelled exactly as written here. Leave out a label the message does not state, and never invent a value. Each value is a single line of text.";
const CAL142_GENERAL_LINE =
  "- For every event, whatever its kindName (null included), details may use: Arrive early; What to wear; What to bring; Before you go.";
const CAL142_FLIGHTS_LINE =
  "- When kindName is Flights, details may also use: Confirmation number; Flight number.";
const CAL142_HOTEL_LINE =
  "- When kindName is Hotel stays, details may also use: Room type; Room details; Guests.";
const CAL142_MOVIES_LINE =
  "- When kindName is Movies, details may also use: Screen; Seats.";
const CAL142_FLIGHTS_FROM_LINE =
  "- When kindName is Flights, also give from.value: the place the flight departs from (an airport or a city), with from.confidence from 0 to 1. The place it arrives at stays in location.";
/** Block 4's lines for a second flight kind, under its own name. */
const CAL142_WORK_TRIPS_LINE =
  "- When kindName is Work trips, details may also use: Confirmation number; Flight number.";
const CAL142_WORK_TRIPS_FROM_LINE =
  "- When kindName is Work trips, also give from.value: the place the flight departs from (an airport or a city), with from.confidence from 0 to 1. The place it arrives at stays in location.";
const CAL142_LAST_LINE =
  "- from.value must be null unless a line above asks for it for the kindName you chose.";

/** Block 6's AC-1 kinds: two flight kinds, a hotel and a kind with no booking type. */
const CAL142_KINDS: PromptKindShape[] = [
  { name: "Flights", template: "flight" },
  { name: "Hotel stays", template: "hotel" },
  { name: "Work", template: null },
  { name: "Work trips", template: "flight" },
];

/** No flight kind: a hotel, a movie, no booking type, and a template the registry does not know. */
const CAL142_NO_FLIGHT_KINDS: PromptKindShape[] = [
  { name: "Hotel stays", template: "hotel" },
  { name: "Movies", template: "movie" },
  { name: "Work", template: null },
  { name: "Cruises", template: "cruise" },
];

const CAL142_PROMPTS: [string, (kinds: PromptKindShape[]) => string][] = [
  ["text prompt", (kinds) => promptExport("buildPrompt")(CAL101_TEXT, kinds)],
  ["image prompt", (kinds) => promptExport("buildImagePrompt")(kinds)],
];

function cal142AssertLines(
  which: string,
  prompt: string,
  expected: readonly string[],
): void {
  const lines = prompt.split("\n");
  const absent = expected.filter((line) => !lines.includes(line));
  assertEquals(
    absent,
    [],
    `the ${which} lacks ${absent.length} line(s), exactly as above\n---\n${prompt}`,
  );
}

for (const [which, build] of CAL142_PROMPTS) {
  Deno.test(`CAL-142 AC-1: the ${which} asks for details, with the general labels for every kind`, () => {
    cal142AssertLines(which, build(CAL142_KINDS), [
      CAL142_DETAILS_LINE,
      CAL142_GENERAL_LINE,
    ]);
  });

  Deno.test(`CAL-142 AC-1: the ${which} names Confirmation number and Flight number for the flight kind Flights`, () => {
    cal142AssertLines(which, build(CAL142_KINDS), [CAL142_FLIGHTS_LINE]);
  });

  Deno.test(`CAL-142 AC-1: the ${which} names Room type, Room details and Guests for the hotel kind, and offers it no Confirmation number`, () => {
    const prompt = build(CAL142_KINDS);
    cal142AssertLines(which, prompt, [CAL142_HOTEL_LINE]);
    const hotelLines = prompt.split("\n").filter((line) =>
      line.startsWith("- When kindName is Hotel stays,")
    );
    assertEquals(
      hotelLines.filter((line) => line.includes("Confirmation number")),
      [],
      `the ${which} offers a hotel a confirmation number`,
    );
  });

  Deno.test(`CAL-142 AC-1: the ${which} asks for from.value for each flight kind, under its own name, and for no other kind`, () => {
    const prompt = build(CAL142_KINDS);
    cal142AssertLines(which, prompt, [
      CAL142_FLIGHTS_FROM_LINE,
      CAL142_WORK_TRIPS_LINE,
      CAL142_WORK_TRIPS_FROM_LINE,
    ]);
    assertEquals(
      prompt.split("\n").filter((line) =>
        line.includes("also give from.value")
      ),
      [CAL142_FLIGHTS_FROM_LINE, CAL142_WORK_TRIPS_FROM_LINE],
      `the ${which} asks for from.value for a kind that is not a flight`,
    );
  });

  Deno.test(`CAL-142 AC-1: the ${which} gives a kind with no booking type (Work) no line of its own`, () => {
    const prompt = build(CAL142_KINDS);
    cal142AssertLines(which, prompt, [CAL142_GENERAL_LINE]);
    assertEquals(
      prompt.split("\n").filter((line) =>
        line.startsWith("- When kindName is Work,")
      ),
      [],
      `the ${which} has a line of its own for Work, whose template is null`,
    );
  });

  Deno.test(`CAL-142 AC-1: the ${which}'s details lines come in Block 4's order, directly after zones.confidence, and are the last of the rules`, () => {
    const lines = build(CAL142_KINDS).split("\n");
    const at = lines.indexOf(CAL126_ZONE_CONFIDENCE_LINE);
    assert(at >= 0, `the ${which} lost the zones.confidence line`);
    const expected = [
      CAL142_DETAILS_LINE,
      CAL142_GENERAL_LINE,
      CAL142_FLIGHTS_LINE,
      CAL142_FLIGHTS_FROM_LINE,
      CAL142_HOTEL_LINE,
      CAL142_WORK_TRIPS_LINE,
      CAL142_WORK_TRIPS_FROM_LINE,
      CAL142_LAST_LINE,
      "",
    ];
    assertEquals(
      lines.slice(at + 1, at + 1 + expected.length),
      expected,
      `the ${which}'s rules after zones.confidence are not Block 4's lines in Block 4's order`,
    );
  });

  Deno.test(`CAL-142 AC-1: the ${which} with no flight kind asks for from.value for nobody, still ends with the from-must-be-null line, and names the movie kind's labels`, () => {
    const prompt = build(CAL142_NO_FLIGHT_KINDS);
    cal142AssertLines(which, prompt, [
      CAL142_DETAILS_LINE,
      CAL142_GENERAL_LINE,
      CAL142_HOTEL_LINE,
      CAL142_MOVIES_LINE,
      CAL142_LAST_LINE,
    ]);
    const lines = prompt.split("\n");
    assertEquals(
      lines.filter((line) => line.includes("also give from.value")),
      [],
      `the ${which} asks for from.value with no flight kind`,
    );
    assertEquals(
      lines.filter((line) =>
        line.startsWith("- When kindName is Cruises,") ||
        line.startsWith("- When kindName is Work,")
      ),
      [],
      `the ${which} has a line of its own for a kind whose template the registry does not know`,
    );
  });

  Deno.test(`CAL-142 AC-1: the ${which} for an owner with no kinds asks for the general labels only, and from.value for nobody`, () => {
    const lines = build([]).split("\n");
    const at = lines.indexOf(CAL126_ZONE_CONFIDENCE_LINE);
    assert(at >= 0, `the ${which} lost the zones.confidence line`);
    assertEquals(
      lines.slice(at + 1, at + 5),
      [CAL142_DETAILS_LINE, CAL142_GENERAL_LINE, CAL142_LAST_LINE, ""],
      `the ${which} for no kinds is not the details line, the general line and the last line`,
    );
    assertEquals(
      lines.filter((line) => line.includes("also give from.value")),
      [],
    );
  });

  // Block 4: "a second assertion may rebuild them from the registry, but never
  // only that". The literals above are the first assertion; this is the second.
  Deno.test(`CAL-142 AC-1: the ${which}'s labels are the registry's, joined with "; ", for every booking type`, () => {
    const kinds = KIND_TEMPLATES.map((t) => ({
      name: `Kind ${t}`,
      template: t,
    }));
    const prompt = build(kinds);
    cal142AssertLines(which, prompt, [
      `- For every event, whatever its kindName (null included), details may use: ${
        GENERAL_DETAIL_LABELS.join("; ")
      }.`,
      ...KIND_TEMPLATES.map((t) =>
        `- When kindName is Kind ${t}, details may also use: ${
          TEMPLATE_DETAIL_LABELS[t].join("; ")
        }.`
      ),
    ]);
  });
}

// ================================================================ CAL-148
//
// CAL-148 Contract Blocks 2 and 4. The response schema's top level is pinned
// exactly as Block 2 writes it (the per-event object is pinned by every test
// above, through `eventItem`). AC-6 is MECHANICAL: Block 4's lines are read
// out verbatim and asserted as whole lines, in place.

Deno.test("CAL-148 Block 2: the response schema is an OBJECT whose one property, events, is required and is an ARRAY of event OBJECTs with no maxItems or minItems", () => {
  const s = geminiResponseSchema as {
    type?: string;
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  assertEquals(lower(s.type), "object");
  assertEquals(Object.keys(s.properties ?? {}), ["events"]);
  assertEquals(s.required, ["events"]);
  const events = s.properties?.events ?? {};
  assertEquals(lower(events.type), "array");
  assertEquals(lower((eventItem() as { type?: string }).type), "object");
  // PO decision 8: the model is told no maximum; an empty list is AC-4's reply.
  assertEquals(
    Object.keys(events).filter((k) => /items$/i.test(k) && k !== "items"),
    [],
    "events carries a maxItems or minItems",
  );
});

// Block 4, verbatim.
const CAL148_TEXT_FIRST_LINE =
  "Extract every calendar event from the message below, which the calendar's owner shared from another app (often a booking or confirmation e-mail).";
const CAL148_IMAGE_FIRST_LINE =
  "Extract every calendar event from the attached image, which the calendar's owner shared from another app. The image is the message: most often a screenshot of a booking or confirmation e-mail. Read the events from what the image shows.";
const CAL148_RULE_LINES = [
  "- Return each event the message holds as its own entry of events, in the order the message gives them. A message often holds several: an outbound and a return flight are two events, and a hotel stay booked with them is a third. Never merge two events into a single entry, and never return the same event twice.",
  "- If the message holds no event at all, return an empty events list.",
  "- Every rule below applies to each event on its own.",
];
/** The rule the three new lines come directly before (CAL-101 AC-1's line). */
const CAL148_TODAY_LINE =
  "- Today's date is not known to you. Do not guess a year, month or day the message does not state or imply.";

const CAL148_PROMPTS: [string, () => string, string][] = [
  [
    "text prompt with kinds",
    () => buildPrompt(CAL101_TEXT, ["Work", "Gym"]),
    CAL148_TEXT_FIRST_LINE,
  ],
  [
    "text prompt with no kinds",
    () => buildPrompt(CAL101_TEXT, []),
    CAL148_TEXT_FIRST_LINE,
  ],
  [
    "image prompt with kinds",
    () => buildImagePrompt(["Work", "Gym"]),
    CAL148_IMAGE_FIRST_LINE,
  ],
  [
    "image prompt with no kinds",
    () => buildImagePrompt([]),
    CAL148_IMAGE_FIRST_LINE,
  ],
];

for (const [which, build, firstLine] of CAL148_PROMPTS) {
  Deno.test(`CAL-148 AC-6: the ${which} opens by asking for every calendar event, and its opening instruction does not say one`, () => {
    const lines = build().split("\n");
    assertEquals(lines[0], firstLine, `the ${which}'s first line`);
    assert(
      !/\bone\b/i.test(lines[0] ?? ""),
      `the ${which}'s opening instruction still says one: ${lines[0]}`,
    );
    assert(
      !build().includes("Extract one"),
      `the ${which} still says "Extract one"`,
    );
  });

  Deno.test(`CAL-148 AC-6: the ${which} asks for each event as its own entry, an empty list for none, and each rule per event - directly after Rules: and before the date rule`, () => {
    const lines = build().split("\n");
    const at = lines.indexOf("Rules:");
    assert(at >= 0, `the ${which} has no Rules: line`);
    assertEquals(
      lines.slice(at, at + 5),
      ["Rules:", ...CAL148_RULE_LINES, CAL148_TODAY_LINE],
      `the ${which}'s first rules are not Block 4's three lines, in order, before the date rule`,
    );
  });

  Deno.test(`CAL-148 AC-6 (PO decision 8): the ${which} names no maximum number of events`, () => {
    const prompt = build();
    assertEquals(
      prompt.split("\n").filter((line) =>
        /\b(10|11|ten|eleven|maximum|at most|up to)\b/i.test(line)
      ),
      [],
      `the ${which} names a maximum`,
    );
  });
}
