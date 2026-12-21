import { z } from "zod";

// Before any schema is built: skips zod's `new Function` eval probe and its
// generated parsers, which `script-src 'self'` refuses (CAL-106).
z.config({ jitless: true });

/**
 * The capture vocabulary (CAL-018). `missing` and `confidence` name fields in
 * these terms; the proposal carries the kind as `kindName`.
 */
export const CAPTURE_FIELDS = [
  "title",
  "startsAt",
  "endsAt",
  "location",
  "kind",
] as const;
export type CaptureField = (typeof CAPTURE_FIELDS)[number];

const captureField = z.enum(CAPTURE_FIELDS);

/** The proposed event. Strict: an extra key is a reply we cannot read. */
export const proposalSchema = z
  .object({
    title: z.string().nullable(),
    startsAt: z.string().nullable(),
    endsAt: z.string().nullable(),
    allDay: z.boolean(),
    location: z.string().nullable(),
    kindName: z.string().nullable(),
  })
  .strict();

/**
 * 0..1 per field, every key optional. `partialRecord`, because zod 4's
 * `record` over an enum key requires every key.
 */
export const confidenceSchema = z.partialRecord(
  captureField,
  z.number().min(0).max(1),
);

export const missingSchema = z.array(captureField);

/** The two zone fields (CAL-126), in this order wherever they are listed. */
export const ZONE_FIELDS = ["startTz", "endTz"] as const;
export type ZoneField = (typeof ZONE_FIELDS)[number];

/** 0..1 per zone field, every key optional; an unknown key is refused. */
export const zoneConfidenceSchema = z.partialRecord(
  z.enum(ZONE_FIELDS),
  z.number().min(0).max(1),
);

/**
 * What the model may return under `zones`. Every key optional, and not
 * strict: absent and null both mean "no zone"; an unknown key is dropped.
 */
export const replyZonesSchema = z.object({
  startTz: z.string().nullable().optional(),
  endTz: z.string().nullable().optional(),
  confidence: zoneConfidenceSchema.optional(),
});

/**
 * What the function returns under `zones`. Every key present; `missing`
 * lists the sides whose zone is null, and `confidence` keys only the others.
 */
export const zonesSchema = z.object({
  startTz: z.string().nullable(),
  endTz: z.string().nullable(),
  confidence: zoneConfidenceSchema,
  missing: z.array(z.enum(ZONE_FIELDS)),
});

const rating = z.number().min(0).max(1);

/**
 * What the model may return as one detail (CAL-142). Not strict; a null or
 * absent value means "nothing". The label is a string here: which labels a
 * kind may use is the registry's (shared/kindTemplates.ts), not the schema's.
 */
export const replyDetailSchema = z.object({
  label: z.string(),
  value: z.string().nullable().optional(),
  confidence: rating.optional(),
});

/** What the model may return under `from`. Every key optional. */
export const replyFromSchema = z.object({
  value: z.string().nullable().optional(),
  confidence: rating.optional(),
});

/** One detail the function returns: a registry label, a one-line non-empty value. */
export const detailSchema = z.object({
  label: z.string(),
  value: z.string(),
  confidence: rating.optional(),
});

/** A flight's From as the function returns it; the response's `from` is this or null. */
export const fromSchema = z.object({
  value: z.string(),
  confidence: rating.optional(),
});

/**
 * One event as the model writes it (an entry of `geminiEnvelopeSchema`'s
 * `events`; the Gemini responseSchema mirrors it). The zones, details and
 * From ride in their own keys: `proposal` is strict and `confidence` and
 * `missing` are keyed by the capture vocabulary, so a v1 client would refuse
 * them anywhere else.
 */
export const geminiReplySchema = z.object({
  proposal: proposalSchema,
  confidence: confidenceSchema,
  missing: missingSchema,
  zones: replyZonesSchema.optional(),
  details: z.array(replyDetailSchema).nullable().optional(),
  from: replyFromSchema.nullable().optional(),
});

/**
 * What the model must return (CAL-148): every event the message holds, each a
 * `geminiReplySchema`. The entries are `unknown` here on purpose: one bad
 * event must not fail the whole reply (AC-5), so the handler parses each.
 */
export const geminiEnvelopeSchema = z.object({
  events: z.array(z.unknown()),
});

/** One proposal as the function returns it: the v1 keys and their v2 companions. */
export const captureItemSchema = z.object({
  proposal: proposalSchema,
  confidence: confidenceSchema,
  missing: missingSchema,
  zones: zonesSchema.optional(),
  details: z.array(detailSchema).optional(),
  from: fromSchema.nullable().optional(),
});

/**
 * What the function returns to the client: the first proposal in the v1 keys,
 * and (CAL-148) every proposal in `proposals`, with `more` true when the
 * function capped the list. `zones`, `details`, `from`, `proposals` and `more`
 * are optional so a client still reads a function that has not been
 * redeployed; this one always sends them. No maximum on `proposals`: the cap
 * is the function's.
 */
export const captureResponseSchema = captureItemSchema.extend({
  jobId: z.string().uuid(),
  proposals: z.array(captureItemSchema).optional(),
  more: z.boolean().optional(),
});

export type Proposal = z.infer<typeof proposalSchema>;
export type Zones = z.infer<typeof zonesSchema>;
export type CaptureDetail = z.infer<typeof detailSchema>;
export type CaptureFrom = z.infer<typeof fromSchema>;
export type GeminiReply = z.infer<typeof geminiReplySchema>;
export type GeminiEnvelope = z.infer<typeof geminiEnvelopeSchema>;
export type CaptureItem = z.infer<typeof captureItemSchema>;
export type CaptureResponse = z.infer<typeof captureResponseSchema>;
