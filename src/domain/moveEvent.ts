import { differenceInCalendarDays, format } from "date-fns";
import { type Freq, isDated } from "../../shared/recurrence";
import type { Event, EventPatch } from "../data/rows";

// CAL-013 Contract, Block 1. Pure arithmetic for moving, nudging and resizing
// an event, plus the toast copy (voice.md, "Toasts"). Local time throughout.
// Timed events keep their ELAPSED duration; all-day events keep their number
// of calendar days, so their ends stay on local midnights across DST.

export type Span = {
  startsAt: Date;
  endsAt: Date;
  /** Only on the span of a dated all-day event; `endDate` inclusive. */
  startDate?: string;
  endDate?: string;
};
/** The two instants alone: what `seriesSpan` reads. An `Event`, whose dates
 *  may be null, is one; a `Span`, whose dates may only be strings, is not. */
type Instants = Pick<Span, "startsAt" | "endsAt">;
type Movable = Pick<
  Event,
  "startsAt" | "endsAt" | "allDay" | "startDate" | "endDate"
>;

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` (+ `days`) as UTC-midnight epoch ms: calendar arithmetic.
 *  The one copy; `utcMidnight` in eventForm.ts guards it with a strict
 *  pattern. A malformed string → NaN parts, so NaN or a lenient read. */
export const utcDay = (date: string, days = 0): number => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d + days);
};

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** CAL-121 Block 6. The write a span asks for (Block 0, placed to stored):
 *  with both dates, the dates and their UTC midnights; else the instants.
 *  R-3: a timed row (`allDay: false`) is never dated, whatever dates it
 *  still carries; a `Span` has no `allDay` and is read by its dates. */
export function spanPatch(span: {
  startsAt: Date;
  endsAt: Date;
  allDay?: boolean;
  startDate?: string | null;
  endDate?: string | null;
}): Pick<EventPatch, "startsAt" | "endsAt" | "startDate" | "endDate"> {
  const { startDate, endDate } = span;
  if (
    span.allDay !== false &&
    typeof startDate === "string" &&
    typeof endDate === "string"
  ) {
    return {
      startsAt: new Date(utcDay(startDate)),
      endsAt: new Date(utcDay(endDate, 1)),
      startDate,
      endDate,
    };
  }
  return { startsAt: span.startsAt, endsAt: span.endsAt };
}

/** The nudge and resize step (components.md, Event chip). */
export const STEP_MINUTES = 15;

const MINUTE = 60_000;

const atDay = (d: Date, days = 0) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** AC-1. Timed: the end moves by the same elapsed ms as the start. All-day:
 *  `newStart` is read as a calendar day and the end keeps the day count. */
export function moveEvent(event: Movable, newStart: Date): Span {
  if (isDated(event)) {
    // CAL-121 Block 6: by the dates. The target day is newStart's on the
    // device's clock; the length is the dates', never the instants'.
    const n = (utcDay(event.endDate) - utcDay(event.startDate)) / DAY_MS;
    const target = Date.UTC(
      newStart.getFullYear(),
      newStart.getMonth(),
      newStart.getDate(),
    );
    return {
      startDate: dateOf(target),
      endDate: dateOf(target + n * DAY_MS),
      startsAt: atDay(newStart),
      endsAt: atDay(newStart, n + 1),
    };
  }
  if (event.allDay) {
    const days = differenceInCalendarDays(event.endsAt, event.startsAt);
    return { startsAt: atDay(newStart), endsAt: atDay(newStart, days) };
  }
  const duration = event.endsAt.getTime() - event.startsAt.getTime();
  return {
    startsAt: new Date(newStart.getTime()),
    endsAt: new Date(newStart.getTime() + duration),
  };
}

/** The date becomes `day`'s, the local time of day is kept (timed). */
export function moveToDay(event: Movable, day: Date): Span {
  if (event.allDay) return moveEvent(event, day);
  const s = event.startsAt;
  const newStart = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    s.getHours(),
    s.getMinutes(),
    s.getSeconds(),
    s.getMilliseconds(),
  );
  return moveEvent(event, newStart);
}

/** Timed: starts at `slotStart`. All-day: stays all-day, on that day. */
export function moveToSlot(event: Movable, slotStart: Date): Span {
  if (event.allDay) return moveToDay(event, slotStart);
  return moveEvent(event, slotStart);
}

/** The end moves by `minutes`; null for an all-day event, or when the end
 *  would be less than STEP_MINUTES after the start. */
export function resizeBy(event: Movable, minutes: number): Span | null {
  if (event.allDay) return null;
  const end = event.endsAt.getTime() + minutes * MINUTE;
  if (end - event.startsAt.getTime() < STEP_MINUTES * MINUTE) return null;
  return {
    startsAt: new Date(event.startsAt.getTime()),
    endsAt: new Date(end),
  };
}

/** "Moved to Wed 14 Oct, 10:00"; all-day "Moved to Wed 14 Oct". */
export function movedLabel(span: Span, allDay: boolean): string {
  return `Moved to ${format(span.startsAt, allDay ? "EEE d MMM" : "EEE d MMM, HH:mm")}`;
}

/** "Now ends at 11:30". */
export function resizedLabel(span: Span): string {
  return `Now ends at ${format(span.endsAt, "HH:mm")}`;
}

/** "Deleted {title}". */
export function deletedLabel(title: string): string {
  return `Deleted ${title}`;
}

const minutesOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** `series` moved by the wall-clock delta from `shown` to `next`. */
function shifted(series: Date, shown: Date, next: Date): Date {
  const days = differenceInCalendarDays(next, shown);
  const minutes = minutesOfDay(next) - minutesOfDay(shown);
  return new Date(
    series.getFullYear(),
    series.getMonth(),
    series.getDate() + days,
    series.getHours(),
    series.getMinutes() + minutes,
    series.getSeconds(),
    series.getMilliseconds(),
  );
}

/**
 * CAL-025 Contract, Block 5 (AC-6, PO decisions 6 and 8). The series' span
 * after "All events" moves the occurrence `shown` to `next`: start and end
 * each by their own delta, in device-local WALL TIME - calendar days plus
 * minutes of the day - so a series keeps its clock time across a DST change,
 * and never takes the occurrence's own dates.
 */
export function seriesSpan(
  series: Instants,
  shown: Instants,
  next: Instants,
): Span {
  return {
    startsAt: shifted(series.startsAt, shown.startsAt, next.startsAt),
    endsAt: shifted(series.endsAt, shown.endsAt, next.endsAt),
  };
}

/** "Deleted {title} and all its occurrences" (voice.md, Toasts). */
export function deletedSeriesLabel(title: string): string {
  return `Deleted ${title} and all its occurrences`;
}

/**
 * CAL-077 Contract, Blocks 2 and 3. Where the occurrence shown at `shownStart`
 * lands after "All events" moves the series from `seriesStart` to
 * `movedSeriesStart`: occurrence k of the old series is occurrence k of the
 * moved one. Daily and weekly land where asked; yearly lands on the moved
 * row's local month, day and time of day, k years on.
 */
export function landedStart(
  freq: Freq,
  seriesStart: Date,
  movedSeriesStart: Date,
  shownStart: Date,
  askedStart: Date,
): Date {
  if (freq !== "yearly") return askedStart;
  const k = shownStart.getFullYear() - seriesStart.getFullYear();
  const m = movedSeriesStart;
  return new Date(
    m.getFullYear() + k,
    m.getMonth(),
    m.getDate(),
    m.getHours(),
    m.getMinutes(),
    m.getSeconds(),
    m.getMilliseconds(),
  );
}
