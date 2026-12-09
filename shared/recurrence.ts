// CAL-023. Recurrence expansion, pure and import-free: it runs in the browser
// (Vite) and in Deno by relative path. Zone arithmetic uses Intl only.

export type Freq = "daily" | "weekly" | "monthly" | "yearly";
export type Recurrence = {
  freq: Freq;
  /** Whole units between occurrences, 1 to 99. Absent is 1 (CAL-127). */
  interval?: number;
  until: string | null;
  tz: string;
};

export type Series = {
  id: string;
  title: string;
  kindId: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  location: string | null;
  notes: string | null;
  recurrence: Recurrence;
  /** `YYYY-MM-DD`. All-day rows only. `endDate` is the INCLUSIVE last day. */
  startDate?: string | null;
  endDate?: string | null;
  /** IANA id. The clock the series repeats on (CAL-120). */
  startTz?: string | null;
};

export type Override = {
  occurrenceDate: string;
  cancelled: boolean;
  title: string | null;
  kindId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  allDay: boolean | null;
  location: string | null;
  notes: string | null;
  startDate?: string | null;
  endDate?: string | null;
};

export type Range = { start: Date; end: Date };

export type Occurrence = {
  seriesId: string;
  occurrenceDate: string;
  title: string;
  kindId: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  location: string | null;
  notes: string | null;
  /** Present (a string, never null) only on an occurrence placed by dates. */
  startDate?: string;
  endDate?: string;
};

// A wall-clock time in some zone, held as the epoch ms it would be in UTC.
type Wall = number;

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (f === undefined) {
    // Throws RangeError for an unknown zone (Block 6).
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

function toWall(instant: number, f: Intl.DateTimeFormat): Wall {
  const fields = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const p of f.formatToParts(instant)) {
    if (p.type in fields)
      fields[p.type as keyof typeof fields] = Number(p.value);
  }
  const ms = ((instant % 1000) + 1000) % 1000;
  return (
    Date.UTC(
      fields.year,
      fields.month - 1,
      fields.day,
      fields.hour % 24,
      fields.minute,
      fields.second,
    ) + ms
  );
}

function offsetAt(instant: number, f: Intl.DateTimeFormat): number {
  return toWall(instant, f) - instant;
}

// Wall time to instant. Ambiguous: the earlier instant. Nonexistent: the
// pre-transition offset (Block 3).
function fromWall(wall: Wall, f: Intl.DateTimeFormat): number {
  const before = offsetAt(wall - DAY_MS, f);
  const after = offsetAt(wall + DAY_MS, f);
  const valid: number[] = [];
  for (const o of before === after ? [before] : [before, after]) {
    const t = wall - o;
    if (offsetAt(t, f) === o) valid.push(t);
  }
  if (valid.length === 0) return wall - before;
  return Math.min(...valid);
}

function dateOf(wall: Wall): string {
  return new Date(wall).toISOString().slice(0, 10);
}

// Shift a wall time by k calendar units, keeping h:m:s.ms. A monthly or
// yearly shift onto a date that does not exist (31 Apr, 29 Feb) gives null:
// that unit has no occurrence (CAL-127 Block 3).
function shift(wall: Wall, freq: Freq, k: number): Wall | null {
  const d = new Date(wall);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  const time = wall - Date.UTC(y, m, day);
  if (freq === "monthly") {
    const shifted = Date.UTC(y, m + k, day);
    if (new Date(shifted).getUTCDate() !== day) return null; // no such day: skip, never clamp
    return shifted + time;
  }
  if (freq === "yearly") {
    const shifted = Date.UTC(y + k, m, day);
    if (new Date(shifted).getUTCDate() !== day) return null;
    return shifted + time;
  }
  return Date.UTC(y, m, day + k * (stepDays(freq) ?? 1)) + time;
}

// Days per unit for the fixed-length frequencies, which a far range may skip
// ahead in; null for monthly and yearly, which walk (Block 5).
function stepDays(freq: Freq): number | null {
  if (freq === "daily") return 1;
  if (freq === "weekly") return 7;
  return null;
}

// CAL-127 Block 2: absent is 1; anything but a whole number 1 to 99 throws.
function intervalOf(recurrence: Recurrence): number {
  const interval = recurrence.interval ?? 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 99) {
    throw new RangeError(
      `interval must be a whole number from 1 to 99, got ${String(interval)}`,
    );
  }
  return interval;
}

// `YYYY-MM-DD` to its UTC midnight, calendar arithmetic only.
function dateMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

// One occurrence after its override (CAL-120 Block 4), or null if cancelled.
// `dates` is the generated [startDate, endDate] of a dated series, else null.
function build(
  series: Series,
  occurrenceDate: string,
  start: number,
  end: number,
  dates: readonly [string, string] | null,
  o: Override | undefined,
): Occurrence | null {
  if (o?.cancelled) return null;
  const allDay = o?.allDay ?? series.allDay;
  const base = {
    seriesId: series.id,
    occurrenceDate,
    title: o?.title ?? series.title,
    kindId: o?.kindId ?? series.kindId,
  };
  const rest = {
    allDay,
    location: o?.location ?? series.location,
    notes: o?.notes ?? series.notes,
  };
  // R-6: a start-only override of an all-day series not yet dated (Block 3)
  // skips rule 1 and is read by its instants under rule 2.
  const undatedStartOnly =
    series.allDay && dates === null && o?.endDate == null;
  // Rule 1: an all-day result with override dates is placed by them.
  if (allDay && typeof o?.startDate === "string" && !undatedStartOnly) {
    const startDate = o.startDate;
    // R-4: with no override end, a dated series keeps its generated last date.
    let last = dates?.[1] ?? startDate;
    if (last < startDate) last = startDate; // R-4 clamp: never before o.startDate
    const endDate = o.endDate ?? last;
    return {
      ...base,
      startsAt: new Date(dateMs(startDate)),
      endsAt: new Date(dateMs(endDate) + DAY_MS),
      ...rest,
      startDate,
      endDate,
    };
  }
  // Rule 2: instants as v1; generated dates only if no instant was moved.
  const occurrence: Occurrence = {
    ...base,
    startsAt: new Date(o?.startsAt?.getTime() ?? start),
    endsAt: new Date(o?.endsAt?.getTime() ?? end),
    ...rest,
  };
  if (dates !== null && allDay && o?.startsAt == null && o?.endsAt == null) {
    occurrence.startDate = dates[0];
    occurrence.endDate = dates[1];
  }
  return occurrence;
}

// CAL-120 Block 2: an all-day series with both dates is expanded by them. No
// instant of the row and no zone is read.
function expandDated(
  series: Series,
  startDate: string,
  endDate: string,
  byDate: ReadonlyMap<string, Override>,
  range: Range,
  interval: number,
): Occurrence[] {
  const { freq, until } = series.recurrence;
  const first = dateMs(startDate);
  const span = (dateMs(endDate) - first) / DAY_MS; // n - 1 days
  const rangeStart = range.start.getTime();
  const rangeEnd = range.end.getTime();
  // Block 5: dates step by whole UTC days, so the first occurrence that ends
  // after the range start is computed, not walked to.
  const days = stepDays(freq);
  const from =
    days === null
      ? 0
      : Math.max(
          0,
          Math.floor(
            (rangeStart - first - (span + 1) * DAY_MS) /
              (days * interval * DAY_MS),
          ) + 1,
        );
  const out: Occurrence[] = [];
  for (let k = from; ; k++) {
    const start = shift(first, freq, k * interval);
    if (start === null) continue;
    const occurrenceDate = dateOf(start);
    if (until !== null && occurrenceDate > until) break;
    const end = start + (span + 1) * DAY_MS;
    if (start >= rangeEnd) break;
    if (!(end > rangeStart)) continue;
    const dates = [occurrenceDate, dateOf(end - DAY_MS)] as const;
    const o = build(
      series,
      occurrenceDate,
      start,
      end,
      dates,
      byDate.get(occurrenceDate),
    );
    if (o !== null) out.push(o);
  }
  return out;
}

/** An all-day row with both dates: read by its dates, never by its instants. */
export function isDated<
  T extends {
    allDay: boolean;
    startDate?: string | null;
    endDate?: string | null;
  },
>(row: T): row is T & { startDate: string; endDate: string } {
  return (
    row.allDay === true &&
    typeof row.startDate === "string" &&
    typeof row.endDate === "string"
  );
}

export function expand(
  series: Series,
  overrides: readonly Override[],
  range: Range,
): Occurrence[] {
  const interval = intervalOf(series.recurrence);
  const byDate = new Map<string, Override>();
  for (const o of overrides) byDate.set(o.occurrenceDate, o);
  if (isDated(series)) {
    return expandDated(
      series,
      series.startDate,
      series.endDate,
      byDate,
      range,
      interval,
    );
  }

  const { freq, until } = series.recurrence;
  // CAL-120 Block 3: the series repeats on its own zone's clock.
  const tz = series.startTz ?? series.recurrence.tz;
  const f = formatterFor(tz);
  const startWall = toWall(series.startsAt.getTime(), f);
  const endWall = toWall(series.endsAt.getTime(), f);
  const rangeStart = range.start.getTime();
  const rangeEnd = range.end.getTime();
  // A whole-day row (an all-day row whose stored instants are both the first
  // instant of a local date in `tz`) is read as whole local dates: `days` of
  // them, so a row stored beside a midnight clock change does not hand its
  // 25- or 23-hour wall length to the rest of the series (CAL-083).
  const dayStart = (wall: Wall): Wall => Math.floor(wall / DAY_MS) * DAY_MS;
  const firstInstant = (instant: number): boolean =>
    fromWall(dayStart(toWall(instant, f)), f) === instant;
  const wholeDays =
    series.allDay &&
    firstInstant(series.startsAt.getTime()) &&
    firstInstant(series.endsAt.getTime());
  const days = (dayStart(endWall) - dayStart(startWall)) / DAY_MS;

  // Occurrence k: the start moved k * interval units on the wall clock of
  // `tz`, always counted from the start. Null when that unit has no such day.
  const at = (
    k: number,
  ): { occurrenceDate: string; start: number; end: number } | null => {
    const sWall = shift(startWall, freq, k * interval);
    if (sWall === null) return null;
    const occurrenceDate = dateOf(sWall);
    if (k === 0) {
      return {
        occurrenceDate,
        start: series.startsAt.getTime(),
        end: series.endsAt.getTime(),
      };
    }
    if (wholeDays) {
      return {
        occurrenceDate,
        start: fromWall(dayStart(sWall), f),
        end: fromWall(dayStart(sWall) + days * DAY_MS, f),
      };
    }
    const start = fromWall(sWall, f);
    if (!series.allDay && toWall(start, f) !== sWall) {
      // A timed start that does not exist on the clock (a spring-forward
      // gap) moves the whole occurrence by the gap: it keeps its length
      // in elapsed time, so it cannot end at or before its start.
      return { occurrenceDate, start, end: start + (endWall - startWall) };
    }
    // The end keeps the row's length on the wall clock of `tz`, not in
    // elapsed ms (an all-day event still ends at local midnight on a DST
    // day) and not re-anchored on the row's end month and day (28 Feb to
    // 1 Mar is one day in 2026 and two in 2028).
    return {
      occurrenceDate,
      start,
      end: fromWall(sWall + endWall - startWall, f),
    };
  };

  // CAL-127 Block 5: a far range does not walk from the start. Daily and
  // weekly units are a fixed number of wall days, so occurrence k's end is
  // `endWall + k * step` on the wall clock, give or take a gap. An occurrence whose end
  // is three days of wall time before the range start cannot reach it (no
  // UTC offset or gap makes that up), so the search starts at the last such
  // k and steps to the first occurrence that ends after the range start.
  // Monthly and yearly walk: at most twelve steps a year.
  let first = 0;
  const unitDays = stepDays(freq);
  if (unitDays !== null) {
    const step = unitDays * interval * DAY_MS;
    first = Math.max(0, Math.floor((rangeStart - 3 * DAY_MS - endWall) / step));
    while ((at(first) as { end: number }).end <= rangeStart) first++;
  }

  const out: Occurrence[] = [];
  for (let k = first; ; k++) {
    const occurrence = at(k);
    if (occurrence === null) continue;
    const { occurrenceDate, start, end } = occurrence;
    if (until !== null && occurrenceDate > until) break;
    if (start >= rangeEnd) break;
    if (!(end > rangeStart)) continue;

    const o = build(
      series,
      occurrenceDate,
      start,
      end,
      null,
      byDate.get(occurrenceDate),
    );
    if (o !== null) out.push(o);
  }
  return out;
}
