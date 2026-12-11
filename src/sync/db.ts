import Dexie, { type DexieOptions, type Table } from "dexie";
import type { Event, EventOverride, Kind, Reminder } from "../data/rows";
import { deviceZone, upgradeCacheToV2, upgradeCacheToV3 } from "./cacheUpgrade";

// The local cache (CAL-014 Contract, Block 1; architecture.md, "Where state
// lives"): the UI renders only from this copy. Rows are the domain objects of
// rows.ts - `Date` fields stay `Date`s (structured clone keeps them), the
// server's stamps stay its exact strings.

// CAL-015 Contract, Block 1: one queued write. Stored whole under `++seq`, so
// filling the record in needed no schema version.
export type OutboxOp = {
  seq?: number;
  op: "insert" | "update" | "delete" | "restore";
  table: "kinds" | "events" | "event_overrides" | "reminders";
  id: string;
  /** insert: the NewEvent / NewKind; update: the EventPatch / KindPatch; delete, restore: null. */
  patch: unknown;
  /** The cache row's updatedAt when the op was queued; informational - the drain sends the cache row's current stamp. */
  baseUpdatedAt: string | null;
  clientTs: string;
  status: "queued" | "failed";
  /** Set with status "failed". */
  error?: { code: string; message: string; http?: number };
};
export type MetaRow = { key: string; value: string };

export const DB_NAME = "clean-calendar";

/** CAL-119 Block 5. `deviceZone` is asked once, when a v1 cache is upgraded;
 *  it defaults to the runtime's zone, and a throw counts as null. */
export type CalendarDbEnv = { deviceZone?: () => string | null };

export class CalendarDb extends Dexie {
  kinds!: Table<Kind, string>;
  events!: Table<Event, string>;
  overrides!: Table<EventOverride, string>;
  /** CAL-026 Block 2. A cached row with no `deletedAt` key (streamed before
   *  that story) counts as live: `deletedAt == null`. */
  reminders!: Table<Reminder, string>;
  /** The pending writes, in `seq` order (CAL-015; outbox.ts, drain.ts). */
  outbox!: Table<OutboxOp, number>;
  /** The high-water marks, `mark:<table>` → the greatest `updatedAt` seen. */
  meta!: Table<MetaRow, string>;

  constructor(
    name: string = DB_NAME,
    options?: DexieOptions,
    env?: CalendarDbEnv,
  ) {
    super(name, options);
    this.version(1).stores({
      kinds: "id, updatedAt",
      events: "id, updatedAt, startsAt, endsAt",
      overrides: "id, eventId, updatedAt",
      reminders: "id, eventId",
      outbox: "++seq",
      meta: "key",
    });
    // CAL-119 Block 5: version 2 indexes the all-day start date. A cache
    // created fresh at version 2 runs no upgrade; a version 1 cache runs
    // upgradeCacheToV2 in the version-change transaction.
    this.version(2)
      .stores({ events: "id, updatedAt, startsAt, endsAt, startDate" })
      .upgrade((tx) => {
        let zone: string | null;
        try {
          zone = (env?.deviceZone ?? deviceZone)();
        } catch {
          zone = null;
        }
        return upgradeCacheToV2(tx, zone);
      });
    // CAL-137 Block 5: version 3 changes no store or index; its upgrade only
    // forgets three marks so the next answered pass re-pulls kinds, events
    // and overrides with `template` and `details`.
    this.version(3).upgrade((tx) => upgradeCacheToV3(tx));
  }
}

/** The app's database. Constructing it does not open it (Dexie opens lazily). */
export const db: CalendarDb = new CalendarDb(DB_NAME);
