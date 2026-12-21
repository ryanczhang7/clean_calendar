import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JSX } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Event, Kind } from "../data/rows";
import { HOUR_HEIGHT, initialScrollTop } from "../domain/timeGrid";
import type { KindsSnapshot } from "../sync/kindsStore";
import { installMatchMedia } from "../test/media";
import type { ChipCommand } from "./EventChip";
import { TimeGrid } from "./TimeGrid";
import type { DropTarget } from "./useChipDrag";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-010 AC-1 to AC-5 in the DOM, Contract Block 3. MECHANICAL: the roles
// and names are accessibility.md's ("Roles and names") and Block 3's markup;
// the numbers are layout.md's, read out (48px/h desktop, 56px/h phone, 20px
// floor, 24px all-day chips + 8px). jsdom lays nothing out, so positions are
// asserted as the INLINE styles Block 3 pins (top / height / left / width on
// the block, top on the now line, height on the all-day row) - the way
// CAL-009 asserted chip colours - and the three data attributes Block 3 pins
// (data-scroll, data-day, data-now) are the only non-role hooks. jsdom
// normalises calc(): `calc(100% / 2 - 2px)` and `calc(50% - 2px)` both read
// back as "calc(50% - 2px)", and a third as "calc(33.3333% - 2px)"
// (measured on jsdom 30.1.2, 2026-10-17), so widths are compared as numbers.
// Every instant uses the local-time constructor; `now` is pinned to
// Wed 14 Oct 2026 09:30 and passed in - the clock is never read.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

function kind(n: number, name: string, light: string, dark: string): Kind {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name,
    colorLight: light,
    colorDark: dark,
    sortOrder: n,
    isDefault: true,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const GYM = kind(1, "Gym", "#2E7D32", "#9BD69B");
const UNKNOWN_KIND = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function snapshot(live: Kind[]): KindsSnapshot {
  const index = new Map(live.map((k) => [k.id, k]));
  return { status: "ready", kinds: live, byId: (id) => index.get(id) };
}

const KINDS = snapshot([GYM]);

/** Local time on a day of October 2026. */
const oct = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 9, date, hour, minute);

let serial = 0;

function event(
  title: string,
  startsAt: Date,
  endsAt: Date,
  allDay = false,
  kindId = GYM.id,
): Event {
  serial += 1;
  return {
    id: `10000000-0000-4000-8000-${String(serial).padStart(12, "0")}`,
    title,
    kindId,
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

/** A timed event on `date` October from `[h, m]` to `[h, m]`. */
const timed = (
  title: string,
  date: number,
  from: [number, number],
  to: [number, number],
) => event(title, oct(date, ...from), oct(date, ...to));

/** An all-day event on `date` October alone. */
const allDay = (title: string, date: number) =>
  event(title, oct(date), oct(date + 1), true);

/** Wed 14 Oct 2026 09:30: now's top at 48px/h is 9.5 x 48 = 456. */
const NOW = oct(14, 9, 30);
const NOW_TOP = 456;

/** The week of Monday 12 October 2026, read out - not computed. */
const WEEK = [12, 13, 14, 15, 16, 17, 18].map((d) => oct(d));
const WEEK_LABEL = "Week of 12 October 2026";
const DAY_NAMES = [
  "Monday 12 October",
  "Tuesday 13 October",
  "Wednesday 14 October",
  "Thursday 15 October",
  "Friday 16 October",
  "Saturday 17 October",
  "Sunday 18 October",
];
const HEADER_TEXT = [
  "MON 12",
  "TUE 13",
  "WED 14",
  "THU 15",
  "FRI 16",
  "SAT 17",
  "SUN 18",
];
const HOURS = Array.from(
  { length: 24 },
  (_, h) => `${String(h).padStart(2, "0")}:00`,
);

let media: ReturnType<typeof installMatchMedia> | null = null;

afterEach(() => {
  media?.restore();
  media = null;
});

function Where(): JSX.Element {
  const { pathname } = useLocation();
  return <p>at {pathname}</p>;
}

function renderGrid(
  options: {
    days?: Date[];
    label?: string;
    events?: Event[];
    kinds?: KindsSnapshot;
    now?: Date;
    loading?: boolean;
    width?: number;
  } = {},
) {
  media = installMatchMedia({
    width: options.width ?? 1280,
    colorScheme: "light",
  });
  const user = userEvent.setup();
  const label = options.label ?? WEEK_LABEL;
  render(
    <MemoryRouter initialEntries={["/week/2026-10-14"]}>
      <TimeGrid
        days={options.days ?? WEEK}
        label={label}
        events={options.events ?? []}
        kinds={options.kinds ?? KINDS}
        now={options.now ?? NOW}
        loading={options.loading ?? false}
      />
      <Where />
    </MemoryRouter>,
  );
  const grid = screen.getByRole("grid", { name: label });
  return { user, grid };
}

const location = () => screen.getByText(/^at \//).textContent;

/** The overlay column of a day, by Block 3's `data-day={dayKey(day)}`. */
function column(key: string): HTMLElement {
  const found = document.querySelectorAll<HTMLElement>(`[data-day="${key}"]`);
  expect(found, `columns marked data-day="${key}"`).toHaveLength(1);
  return found[0] as HTMLElement;
}

/** The nearest ancestor of a block chip that carries the inline `top`. */
function blockOf(chip: HTMLElement): HTMLElement {
  let el = chip.parentElement;
  while (el !== null && el.style.top === "") el = el.parentElement;
  expect(el, "no ancestor of the chip carries an inline top").not.toBeNull();
  return el as HTMLElement;
}

/** `left` and the percentage inside `width: calc(P% - 2px)`, as numbers. */
function horizontal(block: HTMLElement): { left: number; width: number } {
  expect(block.style.left).toMatch(/^[\d.]+%$/);
  const width = /^calc\(([\d.]+)% - 2px\)$/.exec(block.style.width);
  expect(width, `width "${block.style.width}"`).not.toBeNull();
  return {
    left: Number.parseFloat(block.style.left),
    width: Number(width?.[1]),
  };
}

function expectHorizontal(block: HTMLElement, left: number, width: number) {
  const got = horizontal(block);
  expect(got.left).toBeCloseTo(left, 3);
  expect(got.width).toBeCloseTo(width, 3);
}

/** The all-day gridcell of a day, and the row holding it. */
function allDayCell(day: string): HTMLElement {
  return screen.getByRole("gridcell", { name: `${day}, all day` });
}
const allDayRow = () =>
  allDayCell("Monday 12 October").closest('[role="row"]') as HTMLElement;

const MORE = /^\d+ more all-day events? on /;
const chipsIn = (cell: HTMLElement) =>
  within(cell)
    .queryAllByRole("button")
    .filter((b) => !MORE.test(b.getAttribute("aria-label") ?? ""));

describe("the grid's structure and names (AC-3, Block 3)", () => {
  it('is one grid named by its label, "Week of 12 October 2026"', () => {
    renderGrid();
    expect(screen.getAllByRole("grid")).toHaveLength(1);
  });

  it('has seven column headers named "Monday 12 October" to "Sunday 18 October", in order, reading "MON 12" to "SUN 18"', () => {
    const { grid } = renderGrid();
    const heads = within(grid).getAllByRole("columnheader");
    expect(heads.map((h) => h.getAttribute("aria-label"))).toStrictEqual(
      DAY_NAMES,
    );
    expect(heads.map((h) => h.textContent)).toStrictEqual(HEADER_TEXT);
  });

  it('has 7 x 24 = 168 hour slots named "{EEEE d MMMM}, {HH}:00", hour by hour, Monday to Sunday', () => {
    const { grid } = renderGrid();
    const names = within(grid)
      .getAllByRole("gridcell")
      .map((c) => c.getAttribute("aria-label") ?? "")
      .filter((n) => /, \d\d:00$/.test(n));
    expect(names).toHaveLength(168);
    expect(names).toStrictEqual(
      HOURS.flatMap((h) => DAY_NAMES.map((d) => `${d}, ${h}`)),
    );
    expect(names).toContain("Wednesday 14 October, 09:00");
    expect(names).toContain("Wednesday 14 October, 00:00");
    expect(names).toContain("Wednesday 14 October, 23:00");
  });

  it('has one all-day slot per day, "{EEEE d MMMM}, all day", and no other gridcells', () => {
    const { grid } = renderGrid();
    const names = within(grid)
      .getAllByRole("gridcell")
      .map((c) => c.getAttribute("aria-label"));
    expect(names).toHaveLength(168 + 7);
    expect(names.filter((n) => n?.endsWith(", all day"))).toStrictEqual(
      DAY_NAMES.map((d) => `${d}, all day`),
    );
  });

  it("a one-day grid has one column header and 24 hour slots", () => {
    const { grid } = renderGrid({
      days: [oct(14)],
      label: "Wednesday 14 October 2026",
    });
    const heads = within(grid).getAllByRole("columnheader");
    expect(heads).toHaveLength(1);
    expect(heads[0]).toHaveAccessibleName("Wednesday 14 October");
    const names = within(grid)
      .getAllByRole("gridcell")
      .map((c) => c.getAttribute("aria-label"));
    expect(names).toStrictEqual([
      "Wednesday 14 October, all day",
      ...HOURS.map((h) => `Wednesday 14 October, ${h}`),
    ]);
  });

  it('is aria-busy="true" while loading', () => {
    const { grid } = renderGrid({ loading: true });
    expect(grid).toHaveAttribute("aria-busy", "true");
  });

  it("is not busy once loaded", () => {
    const { grid } = renderGrid({ loading: false });
    expect(grid).not.toHaveAttribute("aria-busy", "true");
  });
});

describe("timed events are blocks in their day's column (AC-1, Block 3)", () => {
  it("a 09:00-10:30 event is a block in Wednesday's column at top 432px, height 72px, full width", () => {
    renderGrid({ events: [timed("Dentist", 14, [9, 0], [10, 30])] });
    const chip = screen.getByRole("button", {
      name: "Dentist, Gym, 09:00 to 10:30",
    });
    expect(chip).toHaveAttribute("data-variant", "block");
    expect(column("2026-10-14").contains(chip)).toBe(true);
    const block = blockOf(chip);
    expect(block.style.top).toBe("432px");
    expect(block.style.height).toBe("72px");
    expect(block.style.width).toBe("calc(100% - 2px)");
    expectHorizontal(block, 0, 100);
  });

  it("a 15-minute event is held at the 20px floor", () => {
    renderGrid({ events: [timed("Call", 14, [9, 15], [9, 30])] });
    const block = blockOf(
      screen.getByRole("button", { name: "Call, Gym, 09:15 to 09:30" }),
    );
    expect(block.style.top).toBe("444px");
    expect(block.style.height).toBe("20px");
  });

  it("passes the block's height to the chip: a 72px block shows its time line, a 24px block does not", () => {
    renderGrid({
      events: [
        timed("Dentist", 14, [9, 0], [10, 30]),
        timed("Call", 15, [9, 0], [9, 30]),
      ],
    });
    const long = screen.getByRole("button", {
      name: "Dentist, Gym, 09:00 to 10:30",
    });
    const short = screen.getByRole("button", {
      name: "Call, Gym, 09:00 to 09:30",
    });
    expect(within(long).getByText("09:00 – 10:30")).toBeInTheDocument();
    expect(within(short).queryByText("09:00 – 09:30")).toBeNull();
  });

  it("at 375px (phone) the hour is 56px: a 09:00-10:00 block is at top 504px, height 56px", () => {
    renderGrid({
      width: 375,
      days: [13, 14, 15].map((d) => oct(d)),
      label: "Tuesday 13 October to Thursday 15 October 2026",
      events: [timed("Swim", 14, [9, 0], [10, 0])],
    });
    const block = blockOf(
      screen.getByRole("button", { name: "Swim, Gym, 09:00 to 10:00" }),
    );
    expect(block.style.top).toBe(`${9 * HOUR_HEIGHT.phone}px`);
    expect(block.style.top).toBe("504px");
    expect(block.style.height).toBe("56px");
  });

  it("an event crossing midnight is two clipped blocks: Wed 23:00-24:00 and Thu 00:00-01:00, both named for the whole event", () => {
    renderGrid({ events: [event("Night train", oct(14, 23), oct(15, 1))] });
    const chips = screen.getAllByRole("button", {
      name: "Night train, Gym, 23:00 to 01:00",
    });
    expect(chips).toHaveLength(2);
    const wed = chips.filter((c) => column("2026-10-14").contains(c));
    const thu = chips.filter((c) => column("2026-10-15").contains(c));
    expect(wed).toHaveLength(1);
    expect(thu).toHaveLength(1);
    const first = blockOf(wed[0] as HTMLElement);
    const second = blockOf(thu[0] as HTMLElement);
    expect([first.style.top, first.style.height]).toStrictEqual([
      "1104px",
      "48px",
    ]);
    expect([second.style.top, second.style.height]).toStrictEqual([
      "0px",
      "48px",
    ]);
  });

  it("an event whose kind is unknown is still a block, named as removed", () => {
    renderGrid({
      events: [event("Weeding", oct(14, 9), oct(14, 10), false, UNKNOWN_KIND)],
    });
    const chip = screen.getByRole("button", {
      name: "Weeding, 09:00 to 10:00, kind removed",
    });
    expect(chip).toHaveAttribute("data-neutral", "true");
    expect(column("2026-10-14").contains(chip)).toBe(true);
  });

  it("timed and all-day events of one day are kept apart: all-day in the all-day slot, timed in the column, hour slots empty", () => {
    renderGrid({
      events: [allDay("Hotel", 14), timed("Dentist", 14, [9, 0], [10, 30])],
    });
    const hotel = screen.getByRole("button", { name: "Hotel, Gym, all day" });
    const dentist = screen.getByRole("button", {
      name: "Dentist, Gym, 09:00 to 10:30",
    });
    const cell = allDayCell("Wednesday 14 October");
    const col = column("2026-10-14");
    expect(cell.contains(hotel)).toBe(true);
    expect(col.contains(hotel)).toBe(false);
    expect(hotel).not.toHaveAttribute("data-variant");
    expect(col.contains(dentist)).toBe(true);
    expect(cell.contains(dentist)).toBe(false);
    const nine = screen.getByRole("gridcell", {
      name: "Wednesday 14 October, 09:00",
    });
    expect(within(nine).queryAllByRole("button")).toStrictEqual([]);
  });
});

describe("overlapping events share the column (AC-2, Block 3)", () => {
  it("A 09-10 and B 09:30-10:30 take the left and right halves: left 0% / 50%, width calc(50% - 2px)", () => {
    renderGrid({
      events: [
        timed("A", 14, [9, 0], [10, 0]),
        timed("B", 14, [9, 30], [10, 30]),
      ],
    });
    const a = blockOf(screen.getByRole("button", { name: /^A, / }));
    const b = blockOf(screen.getByRole("button", { name: /^B, / }));
    expect(a.style.width).toBe("calc(50% - 2px)");
    expectHorizontal(a, 0, 50);
    expectHorizontal(b, 50, 50);
  });

  it("three identical 09-10 events take thirds, in title order", () => {
    renderGrid({
      events: [
        timed("Charlie", 14, [9, 0], [10, 0]),
        timed("Alpha", 14, [9, 0], [10, 0]),
        timed("Bravo", 14, [9, 0], [10, 0]),
      ],
    });
    const at = (t: string) =>
      blockOf(screen.getByRole("button", { name: new RegExp(`^${t}, `) }));
    expectHorizontal(at("Alpha"), 0, 100 / 3);
    expectHorizontal(at("Bravo"), 100 / 3, 100 / 3);
    expectHorizontal(at("Charlie"), 200 / 3, 100 / 3);
  });

  it("touching 09-10 and 10-11 do not overlap: both full width", () => {
    renderGrid({
      events: [
        timed("A", 14, [9, 0], [10, 0]),
        timed("B", 14, [10, 0], [11, 0]),
      ],
    });
    expectHorizontal(
      blockOf(screen.getByRole("button", { name: /^A, / })),
      0,
      100,
    );
    expectHorizontal(
      blockOf(screen.getByRole("button", { name: /^B, / })),
      0,
      100,
    );
  });

  it("the same hours on different days do not overlap: each is full width in its own column", () => {
    renderGrid({
      events: [
        timed("Wed", 14, [9, 0], [10, 0]),
        timed("Thu", 15, [9, 0], [10, 0]),
      ],
    });
    const wed = screen.getByRole("button", { name: /^Wed, / });
    const thu = screen.getByRole("button", { name: /^Thu, / });
    expect(column("2026-10-14").contains(wed)).toBe(true);
    expect(column("2026-10-15").contains(thu)).toBe(true);
    expectHorizontal(blockOf(wed), 0, 100);
    expectHorizontal(blockOf(thu), 0, 100);
  });
});

describe("the all-day row (AC-4, Block 3)", () => {
  it("with no all-day events is 32px tall", () => {
    renderGrid();
    expect(allDayRow().style.height).toBe("32px");
  });

  it("is sized by the busiest day: two on Wednesday and one on Friday make it 56px", () => {
    renderGrid({
      events: [allDay("Hotel", 14), allDay("Flight", 14), allDay("Fair", 16)],
    });
    expect(allDayRow().style.height).toBe("56px");
    expect(chipsIn(allDayCell("Wednesday 14 October"))).toHaveLength(2);
    expect(chipsIn(allDayCell("Friday 16 October"))).toHaveLength(1);
  });

  it('four all-day events on Wednesday: 80px, three chips in start-then-title order, then a "+1" button', () => {
    renderGrid({
      events: [
        allDay("Delta", 14),
        allDay("Bravo", 14),
        allDay("Charlie", 14),
        allDay("Alpha", 14),
      ],
    });
    expect(allDayRow().style.height).toBe("80px");
    const cell = allDayCell("Wednesday 14 October");
    expect(chipsIn(cell).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Alpha, Gym, all day",
      "Bravo, Gym, all day",
      "Charlie, Gym, all day",
    ]);
    const more = within(cell).getByRole("button", {
      name: "1 more all-day event on Wednesday 14 October",
    });
    expect(more).toHaveTextContent(/^\+1$/);
    expect(more).toHaveAttribute("type", "button");
    expect(screen.queryByRole("button", { name: /^Delta, / })).toBeNull();
  });

  it('five all-day events: "+2", named "2 more all-day events on Wednesday 14 October"', () => {
    renderGrid({
      events: ["A", "B", "C", "D", "E"].map((t) => allDay(t, 14)),
    });
    expect(allDayRow().style.height).toBe("80px");
    const more = screen.getByRole("button", {
      name: "2 more all-day events on Wednesday 14 October",
    });
    expect(more).toHaveTextContent(/^\+2$/);
  });

  it("three all-day events show three chips and no more-button", () => {
    renderGrid({ events: ["A", "B", "C"].map((t) => allDay(t, 14)) });
    expect(allDayRow().style.height).toBe("80px");
    expect(screen.queryByRole("button", { name: MORE })).toBeNull();
  });

  it('the "+1" button opens that day: /day/2026-10-14', async () => {
    const { user } = renderGrid({
      events: ["A", "B", "C", "D"].map((t) => allDay(t, 14)),
    });
    expect(location()).toBe("at /week/2026-10-14");
    await user.click(
      screen.getByRole("button", {
        name: "1 more all-day event on Wednesday 14 October",
      }),
    );
    expect(location()).toBe("at /day/2026-10-14");
  });
});

describe("today: the now line, the header and the initial scroll (AC-5, Block 3)", () => {
  it("the now line is in the 14th's column only", () => {
    renderGrid();
    const lines = document.querySelectorAll<HTMLElement>("[data-now]");
    expect(lines).toHaveLength(1);
    const line = lines[0] as HTMLElement;
    expect(line.closest("[data-day]")?.getAttribute("data-day")).toBe(
      "2026-10-14",
    );
    expect(line).toHaveAttribute("aria-hidden", "true");
  });

  it("the now line sits at the current minute: 09:30 is top 456px at 48px/h", () => {
    renderGrid();
    const line = document.querySelector<HTMLElement>("[data-now]");
    expect(line?.style.top).toBe(`${NOW_TOP}px`);
  });

  it("the now line follows the phone's 56px hour: 09:30 is top 532px", () => {
    renderGrid({
      width: 375,
      days: [13, 14, 15].map((d) => oct(d)),
      label: "Tuesday 13 October to Thursday 15 October 2026",
    });
    const line = document.querySelector<HTMLElement>("[data-now]");
    expect(line?.style.top).toBe("532px");
  });

  it('only the 14th\'s column header carries aria-current="date"', () => {
    const { grid } = renderGrid();
    const current = [...document.querySelectorAll("[aria-current]")];
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute("aria-current", "date");
    expect(current[0]).toHaveAttribute("role", "columnheader");
    expect(current[0]).toHaveAccessibleName("Wednesday 14 October");
    expect(grid.contains(current[0] as Node)).toBe(true);
  });

  it("with now in another week there is no now line and no aria-current", () => {
    renderGrid({ now: oct(21, 9, 30) });
    expect(document.querySelectorAll("[data-now]")).toHaveLength(0);
    expect(document.querySelectorAll("[aria-current]")).toHaveLength(0);
  });

  it("with today in view the scroll container starts at initialScrollTop(nowTop, 48, its height)", () => {
    renderGrid();
    const scroll = document.querySelectorAll<HTMLElement>("[data-scroll]");
    expect(scroll).toHaveLength(1);
    const el = scroll[0] as HTMLElement;
    expect(el.scrollTop).toBe(
      initialScrollTop(NOW_TOP, HOUR_HEIGHT.desktop, el.clientHeight),
    );
    expect(el.scrollTop).toBeGreaterThan(0);
  });

  it("with today not in view the scroll container puts 08:00 at the top: 384", () => {
    renderGrid({ now: oct(21, 9, 30) });
    const el = document.querySelector<HTMLElement>("[data-scroll]");
    expect(el).not.toBeNull();
    expect(el?.scrollTop).toBe(
      initialScrollTop(null, HOUR_HEIGHT.desktop, el?.clientHeight ?? 0),
    );
    expect(el?.scrollTop).toBe(384);
  });
});

// CAL-012 Contract, Block 6 (AC-1, AC-5; PO decision 2). Three optional
// props: onSlotActivate(start, cell) for a click, Enter or Space on an hour
// cell - `start` that day at that hour, :00; onOpenEvent(event, chip) for
// block and all-day chips; tabStop, the ONE hour cell with tabIndex 0
// (default days[0] at 9), every other hour cell -1. No arrow navigation
// between slots is built.
describe("activating a slot and a chip (CAL-012 Block 6)", () => {
  const SLOT = /, \d\d:00$/;

  function renderActive(
    options: {
      events?: Event[];
      tabStop?: { day: Date; hour: number };
      days?: Date[];
    } = {},
  ) {
    media = installMatchMedia({ width: 1280, colorScheme: "light" });
    const user = userEvent.setup();
    const onSlotActivate = vi.fn<(start: Date, cell: HTMLElement) => void>();
    const onOpenEvent = vi.fn<(event: Event, chip: HTMLElement) => void>();
    render(
      <MemoryRouter initialEntries={["/week/2026-10-14"]}>
        <TimeGrid
          days={options.days ?? WEEK}
          label={WEEK_LABEL}
          events={options.events ?? []}
          kinds={KINDS}
          now={NOW}
          loading={false}
          onSlotActivate={onSlotActivate}
          onOpenEvent={onOpenEvent}
          {...(options.tabStop === undefined
            ? {}
            : { tabStop: options.tabStop })}
        />
      </MemoryRouter>,
    );
    return { user, onSlotActivate, onOpenEvent };
  }

  const slot = (name: string) => screen.getByRole("gridcell", { name });
  const slots = () =>
    screen
      .getAllByRole("gridcell")
      .filter((c) => SLOT.test(c.getAttribute("aria-label") ?? ""));

  it("with no tabStop, the one hour cell with tabindex 0 is Monday 12 October, 09:00; the other 167 are -1", () => {
    renderGrid();
    const all = slots();
    expect(all).toHaveLength(168);
    const stops = all.filter((c) => c.getAttribute("tabindex") === "0");
    expect(stops).toStrictEqual([slot("Monday 12 October, 09:00")]);
    expect(all.filter((c) => c.getAttribute("tabindex") === "-1")).toHaveLength(
      167,
    );
  });

  it("tabStop { 14 Oct, 9 } makes Wednesday 14 October, 09:00 the one tab stop", () => {
    renderActive({ tabStop: { day: oct(14), hour: 9 } });
    const stops = slots().filter((c) => c.getAttribute("tabindex") === "0");
    expect(stops).toStrictEqual([slot("Wednesday 14 October, 09:00")]);
    expect(slot("Monday 12 October, 09:00")).toHaveAttribute("tabindex", "-1");
  });

  it("tabStop { 16 Oct, 14 } makes Friday 16 October, 14:00 the one tab stop", () => {
    renderActive({ tabStop: { day: oct(16), hour: 14 } });
    const stops = slots().filter((c) => c.getAttribute("tabindex") === "0");
    expect(stops).toStrictEqual([slot("Friday 16 October, 14:00")]);
  });

  it("a click on Thursday 15 October, 14:00 calls onSlotActivate(15 Oct 14:00, that cell) once", async () => {
    const { user, onSlotActivate } = renderActive();
    await user.click(slot("Thursday 15 October, 14:00"));
    expect(onSlotActivate).toHaveBeenCalledTimes(1);
    expect(onSlotActivate).toHaveBeenCalledWith(
      oct(15, 14, 0),
      slot("Thursday 15 October, 14:00"),
    );
  });

  it("a click on the 00:00 and the 23:00 cells starts at those hours", async () => {
    const { user, onSlotActivate } = renderActive();
    await user.click(slot("Sunday 18 October, 00:00"));
    await user.click(slot("Monday 12 October, 23:00"));
    expect(onSlotActivate.mock.calls.map(([start]) => start)).toStrictEqual([
      oct(18, 0, 0),
      oct(12, 23, 0),
    ]);
  });

  it.each(["{Enter}", " "])(
    "%j on the tab-stop cell (14 Oct 09:00) calls onSlotActivate with its start and the cell",
    async (key) => {
      const { user, onSlotActivate } = renderActive({
        tabStop: { day: oct(14), hour: 9 },
      });
      slot("Wednesday 14 October, 09:00").focus();
      await user.keyboard(key);
      expect(onSlotActivate).toHaveBeenCalledTimes(1);
      expect(onSlotActivate).toHaveBeenCalledWith(
        oct(14, 9, 0),
        slot("Wednesday 14 October, 09:00"),
      );
    },
  );

  it("Space on a slot is preventDefault-ed", async () => {
    const seen: Array<[string, boolean]> = [];
    const spy = (e: KeyboardEvent) => seen.push([e.key, e.defaultPrevented]);
    document.addEventListener("keydown", spy);
    try {
      const { user } = renderActive();
      slot("Monday 12 October, 09:00").focus();
      await user.keyboard(" ");
      expect(seen).toStrictEqual([[" ", true]]);
    } finally {
      document.removeEventListener("keydown", spy);
    }
  });

  it("Enter on another focused hour cell starts at that cell's hour", async () => {
    const { user, onSlotActivate } = renderActive();
    slot("Thursday 15 October, 17:00").focus();
    await user.keyboard("{Enter}");
    expect(onSlotActivate).toHaveBeenCalledWith(
      oct(15, 17, 0),
      slot("Thursday 15 October, 17:00"),
    );
  });

  it("other keys on a slot activate nothing - no arrow navigation (PO decision 2) - and Enter then does", async () => {
    const { user, onSlotActivate } = renderActive();
    const stop = slot("Monday 12 October, 09:00");
    stop.focus();
    await user.keyboard("a{ArrowDown}{ArrowRight}");
    expect(onSlotActivate).not.toHaveBeenCalled();
    expect(stop).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onSlotActivate).toHaveBeenCalledTimes(1);
  });

  it("a click on a block calls onOpenEvent(event, that chip), and no slot is activated", async () => {
    const dentist = timed("Dentist", 14, [9, 0], [10, 30]);
    const { user, onOpenEvent, onSlotActivate } = renderActive({
      events: [dentist],
    });
    const chip = screen.getByRole("button", {
      name: "Dentist, Gym, 09:00 to 10:30",
    });
    await user.click(chip);
    expect(onOpenEvent).toHaveBeenCalledTimes(1);
    expect(onOpenEvent).toHaveBeenCalledWith(dentist, chip);
    expect(onSlotActivate).not.toHaveBeenCalled();
  });

  it("a block clipped to its second day opens the whole event, not the clipped piece", async () => {
    const late = event("Late show", oct(14, 22, 0), oct(15, 2, 0));
    const { user, onOpenEvent } = renderActive({ events: [late] });
    const chips = screen.getAllByRole("button", { name: /^Late show, / });
    expect(chips).toHaveLength(2);
    const second = within(column("2026-10-15")).getByRole("button", {
      name: /^Late show, /,
    });
    await user.click(second);
    expect(onOpenEvent).toHaveBeenCalledWith(late, second);
    expect(onOpenEvent.mock.calls[0]?.[0].startsAt).toStrictEqual(
      oct(14, 22, 0),
    );
  });

  it("a click on an all-day chip calls onOpenEvent(event, that chip)", async () => {
    const holiday = allDay("Holiday", 16);
    const { user, onOpenEvent, onSlotActivate } = renderActive({
      events: [holiday],
    });
    const chip = within(allDayCell("Friday 16 October")).getByRole("button", {
      name: "Holiday, Gym, all day",
    });
    await user.click(chip);
    expect(onOpenEvent).toHaveBeenCalledWith(holiday, chip);
    expect(onSlotActivate).not.toHaveBeenCalled();
  });
});

// CAL-013 Contract, Block 5 (AC-2, AC-3 at the time grid). With onDropEvent
// every hour cell is a drop target carrying data-drop-slot={yyyy-MM-ddTHH:mm}
// and a chip dropped there reaches onDropEvent(event, { kind: "slot",
// start }); the all-day row's cells are NOT drop targets; without
// onDropEvent no cell carries anything. Block and all-day chips take
// onChipCommand; a clipped block passes the whole event, as onOpenEvent does.
describe("moving from the time grid (CAL-013 Block 5)", () => {
  type OnChipCommand = (
    event: Event,
    command: ChipCommand,
    chip: HTMLElement,
  ) => void;
  type OnDropEvent = (event: Event, target: DropTarget) => void;
  const SLOT = /, (\d\d):00$/;

  function renderMoving(options: { events?: Event[]; drop?: boolean } = {}) {
    media = installMatchMedia({ width: 1280, colorScheme: "light" });
    const onOpenEvent = vi.fn<(event: Event, chip: HTMLElement) => void>();
    const onSlotActivate = vi.fn<(start: Date, cell: HTMLElement) => void>();
    const onChipCommand = vi.fn<OnChipCommand>();
    const onDropEvent = vi.fn<OnDropEvent>();
    render(
      <MemoryRouter initialEntries={["/week/2026-10-14"]}>
        <TimeGrid
          days={WEEK}
          label={WEEK_LABEL}
          events={options.events ?? []}
          kinds={KINDS}
          now={NOW}
          loading={false}
          onOpenEvent={onOpenEvent}
          onSlotActivate={onSlotActivate}
          onChipCommand={onChipCommand}
          {...(options.drop === false ? {} : { onDropEvent })}
        />
      </MemoryRouter>,
    );
    return { onOpenEvent, onSlotActivate, onChipCommand, onDropEvent };
  }

  const slot = (name: string) => screen.getByRole("gridcell", { name });

  function drag(chip: HTMLElement, target: Element) {
    fireEvent.pointerDown(chip, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 160 });
    fireEvent.pointerUp(target, { clientX: 100, clientY: 160 });
  }

  it("with onDropEvent each of the 168 hour cells carries data-drop-slot = its day and hour; the all-day cells carry nothing; without it, nothing does", () => {
    renderMoving({ drop: false });
    expect(
      document.querySelectorAll("[data-drop-slot], [data-drop-day]"),
    ).toHaveLength(0);
    cleanup();
    media?.restore();
    renderMoving();
    const hourCells = screen
      .getAllByRole("gridcell")
      .filter((c) => SLOT.test(c.getAttribute("aria-label") ?? ""));
    expect(hourCells).toHaveLength(168);
    expect(document.querySelectorAll("[data-drop-slot]")).toHaveLength(168);
    expect(document.querySelectorAll("[data-drop-day]")).toHaveLength(0);
    expect(slot("Thursday 15 October, 14:00")).toHaveAttribute(
      "data-drop-slot",
      "2026-10-15T14:00",
    );
    expect(slot("Monday 12 October, 00:00")).toHaveAttribute(
      "data-drop-slot",
      "2026-10-12T00:00",
    );
    expect(slot("Sunday 18 October, 23:00")).toHaveAttribute(
      "data-drop-slot",
      "2026-10-18T23:00",
    );
    expect(allDayCell("Monday 12 October")).not.toHaveAttribute(
      "data-drop-slot",
    );
  });

  it("a block dragged onto Thursday 15 October, 14:00 reaches onDropEvent(event, { slot: 15 Oct 14:00 }), and does not open", () => {
    const swim = timed("Swim", 14, [9, 0], [10, 30]);
    const { onDropEvent, onOpenEvent, onSlotActivate } = renderMoving({
      events: [swim],
    });
    const chip = screen.getByRole("button", {
      name: "Swim, Gym, 09:00 to 10:30",
    });
    drag(chip, slot("Thursday 15 October, 14:00"));
    expect(onDropEvent).toHaveBeenCalledTimes(1);
    expect(onDropEvent).toHaveBeenCalledWith(swim, {
      kind: "slot",
      start: oct(15, 14, 0),
    });
    fireEvent.click(chip);
    expect(onOpenEvent).not.toHaveBeenCalled();
    expect(onSlotActivate).not.toHaveBeenCalled();
  });

  it("an all-day chip dragged onto a slot reaches onDropEvent with that slot (the page keeps it all-day)", () => {
    const hotel = allDay("Hotel", 14);
    const { onDropEvent } = renderMoving({ events: [hotel] });
    drag(
      screen.getByRole("button", { name: "Hotel, Gym, all day" }),
      slot("Friday 16 October, 14:00"),
    );
    expect(onDropEvent).toHaveBeenCalledWith(hotel, {
      kind: "slot",
      start: oct(16, 14, 0),
    });
  });

  it("a block dropped on the all-day row is no drop; dropped on a slot after that, it is", () => {
    const swim = timed("Swim", 14, [9, 0], [10, 30]);
    const { onDropEvent } = renderMoving({ events: [swim] });
    const chip = () =>
      screen.getByRole("button", { name: "Swim, Gym, 09:00 to 10:30" });
    drag(chip(), allDayCell("Thursday 15 October"));
    expect(onDropEvent).not.toHaveBeenCalled();
    drag(chip(), slot("Thursday 15 October, 11:00"));
    expect(onDropEvent).toHaveBeenCalledTimes(1);
  });

  // CAL-040 AC-2 at the grid: data-dragging is what turns off pointer events
  // on every block, so a press that never became a drag must not leave the
  // grid able to acquire it from later, buttonless movement.
  it("a block pressed, moved 3 px and released, then a 60 px move with no button down: the grid carries no data-dragging", () => {
    const swim = timed("Swim", 14, [9, 0], [10, 30]);
    const { onDropEvent } = renderMoving({ events: [swim] });
    const chip = screen.getByRole("button", {
      name: "Swim, Gym, 09:00 to 10:30",
    });
    const dragRoot = screen.getByRole("grid", { name: WEEK_LABEL })
      .parentElement as HTMLElement;
    fireEvent.pointerDown(chip, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 103 });
    fireEvent.pointerUp(chip, { clientX: 100, clientY: 103 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 160 });
    expect(dragRoot).not.toHaveAttribute("data-dragging");
    expect(onDropEvent).not.toHaveBeenCalled();
    // Not vacuous: a real press-and-move puts the attribute on this element.
    fireEvent.pointerDown(chip, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 160 });
    expect(dragRoot).toHaveAttribute("data-dragging", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(dragRoot).not.toHaveAttribute("data-dragging");
  });

  it("Alt+ArrowDown and Alt+Shift+ArrowDown on a block reach onChipCommand as down and lengthen, with the block's button", () => {
    const swim = timed("Swim", 14, [10, 0], [11, 15]);
    const { onChipCommand } = renderMoving({ events: [swim] });
    const chip = screen.getByRole("button", {
      name: "Swim, Gym, 10:00 to 11:15",
    });
    expect(chip).toHaveAttribute("data-event-id", swim.id);
    fireEvent.keyDown(chip, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(chip, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(onChipCommand.mock.calls).toStrictEqual([
      [swim, "down", chip],
      [swim, "lengthen", chip],
    ]);
  });

  it("an all-day chip's Delete reaches onChipCommand(event, delete, chip)", () => {
    const hotel = allDay("Hotel", 14);
    const { onChipCommand } = renderMoving({ events: [hotel] });
    const chip = screen.getByRole("button", { name: "Hotel, Gym, all day" });
    fireEvent.keyDown(chip, { key: "Delete" });
    expect(onChipCommand).toHaveBeenCalledWith(hotel, "delete", chip);
  });

  it("a clipped block - the 15 Oct half of 14 Oct 22:00 - 15 Oct 02:00 - passes the whole event", () => {
    const late = event("Late", oct(14, 22, 0), oct(15, 2, 0));
    const { onChipCommand } = renderMoving({ events: [late] });
    const halves = screen.getAllByRole("button", {
      name: "Late, Gym, 22:00 to 02:00",
    });
    expect(halves).toHaveLength(2);
    const second = halves[1] as HTMLElement;
    fireEvent.keyDown(second, { key: "ArrowDown", altKey: true });
    expect(onChipCommand).toHaveBeenCalledWith(late, "down", second);
  });
});

// CAL-074 Contract, Block 4 (AC-1 to AC-4 at the time grid). Two occurrences
// of ONE daily series - the same id, told apart only by occurrenceDate - are
// both visible on Wednesday 14 October: the 13th's, 23:00 - 01:00, clipped
// to 00:00 - 01:00, and the 14th's, clipped to 23:00 - 24:00. The 13th's
// carries an override title, "Late shift", so the two names differ (Block 1).
// Each block is its OWN occurrence: its name, onOpenEvent, and onChipCommand
// all get the occurrence it was clipped from, not the first event in
// `events` with that id. MECHANICAL; the tops are 0 x 48 and 23 x 48 px.
describe("two occurrences of one series on one day are two blocks (CAL-074 Block 4)", () => {
  type OnChipCommand = (
    event: Event,
    command: ChipCommand,
    chip: HTMLElement,
  ) => void;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const LATE_SHIFT_NAME = "Late shift, Gym, 23:00 to 01:00, repeats every day";
  const NIGHT_NAME = "Night, Gym, 23:00 to 01:00, repeats every day";

  function occurrences(): { lateShift: Event; night: Event } {
    const series = {
      ...event("Night", oct(12, 23, 0), oct(13, 1, 0)),
      recurrence: { freq: "daily" as const, until: null, tz },
    };
    return {
      lateShift: {
        ...series,
        title: "Late shift",
        startsAt: oct(13, 23, 0),
        endsAt: oct(14, 1, 0),
        occurrenceDate: "2026-10-13",
      },
      night: {
        ...series,
        startsAt: oct(14, 23, 0),
        endsAt: oct(15, 1, 0),
        occurrenceDate: "2026-10-14",
      },
    };
  }

  function renderDay(events: Event[]) {
    media = installMatchMedia({ width: 1280, colorScheme: "light" });
    const user = userEvent.setup();
    const onOpenEvent = vi.fn<(event: Event, chip: HTMLElement) => void>();
    const onChipCommand = vi.fn<OnChipCommand>();
    render(
      <MemoryRouter initialEntries={["/day/2026-10-14"]}>
        <TimeGrid
          days={[oct(14)]}
          label="Wednesday 14 October 2026"
          events={events}
          kinds={KINDS}
          now={NOW}
          loading={false}
          onOpenEvent={onOpenEvent}
          onChipCommand={onChipCommand}
        />
      </MemoryRouter>,
    );
    /** The one chip in Wednesday's column whose block starts at `hour`:00. */
    const chipAt = (hour: number): HTMLElement => {
      const top = `${hour * HOUR_HEIGHT.desktop}px`;
      const found = within(column("2026-10-14"))
        .getAllByRole("button")
        .filter((b) => blockOf(b).style.top === top);
      expect(found, `blocks at ${hour}:00 (top ${top})`).toHaveLength(1);
      return found[0] as HTMLElement;
    };
    return { user, onOpenEvent, onChipCommand, chipAt };
  }

  it('the 00:00 block is named "Late shift, ..." and the 23:00 block "Night, ..." - one of each', () => {
    const { lateShift, night } = occurrences();
    const { chipAt } = renderDay([lateShift, night]);
    expect(within(column("2026-10-14")).getAllByRole("button")).toHaveLength(2);
    expect([
      chipAt(0).getAttribute("aria-label"),
      chipAt(23).getAttribute("aria-label"),
    ]).toStrictEqual([LATE_SHIFT_NAME, NIGHT_NAME]);
  });

  it("a click on the 23:00 block opens the 14 October occurrence; on the 00:00 block, the 13 October one", async () => {
    const { lateShift, night } = occurrences();
    const { user, onOpenEvent, chipAt } = renderDay([lateShift, night]);
    await user.click(chipAt(23));
    await user.click(chipAt(0));
    expect(onOpenEvent.mock.calls.map(([e]) => e)).toStrictEqual([
      night,
      lateShift,
    ]);
  });

  it("Delete and Alt+ArrowDown on the 23:00 block reach onChipCommand with the 14 October occurrence", () => {
    const { lateShift, night } = occurrences();
    const { onChipCommand, chipAt } = renderDay([lateShift, night]);
    const block = chipAt(23);
    fireEvent.keyDown(block, { key: "Delete" });
    fireEvent.keyDown(block, { key: "ArrowDown", altKey: true });
    expect(onChipCommand.mock.calls).toStrictEqual([
      [night, "delete", block],
      [night, "down", block],
    ]);
  });

  // CAL-081 AC-1 / AC-2, Contract Blocks 5 and 6. Each occurrence takes the
  // column share of ITS OWN overlap cluster, not the share of whichever
  // cluster last wrote the shared id. Blocks are found by accessible name,
  // never by top; `[lateShift, night, oneOff]` is the order DV-1 predicts by.
  // Late shift is asserted LAST so that, against today's defect (it fails
  // there), the one-off and Night assertions have already run and been seen
  // to pass; under DV-1 Night fails instead, before Late shift is reached.
  it("AC-1: with a one-off at 00:30-01:30, the Late shift block and the one-off take a half each, and the 23:00 Night block the whole column", () => {
    const { lateShift, night } = occurrences();
    const oneOff = event("Handover", oct(14, 0, 30), oct(14, 1, 30));
    renderDay([lateShift, night, oneOff]);
    const block = (name: string) =>
      blockOf(screen.getByRole("button", { name }));
    expectHorizontal(block("Handover, Gym, 00:30 to 01:30"), 50, 50);
    expectHorizontal(block(NIGHT_NAME), 0, 100);
    expectHorizontal(block(LATE_SHIFT_NAME), 0, 50);
  });

  it("AC-2: with a one-off at 23:30-23:45, the Night block and the one-off take a half each, and the 00:00 Late shift block the whole column", () => {
    const { lateShift, night } = occurrences();
    const oneOff = event("Handover", oct(14, 23, 30), oct(14, 23, 45));
    renderDay([lateShift, night, oneOff]);
    const block = (name: string) =>
      blockOf(screen.getByRole("button", { name }));
    expectHorizontal(block("Handover, Gym, 23:30 to 23:45"), 50, 50);
    expectHorizontal(block(NIGHT_NAME), 0, 50);
    expectHorizontal(block(LATE_SHIFT_NAME), 0, 100);
  });
});

// CAL-124 Contract, Blocks 3 and 5 (AC-1 to AC-4). SETTLED: the 60px line
// (3 x MIN_BLOCK_HEIGHT, `>=`) is pinned on both sides with Block 3's own
// readings - 75 and 74 minutes at 48px an hour (60px, 59.2px), 65 and 64 at
// the phone's 56px (60.67px, 59.73px) - and the position is Block 5's,
// read out: 03:05 on a Los Angeles device is top 148px, height 96px (by the
// event's own zone it would be 916px, by UTC 484px). MECHANICAL: only a
// ONE-column grid (the Day view) passes zoneLine; three and seven columns
// are week blocks and the all-day row's chips are default-variant chips.
// The grid reads the device zone, so each case puts the process in a zone
// with process.env.TZ (EventForm.test.tsx's onDevice) and builds its local
// midnights AFTER that; the afterEach restores the zone in force before.
// AC-4's position cases pass on arrival (the grid already places by the
// device's clock); DV-2 earns them by mutation in GATES.
describe("CAL-124 an event in another zone on the time grid (AC-1 to AC-4)", () => {
  const LA_TZ = "America/Los_Angeles";
  const TOKYO_TZ = "Asia/Tokyo";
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

  const MINUTE = 60_000;
  /** Block 2's dinner starts at 10:05Z: 03:05 in Los Angeles, 19:05 in Tokyo. */
  const DINNER_START = new Date("2026-10-13T10:05:00Z");
  const V1_NAME = "Dinner in Ginza, Gym, 03:05 to 05:05";
  const TOKYO_NAME = `${V1_NAME}, 19:05 Tokyo time`;

  /** A timed event from `start`, `minutes` long, in `startTz`. */
  const zoned = (
    title: string,
    start: Date,
    minutes: number,
    startTz: string | null,
  ): Event => ({
    ...event(title, start, new Date(start.getTime() + minutes * MINUTE)),
    startTz,
  });

  const dinner = (startTz: string | null = TOKYO_TZ) =>
    zoned("Dinner in Ginza", DINNER_START, 120, startTz);

  /** The Day view of Tuesday 13 October, built on the CURRENT device zone. */
  const dayView = (events: Event[], width = 1280, date = 13) =>
    renderGrid({
      days: [oct(date)],
      label: `Day ${date} October 2026`,
      events,
      width,
    });

  const zoneLines = () =>
    document.querySelectorAll<HTMLElement>("[data-zone-time]");

  describe("the Day view's block (AC-1, AC-2, Block 3)", () => {
    it('a 96px Tokyo block in the Day view shows "19:05 Tokyo time" as its last line and is named with it', () => {
      onDevice(LA_TZ);
      dayView([dinner()]);
      const chip = screen.getByRole("button", { name: TOKYO_NAME });
      const lines = zoneLines();
      expect(lines).toHaveLength(1);
      const line = lines[0] as HTMLElement;
      expect(line.textContent).toBe("19:05 Tokyo time");
      expect(line).toHaveAttribute("aria-hidden", "true");
      expect(chip.lastElementChild).toBe(line);
    });

    it.each([
      ["desktop, 48px/h: 75 minutes is 60px and shows the line", 1280, 75, 1],
      ["desktop, 48px/h: 74 minutes is 59.2px and does not", 1280, 74, 0],
      ["phone, 56px/h: 65 minutes is 60.67px and shows the line", 375, 65, 1],
      ["phone, 56px/h: 64 minutes is 59.73px and does not", 375, 64, 0],
    ])("the 60px threshold, %s", (_c, width, minutes, count) => {
      onDevice(LA_TZ);
      dayView(
        [zoned("Dinner in Ginza", DINNER_START, minutes, TOKYO_TZ)],
        width,
      );
      expect(
        [...zoneLines()].map((l) => l.textContent),
        `${minutes} minutes at ${width}px wide`,
      ).toStrictEqual(count === 1 ? ["19:05 Tokyo time"] : []);
    });

    it("the threshold readings are the drawn heights: 75 minutes is a 60px block, 74 a 59.2px one", () => {
      onDevice(LA_TZ);
      dayView([
        zoned("Long", DINNER_START, 75, TOKYO_TZ),
        zoned("Short", new Date("2026-10-13T16:00:00Z"), 74, TOKYO_TZ),
      ]);
      const long = screen.getByRole("button", { name: /^Long, / });
      const short = screen.getByRole("button", { name: /^Short, / });
      expect(blockOf(long).style.height).toBe("60px");
      expect(blockOf(short).style.height).toBe("59.2px");
    });

    it("an event crossing midnight is judged per drawn segment, and each segment shows the event's START time in its zone", () => {
      onDevice(LA_TZ);
      // 22:00 Tue 13 to 00:45 Wed 14 in Los Angeles; 14:00 Wed 14 in Tokyo.
      // Tuesday's segment is 120 minutes (96px), Wednesday's 45 (36px).
      const late = zoned(
        "Late show",
        new Date("2026-10-14T05:00:00Z"),
        165,
        TOKYO_TZ,
      );
      dayView([late], 1280, 13);
      expect([...zoneLines()].map((l) => l.textContent)).toStrictEqual([
        "14:00 Tokyo time",
      ]);
      cleanup();
      dayView([late], 1280, 14);
      expect(zoneLines()).toHaveLength(0);
      expect(
        screen.getByRole("button", {
          name: "Late show, Gym, 22:00 to 00:45, 14:00 Tokyo time",
        }),
      ).toBeInTheDocument();
    });

    it("a 24-hour clip of a long event shows the line with the event's start, not the clip's", () => {
      onDevice(LA_TZ);
      // 22:00 Tue 13 to 03:00 Thu 15 in Los Angeles: Wednesday is a full day.
      const trip = zoned(
        "Trip",
        new Date("2026-10-14T05:00:00Z"),
        29 * 60,
        TOKYO_TZ,
      );
      dayView([trip], 1280, 14);
      expect([...zoneLines()].map((l) => l.textContent)).toStrictEqual([
        "14:00 Tokyo time",
      ]);
    });
  });

  describe("where the line is not drawn (AC-2, AC-3, Block 3)", () => {
    it("a three-column grid (the phone's week) shows no line on a 96px+ Tokyo block, which is still named with the zone time", () => {
      onDevice(LA_TZ);
      renderGrid({
        width: 375,
        days: [12, 13, 14].map((d) => oct(d)),
        label: "Three days",
        events: [dinner()],
      });
      expect(screen.getByRole("button", { name: TOKYO_NAME })).toHaveAttribute(
        "data-variant",
        "block",
      );
      expect(zoneLines()).toHaveLength(0);
    });

    it("the seven-column week shows no line on a 96px Tokyo block, which is still named with the zone time", () => {
      onDevice(LA_TZ);
      renderGrid({
        days: [12, 13, 14, 15, 16, 17, 18].map((d) => oct(d)),
        events: [dinner()],
      });
      expect(screen.getByRole("button", { name: TOKYO_NAME })).toHaveAttribute(
        "data-variant",
        "block",
      );
      expect(zoneLines()).toHaveLength(0);
    });

    it("an all-day Tokyo event in the Day view's all-day row shows no line and keeps its v1 name", () => {
      onDevice(LA_TZ);
      const hotel: Event = {
        ...event("Hotel", oct(13), oct(14), true),
        startTz: TOKYO_TZ,
      };
      dayView([hotel]);
      const chip = within(allDayCell("Tuesday 13 October")).getByRole("button");
      expect(chip).toHaveAccessibleName("Hotel, Gym, all day");
      expect(zoneLines()).toHaveLength(0);
    });

    it("a Vancouver block in the Day view, on a Los Angeles device, shows no line and has its exact v1 name (AC-3)", () => {
      onDevice(LA_TZ);
      dayView([dinner("America/Vancouver")]);
      expect(
        screen.getByRole("button", { name: V1_NAME }),
      ).toHaveAccessibleName(V1_NAME);
      expect(zoneLines()).toHaveLength(0);
    });

    it("a Reykjavik block on a London device shows no line in January and '12:00 Reykjavik time' in July (AC-3)", () => {
      onDevice("Europe/London");
      const lunch = (iso: string) =>
        zoned("Lunch", new Date(iso), 90, "Atlantic/Reykjavik");
      renderGrid({
        days: [new Date(2026, 0, 15)],
        label: "Day 15 January",
        events: [lunch("2026-01-15T12:00:00Z")],
      });
      expect(zoneLines()).toHaveLength(0);
      cleanup();
      renderGrid({
        days: [new Date(2026, 6, 15)],
        label: "Day 15 July",
        events: [lunch("2026-07-15T12:00:00Z")],
      });
      expect([...zoneLines()].map((l) => l.textContent)).toStrictEqual([
        "12:00 Reykjavik time",
      ]);
    });
  });

  describe("the block's place is its instant on the device's clock (AC-4, Block 5)", () => {
    it.each([
      ["Asia/Tokyo", TOKYO_TZ],
      ["no zone (null)", null],
      ["the device's own zone", LA_TZ],
    ])(
      "an event at 03:05-05:05 Los Angeles time in %s sits at top 148px, height 96px, in Tuesday 13's column",
      (_c, startTz) => {
        onDevice(LA_TZ);
        dayView([dinner(startTz)]);
        const chip = screen.getByRole("button", {
          name: /^Dinner in Ginza, Gym, 03:05 to 05:05/,
        });
        expect(column("2026-10-13").contains(chip)).toBe(true);
        const block = blockOf(chip);
        expect(block.style.top).toBe("148px");
        expect(block.style.height).toBe("96px");
      },
    );

    it("an event at 09:00 Tue 13 in Los Angeles (01:00 Wed 14 in Tokyo) is drawn in Tuesday's column of the week, at 09:00", () => {
      onDevice(LA_TZ);
      renderGrid({
        days: [12, 13, 14, 15, 16, 17, 18].map((d) => oct(d)),
        events: [
          zoned("Breakfast", new Date("2026-10-13T16:00:00Z"), 60, TOKYO_TZ),
        ],
      });
      const chip = screen.getByRole("button", {
        name: /^Breakfast, Gym, 09:00 to 10:00/,
      });
      expect(column("2026-10-13").contains(chip)).toBe(true);
      expect(blockOf(chip).style.top).toBe("432px");
    });
  });
});

// CAL-140 Contract, Block 4 (AC-3, AC-5 through the grid). No source change
// in the grid: it hands each block its ChipKind and the chip decides. The
// week (seven days) and the Day view (one day, zoneLine on) each draw a
// flight block of 40px or more with the time line "{HH:mm} – {HH:mm} · SFO →
// JFK" (span[data-route="true"]) and name it with "from SFO to JFK"; under
// 40px the title only. Hour heights are HOUR_HEIGHT (48px desktop), so 50
// minutes is 40px and 49 is 39.2px. SETTLED: the strings are Block 2's,
// read out. A flight kind is never named "Flight"/"Flights"; the kind NAMED
// "Flights" here has no booking type, and its block passes on arrival in RED
// (earned by DV-2 in GATES).
describe("CAL-140 a flight's block in the week and the day shows its route (AC-3, AC-5)", () => {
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

  const FLIGHT_KIND: Kind = {
    ...kind(3, "Kind 3", "#1565C0", "#90CAF9"),
    template: "flight",
  };
  const FLIGHTS_NAMED: Kind = {
    ...kind(4, "Flights", "#6A1B9A", "#CE93D8"),
    template: null,
  };
  const FLIGHT_KINDS = snapshot([GYM, FLIGHT_KIND, FLIGHTS_NAMED]);

  const MINUTE = 60_000;

  const flight = (
    start: Date,
    minutes: number,
    k: Kind = FLIGHT_KIND,
    extra: Partial<Event> = {},
  ): Event => ({
    ...event(
      "Flight to New York",
      start,
      new Date(start.getTime() + minutes * MINUTE),
      false,
      k.id,
    ),
    location: "JFK",
    details: { from: "San Francisco (SFO)" },
    ...extra,
  });

  const routeLines = () =>
    document.querySelectorAll<HTMLElement>("[data-route]");

  it('the week: a 335-minute flight on Wednesday is named "…, Kind 3, from SFO to JFK, 10:05 to 15:40" and its time line reads "10:05 – 15:40 · SFO → JFK"', () => {
    renderGrid({ events: [flight(oct(14, 10, 5), 335)], kinds: FLIGHT_KINDS });
    const chip = screen.getByRole("button", {
      name: "Flight to New York, Kind 3, from SFO to JFK, 10:05 to 15:40",
    });
    const lines = routeLines();
    expect(lines).toHaveLength(1);
    const line = lines[0] as HTMLElement;
    expect(chip.contains(line)).toBe(true);
    expect(line).toHaveAttribute("data-route", "true");
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line.textContent).toBe("10:05 – 15:40 · SFO → JFK");
  });

  it.each([
    [
      "50 minutes is a 40px block and shows the route",
      50,
      "10:05 – 10:55 · SFO → JFK",
    ],
    ["49 minutes is a 39.2px block and shows the title only", 49, null],
  ])("the week, desktop 48px/h: %s", (_c, minutes, text) => {
    renderGrid({
      events: [flight(oct(14, 10, 5), minutes)],
      kinds: FLIGHT_KINDS,
    });
    const end = minutes === 50 ? "10:55" : "10:54";
    const chip = screen.getByRole("button", {
      name: `Flight to New York, Kind 3, from SFO to JFK, 10:05 to ${end}`,
    });
    expect(blockOf(chip).style.height).toBe(`${(minutes * 48) / 60}px`);
    expect([...routeLines()].map((l) => l.textContent)).toStrictEqual(
      text === null ? [] : [text],
    );
    if (text === null) {
      // kindInitials over Gym, Kind 3, Flights: "Kind 3" is "K".
      expect(chip.textContent).toBe("KFlight to New York");
    }
  });

  it('the Day view: a flight starting in Tokyo has the route on its time line and "19:05 Tokyo time" as its own third line, which does not repeat the route', () => {
    onDevice(LA_TZ);
    renderGrid({
      days: [oct(13)],
      label: "Day 13 October 2026",
      events: [
        flight(new Date("2026-10-13T10:05:00Z"), 335, FLIGHT_KIND, {
          startTz: "Asia/Tokyo",
        }),
      ],
      kinds: FLIGHT_KINDS,
    });
    const chip = screen.getByRole("button", {
      name: "Flight to New York, Kind 3, from SFO to JFK, 03:05 to 08:40, 19:05 Tokyo time",
    });
    const lines = routeLines();
    expect(lines).toHaveLength(1);
    const line = lines[0] as HTMLElement;
    expect(line.textContent).toBe("03:05 – 08:40 · SFO → JFK");
    expect(line).not.toHaveAttribute("data-zone-time");
    const zone = chip.querySelectorAll<HTMLElement>("[data-zone-time]");
    expect(zone).toHaveLength(1);
    expect((zone[0] as HTMLElement).textContent).toBe("19:05 Tokyo time");
    expect(zone[0]).not.toHaveAttribute("data-route");
    expect(chip.lastElementChild).toBe(zone[0]);
    expect(
      line.compareDocumentPosition(zone[0] as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("a kind NAMED 'Flights' with no booking type, holding From and To: no route on the block or in the name, in the week and in the Day view (AC-5)", () => {
    const named = flight(oct(14, 10, 5), 335, FLIGHTS_NAMED);
    renderGrid({ events: [named], kinds: FLIGHT_KINDS });
    const week = screen.getByRole("button", {
      name: "Flight to New York, Flights, 10:05 to 15:40",
    });
    expect(routeLines()).toHaveLength(0);
    expect(within(week).getByText("10:05 – 15:40").textContent).toBe(
      "10:05 – 15:40",
    );
    cleanup();
    renderGrid({
      days: [oct(14)],
      label: "Day 14 October 2026",
      events: [named],
      kinds: FLIGHT_KINDS,
    });
    screen.getByRole("button", {
      name: "Flight to New York, Flights, 10:05 to 15:40",
    });
    expect(routeLines()).toHaveLength(0);
  });
});
