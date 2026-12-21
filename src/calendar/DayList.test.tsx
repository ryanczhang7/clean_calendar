import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Event, Kind } from "../data/rows";
import type { KindsSnapshot } from "../sync/kindsStore";
import { occurrencesIn } from "../sync/useOccurrences";
import { installMatchMedia } from "../test/media";
import { DayList } from "./DayList";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-011 AC-7, Contract Block 8 (layout.md "Phone specifics", voice.md
// "Empty day list"). The unit alone over a hand-built KindsSnapshot.
// MECHANICAL: the section's name "Events on {EEE d MMM}", one <li> per event
// of eventsOnDay (occupancy + cell order, as the month cell), each holding the
// chip button; or "No events on {EEE d MMM}" and an "Add" button. The 56px
// row height is CSS, which jsdom does not compute: the <li> count and the chip
// names are what is pinned here.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

function kind(n: number, name: string, extra: Partial<Kind> = {}): Kind {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name,
    colorLight: "#2E7D32",
    colorDark: "#9BD69B",
    sortOrder: n,
    isDefault: true,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

const GYM = kind(1, "Gym");
const MOVIES = kind(2, "Movies");
const GARDENING = kind(3, "Gardening", { deletedAt: STAMP });

function snapshot(live: Kind[], others: Kind[] = []): KindsSnapshot {
  const index = new Map([...live, ...others].map((k) => [k.id, k]));
  return { status: "ready", kinds: live, byId: (id) => index.get(id) };
}

const KINDS = snapshot([GYM, MOVIES], [GARDENING]);

let serial = 0;

function event(
  title: string,
  k: Kind,
  startsAt: Date,
  endsAt: Date,
  allDay = false,
): Event {
  serial += 1;
  return {
    id: `10000000-0000-4000-8000-${String(serial).padStart(12, "0")}`,
    title,
    kindId: k.id,
    startsAt,
    endsAt,
    allDay,
    location: null,
    notes: null,
    recurrence: null,
    origin: "manual",
    captureJobId: null,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** Local time on a day of October 2026. */
const oct = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 9, date, hour, minute);

const THU_15 = oct(15);

let media: ReturnType<typeof installMatchMedia> | null = null;

afterEach(() => {
  media?.restore();
  media = null;
});

function renderList(date: Date, events: Event[], onAdd?: () => void) {
  media = installMatchMedia({ width: 375, colorScheme: "light" });
  const user = userEvent.setup();
  render(
    <DayList
      date={date}
      events={events}
      kinds={KINDS}
      {...(onAdd === undefined ? {} : { onAdd })}
    />,
  );
  return { user };
}

describe("a day with events (AC-7, Block 8)", () => {
  const EVENTS = [
    event("Film", MOVIES, oct(15, 20, 0), oct(15, 22, 0)),
    event("Swim", GYM, oct(15, 7, 0), oct(15, 8, 0)),
    event("Trip", GYM, oct(14), oct(17), true),
    event("Yesterday", GYM, oct(14, 9, 0), oct(14, 10, 0)),
    event("Tomorrow", GYM, oct(16, 0, 0), oct(16, 1, 0)),
    event("Weeding", GARDENING, oct(15, 12, 0), oct(15, 13, 0)),
  ];

  it('is a section named "Events on Thu 15 Oct"', () => {
    renderList(THU_15, EVENTS);
    expect(
      screen.getByRole("region", { name: "Events on Thu 15 Oct" }),
    ).toBeInTheDocument();
  });

  it("lists that day's events only, one <li> each, in cell order: all-day first, then by start", () => {
    renderList(THU_15, EVENTS);
    const region = screen.getByRole("region", { name: "Events on Thu 15 Oct" });
    const list = within(region).getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(
      items.map((li) =>
        within(li)
          .getAllByRole("button")
          .map((b) => b.getAttribute("aria-label")),
      ),
    ).toStrictEqual([
      ["Trip, Gym, all day"],
      ["Swim, Gym, 07:00 to 08:00"],
      ["Weeding, 12:00 to 13:00, kind removed"],
      ["Film, Movies, 20:00 to 22:00"],
    ]);
  });

  it("the chips are reachable: no chip carries a tabindex", () => {
    renderList(THU_15, EVENTS);
    const buttons = within(screen.getByRole("list")).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    for (const b of buttons) expect(b).not.toHaveAttribute("tabindex");
  });

  it("shows no empty line and no Add button", () => {
    renderList(THU_15, EVENTS, vi.fn());
    expect(screen.queryByText(/^No events on /)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("an event ending exactly at midnight is not listed on the next day", () => {
    renderList(oct(16), [event("Late", GYM, oct(15, 22, 0), oct(16, 0, 0))]);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText("No events on Fri 16 Oct")).toBeInTheDocument();
  });
});

describe("a day without events (AC-7, Block 8, voice.md)", () => {
  it('reads "No events on Thu 15 Oct" in a paragraph, with an "Add" button and no list', () => {
    renderList(THU_15, [], vi.fn());
    const region = screen.getByRole("region", { name: "Events on Thu 15 Oct" });
    const line = within(region).getByText("No events on Thu 15 Oct");
    expect(line.tagName).toBe("P");
    const add = within(region).getByRole("button", { name: "Add" });
    expect(add).toHaveAttribute("type", "button");
    expect(within(region).queryByRole("list")).toBeNull();
  });

  it("events on other days only still read as an empty day", () => {
    renderList(THU_15, [event("Swim", GYM, oct(14, 7, 0), oct(14, 8, 0))]);
    expect(screen.getByText("No events on Thu 15 Oct")).toBeInTheDocument();
  });

  it("Add calls onAdd once", async () => {
    const onAdd = vi.fn();
    const { user } = renderList(THU_15, [], onAdd);
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("Add with no onAdd is still shown, and pressing it does nothing and does not throw", async () => {
    const { user } = renderList(THU_15, []);
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("No events on Thu 15 Oct")).toBeInTheDocument();
  });

  it.each([
    ["Mon 2 Nov", new Date(2026, 10, 2)],
    ["Wed 14 Oct", new Date(2026, 9, 14)],
    ["Fri 1 Jan", new Date(2027, 0, 1)],
  ])("names the day by its EEE d MMM: %j", (label, date) => {
    renderList(date, []);
    expect(
      screen.getByRole("region", { name: `Events on ${label}` }),
    ).toBeInTheDocument();
    expect(screen.getByText(`No events on ${label}`)).toBeInTheDocument();
  });
});

// CAL-012 Contract, Block 6 (AC-5): an optional onOpenEvent for the list's
// chips - the phone's path to the edit sheet.
describe("opening an event from the list (CAL-012 Block 6)", () => {
  it("a chip click calls onOpenEvent(event, that chip) once", async () => {
    media = installMatchMedia({ width: 375, colorScheme: "light" });
    const user = userEvent.setup();
    const swim = event("Swim", GYM, oct(15, 7, 0), oct(15, 8, 0));
    const film = event("Film", MOVIES, oct(15, 20, 0), oct(15, 22, 0));
    const onOpenEvent = vi.fn<(event: Event, chip: HTMLElement) => void>();
    render(
      <DayList
        date={THU_15}
        events={[swim, film]}
        kinds={KINDS}
        onOpenEvent={onOpenEvent}
      />,
    );
    const chip = screen.getByRole("button", {
      name: "Film, Movies, 20:00 to 22:00",
    });
    await user.click(chip);
    expect(onOpenEvent).toHaveBeenCalledTimes(1);
    expect(onOpenEvent).toHaveBeenCalledWith(film, chip);
  });

  it("Enter on a focused chip opens it too", async () => {
    media = installMatchMedia({ width: 375, colorScheme: "light" });
    const user = userEvent.setup();
    const swim = event("Swim", GYM, oct(15, 7, 0), oct(15, 8, 0));
    const onOpenEvent = vi.fn<(event: Event, chip: HTMLElement) => void>();
    render(
      <DayList
        date={THU_15}
        events={[swim]}
        kinds={KINDS}
        onOpenEvent={onOpenEvent}
      />,
    );
    const chip = screen.getByRole("button", {
      name: "Swim, Gym, 07:00 to 08:00",
    });
    chip.focus();
    await user.keyboard("{Enter}");
    expect(onOpenEvent).toHaveBeenCalledWith(swim, chip);
  });
});

// CAL-124 Contract, Block 4 (AC-2, AC-3), and Block 5 for the day an event
// is listed under (AC-4). MECHANICAL: the zone line is drawn by the ROW, as a
// `span[data-zone-time="true"][aria-hidden="true"]` sibling right after the
// chip's button in the same <li>; with nothing to show the <li> holds the
// button alone, as v1. SETTLED: the strings are Block 1's and Block 2's,
// read out. The list reads the device zone, so each case puts the process in
// a zone with process.env.TZ (EventForm.test.tsx's onDevice) and builds its
// local dates AFTER that; the afterEach restores the zone in force before.
describe("CAL-124 the day list's zone line (AC-2, AC-3, AC-4)", () => {
  const LA_TZ = "America/Los_Angeles";
  const ZONE_BEFORE =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** Put the process (the device) in `tz` and assert it took. */
  function onDevice(tz: string): void {
    process.env.TZ = tz;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
  }

  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  });

  const zoned = (
    title: string,
    start: string,
    end: string,
    startTz: string | null,
  ): Event => ({
    ...event(title, MOVIES, new Date(start), new Date(end)),
    startTz,
  });

  /** The <li> whose chip is named `name`. */
  function rowOf(name: string): HTMLElement {
    const button = screen.getByRole("button", { name });
    const li = button.closest("li");
    expect(li, `no <li> holds "${name}"`).not.toBeNull();
    return li as HTMLElement;
  }

  const zoneLines = () =>
    document.querySelectorAll<HTMLElement>("[data-zone-time]");

  it('shows "19:05 Tokyo time" beside the Tokyo dinner: a sibling right after its button, aria-hidden, and the button is named with it (AC-1, AC-2)', () => {
    onDevice(LA_TZ);
    renderList(new Date(2026, 9, 13), [
      zoned(
        "Dinner in Ginza",
        "2026-10-13T10:05:00Z",
        "2026-10-13T12:05:00Z",
        "Asia/Tokyo",
      ),
    ]);
    const name = "Dinner in Ginza, Movies, 03:05 to 05:05, 19:05 Tokyo time";
    const li = rowOf(name);
    const button = screen.getByRole("button", { name });
    expect([...li.children]).toHaveLength(2);
    expect(li.firstElementChild).toBe(button);
    const line = button.nextElementSibling as HTMLElement | null;
    expect(line).not.toBeNull();
    expect(line?.tagName).toBe("SPAN");
    expect(line).toHaveAttribute("data-zone-time", "true");
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line?.textContent).toBe("19:05 Tokyo time");
    expect(button.querySelector("[data-zone-time]")).toBeNull();
    expect(zoneLines()).toHaveLength(1);
  });

  it("only the foreign event's row has the line: a Vancouver event and one with no zone are their v1 rows, the button alone (AC-3)", () => {
    onDevice(LA_TZ);
    renderList(new Date(2026, 9, 13), [
      zoned(
        "Dinner in Ginza",
        "2026-10-13T10:05:00Z",
        "2026-10-13T12:05:00Z",
        "Asia/Tokyo",
      ),
      zoned(
        "Ferry",
        "2026-10-13T16:00:00Z",
        "2026-10-13T17:00:00Z",
        "America/Vancouver",
      ),
      zoned("Film", "2026-10-14T03:00:00Z", "2026-10-14T05:00:00Z", null),
    ]);
    for (const name of [
      "Ferry, Movies, 09:00 to 10:00",
      "Film, Movies, 20:00 to 22:00",
    ]) {
      const li = rowOf(name);
      expect([...li.children], name).toHaveLength(1);
      expect(li.querySelector("[data-zone-time]"), name).toBeNull();
    }
    expect([...zoneLines()].map((l) => l.textContent)).toStrictEqual([
      "19:05 Tokyo time",
    ]);
  });

  it.each([
    ["January (both GMT+0): no line", 0, null],
    ["July (London GMT+1): '12:00 Reykjavik time'", 6, "12:00 Reykjavik time"],
  ] as const)(
    "a Reykjavik event on a London device, %s (AC-3)",
    (_c, month, line) => {
      onDevice("Europe/London");
      const mm = String(month + 1).padStart(2, "0");
      renderList(new Date(2026, month, 15), [
        zoned(
          "Lunch",
          `2026-${mm}-15T12:00:00Z`,
          `2026-${mm}-15T13:00:00Z`,
          "Atlantic/Reykjavik",
        ),
      ]);
      expect([...zoneLines()].map((l) => l.textContent)).toStrictEqual(
        line === null ? [] : [line],
      );
    },
  );

  it("lists an event under the device's date, not its zone's: 09:00 Tue 13 in Los Angeles is 01:00 Wed 14 in Tokyo (AC-4)", () => {
    onDevice(LA_TZ);
    const breakfast = zoned(
      "Breakfast",
      "2026-10-13T16:00:00Z",
      "2026-10-13T17:00:00Z",
      "Asia/Tokyo",
    );
    renderList(new Date(2026, 9, 13), [breakfast]);
    expect(
      screen.getByRole("button", {
        name: "Breakfast, Movies, 09:00 to 10:00, 01:00 Tokyo time",
      }),
    ).toBeInTheDocument();
    cleanup();
    renderList(new Date(2026, 9, 14), [breakfast]);
    expect(screen.getByText("No events on Wed 14 Oct")).toBeInTheDocument();
  });
});

// CAL-134 AC-1 (Contract Blocks 0, 5 and 7): a day-list row is an <li>
// holding one chip button, and the row has no name of its own, so the row's
// accessible name is that button's. MECHANICAL, SETTLED: the whole name by
// equality, read out of Block 3's table - a weekly series from Tuesday
// 13 October, drawn by the real expander on Tuesday 20 October.
describe("CAL-134 a repeating event's row says how it repeats (AC-1)", () => {
  it('the 20 October occurrence of a weekly series from Tuesday 13 October is one row, whose one button is named "Dentist, Gym, 09:00 to 10:30, repeats every Tuesday"', () => {
    const series: Event = {
      ...event("Dentist", GYM, oct(13, 9, 0), oct(13, 10, 30)),
      recurrence: {
        freq: "weekly",
        until: null,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    };
    const occurrences = occurrencesIn([series], [], oct(20), oct(21));
    expect(occurrences.map((o) => o.occurrenceDate)).toStrictEqual([
      "2026-10-20",
    ]);
    renderList(oct(20), occurrences);
    const region = screen.getByRole("region", { name: "Events on Tue 20 Oct" });
    const items = within(within(region).getByRole("list")).getAllByRole(
      "listitem",
    );
    expect(items).toHaveLength(1);
    const buttons = within(items[0] as HTMLElement).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(
      "Dentist, Gym, 09:00 to 10:30, repeats every Tuesday",
    );
  });
});

// CAL-140 Contract, Block 3 (AC-3, AC-5). A row's <li> holds the chip's
// button and AT MOST ONE following span (aria-hidden, the secondary line),
// rendered when the row has a route, a foreign-zone time, or both: route only
// "SFO → JFK" with data-route="true"; both "SFO → JFK · 19:05 Tokyo time"
// with data-route and data-zone-time; neither, the button alone. SETTLED: the
// strings are Blocks 1 to 3's tables, read out. A flight is a live kind whose
// booking type adds From, never its name: the flight kind is "Kind 3", and
// the kind NAMED "Flights" has no booking type (AC-5). The AC-5 row passes on
// arrival in RED (nothing draws a route yet) and is earned by DV-2 in GATES.
describe("CAL-140 a flight's row shows its route on the secondary line (AC-3, AC-5)", () => {
  const LA_TZ = "America/Los_Angeles";
  const ZONE_BEFORE =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** Put the process (the device) in `tz` and assert it took. */
  function onDevice(tz: string): void {
    process.env.TZ = tz;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
  }

  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  });

  const FLIGHT_KIND = kind(3, "Kind 3", { template: "flight" });
  const FLIGHTS_NAMED = kind(4, "Flights", { template: null });
  const FLIGHT_KINDS = snapshot([GYM, FLIGHT_KIND, FLIGHTS_NAMED]);

  /** A flight on 13 October 10:05Z to 15:40Z: 03:05 to 08:40 in Los Angeles. */
  const flight = (
    from: string | null,
    to: string | null,
    k: Kind = FLIGHT_KIND,
    startTz: string | null = null,
  ): Event => ({
    ...event(
      "Flight to New York",
      k,
      new Date("2026-10-13T10:05:00Z"),
      new Date("2026-10-13T15:40:00Z"),
    ),
    location: to,
    details: from === null ? null : { from },
    startTz,
  });

  function renderRows(events: Event[]) {
    media = installMatchMedia({ width: 375, colorScheme: "light" });
    return render(
      <DayList
        date={new Date(2026, 9, 13)}
        events={events}
        kinds={FLIGHT_KINDS}
      />,
    );
  }

  /** The <li> whose chip is named `name`. */
  function rowOf(name: string): HTMLElement {
    const button = screen.getByRole("button", { name });
    const li = button.closest("li");
    expect(li, `no <li> holds "${name}"`).not.toBeNull();
    return li as HTMLElement;
  }

  const routeLines = () =>
    document.querySelectorAll<HTMLElement>("[data-route]");

  it('route only: the row is the button and one aria-hidden span[data-route="true"] reading "SFO → JFK", and the button is named with the route', () => {
    onDevice(LA_TZ);
    renderRows([flight("San Francisco (SFO)", "JFK")]);
    const name = "Flight to New York, Kind 3, from SFO to JFK, 03:05 to 08:40";
    const li = rowOf(name);
    const button = screen.getByRole("button", { name });
    expect([...li.children]).toHaveLength(2);
    expect(li.firstElementChild).toBe(button);
    const line = button.nextElementSibling as HTMLElement | null;
    expect(line?.tagName).toBe("SPAN");
    expect(line).toHaveAttribute("data-route", "true");
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line).not.toHaveAttribute("data-zone-time");
    expect(line?.textContent).toBe("SFO → JFK");
    expect(button.querySelector("[data-route]")).toBeNull();
    expect(routeLines()).toHaveLength(1);
  });

  it('route and a foreign zone: still ONE span, "SFO → JFK · 19:05 Tokyo time", route first, carrying data-route and data-zone-time', () => {
    onDevice(LA_TZ);
    renderRows([
      flight("San Francisco (SFO)", "JFK", FLIGHT_KIND, "Asia/Tokyo"),
    ]);
    const name =
      "Flight to New York, Kind 3, from SFO to JFK, 03:05 to 08:40, 19:05 Tokyo time";
    const li = rowOf(name);
    const button = screen.getByRole("button", { name });
    expect([...li.children]).toHaveLength(2);
    expect(li.firstElementChild).toBe(button);
    const line = button.nextElementSibling as HTMLElement | null;
    expect(line?.tagName).toBe("SPAN");
    expect(line).toHaveAttribute("data-route", "true");
    expect(line).toHaveAttribute("data-zone-time", "true");
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line?.textContent).toBe("SFO → JFK · 19:05 Tokyo time");
  });

  it.each([
    ["only From", "From SFO", "from SFO", "San Francisco (SFO)", null],
    ["only To", "To JFK", "to JFK", null, "JFK"],
  ])(
    "%s: the secondary line reads %j and the name says %j",
    (_c, text, spoken, from, to) => {
      onDevice(LA_TZ);
      renderRows([flight(from, to)]);
      const li = rowOf(`Flight to New York, Kind 3, ${spoken}, 03:05 to 08:40`);
      expect([...li.children]).toHaveLength(2);
      expect(li.lastElementChild?.textContent).toBe(text);
      expect(li.lastElementChild).toHaveAttribute("data-route", "true");
    },
  );

  it("a flight with neither place: the row is the button alone, as today", () => {
    onDevice(LA_TZ);
    renderRows([flight(null, null)]);
    const li = rowOf("Flight to New York, Kind 3, 03:05 to 08:40");
    expect([...li.children]).toHaveLength(1);
    expect(routeLines()).toHaveLength(0);
  });

  it("a kind NAMED 'Flights' with no booking type that holds a From: the row is the same as with no From - the button alone, today's name, no route (AC-5)", () => {
    onDevice(LA_TZ);
    const name = "Flight to New York, Flights, 03:05 to 08:40";
    const withFromEvent = flight("San Francisco (SFO)", "JFK", FLIGHTS_NAMED);
    const holding = renderRows([withFromEvent]);
    const li = rowOf(name);
    expect([...li.children]).toHaveLength(1);
    expect(routeLines()).toHaveLength(0);
    const withFrom = li.outerHTML;
    holding.unmount();
    renderRows([{ ...withFromEvent, details: null }]);
    expect(rowOf(name).outerHTML).toBe(withFrom);
  });
});
