import { useEffect, useMemo, useSyncExternalStore } from "react";
import { expand, isDated, type Override } from "../../shared/recurrence";
import type { Event, EventOverride } from "../data/rows";
import { type EventsStore, eventsInRange, eventsStore } from "./eventsStore";
import { type OverridesStore, overridesStore } from "./overridesStore";

// CAL-024 Contract, Blocks 3 and 4. What the views render: the non-recurring
// events in range, and every recurring series expanded by CAL-023's expander
// with its own overrides. An occurrence is an Event with the SERIES id (so
// opening it edits the series until CAL-025) and its `occurrenceDate`; a
// series' stored row is never shown as itself - occurrence 0 stands in.

export type OccurrencesSnapshot = {
  status: "loading" | "ready" | "unavailable";
  /** Non-recurring events in range and occurrences, by startsAt, ties by id. */
  events: Event[];
};

/** A React key for a chip: the id, plus the occurrence date for an occurrence. */
export function chipKey(event: Event): string {
  return event.occurrenceDate === undefined
    ? event.id
    : `${event.id}@${event.occurrenceDate}`;
}

function toOverride(o: EventOverride): Override {
  return {
    occurrenceDate: o.occurrenceDate,
    cancelled: o.cancelled,
    title: o.title,
    kindId: o.kindId,
    startsAt: o.startsAt,
    endsAt: o.endsAt,
    allDay: o.allDay,
    location: o.location,
    notes: o.notes,
    startDate: o.startDate,
    endDate: o.endDate,
  };
}

// CAL-120 Block 5. A local wall time read as if it were UTC: the range a
// dated series (whose occurrences sit on UTC-midnight placeholders) is asked
// for, so it returns exactly the dates that overlap the device's days.
function floating(d: Date): Date {
  return new Date(
    Date.UTC(
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
      d.getMilliseconds(),
    ),
  );
}

/** `YYYY-MM-DD` (+ `days`) to the device's local midnight, as monthGrid. */
function localMidnight(date: string, days = 0): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d + days);
}

/** Block 2's `n`: the days from `startDate` to `endDate`, inclusive. */
function spanDays(startDate: string, endDate: string): number {
  return (
    Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000) + 1
  );
}

/** CAL-121 Block 2. A dated all-day event on the device's midnights of its
 *  dates (Block 0); any other event, the same object. */
export function placed(event: Event): Event {
  if (!isDated(event)) return event;
  return {
    ...event,
    startsAt: localMidnight(event.startDate),
    endsAt: localMidnight(event.endDate, 1), // CAL-121 placed end
  };
}

/** Pure: `[start, end)`, half-open, as eventsInRange. Inputs are not touched. */
export function occurrencesIn(
  events: readonly Event[],
  overrides: readonly EventOverride[],
  start: Date,
  end: Date,
): Event[] {
  const out: Event[] = [];
  const plain: Event[] = [];
  for (const event of events) {
    if (event.deletedAt !== null) continue;
    const recurrence = event.recurrence;
    if (recurrence === null) {
      plain.push(event);
      continue;
    }
    const stored = overrides.filter((o) => o.eventId === event.id);
    const own = stored.map(toOverride);
    const series = { ...event, recurrence };
    // Block 2's definition of a dated series, as expand reads it.
    const dated = isDated(event);
    const range = dated
      ? { start: floating(start), end: floating(end) }
      : { start, end };
    for (const o of expand(series, own, range)) {
      const occurrence: Event = {
        ...event,
        title: o.title,
        kindId: o.kindId,
        startsAt: o.startsAt,
        endsAt: o.endsAt,
        allDay: o.allDay,
        location: o.location,
        notes: o.notes,
        occurrenceDate: o.occurrenceDate,
      };
      // CAL-139 Block 6: an override's `details` replaces the series' whole
      // (`o.x ?? series.x`, applied to the object); read from the cached row,
      // as `Override` does not carry it.
      const details = stored.find(
        (x) => x.occurrenceDate === o.occurrenceDate,
      )?.details;
      if (details != null) occurrence.details = details;
      if (o.startDate !== undefined && o.endDate !== undefined) {
        // Placed by its dates, on the device's own midnights.
        occurrence.startsAt = localMidnight(o.startDate);
        occurrence.endsAt = localMidnight(o.endDate, 1);
        occurrence.startDate = o.startDate;
        occurrence.endDate = o.endDate;
      } else if (dated) {
        // Moved by instants (Block 4, rule 2): not the series' dates. A side
        // the override leaves null is expand's UTC-midnight placeholder, not
        // a placement: it becomes the device's midnight of the generated day.
        const set = own.find((x) => x.occurrenceDate === o.occurrenceDate);
        if (set?.startsAt == null) {
          occurrence.startsAt = localMidnight(o.occurrenceDate);
        }
        if (set?.endsAt == null) {
          occurrence.endsAt = localMidnight(
            o.occurrenceDate,
            spanDays(event.startDate as string, event.endDate as string),
          );
        }
        occurrence.startDate = null;
        occurrence.endDate = null;
      }
      out.push(occurrence);
    }
  }
  // CAL-121 Block 2: placed before the range filter, so a row is in range by
  // its dates on this device, not by the instants another device stored.
  out.push(...eventsInRange(plain.map(placed), start, end)); // CAL-121 placed
  return out.sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export function useOccurrences(
  start: Date,
  end: Date,
  stores: { events?: EventsStore; overrides?: OverridesStore } = {},
): OccurrencesSnapshot {
  const events = stores.events ?? eventsStore;
  const overrides = stores.overrides ?? overridesStore;
  const eventsSnapshot = useSyncExternalStore(
    events.subscribe,
    events.getSnapshot,
  );
  const overridesSnapshot = useSyncExternalStore(
    overrides.subscribe,
    overrides.getSnapshot,
  );
  // A store that has never loaded is asked once, from an effect - never
  // during render, as useEventsInRange and useOverrides do.
  useEffect(() => {
    if (events.getSnapshot().status === "loading") void events.refresh();
  }, [events]);
  useEffect(() => {
    if (overrides.getSnapshot().status === "loading") void overrides.refresh();
  }, [overrides]);
  const from = start.getTime();
  const to = end.getTime();
  return useMemo(() => {
    const a = eventsSnapshot.status;
    const b = overridesSnapshot.status;
    const status =
      a === "unavailable" || b === "unavailable"
        ? "unavailable"
        : a === "loading" || b === "loading"
          ? "loading"
          : "ready";
    return {
      status,
      events: occurrencesIn(
        eventsSnapshot.events,
        overridesSnapshot.overrides,
        new Date(from),
        new Date(to),
      ),
    };
  }, [eventsSnapshot, overridesSnapshot, from, to]);
}
