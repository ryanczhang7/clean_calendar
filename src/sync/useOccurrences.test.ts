import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { eventsOnDay } from "../calendar/MonthView";
import { type Event, type EventOverride, toEvent } from "../data/rows";
import { dayKey, monthGrid } from "../domain/monthGrid";
import { clipToDay, daysFrom, weekStart } from "../domain/timeGrid";
import { at, ev, freshDb, override } from "../test/cache-fixtures";
import { eventRowNulls } from "../test/rows-fixtures";
import {
  type EventsSnapshot,
  type EventsStore,
  eventsStore,
} from "./eventsStore";
import { enqueueUpdate } from "./outbox";
import {
  type OverridesSnapshot,
  type OverridesStore,
  overridesStore,
} from "./overridesStore";
import {
  chipKey,
  occurrencesIn,
  placed,
  useOccurrences,
} from "./useOccurrences";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-024 Contract, Blocks 3 and 4 (AC-3, AC-5). occurrencesIn is the pure
// core over CAL-023's REAL expander (shared/recurrence.ts) - nothing here
// mocks it. Every expected occurrence is written out by hand with the
// local-time constructor (`at`, month 1..12), and every series is stored in
// the device's own zone, read from Intl, so "09:00 every Wednesday" is 09:00
// local on every Wednesday in any zone the suite runs in, across that zone's
// DST change (the range below spans late October to early December).
//
// The hook is driven over hand-written fake stores (the EventsStore and
// OverridesStore shapes, a vi.fn refresh), as eventsStore.test.ts drives
// useEventsInRange.

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Spin: Wednesdays 09:00 - 10:00 from Wednesday 14 October 2026, no end. */
const SPIN = ev(1, at(10, 14, 9), at(10, 14, 10), {
  title: "Spin",
  location: "Studio A",
  recurrence: { freq: "weekly", until: null, tz: TZ },
});

/** The occurrence of SPIN on a Wednesday, `month` 1..12. */
function spinOn(
  month: number,
  date: number,
  extra: Partial<Event> = {},
): Event {
  return {
    ...SPIN,
    startsAt: at(month, date, 9),
    endsAt: at(month, date, 10),
    occurrenceDate: `2026-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`,
    ...extra,
  };
}

// November 2026's month grid: [Monday 26 October, Monday 7 December).
const GRID_START = at(10, 26);
const GRID_END = at(12, 7);

/** The six Wednesdays of that grid. */
const GRID_WEDNESDAYS = [
  spinOn(10, 28),
  spinOn(11, 4),
  spinOn(11, 11),
  spinOn(11, 18),
  spinOn(11, 25),
  spinOn(12, 2),
];

const cancel = (n: number, eventId: string, date: string): EventOverride =>
  override(n, date, { eventId, cancelled: true });

describe("occurrencesIn(events, overrides, start, end) - Block 4", () => {
  it("a weekly series in November's grid: one occurrence per Wednesday, 28 Oct to 2 Dec, each 09:00 - 10:00 local", () => {
    expect(occurrencesIn([SPIN], [], GRID_START, GRID_END)).toStrictEqual(
      GRID_WEDNESDAYS,
    );
  });

  it("the series' own stored row is never included as itself: in its first week there is exactly occurrence 0", () => {
    expect(occurrencesIn([SPIN], [], at(10, 12), at(10, 19))).toStrictEqual([
      { ...SPIN, occurrenceDate: "2026-10-14" },
    ]);
  });

  it("an occurrence is an Event with the SERIES id, the series' recurrence, origin, stamps and sync, and its occurrenceDate (Block 3)", () => {
    const series = { ...SPIN, sync: "saving" as const };
    const [first] = occurrencesIn([series], [], at(11, 2), at(11, 9));
    expect(first).toStrictEqual({
      ...series,
      startsAt: at(11, 4, 9),
      endsAt: at(11, 4, 10),
      occurrenceDate: "2026-11-04",
    });
    expect(first?.id).toBe(SPIN.id);
  });

  it("a range with no Wednesday in it has no occurrence, and no series row", () => {
    expect(occurrencesIn([SPIN], [], at(11, 5), at(11, 11))).toStrictEqual([]);
  });

  it("a series ending 11 November stops there: 28 Oct, 4 and 11 Nov", () => {
    const ending = {
      ...SPIN,
      recurrence: { freq: "weekly" as const, until: "2026-11-11", tz: TZ },
    };
    expect(
      occurrencesIn([ending], [], GRID_START, GRID_END).map(
        (e) => e.occurrenceDate,
      ),
    ).toStrictEqual(["2026-10-28", "2026-11-04", "2026-11-11"]);
  });

  it("daily until 30 November, from 28 November: three occurrences", () => {
    const daily = ev(4, at(11, 28, 7), at(11, 28, 7, 30), {
      title: "Run",
      recurrence: { freq: "daily", until: "2026-11-30", tz: TZ },
    });
    expect(occurrencesIn([daily], [], GRID_START, GRID_END)).toStrictEqual([
      { ...daily, occurrenceDate: "2026-11-28" },
      {
        ...daily,
        startsAt: at(11, 29, 7),
        endsAt: at(11, 29, 7, 30),
        occurrenceDate: "2026-11-29",
      },
      {
        ...daily,
        startsAt: at(11, 30, 7),
        endsAt: at(11, 30, 7, 30),
        occurrenceDate: "2026-11-30",
      },
    ]);
  });

  it("a yearly all-day birthday first stored in 2020 appears once, on 14 November 2026, all day", () => {
    const birthday = ev(5, new Date(2020, 10, 14), new Date(2020, 10, 15), {
      title: "Ana's birthday",
      allDay: true,
      recurrence: { freq: "yearly", until: null, tz: TZ },
    });
    expect(occurrencesIn([birthday], [], GRID_START, GRID_END)).toStrictEqual([
      {
        ...birthday,
        startsAt: at(11, 14),
        endsAt: at(11, 15),
        occurrenceDate: "2026-11-14",
      },
    ]);
  });

  it("a non-recurring event is included iff it overlaps the range - the eventsInRange rule - and as itself, with no occurrenceDate key", () => {
    const inside = ev(2, at(11, 3, 12), at(11, 3, 13));
    const endsAtStart = ev(3, at(10, 25, 23), at(10, 26));
    const startsAtEnd = ev(6, at(12, 7), at(12, 7, 1));
    const straddles = ev(7, at(10, 25, 23), at(10, 26, 1));
    const result = occurrencesIn(
      [inside, endsAtStart, startsAtEnd, straddles],
      [],
      GRID_START,
      GRID_END,
    );
    expect(result).toStrictEqual([straddles, inside]);
    for (const e of result) {
      expect(Object.hasOwn(e, "occurrenceDate")).toBe(false);
    }
  });

  it("a soft-deleted event is left out, recurring or not", () => {
    const deletedOne = ev(2, at(11, 3, 12), at(11, 3, 13), {
      deletedAt: "2026-10-20T10:00:00.000001+00:00",
    });
    const deletedSeries = {
      ...SPIN,
      deletedAt: "2026-10-20T10:00:00.000001+00:00",
    };
    expect(
      occurrencesIn([deletedOne, deletedSeries], [], GRID_START, GRID_END),
    ).toStrictEqual([]);
  });

  it("non-recurring events and occurrences together, by startsAt, ties by id - not by input order", () => {
    // Same instant as Spin's 4 Nov occurrence, and a smaller id than Spin's.
    const tie = ev(0, at(11, 4, 9), at(11, 4, 9, 30), { title: "Call" });
    const early = ev(2, at(11, 4, 8), at(11, 4, 8, 30), { title: "Coffee" });
    expect(
      occurrencesIn([SPIN, tie, early], [], at(11, 2), at(11, 9)),
    ).toStrictEqual([early, tie, spinOn(11, 4)]);
    expect(tie.id < SPIN.id).toBe(true);
  });

  it("returns [] for no events", () => {
    expect(occurrencesIn([], [], GRID_START, GRID_END)).toStrictEqual([]);
  });
});

describe("occurrencesIn with overrides (AC-5, Block 4)", () => {
  it("a cancelled override for 11 November removes that occurrence and keeps the other five", () => {
    expect(
      occurrencesIn(
        [SPIN],
        [cancel(1, SPIN.id, "2026-11-11")],
        GRID_START,
        GRID_END,
      ),
    ).toStrictEqual(
      GRID_WEDNESDAYS.filter((e) => e.occurrenceDate !== "2026-11-11"),
    );
  });

  it("an override's set fields replace the occurrence's; the null ones keep the series'", () => {
    const moved = override(2, "2026-11-18", {
      eventId: SPIN.id,
      title: "Spin (late)",
      startsAt: at(11, 18, 18),
      endsAt: at(11, 18, 19),
      location: "Studio B",
    });
    const result = occurrencesIn([SPIN], [moved], at(11, 16), at(11, 23));
    expect(result).toStrictEqual([
      spinOn(11, 18, {
        title: "Spin (late)",
        startsAt: at(11, 18, 18),
        endsAt: at(11, 18, 19),
        location: "Studio B",
      }),
    ]);
  });

  it("an override belongs to its own series only: cancelling Yoga's 11 Nov leaves Spin's, and the other way round", () => {
    const yoga = ev(3, at(10, 14, 18), at(10, 14, 19), {
      title: "Yoga",
      recurrence: { freq: "weekly", until: null, tz: TZ },
    });
    const yogaOn11 = {
      ...yoga,
      startsAt: at(11, 11, 18),
      endsAt: at(11, 11, 19),
      occurrenceDate: "2026-11-11",
    };
    expect(
      occurrencesIn(
        [SPIN, yoga],
        [cancel(1, yoga.id, "2026-11-11")],
        at(11, 9),
        at(11, 16),
      ),
    ).toStrictEqual([spinOn(11, 11)]);
    expect(
      occurrencesIn(
        [SPIN, yoga],
        [cancel(2, SPIN.id, "2026-11-11")],
        at(11, 9),
        at(11, 16),
      ),
    ).toStrictEqual([yogaOn11]);
  });

  it("an override for a non-recurring event is ignored: the event is shown as stored", () => {
    const dentist = ev(2, at(11, 3, 12), at(11, 3, 13));
    expect(
      occurrencesIn(
        [dentist],
        [
          cancel(1, dentist.id, "2026-11-03"),
          override(2, "2026-11-03", { eventId: dentist.id, title: "Moved" }),
        ],
        GRID_START,
        GRID_END,
      ),
    ).toStrictEqual([dentist]);
  });

  it("does not touch its inputs", () => {
    const events = [SPIN];
    const overrides = [cancel(1, SPIN.id, "2026-11-11")];
    occurrencesIn(events, overrides, GRID_START, GRID_END);
    expect(events).toStrictEqual([SPIN]);
    expect(Object.hasOwn(SPIN, "occurrenceDate")).toBe(false);
    expect(overrides).toHaveLength(1);
  });
});

describe("chipKey(event) - Block 4", () => {
  it("a stored event's key is its id", () => {
    const one = ev(2, at(11, 3, 12), at(11, 3, 13));
    expect(chipKey(one)).toBe(one.id);
  });

  it("an occurrence's key is its id, an @ and its occurrenceDate", () => {
    expect(chipKey(spinOn(11, 18))).toBe(`${SPIN.id}@2026-11-18`);
  });

  it("two occurrences of one series have different keys", () => {
    const keys = GRID_WEDNESDAYS.map(chipKey);
    expect(new Set(keys).size).toBe(6);
  });
});

// --- the hook ---------------------------------------------------------------

type Fake<S> = {
  refresh: Mock<() => Promise<void>>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): S;
  /** Publish a new snapshot to every subscriber. */
  set(next: S): void;
};

function fake<S>(initial: S, loaded?: S): Fake<S> {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const store: Fake<S> = {
    refresh: vi.fn(async () => {
      if (loaded !== undefined) store.set(loaded);
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    set(next) {
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
  return store;
}

const eventsSnap = (
  status: EventsSnapshot["status"],
  events: Event[] = [],
): EventsSnapshot => ({ status, events });
const overridesSnap = (
  status: OverridesSnapshot["status"],
  overrides: EventOverride[] = [],
): OverridesSnapshot => ({ status, overrides });

function eventsFake(initial: EventsSnapshot, loaded?: EventsSnapshot) {
  const f = fake(initial, loaded);
  const store: EventsStore = {
    refresh: f.refresh,
    subscribe: f.subscribe,
    getSnapshot: f.getSnapshot,
    hide: () => () => {},
  };
  return { fake: f, store };
}

function overridesFake(initial: OverridesSnapshot, loaded?: OverridesSnapshot) {
  const f = fake(initial, loaded);
  const store: OverridesStore = f;
  return { fake: f, store };
}

const dates = (events: Event[]) => events.map((e) => e.occurrenceDate);

describe("useOccurrences(start, end, stores) - Block 4", () => {
  it("asks each loading store to refresh exactly once, then is ready with the occurrences in range", async () => {
    const events = eventsFake(
      eventsSnap("loading"),
      eventsSnap("ready", [SPIN]),
    );
    const overrides = overridesFake(
      overridesSnap("loading"),
      overridesSnap("ready", [cancel(1, SPIN.id, "2026-11-11")]),
    );
    const { result } = renderHook(() =>
      useOccurrences(GRID_START, GRID_END, {
        events: events.store,
        overrides: overrides.store,
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.events).toStrictEqual(
      GRID_WEDNESDAYS.filter((e) => e.occurrenceDate !== "2026-11-11"),
    );
    expect(events.fake.refresh).toHaveBeenCalledTimes(1);
    expect(overrides.fake.refresh).toHaveBeenCalledTimes(1);
  });

  it("is loading with no events while both first loads are in flight", () => {
    const events = eventsFake(eventsSnap("loading"));
    const overrides = overridesFake(overridesSnap("loading"));
    const { result } = renderHook(() =>
      useOccurrences(GRID_START, GRID_END, {
        events: events.store,
        overrides: overrides.store,
      }),
    );
    expect(result.current).toStrictEqual({ status: "loading", events: [] });
  });

  it("does not refresh stores that have already loaded", async () => {
    const events = eventsFake(eventsSnap("ready", [SPIN]));
    const overrides = overridesFake(overridesSnap("ready"));
    const { result } = renderHook(() =>
      useOccurrences(GRID_START, GRID_END, {
        events: events.store,
        overrides: overrides.store,
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(events.fake.refresh).not.toHaveBeenCalled();
    expect(overrides.fake.refresh).not.toHaveBeenCalled();
    expect(result.current.status).toBe("ready");
    expect(result.current.events).toStrictEqual(GRID_WEDNESDAYS);
  });

  it.each([
    ["ready", "ready", "ready"],
    ["loading", "ready", "loading"],
    ["ready", "loading", "loading"],
    ["unavailable", "ready", "unavailable"],
    ["ready", "unavailable", "unavailable"],
    ["unavailable", "loading", "unavailable"],
    ["loading", "unavailable", "unavailable"],
  ] as const)(
    "events %s and overrides %s: %s",
    (eventsStatus, overridesStatus, expected) => {
      const events = eventsFake(eventsSnap(eventsStatus, [SPIN]));
      const overrides = overridesFake(overridesSnap(overridesStatus));
      const { result } = renderHook(() =>
        useOccurrences(GRID_START, GRID_END, {
          events: events.store,
          overrides: overrides.store,
        }),
      );
      expect(result.current.status).toBe(expected);
    },
  );

  it("re-rendered with new but equal Date objects, returns the same events array and asks nothing", () => {
    const events = eventsFake(eventsSnap("ready", [SPIN]));
    const overrides = overridesFake(overridesSnap("ready"));
    const stores = { events: events.store, overrides: overrides.store };
    const { result, rerender } = renderHook(
      ({ start, end }: { start: Date; end: Date }) =>
        useOccurrences(start, end, stores),
      { initialProps: { start: at(10, 26), end: at(12, 7) } },
    );
    const first = result.current.events;
    rerender({ start: at(10, 26), end: at(12, 7) });
    rerender({ start: at(10, 26), end: at(12, 7) });
    expect(result.current.events).toBe(first);
    expect(events.fake.refresh).not.toHaveBeenCalled();
  });

  it("re-expands when the range moves", () => {
    const events = eventsFake(eventsSnap("ready", [SPIN]));
    const overrides = overridesFake(overridesSnap("ready"));
    const stores = { events: events.store, overrides: overrides.store };
    const { result, rerender } = renderHook(
      ({ start, end }: { start: Date; end: Date }) =>
        useOccurrences(start, end, stores),
      { initialProps: { start: at(11, 2), end: at(11, 9) } },
    );
    expect(dates(result.current.events)).toStrictEqual(["2026-11-04"]);
    rerender({ start: at(11, 9), end: at(11, 16) });
    expect(dates(result.current.events)).toStrictEqual(["2026-11-11"]);
  });

  it("re-renders when an override arrives: the cancelled occurrence goes, the others stay", () => {
    const events = eventsFake(eventsSnap("ready", [SPIN]));
    const overrides = overridesFake(overridesSnap("ready"));
    const { result } = renderHook(() =>
      useOccurrences(GRID_START, GRID_END, {
        events: events.store,
        overrides: overrides.store,
      }),
    );
    expect(result.current.events).toHaveLength(6);
    act(() =>
      overrides.fake.set(
        overridesSnap("ready", [cancel(1, SPIN.id, "2026-11-11")]),
      ),
    );
    expect(dates(result.current.events)).toStrictEqual([
      "2026-10-28",
      "2026-11-04",
      "2026-11-18",
      "2026-11-25",
      "2026-12-02",
    ]);
  });

  it("re-renders when the events change", () => {
    const events = eventsFake(eventsSnap("ready"));
    const overrides = overridesFake(overridesSnap("ready"));
    const { result } = renderHook(() =>
      useOccurrences(GRID_START, GRID_END, {
        events: events.store,
        overrides: overrides.store,
      }),
    );
    expect(result.current.events).toStrictEqual([]);
    act(() => events.fake.set(eventsSnap("ready", [SPIN])));
    expect(result.current.events).toStrictEqual(GRID_WEDNESDAYS);
  });
});

describe("useOccurrences's default stores (Block 4)", () => {
  const spies: { mockRestore(): void }[] = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  it("with no stores given, subscribes to the app's eventsStore and overridesStore", () => {
    // refresh is stubbed so nothing reaches the sync; subscribe still runs
    // the real store's, over the app's (fake-indexeddb) db.
    const eventsSubscribe = vi.spyOn(eventsStore, "subscribe");
    const overridesSubscribe = vi.spyOn(overridesStore, "subscribe");
    spies.push(
      eventsSubscribe,
      overridesSubscribe,
      vi.spyOn(eventsStore, "refresh").mockResolvedValue(undefined),
      vi.spyOn(overridesStore, "refresh").mockResolvedValue(undefined),
    );
    const { unmount } = renderHook(() => useOccurrences(GRID_START, GRID_END));
    expect(eventsSubscribe).toHaveBeenCalled();
    expect(overridesSubscribe).toHaveBeenCalled();
    unmount();
  });

  it("with only an events store given, still reads the app's overridesStore", () => {
    const overridesSubscribe = vi.spyOn(overridesStore, "subscribe");
    spies.push(
      overridesSubscribe,
      vi.spyOn(overridesStore, "refresh").mockResolvedValue(undefined),
    );
    const events = eventsFake(eventsSnap("ready", [SPIN]));
    const { unmount } = renderHook(() =>
      useOccurrences(GRID_START, GRID_END, { events: events.store }),
    );
    expect(overridesSubscribe).toHaveBeenCalled();
    unmount();
  });
});

// --- CAL-120 Contract, Block 5: an all-day series is on its dates ----------
//
// Owner decision 2: AC-6's "when the month is shown" is occurrencesIn over
// the REAL expander, then the month's own placement function (eventsOnDay)
// over the 42 cells of the month's real grid, built in the device zone set
// by inZone. Every series here was saved somewhere else: its stored instants
// are midnights of ANOTHER zone, so v1's reading (by those instants) puts
// each occurrence on two cells. Each test states that control and runs it
// against the same instrument first, so the one-cell assertion that follows
// is known to be able to see a two-cell placement.

const LA = "America/Los_Angeles";
const TOKYO = "Asia/Tokyo";
const HAVANA = "America/Havana";
const NEW_YORK = "America/New_York";

/** Set the process zone for `fn`, then restore the zone NAME (never delete
 *  TZ: deleting leaves the last zone cached - eventForm.test.ts's inZone). */
function inZone<T>(tz: string, fn: () => T): T {
  const before =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
    return fn();
  } finally {
    process.env.TZ = before;
  }
}

/** An all-day series, `startDate`..`endDate`, stored with `startsAt`/`endsAt`
 *  (ISO, UTC) in `tz`, which is both its startTz and its recurrence.tz. */
function allDaySeries(
  freq: "daily" | "weekly" | "yearly",
  startDate: string,
  endDate: string,
  stored: { startsAt: string; endsAt: string; tz: string },
  until: string | null = null,
): Event {
  return ev(1, new Date(stored.startsAt), new Date(stored.endsAt), {
    title: "Bins",
    allDay: true,
    recurrence: { freq, until, tz: stored.tz },
    startDate,
    endDate,
    startTz: stored.tz,
  });
}

/** For each of the 42 cells of monthGrid(year, month) in the CURRENT zone:
 *  its dayKey -> the occurrenceDates (or ids) eventsOnDay puts on it. */
function placement(
  events: Event[],
  year: number,
  month: number,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const cell of monthGrid(year, month)) {
    out[dayKey(cell.date)] = eventsOnDay(events, cell.date).map(
      (e) => e.occurrenceDate ?? e.id,
    );
  }
  return out;
}

/** The placement in which `covers[d]` lists the dates of occurrence `d`. */
function expectedPlacement(
  year: number,
  month: number,
  covers: Record<string, string[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const cell of monthGrid(year, month)) {
    const key = dayKey(cell.date);
    out[key] = Object.keys(covers).filter((d) => covers[d]?.includes(key));
  }
  return out;
}

/** "2026-11-04" -> its local midnight, and the local midnight after it. */
function localDay(date: string): [number, number] {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()];
}

// November 2026's grid, built in whatever zone is current when called.
const novStart = () => new Date(2026, 9, 26);
const novEnd = () => new Date(2026, 11, 7);

/** Saved in Los Angeles: 4 Nov 00:00 to 5 Nov 00:00 PST. */
const SAVED_LA = {
  startsAt: "2026-11-04T08:00:00.000Z",
  endsAt: "2026-11-05T08:00:00.000Z",
  tz: LA,
};
/** Saved in Tokyo: 4 Nov 00:00 to 5 Nov 00:00 JST. */
const SAVED_TOKYO = {
  startsAt: "2026-11-03T15:00:00.000Z",
  endsAt: "2026-11-04T15:00:00.000Z",
  tz: TOKYO,
};
const AC6_DATES = [
  "2026-11-04",
  "2026-11-11",
  "2026-11-18",
  "2026-11-25",
  "2026-12-02",
];

describe("CAL-120 AC-6: an all-day series is on its own date in the month, whatever zone the device moved to", () => {
  it.each([
    // [label, saved, device, control: the cells v1 (by stored instants) uses]
    [
      "a day after: saved in Los Angeles, shown in Tokyo",
      SAVED_LA,
      TOKYO,
      // 17:00 on 4 Nov to 17:00 on 5 Nov in Tokyo.
      ["2026-11-04", "2026-11-05"],
    ],
    [
      "a day before: saved in Tokyo, shown in Los Angeles",
      SAVED_TOKYO,
      LA,
      // 07:00 on 3 Nov to 07:00 on 4 Nov in Los Angeles.
      ["2026-11-03", "2026-11-04"],
    ],
    [
      "saved in Los Angeles, shown in Havana",
      SAVED_LA,
      HAVANA,
      // 03:00 on 4 Nov to 03:00 on 5 Nov in Havana (CST).
      ["2026-11-04", "2026-11-05"],
    ],
    [
      "saved in Tokyo, shown in Havana",
      SAVED_TOKYO,
      HAVANA,
      // 10:00 on 3 Nov to 10:00 on 4 Nov in Havana (CST).
      ["2026-11-03", "2026-11-04"],
    ],
  ] as const)(
    "%s: five weekly occurrences, 4 Nov to 2 Dec, each on exactly its own cell of November's grid, with its own startDate/endDate and the device's local midnights",
    (_label, saved, device, control) => {
      inZone(device, () => {
        const series = allDaySeries(
          "weekly",
          "2026-11-04",
          "2026-11-04",
          saved,
        );

        // Control (v1's reading, and what DV-2 puts back): placed by the
        // stored instants, occurrence 0 sits on two cells of this grid.
        const byInstants = placement([series], 2026, 11);
        expect(
          Object.keys(byInstants).filter((k) => byInstants[k]?.length),
        ).toStrictEqual([...control]);

        const events = occurrencesIn([series], [], novStart(), novEnd());
        expect(events.map((e) => e.occurrenceDate)).toStrictEqual(AC6_DATES);
        expect(placement(events, 2026, 11)).toStrictEqual(
          expectedPlacement(
            2026,
            11,
            Object.fromEntries(AC6_DATES.map((d) => [d, [d]])),
          ),
        );
        expect(events.map((e) => [e.startDate, e.endDate])).toStrictEqual(
          AC6_DATES.map((d) => [d, d]),
        );
        expect(
          events.map((e) => [e.startsAt.getTime(), e.endsAt.getTime()]),
        ).toStrictEqual(AC6_DATES.map(localDay));
        expect(events.every((e) => e.allDay)).toBe(true);
      });
    },
  );
});

describe("CAL-120 AC-3 on a Havana device: 8 March 2026 has no 00:00 there", () => {
  it.each([
    [
      "saved in Havana",
      {
        startsAt: "2026-03-06T05:00:00.000Z",
        endsAt: "2026-03-07T05:00:00.000Z",
        tz: HAVANA,
      },
      // v1 by instants: one cell, but the series' own dates on every Event.
      ["2026-03-06"],
    ],
    [
      "saved in Tokyo",
      {
        startsAt: "2026-03-05T15:00:00.000Z",
        endsAt: "2026-03-06T15:00:00.000Z",
        tz: TOKYO,
      },
      // 10:00 on 5 Mar to 10:00 on 6 Mar in Havana.
      ["2026-03-05", "2026-03-06"],
    ],
  ] as const)(
    "a daily all-day series dated 6 March, until 10 March, %s: five occurrences on one cell each of March's grid, 8 March from 05:00Z (01:00 local) to 9 March 04:00Z",
    (_label, saved, control) => {
      inZone(HAVANA, () => {
        const series = allDaySeries(
          "daily",
          "2026-03-06",
          "2026-03-06",
          saved,
          "2026-03-10",
        );
        const byInstants = placement([series], 2026, 3);
        expect(
          Object.keys(byInstants).filter((k) => byInstants[k]?.length),
        ).toStrictEqual([...control]);

        const dates = [
          "2026-03-06",
          "2026-03-07",
          "2026-03-08",
          "2026-03-09",
          "2026-03-10",
        ];
        const events = occurrencesIn(
          [series],
          [],
          new Date(2026, 1, 23),
          new Date(2026, 3, 6),
        );
        expect(events.map((e) => e.occurrenceDate)).toStrictEqual(dates);
        expect(placement(events, 2026, 3)).toStrictEqual(
          expectedPlacement(
            2026,
            3,
            Object.fromEntries(dates.map((d) => [d, [d]])),
          ),
        );
        expect(events.map((e) => [e.startDate, e.endDate])).toStrictEqual(
          dates.map((d) => [d, d]),
        );
        // Block 5's instants, read out: 7 March is 24 hours, 8 March 23.
        expect(
          events
            .slice(1, 3)
            .map((e) => [e.startsAt.toISOString(), e.endsAt.toISOString()]),
        ).toStrictEqual([
          ["2026-03-07T05:00:00.000Z", "2026-03-08T05:00:00.000Z"],
          ["2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"],
        ]);
      });
    },
  );
});

describe("CAL-120 Block 5: a dated series is asked for the device's days", () => {
  it.each([TOKYO, LA])(
    "on a %s device, a daily all-day series dated 20 October gives exactly the 42 days of November's grid, 26 Oct to 6 Dec",
    (device) => {
      inZone(device, () => {
        const series = allDaySeries("daily", "2026-10-20", "2026-10-20", {
          startsAt: "2026-10-20T07:00:00.000Z",
          endsAt: "2026-10-21T07:00:00.000Z",
          tz: LA,
        });
        const got = occurrencesIn([series], [], novStart(), novEnd()).map(
          (e) => e.occurrenceDate,
        );
        expect(got).toHaveLength(42);
        expect([got[0], got[41]]).toStrictEqual(["2026-10-26", "2026-12-06"]);
        expect(got).toStrictEqual(
          monthGrid(2026, 11).map((c) => dayKey(c.date)),
        );
      });
    },
  );
});

describe("CAL-120 AC-4: a three-day all-day weekly series covers three dates", () => {
  it("F6's series (30 Oct to 1 Nov, saved in New York) on a Tokyo device: the 6 November occurrence is on the cells of 6, 7 and 8 November and no other, and every occurrence covers three cells", () => {
    inZone(TOKYO, () => {
      const series = allDaySeries("weekly", "2026-10-30", "2026-11-01", {
        startsAt: "2026-10-30T04:00:00.000Z",
        endsAt: "2026-11-02T05:00:00.000Z",
        tz: NEW_YORK,
      });
      // Control: by its stored instants (13:00 on 30 Oct to 14:00 on 2 Nov
      // in Tokyo) occurrence 0 is on four cells.
      const byInstants = placement([series], 2026, 11);
      expect(
        Object.keys(byInstants).filter((k) => byInstants[k]?.length),
      ).toStrictEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);

      const events = occurrencesIn([series], [], novStart(), novEnd());
      const cells = placement(events, 2026, 11);
      const holding = (date: string) =>
        Object.keys(cells).filter((k) => cells[k]?.includes(date));
      expect(holding("2026-11-06")).toStrictEqual([
        "2026-11-06",
        "2026-11-07",
        "2026-11-08",
      ]);
      const sixth = events.find((e) => e.occurrenceDate === "2026-11-06");
      expect([sixth?.startDate, sixth?.endDate]).toStrictEqual([
        "2026-11-06",
        "2026-11-08",
      ]);
      expect(
        events.map((e) => [
          e.occurrenceDate,
          holding(e.occurrenceDate ?? "").length,
        ]),
      ).toStrictEqual([
        ["2026-10-30", 3],
        ["2026-11-06", 3],
        ["2026-11-13", 3],
        ["2026-11-20", 3],
        ["2026-11-27", 3],
        ["2026-12-04", 3],
      ]);
    });
  });
});

describe("CAL-120 Block 5: overrides of a dated series", () => {
  it("an override with dates (cached startDate/endDate) moves the 11 November occurrence onto the 12 November cell alone, with its own dates", () => {
    inZone(TOKYO, () => {
      const series = allDaySeries(
        "weekly",
        "2026-11-04",
        "2026-11-04",
        SAVED_LA,
      );
      const moved = override(1, "2026-11-11", {
        eventId: series.id,
        startDate: "2026-11-12",
        endDate: null,
      });
      const events = occurrencesIn([series], [moved], novStart(), novEnd());
      const cells = placement(events, 2026, 11);
      expect(
        Object.keys(cells).filter((k) => cells[k]?.includes("2026-11-11")),
      ).toStrictEqual(["2026-11-12"]);
      const e = events.find((x) => x.occurrenceDate === "2026-11-11");
      expect([e?.startDate, e?.endDate]).toStrictEqual([
        "2026-11-12",
        "2026-11-12",
      ]);
    });
  });

  it("an occurrence of a dated series moved by an override's instants (made timed) keeps those instants, and its Event's startDate and endDate are null", () => {
    const series = allDaySeries("weekly", "2026-11-04", "2026-11-04", SAVED_LA);
    const moved = override(1, "2026-11-11", {
      eventId: series.id,
      startsAt: at(11, 11, 9),
      endsAt: at(11, 11, 10),
      allDay: false,
    });
    const events = occurrencesIn([series], [moved], at(11, 9), at(11, 16));
    expect(events).toStrictEqual([
      {
        ...series,
        startsAt: at(11, 11, 9),
        endsAt: at(11, 11, 10),
        allDay: false,
        startDate: null,
        endDate: null,
        occurrenceDate: "2026-11-11",
      },
    ]);
  });
});

// --- CAL-120 R-1, R-2, R-3 (return to RED from GATES, diff review round 1) --

const CHICAGO = "America/Chicago";

/** Saved in Chicago: 4 Nov 00:00 to 5 Nov 00:00 CST. */
const SAVED_CHICAGO = {
  startsAt: "2026-11-04T06:00:00.000Z",
  endsAt: "2026-11-05T06:00:00.000Z",
  tz: CHICAGO,
};

/** The cells of `cells` holding the occurrence of `date`. */
const cellsOf = (cells: Record<string, string[]>, date: string) =>
  Object.keys(cells).filter((k) => cells[k]?.includes(date));

describe("CAL-120 R-1: a dated series moved by a local update shows on its new day", () => {
  it("a weekly all-day series dated 4 Nov, moved to 5 Nov by an instants-only enqueueUpdate on a Chicago device, is on the cells of 5, 12, 19, 26 Nov and 3 Dec - and not 4 Nov", async () => {
    const db = freshDb();
    try {
      const series = allDaySeries(
        "weekly",
        "2026-11-04",
        "2026-11-04",
        SAVED_CHICAGO,
      );
      await db.events.put(series);
      // What "All events" sends for a move to Thursday 5 Nov: the instants.
      await enqueueUpdate(db, "events", series.id, {
        startsAt: new Date("2026-11-05T06:00:00.000Z"),
        endsAt: new Date("2026-11-06T06:00:00.000Z"),
      });
      const cached = await db.events.get(series.id);
      expect(cached).toBeDefined();
      inZone(CHICAGO, () => {
        const events = occurrencesIn(
          cached ? [cached] : [],
          [],
          novStart(),
          novEnd(),
        );
        const moved = [
          "2026-11-05",
          "2026-11-12",
          "2026-11-19",
          "2026-11-26",
          "2026-12-03",
        ];
        expect(events.map((e) => e.occurrenceDate)).toStrictEqual(moved);
        const cells = placement(events, 2026, 11);
        expect(cells["2026-11-04"]).toStrictEqual([]);
        expect(cells).toStrictEqual(
          expectedPlacement(
            2026,
            11,
            Object.fromEntries(moved.map((d) => [d, [d]])),
          ),
        );
      });
    } finally {
      db.close();
    }
  });
});

describe("CAL-120 R-2: an end-only override of a dated occurrence starts on its own date west of UTC", () => {
  it.each([CHICAGO, LA])(
    "on a %s device, the 11 Nov occurrence whose override sets only endsAt (local midnight 14 Nov) is on the cells of 11, 12 and 13 Nov and not 10 Nov, from the device's local midnight of 11 Nov",
    (device) => {
      inZone(device, () => {
        const series = allDaySeries(
          "weekly",
          "2026-11-04",
          "2026-11-04",
          SAVED_CHICAGO,
        );
        // As the form writes it (patchOf sends the changed end only), and as
        // the server's trigger completes it: endDate from endsAt, no start.
        const extended = override(1, "2026-11-11", {
          eventId: series.id,
          endsAt: new Date(2026, 10, 14),
          startDate: null,
          endDate: "2026-11-13",
        });
        const events = occurrencesIn(
          [series],
          [extended],
          novStart(),
          novEnd(),
        );
        const cells = placement(events, 2026, 11);
        expect(cellsOf(cells, "2026-11-11")).toStrictEqual([
          "2026-11-11",
          "2026-11-12",
          "2026-11-13",
        ]);
        const e = events.find((x) => x.occurrenceDate === "2026-11-11");
        expect(e?.startsAt.getTime()).toBe(new Date(2026, 10, 11).getTime());
        expect(e?.endsAt.getTime()).toBe(new Date(2026, 10, 14).getTime());
        // The other occurrences are untouched: one cell each.
        for (const d of ["2026-11-04", "2026-11-18", "2026-11-25"]) {
          expect(cellsOf(cells, d)).toStrictEqual([d]);
        }
      });
    },
  );
});

describe("CAL-120 R-3: a timed series' occurrence made all-day with dates is placed by those dates", () => {
  it("a timed weekly series saved in Los Angeles, its 12 Nov occurrence overridden all-day dated 2026-11-12 (instants at Los Angeles midnights), on a Tokyo device: exactly one cell, 12 Nov, and the Event carries startDate/endDate 2026-11-12", () => {
    inZone(TOKYO, () => {
      // Thursday 5 Nov 2026, 09:00 to 10:00 in Los Angeles (PST).
      const series = ev(
        1,
        new Date("2026-11-05T17:00:00.000Z"),
        new Date("2026-11-05T18:00:00.000Z"),
        {
          title: "Standup",
          recurrence: { freq: "weekly", until: null, tz: LA },
          startDate: null,
          endDate: null,
          startTz: LA,
          endTz: LA,
        },
      );
      const allDay = override(1, "2026-11-12", {
        eventId: series.id,
        allDay: true,
        startsAt: new Date("2026-11-12T08:00:00.000Z"),
        endsAt: new Date("2026-11-13T08:00:00.000Z"),
        startDate: "2026-11-12",
        endDate: "2026-11-12",
        startTz: LA,
        endTz: LA,
      });
      // Control: by its instants the override is 17:00 12 Nov to 17:00 13 Nov
      // in Tokyo - two cells.
      const byInstants = placement(
        [
          {
            ...series,
            startsAt: allDay.startsAt as Date,
            endsAt: allDay.endsAt as Date,
            allDay: true,
          },
        ],
        2026,
        11,
      );
      expect(
        Object.keys(byInstants).filter((k) => byInstants[k]?.length),
      ).toStrictEqual(["2026-11-12", "2026-11-13"]);

      const events = occurrencesIn([series], [allDay], novStart(), novEnd());
      const cells = placement(events, 2026, 11);
      expect(cellsOf(cells, "2026-11-12")).toStrictEqual(["2026-11-12"]);
      const e = events.find((x) => x.occurrenceDate === "2026-11-12");
      expect([e?.startDate, e?.endDate]).toStrictEqual([
        "2026-11-12",
        "2026-11-12",
      ]);
      expect(e?.allDay).toBe(true);
    });
  });
});

// --- CAL-120 R-5 (return to RED from GATES, diff review round 2) -----------

describe("CAL-120 R-5: a start-only override of a dated occurrence ends at the device's midnight after its generated last date", () => {
  it("F6's three-day series (30 Oct to 1 Nov, saved in New York) on a Tokyo device, its 6 Nov occurrence overridden start-only (startsAt Chicago midnight 7 Nov, cached without dates): on the cells of 7 and 8 Nov only, ending at Tokyo's local midnight of 9 Nov", () => {
    inZone(TOKYO, () => {
      const series = allDaySeries("weekly", "2026-10-30", "2026-11-01", {
        startsAt: "2026-10-30T04:00:00.000Z",
        endsAt: "2026-11-02T05:00:00.000Z",
        tz: NEW_YORK,
      });
      // Local midnight 7 Nov in Chicago (CST, UTC-6): 15:00 on 7 Nov in
      // Tokyo. Cached before any pull brings the trigger's dates: none.
      const startsAt = new Date("2026-11-07T06:00:00.000Z");
      const moved = override(1, "2026-11-06", {
        eventId: series.id,
        startsAt,
        endsAt: null,
        startDate: null,
        endDate: null,
      });
      // Control: expand's own end for that occurrence is the UTC-midnight
      // placeholder of 9 Nov, 09:00 on 9 Nov in Tokyo - by it the chip also
      // covers 9 Nov.
      const byPlaceholder = placement(
        [
          {
            ...series,
            startsAt,
            endsAt: new Date("2026-11-09T00:00:00.000Z"),
            occurrenceDate: "2026-11-06",
          },
        ],
        2026,
        11,
      );
      expect(cellsOf(byPlaceholder, "2026-11-06")).toStrictEqual([
        "2026-11-07",
        "2026-11-08",
        "2026-11-09",
      ]);

      const events = occurrencesIn([series], [moved], novStart(), novEnd());
      const cells = placement(events, 2026, 11);
      expect(cellsOf(cells, "2026-11-06")).toStrictEqual([
        "2026-11-07",
        "2026-11-08",
      ]);
      const e = events.find((x) => x.occurrenceDate === "2026-11-06");
      expect(e?.startsAt.getTime()).toBe(startsAt.getTime());
      expect(e?.endsAt.getTime()).toBe(new Date(2026, 10, 9).getTime());
      expect([e?.startDate, e?.endDate]).toStrictEqual([null, null]);
      // The other occurrences are untouched: three cells each.
      expect(cellsOf(cells, "2026-11-13")).toStrictEqual([
        "2026-11-13",
        "2026-11-14",
        "2026-11-15",
      ]);
    });
  });
});

// --- CAL-121 Contract, Block 2: a dated all-day event that does not repeat --
//
// AC-3 (SETTLED, Block 2's table) is tested as CAL-120's AC-6 was (owner
// decision 2 there): pure functions, no rendering. occurrencesIn over the
// STORED rows, asked for each view's own range, then the view's own
// placement function in the device zone set by inZone:
//   month - eventsOnDay over the 42 cells of monthGrid(2026, 12);
//   week  - clipToDay(e, day) !== null over daysFrom(weekStart(3 Dec), 7),
//           Monday 30 November to Sunday 6 December (TimeGrid's own filter);
//   day   - the same over the single day, for 2, 3 and 4 December.
// "On 3 December" means on that cell or day AND ON NO OTHER. Every case runs
// the v1 reading first (the same instruments over the stored rows, no
// occurrencesIn) and asserts Block 2's last column, so the assertion that
// follows is known to be able to see a two-day placement. Measured outside
// the framework too (story, Handoff: the control table).

const LONDON = "Europe/London";

/** Block 2's rows. Row A and C as this story's form saves them in Los
 *  Angeles (UTC midnights); row B as v1 saved it there (LA midnights). */
const ROW_A = ev(
  21,
  new Date("2026-12-03T00:00:00.000Z"),
  new Date("2026-12-04T00:00:00.000Z"),
  {
    title: "Row A",
    allDay: true,
    startDate: "2026-12-03",
    endDate: "2026-12-03",
    startTz: LA,
    endTz: LA,
  },
);
const ROW_B = ev(
  22,
  new Date("2026-12-03T08:00:00.000Z"),
  new Date("2026-12-04T08:00:00.000Z"),
  {
    title: "Row B",
    allDay: true,
    startDate: "2026-12-03",
    endDate: "2026-12-03",
    startTz: LA,
    endTz: LA,
  },
);
const ROW_C = ev(
  23,
  new Date("2026-12-03T00:00:00.000Z"),
  new Date("2026-12-06T00:00:00.000Z"),
  {
    title: "Row C",
    allDay: true,
    startDate: "2026-12-03",
    endDate: "2026-12-05",
    startTz: LA,
    endTz: LA,
  },
);

/** The local midnight after `day`. */
const dayAfter = (day: Date) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);

/** December 2026's month grid, built in the CURRENT zone. */
const decCells = () => monthGrid(2026, 12).map((c) => c.date);
/** The week holding 3 December 2026, built in the CURRENT zone. */
const decWeek = () => daysFrom(weekStart(new Date(2026, 11, 3)), 7);
/** The three day views, built in the CURRENT zone. */
const decDays = () => [2, 3, 4].map((d) => new Date(2026, 11, d));

type View = "month" | "week" | "day";

/** The days (dayKey) of `view` on which `events` holds event `id`. With
 *  `place`, each view first asks occurrencesIn for its own range (each day
 *  view for its own day); without, it reads `events` as given (v1). */
function shownOn(
  view: View,
  events: Event[],
  id: string,
  place: boolean,
): string[] {
  const read = (from: Date, to: Date) =>
    (place ? occurrencesIn(events, [], from, to) : events).filter(
      (e) => e.id === id,
    );
  if (view === "month") {
    const cells = decCells();
    const got = read(cells[0] as Date, dayAfter(cells[41] as Date));
    return cells.filter((day) => eventsOnDay(got, day).length > 0).map(dayKey);
  }
  const days = view === "week" ? decWeek() : decDays();
  const covering = (day: Date, got: Event[]) =>
    got.some((e) => e.allDay && clipToDay(e, day) !== null);
  if (view === "week") {
    const got = read(days[0] as Date, dayAfter(days[6] as Date));
    return days.filter((day) => covering(day, got)).map(dayKey);
  }
  return days
    .filter((day) => covering(day, read(day, dayAfter(day))))
    .map(dayKey);
}

const D3 = ["2026-12-03"];
const D3_4 = ["2026-12-03", "2026-12-04"];
const D2_3 = ["2026-12-02", "2026-12-03"];

describe("CAL-121 AC-3: an all-day event dated 3 December is on 3 December in the month, the week and the day, on a device in Tokyo, London or Los Angeles (Block 2)", () => {
  type Days = { month: string[]; week: string[]; day: string[] };
  // [row, device, Event, the v1 reading (Block 2's last column), placed]
  const CASES: Array<[string, string, Event, Days, Days]> = [];
  const add = (
    label: string,
    row: Event,
    device: string,
    v1: Days,
    placedOn: Days,
  ) => {
    CASES.push([label, device, row, v1, placedOn]);
  };
  const only3 = { month: D3, week: D3, day: D3 };
  // Row A, saved by this story's form in Los Angeles (UTC midnights).
  add("row A", ROW_A, TOKYO, { month: D3_4, week: D3_4, day: D3_4 }, only3);
  // London is on UTC in December: row A's UTC midnights ARE its local
  // midnights there, so row A cannot fail in London. It is kept so a
  // placement that breaks London is still seen.
  add("row A", ROW_A, LONDON, only3, only3);
  add("row A", ROW_A, LA, { month: D2_3, week: D2_3, day: D2_3 }, only3);
  // Row B, saved by v1 in Los Angeles (LA midnights): the epic's done-when.
  add("row B", ROW_B, TOKYO, { month: D3_4, week: D3_4, day: D3_4 }, only3);
  add("row B", ROW_B, LONDON, { month: D3_4, week: D3_4, day: D3_4 }, only3);
  add("row B", ROW_B, LA, only3, only3);
  // Row C, three days (3 to 5 December), saved by this story's form.
  const C_ON = {
    month: ["2026-12-03", "2026-12-04", "2026-12-05"],
    week: ["2026-12-03", "2026-12-04", "2026-12-05"],
    day: ["2026-12-03", "2026-12-04"],
  };
  add(
    "row C",
    ROW_C,
    TOKYO,
    {
      month: ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"],
      week: ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"],
      day: ["2026-12-03", "2026-12-04"],
    },
    C_ON,
  );
  add("row C", ROW_C, LONDON, C_ON, C_ON);
  add(
    "row C",
    ROW_C,
    LA,
    {
      month: ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"],
      week: ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"],
      day: ["2026-12-02", "2026-12-03", "2026-12-04"],
    },
    C_ON,
  );

  it.each(CASES)(
    "%s on a %s device: on exactly its own dates in the month, the week and the day",
    (_label, device, row, v1, expected) => {
      inZone(device, () => {
        const read = (place: boolean): Days => ({
          month: shownOn("month", [row], row.id, place),
          week: shownOn("week", [row], row.id, place),
          day: shownOn("day", [row], row.id, place),
        });
        // Control: the v1 reading, the same instruments, no placement.
        expect(read(false)).toStrictEqual(v1);
        expect(read(true)).toStrictEqual(expected);
      });
    },
  );

  it("all three rows together in Tokyo: each on its own dates in the month, and the dates and other fields carried unchanged", () => {
    inZone(TOKYO, () => {
      const cells = decCells();
      const got = occurrencesIn(
        [ROW_A, ROW_B, ROW_C],
        [],
        cells[0] as Date,
        dayAfter(cells[41] as Date),
      );
      expect(placement(got, 2026, 12)).toStrictEqual(
        expectedPlacement(2026, 12, {
          [ROW_A.id]: D3,
          [ROW_B.id]: D3,
          [ROW_C.id]: ["2026-12-03", "2026-12-04", "2026-12-05"],
        }),
      );
      // Block 2's "Placed in Tokyo" column, read out.
      const a = got.find((e) => e.id === ROW_A.id);
      const c = got.find((e) => e.id === ROW_C.id);
      expect([
        a?.startsAt.toISOString(),
        a?.endsAt.toISOString(),
      ]).toStrictEqual([
        "2026-12-02T15:00:00.000Z",
        "2026-12-03T15:00:00.000Z",
      ]);
      expect([
        c?.startsAt.toISOString(),
        c?.endsAt.toISOString(),
      ]).toStrictEqual([
        "2026-12-02T15:00:00.000Z",
        "2026-12-05T15:00:00.000Z",
      ]);
      expect(a).toStrictEqual({
        ...ROW_A,
        startsAt: new Date("2026-12-02T15:00:00.000Z"),
        endsAt: new Date("2026-12-03T15:00:00.000Z"),
      });
    });
  });
});

describe("CAL-121 Block 2: placement happens before the range filter", () => {
  it("in Tokyo, a day query for 4 December (4 Dec 00:00 to 5 Dec 00:00 local) returns neither row A nor row B", () => {
    inZone(TOKYO, () => {
      // Control: by their stored instants both overlap Tokyo's 4 December.
      const from = new Date(2026, 11, 4);
      const to = new Date(2026, 11, 5);
      const overlaps = (e: Event) =>
        e.startsAt.getTime() < to.getTime() &&
        e.endsAt.getTime() > from.getTime();
      expect([ROW_A, ROW_B].filter(overlaps).map((e) => e.id)).toStrictEqual([
        ROW_A.id,
        ROW_B.id,
      ]);
      expect(
        occurrencesIn([ROW_A, ROW_B], [], from, to).map((e) => e.id),
      ).toStrictEqual([]);
    });
  });

  it("in Los Angeles, a day query for 2 December returns neither row A nor row C", () => {
    inZone(LA, () => {
      const from = new Date(2026, 11, 2);
      const to = new Date(2026, 11, 3);
      expect(
        occurrencesIn([ROW_A, ROW_C], [], from, to).map((e) => e.id),
      ).toStrictEqual([]);
    });
  });
});

describe("CAL-121 Block 2: a dated all-day series in the week and the day (handed over by CAL-120; passes on arrival, DV-3 earns it)", () => {
  /** A weekly all-day series dated 3 December, as this story's form saves
   *  it in Los Angeles (UTC midnights). */
  const series = () =>
    allDaySeries("weekly", "2026-12-03", "2026-12-03", {
      startsAt: "2026-12-03T00:00:00.000Z",
      endsAt: "2026-12-04T00:00:00.000Z",
      tz: LA,
    });

  it.each([
    [TOKYO, D3_4],
    [LA, D2_3],
  ] as const)(
    "on a %s device the 3 December occurrence is on 3 December alone in the week and in the day",
    (device, v1) => {
      inZone(device, () => {
        const s = series();
        // Control: the series' stored instants read as v1 would read them.
        expect(shownOn("week", [s], s.id, false)).toStrictEqual([...v1]);
        expect(shownOn("week", [s], s.id, true)).toStrictEqual(D3);
        expect(shownOn("day", [s], s.id, true)).toStrictEqual(D3);
      });
    },
  );
});

describe("CAL-121 Block 2: placed(event)", () => {
  it.each([TOKYO, LA])(
    "on a %s device, a dated all-day event gets the device's midnights of its dates; every other field is kept and the input is not mutated",
    (device) => {
      inZone(device, () => {
        const before = structuredClone(ROW_C);
        const got = placed(ROW_C);
        expect(got).not.toBe(ROW_C);
        expect(got).toStrictEqual({
          ...ROW_C,
          startsAt: new Date(2026, 11, 3),
          endsAt: new Date(2026, 11, 6),
        });
        expect(ROW_C).toStrictEqual(before);
      });
    },
  );

  it("keeps sync, occurrenceDate, zones and dates", () => {
    inZone(TOKYO, () => {
      const row: Event = {
        ...ROW_A,
        occurrenceDate: "2026-12-03",
        sync: "saving",
      };
      expect(placed(row)).toStrictEqual({
        ...row,
        startsAt: new Date(2026, 11, 3),
        endsAt: new Date(2026, 11, 4),
      });
    });
  });

  it("8 March 2026 has no 00:00 in Havana: placed on the instant the grid's cell has (new Date(2026, 2, 8))", () => {
    inZone(HAVANA, () => {
      const row = ev(
        24,
        new Date("2026-03-08T00:00:00.000Z"),
        new Date("2026-03-09T00:00:00.000Z"),
        { allDay: true, startDate: "2026-03-08", endDate: "2026-03-08" },
      );
      const got = placed(row);
      const cell = monthGrid(2026, 3).find(
        (c) => dayKey(c.date) === "2026-03-08",
      );
      expect(got.startsAt.getTime()).toBe(cell?.date.getTime());
      expect(got.startsAt.toISOString()).toBe("2026-03-08T05:00:00.000Z");
      expect(got.endsAt.toISOString()).toBe("2026-03-09T04:00:00.000Z");
    });
  });

  it.each([TOKYO, LA])(
    "on a %s device, a timed event and an all-day event with startDate null are returned as the identical object, instants untouched",
    (device) => {
      inZone(device, () => {
        const timedRow = ev(25, at(12, 3, 9), at(12, 3, 10), {
          startDate: "2026-12-03",
          endDate: "2026-12-03",
          startTz: LA,
          endTz: LA,
        });
        const undated = ev(
          26,
          new Date("2026-12-03T00:00:00.000Z"),
          new Date("2026-12-04T00:00:00.000Z"),
          { allDay: true, startDate: null, endDate: "2026-12-03" },
        );
        const noKeys = ev(
          27,
          new Date("2026-12-03T00:00:00.000Z"),
          new Date("2026-12-04T00:00:00.000Z"),
          { allDay: true },
        );
        expect(placed(timedRow)).toBe(timedRow);
        expect(placed(undated)).toBe(undated);
        expect(placed(noKeys)).toBe(noKeys);
        expect(timedRow.startsAt).toStrictEqual(at(12, 3, 9));
        // And through occurrencesIn: a timed event comes out as itself, its
        // instants untouched (CAL-124 AC-4 depends on it).
        const got = occurrencesIn(
          [timedRow],
          [],
          new Date(2026, 11, 1),
          new Date(2026, 11, 6),
        );
        expect(got).toHaveLength(1);
        expect(got[0]).toBe(timedRow);
      });
    },
  );
});

// CAL-130 Contract Block 2, the client read path (AC-1's other half): a round
// trip proves the mapping self-consistent, not that the calendar reads what was
// stored. Timed, UTC, from Monday 2 November 2026 10:00Z; the dates are Block
// 7's, read out. A rule narrowed to v1's keys gives nine Mondays instead.

describe("CAL-130: the calendar shows a stored v2 rule as stored", () => {
  const RANGE_START = new Date("2026-11-01T00:00:00.000Z");
  const RANGE_END = new Date("2027-01-01T00:00:00.000Z");
  const row = (recurrence: Record<string, unknown>) => ({
    ...eventRowNulls,
    starts_at: "2026-11-02T10:00:00+00:00",
    ends_at: "2026-11-02T11:00:00+00:00",
    recurrence: recurrence as typeof eventRowNulls.recurrence,
  });

  it("every 2 weeks on Monday and Thursday, 4 times: exactly 2, 5, 16 and 19 November", () => {
    const event = toEvent(
      row({
        freq: "weekly",
        interval: 2,
        byWeekday: [1, 4],
        count: 4,
        until: null,
        tz: "UTC",
      }),
    );
    const got = occurrencesIn([event], [], RANGE_START, RANGE_END);
    expect(got.map((o) => o.occurrenceDate)).toStrictEqual([
      "2026-11-02",
      "2026-11-05",
      "2026-11-16",
      "2026-11-19",
    ]);
  });

  it("a rule with an interval of 0 shows the event once, not as a series, and does not throw", () => {
    const event = toEvent(
      row({ freq: "weekly", interval: 0, until: null, tz: "UTC" }),
    );
    const got = occurrencesIn([event], [], RANGE_START, RANGE_END);
    expect(got).toHaveLength(1);
    expect(got[0]?.occurrenceDate).toBeUndefined();
    expect(got[0]?.startsAt).toStrictEqual(
      new Date("2026-11-02T10:00:00.000Z"),
    );
  });
});

// CAL-139 Contract, Block 6, third piece (AC-6 read back, PO decision 1): an
// occurrence whose override has `details` that is not null and not absent
// carries the override's `details`, whole, in place of the series'; any other
// occurrence carries the series'. Read from the cached EventOverride; the
// shared Override and Occurrence types are not widened. MECHANICAL: whole
// occurrences pinned with toStrictEqual, written out by hand.

describe("CAL-139 occurrencesIn: one occurrence's From (AC-6, Block 6)", () => {
  /** Spin as a flight series: details { from: SFO } on the series row. */
  const FLIGHT_SPIN: Event = { ...SPIN, details: { from: "SFO" } };
  const onDate = (date: string, extra: Partial<EventOverride>) =>
    override(7, date, { eventId: SPIN.id, ...extra });
  const occ = (month: number, date: number, extra: Partial<Event> = {}) =>
    spinOn(month, date, { details: { from: "SFO" }, ...extra });

  it("an override with details { from: OAK } on 18 November: that date carries OAK, its neighbours the series' SFO", () => {
    expect(
      occurrencesIn(
        [FLIGHT_SPIN],
        [onDate("2026-11-18", { details: { from: "OAK" } })],
        at(11, 9),
        at(11, 30),
      ),
    ).toStrictEqual([
      occ(11, 11),
      occ(11, 18, { details: { from: "OAK" } }),
      occ(11, 25),
    ]);
  });

  it("the override's details replace the series' whole, not key by key", () => {
    const series: Event = { ...SPIN, details: { from: "SFO", gate: "B4" } };
    const [only] = occurrencesIn(
      [series],
      [onDate("2026-11-18", { details: { from: "OAK" } })],
      at(11, 16),
      at(11, 23),
    );
    expect(only?.details).toStrictEqual({ from: "OAK" });
  });

  it("an override with details {} (a cleared From) gives an occurrence with details {}", () => {
    const [only] = occurrencesIn(
      [FLIGHT_SPIN],
      [onDate("2026-11-18", { details: {} })],
      at(11, 16),
      at(11, 23),
    );
    expect(only).toStrictEqual(occ(11, 18, { details: {} }));
  });

  it.each([
    ["null", { details: null }],
    ["absent", {}],
  ])(
    "an override whose details is %s keeps the series' details",
    (_name, extra) => {
      const [only] = occurrencesIn(
        [FLIGHT_SPIN],
        [onDate("2026-11-18", { title: "Spin (late)", ...extra })],
        at(11, 16),
        at(11, 23),
      );
      expect(only).toStrictEqual(occ(11, 18, { title: "Spin (late)" }));
    },
  );

  it("an override that carries only details changes nothing else on its occurrence", () => {
    const [only] = occurrencesIn(
      [FLIGHT_SPIN],
      [onDate("2026-11-18", { details: { from: "OAK" } })],
      at(11, 16),
      at(11, 23),
    );
    expect(only).toStrictEqual({
      ...FLIGHT_SPIN,
      startsAt: at(11, 18, 9),
      endsAt: at(11, 18, 10),
      occurrenceDate: "2026-11-18",
      details: { from: "OAK" },
    });
  });

  it("a series with no details and an override with details: the override's appear on that date only", () => {
    const result = occurrencesIn(
      [SPIN],
      [onDate("2026-11-18", { details: { from: "OAK" } })],
      at(11, 9),
      at(11, 23),
    );
    expect(result).toStrictEqual([
      spinOn(11, 11),
      spinOn(11, 18, { details: { from: "OAK" } }),
    ]);
  });
});
