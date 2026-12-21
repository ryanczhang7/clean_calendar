// CAL-029 Contract Block 2. Pure, no I/O: the series read's rows in, the
// materialisation plan out - which occurrence reminders to insert, and which
// existing materialised rows are candidates to fire this run.

import {
  expand,
  parseRecurrence,
  type Occurrence,
  type Override,
  type Range,
  type Recurrence,
  type Series,
} from "../../../shared/recurrence.ts";
import { isZone } from "../../../shared/zone.ts";
import { eventFieldsFor } from "../../../shared/kindTemplates.ts";

/** AC-1: "the next 48 hours". */
export const LOOKAHEAD_MS = 48 * 3_600_000;
/** Equal to handler.ts's WINDOW_MS, by value. */
export const LOOKBACK_MS = 5 * 60_000;

/** One embedded reminder of a series, materialised or the template. */
export type SeriesReminderRow = {
  id: string;
  minutes_before: number;
  sent_at: string | null;
  /** null = the template */
  occurrence_date: string | null;
  deleted_at: string | null;
};
export type OverrideRow = {
  occurrence_date: string;
  cancelled: boolean;
  title: string | null;
  kind_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
  all_day: boolean | null;
  location: string | null;
  notes: string | null;
  start_date?: string | null;
  end_date?: string | null;
  start_tz?: string | null;
  /** jsonb; an object replaces the series' details whole (CAL-141 Block 2). */
  details?: unknown;
  /** The embedded kind; read only when kind_id is set. */
  kind?: KindRef | null;
};
/** One row of the series read (Block 4), PostgREST shape. */
export type SeriesRow = {
  id: string;
  title: string;
  kind_id: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  location: string | null;
  notes: string | null;
  /** jsonb; validated by toRecurrence */
  recurrence: unknown;
  reminders: SeriesReminderRow[];
  event_overrides: OverrideRow[];
  start_date?: string | null;
  end_date?: string | null;
  start_tz?: string | null;
  /** jsonb */
  details?: unknown;
  kind?: KindRef | null;
};
export type NewReminder = {
  event_id: string;
  occurrence_date: string;
  minutes_before: number;
};
/** A live materialised row joined to the occurrence it is for. */
export type OccurrenceReminder = {
  id: string;
  minutes_before: number;
  sent_at: string | null;
  occurrence: Occurrence;
  /** Block 0's zone of this occurrence. `plan` always sets it. */
  startTz?: string | null;
  /** The occurrence's From ("" when it has none). Present ONLY when its kind is a flight; otherwise the key is absent. */
  from?: string;
};
export type Plan = {
  inserts: NewReminder[];
  candidates: OccurrenceReminder[];
  skipped: { seriesId: string; reason: string }[];
};

/** The shared parser, as src/data/rows.ts reads the rule (CAL-130 Block 3). */
export function toRecurrence(value: unknown): Recurrence | null {
  return parseRecurrence(value);
}

export function toSeries(row: SeriesRow, recurrence: Recurrence): Series {
  return {
    id: row.id,
    title: row.title,
    kindId: row.kind_id,
    startsAt: new Date(row.starts_at),
    endsAt: new Date(row.ends_at),
    allDay: row.all_day,
    location: row.location,
    notes: row.notes,
    // Every key it was handed: a narrowed rule is a different schedule.
    recurrence,
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
    // Verbatim: expand refuses an unknown id, and plan reports it (CAL-125 Block 2).
    startTz: row.start_tz ?? null,
  };
}

/** CAL-125 Block 0: the first non-null candidate if `isZone` accepts it, else
 *  null. Never falls through past a non-null unknown zone. */
export function zoneOf(
  ...candidates: readonly (string | null | undefined)[]
): string | null {
  const first = candidates.find((c) => c !== null && c !== undefined);
  return isZone(first) ? first : null;
}

/** The embedded kind of an event or an override row. */
export type KindRef = { template: string | null; deleted_at: string | null };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/** The `from` a reminder carries: a string ("" included) for a flight, null for
 *  anything else (CAL-141 Block 2). The registry decides what a flight is; a
 *  removed kind is not one. The From is sent verbatim. */
export function flightFrom(
  details: unknown,
  kind: KindRef | null | undefined,
): string | null {
  const flight = kind !== null && kind !== undefined &&
    kind.deleted_at === null &&
    eventFieldsFor(kind.template).includes("from");
  const raw = isObject(details) && !Array.isArray(details)
    ? details.from
    : undefined;
  const from = typeof raw === "string" ? raw : "";
  return flight ? from : null;
}

/** null = keep the series value. */
export function toOverride(row: OverrideRow): Override {
  return {
    occurrenceDate: row.occurrence_date,
    cancelled: row.cancelled,
    title: row.title,
    kindId: row.kind_id,
    startsAt: row.starts_at === null ? null : new Date(row.starts_at),
    endsAt: row.ends_at === null ? null : new Date(row.ends_at),
    allDay: row.all_day,
    location: row.location,
    notes: row.notes,
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
  };
}

/** AC-5: a soft-deleted template is no template. */
export function liveTemplate(row: SeriesRow): SeriesReminderRow | null {
  return row.reminders.find((r) =>
    r.occurrence_date === null && r.deleted_at === null
  ) ?? null;
}

/** Half-open `[now - LOOKBACK_MS, now + LOOKAHEAD_MS)`, as `expand` reads it. */
export function expansionRange(now: Date): Range {
  const t = now.getTime();
  return { start: new Date(t - LOOKBACK_MS), end: new Date(t + LOOKAHEAD_MS) };
}

export function plan(rows: readonly SeriesRow[], now: Date): Plan {
  const out: Plan = { inserts: [], candidates: [], skipped: [] };
  const range = expansionRange(now);
  for (const row of rows) {
    const recurrence = toRecurrence(row.recurrence);
    if (recurrence === null) {
      out.skipped.push({ seriesId: row.id, reason: "recurrence" });
      continue;
    }
    const template = liveTemplate(row);
    if (template === null) continue;

    let occurrences: Occurrence[];
    try {
      occurrences = expand(
        toSeries(row, recurrence),
        row.event_overrides.map(toOverride),
        range,
      );
    } catch (err) {
      out.skipped.push({
        seriesId: row.id,
        reason: String((err as { message?: unknown })?.message ?? err),
      });
      continue;
    }

    const existing = new Set<string>();
    for (const r of row.reminders) {
      if (r.occurrence_date !== null) existing.add(r.occurrence_date);
    }
    const byDate = new Map<string, Occurrence>();
    for (const occ of occurrences) {
      byDate.set(occ.occurrenceDate, occ);
      if (!existing.has(occ.occurrenceDate)) {
        out.inserts.push({
          event_id: row.id,
          occurrence_date: occ.occurrenceDate,
          minutes_before: template.minutes_before,
        });
      }
    }
    const overrides = new Map<string, OverrideRow>();
    for (const o of row.event_overrides) overrides.set(o.occurrence_date, o);
    for (const r of row.reminders) {
      if (r.occurrence_date === null || r.deleted_at !== null) continue;
      const occurrence = byDate.get(r.occurrence_date);
      if (occurrence === undefined) continue;
      const o = overrides.get(r.occurrence_date);
      // CAL-141 Block 2: an override's details object replaces the series' whole;
      // its kind counts whenever it set kind_id, even if the embed is null.
      const from = flightFrom(
        isObject(o?.details) ? o.details : row.details,
        o !== undefined && o.kind_id !== null ? o.kind : row.kind,
      );
      out.candidates.push({
        id: r.id,
        minutes_before: r.minutes_before,
        sent_at: r.sent_at,
        occurrence,
        startTz: zoneOf(o?.start_tz ?? row.start_tz ?? recurrence.tz),
        ...(from === null ? {} : { from }),
      });
    }
  }
  return out;
}
