import { describe, expect, test } from "vitest";
import {
  CAPTURE_FIELDS,
  captureResponseSchema,
  confidenceSchema,
  geminiReplySchema,
  missingSchema,
  proposalSchema,
} from "./captureSchema.ts";
import * as captureSchemaModule from "./captureSchema.ts";

// CAL-018 Contract Block 1 (AC-1, AC-2, AC-3). The rejections are MECHANICAL:
// each one is a reply the handler must turn into 502 {error: "unreadable"},
// so each is pinned here against the one schema both runtimes share.

const PROPOSAL = {
  title: "Dentist check-up",
  startsAt: "2026-11-03T09:30:00+00:00",
  endsAt: "2026-11-03T10:00:00+00:00",
  allDay: false,
  location: "12 High Street",
  kindName: "Doctor",
};

const REPLY = {
  proposal: PROPOSAL,
  confidence: {
    title: 0.95,
    startsAt: 0.9,
    endsAt: 0.6,
    location: 0.8,
    kind: 0.7,
  },
  missing: [],
};

const JOB_ID = "3f1c9a52-6b7e-4d2a-9c11-0a5b2e7d8f40";

function withProposal(patch: Record<string, unknown>) {
  return { ...REPLY, proposal: { ...PROPOSAL, ...patch } };
}

describe("the capture vocabulary", () => {
  test("names exactly title, startsAt, endsAt, location and kind, in that order", () => {
    expect([...CAPTURE_FIELDS]).toEqual([
      "title",
      "startsAt",
      "endsAt",
      "location",
      "kind",
    ]);
  });
});

describe("a model reply the schema accepts", () => {
  test("a complete reply with every field and every confidence parses unchanged", () => {
    expect(geminiReplySchema.parse(REPLY)).toEqual(REPLY);
  });

  test("a reply where the model found nothing: null fields, no confidences, everything missing", () => {
    const empty = {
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
    };
    expect(geminiReplySchema.safeParse(empty).success).toBe(true);
  });

  test("every confidence key is optional: a reply rating only the title parses", () => {
    expect(
      geminiReplySchema.safeParse({ ...REPLY, confidence: { title: 0.5 } })
        .success,
    ).toBe(true);
  });

  test("confidence 0 and confidence 1 are both inside the range", () => {
    expect(confidenceSchema.safeParse({ title: 0, kind: 1 }).success).toBe(
      true,
    );
  });

  test("an all-day event is carried as allDay true", () => {
    expect(
      proposalSchema.safeParse({ ...PROPOSAL, allDay: true }).success,
    ).toBe(true);
  });
});

describe("a model reply the schema rejects (AC-3 -> 502 unreadable)", () => {
  test("a confidence of 1.5 is above the 0..1 range and fails", () => {
    expect(
      geminiReplySchema.safeParse({ ...REPLY, confidence: { title: 1.5 } })
        .success,
    ).toBe(false);
  });

  test("a confidence of -0.1 is below the 0..1 range and fails", () => {
    expect(
      geminiReplySchema.safeParse({ ...REPLY, confidence: { endsAt: -0.1 } })
        .success,
    ).toBe(false);
  });

  test("a confidence that is a string, not a number, fails", () => {
    expect(confidenceSchema.safeParse({ title: "0.9" }).success).toBe(false);
  });

  test("a confidence keyed kindName (the proposal's name, not the vocabulary's) fails", () => {
    expect(confidenceSchema.safeParse({ kindName: 0.5 }).success).toBe(false);
  });

  test("a confidence keyed allDay, which is not a capture field, fails", () => {
    expect(confidenceSchema.safeParse({ allDay: 0.5 }).success).toBe(false);
  });

  test("a proposal missing its location key fails", () => {
    const { location: _dropped, ...rest } = PROPOSAL;
    expect(
      geminiReplySchema.safeParse({ ...REPLY, proposal: rest }).success,
    ).toBe(false);
  });

  test("a proposal missing its kindName key fails", () => {
    const { kindName: _dropped, ...rest } = PROPOSAL;
    expect(proposalSchema.safeParse(rest).success).toBe(false);
  });

  test("a reply missing its missing array fails", () => {
    const { missing: _dropped, ...rest } = REPLY;
    expect(geminiReplySchema.safeParse(rest).success).toBe(false);
  });

  test("a reply missing its confidence object fails", () => {
    const { confidence: _dropped, ...rest } = REPLY;
    expect(geminiReplySchema.safeParse(rest).success).toBe(false);
  });

  test("a reply missing its proposal fails", () => {
    const { proposal: _dropped, ...rest } = REPLY;
    expect(geminiReplySchema.safeParse(rest).success).toBe(false);
  });

  test("a proposal with an extra key fails, because the proposal is strict", () => {
    expect(
      geminiReplySchema.safeParse(withProposal({ notes: "bring card" }))
        .success,
    ).toBe(false);
  });

  test('allDay as the string "true" fails', () => {
    expect(
      geminiReplySchema.safeParse(withProposal({ allDay: "true" })).success,
    ).toBe(false);
  });

  test("allDay as null fails: it is a boolean, never unknown", () => {
    expect(
      proposalSchema.safeParse({ ...PROPOSAL, allDay: null }).success,
    ).toBe(false);
  });

  test("a title that is a number, not a string or null, fails", () => {
    expect(proposalSchema.safeParse({ ...PROPOSAL, title: 42 }).success).toBe(
      false,
    );
  });

  test('missing naming "kindName" instead of "kind" fails', () => {
    expect(missingSchema.safeParse(["kindName"]).success).toBe(false);
  });

  test('missing naming "allDay", which is not a capture field, fails', () => {
    expect(missingSchema.safeParse(["allDay"]).success).toBe(false);
  });

  test("missing as a bare string rather than an array fails", () => {
    expect(
      geminiReplySchema.safeParse({ ...REPLY, missing: "kind" }).success,
    ).toBe(false);
  });
});

describe("the response the function returns to the client", () => {
  test("is the reply plus a uuid jobId", () => {
    const response = { ...REPLY, jobId: JOB_ID };
    expect(captureResponseSchema.parse(response)).toEqual(response);
  });

  test("without a jobId fails", () => {
    expect(captureResponseSchema.safeParse(REPLY).success).toBe(false);
  });

  test("with a jobId that is not a uuid fails", () => {
    expect(
      captureResponseSchema.safeParse({ ...REPLY, jobId: "job-1" }).success,
    ).toBe(false);
  });

  test("still enforces the reply's rules: a confidence of 1.5 fails here too", () => {
    expect(
      captureResponseSchema.safeParse({
        ...REPLY,
        confidence: { kind: 1.5 },
        jobId: JOB_ID,
      }).success,
    ).toBe(false);
  });
});

// ================================================================ CAL-126
//
// CAL-126 Contract Block 1 and Block 5 (the schema's half of AC-1, AC-2, AC-3
// and AC-6). The zones travel in a new top-level `zones` key and nowhere else:
// `proposal`, `confidence` and `missing` keep their v1 shape exactly, because a
// cached v1 client's proposal schema is strict and its confidence and missing
// are keyed by the capture vocabulary.
//
// The new exports are read through a namespace import: a named import of an
// export GREEN has not written yet would fail the typecheck gate over this
// whole file. Read this way, each absence is a failed assertion naming it.
// (The namespace import itself is at the top of the file.)

type Schema = {
  parse(value: unknown): unknown;
  safeParse(value: unknown): { success: boolean };
  shape: Record<string, unknown>;
};

function exported<T>(name: string): T {
  const value = (captureSchemaModule as Record<string, unknown>)[name];
  expect(
    value,
    `shared/captureSchema.ts does not export ${name}`,
  ).not.toBeUndefined();
  return value as T;
}

const REPLY_ZONES = {
  startTz: "America/Los_Angeles",
  endTz: "America/New_York",
  confidence: { startTz: 0.9, endTz: 0.7 },
};

const RESPONSE_ZONES = {
  startTz: "America/Los_Angeles",
  endTz: "America/New_York",
  confidence: { startTz: 0.9, endTz: 0.7 },
  missing: [],
};

const NO_ZONES = {
  startTz: null,
  endTz: null,
  confidence: {},
  missing: ["startTz", "endTz"],
};

describe("CAL-126: the zone exports", () => {
  test("ZONE_FIELDS names exactly startTz and endTz, in that order", () => {
    expect([...exported<readonly string[]>("ZONE_FIELDS")]).toEqual([
      "startTz",
      "endTz",
    ]);
  });

  test("replyZonesSchema has exactly the keys startTz, endTz and confidence", () => {
    expect(
      Object.keys(exported<Schema>("replyZonesSchema").shape).sort(),
    ).toEqual(["confidence", "endTz", "startTz"]);
  });

  test("zonesSchema has exactly the keys startTz, endTz, confidence and missing", () => {
    expect(Object.keys(exported<Schema>("zonesSchema").shape).sort()).toEqual([
      "confidence",
      "endTz",
      "missing",
      "startTz",
    ]);
  });

  test("zoneConfidenceSchema takes 0..1 per zone field, every key optional, and refuses a capture field as a key", () => {
    const s = exported<Schema>("zoneConfidenceSchema");
    expect(s.safeParse({}).success).toBe(true);
    expect(s.safeParse({ startTz: 0, endTz: 1 }).success).toBe(true);
    expect(s.safeParse({ endTz: 1.5 }).success).toBe(false);
    expect(s.safeParse({ title: 0.5 }).success).toBe(false);
  });
});

describe("CAL-126: a model reply's zones", () => {
  test("a reply with both zones and both confidences parses with its zones kept (AC-1)", () => {
    const reply = { ...REPLY, zones: REPLY_ZONES };
    expect(geminiReplySchema.parse(reply)).toEqual(reply);
  });

  test("a reply with no zones key still parses, and gains none (AC-3)", () => {
    expect(geminiReplySchema.parse(REPLY)).toEqual(REPLY);
  });

  test("a reply with an empty zones object parses with zones {} (AC-3)", () => {
    const reply = { ...REPLY, zones: {} };
    expect(geminiReplySchema.parse(reply)).toEqual(reply);
  });

  test("a reply with each zone null parses with both nulls kept (AC-3)", () => {
    const reply = { ...REPLY, zones: { startTz: null, endTz: null } };
    expect(geminiReplySchema.parse(reply)).toEqual(reply);
  });

  test("a zone string that is not an IANA id (PST) is still a readable reply; nulling it is the function's job (AC-2)", () => {
    const reply = { ...REPLY, zones: { startTz: "PST", endTz: "" } };
    expect(geminiReplySchema.parse(reply)).toEqual(reply);
  });

  test("an unknown key inside zones is dropped, not refused: zones is not strict", () => {
    expect(
      geminiReplySchema.parse({
        ...REPLY,
        zones: { startTz: "UTC", note: "x" },
      }),
    ).toEqual({ ...REPLY, zones: { startTz: "UTC" } });
  });

  test('zones that is the string "x" fails', () => {
    expect(geminiReplySchema.safeParse({ ...REPLY, zones: "x" }).success).toBe(
      false,
    );
  });

  test("a start zone that is the number 5 fails", () => {
    expect(
      geminiReplySchema.safeParse({ ...REPLY, zones: { startTz: 5 } }).success,
    ).toBe(false);
  });

  test("a zone confidence of 1.5 fails", () => {
    expect(
      geminiReplySchema.safeParse({
        ...REPLY,
        zones: { confidence: { startTz: 1.5 } },
      }).success,
    ).toBe(false);
  });

  test("a zone confidence keyed title, a capture field and not a zone field, fails", () => {
    expect(
      geminiReplySchema.safeParse({
        ...REPLY,
        zones: { confidence: { title: 0.5 } },
      }).success,
    ).toBe(false);
  });
});

describe("CAL-126: the v1 shapes do not move (AC-6)", () => {
  test("a proposal carrying startTz still fails: the proposal stays strict", () => {
    expect(
      proposalSchema.safeParse({ ...PROPOSAL, startTz: "UTC" }).success,
    ).toBe(false);
  });

  test("a confidence keyed startTz still fails: the capture confidence is keyed by the vocabulary only", () => {
    expect(confidenceSchema.safeParse({ startTz: 0.9 }).success).toBe(false);
  });

  test('a missing array naming "startTz" still fails: missing is the capture vocabulary only', () => {
    expect(missingSchema.safeParse(["startTz"]).success).toBe(false);
  });
});

describe("CAL-126: the response's zones", () => {
  test("a response with zones parses with them kept (AC-1)", () => {
    const response = { ...REPLY, zones: RESPONSE_ZONES, jobId: JOB_ID };
    expect(captureResponseSchema.parse(response)).toEqual(response);
  });

  test("a response whose zones are both null and both missing parses unchanged (AC-3)", () => {
    const response = { ...REPLY, zones: NO_ZONES, jobId: JOB_ID };
    expect(captureResponseSchema.parse(response)).toEqual(response);
  });

  test("a response without zones still parses: a function not yet redeployed is readable", () => {
    const response = { ...REPLY, jobId: JOB_ID };
    expect(captureResponseSchema.parse(response)).toEqual(response);
  });

  test("a response whose zones lacks missing fails: every key of the response's zones is present", () => {
    const { missing: _dropped, ...zones } = RESPONSE_ZONES;
    expect(
      captureResponseSchema.safeParse({ ...REPLY, zones, jobId: JOB_ID })
        .success,
    ).toBe(false);
  });

  test("a response whose zones lacks startTz fails", () => {
    const { startTz: _dropped, ...zones } = RESPONSE_ZONES;
    expect(
      captureResponseSchema.safeParse({ ...REPLY, zones, jobId: JOB_ID })
        .success,
    ).toBe(false);
  });

  test('a response whose zones.missing names "title" fails: it lists zone fields only', () => {
    expect(
      captureResponseSchema.safeParse({
        ...REPLY,
        zones: { ...NO_ZONES, missing: ["title"] },
        jobId: JOB_ID,
      }).success,
    ).toBe(false);
  });

  test("a response whose zones is null fails: absent is allowed, null is not", () => {
    expect(
      captureResponseSchema.safeParse({ ...REPLY, zones: null, jobId: JOB_ID })
        .success,
    ).toBe(false);
  });
});
