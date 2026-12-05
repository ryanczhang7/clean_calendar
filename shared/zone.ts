// Zone arithmetic for the browser and the edge functions alike: Intl and Date
// only, and no import, so Vite and Deno reach it by the same relative path.
// Nothing here reads the host's zone.

export type WallTime = {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  second: number;
  ms: number;
};

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (f === undefined) {
    // Throws RangeError for an unknown zone; let through.
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

// What the clock reads at `instant`, held as the epoch ms it would be in UTC.
// formatToParts throws RangeError for NaN, so an invalid Date is refused here.
function wallMs(instant: number, f: Intl.DateTimeFormat): number {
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

function offsetMs(instant: number, f: Intl.DateTimeFormat): number {
  return wallMs(instant, f) - instant;
}

// The same method as shared/recurrence.ts's fromWall. Ambiguous: the earlier
// instant. In a gap: the offset in force before it, which moves the wall time
// forward by the gap.
export function wallToInstant(wall: WallTime, zone: string): Date {
  const f = formatterFor(zone);
  const w = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
    wall.ms,
  );
  const before = offsetMs(w - DAY_MS, f);
  const after = offsetMs(w + DAY_MS, f);
  const valid: number[] = [];
  for (const o of before === after ? [before] : [before, after]) {
    const t = w - o;
    if (offsetMs(t, f) === o) valid.push(t);
  }
  return new Date(valid.length === 0 ? w - before : Math.min(...valid));
}

export function instantToWall(instant: Date, zone: string): WallTime {
  const d = new Date(wallMs(instant.getTime(), formatterFor(zone)));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    ms: d.getUTCMilliseconds(),
  };
}

// Positive east of UTC: the opposite sign from getTimezoneOffset().
export function offsetMinutes(instant: Date, zone: string): number {
  return offsetMs(instant.getTime(), formatterFor(zone)) / MINUTE_MS;
}

// Compares the clocks, never the ids.
export function sameOffset(instant: Date, a: string, b: string): boolean {
  return offsetMinutes(instant, a) === offsetMinutes(instant, b);
}

// An IANA id this runtime can do arithmetic in. The leading letter refuses a
// bare offset such as "+05:00", which Intl accepts and the database does not.
// Not cached: the value is unchecked input, and Intl accepts every letter-case
// spelling of an id, so a cache keyed on it would grow without bound.
export function isZone(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
