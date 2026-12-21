import { parseRecurrence, type Recurrence } from "../../shared/recurrence";
import type { Database, Json } from "./database.types";

// Domain types and their mappers to and from PostgREST rows (CAL-005, AC-1).
// Rows are snake_case; the domain is camelCase. Event times (`startsAt`,
// `endsAt`) are `Date`s; the server's bookkeeping stamps (`createdAt`,
// `updatedAt`, `deletedAt`) stay its exact strings, because `updatedAt` is
// the token a conditional update sends back byte for byte and a `Date` would
// drop its microseconds. `occurrenceDate` is a calendar date, so a string.

type Tables = Database["public"]["Tables"];
export type KindRow = Tables["kinds"]["Row"];
export type EventRow = Tables["events"]["Row"];
export type EventOverrideRow = Tables["event_overrides"]["Row"];
export type ReminderRow = Tables["reminders"]["Row"];

export type Kind = {
  id: string;
  name: string;
  colorLight: string;
  colorDark: string;
  sortOrder: number;
  isDefault: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** CAL-137 Block 2. The booking type exactly as the server wrote it, not a
   *  `KindTemplate`: a value the registry does not know is kept, and readers
   *  ask `shared/kindTemplates.ts`, which answers none for it. `null` is
   *  "none"; an absent key is a kind built by code that does not know the
   *  field - a reader treats it as null. */
  template?: string | null;
  /** CAL-145 Block 5. The icon key exactly as the server wrote it, not an
   *  `IconKey`: a key the set does not have is kept, and `KindIcon` draws
   *  nothing for it. `null` is "no icon"; an absent key is a kind built by
   *  code that does not know the field - a reader treats it as null. */
  icon?: string | null;
};

/** CAL-137 Block 2. A row's `details` as stored: a JSON object, keys not
 *  interpreted here. */
export type EventDetails = { [key: string]: Json | undefined };

// CAL-130 Block 2: the stored rule is the shared one, every v2 key.
export type { Recurrence } from "../../shared/recurrence";

export type Event = {
  id: string;
  title: string;
  kindId: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  location: string | null;
  notes: string | null;
  recurrence: Recurrence | null;
  origin: "manual" | "capture";
  captureJobId: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** CAL-015 Block 6: set only by the cached events store from the outbox;
   *  never stored, never sent. Absent (no key at all) when nothing is pending. */
  sync?: "saving" | "failed";
  /** CAL-024 Block 3: set only on an expanded occurrence of a recurring
   *  series; never stored, never sent. Absent (no key) on a stored row. */
  occurrenceDate?: string;
  /** CAL-119 Block 2. `YYYY-MM-DD`, all-day rows only; the INCLUSIVE last
   *  day for `endDate`. Zones are IANA ids. `null` is "none" as the server
   *  or the cache upgrade stored it; an absent key is a row built by code that
   *  does not know dates yet - a reader treats it as null. */
  startDate?: string | null;
  endDate?: string | null;
  startTz?: string | null;
  endTz?: string | null;
  /** CAL-137 Block 2. `null` is "none"; an absent key reads as null. */
  details?: EventDetails | null;
};

export type EventOverride = {
  id: string;
  eventId: string;
  /** `YYYY-MM-DD` - a calendar date, never an instant. */
  occurrenceDate: string;
  cancelled: boolean;
  title: string | null;
  kindId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  allDay: boolean | null;
  location: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  /** CAL-119 Block 2. `YYYY-MM-DD`, all-day rows only; the INCLUSIVE last
   *  day for `endDate`. Zones are IANA ids. `null` is "none" as the server
   *  or the cache upgrade stored it; an absent key is a row built by code that
   *  does not know dates yet - a reader treats it as null. */
  startDate?: string | null;
  endDate?: string | null;
  startTz?: string | null;
  endTz?: string | null;
  /** CAL-137 Block 2. `null` is "none"; an absent key reads as null. */
  details?: EventDetails | null;
};

/** CAL-026 Block 2. A row with `occurrenceDate` null is the event's template;
 *  a dated row is one the scheduler materialised for an occurrence. */
export type Reminder = {
  id: string;
  eventId: string;
  /** May be negative: -540 is 09:00 on an all-day event's day (CAL-057). */
  minutesBefore: number;
  sentAt: string | null;
  occurrenceDate: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NewKind = Omit<
  Kind,
  "id" | "createdAt" | "updatedAt" | "deletedAt"
>;
export type NewEvent = Omit<
  Event,
  "id" | "createdAt" | "updatedAt" | "deletedAt"
>;
export type NewEventOverride = Omit<
  EventOverride,
  "id" | "createdAt" | "updatedAt"
>;

export type NewReminder = Omit<
  Reminder,
  "id" | "createdAt" | "updatedAt" | "deletedAt"
>;

export type KindPatch = Partial<NewKind>;
export type EventPatch = Partial<NewEvent>;
export type EventOverridePatch = Partial<NewEventOverride>;
export type ReminderPatch = Partial<Pick<NewReminder, "minutesBefore">>;

type Bookkeeping = "id" | "created_at" | "updated_at" | "deleted_at";
// CAL-137 Block 2: the columns they had required, the new one optional;
// CAL-145 Block 5: `icon` joins it.
export type KindInsert = Omit<KindRow, Bookkeeping | "template" | "icon"> &
  Partial<Pick<KindRow, "template" | "icon">>;
// CAL-119 Block 2: the v1 columns required, the four new columns optional;
// CAL-137 Block 2: `details` joins them.
type DateZoneCols = "start_date" | "end_date" | "start_tz" | "end_tz";
type OptionalEventCols = DateZoneCols | "details";
export type EventInsert = Omit<EventRow, Bookkeeping | OptionalEventCols> &
  Partial<Pick<EventRow, OptionalEventCols>>;
export type EventOverrideInsert = Omit<
  EventOverrideRow,
  Bookkeeping | OptionalEventCols
> &
  Partial<Pick<EventOverrideRow, OptionalEventCols>>;
export type ReminderInsert = Omit<ReminderRow, Bookkeeping>;

// --- helpers -----------------------------------------------------------------

function iso(d: Date): string;
function iso(d: Date | undefined): string | undefined;
function iso(d: Date | null): string | null;
function iso(d: Date | null | undefined): string | null | undefined;
function iso(d: Date | null | undefined): string | null | undefined {
  return d instanceof Date ? d.toISOString() : d;
}

function instantOrNull(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

// Sets `key` only when `value` was named: a PATCH body never carries a column
// the caller did not mention, and an `undefined` is "not mentioned".
function put<R, K extends keyof R>(
  out: Partial<R>,
  key: K,
  value: R[K] | undefined,
): void {
  if (value !== undefined) out[key] = value;
}

// CAL-119 Block 3: dates and zones are strings on both sides. One rule for
// every mapper: `undefined` (a v1-shaped row or object) makes no key; `null`
// and a string are carried as they are.
type DateZone = Pick<Event, "startDate" | "endDate" | "startTz" | "endTz">;
type DateZoneColumns = Partial<Pick<EventRow, DateZoneCols>>;

function toDateZone(row: DateZoneColumns): DateZone {
  const out: DateZone = {};
  put(out, "startDate", row.start_date);
  put(out, "endDate", row.end_date);
  put(out, "startTz", row.start_tz);
  put(out, "endTz", row.end_tz);
  return out;
}

function fromDateZone(value: DateZone): DateZoneColumns {
  const out: DateZoneColumns = {};
  put(out, "start_date", value.startDate);
  put(out, "end_date", value.endDate);
  put(out, "start_tz", value.startTz);
  put(out, "end_tz", value.endTz);
  return out;
}

/** A full row writes an absent field as `null`. */
function fromDateZoneFull(value: DateZone): Required<DateZoneColumns> {
  return {
    start_date: value.startDate ?? null,
    end_date: value.endDate ?? null,
    start_tz: value.startTz ?? null,
    end_tz: value.endTz ?? null,
  };
}

// `recurrence` is a jsonb column, typed `Json`. A malformed value maps to
// null (the one lossy case the Contract states); CAL-130 Block 1's parser
// decides which, and keeps every key of a rule it accepts.
function toRecurrence(value: Json | null): Recurrence | null {
  return parseRecurrence(value);
}

// The rule is written as it is (Block 2). A type-level step only: `byWeekday`
// is `readonly number[]` and `Json`'s arrays are mutable; nothing is copied,
// added, dropped or defaulted.
function asJson<T extends Recurrence | null | undefined>(
  rule: T,
): Json | Exclude<T, Recurrence> {
  return rule as Json | Exclude<T, Recurrence>;
}

// CAL-137 Block 3: `details` is a jsonb column whose check admits a JSON
// object or null. An object is carried whole; anything else at run time (an
// array, a string, a number, a boolean) is null, the type's guard rather than
// a path the server can take. `undefined` (a row from before 0007) makes no key.
function isDetails(value: Json | undefined): value is EventDetails {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toDetails(value: Json | null | undefined): {
  details?: EventDetails | null;
} {
  if (value === undefined) return {};
  return { details: isDetails(value) ? value : null };
}

// --- kinds -------------------------------------------------------------------

export function toKind(row: KindRow): Kind {
  const kind: Kind = {
    id: row.id,
    name: row.name,
    colorLight: row.color_light,
    colorDark: row.color_dark,
    sortOrder: row.sort_order,
    isDefault: row.is_default,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  // CAL-137 Block 3: the string exactly as written; no check, no case change.
  put(kind, "template", row.template);
  // CAL-145 Block 5: the same rule for the icon key.
  put(kind, "icon", row.icon);
  return kind;
}

/** CAL-015 Block 1: `id`, when given, is the id the client chose (PO decision 2). */
export function fromNewKind(
  kind: NewKind,
  id?: string,
): KindInsert & { id?: string } {
  const row: KindInsert = {
    name: kind.name,
    color_light: kind.colorLight,
    color_dark: kind.colorDark,
    sort_order: kind.sortOrder,
    is_default: kind.isDefault,
  };
  put(row, "template", kind.template);
  put(row, "icon", kind.icon);
  return id === undefined ? row : { id, ...row };
}

export function fromKind(kind: Kind): KindRow {
  return {
    id: kind.id,
    ...fromNewKind(kind),
    template: kind.template ?? null,
    icon: kind.icon ?? null,
    deleted_at: kind.deletedAt,
    created_at: kind.createdAt,
    updated_at: kind.updatedAt,
  };
}

export function fromKindPatch(patch: KindPatch): Partial<KindRow> {
  const out: Partial<KindRow> = {};
  put(out, "name", patch.name);
  put(out, "color_light", patch.colorLight);
  put(out, "color_dark", patch.colorDark);
  put(out, "sort_order", patch.sortOrder);
  put(out, "is_default", patch.isDefault);
  put(out, "template", patch.template);
  put(out, "icon", patch.icon);
  return out;
}

// --- events ------------------------------------------------------------------

export function toEvent(row: EventRow): Event {
  return {
    id: row.id,
    title: row.title,
    kindId: row.kind_id,
    startsAt: new Date(row.starts_at),
    endsAt: new Date(row.ends_at),
    allDay: row.all_day,
    location: row.location,
    notes: row.notes,
    recurrence: toRecurrence(row.recurrence),
    // A check constraint admits only these two; the generated type says string.
    origin: row.origin === "capture" ? "capture" : "manual",
    captureJobId: row.capture_job_id,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...toDateZone(row),
    ...toDetails(row.details),
  };
}

/** CAL-015 Block 1: `id`, when given, is the id the client chose (PO decision 2). */
export function fromNewEvent(
  event: NewEvent,
  id?: string,
): EventInsert & { id?: string } {
  const row: EventInsert = {
    title: event.title,
    kind_id: event.kindId,
    starts_at: iso(event.startsAt),
    ends_at: iso(event.endsAt),
    all_day: event.allDay,
    location: event.location,
    notes: event.notes,
    recurrence: asJson(event.recurrence),
    origin: event.origin,
    capture_job_id: event.captureJobId,
    ...fromDateZone(event),
  };
  put(row, "details", event.details);
  return id === undefined ? row : { id, ...row };
}

export function fromEvent(event: Event): EventRow {
  return {
    id: event.id,
    ...fromNewEvent(event),
    ...fromDateZoneFull(event),
    details: event.details ?? null,
    deleted_at: event.deletedAt,
    created_at: event.createdAt,
    updated_at: event.updatedAt,
  };
}

export function fromEventPatch(patch: EventPatch): Partial<EventRow> {
  const out: Partial<EventRow> = {};
  put(out, "title", patch.title);
  put(out, "kind_id", patch.kindId);
  put(out, "starts_at", iso(patch.startsAt));
  put(out, "ends_at", iso(patch.endsAt));
  put(out, "all_day", patch.allDay);
  put(out, "location", patch.location);
  put(out, "notes", patch.notes);
  put(out, "recurrence", asJson(patch.recurrence));
  put(out, "origin", patch.origin);
  put(out, "capture_job_id", patch.captureJobId);
  Object.assign(out, fromDateZone(patch));
  put(out, "details", patch.details);
  return out;
}

// --- event_overrides ---------------------------------------------------------

export function toEventOverride(row: EventOverrideRow): EventOverride {
  return {
    id: row.id,
    eventId: row.event_id,
    occurrenceDate: row.occurrence_date,
    cancelled: row.cancelled,
    title: row.title,
    kindId: row.kind_id,
    startsAt: instantOrNull(row.starts_at),
    endsAt: instantOrNull(row.ends_at),
    allDay: row.all_day,
    location: row.location,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...toDateZone(row),
    ...toDetails(row.details),
  };
}

export function fromNewEventOverride(o: NewEventOverride): EventOverrideInsert {
  const row: EventOverrideInsert = {
    event_id: o.eventId,
    occurrence_date: o.occurrenceDate,
    cancelled: o.cancelled,
    title: o.title,
    kind_id: o.kindId,
    starts_at: iso(o.startsAt),
    ends_at: iso(o.endsAt),
    all_day: o.allDay,
    location: o.location,
    notes: o.notes,
    ...fromDateZone(o),
  };
  put(row, "details", o.details);
  return row;
}

export function fromEventOverride(o: EventOverride): EventOverrideRow {
  return {
    id: o.id,
    ...fromNewEventOverride(o),
    ...fromDateZoneFull(o),
    details: o.details ?? null,
    created_at: o.createdAt,
    updated_at: o.updatedAt,
  };
}

export function fromEventOverridePatch(
  patch: EventOverridePatch,
): Partial<EventOverrideRow> {
  const out: Partial<EventOverrideRow> = {};
  put(out, "event_id", patch.eventId);
  put(out, "occurrence_date", patch.occurrenceDate);
  put(out, "cancelled", patch.cancelled);
  put(out, "title", patch.title);
  put(out, "kind_id", patch.kindId);
  put(out, "starts_at", iso(patch.startsAt));
  put(out, "ends_at", iso(patch.endsAt));
  put(out, "all_day", patch.allDay);
  put(out, "location", patch.location);
  put(out, "notes", patch.notes);
  Object.assign(out, fromDateZone(patch));
  put(out, "details", patch.details);
  return out;
}

// --- reminders (CAL-026 Block 2) -----------------------------------------------

export function toReminder(row: ReminderRow): Reminder {
  return {
    id: row.id,
    eventId: row.event_id,
    minutesBefore: row.minutes_before,
    sentAt: row.sent_at,
    occurrenceDate: row.occurrence_date,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function fromNewReminder(input: NewReminder): ReminderInsert {
  return {
    event_id: input.eventId,
    minutes_before: input.minutesBefore,
    sent_at: input.sentAt,
    occurrence_date: input.occurrenceDate,
  };
}

export function fromReminderPatch(patch: ReminderPatch): Partial<ReminderRow> {
  const out: Partial<ReminderRow> = {};
  put(out, "minutes_before", patch.minutesBefore);
  return out;
}
