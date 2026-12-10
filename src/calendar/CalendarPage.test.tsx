import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JSX } from "react";
import {
  type InitialEntry,
  MemoryRouter,
  type NavigateFunction,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import { RouteFocus } from "../app/routes";
import type { EventsRepo } from "../data/events";
import type { ListResult, Result } from "../data/result";
import type {
  Event,
  EventOverride,
  Kind,
  NewEvent,
  Reminder,
} from "../data/rows";
import type { SeedRepo } from "../kinds/seedKinds";
import type { EventActions } from "../sync/eventActions";
import {
  createEventsStore,
  type EventsReader,
  type EventsStore,
} from "../sync/eventsStore";
import { createKindsStore, type KindsStore } from "../sync/kindsStore";
import type { OverrideActions } from "../sync/overrideActions";
import type { OverridesSnapshot, OverridesStore } from "../sync/overridesStore";
import type { ReminderActions } from "../sync/reminderActions";
import type { RemindersSnapshot, RemindersStore } from "../sync/remindersStore";
import type { SheetSync } from "../sync/sheetSync";
import { installMatchMedia } from "../test/media";
import { ToastHost, ToastProvider } from "../ui/Toast";
import { CalendarPage } from "./CalendarPage";
import { CalendarToolbar } from "./CalendarToolbar";
import { setSelected } from "./selection";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-009 Contract, Block 8 (and AC-7 through the real stores). The page in
// a MemoryRouter with the four calendar routes of routes.tsx pointing at
// <CalendarPage kinds events now />, over createKindsStore and
// createEventsStore on hand-written vi.fn fakes (Block 9). `now` is pinned
// to Wed 14 Oct 2026 unless a test says otherwise; it is injected, so the
// system clock is never read.
//
// CAL-011 (Blocks 9 and 10): the page renders no <h1> any more; the period
// title is the toolbar's. So renderPage mounts a stand-in shell - the
// CalendarToolbar in a <header> (as AppShell's toolbar slot does), the page
// routes in <main>, and the real RouteFocus from routes.tsx - so the title,
// the URL after each key or click, and the "state: { focus: 'grid' }" guard
// are all observed together. Not the real `routes` with MSW: the stores
// stay the hand-written fakes above. localStorage (cc.view) and the app's
// selection store are reset around every test.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

const GYM: Kind = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Gym",
  colorLight: "#2E7D32",
  colorDark: "#9BD69B",
  sortOrder: 1,
  isDefault: true,
  deletedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

let serial = 0;

function timed(title: string, startsAt: Date, endsAt: Date): Event {
  serial += 1;
  return {
    id: `10000000-0000-4000-8000-${String(serial).padStart(12, "0")}`,
    title,
    kindId: GYM.id,
    startsAt,
    endsAt,
    allDay: false,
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

const NOW = new Date(2026, 9, 14, 12, 0);

type FakeKinds = {
  listAll: Mock<SeedRepo["listAll"]>;
  insertMany: Mock<SeedRepo["insertMany"]>;
};
type FakeEvents = { listLive: Mock<EventsReader["listLive"]> };

let kindsRepo: FakeKinds;
let eventsRepo: FakeEvents;
/** CAL-024: what the injected overrides store loads; [] unless a test says. */
let overrideRows: EventOverride[];
let media: ReturnType<typeof installMatchMedia>;

beforeEach(() => {
  kindsRepo = {
    listAll: vi.fn<SeedRepo["listAll"]>(),
    insertMany: vi.fn<SeedRepo["insertMany"]>(),
  };
  kindsRepo.listAll.mockResolvedValue({ status: "ok", rows: [GYM] });
  eventsRepo = { listLive: vi.fn<EventsReader["listLive"]>() };
  eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [] });
  overrideRows = [];
  media = installMatchMedia({ width: 1280, colorScheme: "light" });
  localStorage.clear();
  act(() => setSelected(null));
});

afterEach(() => {
  media.restore();
  act(() => setSelected(null));
  localStorage.clear();
  vi.restoreAllMocks();
});

/** CAL-121: run `fn` with the process in zone `tz`, asserting the switch took
 *  effect; restore the zone NAME in force before (never delete TZ - see
 *  ConfirmPage.test.tsx's inZone). For the cases whose writes depend on the
 *  device zone. */
async function zoned<T>(tz: string, fn: () => Promise<T>): Promise<T> {
  const before =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
    return await fn();
  } finally {
    process.env.TZ = before;
  }
}

/** A listLive answer the test releases by hand. */
function held(): {
  promise: Promise<ListResult<Event>>;
  release: (r: ListResult<Event>) => void;
} {
  let release: (r: ListResult<Event>) => void = () => {};
  const promise = new Promise<ListResult<Event>>((done) => {
    release = done;
  });
  return { promise, release };
}

/**
 * CAL-024 Block 5: the page reads overrides through an injected store, so no
 * case reaches the app's cached overridesStore. Loading until refresh(),
 * then ready with `overrideRows` as they are at that moment - the
 * discipline of the real store, without IndexedDB or a sync.
 */
function overridesStoreOf(): OverridesStore {
  let snapshot: OverridesSnapshot = { status: "loading", overrides: [] };
  const listeners = new Set<() => void>();
  return {
    refresh: async () => {
      snapshot = { status: "ready", overrides: [...overrideRows] };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
  };
}

/**
 * CAL-042 Block 1: the router's navigate, captured by Where so a case can
 * move the same MemoryRouter to a URL no button reaches in one step (AC-1).
 */
let go: NavigateFunction = () => {
  throw new Error("Where has not rendered");
};

function Where(): JSX.Element {
  const { pathname, key } = useLocation();
  go = useNavigate();
  // CAL-042 AC-2: the history entry's key, which a push of the same path
  // changes and the pathname does not.
  return (
    <>
      <p>at {pathname}</p>
      <p data-testid="location-key">{key}</p>
    </>
  );
}

const locationKey = () => screen.getByTestId("location-key").textContent;

function renderPage(
  path: string,
  now: Date = NOW,
  options: { toolbar?: boolean } = {},
) {
  const user = userEvent.setup();
  const kinds: KindsStore = createKindsStore(kindsRepo);
  const events: EventsStore = createEventsStore(eventsRepo);
  const page = (
    <CalendarPage
      kinds={kinds}
      events={events}
      overrides={overridesStoreOf()}
      now={() => now}
    />
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      {options.toolbar !== false && (
        <header>
          <CalendarToolbar now={() => now} />
        </header>
      )}
      <main>
        <Routes>
          <Route path="/" element={page} />
          <Route path="/month/:ym" element={page} />
          <Route path="/week/:date" element={page} />
          <Route path="/day/:date" element={page} />
        </Routes>
      </main>
      <RouteFocus />
      <Where />
    </MemoryRouter>,
  );
  return { kinds, events, user };
}

const at = () => screen.getByText(/^at \//).textContent;

/** The month grid's cell whose name starts with `day`. */
function monthCell(grid: HTMLElement, day: string): HTMLElement {
  return within(grid).getByRole("gridcell", { name: new RegExp(`^${day}, `) });
}

/** The page once the events have loaded (the grid stops being busy). */
async function settledGrid(name: string): Promise<HTMLElement> {
  const grid = await screen.findByRole("grid", { name });
  await vi.waitFor(() => expect(grid).not.toHaveAttribute("aria-busy", "true"));
  return grid;
}

describe("which month the page shows (Block 8)", () => {
  it('/month/2026-10 shows the grid "October 2026"', async () => {
    renderPage("/month/2026-10");
    expect(
      await screen.findByRole("grid", { name: "October 2026" }),
    ).toBeInTheDocument();
  });

  it('/month/2027-02 shows "February 2027", from Monday 1 February, whatever now() says', async () => {
    renderPage("/month/2027-02");
    const grid = await screen.findByRole("grid", { name: "February 2027" });
    const [first] = within(grid).getAllByRole("gridcell");
    expect(first).toHaveAccessibleName(/^Monday 1 February, /);
  });

  // CAL-011 AC-1, Block 10 (rewritten from CAL-009's "shows the month
  // containing that date": a week or day URL now shows that view).
  it.each([
    ["/week/2026-10-12", "Week of 12 October 2026"],
    ["/week/2026-10-14", "Week of 12 October 2026"],
    ["/day/2026-10-14", "Wednesday 14 October 2026"],
    ["/day/2026-12-01", "Tuesday 1 December 2026"],
    ["/week/2027-01-04", "Week of 4 January 2027"],
  ])(
    "%s shows that view: the grid %j, and no month grid",
    async (path, name) => {
      renderPage(path);
      expect(await screen.findByRole("grid", { name })).toBeInTheDocument();
      expect(screen.getAllByRole("grid")).toHaveLength(1);
    },
  );

  it("/ shows the month containing now(), not the system clock's", async () => {
    renderPage("/", new Date(2027, 2, 3, 9, 0));
    expect(
      await screen.findByRole("grid", { name: "March 2027" }),
    ).toBeInTheDocument();
  });

  it.each([
    "/month/2026-13",
    "/month/2026-00",
    "/month/2026-1",
    "/month/abcd-ef",
    "/week/not-a-date",
    "/day/someday",
  ])("%s (unparseable) shows the month containing now()", async (path) => {
    renderPage(path, new Date(2027, 2, 3, 9, 0));
    expect(
      await screen.findByRole("grid", { name: "March 2027" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("grid")).toHaveLength(1);
  });

  it("marks now()'s date as today", async () => {
    renderPage("/month/2026-10");
    const grid = await screen.findByRole("grid", { name: "October 2026" });
    const current = within(grid)
      .getAllByRole("gridcell")
      .filter((c) => c.getAttribute("aria-current") === "date");
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAccessibleName(/^Wednesday 14 October, /);
  });
});

// CAL-011 AC-1, Blocks 9 and 10, PO decision 1 (rewritten from CAL-009's
// 'the page heading stays "Calendar"'): the <h1> is the toolbar's period
// title, and the page itself renders none.
describe("the page heading is the period title, in the toolbar (AC-1, Blocks 9 and 10)", () => {
  it.each([
    ["/", "October 2026"],
    ["/month/2026-10", "October 2026"],
    ["/week/2026-10-12", "12 – 18 Oct 2026"],
    ["/week/2026-10-14", "12 – 18 Oct 2026"],
    ["/day/2026-10-14", "Wednesday 14 October 2026"],
  ])(
    "%s has exactly one <h1>, reading %j, focusable by script, before the grid",
    async (path, title) => {
      renderPage(path);
      const grid = await screen.findByRole("grid");
      const h1s = screen.getAllByRole("heading", { level: 1 });
      expect(h1s).toHaveLength(1);
      expect(h1s[0]).toHaveAccessibleName(title);
      expect(h1s[0]).toHaveAttribute("tabindex", "-1");
      expect(document.querySelectorAll("h1")).toHaveLength(1);
      expect(
        (h1s[0] as HTMLElement).compareDocumentPosition(grid) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    },
  );

  it.each(["/", "/month/2026-10", "/week/2026-10-12", "/day/2026-10-14"])(
    "%s: the page alone, without the toolbar, renders no heading",
    async (path) => {
      renderPage(path, NOW, { toolbar: false });
      await screen.findByRole("grid");
      expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
      expect(document.querySelectorAll("h1")).toHaveLength(0);
    },
  );

  it("a week URL on a Wednesday keeps its address (PO decision 2)", async () => {
    renderPage("/week/2026-10-14");
    await screen.findByRole("grid", { name: "Week of 12 October 2026" });
    expect(at()).toBe("at /week/2026-10-14");
  });

  it('on the phone, /week/2026-10-14 is the three-day window "Tuesday 13 October to Thursday 15 October 2026"', async () => {
    media.set({ width: 375 });
    renderPage("/week/2026-10-14");
    expect(
      await screen.findByRole("grid", {
        name: "Tuesday 13 October to Thursday 15 October 2026",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(
      "Tue 13 – Thu 15 Oct",
    );
  });
});

describe("/ shows the stored view of today, in place (AC-6, Block 10, PO decision 4)", () => {
  it('with no cc.view, / shows the month of today: the grid and title "October 2026"', async () => {
    renderPage("/");
    expect(
      await screen.findByRole("grid", { name: "October 2026" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(
      "October 2026",
    );
    expect(at()).toBe("at /");
  });

  it('with cc.view = "week", / shows the week of today and stays at /', async () => {
    localStorage.setItem("cc.view", "week");
    renderPage("/");
    expect(
      await screen.findByRole("grid", { name: "Week of 12 October 2026" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("grid", { name: "October 2026" })).toBeNull();
    expect(at()).toBe("at /");
  });

  it('with cc.view = "day", / shows today', async () => {
    localStorage.setItem("cc.view", "day");
    renderPage("/");
    expect(
      await screen.findByRole("grid", { name: "Wednesday 14 October 2026" }),
    ).toBeInTheDocument();
    expect(at()).toBe("at /");
  });

  it("with a junk cc.view, / shows the month", async () => {
    localStorage.setItem("cc.view", "agenda");
    renderPage("/");
    expect(
      await screen.findByRole("grid", { name: "October 2026" }),
    ).toBeInTheDocument();
  });

  it("with a localStorage that throws on read, / shows the month", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    renderPage("/");
    expect(
      await screen.findByRole("grid", { name: "October 2026" }),
    ).toBeInTheDocument();
  });

  it("after the owner switches to Week, the next visit to / shows the week of today", async () => {
    const { user } = renderPage("/");
    await screen.findByRole("grid", { name: "October 2026" });
    await user.click(screen.getByRole("radio", { name: "Week" }));
    expect(at()).toBe("at /week/2026-10-12");
    expect(localStorage.getItem("cc.view")).toBe("week");
    cleanup();
    act(() => setSelected(null));
    renderPage("/");
    expect(
      await screen.findByRole("grid", { name: "Week of 12 October 2026" }),
    ).toBeInTheDocument();
    expect(at()).toBe("at /");
  });
});

describe("the month grid's selection through the page (AC-3, AC-5, Block 10)", () => {
  it("on today's month, today is selected and is the tab stop", async () => {
    renderPage("/month/2026-10");
    const grid = await screen.findByRole("grid", { name: "October 2026" });
    const fourteenth = monthCell(grid, "Wednesday 14 October");
    expect(fourteenth).toHaveAttribute("aria-selected", "true");
    expect(fourteenth).toHaveAttribute("tabindex", "0");
  });

  it("on another month, its 1st is selected", async () => {
    renderPage("/month/2026-11");
    const grid = await screen.findByRole("grid", { name: "November 2026" });
    expect(monthCell(grid, "Sunday 1 November")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("Next month moves the selection to the 1st of November", async () => {
    const { user } = renderPage("/month/2026-10");
    await screen.findByRole("grid", { name: "October 2026" });
    await user.click(screen.getByRole("button", { name: "Next month" }));
    const grid = await screen.findByRole("grid", { name: "November 2026" });
    expect(monthCell(grid, "Sunday 1 November")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("ArrowRight within the month selects and focuses 15 October, and the URL stays", async () => {
    const { user } = renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    monthCell(grid, "Wednesday 14 October").focus();
    await user.keyboard("{ArrowRight}");
    const fifteenth = monthCell(grid, "Thursday 15 October");
    expect(fifteenth).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(fifteenth).toHaveFocus());
    expect(at()).toBe("at /month/2026-10");
  });

  it('PageDown from 31 October goes to /month/2026-11 with "Monday 30 November" selected and focused - not the title', async () => {
    const { user } = renderPage("/month/2026-10");
    const october = await settledGrid("October 2026");
    await user.click(monthCell(october, "Saturday 31 October"));
    monthCell(october, "Saturday 31 October").focus();
    await user.keyboard("{PageDown}");
    const november = await screen.findByRole("grid", { name: "November 2026" });
    expect(at()).toBe("at /month/2026-11");
    const thirtieth = monthCell(november, "Monday 30 November");
    expect(thirtieth).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(thirtieth).toHaveFocus());
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(
      "November 2026",
    );
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveFocus();
  });

  it('ArrowDown from 31 October goes to /month/2026-11 with "Saturday 7 November" selected and focused', async () => {
    const { user } = renderPage("/month/2026-10");
    const october = await settledGrid("October 2026");
    await user.click(monthCell(october, "Saturday 31 October"));
    monthCell(october, "Saturday 31 October").focus();
    await user.keyboard("{ArrowDown}");
    const november = await screen.findByRole("grid", { name: "November 2026" });
    expect(at()).toBe("at /month/2026-11");
    const seventh = monthCell(november, "Saturday 7 November");
    expect(seventh).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(seventh).toHaveFocus());
  });

  it("Next month (a toolbar navigation) still focuses the new title", async () => {
    const { user } = renderPage("/month/2026-10");
    await screen.findByRole("grid", { name: "October 2026" });
    await user.click(screen.getByRole("button", { name: "Next month" }));
    await screen.findByRole("grid", { name: "November 2026" });
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveAccessibleName("November 2026");
    await waitFor(() => expect(h1).toHaveFocus());
  });

  it.each([
    ["Friday 16 October", "/week/2026-10-12"],
    ["Tuesday 20 October", "/week/2026-10-19"],
  ])(
    "clicking %s, then Week, goes to the week holding it: %s (AC-3)",
    async (day, to) => {
      const { user } = renderPage("/month/2026-10");
      const grid = await screen.findByRole("grid", { name: "October 2026" });
      await user.click(monthCell(grid, day));
      await user.click(screen.getByRole("radio", { name: "Week" }));
      expect(at()).toBe(`at ${to}`);
    },
  );

  it("with today selected by default, Week goes to /week/2026-10-12 (AC-3)", async () => {
    const { user } = renderPage("/month/2026-10");
    await screen.findByRole("grid", { name: "October 2026" });
    await user.click(screen.getByRole("radio", { name: "Week" }));
    expect(at()).toBe("at /week/2026-10-12");
  });
});

describe("the selection across a year, history, and a view switch after a move (CAL-042 AC-1 to AC-3)", () => {
  it('October 2027 after October 2026 selects "Friday 1 October" 2027, not the kept 14 October 2026 (AC-1)', async () => {
    renderPage("/month/2026-10");
    const october2026 = await settledGrid("October 2026");
    expect(monthCell(october2026, "Wednesday 14 October")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    act(() => {
      void go("/month/2027-10");
    });
    const october2027 = await settledGrid("October 2027");
    expect(at()).toBe("at /month/2027-10");
    const selected = within(october2027)
      .getAllByRole("gridcell")
      .filter((cell) => cell.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveAccessibleName(/^Friday 1 October, /);
    expect(selected[0]).toHaveAttribute("tabindex", "0");
    const fourteenth = monthCell(october2027, "Thursday 14 October");
    expect(fourteenth).not.toHaveAttribute("aria-selected", "true");
    expect(fourteenth).toHaveAttribute("tabindex", "-1");
  });

  it("ArrowRight within October adds no history entry: the location key is unchanged (AC-2)", async () => {
    const { user } = renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    const before = locationKey();
    monthCell(grid, "Wednesday 14 October").focus();
    await user.keyboard("{ArrowRight}");
    const fifteenth = monthCell(grid, "Thursday 15 October");
    expect(fifteenth).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(fifteenth).toHaveFocus());
    expect(at()).toBe("at /month/2026-10");
    expect(locationKey()).toBe(before);
  });

  // The control for the case above: the key is a needle that can move -
  // leaving the month is a push, and the key changes with it.
  it("PageDown out of October pushes one history entry: /month/2026-11 under a new location key (AC-2 control)", async () => {
    const { user } = renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    const before = locationKey();
    monthCell(grid, "Wednesday 14 October").focus();
    await user.keyboard("{PageDown}");
    await screen.findByRole("grid", { name: "November 2026" });
    expect(at()).toBe("at /month/2026-11");
    expect(locationKey()).not.toBe(before);
    expect(locationKey()).not.toBe("");
  });

  it("Next month, then Week, goes to the week of the November selection: /week/2026-10-26, not 14 October's (AC-3)", async () => {
    const { user } = renderPage("/month/2026-10");
    await settledGrid("October 2026");
    await user.click(screen.getByRole("button", { name: "Next month" }));
    const november = await settledGrid("November 2026");
    expect(monthCell(november, "Sunday 1 November")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(
      within(screen.getByRole("radiogroup", { name: "View" })).getByRole(
        "radio",
        { name: "Week" },
      ),
    );
    expect(at()).toBe("at /week/2026-10-26");
    expect(
      await screen.findByRole("grid", { name: "Week of 26 October 2026" }),
    ).toBeInTheDocument();
  });
});

describe("the phone's day list below the month (AC-7, Block 10)", () => {
  it('tapping "Thursday 15 October" shows "Events on Thu 15 Oct" listing its events as chip buttons', async () => {
    media.set({ width: 375 });
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [
        timed("Swim", new Date(2026, 9, 15, 7, 0), new Date(2026, 9, 15, 8, 0)),
        timed(
          "Lift",
          new Date(2026, 9, 15, 18, 0),
          new Date(2026, 9, 15, 19, 0),
        ),
        timed("Run", new Date(2026, 9, 16, 7, 0), new Date(2026, 9, 16, 8, 0)),
      ],
    });
    const { user } = renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    const list = await screen.findByRole("region", {
      name: "Events on Thu 15 Oct",
    });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(
      items.map((li) =>
        within(li).getByRole("button").getAttribute("aria-label"),
      ),
    ).toStrictEqual(["Swim, Gym, 07:00 to 08:00", "Lift, Gym, 18:00 to 19:00"]);
    expect(
      grid.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('tapping an empty "Thursday 15 October" reads "No events on Thu 15 Oct" with an Add button', async () => {
    media.set({ width: 375 });
    const { user } = renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    const list = await screen.findByRole("region", {
      name: "Events on Thu 15 Oct",
    });
    expect(
      within(list).getByText("No events on Thu 15 Oct"),
    ).toBeInTheDocument();
    expect(
      within(list).getByRole("button", { name: "Add" }),
    ).toBeInTheDocument();
  });

  it("on the phone the list starts on the selected day: today", async () => {
    media.set({ width: 375 });
    renderPage("/month/2026-10");
    await settledGrid("October 2026");
    expect(
      screen.getByRole("region", { name: "Events on Wed 14 Oct" }),
    ).toBeInTheDocument();
    expect(
      screen.queryAllByRole("region", { name: /^Events on / }),
    ).toHaveLength(1);
  });

  it.each([1280, 768])("at %ipx there is no day list", async (width) => {
    media.set({ width });
    const { user } = renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    expect(screen.queryByRole("region", { name: /^Events on / })).toBeNull();
  });

  it.each(["/week/2026-10-14", "/day/2026-10-14"])(
    "on the phone %s shows no day list",
    async (path) => {
      media.set({ width: 375 });
      renderPage(path);
      await screen.findByRole("grid");
      expect(screen.queryByRole("region", { name: /^Events on / })).toBeNull();
    },
  );
});

describe("events through the stores (Block 8, AC-3)", () => {
  it("renders the store's events as chips in their kind, asking each repository once", async () => {
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [
        timed("Swim", new Date(2026, 9, 14, 7, 0), new Date(2026, 9, 14, 8, 0)),
      ],
    });
    renderPage("/month/2026-10");
    expect(
      await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" }),
    ).toBeInTheDocument();
    expect(eventsRepo.listLive).toHaveBeenCalledTimes(1);
    expect(kindsRepo.listAll).toHaveBeenCalledTimes(1);
  });

  it("asks for the grid's whole range: an event on the first cell (28 Sep) counts, one the day before does not", async () => {
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [
        timed(
          "Before",
          new Date(2026, 8, 27, 23, 0),
          new Date(2026, 8, 27, 23, 30),
        ),
        timed(
          "First",
          new Date(2026, 8, 28, 0, 0),
          new Date(2026, 8, 28, 0, 30),
        ),
        timed(
          "Last",
          new Date(2026, 10, 8, 23, 0),
          new Date(2026, 10, 8, 23, 30),
        ),
        timed(
          "After",
          new Date(2026, 10, 9, 0, 0),
          new Date(2026, 10, 9, 0, 30),
        ),
      ],
    });
    renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await screen.findByRole("button", { name: /^First, / });
    const cells = within(grid).getAllByRole("gridcell");
    expect(cells[0]).toHaveAccessibleName("Monday 28 September, 1 event");
    expect(cells[41]).toHaveAccessibleName("Sunday 8 November, 1 event");
    expect(screen.queryByRole("button", { name: /^Before, / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^After, / })).toBeNull();
  });
});

describe("the empty month through the stores (AC-7)", () => {
  it("while listLive is held the card is absent and the grid busy; released with [] the card appears", async () => {
    const answer = held();
    eventsRepo.listLive.mockReturnValueOnce(answer.promise);
    renderPage("/month/2026-10");
    const grid = await screen.findByRole("grid", { name: "October 2026" });
    expect(grid).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("Nothing this month")).toBeNull();
    answer.release({ status: "ok", rows: [] });
    expect(
      await screen.findByRole("heading", {
        level: 2,
        name: "Nothing this month",
      }),
    ).toBeInTheDocument();
    expect(grid).not.toHaveAttribute("aria-busy", "true");
    expect(
      screen.getByRole("link", { name: "Capture a booking" }),
    ).toHaveAttribute("href", "/capture");
  });

  it("an unavailable events store (listLive offline) shows no card and keeps the grid busy (PO decision 12)", async () => {
    eventsRepo.listLive.mockResolvedValue({ status: "offline" });
    const { events } = renderPage("/month/2026-10");
    const grid = await screen.findByRole("grid", { name: "October 2026" });
    // Not vacuous: the store has really settled on "unavailable", not "loading".
    await vi.waitFor(() =>
      expect(events.getSnapshot().status).toBe("unavailable"),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("Nothing this month")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Nothing this month" }),
    ).toBeNull();
    expect(grid).toHaveAttribute("aria-busy", "true");
  });

  it("one event on a leading day keeps the card away once loaded", async () => {
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [
        timed("Swim", new Date(2026, 8, 29, 7, 0), new Date(2026, 8, 29, 8, 0)),
      ],
    });
    renderPage("/month/2026-10");
    await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" });
    await settledGrid("October 2026");
    expect(screen.queryByText("Nothing this month")).toBeNull();
  });

  it("an event outside the visible grid leaves the month empty: the card shows", async () => {
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [
        timed(
          "Far",
          new Date(2026, 10, 20, 7, 0),
          new Date(2026, 10, 20, 8, 0),
        ),
      ],
    });
    renderPage("/month/2026-10");
    expect(
      await screen.findByRole("heading", { name: "Nothing this month" }),
    ).toBeInTheDocument();
  });
});

// CAL-012 Contract, Block 7 (AC-1, AC-4, AC-5, AC-6; PO decisions 3 and 4).
// The same stand-in shell over the same fake stores, plus write members on
// the events fake and an `actions` prop. The actions are written out here
// with createEventActions's discipline (Block 2: an ok result is handed back
// only after the store refreshed; nothing else refreshes) rather than
// imported, because importing src/sync/eventActions.ts would fail this whole
// file at load while that module is missing, and take every CAL-009/CAL-011
// case above dark with it; eventActions.test.ts pins the real module.
// The fake's listLive answers with the rows inserted so far, so a saved
// event's chip appearing proves the refresh happened.

type Writes = {
  insert: Mock<EventsRepo["insert"]>;
  update: Mock<EventsRepo["update"]>;
  remove: Mock<EventsRepo["remove"]>;
  restore: Mock<EventsRepo["restore"]>;
};

let rows: Event[];
let writes: Writes;

function actionsOver(store: EventsStore): EventActions {
  const settle = async (pending: Promise<Result<Event>>) => {
    const result = await pending;
    if (result.status === "ok") await store.refresh();
    return result;
  };
  return {
    createEvent: (input) => settle(writes.insert(input)),
    updateEvent: (id, patch, at) => settle(writes.update(id, patch, at)),
    // CAL-013 Block 3: hide at once, then remove; ok refreshes, then reveals.
    removeEvent: async (event) => {
      const reveal = store.hide(event.id);
      const result = await writes.remove(event.id, event.updatedAt);
      if (result.status === "ok") await store.refresh();
      reveal();
      return result;
    },
    restoreEvent: (deleted) =>
      settle(writes.restore(deleted.id, deleted.updatedAt)),
  };
}

function useWrites(initial: Event[] = []): void {
  rows = [...initial];
  eventsRepo.listLive.mockImplementation(async () => ({
    status: "ok",
    rows: [...rows],
  }));
  writes = {
    insert: vi.fn<EventsRepo["insert"]>(async (input: NewEvent) => {
      serial += 1;
      const row: Event = {
        ...input,
        id: `20000000-0000-4000-8000-${String(serial).padStart(12, "0")}`,
        deletedAt: null,
        createdAt: STAMP,
        updatedAt: STAMP,
      };
      rows.push(row);
      return { status: "ok", row };
    }),
    update: vi.fn<EventsRepo["update"]>(async (id, patch) => {
      const index = rows.findIndex((r) => r.id === id);
      const row = { ...(rows[index] as Event), ...patch };
      rows[index] = row;
      return { status: "ok", row };
    }),
    // CAL-013: the soft delete and its undo, each stamping a new token.
    remove: vi.fn<EventsRepo["remove"]>(async (id) =>
      stampRow(id, { deletedAt: nextToken() }),
    ),
    restore: vi.fn<EventsRepo["restore"]>(async (id) =>
      stampRow(id, { deletedAt: null }),
    ),
  };
}

let version = 0;

/** A fresh updated_at token, distinct from STAMP and from every other. */
function nextToken(): string {
  version += 1;
  return `2026-10-20T10:00:00.${String(version).padStart(6, "0")}+00:00`;
}

/** Applies `patch` to the row `id` with a new token, as the server would. */
function stampRow(id: string, patch: Partial<Event>): Result<Event> {
  const index = rows.findIndex((r) => r.id === id);
  const row: Event = {
    ...(rows[index] as Event),
    ...patch,
    updatedAt: nextToken(),
  };
  rows[index] = row;
  return { status: "ok", row };
}

function renderSheetPage(path: string, now: Date = NOW) {
  const user = userEvent.setup();
  const kinds: KindsStore = createKindsStore(kindsRepo);
  const events: EventsStore = createEventsStore(eventsRepo);
  const page = (
    <CalendarPage
      kinds={kinds}
      events={events}
      overrides={overridesStoreOf()}
      now={() => now}
      actions={actionsOver(events)}
    />
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <header>
        <CalendarToolbar now={() => now} />
      </header>
      <main>
        <Routes>
          <Route path="/" element={page} />
          <Route path="/month/:ym" element={page} />
          <Route path="/week/:date" element={page} />
          <Route path="/day/:date" element={page} />
        </Routes>
      </main>
      <RouteFocus />
      <Where />
    </MemoryRouter>,
  );
  return { user, events };
}

const titleInput = () => screen.getByRole("textbox", { name: "Title" });
const dateField = (label: string) => screen.getByLabelText(label);

async function expectNewAllDay(date: string): Promise<void> {
  const dialog = await screen.findByRole("dialog", { name: "New event" });
  await waitFor(() => expect(titleInput()).toHaveFocus());
  expect(
    within(dialog).getByRole("switch", { name: "All day" }),
  ).toHaveAttribute("aria-checked", "true");
  expect(dateField("Start date")).toHaveValue(date);
  expect(dateField("End date")).toHaveValue(date);
  expect(screen.queryByLabelText("Start time")).toBeNull();
}

async function expectNewTimed(
  date: string,
  start: string,
  end: string,
): Promise<void> {
  const dialog = await screen.findByRole("dialog", { name: "New event" });
  await waitFor(() => expect(titleInput()).toHaveFocus());
  expect(
    within(dialog).getByRole("switch", { name: "All day" }),
  ).toHaveAttribute("aria-checked", "false");
  expect(dateField("Start date")).toHaveValue(date);
  expect(dateField("Start time")).toHaveValue(start);
  expect(dateField("End date")).toHaveValue(date);
  expect(dateField("End time")).toHaveValue(end);
}

const swim15 = () =>
  timed("Swim", new Date(2026, 9, 15, 7, 0), new Date(2026, 9, 15, 8, 0));

describe("opening a new event from the month (CAL-012 AC-1, Block 7, PO decision 4)", () => {
  it.each([1280, 768])(
    'at %ipx a click on an empty 15 October opens "New event", all day on the 15th, Title focused, and stays on the month',
    async (width) => {
      media.set({ width });
      useWrites();
      const { user } = renderSheetPage("/month/2026-10");
      const grid = await settledGrid("October 2026");
      await user.click(monthCell(grid, "Thursday 15 October"));
      await expectNewAllDay("2026-10-15");
      expect(at()).toBe("at /month/2026-10");
    },
  );

  it.each(["{Enter}", " "])(
    '%j on the focused, empty 14 October opens "New event" all day on the 14th',
    async (key) => {
      useWrites();
      const { user } = renderSheetPage("/month/2026-10");
      const grid = await settledGrid("October 2026");
      monthCell(grid, "Wednesday 14 October").focus();
      await user.keyboard(key);
      await expectNewAllDay("2026-10-14");
    },
  );

  it("a click on 15 October WITH events opens /day/2026-10-15 instead, and no sheet", async () => {
    useWrites([swim15()]);
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" });
    await user.click(monthCell(grid, "Thursday 15 October"));
    await waitFor(() => expect(at()).toBe("at /day/2026-10-15"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ArrowRight to 15 October (with events), then Enter, opens its day view", async () => {
    useWrites([swim15()]);
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" });
    monthCell(grid, "Wednesday 14 October").focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(monthCell(grid, "Thursday 15 October")).toHaveFocus(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(at()).toBe("at /day/2026-10-15"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it('the empty month\'s "or add an event" opens "New event" all day on the selected day', async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    await settledGrid("October 2026");
    await user.click(
      await screen.findByRole("button", { name: "or add an event" }),
    );
    await expectNewAllDay("2026-10-14");
  });

  it("on the phone a tap on an empty day only selects it; the day list's Add opens the sheet for it", async () => {
    media.set({ width: 375 });
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    expect(monthCell(grid, "Thursday 15 October")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    const list = await screen.findByRole("region", {
      name: "Events on Thu 15 Oct",
    });
    await user.click(within(list).getByRole("button", { name: "Add" }));
    await expectNewAllDay("2026-10-15");
  });

  it("on the phone a tap on a day with events selects it and stays on the month", async () => {
    media.set({ width: 375 });
    useWrites([swim15()]);
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    await screen.findByRole("region", { name: "Events on Thu 15 Oct" });
    expect(at()).toBe("at /month/2026-10");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Not vacuous: the day list's chip does open the sheet on the phone.
    await user.click(screen.getByRole("button", { name: /^Swim, / }));
    await screen.findByRole("dialog", { name: "Edit event: Swim" });
  });
});

describe("opening a new event from a time grid (CAL-012 AC-1, Block 7)", () => {
  it('a click on Thursday 15 October, 14:00 in the week opens a 1-hour "New event" 14:00 - 15:00', async () => {
    useWrites();
    const { user } = renderSheetPage("/week/2026-10-14");
    const grid = await settledGrid("Week of 12 October 2026");
    await user.click(
      within(grid).getByRole("gridcell", {
        name: "Thursday 15 October, 14:00",
      }),
    );
    await expectNewTimed("2026-10-15", "14:00", "15:00");
    expect(at()).toBe("at /week/2026-10-14");
  });

  it("Enter on the week's tab stop - the selected day's 09:00 - opens 09:00 - 10:00 on that day", async () => {
    useWrites();
    const { user } = renderSheetPage("/week/2026-10-14");
    const grid = await settledGrid("Week of 12 October 2026");
    const stop = within(grid).getByRole("gridcell", {
      name: "Wednesday 14 October, 09:00",
    });
    expect(stop).toHaveAttribute("tabindex", "0");
    stop.focus();
    await user.keyboard("{Enter}");
    await expectNewTimed("2026-10-14", "09:00", "10:00");
  });

  it("a click on 23:00 in the day view ends at midnight the next day", async () => {
    useWrites();
    const { user } = renderSheetPage("/day/2026-10-14");
    const grid = await settledGrid("Wednesday 14 October 2026");
    await user.click(
      within(grid).getByRole("gridcell", {
        name: "Wednesday 14 October, 23:00",
      }),
    );
    await screen.findByRole("dialog", { name: "New event" });
    expect(dateField("Start date")).toHaveValue("2026-10-14");
    expect(dateField("Start time")).toHaveValue("23:00");
    expect(dateField("End date")).toHaveValue("2026-10-15");
    expect(dateField("End time")).toHaveValue("00:00");
  });
});

describe("N opens a new all-day event on the selected day (CAL-012 AC-1, PO decision 3)", () => {
  it.each(["n", "N"])(
    '%s on the month opens "New event" all day on today, the selection',
    async (key) => {
      useWrites();
      const { user } = renderSheetPage("/month/2026-10");
      await settledGrid("October 2026");
      await user.keyboard(key);
      await expectNewAllDay("2026-10-14");
    },
  );

  it("after ArrowRight to 15 October, n opens it on the 15th", async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    monthCell(grid, "Wednesday 14 October").focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(monthCell(grid, "Thursday 15 October")).toHaveFocus(),
    );
    await user.keyboard("n");
    await expectNewAllDay("2026-10-15");
  });

  it("n in the week of a selected 16 October opens it all day on the 16th", async () => {
    useWrites();
    const { user } = renderSheetPage("/week/2026-10-16");
    await settledGrid("Week of 12 October 2026");
    await user.keyboard("n");
    await expectNewAllDay("2026-10-16");
  });

  it("n typed into the sheet's Title is a letter: one sheet, the title reads it", async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    await settledGrid("October 2026");
    await user.keyboard("n");
    await expectNewAllDay("2026-10-14");
    await user.keyboard("Run n");
    expect(titleInput()).toHaveValue("Run n");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("Ctrl+N is not N: no sheet; the bare key then opens one", async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    await settledGrid("October 2026");
    await user.keyboard("{Control>}n{/Control}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard("n");
    await screen.findByRole("dialog", { name: "New event" });
  });
});

describe("opening an existing event (CAL-012 AC-5, Block 7)", () => {
  it('a click on a month chip opens "Edit event: Swim" with Close focused - and does not open the day view', async () => {
    useWrites([swim15()]);
    const { user } = renderSheetPage("/month/2026-10");
    const chip = await screen.findByRole("button", {
      name: "Swim, Gym, 07:00 to 08:00",
    });
    await user.click(chip);
    await screen.findByRole("dialog", { name: "Edit event: Swim" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveFocus(),
    );
    expect(titleInput()).toHaveValue("Swim");
    expect(at()).toBe("at /month/2026-10");
  });

  it('a click on a week block opens "Edit event: Swim"', async () => {
    useWrites([swim15()]);
    const { user } = renderSheetPage("/week/2026-10-14");
    await user.click(
      await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Edit event: Swim" }),
    ).toBeInTheDocument();
  });

  it("a view key pressed on the sheet's focused Close does not switch view", async () => {
    useWrites([swim15()]);
    const { user } = renderSheetPage("/week/2026-10-14");
    await user.click(
      await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" }),
    );
    const close = await screen.findByRole("button", { name: "Close" });
    await waitFor(() => expect(close).toHaveFocus());
    await user.keyboard("m");
    expect(at()).toBe("at /week/2026-10-14");
    expect(
      screen.getByRole("dialog", { name: "Edit event: Swim" }),
    ).toBeInTheDocument();
  });

  it("saving a title change sends updateEvent with just the title, and the chip follows", async () => {
    const swim = swim15();
    useWrites([swim]);
    const { user } = renderSheetPage("/month/2026-10");
    await user.click(
      await screen.findByRole("button", { name: "Swim, Gym, 07:00 to 08:00" }),
    );
    await screen.findByRole("dialog", { name: "Edit event: Swim" });
    await user.type(titleInput(), " laps");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(writes.update).toHaveBeenCalledTimes(1);
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { title: "Swim laps" },
      STAMP,
    ]);
    expect(
      await screen.findByRole("button", {
        name: "Swim laps, Gym, 07:00 to 08:00",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("saving and closing through the page (CAL-012 AC-4, AC-6, Block 7)", () => {
  // Rewritten in CAL-121's RED (Blocks 2 and 4; not on the Contract's Block
  // 10 list, found by RED's re-search): the new event is stored at UTC
  // midnights with its date and the device's zone, and the page places what
  // it stored on 15 October alone - on a device west of UTC, where the stored
  // instants read by themselves would also cover 14 October.
  it("a new event saved from an empty 15 October on a device in Los Angeles is stored dated 15 Oct at UTC midnights, appears as its chip on 15 October alone, and the sheet closes", async () => {
    await zoned("America/Los_Angeles", async () => {
      useWrites();
      const { user } = renderSheetPage("/month/2026-10");
      const grid = await settledGrid("October 2026");
      await user.click(monthCell(grid, "Thursday 15 October"));
      await screen.findByRole("dialog", { name: "New event" });
      await user.type(titleInput(), "Hotel");
      await user.click(screen.getByRole("button", { name: "Save" }));
      expect(writes.insert).toHaveBeenCalledTimes(1);
      expect(writes.insert.mock.calls[0]?.[0]).toStrictEqual({
        title: "Hotel",
        kindId: GYM.id,
        startsAt: new Date("2026-10-15T00:00:00.000Z"),
        endsAt: new Date("2026-10-16T00:00:00.000Z"),
        allDay: true,
        location: null,
        notes: null,
        origin: "manual",
        recurrence: null,
        captureJobId: null,
        startDate: "2026-10-15",
        endDate: "2026-10-15",
        startTz: "America/Los_Angeles",
        endTz: "America/Los_Angeles",
      });
      expect(
        await within(monthCell(grid, "Thursday 15 October")).findByRole(
          "button",
          { name: "Hotel, Gym, all day" },
        ),
      ).toBeInTheDocument();
      expect(
        within(monthCell(grid, "Wednesday 14 October")).queryByRole("button", {
          name: "Hotel, Gym, all day",
        }),
      ).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(localStorage.getItem("cc.lastKind")).toBe(GYM.id);
    });
  });

  it("a slot event saved in the week appears as its block", async () => {
    useWrites();
    const { user } = renderSheetPage("/week/2026-10-14");
    const grid = await settledGrid("Week of 12 October 2026");
    await user.click(
      within(grid).getByRole("gridcell", { name: "Friday 16 October, 18:00" }),
    );
    await screen.findByRole("dialog", { name: "New event" });
    await user.type(titleInput(), "Lift");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByRole("button", { name: "Lift, Gym, 18:00 to 19:00" }),
    ).toBeInTheDocument();
  });

  it("Close on a clean sheet returns focus to the month cell that opened it", async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    await screen.findByRole("dialog", { name: "New event" });
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(monthCell(grid, "Thursday 15 October")).toHaveFocus(),
    );
  });

  it("Close on a clean edit returns focus to the chip that opened it", async () => {
    useWrites([swim15()]);
    const { user } = renderSheetPage("/week/2026-10-14");
    const chip = await screen.findByRole("button", {
      name: "Swim, Gym, 07:00 to 08:00",
    });
    await user.click(chip);
    await screen.findByRole("dialog", { name: "Edit event: Swim" });
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(chip).toHaveFocus());
  });

  it('a dirty sheet asks "Discard changes?" before closing; Discard closes it and saves nothing', async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    await screen.findByRole("dialog", { name: "New event" });
    await user.type(titleInput(), "Hotel");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(writes.insert).not.toHaveBeenCalled();
  });
});

// CAL-013 Contract, Block 8 (AC-2 to AC-5 through the page). The same
// stand-in shell and fake stores, now inside <ToastProvider> with its
// <ToastHost> (as AppShell mounts them), over actionsOver - whose removeEvent
// and restoreEvent follow Block 3 - and a repository fake whose every write
// stamps a NEW updated_at token, so "the moved row's token" and "the deleted
// row's token" are observably different from the original STAMP. Pointer
// drags go through fireEvent (jsdom has no elementFromPoint: the pointerup
// is dispatched on the target cell, story Notes). MECHANICAL: the copy is
// voice.md's, the instants Block 1's arithmetic, the keys accessibility.md's.

/** useWrites, with update stamping a new token as the server does. */
function useMoves(initial: Event[]): void {
  useWrites(initial);
  writes.update.mockImplementation(async (id, patch) => stampRow(id, patch));
}

function renderUndoPage(
  path: string,
  now: Date = NOW,
  /** CAL-024 Block 11: lets a case wrap the actions in spies. */
  wrap: (actions: EventActions) => EventActions = (a) => a,
  /** CAL-045 Block 3: the sheet's door to the outbox; absent → the page's default. */
  sheetSync?: SheetSync,
) {
  const user = userEvent.setup();
  const kinds: KindsStore = createKindsStore(kindsRepo);
  const events: EventsStore = createEventsStore(eventsRepo);
  const page = (
    <CalendarPage
      kinds={kinds}
      events={events}
      overrides={overridesStoreOf()}
      now={() => now}
      actions={wrap(actionsOver(events))}
      sheetSync={sheetSync}
    />
  );
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <header>
          <CalendarToolbar now={() => now} />
        </header>
        <main>
          <Routes>
            <Route path="/" element={page} />
            <Route path="/month/:ym" element={page} />
            <Route path="/week/:date" element={page} />
            <Route path="/day/:date" element={page} />
          </Routes>
        </main>
        <RouteFocus />
        <Where />
      </MemoryRouter>
      <ToastHost />
    </ToastProvider>,
  );
  return { user, events };
}

/** Drag `chip` 40 px and release it over `target`. */
function dragTo(chip: HTMLElement, target: Element): void {
  fireEvent.pointerDown(chip, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(document, { clientX: 140, clientY: 100 });
  fireEvent.pointerUp(target, { clientX: 140, clientY: 100 });
}

/** The toast's text, exactly, with its Undo button. */
async function expectUndoToast(text: string): Promise<void> {
  const status = screen.getByRole("status");
  expect(await within(status).findByText(text)).toBeInTheDocument();
  expect(
    within(status).getByRole("button", { name: "Undo" }),
  ).toBeInTheDocument();
}

async function expectSaveAlert(): Promise<void> {
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Couldn't save. Try again.");
}

/** A repository write the test releases by hand. */
function heldWrite(): {
  promise: Promise<Result<Event>>;
  release: (r: Result<Event>) => void;
} {
  let release: (r: Result<Event>) => void = () => {};
  const promise = new Promise<Result<Event>>((done) => {
    release = done;
  });
  return { promise, release };
}

const tokenOf = (id: string) => rows.find((r) => r.id === id)?.updatedAt;

/** The focused element is the chip of event `id`, named `name`. */
function expectFocusedChip(id: string, name: string): void {
  const active = document.activeElement;
  expect(active).toHaveAttribute("data-event-id", id);
  expect(active).toHaveAttribute("aria-label", name);
}

/** Local time on a day of October 2026. */
const oct = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 9, date, hour, minute);

/** An all-day "Hotel" on 15 October alone. */
function hotel15(): Event {
  return {
    ...swim15(),
    title: "Hotel",
    allDay: true,
    startsAt: oct(15),
    endsAt: oct(16),
  };
}

const SWIM_NAME = "Swim, Gym, 07:00 to 08:00";
const swimChip = () => screen.findByRole("button", { name: SWIM_NAME });
const undoButton = () =>
  within(screen.getByRole("status")).getByRole("button", { name: "Undo" });

/** Lets a write that should not happen have its chance to. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

describe("N and the day list's Add return focus to their opener (CAL-042 AC-4)", () => {
  it('n on a focused "Thursday 15 October", then Close on the clean sheet, puts focus back on that cell', async () => {
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    const fifteenth = monthCell(grid, "Thursday 15 October");
    fifteenth.focus();
    expect(fifteenth).toHaveFocus();
    await user.keyboard("n");
    await screen.findByRole("dialog", { name: "New event" });
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(monthCell(grid, "Thursday 15 October")).toHaveFocus(),
    );
  });

  it("on the phone, the day list's Add, then Close on the clean sheet, puts focus back on Add", async () => {
    media.set({ width: 375 });
    useWrites();
    const { user } = renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await user.click(monthCell(grid, "Thursday 15 October"));
    const list = await screen.findByRole("region", {
      name: "Events on Thu 15 Oct",
    });
    expect(
      within(list).getByText("No events on Thu 15 Oct"),
    ).toBeInTheDocument();
    const add = within(list).getByRole("button", { name: "Add" });
    await user.click(add);
    await screen.findByRole("dialog", { name: "New event" });
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(add).toHaveFocus());
  });
});

describe("a dropped chip moves its event (CAL-013 AC-2, Block 8)", () => {
  it("a month chip dropped on 20 October keeps its time: update(id, 20 Oct 07:00 - 08:00, its token), no sheet, and the Moved toast with Undo", async () => {
    const swim = swim15();
    useMoves([swim]);
    renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    const chip = await swimChip();
    dragTo(chip, monthCell(grid, "Tuesday 20 October"));
    // The click a browser fires on the chip after a drag is swallowed.
    fireEvent.click(chip);
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(20, 7), endsAt: oct(20, 8) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Tue 20 Oct, 07:00");
    expect(
      await within(monthCell(grid, "Tuesday 20 October")).findByRole("button", {
        name: SWIM_NAME,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(at()).toBe("at /month/2026-10");
  });

  it('a week block dropped on Wednesday 14 October, 10:00 starts at that slot: "Moved to Wed 14 Oct, 10:00"', async () => {
    const swim = swim15();
    useMoves([swim]);
    renderUndoPage("/week/2026-10-14");
    const grid = await settledGrid("Week of 12 October 2026");
    dragTo(
      await swimChip(),
      within(grid).getByRole("gridcell", {
        name: "Wednesday 14 October, 10:00",
      }),
    );
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(14, 10), endsAt: oct(14, 11) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Wed 14 Oct, 10:00");
    expect(
      await screen.findByRole("button", { name: "Swim, Gym, 10:00 to 11:00" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it('an all-day chip dropped on 17 October: [17 Oct, 18 Oct), "Moved to Sat 17 Oct"', async () => {
    const hotel = hotel15();
    useMoves([hotel]);
    renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(
      await screen.findByRole("button", { name: "Hotel, Gym, all day" }),
      monthCell(grid, "Saturday 17 October"),
    );
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      hotel.id,
      { startsAt: oct(17), endsAt: oct(18) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Sat 17 Oct");
  });

  it("an all-day chip dropped on a week slot stays all-day on that day: exactly { startsAt: 16 Oct, endsAt: 17 Oct } (PO decision 2)", async () => {
    const hotel = hotel15();
    useMoves([hotel]);
    renderUndoPage("/week/2026-10-14");
    const grid = await settledGrid("Week of 12 October 2026");
    dragTo(
      await screen.findByRole("button", { name: "Hotel, Gym, all day" }),
      within(grid).getByRole("gridcell", { name: "Friday 16 October, 14:00" }),
    );
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      hotel.id,
      { startsAt: oct(16), endsAt: oct(17) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Fri 16 Oct");
  });

  it("a chip dropped back on its own day writes nothing and toasts nothing; dropped on another day it does", async () => {
    const swim = swim15();
    useMoves([swim]);
    renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Thursday 15 October"));
    await settle();
    expect(writes.update).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
    dragTo(await swimChip(), monthCell(grid, "Friday 16 October"));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
  });

  it("with no ToastProvider above the page a drop still moves the event, and nothing throws", async () => {
    const swim = swim15();
    useMoves([swim]);
    renderSheetPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    expect(
      await within(monthCell(grid, "Tuesday 20 October")).findByRole("button", {
        name: SWIM_NAME,
      }),
    ).toBeInTheDocument();
    expect(writes.update).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it('a refused move shows "Couldn\'t save. Try again." as an alert, and the chip stays where it was', async () => {
    const swim = swim15();
    useMoves([swim]);
    writes.update.mockResolvedValueOnce({ status: "conflict" });
    renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    await expectSaveAlert();
    expect(writes.update).toHaveBeenCalledTimes(1);
    expect(
      within(monthCell(grid, "Thursday 15 October")).getByRole("button", {
        name: SWIM_NAME,
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("status")).queryByRole("button", {
        name: "Undo",
      }),
    ).toBeNull();
  });
});

describe("moving and resizing from the keyboard (CAL-013 AC-3, Block 8)", () => {
  it("Alt+→ on a focused month chip moves it one day later, keeps focus on it and leaves the selection on 14 October", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(16, 7), endsAt: oct(16, 8) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Fri 16 Oct, 07:00");
    await waitFor(() => expectFocusedChip(swim.id, SWIM_NAME));
    expect(
      monthCell(grid, "Friday 16 October").contains(document.activeElement),
    ).toBe(true);
    expect(monthCell(grid, "Wednesday 14 October")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(at()).toBe("at /month/2026-10");
  });

  it("Alt+↓ on a focused month chip moves it a week later (PO decision 3)", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(22, 7), endsAt: oct(22, 8) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Thu 22 Oct, 07:00");
  });

  it("Alt+Shift+↓ on a month chip does nothing; Alt+← then moves it a day earlier", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
    await settle();
    expect(writes.update).not.toHaveBeenCalled();
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]?.[1]).toStrictEqual({
      startsAt: oct(14, 7),
      endsAt: oct(14, 8),
    });
  });

  it('Alt+↓ on a focused week block moves it 15 minutes later: "Moved to Thu 15 Oct, 07:15", focus kept', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(15, 7, 15), endsAt: oct(15, 8, 15) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Thu 15 Oct, 07:15");
    await waitFor(() =>
      expectFocusedChip(swim.id, "Swim, Gym, 07:15 to 08:15"),
    );
  });

  it('Alt+Shift+↓ on a week block 10:00 - 11:15 lengthens it to 11:30: "Now ends at 11:30" with Undo', async () => {
    const swim = timed("Swim", oct(15, 10), oct(15, 11, 15));
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (
      await screen.findByRole("button", { name: "Swim, Gym, 10:00 to 11:15" })
    ).focus();
    await user.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(15, 10), endsAt: oct(15, 11, 30) },
      STAMP,
    ]);
    await expectUndoToast("Now ends at 11:30");
    expect(
      await screen.findByRole("button", { name: "Swim, Gym, 10:00 to 11:30" }),
    ).toBeInTheDocument();
  });

  it("Alt+Shift+↑ on a 15-minute block does nothing; Alt+Shift+↓ then lengthens it", async () => {
    const swim = timed("Swim", oct(15, 10), oct(15, 10, 15));
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (
      await screen.findByRole("button", { name: "Swim, Gym, 10:00 to 10:15" })
    ).focus();
    await user.keyboard("{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}");
    await settle();
    expect(writes.update).not.toHaveBeenCalled();
    await user.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]?.[1]).toStrictEqual({
      startsAt: oct(15, 10),
      endsAt: oct(15, 10, 30),
    });
  });

  it("Alt+→ on a week block moves it a day, and focus follows it into Friday's column", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]?.[1]).toStrictEqual({
      startsAt: oct(16, 7),
      endsAt: oct(16, 8),
    });
    await waitFor(() => expectFocusedChip(swim.id, SWIM_NAME));
    expect(
      document.activeElement?.closest('[data-day="2026-10-16"]'),
    ).not.toBeNull();
  });

  it('Alt+↓ on an all-day chip in the week does nothing; Alt+→ then moves it a day: "Moved to Fri 16 Oct"', async () => {
    const hotel = hotel15();
    useMoves([hotel]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (
      await screen.findByRole("button", { name: "Hotel, Gym, all day" })
    ).focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await settle();
    expect(writes.update).not.toHaveBeenCalled();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]?.[1]).toStrictEqual({
      startsAt: oct(16),
      endsAt: oct(17),
    });
    await expectUndoToast("Moved to Fri 16 Oct");
  });
});

// CAL-041 Contract, Block 3 (AC-2 to AC-6). The keyboard moves CAL-013's
// cases left unpinned: Alt+↑ in the month and in a time grid, an all-day
// Alt+↑ in a time grid, focus after a SECOND move, and a move into a week
// that is not rendered. MECHANICAL: instants from oct(), copy from voice.md.
describe("keyboard moves up, and focus after a move (CAL-041 AC-2 to AC-6)", () => {
  it('Alt+↑ on a focused month chip moves it a week earlier: update(id, 8 Oct 07:00 - 08:00, its token), "Moved to Thu 8 Oct, 07:00", focus on it in 8 October', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(8, 7), endsAt: oct(8, 8) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Thu 8 Oct, 07:00");
    await waitFor(() => expectFocusedChip(swim.id, SWIM_NAME));
    expect(
      monthCell(grid, "Thursday 8 October").contains(document.activeElement),
    ).toBe(true);
  });

  it('Alt+↑ on a focused week block moves it 15 minutes earlier, duration kept: 06:45 - 07:45, "Moved to Thu 15 Oct, 06:45"', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(15, 6, 45), endsAt: oct(15, 7, 45) },
      STAMP,
    ]);
    await expectUndoToast("Moved to Thu 15 Oct, 06:45");
  });

  it("Alt+↑ on an all-day chip in the week writes nothing and toasts nothing; Alt+→ then moves it", async () => {
    const hotel = hotel15();
    useMoves([hotel]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (
      await screen.findByRole("button", { name: "Hotel, Gym, all day" })
    ).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await settle();
    expect(writes.update).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).not.toHaveTextContent("Moved to");
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]?.[1]).toStrictEqual({
      startsAt: oct(16),
      endsAt: oct(17),
    });
  });

  it("Alt+→ twice on a month chip: focus is on the moved chip after each move, in 16 and then 17 October", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    await waitFor(() => expectFocusedChip(swim.id, SWIM_NAME));
    expect(
      monthCell(grid, "Friday 16 October").contains(document.activeElement),
    ).toBe(true);
    const movedToken = tokenOf(swim.id);
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update.mock.calls[1]).toStrictEqual([
      swim.id,
      { startsAt: oct(17, 7), endsAt: oct(17, 8) },
      movedToken,
    ]);
    // The second focus request: the constant-reducer mutant fails here.
    await waitFor(() => expectFocusedChip(swim.id, SWIM_NAME));
    expect(
      monthCell(grid, "Saturday 17 October").contains(document.activeElement),
    ).toBe(true);
  });

  it("Alt+→ on a Sunday block moves it out of the visible week: update to 19 Oct, the week grid still rendered, nothing thrown or logged", async () => {
    const swim = timed("Swim", oct(18, 7), oct(18, 8));
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (await swimChip()).focus();
    const errors = vi.spyOn(console, "error");
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    expect(writes.update.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: oct(19, 7), endsAt: oct(19, 8) },
      STAMP,
    ]);
    await settle();
    expect(
      screen.getByRole("grid", { name: "Week of 12 October 2026" }),
    ).toBeInTheDocument();
    expect(errors.mock.calls.flat().some((a) => a instanceof Error)).toBe(
      false,
    );
    errors.mockRestore();
  });
});

describe("deleting (CAL-013 AC-4, Block 8)", () => {
  it('the sheet\'s "Delete Swim": the chip is gone while remove is still pending, then "Deleted Swim" with Undo', async () => {
    const swim = swim15();
    useMoves([swim]);
    const pending = heldWrite();
    writes.remove.mockReturnValueOnce(pending.promise);
    const { user } = renderUndoPage("/month/2026-10");
    await settledGrid("October 2026");
    await user.click(await swimChip());
    await screen.findByRole("dialog", { name: "Edit event: Swim" });
    await user.click(screen.getByRole("button", { name: "Delete Swim" }));
    expect(screen.queryByRole("button", { name: SWIM_NAME })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes.remove).toHaveBeenCalledTimes(1);
    expect(writes.remove.mock.calls[0]).toStrictEqual([swim.id, STAMP]);
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
    await act(async () => {
      pending.release(stampRow(swim.id, { deletedAt: nextToken() }));
    });
    await expectUndoToast("Deleted Swim");
    expect(screen.queryByRole("button", { name: SWIM_NAME })).toBeNull();
  });

  it('Delete on a focused month chip: gone at once, remove(id, token), "Deleted Swim", focus on the cell that held it', async () => {
    const swim = swim15();
    useMoves([swim]);
    const pending = heldWrite();
    writes.remove.mockReturnValueOnce(pending.promise);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Delete}");
    expect(screen.queryByRole("button", { name: SWIM_NAME })).toBeNull();
    expect(writes.remove.mock.calls[0]).toStrictEqual([swim.id, STAMP]);
    await waitFor(() =>
      expect(monthCell(grid, "Thursday 15 October")).toHaveFocus(),
    );
    await act(async () => {
      pending.release(stampRow(swim.id, { deletedAt: nextToken() }));
    });
    await expectUndoToast("Deleted Swim");
  });

  it("Delete on a focused week block moves focus to the grid's tab stop, Wednesday 14 October, 09:00", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    const grid = await settledGrid("Week of 12 October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Delete}");
    expect(screen.queryByRole("button", { name: SWIM_NAME })).toBeNull();
    await waitFor(() =>
      expect(
        within(grid).getByRole("gridcell", {
          name: "Wednesday 14 October, 09:00",
        }),
      ).toHaveFocus(),
    );
    await expectUndoToast("Deleted Swim");
    expect(writes.remove).toHaveBeenCalledTimes(1);
  });

  it('a refused delete brings the chip back and shows "Couldn\'t save. Try again."', async () => {
    const swim = swim15();
    useMoves([swim]);
    writes.remove.mockResolvedValueOnce({ status: "offline" });
    const { user } = renderUndoPage("/month/2026-10");
    await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Delete}");
    await expectSaveAlert();
    expect(writes.remove).toHaveBeenCalledTimes(1);
    expect(await swimChip()).toBeInTheDocument();
  });
});

describe("undo (CAL-013 AC-5, Block 8)", () => {
  // The deferred verification's target (story, Deferred verifications): with
  // the page's move-undo mutated to write the MOVED span, this must fail.
  it("Undo after a drop calls update with the previous span and the moved row's token", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    await expectUndoToast("Moved to Tue 20 Oct, 07:00");
    const movedToken = tokenOf(swim.id);
    expect(movedToken).not.toBe(STAMP);
    await user.click(undoButton());
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update.mock.calls[1]).toStrictEqual([
      swim.id,
      { startsAt: oct(15, 7), endsAt: oct(15, 8) },
      movedToken,
    ]);
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).not.toHaveTextContent("Moved to");
  });

  it("Ctrl+Z after Alt+→ in the month moves it back, with the moved row's token", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await expectUndoToast("Moved to Fri 16 Oct, 07:00");
    const movedToken = tokenOf(swim.id);
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update.mock.calls[1]).toStrictEqual([
      swim.id,
      { startsAt: oct(15, 7), endsAt: oct(15, 8) },
      movedToken,
    ]);
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
  });

  it("Undo after a resize puts the end back at 11:15, with the resized row's token", async () => {
    const swim = timed("Swim", oct(15, 10), oct(15, 11, 15));
    useMoves([swim]);
    const { user } = renderUndoPage("/week/2026-10-14");
    await settledGrid("Week of 12 October 2026");
    (
      await screen.findByRole("button", { name: "Swim, Gym, 10:00 to 11:15" })
    ).focus();
    await user.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
    await expectUndoToast("Now ends at 11:30");
    const resizedToken = tokenOf(swim.id);
    await user.click(undoButton());
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update.mock.calls[1]).toStrictEqual([
      swim.id,
      { startsAt: oct(15, 10), endsAt: oct(15, 11, 15) },
      resizedToken,
    ]);
    expect(
      await screen.findByRole("button", { name: "Swim, Gym, 10:00 to 11:15" }),
    ).toBeInTheDocument();
  });

  it("Undo after a chip delete calls restore with the deleted row's token, and the chip is back", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Delete}");
    await expectUndoToast("Deleted Swim");
    const deletedToken = tokenOf(swim.id);
    expect(deletedToken).not.toBe(STAMP);
    await user.click(undoButton());
    await waitFor(() => expect(writes.restore).toHaveBeenCalledTimes(1));
    expect(writes.restore.mock.calls[0]).toStrictEqual([swim.id, deletedToken]);
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
    expect(rows.find((r) => r.id === swim.id)?.deletedAt).toBeNull();
  });

  it("Ctrl+Z after the sheet's Delete restores the event", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    await settledGrid("October 2026");
    await user.click(await swimChip());
    await screen.findByRole("dialog", { name: "Edit event: Swim" });
    await user.click(screen.getByRole("button", { name: "Delete Swim" }));
    await expectUndoToast("Deleted Swim");
    const deletedToken = tokenOf(swim.id);
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(writes.restore).toHaveBeenCalledTimes(1));
    expect(writes.restore.mock.calls[0]).toStrictEqual([swim.id, deletedToken]);
    expect(await swimChip()).toBeInTheDocument();
  });

  it("an undo runs once: Ctrl+Z after Undo writes nothing more", async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    await expectUndoToast("Moved to Tue 20 Oct, 07:00");
    await user.click(undoButton());
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    await user.keyboard("{Control>}z{/Control}");
    await settle();
    expect(writes.update).toHaveBeenCalledTimes(2);
  });

  it('a refused undo shows "Couldn\'t save. Try again."', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    await expectUndoToast("Moved to Tue 20 Oct, 07:00");
    writes.update.mockResolvedValueOnce({ status: "conflict" });
    await user.click(undoButton());
    await expectSaveAlert();
  });
});

// CAL-041 Contract, Block 3 (AC-1, AC-7). A successful undo shows no alert -
// each case also shows the undo landed, so the absence is not vacuous - and
// the page's own once() holds an undo to one write when the toast's Undo
// click and a Ctrl+Z reach the action before React re-renders.
// CAL-121 Contract, Block 7 (AC-5, "when it is saved": the patch the page
// writes). A DATED all-day event moved by drag or by keyboard is written as
// spanPatch(span): exactly its new dates and their UTC midnights; the Undo
// writes spanPatch(event): its original dates and their UTC midnights. The
// process zone is Los Angeles (west of UTC), set here, so a UTC midnight is
// not the device's midnight and today's two-key local-midnight write cannot
// pass. The arithmetic is tested in moveEvent.test.ts, not here. The event is
// held as v1 saved it in Los Angeles (LA midnights) with its dates - a valid
// stored row (Block 0), on one cell before and after Block 2's placement.

const LA_TZ = "America/Los_Angeles";

/** An all-day "Hotel" dated 15 October, v1-shaped, built in the CURRENT zone. */
function datedHotel15(): Event {
  return {
    ...hotel15(),
    startDate: "2026-10-15",
    endDate: "2026-10-15",
    startTz: LA_TZ,
    endTz: LA_TZ,
  };
}

const HOTEL_NAME = "Hotel, Gym, all day";

/** spanPatch's four keys for a one-day event on `date`, `next` the day after. */
const datedWrite = (date: string, next: string) => ({
  startsAt: new Date(`${date}T00:00:00.000Z`),
  endsAt: new Date(`${next}T00:00:00.000Z`),
  startDate: date,
  endDate: date,
});

describe("CAL-121 Block 7: a dated all-day event is moved by its dates (AC-5)", () => {
  it("dropped on 17 October in Los Angeles: update(id, exactly the four keys of spanPatch, its token); Undo writes the original dates and their UTC midnights", async () => {
    await zoned(LA_TZ, async () => {
      const hotel = datedHotel15();
      useMoves([hotel]);
      const { user } = renderUndoPage("/month/2026-10");
      const grid = await settledGrid("October 2026");
      dragTo(
        await screen.findByRole("button", { name: HOTEL_NAME }),
        monthCell(grid, "Saturday 17 October"),
      );
      await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
      expect(writes.update.mock.calls[0]).toStrictEqual([
        hotel.id,
        datedWrite("2026-10-17", "2026-10-18"),
        STAMP,
      ]);
      await expectUndoToast("Moved to Sat 17 Oct");
      expect(
        await within(monthCell(grid, "Saturday 17 October")).findByRole(
          "button",
          { name: HOTEL_NAME },
        ),
      ).toBeInTheDocument();
      expect(
        within(monthCell(grid, "Friday 16 October")).queryByRole("button", {
          name: HOTEL_NAME,
        }),
      ).toBeNull();
      const movedToken = tokenOf(hotel.id);
      await user.click(undoButton());
      await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
      expect(writes.update.mock.calls[1]).toStrictEqual([
        hotel.id,
        datedWrite("2026-10-15", "2026-10-16"),
        movedToken,
      ]);
    });
  });

  it("Alt+→ on its chip in Los Angeles moves it to 16 October by its dates; Ctrl+Z writes 15 October back", async () => {
    await zoned(LA_TZ, async () => {
      const hotel = datedHotel15();
      useMoves([hotel]);
      const { user } = renderUndoPage("/month/2026-10");
      await settledGrid("October 2026");
      (await screen.findByRole("button", { name: HOTEL_NAME })).focus();
      await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
      await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
      expect(writes.update.mock.calls[0]).toStrictEqual([
        hotel.id,
        datedWrite("2026-10-16", "2026-10-17"),
        STAMP,
      ]);
      await expectUndoToast("Moved to Fri 16 Oct");
      const movedToken = tokenOf(hotel.id);
      await user.keyboard("{Control>}z{/Control}");
      await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
      expect(writes.update.mock.calls[1]).toStrictEqual([
        hotel.id,
        datedWrite("2026-10-15", "2026-10-16"),
        movedToken,
      ]);
    });
  });

  // CAL-121 R-3 (diff review round 2, finding 1). A TIMED, non-repeating row
  // can still carry string dates: an all-day series made timed with "All
  // events" keeps them (R-2's first case writes exactly that row), and a v1
  // client making a dated all-day event timed leaves them (0006 step 3 and
  // `eventDated` touch dates only for all-day rows). Its undo must put back
  // its two instants, not its dates' UTC midnights. Chicago (west of UTC,
  // set and asserted by `zoned`): a UTC midnight is 18:00 the day before.
  it("Alt+→ on a timed Swim 15 October 07:00 - 08:00 that still carries dates, in Chicago, then Ctrl+Z: the undo writes exactly its two original instants, no date keys", async () => {
    await zoned(CHICAGO_TZ, async () => {
      const swim: Event = {
        ...swim15(),
        startDate: "2026-10-15",
        endDate: "2026-10-15",
      };
      expect(swim.allDay).toBe(false);
      useMoves([swim]);
      const { user } = renderUndoPage("/month/2026-10");
      await settledGrid("October 2026");
      (await swimChip()).focus();
      await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
      await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
      expect(writes.update.mock.calls[0]).toStrictEqual([
        swim.id,
        { startsAt: oct(16, 7), endsAt: oct(16, 8) },
        STAMP,
      ]);
      await expectUndoToast("Moved to Fri 16 Oct, 07:00");
      const movedToken = tokenOf(swim.id);
      await user.keyboard("{Control>}z{/Control}");
      await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
      expect(writes.update.mock.calls[1]).toStrictEqual([
        swim.id,
        { startsAt: oct(15, 7), endsAt: oct(15, 8) },
        movedToken,
      ]);
    });
  });
});

describe("the undo's outcome, and once-only undo (CAL-041 AC-1, AC-7)", () => {
  /** No alert toast, and no "Couldn't save" text anywhere. */
  function expectNoSaveAlert(): void {
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Couldn't save. Try again.")).toBeNull();
  }

  it('a successful Undo after a drop shows no "Couldn\'t save. Try again." alert', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    await expectUndoToast("Moved to Tue 20 Oct, 07:00");
    await user.click(undoButton());
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
    await settle();
    expectNoSaveAlert();
  });

  it('a successful Ctrl+Z after Alt+→ in the month shows no "Couldn\'t save. Try again." alert', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await expectUndoToast("Moved to Fri 16 Oct, 07:00");
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
    await settle();
    expectNoSaveAlert();
  });

  it('a successful Undo after a chip Delete shows no "Couldn\'t save. Try again." alert', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Delete}");
    await expectUndoToast("Deleted Swim");
    await user.click(undoButton());
    await waitFor(() => expect(writes.restore).toHaveBeenCalledTimes(1));
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
    await settle();
    expectNoSaveAlert();
  });

  it('a successful Ctrl+Z after a chip Delete shows no "Couldn\'t save. Try again." alert', async () => {
    const swim = swim15();
    useMoves([swim]);
    const { user } = renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    (await swimChip()).focus();
    await user.keyboard("{Delete}");
    await expectUndoToast("Deleted Swim");
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(writes.restore).toHaveBeenCalledTimes(1));
    expect(
      await within(monthCell(grid, "Thursday 15 October")).findByRole(
        "button",
        { name: SWIM_NAME },
      ),
    ).toBeInTheDocument();
    await settle();
    expectNoSaveAlert();
  });

  it("Undo clicked and Ctrl+Z pressed before React re-renders write the undo once: update called exactly twice", async () => {
    const swim = swim15();
    useMoves([swim]);
    renderUndoPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    dragTo(await swimChip(), monthCell(grid, "Tuesday 20 October"));
    await expectUndoToast("Moved to Tue 20 Oct, 07:00");
    expect(writes.update).toHaveBeenCalledTimes(1);
    // One synchronous block, outside act and without user-event: the
    // toast's Ctrl+Z listener is still attached when the keydown arrives.
    undoButton().click();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    await settle();
    expect(writes.update).toHaveBeenCalledTimes(2);
    expect(writes.update.mock.calls[1]?.[1]).toStrictEqual({
      startsAt: oct(15, 7),
      endsAt: oct(15, 8),
    });
  });
});

// CAL-020 Contract, Block 5 (AC-5, PO decision 4). After a capture is saved
// the confirm screen navigates here with `state: { focusEventId }`; the page
// focuses that event's chip as soon as it renders, once. Rendered like
// renderPage (toolbar, routes, the real RouteFocus), but entered with router
// state - so RouteFocus's h1 focus on arrival happens first, as in the app,
// and the chip must take focus after it, when the events arrive.
describe("focusEventId in router state focuses the new chip once (CAL-020 AC-5, Block 5)", () => {
  function renderWithFocus(path: string, focusEventId: string) {
    const user = userEvent.setup();
    const kinds: KindsStore = createKindsStore(kindsRepo);
    const events: EventsStore = createEventsStore(eventsRepo);
    const page = (
      <CalendarPage
        kinds={kinds}
        events={events}
        overrides={overridesStoreOf()}
        now={() => NOW}
      />
    );
    render(
      <MemoryRouter
        initialEntries={[{ pathname: path, state: { focusEventId } }]}
      >
        <header>
          <CalendarToolbar now={() => NOW} />
        </header>
        <main>
          <Routes>
            <Route path="/" element={page} />
            <Route path="/month/:ym" element={page} />
            <Route path="/week/:date" element={page} />
            <Route path="/day/:date" element={page} />
          </Routes>
        </main>
        <RouteFocus />
        <Where />
      </MemoryRouter>,
    );
    return { user, events };
  }

  const dinner = () =>
    timed(
      "Dinner",
      new Date(2026, 9, 14, 19, 30),
      new Date(2026, 9, 14, 20, 30),
    );

  it("in the month view, the chip of focusEventId takes focus once the events load", async () => {
    const event = dinner();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [event] });
    renderWithFocus("/month/2026-10", event.id);
    await screen.findByRole("button", { name: "Dinner, Gym, 19:30 to 20:30" });
    await waitFor(() =>
      expectFocusedChip(event.id, "Dinner, Gym, 19:30 to 20:30"),
    );
  });

  it("in the day view too", async () => {
    const event = dinner();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [event] });
    renderWithFocus("/day/2026-10-14", event.id);
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("data-event-id", event.id),
    );
  });

  it("a chip that renders only after a slow load is still focused when it appears", async () => {
    const event = dinner();
    const slow = held();
    eventsRepo.listLive.mockReturnValue(slow.promise);
    renderWithFocus("/week/2026-10-14", event.id);
    await settledToolbar();
    expect(document.querySelector("[data-event-id]")).toBeNull();
    await act(async () => slow.release({ status: "ok", rows: [event] }));
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("data-event-id", event.id),
    );
  });

  it("only once: after focus moves away, a later change to the events does not pull it back", async () => {
    const event = dinner();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [event] });
    const { events } = renderWithFocus("/day/2026-10-14", event.id);
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("data-event-id", event.id),
    );

    const h1 = screen.getByRole("heading", { level: 1 });
    act(() => h1.focus());
    expect(h1).toHaveFocus();

    const later = timed(
      "Later",
      new Date(2026, 9, 14, 21, 0),
      new Date(2026, 9, 14, 22, 0),
    );
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [event, later],
    });
    await act(async () => events.refresh());
    await screen.findByRole("button", { name: /^Later, / });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(h1).toHaveFocus();
  });

  /** The toolbar's title is up, so the page has mounted. */
  async function settledToolbar(): Promise<void> {
    await screen.findByRole("heading", { level: 1 });
  }
});

// CAL-024 Contract, Blocks 4, 5 and 7 (AC-3, AC-5, AC-6). The page over the
// same hand-written stores, now with an injected overrides store; the
// expansion is CAL-023's real expander behind useOccurrences. A weekly
// series "Spin", Wednesdays 09:00 - 10:00 from Wednesday 14 October 2026, in
// the device's own zone (read from Intl, never a literal). November 2026's
// grid runs Monday 26 October to Sunday 6 December, so its Wednesdays are
// the six named below - counted by hand, including the leading and the
// trailing month. MECHANICAL: chips are found by accessible name inside the
// named grid cell; the name carries ", repeats every Wednesday" (Block 6;
// CAL-134's wording: the rule's pattern for the occurrence's own date).

const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const SPIN_NAME = "Spin, Gym, 09:00 to 10:00, repeats every Wednesday";
const NOVEMBER_GRID_WEDNESDAYS = [
  "Wednesday 28 October",
  "Wednesday 4 November",
  "Wednesday 11 November",
  "Wednesday 18 November",
  "Wednesday 25 November",
  "Wednesday 2 December",
];

function spinSeries(): Event {
  return {
    ...timed("Spin", new Date(2026, 9, 14, 9, 0), new Date(2026, 9, 14, 10, 0)),
    recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
  };
}

function cancelled(eventId: string, occurrenceDate: string): EventOverride {
  return {
    id: "20000000-0000-4000-8000-000000000001",
    eventId,
    occurrenceDate,
    cancelled: true,
    title: null,
    kindId: null,
    startsAt: null,
    endsAt: null,
    allDay: null,
    location: null,
    notes: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const spinChipsIn = (el: HTMLElement) =>
  within(el).queryAllByRole("button", { name: SPIN_NAME });

describe("a weekly series in the month (CAL-024 AC-3, Blocks 4 and 5)", () => {
  it("November 2026: a Spin chip on each of the grid's six Wednesdays, 28 October to 2 December, and nowhere else", async () => {
    const spin = spinSeries();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [spin] });
    renderPage("/month/2026-11");
    const grid = await settledGrid("November 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(6));
    for (const day of NOVEMBER_GRID_WEDNESDAYS) {
      const cell = monthCell(grid, day);
      expect(spinChipsIn(cell), day).toHaveLength(1);
      expect(cell).toHaveAccessibleName(`${day}, 1 event`);
    }
    // Every occurrence is the series' chip: data-event-id stays the series id.
    for (const chip of spinChipsIn(grid)) {
      expect(chip).toHaveAttribute("data-event-id", spin.id);
    }
  });

  it("October 2026 (28 September - 8 November): from the series' start on - 14, 21 and 28 October and 4 November, not 30 September or 7 October", async () => {
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [spinSeries()],
    });
    renderPage("/month/2026-10");
    const grid = await settledGrid("October 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(4));
    for (const day of [
      "Wednesday 14 October",
      "Wednesday 21 October",
      "Wednesday 28 October",
      "Wednesday 4 November",
    ]) {
      expect(spinChipsIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    for (const day of ["Wednesday 30 September", "Wednesday 7 October"]) {
      expect(spinChipsIn(monthCell(grid, day)), day).toHaveLength(0);
    }
  });

  it("a series ending 11 November shows 28 October, 4 and 11 November only", async () => {
    const spin = spinSeries();
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [
        {
          ...spin,
          recurrence: { freq: "weekly", until: "2026-11-11", tz: DEVICE_TZ },
        },
      ],
    });
    renderPage("/month/2026-11");
    const grid = await settledGrid("November 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(3));
    for (const day of NOVEMBER_GRID_WEDNESDAYS.slice(3)) {
      expect(spinChipsIn(monthCell(grid, day)), day).toHaveLength(0);
    }
  });
});

describe("a cancelled occurrence (CAL-024 AC-5, Blocks 4 and 5)", () => {
  it("cancelled on 11 November: no chip that day, a chip on the other five Wednesdays", async () => {
    const spin = spinSeries();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [spin] });
    overrideRows = [cancelled(spin.id, "2026-11-11")];
    renderPage("/month/2026-11");
    const grid = await settledGrid("November 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(5));
    const eleventh = monthCell(grid, "Wednesday 11 November");
    expect(spinChipsIn(eleventh)).toHaveLength(0);
    expect(eleventh).toHaveAccessibleName("Wednesday 11 November, no events");
    for (const day of NOVEMBER_GRID_WEDNESDAYS.filter(
      (d) => d !== "Wednesday 11 November",
    )) {
      expect(spinChipsIn(monthCell(grid, day)), day).toHaveLength(1);
    }
  });

  it("an override for another series' 11 November leaves Spin's chip there", async () => {
    const spin = spinSeries();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [spin] });
    overrideRows = [
      cancelled("10000000-0000-4000-8000-0000000fffff", "2026-11-11"),
    ];
    renderPage("/month/2026-11");
    const grid = await settledGrid("November 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(6));
    expect(spinChipsIn(monthCell(grid, "Wednesday 11 November"))).toHaveLength(
      1,
    );
  });

  it("in the day view of 11 November there is no Spin; in 18 November's there is one", async () => {
    const spin = spinSeries();
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [spin] });
    overrideRows = [cancelled(spin.id, "2026-11-11")];
    renderPage("/day/2026-11-18");
    expect(
      await screen.findAllByRole("button", { name: SPIN_NAME }),
    ).toHaveLength(1);
    cleanup();
    renderPage("/day/2026-11-11");
    await screen.findByRole("grid");
    await settle();
    expect(screen.queryAllByRole("button", { name: SPIN_NAME })).toHaveLength(
      0,
    );
  });
});

describe("occurrences in the week view (CAL-024 Block 5)", () => {
  it("the week of 16 November shows Spin once, on Wednesday the 18th", async () => {
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [spinSeries()],
    });
    renderPage("/week/2026-11-18");
    expect(
      await screen.findAllByRole("button", { name: SPIN_NAME }),
    ).toHaveLength(1);
  });
});

describe("opening an occurrence (CAL-024 AC-6, Block 7)", () => {
  it("the 18 November chip opens the sheet on 18 November 09:00 - 10:00 with Repeat Weekly, Ends Never", async () => {
    const spin = spinSeries();
    useWrites([spin]);
    const { user } = renderSheetPage("/month/2026-11");
    const grid = await settledGrid("November 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(6));
    const [chip] = spinChipsIn(monthCell(grid, "Wednesday 18 November"));
    await user.click(chip as HTMLElement);
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    expect(dateField("Start date")).toHaveValue("2026-11-18");
    expect(dateField("Start time")).toHaveValue("09:00");
    expect(dateField("End date")).toHaveValue("2026-11-18");
    expect(dateField("End time")).toHaveValue("10:00");
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    expect(repeat).toHaveValue("weekly");
    expect(repeat).toHaveAccessibleDescription("Every Wednesday");
    expect(screen.getByRole("radio", { name: "Never" })).toBeChecked();
    expect(at()).toBe("at /month/2026-11");
  });

  it("a series with an end date opens with Ends On date and that date", async () => {
    const spin = {
      ...spinSeries(),
      recurrence: {
        freq: "weekly" as const,
        until: "2026-11-30",
        tz: DEVICE_TZ,
      },
    };
    useWrites([spin]);
    const { user } = renderSheetPage("/month/2026-11");
    const grid = await settledGrid("November 2026");
    await waitFor(() => expect(spinChipsIn(grid)).toHaveLength(5));
    const [chip] = spinChipsIn(monthCell(grid, "Wednesday 25 November"));
    await user.click(chip as HTMLElement);
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    expect(dateField("Start date")).toHaveValue("2026-11-25");
    expect(screen.getByRole("radio", { name: "On date" })).toBeChecked();
    expect(dateField("Repeat until")).toHaveValue("2026-11-30");
  });
});

// CAL-025 Contract, Blocks 4 and 6 (AC-1 to AC-6 through the page),
// replacing CAL-024 Block 11's "an occurrence cannot be deleted from the
// page". A drop, a chip command or the sheet's Delete on an OCCURRENCE opens
// the edit-scope dialog instead of writing; its answer picks the write.
// The page runs over the same hand-written stores as above, inside
// <ToastProvider>, with two additions:
//   * `overrideActions`: an in-memory OverrideActions whose members are
//     vi.fn spies over an upsert into `overrideRows` keyed by (eventId,
//     occurrenceDate), each write stamping a new token and then refreshing
//     the injected overrides store - so a chip appearing, vanishing or
//     changing proves the write reached the expansion through useOccurrences,
//     as CAL-056's outbox facade does in the app;
//   * `actions` wrapped in spies, so the exact (series row, patch, token)
//     each EventActions call receives is observed, not only the repository's.
// The series "Spin" is weekly from Wed 4 Nov 2026 10:00 - 11:00 in the
// device's own zone. November 2026's grid runs Mon 26 October to Sun 6
// December, so Spin has five chips there: 4, 11, 18 and 25 November and 2
// December. MECHANICAL: chips are found by accessible name inside the named
// cell, writes are pinned with toStrictEqual, toast copy is voice.md's.

/**
 * CAL-025: the per-test budget of a scope-dialog flow - open, edit, confirm,
 * write, re-render, Undo. Measured locally in RED (Windows, full unit
 * project under --coverage, story Handoff): the slowest of these cases
 * reached 3.2 s, about 1 s of it a findBy waiting out the dialog that does
 * not exist yet; isolated, 1.4 s. GREEN adds the steps after the dialog. The
 * framework default (5 s) is under 4x that, so the budget is 15 s - the
 * same base the sheet suite uses. No CI figure exists yet.
 */
const SCOPE_FLOW_TIMEOUT_MS = 15_000;

/**
 * CAL-134 Block 2: a chip's repeat part is the rule's pattern for its OWN
 * occurrence date, so a whole-series move to another weekday renames every
 * chip ("every Wednesday" becomes "every Friday"), while a "This event only"
 * move keeps the generated date and the name.
 */
const spin10Name = (weekday: string) =>
  `Spin, Gym, 10:00 to 11:00, repeats every ${weekday}`;
const SPIN_10_NAME = spin10Name("Wednesday");
/**
 * Every Spin chip in `el`, whatever its repeat part: for the cases that
 * assert NO Spin is there, where a chip renamed by a move must not slip
 * past a name it no longer carries.
 */
const anySpinIn = (el: HTMLElement) =>
  within(el).queryAllByRole("button", { name: /^Spin, / });
const SPIN_WEDNESDAYS = [
  "Wednesday 4 November",
  "Wednesday 11 November",
  "Wednesday 18 November",
  "Wednesday 25 November",
  "Wednesday 2 December",
];
const MOVE_HELPER =
  "Moving the whole series moves every occurrence by the same amount.";

/** Local time on a day of November 2026. */
const nov = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 10, date, hour, minute);

function spinFrom4Nov(): Event {
  return {
    ...timed("Spin", nov(4, 10), nov(4, 11)),
    recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
  };
}

/** An override row for Spin's `occurrenceDate`, every field not given null. */
function overrideOf(
  eventId: string,
  occurrenceDate: string,
  fields: Partial<EventOverride>,
): EventOverride {
  return {
    ...cancelled(eventId, occurrenceDate),
    id: "30000000-0000-4000-8000-000000000099",
    cancelled: false,
    ...fields,
  };
}

type FakeOverrideActions = {
  setOverride: Mock<OverrideActions["setOverride"]>;
  cancelOccurrence: Mock<OverrideActions["cancelOccurrence"]>;
  restoreOccurrence: Mock<OverrideActions["restoreOccurrence"]>;
};

/** The in-memory facade over `overrideRows`, refreshing `store` after each write. */
function overrideActionsOver(store: OverridesStore): FakeOverrideActions {
  let made = 0;
  const upsert = async (
    eventId: string,
    occurrenceDate: string,
    fields: Partial<EventOverride>,
  ): Promise<Result<EventOverride>> => {
    const index = overrideRows.findIndex(
      (o) => o.eventId === eventId && o.occurrenceDate === occurrenceDate,
    );
    let row: EventOverride;
    if (index === -1) {
      made += 1;
      row = {
        ...overrideOf(eventId, occurrenceDate, fields),
        id: `30000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
        updatedAt: nextToken(),
      };
      overrideRows.push(row);
    } else {
      row = {
        ...(overrideRows[index] as EventOverride),
        ...fields,
        updatedAt: nextToken(),
      };
      overrideRows[index] = row;
    }
    await store.refresh();
    return { status: "ok", row };
  };
  return {
    setOverride: vi.fn<OverrideActions["setOverride"]>((id, date, fields) =>
      upsert(id, date, fields as Partial<EventOverride>),
    ),
    cancelOccurrence: vi.fn<OverrideActions["cancelOccurrence"]>((id, date) =>
      upsert(id, date, { cancelled: true }),
    ),
    restoreOccurrence: vi.fn<OverrideActions["restoreOccurrence"]>(
      async (row) => {
        const index = overrideRows.findIndex((o) => o.id === row.id);
        const restored: EventOverride = {
          ...(overrideRows[index] as EventOverride),
          cancelled: false,
          updatedAt: nextToken(),
        };
        overrideRows[index] = restored;
        await store.refresh();
        return { status: "ok", row: restored };
      },
    ),
  };
}

type SpiedActions = {
  updateEvent: Mock<EventActions["updateEvent"]>;
  removeEvent: Mock<EventActions["removeEvent"]>;
  restoreEvent: Mock<EventActions["restoreEvent"]>;
};

function renderSeriesPage(path: string) {
  const user = userEvent.setup();
  const kinds: KindsStore = createKindsStore(kindsRepo);
  const events: EventsStore = createEventsStore(eventsRepo);
  const overrides = overridesStoreOf();
  const over = overrideActionsOver(overrides);
  const base = actionsOver(events);
  const spied: SpiedActions = {
    updateEvent: vi.fn(base.updateEvent),
    removeEvent: vi.fn(base.removeEvent),
    restoreEvent: vi.fn(base.restoreEvent),
  };
  const page = (
    <CalendarPage
      kinds={kinds}
      events={events}
      overrides={overrides}
      now={() => NOW}
      actions={{ ...base, ...spied }}
      overrideActions={over}
    />
  );
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <header>
          <CalendarToolbar now={() => NOW} />
        </header>
        <main>
          <Routes>
            <Route path="/month/:ym" element={page} />
            <Route path="/week/:date" element={page} />
            <Route path="/day/:date" element={page} />
          </Routes>
        </main>
        <RouteFocus />
        <Where />
      </MemoryRouter>
      <ToastHost />
    </ToastProvider>,
  );
  return { user, events, overrides, over, actions: spied };
}

/** November's grid once Spin's five chips are in. */
async function novemberWithSpin(count = 5): Promise<HTMLElement> {
  const grid = await settledGrid("November 2026");
  await waitFor(() =>
    expect(
      within(grid).queryAllByRole("button", { name: /^Spin/ }),
    ).toHaveLength(count),
  );
  return grid;
}

const spinIn = (el: HTMLElement, name = SPIN_10_NAME) =>
  within(el).queryAllByRole("button", { name });

function spinChipOn(
  grid: HTMLElement,
  day: string,
  name = SPIN_10_NAME,
): HTMLElement {
  const [chip] = spinIn(monthCell(grid, day), name);
  expect(chip, `no Spin chip on ${day}`).toBeDefined();
  return chip as HTMLElement;
}

const changeDialog = () =>
  screen.findByRole("alertdialog", { name: "Change which events?" });
const deleteDialog = () =>
  screen.findByRole("alertdialog", { name: "Delete which events?" });

async function confirmScope(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  scope: "This event only" | "All events in the series",
  confirm: "Save" | "Delete",
): Promise<void> {
  await user.click(within(dialog).getByRole("radio", { name: scope }));
  await user.click(within(dialog).getByRole("button", { name: confirm }));
}

function expectNoWrites(
  actions: SpiedActions,
  over: FakeOverrideActions,
): void {
  expect(actions.updateEvent).not.toHaveBeenCalled();
  expect(actions.removeEvent).not.toHaveBeenCalled();
  expect(over.setOverride).not.toHaveBeenCalled();
  expect(over.cancelOccurrence).not.toHaveBeenCalled();
  expect(writes.update).not.toHaveBeenCalled();
  expect(writes.remove).not.toHaveBeenCalled();
}

describe("an occurrence asks which events before it is changed (CAL-025 AC-1, Block 6)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it('a drop of the 18 November chip on 20 November writes nothing and opens "Change which events?" with the move helper', async () => {
    useMoves([spinFrom4Nov()]);
    const { actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Friday 20 November"),
    );
    const dialog = await changeDialog();
    expect(within(dialog).getByText(MOVE_HELPER)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("radio", { name: "This event only" }),
    ).toBeChecked();
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toBeInTheDocument();
    await settle();
    expectNoWrites(actions, over);
    expect(spinIn(monthCell(grid, "Wednesday 18 November"))).toHaveLength(1);
  });

  it('Alt+→ on the focused 18 November chip opens "Change which events?" with the helper, and writes nothing', async () => {
    useMoves([spinFrom4Nov()]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    const dialog = await changeDialog();
    expect(within(dialog).getByText(MOVE_HELPER)).toBeInTheDocument();
    await settle();
    expectNoWrites(actions, over);
  });

  it('Delete on the focused 18 November chip opens "Delete which events?" (Cancel, Delete; no helper), "This event only" focused, and writes nothing', async () => {
    useMoves([spinFrom4Nov()]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    const dialog = await deleteDialog();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toStrictEqual(["Cancel", "Delete"]);
    expect(within(dialog).queryByText(MOVE_HELPER)).toBeNull();
    await waitFor(() =>
      expect(
        within(dialog).getByRole("radio", { name: "This event only" }),
      ).toHaveFocus(),
    );
    await settle();
    expectNoWrites(actions, over);
    expect(spinIn(grid)).toHaveLength(5);
  });

  it('the sheet\'s "Delete Spin" on an occurrence closes the sheet and opens "Delete which events?", writing nothing', async () => {
    useMoves([spinFrom4Nov()]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    await user.click(spinChipOn(grid, "Wednesday 18 November"));
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    await user.click(screen.getByRole("button", { name: "Delete Spin" }));
    await deleteDialog();
    expect(
      screen.queryByRole("dialog", { name: "Edit event: Spin" }),
    ).toBeNull();
    await settle();
    expectNoWrites(actions, over);
    expect(spinIn(grid)).toHaveLength(5);
  });

  it("Cancel on the delete dialog writes nothing, keeps all five chips and returns focus to the chip", async () => {
    useMoves([spinFrom4Nov()]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    const chip = spinChipOn(grid, "Wednesday 18 November");
    chip.focus();
    await user.keyboard("{Delete}");
    const dialog = await deleteDialog();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await settle();
    expectNoWrites(actions, over);
    expect(spinIn(grid)).toHaveLength(5);
    expect(chip).toHaveFocus();
  });

  it("a drop back on its own day is a no-op before any dialog: no alertdialog, no write", async () => {
    useMoves([spinFrom4Nov()]);
    const { actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Wednesday 18 November"),
    );
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expectNoWrites(actions, over);
  });

  // AC-1's other half. These pass today - nothing asks - and pin that the
  // dialog is keyed on occurrenceDate, not shown for every drop or delete.
  it("a plain event's drop and Delete write at once with no alertdialog", async () => {
    const swim = timed("Swim", nov(19, 7), nov(19, 8));
    useMoves([swim, spinFrom4Nov()]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    const swimName = "Swim, Gym, 07:00 to 08:00";
    dragTo(
      within(monthCell(grid, "Thursday 19 November")).getByRole("button", {
        name: swimName,
      }),
      monthCell(grid, "Friday 20 November"),
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      swim.id,
      { startsAt: nov(20, 7), endsAt: nov(20, 8) },
      STAMP,
    ]);
    (
      await within(monthCell(grid, "Friday 20 November")).findByRole("button", {
        name: swimName,
      })
    ).focus();
    await user.keyboard("{Delete}");
    await waitFor(() => expect(actions.removeEvent).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(over.setOverride).not.toHaveBeenCalled();
    expect(over.cancelOccurrence).not.toHaveBeenCalled();
  });
});

describe('"This event only" on an edit writes one override (CAL-025 AC-2, Blocks 4 and 6)', {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it("a title change from the 18 November sheet: setOverride(series id, 2026-11-18, { title }); that chip reads Spin hard, the other four are unchanged", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    await user.click(spinChipOn(grid, "Wednesday 18 November"));
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    await user.type(titleInput(), " hard");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { title: "Spin hard" },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    expect(
      await within(monthCell(grid, "Wednesday 18 November")).findByRole(
        "button",
        { name: "Spin hard, Gym, 10:00 to 11:00, repeats every Wednesday" },
      ),
    ).toBeInTheDocument();
    for (const day of SPIN_WEDNESDAYS.filter(
      (d) => d !== "Wednesday 18 November",
    )) {
      expect(spinIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    expect(spinIn(monthCell(grid, "Wednesday 18 November"))).toHaveLength(0);
  });

  // PO decision 7 ("Allow it"): one occurrence may move to ANOTHER DAY. The
  // override carries the dropped span and stays keyed by the ORIGINAL date.
  it('the 18 November chip dropped on Friday 20 November, "This event only": setOverride(id, "2026-11-18", { 20 Nov 10:00, 20 Nov 11:00 }); the chip is on the 20th, gone from the 18th, every other Wednesday kept (PO decision 7)', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Friday 20 November"),
    );
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(20, 10), endsAt: nov(20, 11) },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    await expectUndoToast("Moved to Fri 20 Nov, 10:00");
    await waitFor(() =>
      expect(spinIn(monthCell(grid, "Friday 20 November"))).toHaveLength(1),
    );
    expect(spinIn(monthCell(grid, "Wednesday 18 November"))).toHaveLength(0);
    for (const day of SPIN_WEDNESDAYS.filter(
      (d) => d !== "Wednesday 18 November",
    )) {
      expect(spinIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    expect(spinIn(grid)).toHaveLength(5);
  });

  it('a week block dropped from 10:00 to 14:00 on the 18th: setOverride(id, date, { startsAt, endsAt }), "Moved to Wed 18 Nov, 14:00" with Undo, the block at 14:00', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/week/2026-11-18");
    const grid = await settledGrid("Week of 16 November 2026");
    const block = await screen.findByRole("button", { name: SPIN_10_NAME });
    dragTo(
      block,
      within(grid).getByRole("gridcell", {
        name: "Wednesday 18 November, 14:00",
      }),
    );
    const dialog = await changeDialog();
    expect(within(dialog).getByText(MOVE_HELPER)).toBeInTheDocument();
    await confirmScope(user, dialog, "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 14), endsAt: nov(18, 15) },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    await expectUndoToast("Moved to Wed 18 Nov, 14:00");
    expect(
      await screen.findByRole("button", {
        name: "Spin, Gym, 14:00 to 15:00, repeats every Wednesday",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: SPIN_10_NAME })).toBeNull();
  });

  it("Undo of that move with no prior override writes the span back as null - the series' own times (PO decision 5)", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, over } = renderSeriesPage("/week/2026-11-18");
    const grid = await settledGrid("Week of 16 November 2026");
    dragTo(
      await screen.findByRole("button", { name: SPIN_10_NAME }),
      within(grid).getByRole("gridcell", {
        name: "Wednesday 18 November, 14:00",
      }),
    );
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await expectUndoToast("Moved to Wed 18 Nov, 14:00");
    await user.click(undoButton());
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(2));
    expect(over.setOverride.mock.calls[1]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: null, endsAt: null },
    ]);
    expect(
      await screen.findByRole("button", { name: SPIN_10_NAME }),
    ).toBeInTheDocument();
  });

  it("Undo with a prior override (12:00 - 13:00) writes those values back, not null (PO decision 5)", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    overrideRows = [
      overrideOf(spin.id, "2026-11-18", {
        startsAt: nov(18, 12),
        endsAt: nov(18, 13),
      }),
    ];
    const { user, over } = renderSeriesPage("/week/2026-11-18");
    const grid = await settledGrid("Week of 16 November 2026");
    dragTo(
      await screen.findByRole("button", {
        name: "Spin, Gym, 12:00 to 13:00, repeats every Wednesday",
      }),
      within(grid).getByRole("gridcell", {
        name: "Wednesday 18 November, 14:00",
      }),
    );
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 14), endsAt: nov(18, 15) },
    ]);
    await expectUndoToast("Moved to Wed 18 Nov, 14:00");
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(2));
    expect(over.setOverride.mock.calls[1]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 12), endsAt: nov(18, 13) },
    ]);
    expect(
      await screen.findByRole("button", {
        name: "Spin, Gym, 12:00 to 13:00, repeats every Wednesday",
      }),
    ).toBeInTheDocument();
  });
});

describe('"This event only" on a delete cancels one occurrence (CAL-025 AC-3, Block 6)', {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it('cancelOccurrence(series id, 2026-11-18) once, no removeEvent; that chip goes, four stay; "Deleted Spin" with Undo; focus on the cell', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    await confirmScope(user, await deleteDialog(), "This event only", "Delete");
    await waitFor(() => expect(over.cancelOccurrence).toHaveBeenCalledTimes(1));
    expect(over.cancelOccurrence.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
    ]);
    expect(actions.removeEvent).not.toHaveBeenCalled();
    expect(writes.remove).not.toHaveBeenCalled();
    await expectUndoToast("Deleted Spin");
    await waitFor(() =>
      expect(spinIn(monthCell(grid, "Wednesday 18 November"))).toHaveLength(0),
    );
    for (const day of SPIN_WEDNESDAYS.filter(
      (d) => d !== "Wednesday 18 November",
    )) {
      expect(spinIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    await waitFor(() =>
      expect(monthCell(grid, "Wednesday 18 November")).toHaveFocus(),
    );
  });

  it("Undo calls restoreOccurrence with the row cancelOccurrence resolved, once, and the chip is back", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    await confirmScope(user, await deleteDialog(), "This event only", "Delete");
    await expectUndoToast("Deleted Spin");
    const resolved = await over.cancelOccurrence.mock.results[0]?.value;
    if (resolved?.status !== "ok") throw new Error("cancelOccurrence not ok");
    await user.click(undoButton());
    await waitFor(() =>
      expect(over.restoreOccurrence).toHaveBeenCalledTimes(1),
    );
    expect(over.restoreOccurrence.mock.calls[0]?.[0]).toStrictEqual(
      resolved.row,
    );
    expect(over.restoreOccurrence.mock.calls[0]?.[0]?.cancelled).toBe(true);
    expect(
      await within(monthCell(grid, "Wednesday 18 November")).findByRole(
        "button",
        { name: SPIN_10_NAME },
      ),
    ).toBeInTheDocument();
    await user.keyboard("{Control>}z{/Control}");
    await settle();
    expect(over.restoreOccurrence).toHaveBeenCalledTimes(1);
  });

  it("from the sheet's Delete: Ctrl+Z after the cancellation restores it", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    await user.click(spinChipOn(grid, "Wednesday 18 November"));
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    await user.click(screen.getByRole("button", { name: "Delete Spin" }));
    await confirmScope(user, await deleteDialog(), "This event only", "Delete");
    await expectUndoToast("Deleted Spin");
    expect(over.cancelOccurrence.mock.calls).toStrictEqual([
      [spin.id, "2026-11-18"],
    ]);
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() =>
      expect(over.restoreOccurrence).toHaveBeenCalledTimes(1),
    );
    expect(
      await within(monthCell(grid, "Wednesday 18 November")).findByRole(
        "button",
        { name: SPIN_10_NAME },
      ),
    ).toBeInTheDocument();
  });

  it('a refused cancellation shows "Couldn\'t save. Try again." and all five chips stay', async () => {
    useMoves([spinFrom4Nov()]);
    const { user, over } = renderSeriesPage("/month/2026-11");
    over.cancelOccurrence.mockResolvedValueOnce({ status: "offline" });
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    await confirmScope(user, await deleteDialog(), "This event only", "Delete");
    await expectSaveAlert();
    expect(spinIn(grid)).toHaveLength(5);
  });
});

describe('"All events in the series" on an edit updates the series row (CAL-025 AC-4, Blocks 4 and 6)', {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it("a title change from the 18 November sheet: updateEvent(series id, { title }, the series token); every chip reads Spin hard but the 25th, whose override title wins", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    overrideRows = [overrideOf(spin.id, "2026-11-25", { title: "Spin long" })];
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    expect(
      within(monthCell(grid, "Wednesday 25 November")).getByRole("button", {
        name: "Spin long, Gym, 10:00 to 11:00, repeats every Wednesday",
      }),
    ).toBeInTheDocument();
    await user.click(spinChipOn(grid, "Wednesday 18 November"));
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    await user.type(titleInput(), " hard");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      spin.id,
      { title: "Spin hard" },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    const hard = "Spin hard, Gym, 10:00 to 11:00, repeats every Wednesday";
    await waitFor(() =>
      expect(
        within(grid).queryAllByRole("button", { name: hard }),
      ).toHaveLength(4),
    );
    for (const day of SPIN_WEDNESDAYS.filter(
      (d) => d !== "Wednesday 25 November",
    )) {
      expect(spinIn(monthCell(grid, day), hard), day).toHaveLength(1);
    }
    expect(
      within(monthCell(grid, "Wednesday 25 November")).getByRole("button", {
        name: "Spin long, Gym, 10:00 to 11:00, repeats every Wednesday",
      }),
    ).toBeInTheDocument();
  });
});

describe('"All events in the series" on a delete soft-deletes the series (CAL-025 AC-5, Block 6)', {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it('removeEvent(the series row, not the occurrence); all five chips go; "Deleted Spin and all its occurrences" with Undo', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    await confirmScope(
      user,
      await deleteDialog(),
      "All events in the series",
      "Delete",
    );
    await waitFor(() => expect(actions.removeEvent).toHaveBeenCalledTimes(1));
    expect(actions.removeEvent.mock.calls[0]?.[0]).toStrictEqual(spin);
    expect(writes.remove.mock.calls).toStrictEqual([[spin.id, STAMP]]);
    expect(over.cancelOccurrence).not.toHaveBeenCalled();
    await expectUndoToast("Deleted Spin and all its occurrences");
    await waitFor(() => expect(spinIn(grid)).toHaveLength(0));
  });

  it("Undo calls restoreEvent with the row removeEvent resolved, and the five chips are back", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    await user.click(spinChipOn(grid, "Wednesday 18 November"));
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    await user.click(screen.getByRole("button", { name: "Delete Spin" }));
    await confirmScope(
      user,
      await deleteDialog(),
      "All events in the series",
      "Delete",
    );
    await expectUndoToast("Deleted Spin and all its occurrences");
    const deletedToken = tokenOf(spin.id);
    expect(deletedToken).not.toBe(STAMP);
    const removed = await actions.removeEvent.mock.results[0]?.value;
    if (removed?.status !== "ok") throw new Error("removeEvent not ok");
    await user.click(undoButton());
    await waitFor(() => expect(actions.restoreEvent).toHaveBeenCalledTimes(1));
    expect(actions.restoreEvent.mock.calls[0]?.[0]).toStrictEqual(removed.row);
    expect(writes.restore.mock.calls).toStrictEqual([[spin.id, deletedToken]]);
    await waitFor(() => expect(spinIn(grid)).toHaveLength(5));
  });
});

describe('"All events in the series" on a move moves the series by the same days (CAL-025 AC-6, Blocks 5 and 6)', {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it("the 18 November chip dropped on Friday 20 November: updateEvent(series id, { 6 Nov 10:00, 6 Nov 11:00 }, the series token) - not 20 November", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Friday 20 November"),
    );
    const dialog = await changeDialog();
    expect(within(dialog).getByText(MOVE_HELPER)).toBeInTheDocument();
    await confirmScope(user, dialog, "All events in the series", "Save");
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      spin.id,
      { startsAt: nov(6, 10), endsAt: nov(6, 11) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    await expectUndoToast("Moved to Fri 20 Nov, 10:00");
    // Weekly from Friday 6 November: 6, 13, 20, 27 November, 4 December,
    // each now named "every Friday" (CAL-134 Block 2).
    const friday = spin10Name("Friday");
    await waitFor(() =>
      expect(
        spinIn(monthCell(grid, "Friday 20 November"), friday),
      ).toHaveLength(1),
    );
    for (const day of [
      "Friday 6 November",
      "Friday 13 November",
      "Friday 27 November",
      "Friday 4 December",
    ]) {
      expect(spinIn(monthCell(grid, day), friday), day).toHaveLength(1);
    }
    for (const day of SPIN_WEDNESDAYS) {
      expect(anySpinIn(monthCell(grid, day)), day).toHaveLength(0);
    }
  });

  it("Undo puts the series back on 4 November with the moved row's token", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Friday 20 November"),
    );
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await expectUndoToast("Moved to Fri 20 Nov, 10:00");
    const movedToken = tokenOf(spin.id);
    expect(movedToken).not.toBe(STAMP);
    await user.click(undoButton());
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(2));
    expect(actions.updateEvent.mock.calls[1]).toStrictEqual([
      spin.id,
      { startsAt: nov(4, 10), endsAt: nov(4, 11) },
      movedToken,
    ]);
    await waitFor(() =>
      expect(spinIn(monthCell(grid, "Wednesday 18 November"))).toHaveLength(1),
    );
  });

  it("Escape on the move dialog writes nothing: the series stays on Wednesdays", async () => {
    useMoves([spinFrom4Nov()]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Friday 20 November"),
    );
    const dialog = await changeDialog();
    await user.click(
      within(dialog).getByRole("radio", { name: "All events in the series" }),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await settle();
    expectNoWrites(actions, over);
    for (const day of SPIN_WEDNESDAYS) {
      expect(spinIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    expect(anySpinIn(monthCell(grid, "Friday 20 November"))).toHaveLength(0);
  });
});

// CAL-082 AC-1 to AC-5 (Contract Blocks 4 to 8): what CAL-025's cases could
// not see. Every one seeded the events store with the series alone, so the
// first row in it was the series (AC-1, AC-2); the Undo cases held no
// override, or only the matching one (AC-3); no case asserted the
// alertdialog was gone after a confirm (AC-4); and the series never left the
// store while the dialog was open (AC-5). MECHANICAL: every expected value is
// read from the page's code and from CAL-025's cases. Each test passes on
// arrival and is earned by the mutant its criterion names (Deferred
// verifications DV-1 to DV-4).
describe("the edit-scope answer writes the occurrence's own series and override, and closes the dialog (CAL-082 AC-1 to AC-5)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  /** A token of the one-off's own, so AC-2 can tell whose was sent. */
  const SWIM_TOKEN = "2026-10-17T09:00:00.000002+00:00";
  /** Monday 2 November 07:00 sorts before Spin's 4 November 10:00. */
  const swim2Nov = (): Event => ({
    ...timed("Swim", nov(2, 7), nov(2, 8)),
    updatedAt: SWIM_TOKEN,
  });

  it('AC-1: with a one-off first in the store, Delete on the 18 November Spin chip, "All events in the series": removeEvent(the Spin row) once, and the Swim chip stays', async () => {
    const swim = swim2Nov();
    const spin = spinFrom4Nov();
    useMoves([swim, spin]);
    const { user, events, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    expect(events.getSnapshot().events.map((e) => e.id)).toStrictEqual([
      swim.id,
      spin.id,
    ]);
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    await confirmScope(
      user,
      await deleteDialog(),
      "All events in the series",
      "Delete",
    );
    await waitFor(() => expect(actions.removeEvent).toHaveBeenCalledTimes(1));
    expect(actions.removeEvent.mock.calls).toStrictEqual([[spin]]);
    expect(writes.remove.mock.calls).toStrictEqual([[spin.id, STAMP]]);
    expect(over.cancelOccurrence).not.toHaveBeenCalled();
    await expectUndoToast("Deleted Spin and all its occurrences");
    await waitFor(() => expect(spinIn(grid)).toHaveLength(0));
    expect(
      within(monthCell(grid, "Monday 2 November")).getAllByRole("button", {
        name: SWIM_NAME,
      }),
    ).toHaveLength(1);
  });

  it('AC-2: with a one-off first in the store, the 18 November Spin chip dropped on Friday 20 November, "All events in the series": updateEvent(Spin id, { 6 Nov 10:00, 6 Nov 11:00 }, the Spin token)', async () => {
    const swim = swim2Nov();
    const spin = spinFrom4Nov();
    useMoves([swim, spin]);
    const { user, events, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    expect(events.getSnapshot().events.map((e) => e.id)).toStrictEqual([
      swim.id,
      spin.id,
    ]);
    dragTo(
      spinChipOn(grid, "Wednesday 18 November"),
      monthCell(grid, "Friday 20 November"),
    );
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      spin.id,
      { startsAt: nov(6, 10), endsAt: nov(6, 11) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    await expectUndoToast("Moved to Fri 20 Nov, 10:00");
  });

  it('AC-3: with an override for 11 November only, the 18 November block moved to 14:00, "This event only", then Undo: the second setOverride is (id, "2026-11-18", { startsAt: null, endsAt: null })', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    overrideRows = [
      overrideOf(spin.id, "2026-11-11", {
        startsAt: nov(11, 12),
        endsAt: nov(11, 13),
      }),
    ];
    const { user, overrides, over } = renderSeriesPage("/week/2026-11-18");
    const grid = await settledGrid("Week of 16 November 2026");
    const chip = await screen.findByRole("button", { name: SPIN_10_NAME });
    expect(
      overrides.getSnapshot().overrides.map((o) => o.occurrenceDate),
    ).toStrictEqual(["2026-11-11"]);
    dragTo(
      chip,
      within(grid).getByRole("gridcell", {
        name: "Wednesday 18 November, 14:00",
      }),
    );
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await expectUndoToast("Moved to Wed 18 Nov, 14:00");
    await user.click(undoButton());
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(2));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 14), endsAt: nov(18, 15) },
    ]);
    expect(over.setOverride.mock.calls[1]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: null, endsAt: null },
    ]);
  });

  type Confirmed = {
    kind: "change" | "delete";
    scope: "This event only" | "All events in the series";
    confirm: "Save" | "Delete";
  };
  it.each<Confirmed>([
    { kind: "change", scope: "This event only", confirm: "Save" },
    { kind: "change", scope: "All events in the series", confirm: "Save" },
    { kind: "delete", scope: "This event only", confirm: "Delete" },
    { kind: "delete", scope: "All events in the series", confirm: "Delete" },
  ])(
    'AC-4: after $confirm with "$scope", the alertdialog is gone',
    async ({ kind, scope, confirm }) => {
      useMoves([spinFrom4Nov()]);
      const { user, actions, over } = renderSeriesPage("/month/2026-11");
      const grid = await novemberWithSpin();
      let dialog: HTMLElement;
      if (kind === "change") {
        dragTo(
          spinChipOn(grid, "Wednesday 18 November"),
          monthCell(grid, "Friday 20 November"),
        );
        dialog = await changeDialog();
      } else {
        spinChipOn(grid, "Wednesday 18 November").focus();
        await user.keyboard("{Delete}");
        dialog = await deleteDialog();
      }
      await confirmScope(user, dialog, scope, confirm);
      // No waitFor: the page clears the dialog in the confirm click (Block 3).
      expect(screen.queryByRole("alertdialog")).toBeNull();
      // The write the answer picks, so "gone" is the confirm's and not a cancel's.
      const wrote =
        kind === "change"
          ? scope === "This event only"
            ? over.setOverride
            : actions.updateEvent
          : scope === "This event only"
            ? over.cancelOccurrence
            : actions.removeEvent;
      await waitFor(() => expect(wrote).toHaveBeenCalledTimes(1));
    },
  );

  it('AC-5: the series row leaves the store while "Delete which events?" is open; "All events in the series", Delete: "Couldn\'t save. Try again.", and neither removeEvent nor cancelOccurrence', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, events, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Delete}");
    const dialog = await deleteDialog();
    // The row leaves through the repository, as a sync that deleted it would.
    rows = rows.filter((r) => r.id !== spin.id);
    await act(async () => {
      await events.refresh();
    });
    expect(events.getSnapshot().events).toStrictEqual([]);
    expect(spinIn(grid)).toHaveLength(0);
    expect(dialog).toBeInTheDocument();
    await confirmScope(user, dialog, "All events in the series", "Delete");
    await expectSaveAlert();
    await settle();
    expect(actions.removeEvent).not.toHaveBeenCalled();
    expect(over.cancelOccurrence).not.toHaveBeenCalled();
    expect(writes.remove).not.toHaveBeenCalled();
  });
});

// CAL-084 AC-1 and AC-2 (Contract Blocks 1 to 6): the series half of the
// Undo's prior-override lookup. CAL-082 AC-3 seeded overrides of Spin alone,
// so a lookup keyed by date only still read Spin's own row. Here a second
// series (Yoga, weekly from Wednesday 4 November, 07:00-08:00) holds an
// override dated 18 November at 12:00-13:00: the Undo must not write Yoga's
// times back onto Spin. MECHANICAL: every expected value is read from
// CalendarPage.tsx:339-358. Both tests pass on arrival and are earned by the
// :345 mutant (Deferred verifications DV-1). Each seeded override row has its
// own id, distinct from overrideOf's ...099 and from the facade's ...001 on.
describe("the Undo of a \"This event only\" move restores the moved series' own prior override, not another series' on the same date (CAL-084 AC-1, AC-2)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const YOGA_OVERRIDE_ID = "30000000-0000-4000-8000-000000000081";
  const SPIN_OVERRIDE_ID = "30000000-0000-4000-8000-000000000082";
  const yogaFrom4Nov = (): Event => ({
    ...timed("Yoga", nov(4, 7), nov(4, 8)),
    recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
  });
  const yogaOverride = (yoga: Event): EventOverride =>
    overrideOf(yoga.id, "2026-11-18", {
      id: YOGA_OVERRIDE_ID,
      startsAt: nov(18, 12),
      endsAt: nov(18, 13),
    });

  /** Block 2: drag the named Spin block to 14:00, "This event only", Undo. */
  async function moveThenUndo(
    spinName: string,
    expectedRows: [string, string][],
  ): Promise<FakeOverrideActions> {
    const { user, overrides, over } = renderSeriesPage("/week/2026-11-18");
    const grid = await settledGrid("Week of 16 November 2026");
    const block = await screen.findByRole("button", { name: spinName });
    expect(
      overrides
        .getSnapshot()
        .overrides.map((o) => [o.eventId, o.occurrenceDate]),
    ).toStrictEqual(expectedRows);
    dragTo(
      block,
      within(grid).getByRole("gridcell", {
        name: "Wednesday 18 November, 14:00",
      }),
    );
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await expectUndoToast("Moved to Wed 18 Nov, 14:00");
    await user.click(undoButton());
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(2));
    return over;
  }

  it('AC-1: with only another series\' override on 18 November, the 18 November Spin block moved to 14:00, "This event only", then Undo: the second setOverride is (Spin id, "2026-11-18", { startsAt: null, endsAt: null })', async () => {
    const spin = spinFrom4Nov();
    const yoga = yogaFrom4Nov();
    useMoves([spin, yoga]);
    overrideRows = [yogaOverride(yoga)];
    const over = await moveThenUndo(SPIN_10_NAME, [[yoga.id, "2026-11-18"]]);
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 14), endsAt: nov(18, 15) },
    ]);
    expect(over.setOverride.mock.calls[1]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: null, endsAt: null },
    ]);
  });

  it('AC-2: with another series\' override on 18 November first in the store and Spin\'s own 16:00-17:00 second, the 18 November Spin block moved to 14:00, "This event only", then Undo: the second setOverride is (Spin id, "2026-11-18", { 18 Nov 16:00, 18 Nov 17:00 })', async () => {
    const spin = spinFrom4Nov();
    const yoga = yogaFrom4Nov();
    useMoves([spin, yoga]);
    overrideRows = [
      yogaOverride(yoga),
      overrideOf(spin.id, "2026-11-18", {
        id: SPIN_OVERRIDE_ID,
        startsAt: nov(18, 16),
        endsAt: nov(18, 17),
      }),
    ];
    const over = await moveThenUndo(
      "Spin, Gym, 16:00 to 17:00, repeats every Wednesday",
      [
        [yoga.id, "2026-11-18"],
        [spin.id, "2026-11-18"],
      ],
    );
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 14), endsAt: nov(18, 15) },
    ]);
    expect(over.setOverride.mock.calls[1]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(18, 16), endsAt: nov(18, 17) },
    ]);
  });
});

// CAL-075 AC-1 to AC-4 (Contract Blocks 1, 2 and 6): after a keyboard move
// confirmed "All events in the series", focus follows the occurrence the
// owner acted on to its new date - the same series id, its occurrence date
// shifted by the move's days - rather than the pre-move key, which on a
// whole-series move names a chip that is gone (AC-1) or a different
// occurrence (AC-2, AC-3). "This event only" keeps CAL-074's behaviour: the
// override is keyed by the original date (AC-4). Block 1's fixtures and
// writes, read out. MECHANICAL: a chip is found by its month cell or its
// week column (`data-day`), never by document order, because seven Walk
// chips share one name; each test waits for the move's write and the
// redrawn chips before it reads focus, so a red here is the focus, not a
// timing artefact.
describe("a whole-series keyboard move keeps focus on the moved occurrence (CAL-075 AC-1 to AC-4)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const WALK_NAME = "Walk, Gym, 07:00 to 08:00, repeats every day";

  /** Block 1, AC-3: a daily Walk from Monday 16 November, 07:00 - 08:00. */
  function walkFrom16Nov(): Event {
    return {
      ...timed("Walk", nov(16, 7), nov(16, 8)),
      recurrence: { freq: "daily", until: null, tz: DEVICE_TZ },
    };
  }

  /**
   * Where focus is: the day of the cell or column holding the focused
   * element (`data-day`), its accessible name and its chip key. A chip in
   * the wrong cell reads as that cell's day; focus on no chip reads as
   * null names.
   */
  const focusAt = () => {
    const active = document.activeElement;
    return {
      day: active?.closest("[data-day]")?.getAttribute("data-day") ?? null,
      name: active?.getAttribute("aria-label") ?? null,
      key: active?.getAttribute("data-chip-key") ?? null,
    };
  };

  /** The one Walk chip in the week column marked `data-day={day}`. */
  function walkChipIn(day: string): HTMLElement {
    const column = document.querySelector<HTMLElement>(`[data-day="${day}"]`);
    expect(column, `no column marked data-day=${day}`).not.toBeNull();
    const chips = within(column as HTMLElement).queryAllByRole("button", {
      name: WALK_NAME,
    });
    expect(chips, `Walk chips in ${day}'s column`).toHaveLength(1);
    return chips[0] as HTMLElement;
  }

  /** Walk's chips in the week grid, as the day column each sits in. */
  const walkDays = (grid: HTMLElement) =>
    within(grid)
      .queryAllByRole("button", { name: WALK_NAME })
      .map((chip) => chip.closest("[data-day]")?.getAttribute("data-day"));

  it('AC-1: Alt+→ on the 18 November chip, "All events in the series": focus is on the Spin chip in Thursday 19 November\'s cell', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      spin.id,
      { startsAt: nov(5, 10), endsAt: nov(5, 11) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    // Weekly from Thursday 5 November: 5, 12, 19, 26 November, 3 December,
    // each now named "every Thursday" (CAL-134 Block 2).
    const thursday = spin10Name("Thursday");
    await waitFor(() =>
      expect(
        spinIn(monthCell(grid, "Thursday 19 November"), thursday),
      ).toHaveLength(1),
    );
    for (const day of SPIN_WEDNESDAYS) {
      expect(anySpinIn(monthCell(grid, day)), day).toHaveLength(0);
    }
    expect(spinIn(grid, thursday)).toHaveLength(5);
    await waitFor(() =>
      expect(focusAt()).toStrictEqual({
        day: "2026-11-19",
        name: thursday,
        key: `${spin.id}@2026-11-19`,
      }),
    );
    expect(spinChipOn(grid, "Thursday 19 November", thursday)).toHaveFocus();
  });

  it("AC-2: Alt+↓ on the 11 November chip, \"All events in the series\": focus is on the Spin chip in Wednesday 18 November's cell, not 11 November's", async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 11 November").focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      spin.id,
      { startsAt: nov(11, 10), endsAt: nov(11, 11) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    // Weekly from Wednesday 11 November: 11, 18, 25 November, 2 December.
    await waitFor(() =>
      expect(spinIn(monthCell(grid, "Wednesday 4 November"))).toHaveLength(0),
    );
    expect(spinIn(grid)).toHaveLength(4);
    for (const day of SPIN_WEDNESDAYS.slice(1)) {
      expect(spinIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    await waitFor(() =>
      expect(focusAt()).toStrictEqual({
        day: "2026-11-18",
        name: SPIN_10_NAME,
        key: `${spin.id}@2026-11-18`,
      }),
    );
    expect(spinChipOn(grid, "Wednesday 18 November")).toHaveFocus();
    expect(spinChipOn(grid, "Wednesday 11 November")).not.toHaveFocus();
  });

  it("AC-3: Alt+→ on the daily Walk's Tuesday 17 November block in the week, \"All events in the series\": focus is on the chip in Wednesday 18 November's column, not Tuesday's", async () => {
    const walk = walkFrom16Nov();
    useMoves([walk]);
    const { user, actions, over } = renderSeriesPage("/week/2026-11-18");
    const grid = await settledGrid("Week of 16 November 2026");
    await waitFor(() =>
      expect(walkDays(grid)).toStrictEqual([
        "2026-11-16",
        "2026-11-17",
        "2026-11-18",
        "2026-11-19",
        "2026-11-20",
        "2026-11-21",
        "2026-11-22",
      ]),
    );
    walkChipIn("2026-11-17").focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      walk.id,
      { startsAt: nov(17, 7), endsAt: nov(17, 8) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    // Daily from Tuesday 17 November: six chips, none on Monday the 16th.
    await waitFor(() =>
      expect(walkDays(grid)).toStrictEqual([
        "2026-11-17",
        "2026-11-18",
        "2026-11-19",
        "2026-11-20",
        "2026-11-21",
        "2026-11-22",
      ]),
    );
    await waitFor(() =>
      expect(focusAt()).toStrictEqual({
        day: "2026-11-18",
        name: WALK_NAME,
        key: `${walk.id}@2026-11-18`,
      }),
    );
    expect(walkChipIn("2026-11-18")).toHaveFocus();
    expect(
      document.activeElement?.closest('[data-day="2026-11-17"]'),
    ).toBeNull();
  });

  it('AC-4: Alt+→ on the 18 November chip, "This event only": focus is on the Spin chip in Thursday 19 November\'s cell, still keyed @2026-11-18', async () => {
    const spin = spinFrom4Nov();
    useMoves([spin]);
    const { user, actions, over } = renderSeriesPage("/month/2026-11");
    const grid = await novemberWithSpin();
    spinChipOn(grid, "Wednesday 18 November").focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      spin.id,
      "2026-11-18",
      { startsAt: nov(19, 10), endsAt: nov(19, 11) },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(spinIn(monthCell(grid, "Thursday 19 November"))).toHaveLength(1),
    );
    expect(spinIn(monthCell(grid, "Wednesday 18 November"))).toHaveLength(0);
    for (const day of SPIN_WEDNESDAYS.filter(
      (d) => d !== "Wednesday 18 November",
    )) {
      expect(spinIn(monthCell(grid, day)), day).toHaveLength(1);
    }
    await waitFor(() =>
      expect(focusAt()).toStrictEqual({
        day: "2026-11-19",
        name: SPIN_10_NAME,
        key: `${spin.id}@2026-11-18`,
      }),
    );
    expect(spinChipOn(grid, "Thursday 19 November")).toHaveFocus();
  });
});

// CAL-077 Contract, Blocks 1 to 6. A yearly series re-anchors every
// occurrence on the series row's month and day (`expand`), so a whole-series
// move across the end of February lands the 2028 occurrence one day away from
// "old date plus days". Focus and the toast follow where the acted-on
// occurrence LANDS (AC-1 to AC-4); "This event only" keeps the asked date
// (AC-5, a regression guard). Block 1's table, read out: each test waits for
// the move's write and the redrawn chip before it reads focus or the toast,
// so a red here is the focus or the text, not a timing artefact. MECHANICAL.
// With D = 28 the 2028 occurrence is drawn on 28 AND 29 February before the
// move (Notes, PO-1, not this story's): the chip is taken from Monday
// 28 February's cell and no chip count is asserted before the move.
describe("a yearly series moved across the end of February keeps focus, and the toast names the landing date (CAL-077 AC-1 to AC-5)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  /**
   * CAL-134 Block 2: the repeat part is the rule's pattern for the chip's OWN
   * occurrence date, so a whole-series move renames the chips ("every year on
   * 25 February" becomes "every year on 4 March"); "This event only" keeps
   * the generated date, and the name.
   */
  const birthdayName = (dayMonth: string) =>
    `Birthday, Gym, all day, repeats every year on ${dayMonth}`;
  const ON_25_FEB = birthdayName("25 February");
  const ON_28_FEB = birthdayName("28 February");
  const ON_4_MAR = birthdayName("4 March");
  const ON_1_MAR = birthdayName("1 March");

  /** Block 1: an all-day yearly Birthday from `date` February 2026. */
  function birthdayFrom(date: number): Event {
    return {
      ...timed(
        "Birthday",
        new Date(2026, 1, date),
        new Date(2026, 1, date + 1),
      ),
      allDay: true,
      recurrence: { freq: "yearly", until: null, tz: DEVICE_TZ },
    };
  }

  /** CAL-075's reader, declared here because its copy is local to that describe. */
  const focusAt = () => {
    const active = document.activeElement;
    return {
      day: active?.closest("[data-day]")?.getAttribute("data-day") ?? null,
      name: active?.getAttribute("aria-label") ?? null,
      key: active?.getAttribute("data-chip-key") ?? null,
    };
  };

  const birthdayIn = (el: HTMLElement, name: string) =>
    within(el).queryAllByRole("button", { name });

  /** Every Birthday chip in `el`, whatever its repeat part: for counts and absences. */
  const anyBirthdayIn = (el: HTMLElement) =>
    within(el).queryAllByRole("button", { name: /^Birthday, / });

  function birthdayChipOn(
    grid: HTMLElement,
    day: string,
    name: string,
  ): HTMLElement {
    const [chip] = birthdayIn(monthCell(grid, day), name);
    expect(chip, `no Birthday chip on ${day}`).toBeDefined();
    return chip as HTMLElement;
  }

  /** February 2028's grid once a Birthday chip named `name` is drawn on `day`. */
  async function februaryWithBirthdayOn(
    day: string,
    name: string,
  ): Promise<HTMLElement> {
    const grid = await settledGrid("February 2028");
    await waitFor(() =>
      expect(birthdayIn(monthCell(grid, day), name).length).toBeGreaterThan(0),
    );
    return grid;
  }

  /**
   * AC-1 and AC-2's move of `birthday` (from 25 February, already seeded
   * with `useMoves`), confirmed for the whole series, up to the redrawn chip.
   */
  async function moveSeries25FebByAWeek(birthday: Event): Promise<HTMLElement> {
    const { user, actions, over } = renderSeriesPage("/month/2028-02");
    const grid = await februaryWithBirthdayOn("Friday 25 February", ON_25_FEB);
    expect(anyBirthdayIn(grid)).toHaveLength(1);
    birthdayChipOn(grid, "Friday 25 February", ON_25_FEB).focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      birthday.id,
      { startsAt: new Date(2026, 2, 4), endsAt: new Date(2026, 2, 5) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        birthdayIn(monthCell(grid, "Saturday 4 March"), ON_4_MAR),
      ).toHaveLength(1),
    );
    expect(anyBirthdayIn(grid)).toHaveLength(1);
    return grid;
  }

  /**
   * AC-3 and AC-4's move of `birthday` (from 28 February, already seeded
   * with `useMoves`), confirmed for the whole series, up to the redrawn chip.
   */
  async function moveSeries28FebByADay(birthday: Event): Promise<HTMLElement> {
    const { user, actions, over } = renderSeriesPage("/month/2028-02");
    const grid = await februaryWithBirthdayOn("Monday 28 February", ON_28_FEB);
    birthdayChipOn(grid, "Monday 28 February", ON_28_FEB).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      birthday.id,
      { startsAt: new Date(2026, 2, 1), endsAt: new Date(2026, 2, 2) },
      STAMP,
    ]);
    expect(over.setOverride).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        birthdayIn(monthCell(grid, "Wednesday 1 March"), ON_1_MAR),
      ).toHaveLength(1),
    );
    expect(anyBirthdayIn(monthCell(grid, "Monday 28 February"))).toHaveLength(
      0,
    );
    expect(anyBirthdayIn(monthCell(grid, "Tuesday 29 February"))).toHaveLength(
      0,
    );
    expect(anyBirthdayIn(grid)).toHaveLength(1);
    return grid;
  }

  it('AC-1: Alt+↓ on the Friday 25 February 2028 chip of a yearly series from 25 February 2026, "All events in the series": focus is on the Birthday chip in Saturday 4 March\'s cell', async () => {
    const birthday = birthdayFrom(25);
    useMoves([birthday]);
    const grid = await moveSeries25FebByAWeek(birthday);
    await waitFor(() =>
      expect(focusAt()).toStrictEqual({
        day: "2028-03-04",
        name: ON_4_MAR,
        key: `${birthday.id}@2028-03-04`,
      }),
    );
    expect(birthdayChipOn(grid, "Saturday 4 March", ON_4_MAR)).toHaveFocus();
  });

  it('AC-2: the same whole-series move toasts "Moved to Sat 4 Mar", the day the occurrence is drawn, with Undo', async () => {
    const birthday = birthdayFrom(25);
    useMoves([birthday]);
    await moveSeries25FebByAWeek(birthday);
    await expectUndoToast("Moved to Sat 4 Mar");
  });

  it('AC-3: Alt+→ on the Monday 28 February 2028 chip of a yearly series from 28 February 2026, "All events in the series": focus is on the Birthday chip in Wednesday 1 March\'s cell', async () => {
    const birthday = birthdayFrom(28);
    useMoves([birthday]);
    const grid = await moveSeries28FebByADay(birthday);
    await waitFor(() =>
      expect(focusAt()).toStrictEqual({
        day: "2028-03-01",
        name: ON_1_MAR,
        key: `${birthday.id}@2028-03-01`,
      }),
    );
    expect(birthdayChipOn(grid, "Wednesday 1 March", ON_1_MAR)).toHaveFocus();
  });

  it('AC-4: the same whole-series move toasts "Moved to Wed 1 Mar", not the asked Tuesday 29 February, with Undo', async () => {
    const birthday = birthdayFrom(28);
    useMoves([birthday]);
    await moveSeries28FebByADay(birthday);
    await expectUndoToast("Moved to Wed 1 Mar");
  });

  it('AC-5: Alt+↓ on the Friday 25 February 2028 chip, "This event only": the toast still names the asked day, "Moved to Fri 3 Mar", and the chip is in Friday 3 March\'s cell', async () => {
    const birthday = birthdayFrom(25);
    useMoves([birthday]);
    const { user, actions, over } = renderSeriesPage("/month/2028-02");
    const grid = await februaryWithBirthdayOn("Friday 25 February", ON_25_FEB);
    birthdayChipOn(grid, "Friday 25 February", ON_25_FEB).focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      birthday.id,
      "2028-02-25",
      { startsAt: new Date(2028, 2, 3), endsAt: new Date(2028, 2, 4) },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        birthdayIn(monthCell(grid, "Friday 3 March"), ON_25_FEB),
      ).toHaveLength(1),
    );
    expect(anyBirthdayIn(monthCell(grid, "Friday 25 February"))).toHaveLength(
      0,
    );
    await expectUndoToast("Moved to Fri 3 Mar");
  });
});

// CAL-121 R-2 (diff review round 1, finding 1; AC-3, AC-5, owner answer 3
// "series edits work as today"). An all-day series this story creates is
// stored as Block 4 stores it: UTC-midnight instants, `startDate`/`endDate`,
// zone keys. On a device west of UTC (Chicago, set by `zoned`, asserted)
// those instants are the evening BEFORE the series' first day, so a reader
// that takes the stored row's wall time for the series' own (`seriesSpan`,
// `landedStart`) is off by the device's UTC offset. These cases go through
// the page as the owner would: the sheet's "All events in the series", and a
// keyboard move of a yearly occurrence. MECHANICAL: the wall times are the
// ones entered, the day the one moved to; voice.md's toast.
const CHICAGO_TZ = "America/Chicago";

/** Block 4's stored row for an all-day `freq` series on `date` alone, in Chicago. */
function storedAllDaySeries(
  title: string,
  date: string,
  next: string,
  freq: "weekly" | "yearly",
): Event {
  return {
    ...timed(
      title,
      new Date(`${date}T00:00:00.000Z`),
      new Date(`${next}T00:00:00.000Z`),
    ),
    allDay: true,
    startDate: date,
    endDate: date,
    startTz: CHICAGO_TZ,
    endTz: CHICAGO_TZ,
    recurrence: { freq, until: null, tz: CHICAGO_TZ },
  };
}

/** The server's day rule (migration 0006, step 3): the UTC date of t + 13 h. */
const serverDay = (t: Date) =>
  new Date(t.getTime() + 13 * 3_600_000).toISOString().slice(0, 10);

/**
 * useMoves, with the update the server's trigger makes to an all-day row whose
 * instants moved and whose dates did not: the dates re-derived from the
 * instants (migration 0006, step 3, `rederive`). Without it the fake would
 * keep the old dates and draw a moved dated series on its old day.
 */
function useMovesRederived(initial: Event[]): void {
  useMoves(initial);
  writes.update.mockImplementation(async (id, patch) => {
    const old = rows.find((r) => r.id === id) as Event;
    const next = { ...old, ...patch };
    const rederive =
      next.allDay &&
      next.startDate === old.startDate &&
      next.endDate === old.endDate &&
      (next.startsAt.getTime() !== old.startsAt.getTime() ||
        next.endsAt.getTime() !== old.endsAt.getTime());
    if (!rederive) return stampRow(id, patch);
    const startDate = serverDay(next.startsAt);
    const lastDay = new Date(
      Date.parse(`${serverDay(next.endsAt)}T00:00:00Z`) - 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    return stampRow(id, {
      ...patch,
      startDate,
      endDate: lastDay < startDate ? startDate : lastDay,
    });
  });
}

describe("an all-day series stored at UTC midnights, edited for all events on a device west of UTC (CAL-121 R-2)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it('the 10 December occurrence of a weekly all-day series from Thursday 3 December, made timed 14:00 to 15:00 for "All events in the series" in Chicago: the series is written as 3 December 14:00 to 15:00 local, not the device\'s UTC offset (08:00 to 09:00)', async () => {
    await zoned(CHICAGO_TZ, async () => {
      const name = "Standup, Gym, all day, repeats every Thursday";
      const series = storedAllDaySeries(
        "Standup",
        "2026-12-03",
        "2026-12-04",
        "weekly",
      );
      useMoves([series]);
      const { user, actions, over } = renderSeriesPage("/month/2026-12");
      const grid = await settledGrid("December 2026");
      const [chip] = await within(
        monthCell(grid, "Thursday 10 December"),
      ).findAllByRole("button", { name });
      expect(
        within(monthCell(grid, "Wednesday 9 December")).queryAllByRole(
          "button",
          { name },
        ),
      ).toHaveLength(0);
      await user.click(chip as HTMLElement);
      await screen.findByRole("dialog", { name: "Edit event: Standup" });
      await user.click(screen.getByRole("switch", { name: "All day" }));
      fireEvent.change(dateField("Start time"), { target: { value: "14:00" } });
      fireEvent.change(dateField("End time"), { target: { value: "15:00" } });
      expect(dateField("Start date")).toHaveValue("2026-12-10");
      expect(dateField("End date")).toHaveValue("2026-12-10");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await confirmScope(
        user,
        await changeDialog(),
        "All events in the series",
        "Save",
      );
      await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
        series.id,
        {
          allDay: false,
          startsAt: new Date(2026, 11, 3, 14, 0),
          endsAt: new Date(2026, 11, 3, 15, 0),
        },
        STAMP,
      ]);
      expect(over.setOverride).not.toHaveBeenCalled();
    });
  });

  /**
   * CAL-134 Block 2: named for the chip's own occurrence date, so the
   * whole-series move renames it, "every year on 3 December" to "every year
   * on 4 December".
   */
  const ON_3_DEC =
    "Anniversary, Gym, all day, repeats every year on 3 December";
  const ON_4_DEC =
    "Anniversary, Gym, all day, repeats every year on 4 December";
  /** Any Anniversary chip, whatever its repeat part: for absences. */
  const ANY_ANNIVERSARY = /^Anniversary, /;

  /** A yearly all-day Anniversary from 3 December 2026, stored as Block 4 stores it. */
  const anniversary = () =>
    storedAllDaySeries("Anniversary", "2026-12-03", "2026-12-04", "yearly");

  /**
   * The Friday 3 December 2027 chip of `series` (already seeded with
   * `useMovesRederived`) moved one day later with Alt+→ for "All events in
   * the series", up to the redrawn chip on Saturday 4 December. Runs inside
   * `zoned(CHICAGO_TZ)`.
   */
  async function moveAnniversary2027ByADay(
    series: Event,
  ): Promise<(day: string, name: string | RegExp) => HTMLElement[]> {
    const { user, actions, over } = renderSeriesPage("/month/2027-12");
    const grid = await settledGrid("December 2027");
    const inCell = (day: string, name: string | RegExp) =>
      within(monthCell(grid, day)).queryAllByRole("button", {
        name,
      });
    await waitFor(() =>
      expect(inCell("Friday 3 December", ON_3_DEC)).toHaveLength(1),
    );
    (inCell("Friday 3 December", ON_3_DEC)[0] as HTMLElement).focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await confirmScope(
      user,
      await changeDialog(),
      "All events in the series",
      "Save",
    );
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(over.setOverride).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(inCell("Saturday 4 December", ON_4_DEC)).toHaveLength(1),
    );
    expect(inCell("Friday 3 December", ANY_ANNIVERSARY)).toHaveLength(0);
    expect(actions.updateEvent.mock.calls[0]?.[0]).toBe(series.id);
    return inCell;
  }

  it('Alt+→ on the Friday 3 December 2027 chip of a yearly all-day series from 3 December 2026, "All events in the series", in Chicago: focus is on the chip in Saturday 4 December\'s cell, not on a 3 December chip that is not there', async () => {
    await zoned(CHICAGO_TZ, async () => {
      const series = anniversary();
      useMovesRederived([series]);
      const inCell = await moveAnniversary2027ByADay(series);
      await waitFor(() =>
        expect(document.activeElement).toHaveAttribute(
          "data-chip-key",
          `${series.id}@2027-12-04`,
        ),
      );
      expect(inCell("Saturday 4 December", ON_4_DEC)[0]).toHaveFocus();
    });
  });

  it('the same whole-series move in Chicago toasts "Moved to Sat 4 Dec", the day the occurrence is drawn, not "Moved to Fri 3 Dec", with Undo', async () => {
    await zoned(CHICAGO_TZ, async () => {
      const series = anniversary();
      useMovesRederived([series]);
      await moveAnniversary2027ByADay(series);
      await expectUndoToast("Moved to Sat 4 Dec");
    });
  });

  // CAL-121 R-4 (diff review round 2, finding 2). `landedStart` counts the
  // years from the series' PLACED start. A series from 1 January stored at
  // UTC midnights starts, on the stored instants, on 31 December of the year
  // before in Chicago, so a reader of the stored start counts one year too
  // many and lands the 2028 occurrence on 2 January 2029. The 3 December
  // series above cannot tell the two apart (same year either way).
  it('Alt+→ on the Saturday 1 January 2028 chip of a yearly all-day series from 1 January 2027 stored at UTC midnights, "All events in the series", in Chicago: focus is on the chip key @2028-01-02, not 2 January 2029', async () => {
    await zoned(CHICAGO_TZ, async () => {
      // CAL-134 Block 2: renamed by the move, as its occurrence date moves.
      const on1Jan = "New Year, Gym, all day, repeats every year on 1 January";
      const on2Jan = "New Year, Gym, all day, repeats every year on 2 January";
      const series = storedAllDaySeries(
        "New Year",
        "2027-01-01",
        "2027-01-02",
        "yearly",
      );
      useMovesRederived([series]);
      const { user, actions, over } = renderSeriesPage("/month/2028-01");
      const grid = await settledGrid("January 2028");
      const inCell = (day: string, name: string) =>
        within(monthCell(grid, day)).queryAllByRole("button", { name });
      await waitFor(() =>
        expect(inCell("Saturday 1 January", on1Jan)).toHaveLength(1),
      );
      (inCell("Saturday 1 January", on1Jan)[0] as HTMLElement).focus();
      await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
      await confirmScope(
        user,
        await changeDialog(),
        "All events in the series",
        "Save",
      );
      await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent.mock.calls[0]?.[0]).toBe(series.id);
      expect(over.setOverride).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(inCell("Sunday 2 January", on2Jan)).toHaveLength(1),
      );
      await waitFor(() =>
        expect(document.activeElement).toHaveAttribute(
          "data-chip-key",
          `${series.id}@2028-01-02`,
        ),
      );
      expect(inCell("Sunday 2 January", on2Jan)[0]).toHaveFocus();
    });
  });
});

// CAL-045 Contract, Blocks 3 and 4: the page's one new prop, `sheetSync`,
// reaches the sheet as its `sync`. CAL-013's renderUndoPage harness with a
// fake SheetSync of three vi.fns; the event's store row carries
// `sync: "failed"`, as the cached events store marks it (CAL-015 Block 6), so
// its chip is "..., not synced". MECHANICAL: voice.md's "{title} couldn't
// sync.", the fixture's message.
describe("a failed sync through the page (CAL-045 AC-1, Block 3)", () => {
  it('clicking a "not synced" chip opens its sheet with the strip: "Swim couldn\'t sync." then "invalid input", Retry and Discard', async () => {
    const swim: Event = { ...swim15(), sync: "failed" };
    useWrites([swim]);
    const sync = {
      failedOp: vi.fn<SheetSync["failedOp"]>(async () => ({
        seq: 7,
        message: "invalid input",
      })),
      retry: vi.fn<SheetSync["retry"]>(async () => {}),
      discard: vi.fn<SheetSync["discard"]>(async () => null),
    };
    const { user } = renderUndoPage("/month/2026-10", NOW, (a) => a, sync);
    await user.click(
      await screen.findByRole("button", { name: `${SWIM_NAME}, not synced` }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Edit event: Swim",
    });
    const strip = await within(dialog).findByRole("alert");
    const text = strip.textContent ?? "";
    const lead = "Swim couldn't sync.";
    const start = text.indexOf(lead);
    expect(start, `strip text ${JSON.stringify(text)}`).toBeGreaterThanOrEqual(
      0,
    );
    expect(
      text.indexOf("invalid input", start + lead.length),
      `strip text ${JSON.stringify(text)}`,
    ).toBeGreaterThan(start);
    expect(
      within(strip).getByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();
    expect(
      within(strip).getByRole("button", { name: "Discard" }),
    ).toBeInTheDocument();
    expect(sync.failedOp).toHaveBeenCalledWith(swim.id);
  });
});

// CAL-057 Contract, Block 6 (AC-5's wiring; AC-3 through the page). The page
// with the two new optional props: `reminders` (a RemindersStore it
// subscribes to and builds ChipRemindersContext from - live templates only,
// occurrenceDate null and deletedAt == null) and `reminderActions` (handed to
// the sheet with the store). The store is the overridesStoreOf() discipline:
// loading until refresh(), then ready with the rows given. MECHANICAL: chips
// are found by their exact accessible name.

describe("CAL-057 reminders through the page (AC-5, Block 6)", () => {
  function reminderRow(
    n: number,
    eventId: string,
    minutesBefore: number,
    extra: Partial<Reminder> = {},
  ): Reminder {
    return {
      id: `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      eventId,
      minutesBefore,
      sentAt: null,
      occurrenceDate: null,
      deletedAt: null,
      createdAt: STAMP,
      updatedAt: STAMP,
      ...extra,
    };
  }

  function remindersStoreOf(rows: Reminder[]): RemindersStore {
    let snap: RemindersSnapshot = { status: "loading", reminders: [] };
    const listeners = new Set<() => void>();
    return {
      refresh: async () => {
        snap = { status: "ready", reminders: [...rows] };
        for (const listener of listeners) listener();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSnapshot: () => snap,
    };
  }

  function renderWithReminders(
    store: RemindersStore,
    reminderActions?: ReminderActions,
  ) {
    const user = userEvent.setup();
    const page = (
      <CalendarPage
        kinds={createKindsStore(kindsRepo)}
        events={createEventsStore(eventsRepo)}
        overrides={overridesStoreOf()}
        reminders={store}
        reminderActions={reminderActions}
        now={() => NOW}
      />
    );
    render(
      <MemoryRouter initialEntries={["/month/2026-10"]}>
        <Routes>
          <Route path="/month/:ym" element={page} />
        </Routes>
      </MemoryRouter>,
    );
    return { user };
  }

  it('a live template of 30 names that chip ", reminder 30 minutes before"; a cleared template and an occurrence row name nothing', async () => {
    const dentist = timed(
      "Dentist",
      new Date(2026, 9, 14, 9, 0),
      new Date(2026, 9, 14, 10, 30),
    );
    const swim = timed(
      "Swim",
      new Date(2026, 9, 15, 14, 0),
      new Date(2026, 9, 15, 15, 0),
    );
    const film = timed(
      "Film",
      new Date(2026, 9, 16, 20, 0),
      new Date(2026, 9, 16, 22, 0),
    );
    eventsRepo.listLive.mockResolvedValue({
      status: "ok",
      rows: [dentist, swim, film],
    });
    renderWithReminders(
      remindersStoreOf([
        reminderRow(1, dentist.id, 30),
        reminderRow(2, swim.id, 60, { deletedAt: STAMP }),
        reminderRow(3, film.id, 15, { occurrenceDate: "2026-10-16" }),
      ]),
    );
    const grid = await settledGrid("October 2026");
    expect(
      await within(grid).findByRole("button", {
        name: "Dentist, Gym, 09:00 to 10:30, reminder 30 minutes before",
      }),
    ).toBeInTheDocument();
    expect(
      within(grid).getByRole("button", { name: "Swim, Gym, 14:00 to 15:00" }),
    ).toBeInTheDocument();
    expect(
      within(grid).getByRole("button", { name: "Film, Gym, 20:00 to 22:00" }),
    ).toBeInTheDocument();
  });

  it("the chip's sheet shows the reminder and saves a change through the given reminderActions", async () => {
    const dentist = timed(
      "Dentist",
      new Date(2026, 9, 14, 9, 0),
      new Date(2026, 9, 14, 10, 30),
    );
    eventsRepo.listLive.mockResolvedValue({ status: "ok", rows: [dentist] });
    const reminderActions = {
      setReminder: vi.fn<ReminderActions["setReminder"]>(
        async (eventId, minutesBefore) => ({
          status: "ok",
          row: reminderRow(1, eventId, minutesBefore),
        }),
      ),
      clearReminder: vi.fn<ReminderActions["clearReminder"]>(async () => ({
        status: "ok",
        row: null,
      })),
    };
    const { user } = renderWithReminders(
      remindersStoreOf([reminderRow(1, dentist.id, 30)]),
      reminderActions,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Dentist, Gym, 09:00 to 10:30, reminder 30 minutes before",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Edit event: Dentist",
    });
    const select = within(dialog).getByRole("combobox", { name: "Reminder" });
    await waitFor(() => expect(select).toHaveValue("30"));
    await user.selectOptions(select, "1 day before");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(reminderActions.setReminder).toHaveBeenCalledTimes(1),
    );
    expect(reminderActions.setReminder.mock.calls[0]).toStrictEqual([
      dentist.id,
      1440,
    ]);
  });
});

// CAL-058 Contract, Blocks 1 to 3 (AC-1 to AC-3, PO decisions 1 and 2). A
// tapped reminder opens /day/{yyyy-MM-dd}?event={id} (CAL-028); the page
// opens that event's sheet once, on the occurrence of the day the path
// names, and removes `event` from the URL with a replace. Rendered like
// renderSheetPage (toolbar, the four routes, the real RouteFocus, Where for
// `at` and `go`), entered through MemoryRouter initialEntries - a string,
// or a location with search and state - and with the page's overrides
// store injectable, so a case can hold the overrides back. DeepLinkQuery
// shows what Where does not: the search string, the router state and the
// last navigation's type (REPLACE, not PUSH). MECHANICAL throughout: the
// sheet is found by its dialog name, the event by its Title and date
// fields, the URL by its parsed search. Tuesday 3 November 2026 is the day.
describe("/day/{date}?event={id} opens that event's sheet once (CAL-058 AC-1 to AC-3)", () => {
  function DeepLinkQuery(): JSX.Element {
    const { search, state } = useLocation();
    const type = useNavigationType();
    return (
      <>
        <p data-testid="deep-link-search">{search}</p>
        <p data-testid="deep-link-state">{JSON.stringify(state ?? null)}</p>
        <p data-testid="deep-link-nav">{type}</p>
      </>
    );
  }

  function renderDeepLink(
    entries: InitialEntry[],
    options: { initialIndex?: number; overrides?: OverridesStore } = {},
  ) {
    const user = userEvent.setup();
    const kinds: KindsStore = createKindsStore(kindsRepo);
    const events: EventsStore = createEventsStore(eventsRepo);
    const page = (
      <CalendarPage
        kinds={kinds}
        events={events}
        overrides={options.overrides ?? overridesStoreOf()}
        now={() => NOW}
        actions={actionsOver(events)}
      />
    );
    render(
      <MemoryRouter
        initialEntries={entries}
        initialIndex={options.initialIndex}
      >
        <header>
          <CalendarToolbar now={() => NOW} />
        </header>
        <main>
          <Routes>
            <Route path="/" element={page} />
            <Route path="/month/:ym" element={page} />
            <Route path="/week/:date" element={page} />
            <Route path="/day/:date" element={page} />
          </Routes>
        </main>
        <RouteFocus />
        <Where />
        <DeepLinkQuery />
      </MemoryRouter>,
    );
    return { user, events };
  }

  /** The location's search, as [key, value] pairs in order. */
  const query = () => [
    ...new URLSearchParams(
      screen.getByTestId("deep-link-search").textContent ?? "",
    ).entries(),
  ];
  const routerState = () =>
    JSON.parse(screen.getByTestId("deep-link-state").textContent ?? "null");
  const navType = () => screen.getByTestId("deep-link-nav").textContent;

  /** Lets every pending effect, microtask and store notification run. */
  async function flush(): Promise<void> {
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
  }

  const nov = (date: number, hour = 0, minute = 0) =>
    new Date(2026, 10, date, hour, minute);

  const DENTIST_NAME = "Dentist, Gym, 10:00 to 11:00";
  const dentist = () => timed("Dentist", nov(3, 10), nov(3, 11));
  /** Another event on the 3rd: its chip says the events have loaded. */
  const anchor = () => timed("Anchor", nov(3, 15), nov(3, 16));
  const ANCHOR_NAME = "Anchor, Gym, 15:00 to 16:00";

  /** A weekly series on Tuesdays 09:00 - 10:00 from Tuesday 13 October. */
  function cycleSeries(): Event {
    return {
      ...timed("Cycle", oct(13, 9), oct(13, 10)),
      recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
    };
  }
  const CYCLE_NAME = "Cycle, Gym, 09:00 to 10:00, repeats every Tuesday";

  async function expectSheetOn(
    title: string,
    startDate: string,
    startTime: string,
    endDate: string,
    endTime: string,
  ): Promise<void> {
    await screen.findByRole("dialog", { name: `Edit event: ${title}` });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(titleInput()).toHaveValue(title);
    expect(dateField("Start date")).toHaveValue(startDate);
    expect(dateField("Start time")).toHaveValue(startTime);
    expect(dateField("End date")).toHaveValue(endDate);
    expect(dateField("End time")).toHaveValue(endTime);
  }

  describe("a cached event on that day (AC-1, Blocks 2 and 3)", () => {
    it("opens the sheet on that event in the day view, and removes `event` from the URL", async () => {
      const event = dentist();
      useWrites([anchor(), event]);
      renderDeepLink([`/day/2026-11-03?event=${event.id}`]);
      await screen.findByRole("button", { name: DENTIST_NAME });
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );
      expect(at()).toBe("at /day/2026-11-03");
      await waitFor(() => expect(query()).toStrictEqual([]));
      expect(at()).toBe("at /day/2026-11-03");
    });

    it("the removal is a replace that keeps every other query key and the router state", async () => {
      const event = dentist();
      useWrites([event]);
      renderDeepLink([
        {
          pathname: "/day/2026-11-03",
          search: `?from=push&event=${event.id}&x=1`,
          state: { via: "notification" },
        },
      ]);
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );
      await waitFor(() =>
        expect(query()).toStrictEqual([
          ["from", "push"],
          ["x", "1"],
        ]),
      );
      expect(at()).toBe("at /day/2026-11-03");
      expect(routerState()).toStrictEqual({ via: "notification" });
      expect(navType()).toBe("REPLACE");
    });

    it("history does not grow: Back after it opened leaves the day for the entry before it, not the ?event= URL", async () => {
      const event = dentist();
      useWrites([event]);
      const { user } = renderDeepLink(
        ["/month/2026-11", `/day/2026-11-03?event=${event.id}`],
        { initialIndex: 1 },
      );
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );
      await waitFor(() => expect(query()).toStrictEqual([]));
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => go(-1));
      await waitFor(() => expect(at()).toBe("at /month/2026-11"));
      expect(query()).toStrictEqual([]);
    });

    it("once: a later store update keeps exactly one sheet; after Close, another update does not reopen it", async () => {
      const event = dentist();
      useWrites([event]);
      const { user, events } = renderDeepLink([
        `/day/2026-11-03?event=${event.id}`,
      ]);
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );

      rows.push(anchor());
      await act(async () => events.refresh());
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(
        screen.getByRole("dialog", { name: "Edit event: Dentist" }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      rows.push(timed("Later", nov(3, 18), nov(3, 19)));
      await act(async () => events.refresh());
      await screen.findByRole("button", { name: /^Later, / });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("closing the sheet returns focus to the event's chip, as after a click", async () => {
      const event = dentist();
      useWrites([event]);
      const { user } = renderDeepLink([`/day/2026-11-03?event=${event.id}`]);
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );
      await user.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expectFocusedChip(event.id, DENTIST_NAME));
    });

    it.each([
      ["the month", "/month/2026-11"],
      ["the same day without the key", "/day/2026-11-03"],
    ])(
      "a later in-app navigation from %s to /day/2026-11-03?event= opens the sheet too, and removes the key",
      async (_from, start) => {
        const event = dentist();
        useWrites([event]);
        renderDeepLink([start]);
        await screen.findByRole("button", { name: DENTIST_NAME });
        await flush();
        expect(screen.queryByRole("dialog")).toBeNull();
        await act(async () => go(`/day/2026-11-03?event=${event.id}`));
        await expectSheetOn(
          "Dentist",
          "2026-11-03",
          "10:00",
          "2026-11-03",
          "11:00",
        );
        await waitFor(() => expect(query()).toStrictEqual([]));
        expect(at()).toBe("at /day/2026-11-03");
      },
    );

    it.each([
      ["month", "/month/2026-11"],
      ["week", "/week/2026-11-03"],
    ])(
      "on a %s path the key is ignored and kept; the same id on the day path opens",
      async (_view, path) => {
        const event = dentist();
        useWrites([event]);
        renderDeepLink([`${path}?event=${event.id}`]);
        await screen.findByRole("button", { name: DENTIST_NAME });
        await flush();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(query()).toStrictEqual([["event", event.id]]);
        expect(at()).toBe(`at ${path}`);

        await act(async () => go(`/day/2026-11-03?event=${event.id}`));
        await expectSheetOn(
          "Dentist",
          "2026-11-03",
          "10:00",
          "2026-11-03",
          "11:00",
        );
      },
    );

    // Block 2: `/` is not a day path even when it shows today's day view
    // (cc.view = "day"), so the key is ignored and kept there too. The page
    // reads cc.view itself; the file's afterEach clears localStorage.
    it('on / with cc.view = "day" (today\'s day view) the key is ignored and kept; the same id on /day/<today> opens', async () => {
      localStorage.setItem("cc.view", "day");
      const event = timed("Dentist", oct(14, 10), oct(14, 11));
      useWrites([event]);
      renderDeepLink([`/?event=${event.id}`]);
      await screen.findByRole("grid", { name: "Wednesday 14 October 2026" });
      await screen.findByRole("button", { name: DENTIST_NAME });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(query()).toStrictEqual([["event", event.id]]);
      expect(at()).toBe("at /");

      await act(async () => go(`/day/2026-10-14?event=${event.id}`));
      await expectSheetOn(
        "Dentist",
        "2026-10-14",
        "10:00",
        "2026-10-14",
        "11:00",
      );
    });

    it("a cached event on another day opens nothing on the 3rd, and the key is still removed; on its own day it opens", async () => {
      const fifth = timed("Physio", nov(5, 10), nov(5, 11));
      useWrites([anchor(), fifth]);
      renderDeepLink([`/day/2026-11-03?event=${fifth.id}`]);
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(query()).toStrictEqual([]));

      await act(async () => go(`/day/2026-11-05?event=${fifth.id}`));
      await expectSheetOn(
        "Physio",
        "2026-11-05",
        "10:00",
        "2026-11-05",
        "11:00",
      );
    });

    it("a cancelled occurrence on the 3rd opens nothing; the series' occurrence on the 10th opens", async () => {
      const cycle = cycleSeries();
      useWrites([anchor(), cycle]);
      overrideRows = [cancelled(cycle.id, "2026-11-03")];
      renderDeepLink([`/day/2026-11-03?event=${cycle.id}`]);
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      expect(screen.queryByRole("button", { name: CYCLE_NAME })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(query()).toStrictEqual([]));

      await act(async () => go(`/day/2026-11-10?event=${cycle.id}`));
      await expectSheetOn(
        "Cycle",
        "2026-11-10",
        "09:00",
        "2026-11-10",
        "10:00",
      );
    });

    it("an occurrence does not open before the overrides are read: cancelled on the 3rd by overrides that arrive late, it never opens", async () => {
      const cycle = cycleSeries();
      useWrites([cycle]);
      overrideRows = [cancelled(cycle.id, "2026-11-03")];
      const late = heldOverridesStore();
      renderDeepLink([`/day/2026-11-03?event=${cycle.id}`], {
        overrides: late.store,
      });
      // While the overrides load, the day still shows the 3rd's occurrence.
      await screen.findByRole("button", { name: CYCLE_NAME });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => late.release());
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: CYCLE_NAME })).toBeNull(),
      );
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(query()).toStrictEqual([]));

      await act(async () => go(`/day/2026-11-10?event=${cycle.id}`));
      await expectSheetOn(
        "Cycle",
        "2026-11-10",
        "09:00",
        "2026-11-10",
        "10:00",
      );
    });
  });

  describe("an id not in the cache, and a malformed id (AC-2, Blocks 2 and 3)", () => {
    it("the row arriving only after the first render (a slow load) opens the sheet when it arrives, once", async () => {
      const event = dentist();
      useWrites([event]);
      const slow = held();
      eventsRepo.listLive.mockReturnValueOnce(slow.promise);
      const { events } = renderDeepLink([`/day/2026-11-03?event=${event.id}`]);
      await screen.findByRole("heading", { level: 1 });
      await flush();
      expect(document.querySelector("[data-event-id]")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();

      await act(async () => slow.release({ status: "ok", rows: [event] }));
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );
      rows.push(anchor());
      await act(async () => events.refresh());
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });

    it("an id not in the loaded cache opens nothing; when a later update in the same mount brings the row in, it opens then, once", async () => {
      const event = dentist();
      useWrites([anchor()]);
      const { user, events } = renderDeepLink([
        `/day/2026-11-03?event=${event.id}`,
      ]);
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(query()).toStrictEqual([]));

      rows.push(event);
      await act(async () => events.refresh());
      await expectSheetOn(
        "Dentist",
        "2026-11-03",
        "10:00",
        "2026-11-03",
        "11:00",
      );

      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      rows.push(timed("Later", nov(3, 18), nov(3, 19)));
      await act(async () => events.refresh());
      await screen.findByRole("button", { name: /^Later, / });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it.each([
      ["empty", "?event="],
      ["evt 1", "?event=evt%201"],
      ['a quote and a bracket, "]', "?event=%22%5D"],
      ["a repeated key whose first value is malformed", "?event=bad&event=@ID"],
    ])(
      "a malformed id (%s) opens nothing and is removed; a well-formed id on the same data then opens",
      async (_case, search) => {
        const event = dentist();
        useWrites([event]);
        renderDeepLink([`/day/2026-11-03${search.replace("@ID", event.id)}`]);
        await screen.findByRole("button", { name: DENTIST_NAME });
        await flush();
        expect(screen.queryByRole("dialog")).toBeNull();
        await waitFor(() => expect(query()).toStrictEqual([]));
        expect(at()).toBe("at /day/2026-11-03");
        await flush();
        expect(screen.queryByRole("dialog")).toBeNull();

        await act(async () => go(`/day/2026-11-03?event=${event.id}`));
        await expectSheetOn(
          "Dentist",
          "2026-11-03",
          "10:00",
          "2026-11-03",
          "11:00",
        );
      },
    );

    it("a pending id is dropped when the pathname changes: the row arriving on the next day, where it also shows, opens nothing", async () => {
      // 22:00 on the 3rd to 02:00 on the 4th: on both days' lists.
      const night = timed("Night shift", nov(3, 22), nov(4, 2));
      useWrites([anchor()]);
      const { events } = renderDeepLink([`/day/2026-11-03?event=${night.id}`]);
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      await waitFor(() => expect(query()).toStrictEqual([]));

      await act(async () => go("/day/2026-11-04"));
      await waitFor(() => expect(at()).toBe("at /day/2026-11-04"));
      rows.push(night);
      await act(async () => events.refresh());
      await waitFor(() =>
        expect(
          document.querySelector(`[data-event-id="${night.id}"]`),
        ).not.toBeNull(),
      );
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("a pending id is dropped when the row arrives while another sheet is open: that sheet stays, and nothing opens after it closes", async () => {
      const event = dentist();
      useWrites([anchor()]);
      const { user, events } = renderDeepLink([
        `/day/2026-11-03?event=${event.id}`,
      ]);
      await screen.findByRole("button", { name: ANCHOR_NAME });
      await flush();
      await waitFor(() => expect(query()).toStrictEqual([]));
      await user.keyboard("n");
      await screen.findByRole("dialog", { name: "New event" });

      rows.push(event);
      await act(async () => events.refresh());
      await screen.findByRole("button", { name: DENTIST_NAME });
      await flush();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(
        screen.getByRole("dialog", { name: "New event" }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      rows.push(timed("Later", nov(3, 18), nov(3, 19)));
      await act(async () => events.refresh());
      await screen.findByRole("button", { name: /^Later, / });
      await flush();
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  describe("a recurring series opens on the path's occurrence (AC-3, Block 3)", () => {
    it("a weekly series from 13 October opens on its 3 November occurrence, not the series' first date", async () => {
      const cycle = cycleSeries();
      useWrites([cycle]);
      renderDeepLink([`/day/2026-11-03?event=${cycle.id}`]);
      await screen.findByRole("button", { name: CYCLE_NAME });
      await expectSheetOn(
        "Cycle",
        "2026-11-03",
        "09:00",
        "2026-11-03",
        "10:00",
      );
      expect(screen.getByRole("combobox", { name: "Repeat" })).toHaveValue(
        "weekly",
      );
      await waitFor(() => expect(query()).toStrictEqual([]));
    });

    it("of two occurrences on the day (one running in from the night before), the one dated 3 November wins", async () => {
      const night = {
        ...timed("Night", nov(1, 23), nov(2, 1)),
        recurrence: { freq: "daily" as const, until: null, tz: DEVICE_TZ },
      };
      useWrites([night]);
      renderDeepLink([`/day/2026-11-03?event=${night.id}`]);
      // Precondition: the 3rd's list holds the 2nd's and the 3rd's occurrence.
      await waitFor(() =>
        expect(
          document.querySelectorAll(`[data-event-id="${night.id}"]`),
        ).toHaveLength(2),
      );
      await expectSheetOn(
        "Night",
        "2026-11-03",
        "23:00",
        "2026-11-04",
        "01:00",
      );
    });
  });
});

/**
 * CAL-058: an overrides store whose first load waits for release(), so a
 * case can render the events before the overrides are read. Then ready with
 * `overrideRows` as they are at that moment, as overridesStoreOf.
 */
function heldOverridesStore(): {
  store: OverridesStore;
  release: () => Promise<void>;
} {
  let snapshot: OverridesSnapshot = { status: "loading", overrides: [] };
  const listeners = new Set<() => void>();
  let open: () => void = () => {};
  const gate = new Promise<void>((done) => {
    open = done;
  });
  return {
    store: {
      refresh: async () => {
        await gate;
        snapshot = { status: "ready", overrides: [...overrideRows] };
        for (const listener of listeners) listener();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSnapshot: () => snapshot,
    },
    release: async () => {
      open();
      await gate;
    },
  };
}

// CAL-074 AC-1 to AC-5 (Contract Blocks 1, 4, 5 and 6), through the page on
// the day view of Tuesday 3 November 2026. Block 1's fixture, read out: the
// series CAL-058's tie-break case builds - "Night", 1 November 23:00 - 2
// November 01:00, daily, in the device's zone - and ONE override row for the
// 2026-11-02 occurrence setting title "Late shift" and nothing else, so the
// two chips have different names. On the 3rd the 2nd's occurrence is clipped
// to 00:00 - 01:00 and the 3rd's to 23:00 - 24:00; each chip's name carries
// its occurrence's real times, 23:00 to 01:00. MECHANICAL: a chip is found
// by its block's POSITION (the inline top, 48 px/h on the desktop: 0 px and
// 23 x 48 = 1104 px), never by its name or by document order, because the
// name and the order are what the defect gets wrong; the writes are pinned
// with toStrictEqual; the move is Alt+ArrowDown on a time-grid block, 15
// minutes later (CAL-013's "Alt+↓ on a focused week block" case, read out).
describe("two occurrences of one series on the same day are told apart (CAL-074 AC-1 to AC-5)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const DAY = "Tuesday 3 November 2026";
  const LATE_SHIFT_NAME = "Late shift, Gym, 23:00 to 01:00, repeats every day";
  const NIGHT_NAME = "Night, Gym, 23:00 to 01:00, repeats every day";

  /** Block 1: the series, with the 2 November override in `overrideRows`. */
  function useNightSeries(): Event {
    const night: Event = {
      ...timed("Night", nov(1, 23), nov(2, 1)),
      recurrence: { freq: "daily", until: null, tz: DEVICE_TZ },
    };
    useMoves([night]);
    overrideRows = [
      overrideOf(night.id, "2026-11-02", { title: "Late shift" }),
    ];
    return night;
  }

  /** The inline top of the block holding `el`; undefined if none does. */
  function blockTop(el: Element | null): string | undefined {
    let up = el?.parentElement ?? null;
    while (up !== null && up.style.top === "") up = up.parentElement;
    return up?.style.top;
  }

  /** The focused element, as [its block's top, its accessible name]. */
  const focused = () => [
    blockTop(document.activeElement),
    document.activeElement?.getAttribute("aria-label"),
  ];

  /** The one chip in 3 November's column whose block's inline top is `top`. */
  function chipAtTop(top: string): HTMLElement {
    const column = document.querySelector<HTMLElement>(
      '[data-day="2026-11-03"]',
    );
    expect(column, "no column marked data-day=2026-11-03").not.toBeNull();
    const found = within(column as HTMLElement)
      .queryAllByRole("button")
      .filter((chip) => blockTop(chip) === top);
    expect(found, `chips whose block starts at top ${top}`).toHaveLength(1);
    return found[0] as HTMLElement;
  }
  const chipAt = (hour: number) => chipAtTop(`${hour * 48}px`);

  /** The day view once both occurrences' blocks are in. */
  async function dayWithBoth(): Promise<HTMLElement> {
    const grid = await settledGrid(DAY);
    await waitFor(() =>
      expect(
        within(grid).queryAllByRole("button", { name: /repeats every day$/ }),
      ).toHaveLength(2),
    );
    return grid;
  }

  async function expectSheet(
    title: string,
    start: [string, string],
    end: [string, string],
  ): Promise<void> {
    // Any sheet, then its name: a sheet on the wrong occurrence fails with
    // a diff of the two titles rather than a timeout.
    const sheet = await screen.findByRole("dialog");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(sheet).toHaveAccessibleName(`Edit event: ${title}`);
    expect(titleInput()).toHaveValue(title);
    expect(
      [
        dateField("Start date"),
        dateField("Start time"),
        dateField("End date"),
        dateField("End time"),
      ].map((f) => (f as HTMLInputElement).value),
    ).toStrictEqual([...start, ...end]);
  }

  it('AC-1: the block at 00:00 is the chip "Late shift, ..." and the block at 23:00 is "Night, ..." - one of each', async () => {
    useNightSeries();
    renderSeriesPage("/day/2026-11-03");
    const grid = await dayWithBoth();
    expect([
      chipAt(0).getAttribute("aria-label"),
      chipAt(23).getAttribute("aria-label"),
    ]).toStrictEqual([LATE_SHIFT_NAME, NIGHT_NAME]);
    expect(
      within(grid).getAllByRole("button", { name: /^Night, / }),
    ).toHaveLength(1);
    expect(
      within(grid).getAllByRole("button", { name: /^Late shift, / }),
    ).toHaveLength(1);
  });

  it.each([
    [
      "the 23:00 chip opens the 3 November occurrence, Night, 2026-11-03 23:00 to 2026-11-04 01:00",
      23,
      "Night",
      ["2026-11-03", "23:00"],
      ["2026-11-04", "01:00"],
    ],
    [
      "the 00:00 chip opens the 2 November occurrence, Late shift, 2026-11-02 23:00 to 2026-11-03 01:00",
      0,
      "Late shift",
      ["2026-11-02", "23:00"],
      ["2026-11-03", "01:00"],
    ],
  ] as const)("AC-2: %s", async (_case, hour, title, start, end) => {
    useNightSeries();
    const { user } = renderSeriesPage("/day/2026-11-03");
    await dayWithBoth();
    await user.click(chipAt(hour));
    await expectSheet(title, [...start], [...end]);
  });

  it('AC-3: Delete on the 23:00 chip, "This event only", cancels the 2026-11-03 occurrence: the Night chip goes, the Late shift chip stays', async () => {
    const night = useNightSeries();
    const { user, actions, over } = renderSeriesPage("/day/2026-11-03");
    const grid = await dayWithBoth();
    chipAt(23).focus();
    await user.keyboard("{Delete}");
    await confirmScope(user, await deleteDialog(), "This event only", "Delete");
    await waitFor(() => expect(over.cancelOccurrence).toHaveBeenCalledTimes(1));
    expect(over.cancelOccurrence.mock.calls[0]).toStrictEqual([
      night.id,
      "2026-11-03",
    ]);
    expect(actions.removeEvent).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        within(grid).queryAllByRole("button", { name: /^Night, / }),
      ).toHaveLength(0),
    );
    expect(
      within(grid).getAllByRole("button", { name: LATE_SHIFT_NAME }),
    ).toHaveLength(1);
    expect(chipAt(0)).toHaveAccessibleName(LATE_SHIFT_NAME);
  });

  it('AC-4: Alt+ArrowDown on the 23:00 chip, "This event only", writes 23:15 - 01:15 for the 2026-11-03 occurrence; Late shift keeps its times; focus is on the moved Night chip', async () => {
    const night = useNightSeries();
    const { user, actions, over } = renderSeriesPage("/day/2026-11-03");
    const grid = await dayWithBoth();
    chipAt(23).focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await confirmScope(user, await changeDialog(), "This event only", "Save");
    await waitFor(() => expect(over.setOverride).toHaveBeenCalledTimes(1));
    expect(over.setOverride.mock.calls[0]).toStrictEqual([
      night.id,
      "2026-11-03",
      { startsAt: nov(3, 23, 15), endsAt: nov(4, 1, 15) },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    const moved = await within(grid).findByRole("button", {
      name: "Night, Gym, 23:15 to 01:15, repeats every day",
    });
    expect(chipAtTop(`${23.25 * 48}px`)).toBe(moved);
    expect(chipAt(0)).toHaveAccessibleName(LATE_SHIFT_NAME);
    await waitFor(() =>
      expect(focused()).toStrictEqual([
        `${23.25 * 48}px`,
        "Night, Gym, 23:15 to 01:15, repeats every day",
      ]),
    );
    expect(moved).toHaveFocus();
  });

  it("AC-5: /day/2026-11-03?event={series id} opens the 3 November occurrence; closing it puts focus on the Night chip at 23:00, not the Late shift chip", async () => {
    const night = useNightSeries();
    const { user } = renderSeriesPage(`/day/2026-11-03?event=${night.id}`);
    await dayWithBoth();
    await expectSheet(
      "Night",
      ["2026-11-03", "23:00"],
      ["2026-11-04", "01:00"],
    );
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(focused()).toStrictEqual([`${23 * 48}px`, NIGHT_NAME]),
    );
    expect(chipAt(23)).toHaveFocus();
  });
});
