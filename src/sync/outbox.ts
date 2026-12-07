import type { Table } from "dexie";
import type { EventOverridesRepo } from "../data/eventOverrides";
import type { EventsRepo } from "../data/events";
import type { KindsRepo } from "../data/kinds";
import type { RemindersRepo } from "../data/reminders";
import type { Result } from "../data/result";
import type {
  Event,
  EventOverride,
  EventOverridePatch,
  EventPatch,
  Kind,
  KindPatch,
  NewEvent,
  NewEventOverride,
  NewKind,
  NewReminder,
  Reminder,
  ReminderPatch,
} from "../data/rows";
import { dayOf } from "./cacheUpgrade";
import type { CalendarDb, OutboxOp } from "./db";
// Types only: drain.ts imports this module at run time, never the reverse.
import type { Drain } from "./drain";

// The optimistic write (CAL-015 AC-1, Contract Blocks 2 and 4;
// architecture.md, "Where state lives"). Every enqueue writes the cache row
// and appends one op in one Dexie transaction, and resolves with the cache row
// as it now is - never waiting for the server. An optimistic write never
// touches `updatedAt`: it stays the last stamp the server gave, which is the
// conditional token the drain sends (PO decision 3). Nothing coalesces.

/** The repository members the drain and `discardOp` need (Block 2, amended by RED). */
export type Repos = {
  events: Pick<EventsRepo, "insert" | "update" | "remove" | "restore" | "get">;
  kinds: Pick<KindsRepo, "insert" | "update" | "remove" | "get">;
  /** CAL-056 Block 2: an override is only ever inserted or updated. */
  overrides: Pick<EventOverridesRepo, "insert" | "update" | "get">;
  /** CAL-026 Block 5: a reminder is soft-deleted and restored, as an event. */
  reminders: Pick<
    RemindersRepo,
    "insert" | "update" | "remove" | "restore" | "get"
  >;
};

export type CacheTable = "events" | "kinds" | "event_overrides" | "reminders";
/** The tables with a `deletedAt`: the only ones an op may delete or restore. */
type DeletableTable = "events" | "kinds" | "reminders";
type Deletable = Event | Kind | Reminder;
type Row = Event | Kind | EventOverride | Reminder;

export function newId(): string {
  return crypto.randomUUID();
}

export function nowTs(): string {
  return new Date().toISOString();
}

/** The cache table an op's `table` names. One type for all, so callers stay generic. */
export function cacheTable(
  db: CalendarDb,
  table: DeletableTable,
): Table<Deletable, string>;
export function cacheTable(
  db: CalendarDb,
  table: CacheTable,
): Table<Row, string>;
export function cacheTable(
  db: CalendarDb,
  table: CacheTable,
): Table<Row, string> {
  switch (table) {
    case "events":
      return db.events as Table<Row, string>;
    case "kinds":
      return db.kinds as Table<Row, string>;
    case "event_overrides":
      return db.overrides as Table<Row, string>;
    case "reminders":
      return db.reminders as Table<Row, string>;
  }
}

/** The repository behind an op's `table`. */
function repoOf(repos: Repos, table: CacheTable) {
  switch (table) {
    case "events":
      return repos.events;
    case "kinds":
      return repos.kinds;
    case "event_overrides":
      return repos.overrides;
    case "reminders":
      return repos.reminders;
  }
}

/** The patch without its `undefined` keys: an undefined is "not mentioned" (rows.ts). */
function defined<P extends object>(patch: P): P {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) out[key] = value;
  }
  return out as P;
}

function queued(
  op: OutboxOp["op"],
  table: CacheTable,
  id: string,
  patch: unknown,
  baseUpdatedAt: string | null,
  clientTs: string,
): OutboxOp {
  return { op, table, id, patch, baseUpdatedAt, clientTs, status: "queued" };
}

export function enqueueInsert(
  db: CalendarDb,
  table: "events",
  input: NewEvent,
): Promise<Event>;
export function enqueueInsert(
  db: CalendarDb,
  table: "kinds",
  input: NewKind,
): Promise<Kind>;
export function enqueueInsert(
  db: CalendarDb,
  table: "event_overrides",
  input: NewEventOverride,
): Promise<EventOverride>;
export function enqueueInsert(
  db: CalendarDb,
  table: "reminders",
  input: NewReminder,
): Promise<Reminder>;
export async function enqueueInsert(
  db: CalendarDb,
  table: CacheTable,
  input: NewEvent | NewKind | NewEventOverride | NewReminder,
): Promise<Row> {
  const id = newId();
  const ts = nowTs();
  const stamped = { ...input, id, createdAt: ts, updatedAt: ts };
  // An override has no deleted_at column, so its row has no deletedAt key.
  const row = (
    table === "event_overrides" ? stamped : { ...stamped, deletedAt: null }
  ) as Row;
  const rows = cacheTable(db, table);
  await db.transaction("rw", rows, db.outbox, async () => {
    await rows.put(row);
    await db.outbox.add(queued("insert", table, id, input, null, ts));
  });
  return row;
}

/**
 * Reads the cached row, writes `change(row)` back and queues one op based on
 * the row's stamp - all in one transaction. A row the cache does not hold
 * resolves null and queues nothing.
 */
function rewrite(
  db: CalendarDb,
  table: CacheTable,
  id: string,
  op: OutboxOp["op"],
  patch: unknown,
  change: (row: Row, ts: string) => Row | Promise<Row>,
  read: Table[] = [],
): Promise<Row | null> {
  const rows = cacheTable(db, table);
  const ts = nowTs();
  return db.transaction("rw", [rows, db.outbox, ...read], async () => {
    const current = await rows.get(id);
    if (current === undefined) return null;
    const next = await change(current, ts);
    await rows.put(next);
    await db.outbox.add(queued(op, table, id, patch, current.updatedAt, ts));
    return next;
  });
}

export function enqueueUpdate(
  db: CalendarDb,
  table: "events",
  id: string,
  patch: EventPatch,
): Promise<Event | null>;
export function enqueueUpdate(
  db: CalendarDb,
  table: "kinds",
  id: string,
  patch: KindPatch,
): Promise<Kind | null>;
export function enqueueUpdate(
  db: CalendarDb,
  table: "event_overrides",
  id: string,
  patch: EventOverridePatch,
): Promise<EventOverride | null>;
export function enqueueUpdate(
  db: CalendarDb,
  table: "reminders",
  id: string,
  patch: ReminderPatch,
): Promise<Reminder | null>;
export function enqueueUpdate(
  db: CalendarDb,
  table: CacheTable,
  id: string,
  patch: EventPatch | KindPatch | EventOverridePatch | ReminderPatch,
): Promise<Row | null> {
  const named = defined(patch);
  // `updatedAt` is not touched: the patch carries domain fields only.
  // The overloads pair each table with its own patch type.
  const merge = (row: Row) => ({ ...row, ...named }) as Row;
  if (!movesInstantsOnly(named)) {
    return rewrite(db, table, id, "update", named, merge);
  }
  // CAL-120 Block 10: only the cached copy gains dates; `named` is queued as is.
  if (table === "events") {
    return rewrite(db, table, id, "update", named, (row) =>
      eventDated(row as Event, merge(row) as Event),
    );
  }
  if (table === "event_overrides") {
    return rewrite(
      db,
      table,
      id,
      "update",
      named,
      async (row) => {
        const next = merge(row) as EventOverride;
        const parent = await db.events.get(next.eventId);
        return overrideDated(row as EventOverride, next, parent);
      },
      [db.events],
    );
  }
  return rewrite(db, table, id, "update", named, merge);
}

// --- CAL-120 Block 10: migration 0006's update triggers, on the cache -------

const DAY_MS = 86_400_000;

/** Names an instant or `allDay`, and no date: a v1 writer's patch. */
function movesInstantsOnly(patch: object): boolean {
  const has = (key: string) => key in patch;
  return (
    (has("startsAt") || has("endsAt") || has("allDay")) &&
    !has("startDate") &&
    !has("endDate")
  );
}

/** The inclusive last day of an exclusive end, never before `floor`. */
function endDay(endsAt: Date, floor: string | null): string {
  const day = new Date(Date.parse(`${dayOf(endsAt)}T00:00:00Z`) - DAY_MS)
    .toISOString()
    .slice(0, 10);
  return floor !== null && day < floor ? floor : day;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return a === null || b === null ? a === b : a.getTime() === b.getTime();
}

type Dated = { startDate?: string | null; endDate?: string | null };

/** `next` with the two dates; a key whose value does not change is left as it was. */
function withDates<R extends Dated>(
  next: R,
  startDate: string | null,
  endDate: string | null,
): R {
  const out = { ...next };
  if ((next.startDate ?? null) !== startDate) out.startDate = startDate;
  if ((next.endDate ?? null) !== endDate) out.endDate = endDate;
  return out;
}

function eventDated(row: Event, next: Event): Event {
  if (!next.allDay) return next;
  const rederive =
    !row.allDay ||
    !sameInstant(row.startsAt, next.startsAt) ||
    !sameInstant(row.endsAt, next.endsAt);
  const startDate =
    next.startDate == null || rederive ? dayOf(next.startsAt) : next.startDate;
  const endDate =
    next.endDate == null || rederive
      ? endDay(next.endsAt, startDate)
      : next.endDate;
  return withDates(next, startDate, endDate);
}

function overrideDated(
  row: EventOverride,
  next: EventOverride,
  parent: Event | undefined,
): EventOverride {
  const parentAllDay = parent?.allDay ?? false;
  // Step 0: a nulled instant clears its date.
  let startDate =
    row.startsAt !== null && next.startsAt === null
      ? null
      : (next.startDate ?? null);
  let endDate =
    row.endsAt !== null && next.endsAt === null ? null : (next.endDate ?? null);
  if (next.allDay ?? parentAllDay) {
    const rederive =
      !(row.allDay ?? parentAllDay) ||
      !sameInstant(row.startsAt, next.startsAt) ||
      !sameInstant(row.endsAt, next.endsAt);
    if (next.startsAt !== null && (startDate === null || rederive)) {
      startDate = dayOf(next.startsAt);
    }
    if (next.endsAt !== null && (endDate === null || rederive)) {
      endDate = endDay(next.endsAt, startDate);
    }
  }
  return withDates(next, startDate, endDate);
}

export function enqueueDelete(
  db: CalendarDb,
  table: "events",
  id: string,
): Promise<Event | null>;
export function enqueueDelete(
  db: CalendarDb,
  table: "kinds",
  id: string,
): Promise<Kind | null>;
export function enqueueDelete(
  db: CalendarDb,
  table: "reminders",
  id: string,
): Promise<Reminder | null>;
export function enqueueDelete(
  db: CalendarDb,
  table: DeletableTable,
  id: string,
): Promise<Deletable | null>;
export function enqueueDelete(
  db: CalendarDb,
  table: DeletableTable,
  id: string,
): Promise<Row | null> {
  // Marked deleted at the client stamp, so it leaves every view at once.
  return rewrite(db, table, id, "delete", null, (row, ts) => ({
    ...row,
    deletedAt: ts,
  }));
}

export function enqueueRestore(
  db: CalendarDb,
  table: "events",
  id: string,
): Promise<Event | null>;
export function enqueueRestore(
  db: CalendarDb,
  table: "kinds",
  id: string,
): Promise<Kind | null>;
export function enqueueRestore(
  db: CalendarDb,
  table: "reminders",
  id: string,
): Promise<Reminder | null>;
export function enqueueRestore(
  db: CalendarDb,
  table: DeletableTable,
  id: string,
): Promise<Deletable | null>;
export function enqueueRestore(
  db: CalendarDb,
  table: DeletableTable,
  id: string,
): Promise<Row | null> {
  return rewrite(db, table, id, "restore", null, (row) => ({
    ...row,
    deletedAt: null,
  }));
}

/** A failed op back to queued, its `error` key removed. Runs no drain: its callers do. */
export async function retryOp(db: CalendarDb, seq: number): Promise<void> {
  await db.transaction("rw", db.outbox, async () => {
    const op = await db.outbox.get(seq);
    if (op === undefined) return;
    const { error: _error, ...rest } = op;
    await db.outbox.put({ ...rest, status: "queued" });
  });
}

/**
 * Drops the op. An insert's cache row goes with it; any other op's row is
 * replaced by the server copy, fetched by id - left as it is when the fetch
 * is not ok (AC-5, Block 4).
 */
export async function discardOp(
  db: CalendarDb,
  seq: number,
  repos: Repos,
): Promise<void> {
  const op = await db.outbox.get(seq);
  if (op === undefined) return;
  await db.outbox.delete(seq);
  const rows = cacheTable(db, op.table);
  if (op.op === "insert") {
    await rows.delete(op.id);
    return;
  }
  const fresh: Result<Row> = await repoOf(repos, op.table).get(op.id);
  if (fresh.status === "ok") await rows.put(fresh.row);
}

/**
 * What an outbox action resolves to (Block 4): the enqueued cache row, or a
 * conflict for a row the cache does not hold. Online, the op is sent at once
 * by one drain run that is neither awaited nor announced (PO decision 7).
 */
export function queuedResult<T>(
  row: T | null,
  drain: Pick<Drain, "run">,
  online: () => boolean,
): Result<T> {
  if (row === null) return { status: "conflict" };
  if (online()) void drain.run();
  return { status: "ok", row };
}

export function queuedCount(db: CalendarDb): Promise<number> {
  return db.outbox.filter((op) => op.status === "queued").count();
}

export function failedCount(db: CalendarDb): Promise<number> {
  return db.outbox.filter((op) => op.status === "failed").count();
}
