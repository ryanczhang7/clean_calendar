import type { Table, Transaction } from "dexie";
import { isZone } from "../../shared/zone";
import type { Event, EventOverride } from "../data/rows";
import type { MetaRow, OutboxOp } from "./db";

// CAL-119 Contract, Blocks 4 and 5: the cache's version 2 upgrade. A v1 row
// knows only instants; version 2 adds `startDate`/`endDate` (all-day rows)
// and `startTz`/`endTz`. The rules are migration 0006's, with the home zone
// replaced by the device zone (architecture, "Data model changes").

/**
 * A v1 all-day row holds the local midnight of the device that saved it.
 * The UTC date of that instant plus 13 hours is the device's date for every
 * offset from UTC-10:59 to UTC+13:00. Thirteen, not twelve: Auckland's
 * summer midnight (UTC+13) is 11:00Z the day before.
 */
export const DAY_SHIFT_MS = 13 * 3_600_000;

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD`: the UTC date of `instant + 13 h`. Never the device zone, never Intl. */
export function dayOf(instant: Date): string {
  if (!(instant instanceof Date)) throw new TypeError("dayOf: not a Date");
  // toISOString throws RangeError for an invalid Date.
  return new Date(instant.getTime() + DAY_SHIFT_MS).toISOString().slice(0, 10);
}

/** The calendar day before a `YYYY-MM-DD` day. */
function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** The inclusive last day of an exclusive v1 end, never before `startDate`. */
function lastDay(endsAt: Date, startDate: string | null): string {
  const day = dayBefore(dayOf(endsAt));
  return startDate !== null && day < startDate ? startDate : day;
}

export function allDayDates(
  startsAt: Date,
  endsAt: Date,
): { startDate: string; endDate: string } {
  const startDate = dayOf(startsAt);
  return { startDate, endDate: lastDay(endsAt, startDate) };
}

/** The series zone when the runtime can use it, else the device zone. */
export function zoneFor(
  recurrenceTz: unknown,
  deviceZone: string | null,
): string | null {
  return isZone(recurrenceTz) ? recurrenceTz : deviceZone;
}

/** The runtime's zone when it is usable, else null. Never throws. */
export function deviceZone(): string | null {
  try {
    const zone: unknown = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

export function upgradeEvent(row: Event, deviceZone: string | null): Event {
  const dates = row.allDay
    ? allDayDates(row.startsAt, row.endsAt)
    : { startDate: null, endDate: null };
  const zone = zoneFor(row.recurrence?.tz, deviceZone);
  return { ...row, ...dates, startTz: zone, endTz: zone };
}

/** An override's dates: each side only when its instant is a Date. */
function overrideDates(
  startsAt: unknown,
  endsAt: unknown,
  clampTo: unknown,
): { startDate?: string; endDate?: string } {
  const out: { startDate?: string; endDate?: string } = {};
  if (startsAt instanceof Date) out.startDate = dayOf(startsAt);
  if (endsAt instanceof Date) {
    out.endDate = lastDay(
      endsAt,
      clampTo instanceof Date ? dayOf(clampTo) : null,
    );
  }
  return out;
}

export function upgradeOverride(
  row: EventOverride,
  parent: Event | undefined,
  deviceZone: string | null,
): EventOverride {
  const hasInstant = row.startsAt !== null || row.endsAt !== null;
  const zone = hasInstant ? zoneFor(parent?.recurrence?.tz, deviceZone) : null;
  const allDay = row.allDay ?? parent?.allDay ?? false;
  const dates = allDay
    ? overrideDates(row.startsAt, row.endsAt, row.startsAt)
    : {};
  return {
    ...row,
    startDate: dates.startDate ?? null,
    endDate: dates.endDate ?? null,
    startTz: zone,
    endTz: zone,
  };
}

type Patch = Record<string, unknown>;

function isPatch(value: unknown): value is Patch {
  return typeof value === "object" && value !== null;
}

/** The dates a queued op's patch gains; `null` when it gains none. */
function datesFor(
  op: OutboxOp,
  patch: Patch,
  events: ReadonlyMap<string, Event>,
  overrides: ReadonlyMap<string, EventOverride>,
): { startDate?: string; endDate?: string } | null {
  if (op.table === "events" && op.op === "insert") {
    if (patch.allDay !== true) return null;
    return allDayDates(patch.startsAt as Date, patch.endsAt as Date);
  }
  if (op.table === "events" && op.op === "update") {
    const cached = events.get(op.id);
    if (cached === undefined) return null;
    const allDay = (patch.allDay as boolean | undefined) ?? cached.allDay;
    // A one-sided patch gains no date (owner decision 6): the unnamed side
    // would come from the cache's later queued state, so leave both to the
    // server's trigger.
    const names =
      (patch.startsAt !== undefined && patch.endsAt !== undefined) ||
      patch.allDay !== undefined;
    if (!allDay || !names) return null;
    return allDayDates(
      (patch.startsAt as Date | undefined) ?? cached.startsAt,
      (patch.endsAt as Date | undefined) ?? cached.endsAt,
    );
  }
  if (op.table === "event_overrides" && op.op === "insert") {
    const parent = events.get(patch.eventId as string);
    const allDay =
      (patch.allDay as boolean | null | undefined) ?? parent?.allDay ?? false;
    if (!allDay) return null;
    return overrideDates(patch.startsAt, patch.endsAt, patch.startsAt);
  }
  if (op.table === "event_overrides" && op.op === "update") {
    const cached = overrides.get(op.id);
    if (cached === undefined) return null;
    const parent = events.get(cached.eventId);
    const allDay =
      (patch.allDay as boolean | null | undefined) ??
      cached.allDay ??
      parent?.allDay ??
      false;
    if (!allDay) return null;
    return overrideDates(
      patch.startsAt,
      patch.endsAt,
      patch.startsAt ?? cached.startsAt,
    );
  }
  return null;
}

/**
 * A queued op with the dates of its instants added to its patch, and nothing
 * else changed: same seq, same key order, Dates still Dates, never a zone
 * (owner decision 4). An op the rules leave alone is returned as it is. The
 * maps are the v1 cached rows by id, read before anything is rewritten.
 */
export function upgradeOp(
  op: OutboxOp,
  events: ReadonlyMap<string, Event>,
  overrides: ReadonlyMap<string, EventOverride>,
): OutboxOp {
  const patch = op.patch;
  if (!isPatch(patch)) return op;
  if (Object.hasOwn(patch, "startDate") || Object.hasOwn(patch, "endDate")) {
    return op;
  }
  const dates = datesFor(op, patch, events, overrides);
  if (dates === null || Object.keys(dates).length === 0) return op;
  return { ...op, patch: { ...patch, ...dates } };
}

/**
 * Block 5: runs inside Dexie's version-change transaction when a version 1
 * cache is opened. Order: (1) read events and overrides as v1 wrote them;
 * (2) upgrade the outbox against those rows, op by op, leaving an op whose
 * rules throw as it was; (3) compute every upgraded event and override, then
 * write them. If step 3 fails, every row no outbox op names is deleted and
 * every row one names is kept as v1 held it, so the cache is never
 * half-upgraded and the drain keeps its tokens. Either way `mark:events` and
 * `mark:overrides` are deleted, so the next hydrate re-pulls both from the
 * server (owner decisions 1 and 2). kinds and reminders are never touched.
 */
export async function upgradeCacheToV2(
  tx: Transaction,
  deviceZone: string | null,
): Promise<void> {
  const eventsTable: Table<Event, string> = tx.table("events");
  const overridesTable: Table<EventOverride, string> = tx.table("overrides");
  const outbox: Table<OutboxOp, number> = tx.table("outbox");
  const meta: Table<MetaRow, string> = tx.table("meta");

  const v1Events = await eventsTable.toArray();
  const v1Overrides = await overridesTable.toArray();
  const eventsById = new Map(v1Events.map((e) => [e.id, e]));
  const overridesById = new Map(v1Overrides.map((o) => [o.id, o]));

  const ops = await outbox.toArray();
  for (const op of ops) {
    let upgraded: OutboxOp;
    try {
      upgraded = upgradeOp(op, eventsById, overridesById);
    } catch {
      continue;
    }
    if (upgraded !== op) await outbox.put(upgraded);
  }

  try {
    const events = v1Events.map((e) => upgradeEvent(e, deviceZone));
    const overrides = v1Overrides.map((o) =>
      upgradeOverride(o, eventsById.get(o.eventId), deviceZone),
    );
    await eventsTable.bulkPut(events);
    await overridesTable.bulkPut(overrides);
  } catch {
    // Keep every row an outbox op names exactly as v1 held it, so the drain
    // still has its token; drop the rest (owner decision 5). Clear, then put
    // the v1 rows back, because a bulkPut may already have upgraded some.
    const namedEvents = new Set<string>();
    const namedOverrides = new Set<string>();
    for (const op of ops) {
      if (op.table === "events") namedEvents.add(op.id);
      else if (op.table === "event_overrides") namedOverrides.add(op.id);
    }
    await eventsTable.clear();
    await overridesTable.clear();
    await eventsTable.bulkPut(v1Events.filter((e) => namedEvents.has(e.id)));
    await overridesTable.bulkPut(
      v1Overrides.filter((o) => namedOverrides.has(o.id)),
    );
  }
  await meta.bulkDelete(["mark:events", "mark:overrides"]);
}

/**
 * CAL-137 Block 5: runs inside Dexie's version-change transaction when a
 * version 2 cache (or a version 1 cache, after upgradeCacheToV2) is opened.
 * It deletes `mark:kinds`, `mark:events` and `mark:overrides` and nothing
 * else, so the first pass the server answers re-pulls the three tables from
 * the epoch and the cache takes `template` and `details`, which a client
 * older than CAL-137 dropped while advancing those marks. No row in any
 * store and no outbox op is read or written: the kinds store is never
 * emptied (an empty one would seed the defaults), and an absent key already
 * reads as null, so nothing is added to a cached row.
 */
export async function upgradeCacheToV3(tx: Transaction): Promise<void> {
  const meta: Table<MetaRow, string> = tx.table("meta");
  await meta.bulkDelete(["mark:kinds", "mark:events", "mark:overrides"]);
}
