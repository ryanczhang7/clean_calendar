// The booking-type registry (CAL-136): which details capture asks for per
// template, and which extra event fields a template adds. Labels are read out
// of docs/wiki/design/kind-templates.md, "The fixed labels", verbatim.
//
// This module depends on nothing, on purpose: the architecture's "zod runs
// jitless" rule keeps shared/captureSchema.ts the only client module that
// loads zod, and shared/kindTemplates.test.ts pins that this file has no
// dependency of any kind.

export const KIND_TEMPLATES = ["flight", "hotel", "movie"] as const;
export type KindTemplate = (typeof KIND_TEMPLATES)[number];

export const GENERAL_DETAIL_LABELS: readonly string[] = [
  "Arrive early",
  "What to wear",
  "What to bring",
  "Before you go",
];

export const TEMPLATE_DETAIL_LABELS: Readonly<
  Record<KindTemplate, readonly string[]>
> = {
  flight: ["Confirmation number", "Flight number"],
  hotel: ["Room type", "Room details", "Guests"],
  movie: ["Screen", "Seats"],
};

export type TemplateEventField = "from";

export const TEMPLATE_EVENT_FIELDS: Readonly<
  Record<KindTemplate, readonly TemplateEventField[]>
> = {
  flight: ["from"],
  hotel: [],
  movie: [],
};

// The value is a database column or a model's reply, so it is matched against
// the three names exactly. Matching the list rather than indexing a table keeps
// names every object inherits ("constructor", "__proto__") from answering.
export function asKindTemplate(
  value: string | null | undefined,
): KindTemplate | null {
  return (KIND_TEMPLATES as readonly unknown[]).includes(value)
    ? (value as KindTemplate)
    : null;
}

// The template's own labels in order, then the four general ones. An index
// into this list is a label's registry position.
export function detailLabelsFor(
  template: string | null | undefined,
): readonly string[] {
  const t = asKindTemplate(template);
  return t === null
    ? GENERAL_DETAIL_LABELS
    : [...TEMPLATE_DETAIL_LABELS[t], ...GENERAL_DETAIL_LABELS];
}

export function eventFieldsFor(
  template: string | null | undefined,
): readonly TemplateEventField[] {
  const t = asKindTemplate(template);
  return t === null ? [] : TEMPLATE_EVENT_FIELDS[t];
}
