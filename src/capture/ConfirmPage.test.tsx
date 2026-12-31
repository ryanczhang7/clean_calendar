import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HttpResponse, http } from "msw";
import type { JSX } from "react";
import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  useLocation,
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
import type {
  CaptureResponse,
  Proposal,
  Zones,
} from "../../shared/captureSchema";
import { RouteFocus } from "../app/routes";
import type { KeepScreenshot } from "../data/captureImages";
import type { CaptureJobsRepo } from "../data/captureJobs";
import type { Kind } from "../data/rows";
import { END_ERROR, newEventValue, toNewEvent } from "../domain/eventForm";
import type { SeedRepo } from "../kinds/seedKinds";
import type { EventActions } from "../sync/eventActions";
import { createKindsStore, type KindsStore } from "../sync/kindsStore";
import { installMatchMedia } from "../test/media";
import {
  installServer,
  onTable,
  pgError,
  server,
  TEST_ORIGIN,
} from "../test/msw";
import { ToastHost, ToastProvider } from "../ui/Toast";
import { CapturePage } from "./CapturePage";
import { ConfirmPage, proposalToFormValue } from "./ConfirmPage";
import type { CaptureHandoff } from "./captureClient";
import type { ReviewZones } from "./proposalZones";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-020 Contract, Block 4 (AC-5 to AC-7). The page at /capture/confirm in
// a memory router, its router state built per CaptureHandoff (Block 1), with:
//   * `actions`: vi.fn stubs; createEvent records its input and resolves
//     { status: "ok", row } (EventSheet.test.tsx's shape);
//   * `jobs`: vi.fn setStatus and confirm (CAL-153) stubs - except in the
//     non-persistence test, which uses the default `captureJobs` over the mocked supabase client
//     and MSW, so the PATCH body itself is observed;
//   * `kinds`: the real createKindsStore over a vi.fn repo (as
//     CalendarPage.test.tsx does). It starts "loading" and becomes ready a
//     tick later, as the app's cached store does - so the kind lookup has to
//     survive kinds that arrive after the first render.
// The navigation targets are routes rendering useLocation(), so the path and
// `state.focusEventId` are read off the screen; /capture is the REAL
// CapturePage, so "renders empty" after Discard is the real page. The toast
// is the real ToastProvider + ToastHost. Every instant is built with the
// local-time constructor unless a test names a zone. SETTLED: the copy
// (voice.md, Confirm screen) and origin "capture" + captureJobId.

installServer();

const STAMP = "2026-10-16T08:00:00.000001+00:00";
const JOB_ID = "0b6c2a7e-3f4d-4c1a-9e2b-7d8f9a0b1c2d";
const NEW_ID = "10000000-0000-4000-8000-000000000099";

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
const DINING = kind(2, "Dining");
const TRAVEL = kind(3, "Travel");
const GARDENING = kind(4, "Gardening", { deletedAt: STAMP });

/** Local time on a day of November 2026. */
const nov = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 10, date, hour, minute);

const PROPOSAL: Proposal = {
  title: "Dinner at Lupa",
  startsAt: nov(3, 19, 30).toISOString(),
  endsAt: null,
  allDay: false,
  location: "Lupa, Via Roma 1",
  kindName: "Dining",
};

function handoff(
  proposal: Partial<Proposal> = {},
  source: CaptureHandoff["source"] = {
    kind: "text",
    text: "Table for two at Lupa, Tue 3 Nov 19:30",
  },
): CaptureHandoff {
  const response: CaptureResponse = {
    proposal: { ...PROPOSAL, ...proposal },
    confidence: {},
    missing: [],
    jobId: JOB_ID,
  };
  return { response, source };
}

type FakeActions = {
  createEvent: Mock<EventActions["createEvent"]>;
  updateEvent: Mock<EventActions["updateEvent"]>;
  removeEvent: Mock<EventActions["removeEvent"]>;
  restoreEvent: Mock<EventActions["restoreEvent"]>;
};

function fakeActions(): FakeActions {
  return {
    createEvent: vi.fn<EventActions["createEvent"]>(async (input) => ({
      status: "ok",
      row: {
        ...input,
        id: NEW_ID,
        deletedAt: null,
        createdAt: STAMP,
        updatedAt: STAMP,
      },
    })),
    updateEvent: vi.fn<EventActions["updateEvent"]>(),
    removeEvent: vi.fn<EventActions["removeEvent"]>(),
    restoreEvent: vi.fn<EventActions["restoreEvent"]>(),
  };
}

type FakeJobs = {
  setStatus: Mock<CaptureJobsRepo["setStatus"]>;
  confirm: Mock<CaptureJobsRepo["confirm"]>;
};

function fakeJobs(): FakeJobs {
  return {
    setStatus: vi.fn<CaptureJobsRepo["setStatus"]>(async (id, status) => ({
      status: "ok",
      row: { id, status },
    })),
    confirm: vi.fn<CaptureJobsRepo["confirm"]>(async (id) => ({
      status: "ok",
      row: { id, status: "confirmed" },
    })),
  };
}

/** CAL-151 Block 5: the keep, resolving `kept` with the job's .jpg name. */
function fakeKeep(): Mock<KeepScreenshot> {
  return vi.fn<KeepScreenshot>(async (jobId) => ({
    status: "kept",
    path: `${jobId}.jpg`,
  }));
}

/** `rows` is read at each load: change it and `refresh()` to change the store. */
function kindsStoreOf(rows: Kind[]): KindsStore {
  const repo: SeedRepo = {
    listAll: vi.fn<SeedRepo["listAll"]>(async () => ({
      status: "ok",
      rows: [...rows],
    })),
    insertMany: vi.fn<SeedRepo["insertMany"]>(),
  };
  return createKindsStore(repo);
}

/** A navigation target: where we are, and the router state we came with. */
function Where(): JSX.Element {
  const { pathname, state } = useLocation();
  return (
    <>
      <p data-testid="where">{pathname}</p>
      <p data-testid="state">{JSON.stringify(state ?? null)}</p>
    </>
  );
}

function renderConfirm(
  opts: {
    state?: CaptureHandoff | null;
    actions?: FakeActions;
    jobs?: FakeJobs | null;
    /** CAL-151 Block 5: a fake keep resolving `kept` unless given; null = the page's default. */
    keep?: Mock<KeepScreenshot> | null;
    kinds?: Kind[];
    /** CAL-158: a store of the test's own, in place of one over `kinds`. */
    store?: KindsStore;
    toast?: boolean;
  } = {},
) {
  const user = userEvent.setup();
  const actions = opts.actions ?? fakeActions();
  const jobs = opts.jobs === null ? undefined : (opts.jobs ?? fakeJobs());
  const keep = opts.keep === null ? undefined : (opts.keep ?? fakeKeep());
  const kinds = opts.store ?? kindsStoreOf(opts.kinds ?? [GYM, DINING, TRAVEL]);
  const state = opts.state === undefined ? handoff() : opts.state;
  const router = createMemoryRouter(
    [
      {
        path: "/capture/confirm",
        element: (
          <ConfirmPage
            actions={actions}
            jobs={jobs}
            keep={keep}
            kinds={kinds}
          />
        ),
      },
      {
        path: "/capture",
        element: <CapturePage propose={vi.fn()} downscale={vi.fn()} />,
      },
      { path: "/month/:ym", element: <Where /> },
      { path: "/week/:date", element: <Where /> },
      { path: "/day/:date", element: <Where /> },
    ],
    {
      initialEntries: [
        state === null
          ? "/capture/confirm"
          : { pathname: "/capture/confirm", state },
      ],
    },
  );
  const app = <RouterProvider router={router} />;
  const view = render(
    opts.toast === false ? (
      app
    ) : (
      <ToastProvider>
        {app}
        <ToastHost />
      </ToastProvider>
    ),
  );
  return { user, actions, jobs, keep, kinds, router, unmount: view.unmount };
}

const titleBox = () => screen.getByRole("textbox", { name: "Title" });
const saveButton = () => screen.getByRole("button", { name: "Save event" });
const discardButton = () => screen.getByRole("button", { name: "Discard" });
const kindTrigger = () => screen.getByRole("button", { name: /^Kind,/ });
const field = (label: string) => screen.getByLabelText(label) as HTMLElement;
const where = () => screen.getByTestId("where").textContent;
const routerState = () =>
  JSON.parse(screen.getByTestId("state").textContent ?? "null");

/** The form once the kinds have loaded and the proposal's kind is shown. */
async function formReady(kindName = "Dining"): Promise<void> {
  await waitFor(() =>
    expect(kindTrigger()).toHaveAccessibleName(`Kind, ${kindName}`),
  );
}

/** Let pending promise callbacks and the renders they cause run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

/**
 * Run `fn` with the process in time zone `tz` (vitest's default forks pool: a
 * child process, not a thread). Restored to the zone NAME in force before, never by
 * deleting TZ: measured in RED (Node, Windows), deleting it leaves the last
 * zone cached, so every later test in the file would run in `tz`.
 */
function inZone<T>(tz: string, fn: () => T): T {
  const before =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = before;
  }
}

/** CAL-121: `inZone` for an async case (a render and a save), asserting the
 *  switch took effect; the zone NAME in force before is restored. */
async function inZoneAsync<T>(tz: string, fn: () => Promise<T>): Promise<T> {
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

/** CAL-121: the device zone, read when called (Block 3's rule). */
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

let media: ReturnType<typeof installMatchMedia>;

// CAL-158: its tests render the page with the zone fields open, and some open
// a zone list (418 ids on Node 24.19.0). The same budget, for the same cost,
// as TimeZoneField.test.tsx's; the hooks of the file carry it too.
const ZONES_TIMEOUT_MS =
  15_000 * Math.max(1, Intl.supportedValuesOf("timeZone").length / 418);

beforeEach(() => {
  media = installMatchMedia({ width: 1280, colorScheme: "light" });
  localStorage.clear();
  sessionStorage.clear();
}, ZONES_TIMEOUT_MS);

afterEach(() => {
  media.restore();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
}, ZONES_TIMEOUT_MS);

describe("proposalToFormValue: the form's first value (AC-7, Block 4)", () => {
  const NOW = new Date(2026, 9, 26, 14, 20, 30);
  const KINDS = [GYM, DINING, TRAVEL];

  // Rewritten in CAL-121's RED (Block 3): newEventValue carries the device
  // zone on both sides, so the form's first value does too.
  it("a full proposal: title, kind, dates, times and location; notes empty; both zones the device's", () => {
    expect(
      proposalToFormValue(
        { ...PROPOSAL, endsAt: nov(3, 21, 0).toISOString() },
        KINDS,
        NOW,
      ),
    ).toStrictEqual({
      title: "Dinner at Lupa",
      kindId: DINING.id,
      allDay: false,
      startDate: "2026-11-03",
      startTime: "19:30",
      endDate: "2026-11-03",
      endTime: "21:00",
      location: "Lupa, Via Roma 1",
      notes: "",
      repeat: "none",
      repeatEnds: "never",
      repeatUntil: "",
      // CAL-139 Block 1: the producers always carry the From key.
      from: "",
      startTz: deviceZone(),
      endTz: deviceZone(),
    });
  });

  it("the kind is matched by name after trim and lower-case on both sides", () => {
    const value = proposalToFormValue(
      { ...PROPOSAL, kindName: "  dINING " },
      [GYM, kind(2, " Dining "), TRAVEL],
      NOW,
    );
    expect(value.kindId).toBe(DINING.id);
  });

  it("an unknown kind name is no kind: null", () => {
    expect(
      proposalToFormValue({ ...PROPOSAL, kindName: "Opera" }, KINDS, NOW)
        .kindId,
    ).toBeNull();
  });

  it("a null kind name is no kind: null", () => {
    expect(
      proposalToFormValue({ ...PROPOSAL, kindName: null }, KINDS, NOW).kindId,
    ).toBeNull();
  });

  it("a soft-deleted kind of that name is not the live kind: null", () => {
    expect(
      proposalToFormValue(
        { ...PROPOSAL, kindName: "Gardening" },
        [...KINDS, GARDENING],
        NOW,
      ).kindId,
    ).toBeNull();
  });

  it('a null title and a null location become ""', () => {
    const value = proposalToFormValue(
      { ...PROPOSAL, title: null, location: null },
      KINDS,
      NOW,
    );
    expect([value.title, value.location, value.notes]).toStrictEqual([
      "",
      "",
      "",
    ]);
  });

  it("a timed proposal with no end ends one hour after its start", () => {
    const value = proposalToFormValue(PROPOSAL, KINDS, NOW);
    expect([
      value.startDate,
      value.startTime,
      value.endDate,
      value.endTime,
    ]).toStrictEqual(["2026-11-03", "19:30", "2026-11-03", "20:30"]);
  });

  it("an end one hour past start crosses midnight onto the next day", () => {
    const value = proposalToFormValue(
      { ...PROPOSAL, startsAt: nov(3, 23, 30).toISOString() },
      KINDS,
      NOW,
    );
    expect([value.endDate, value.endTime]).toStrictEqual([
      "2026-11-04",
      "00:30",
    ]);
  });

  it.each([
    ["before the start", () => nov(3, 18, 0).toISOString()],
    ["equal to the start", () => nov(3, 19, 30).toISOString()],
    ["unparseable", () => "next Tuesday-ish"],
  ])("an end %s is replaced by start + 1 h", (_label, end) => {
    const value = proposalToFormValue(
      { ...PROPOSAL, endsAt: end() },
      KINDS,
      NOW,
    );
    expect([value.endDate, value.endTime]).toStrictEqual([
      "2026-11-03",
      "20:30",
    ]);
  });

  it.each([
    ["null", null],
    ["unparseable", "sometime soon"],
  ])(
    "a %s start is now rounded up to the next whole hour, ending an hour later",
    (_label, start) => {
      const value = proposalToFormValue(
        { ...PROPOSAL, startsAt: start, endsAt: null },
        KINDS,
        NOW,
      );
      expect([
        value.startDate,
        value.startTime,
        value.endDate,
        value.endTime,
      ]).toStrictEqual(["2026-10-26", "15:00", "2026-10-26", "16:00"]);
    },
  );

  it("the next whole hour after 23:20 is 00:00 the next day", () => {
    const value = proposalToFormValue(
      { ...PROPOSAL, startsAt: null },
      KINDS,
      new Date(2026, 9, 26, 23, 20),
    );
    expect([value.startDate, value.startTime]).toStrictEqual([
      "2026-10-27",
      "00:00",
    ]);
  });

  it("an all-day proposal with no end is that one day", () => {
    const value = proposalToFormValue(
      {
        ...PROPOSAL,
        allDay: true,
        startsAt: nov(3).toISOString(),
        endsAt: null,
      },
      KINDS,
      NOW,
    );
    expect([value.allDay, value.startDate, value.endDate]).toStrictEqual([
      true,
      "2026-11-03",
      "2026-11-03",
    ]);
  });

  it('an all-day date-only start ("2026-11-03") is 3 November even west of UTC (Los Angeles), not 2 November (RED amendment to Block 4)', () => {
    const value = inZone("America/Los_Angeles", () =>
      proposalToFormValue(
        { ...PROPOSAL, allDay: true, startsAt: "2026-11-03", endsAt: null },
        KINDS,
        NOW,
      ),
    );
    expect([value.allDay, value.startDate, value.endDate]).toStrictEqual([
      true,
      "2026-11-03",
      "2026-11-03",
    ]);
  });

  it("a date-time with an offset is shown in local time (Rome, +01:00 in November: 19:30)", () => {
    const value = inZone("Europe/Rome", () =>
      proposalToFormValue(
        { ...PROPOSAL, startsAt: "2026-11-03T19:30:00+01:00", endsAt: null },
        KINDS,
        new Date(2026, 9, 26, 14, 0),
      ),
    );
    expect([value.startDate, value.startTime, value.endTime]).toStrictEqual([
      "2026-11-03",
      "19:30",
      "20:30",
    ]);
  });
});

describe("no handoff in router state (Block 4 as amended by the Lead PO; Block 8)", () => {
  it('a visit with no state shows the heading "Check the details" and "Nothing to confirm. Start from Capture.", with Capture linking to /capture', () => {
    renderConfirm({ state: null, toast: false });
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent(/^Check the details$/);
    expect(h1).toHaveAttribute("tabindex", "-1");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(
      /^Nothing to confirm\. Start from Capture\.$/,
    );
    expect(
      within(status).getByRole("link", { name: "Capture" }),
    ).toHaveAttribute("href", "/capture");
  });

  it("a visit with no state renders no form and no buttons, and writes nothing", async () => {
    const { actions, jobs } = renderConfirm({ state: null, toast: false });
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/^Nothing to confirm/);
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save event" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(jobs?.setStatus).not.toHaveBeenCalled();
    expect(jobs?.confirm).not.toHaveBeenCalled();
  });
});

describe("the confirm form (AC-7, Block 4)", () => {
  it('shows the heading "Check the details" and the proposal in the event form', async () => {
    renderConfirm();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      /^Check the details$/,
    );
    await formReady();
    expect(titleBox()).toHaveValue("Dinner at Lupa");
    expect(field("Start date")).toHaveValue("2026-11-03");
    expect(field("Start time")).toHaveValue("19:30");
    expect(field("End date")).toHaveValue("2026-11-03");
    expect(field("End time")).toHaveValue("20:30");
    expect(field("Location")).toHaveValue("Lupa, Via Roma 1");
    expect(field("Notes")).toHaveValue("");
    expect(screen.getByRole("switch", { name: "All day" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("the kind picker shows the live kind of the proposal's kindName, matched case-insensitively", async () => {
    renderConfirm({ state: handoff({ kindName: " dining" }) });
    await formReady("Dining");
  });

  it("with no matching kind, the picker shows nothing chosen", async () => {
    const { user } = renderConfirm({ state: handoff({ kindName: "Opera" }) });
    // The kinds have loaded once an option list can be opened with them.
    await user.click(kindTrigger());
    expect(
      await screen.findByRole("option", { name: "Dining" }),
    ).toHaveAttribute("aria-selected", "false");
    expect(
      within(screen.getByRole("listbox")).queryAllByRole("option", {
        selected: true,
      }),
    ).toHaveLength(0);
    expect(kindTrigger()).toHaveAccessibleName("Kind,");
  });

  it("every field stays editable: title, kind, all day, dates, times, location, notes", async () => {
    const { user } = renderConfirm();
    await formReady();
    for (const label of [
      "Title",
      "Start date",
      "Start time",
      "End date",
      "End time",
      "Location",
      "Notes",
    ]) {
      expect(field(label)).not.toHaveAttribute("readonly");
      expect(field(label)).not.toBeDisabled();
    }
    await user.clear(titleBox());
    await user.type(titleBox(), "Dinner with Sam");
    expect(titleBox()).toHaveValue("Dinner with Sam");
    await user.click(kindTrigger());
    await user.click(screen.getByRole("option", { name: "Travel" }));
    expect(kindTrigger()).toHaveAccessibleName("Kind, Travel");
    await user.click(screen.getByRole("switch", { name: "All day" }));
    expect(screen.getByRole("switch", { name: "All day" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it('the buttons are "Discard" (type=button) then "Save event" (type=submit)', async () => {
    renderConfirm();
    await formReady();
    const discard = discardButton();
    const save = saveButton();
    expect(discard).toHaveAttribute("type", "button");
    expect(save).toHaveAttribute("type", "submit");
    expect(
      discard.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('"Save event" is aria-disabled="true" (not disabled) while the title is blank, and a click then saves nothing', async () => {
    const { user, actions } = renderConfirm({
      state: handoff({ title: null }),
    });
    await formReady();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    expect(saveButton()).not.toHaveAttribute("disabled");
    await user.click(saveButton());
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    await user.type(titleBox(), "Dinner");
    expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
  });
});

describe('"Show what was captured" (AC-7, Block 4)', () => {
  const TEXT = "Table for two at Lupa, Tue 3 Nov 19:30";

  /** Collapsed: the region is `hidden` (Block 4), or - equally unseen - not rendered. */
  const expectNotShown = (text: string) => {
    const el = screen.queryByText(text);
    if (el !== null) expect(el).not.toBeVisible();
  };

  it("is collapsed at first: aria-expanded false and the region hidden", async () => {
    renderConfirm();
    await formReady();
    const toggle = screen.getByRole("button", {
      name: "Show what was captured",
    });
    expect(toggle).toHaveAttribute("type", "button");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expectNotShown(TEXT);
  });

  it('reveals the original text in a <pre>, and becomes "Hide what was captured"; pressed again it collapses', async () => {
    const { user } = renderConfirm();
    await formReady();
    await user.click(
      screen.getByRole("button", { name: "Show what was captured" }),
    );
    const hide = screen.getByRole("button", { name: "Hide what was captured" });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    const pre = screen.getByText(TEXT);
    expect(pre.tagName).toBe("PRE");
    expect(pre).toBeVisible();
    await user.click(hide);
    expect(
      screen.getByRole("button", { name: "Show what was captured" }),
    ).toHaveAttribute("aria-expanded", "false");
    expectNotShown(TEXT);
  });

  it('reveals an image source as <img alt="The screenshot you captured"> from its data URL', async () => {
    const dataUrl = "data:image/jpeg;base64,/9j/4AAQ";
    const { user } = renderConfirm({
      state: handoff({}, { kind: "image", dataUrl, mime: "image/jpeg" }),
    });
    await formReady();
    await user.click(
      screen.getByRole("button", { name: "Show what was captured" }),
    );
    const img = screen.getByRole("img", {
      name: "The screenshot you captured",
    });
    expect(img).toHaveAttribute("src", dataUrl);
    expect(img).toBeVisible();
  });

  it("is not persisted: after viewing and saving, no web storage holds it and no PostgREST body carries it", async () => {
    const patches = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    const { user, actions } = renderConfirm({ jobs: null });
    await formReady();
    await user.click(
      screen.getByRole("button", { name: "Show what was captured" }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));

    const stored = [localStorage, sessionStorage].flatMap((s) =>
      Object.keys(s).map((k) => `${k}=${s.getItem(k)}`),
    );
    expect(stored.filter((kv) => kv.includes("Table for two"))).toStrictEqual(
      [],
    );
    // The job is updated through the default captureJobs: one PATCH of
    // {status, saved} (CAL-153 Block 5) and nothing else.
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { status: "confirmed", saved: [PROPOSAL] }],
    ]);
    expect(JSON.stringify(actions.createEvent.mock.calls)).not.toContain(
      "Table for two",
    );
  });
});

describe('"Save event" (AC-5, Block 4)', () => {
  // Rewritten in CAL-121's RED (Block 4): the saved event carries the zone the
  // form had - the device's (newEventValue) - on both sides.
  it('creates the event with the proposal\'s values, origin "capture", the job id and the device zone on both sides', async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
      title: "Dinner at Lupa",
      kindId: DINING.id,
      startsAt: nov(3, 19, 30),
      endsAt: nov(3, 20, 30),
      allDay: false,
      location: "Lupa, Via Roma 1",
      notes: null,
      origin: "capture",
      recurrence: null,
      captureJobId: JOB_ID,
      startTz: deviceZone(),
      endTz: deviceZone(),
    });
  });

  // Rewritten in CAL-121's RED (Block 4): the zones, as above.
  it("saves the EDITED values, not the proposal's, with the device zone on both sides", async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    await user.clear(titleBox());
    await user.type(titleBox(), "Dinner with Sam");
    await user.click(kindTrigger());
    await user.click(screen.getByRole("option", { name: "Gym" }));
    fireEvent.change(field("End time"), { target: { value: "22:00" } });
    await user.clear(field("Location"));
    await user.type(field("Notes"), "Window table");
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
      title: "Dinner with Sam",
      kindId: GYM.id,
      startsAt: nov(3, 19, 30),
      endsAt: nov(3, 22, 0),
      allDay: false,
      location: null,
      notes: "Window table",
      origin: "capture",
      recurrence: null,
      captureJobId: JOB_ID,
      startTz: deviceZone(),
      endTz: deviceZone(),
    });
  });

  // Rewritten in CAL-153's RED (Block 6): confirm, not setStatus.
  it("then confirms the job, once, after the event is created", async () => {
    const { user, actions, jobs } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
    expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [PROPOSAL]]]);
    expect(jobs?.setStatus).not.toHaveBeenCalled();
    const created = actions.createEvent.mock.invocationCallOrder[0] ?? 0;
    const marked = jobs?.confirm.mock.invocationCallOrder[0] ?? 0;
    expect(created).toBeLessThan(marked);
  });

  it("navigates to the event's month in the default (month) view, with focusEventId in router state", async () => {
    const { user } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
    expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
  });

  it("navigates to the event's week (from Monday) when the last-used view is week, on desktop", async () => {
    localStorage.setItem("cc.view", "week");
    const { user } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/week/2026-11-02"));
    expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
  });

  it("on a phone, the week view's period starts on the event's own day", async () => {
    localStorage.setItem("cc.view", "week");
    act(() => media.set({ width: 375 }));
    const { user } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/week/2026-11-03"));
  });

  it("navigates to the event's day when the last-used view is day", async () => {
    localStorage.setItem("cc.view", "day");
    const { user } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/day/2026-11-03"));
    expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
  });

  it('shows the toast "Added Dinner at Lupa" with "View", which opens that day with the chip to focus', async () => {
    const { user } = renderConfirm();
    await formReady();
    await user.click(saveButton());
    const toast = await screen.findByText("Added Dinner at Lupa");
    const host = toast.closest('[role="status"]') as HTMLElement;
    expect(host).not.toBeNull();
    await user.click(within(host).getByRole("button", { name: "View" }));
    await waitFor(() => expect(where()).toBe("/day/2026-11-03"));
    expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
  });

  it("the toast names the SAVED title", async () => {
    const { user } = renderConfirm();
    await formReady();
    await user.clear(titleBox());
    await user.type(titleBox(), "Dinner with Sam");
    await user.click(saveButton());
    expect(
      await screen.findByText("Added Dinner with Sam"),
    ).toBeInTheDocument();
  });

  it("outside a ToastProvider it still saves and navigates", async () => {
    const { user, actions } = renderConfirm({ toast: false });
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
  });

  // Rewritten in CAL-153's RED (Block 6, AC-6): confirm, not setStatus.
  it("a job confirm that fails is ignored: the save still navigates and toasts (PO decision 5)", async () => {
    const jobs = fakeJobs();
    jobs.confirm.mockResolvedValue({ status: "offline" });
    const { user } = renderConfirm({ jobs });
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
    expect(jobs.confirm).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Added Dinner at Lupa")).toBeInTheDocument();
  });

  it('a refused save shows the alert "Couldn\'t save. Try again." and does nothing else', async () => {
    const actions = fakeActions();
    actions.createEvent.mockResolvedValue({
      status: "error",
      code: "42501",
      message: "denied",
      http: 403,
    });
    const { user, jobs, router } = renderConfirm({ actions });
    await formReady();
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save. Try again.",
    );
    expect(jobs?.setStatus).not.toHaveBeenCalled();
    expect(jobs?.confirm).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/capture/confirm");
    expect(titleBox()).toHaveValue("Dinner at Lupa");
  });

  it("with no kind chosen it saves nothing and focuses the kind picker", async () => {
    const { user, actions, jobs } = renderConfirm({
      state: handoff({ kindName: "Opera" }),
    });
    // Wait for the kinds, so "no kind" is the proposal's doing, not loading.
    await user.click(kindTrigger());
    await screen.findByRole("option", { name: "Dining" });
    await user.keyboard("{Escape}");
    await user.click(saveButton());
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(jobs?.setStatus).not.toHaveBeenCalled();
    expect(jobs?.confirm).not.toHaveBeenCalled();
    expect(kindTrigger()).toHaveFocus();
  });

  it("an end before the start shows the end error and saves nothing", async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    fireEvent.change(field("End time"), { target: { value: "18:00" } });
    await user.click(saveButton());
    expect(await screen.findByText(END_ERROR)).toBeInTheDocument();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("while the save is in flight, Save is aria-disabled and a second press creates nothing more", async () => {
    const actions = fakeActions();
    let release: () => void = () => {};
    actions.createEvent.mockImplementation(
      (input) =>
        new Promise((done) => {
          release = () =>
            done({
              status: "ok",
              row: {
                ...input,
                id: NEW_ID,
                deletedAt: null,
                createdAt: STAMP,
                updatedAt: STAMP,
              },
            });
        }),
    );
    const { user } = renderConfirm({ actions });
    await formReady();
    await user.click(saveButton());
    await waitFor(() =>
      expect(saveButton()).toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(saveButton());
    await settle();
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    await act(async () => release());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
  });
});

describe('"Discard" (AC-6, Block 4)', () => {
  it("creates no event, marks the job discarded, and replaces the entry with an empty /capture", async () => {
    const { user, actions, jobs, router } = renderConfirm();
    await formReady();
    await user.click(discardButton());
    expect(
      await screen.findByRole("textbox", { name: "Booking email or text" }),
    ).toHaveValue("");
    expect(router.state.location.pathname).toBe("/capture");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(jobs?.setStatus.mock.calls).toStrictEqual([[JOB_ID, "discarded"]]);
    expect(jobs?.confirm).not.toHaveBeenCalled();
  });

  it("a job status update that fails is ignored: Discard still leaves for /capture", async () => {
    const jobs = fakeJobs();
    jobs.setStatus.mockResolvedValue({
      status: "error",
      code: "PGRST",
      message: "x",
      http: 500,
    });
    const { user, router } = renderConfirm({ jobs });
    await formReady();
    await user.click(discardButton());
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/capture"),
    );
  });

  it("nothing is created while the confirm screen merely shows (no save before Save)", async () => {
    const { actions, jobs } = renderConfirm();
    await formReady();
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(jobs?.setStatus).not.toHaveBeenCalled();
    expect(jobs?.confirm).not.toHaveBeenCalled();
  });
});

// CAL-021 Contract, Block 4 (AC-2 to AC-6). The same page, now with the
// function's `confidence` and `missing` supplied (`marked` builds on
// `handoff()`, which is unchanged). SETTLED: voice.md's copy, written out by
// hand; total 5; focus missing -> low -> Title. Focus is asserted twice per
// target: in `renderConfirm`'s router, which has NO RouteFocus, and in
// `renderFocused`, which wraps the page in the app's own pathless layout
// (<Outlet /> then the real RouteFocus, routes.tsx) - so RouteFocus's <h1>
// focus lands in the same commit, after the page's own effects, as in the
// app. A summary or Save-description case renders without the toast host, so
// the page's status line is the only role="status" on screen.

const LOW_TEXT = "Not sure about this — check it";
const MISSING_TEXT = "Not found in the text — add it";

/** A handoff whose response carries the given confidence and missing list. */
function marked(
  proposal: Partial<Proposal>,
  extra: {
    confidence?: CaptureResponse["confidence"];
    missing?: CaptureResponse["missing"];
  },
): CaptureHandoff {
  const base = handoff(proposal);
  return {
    ...base,
    response: {
      ...base.response,
      confidence: extra.confidence ?? {},
      missing: extra.missing ?? [],
    },
  };
}

/** The confirm page under the app's FocusLayout: the page, then RouteFocus. */
function renderFocused(state: CaptureHandoff) {
  const user = userEvent.setup();
  const actions = fakeActions();
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <RouteFocus />
          </>
        ),
        children: [
          {
            path: "/capture/confirm",
            element: (
              <ConfirmPage
                actions={actions}
                jobs={fakeJobs()}
                kinds={kindsStoreOf([GYM, DINING, TRAVEL])}
              />
            ),
          },
        ],
      },
    ],
    { initialEntries: [{ pathname: "/capture/confirm", state }] },
  );
  render(<RouterProvider router={router} />);
  return { user, actions };
}

const summary = () => screen.getByRole("status");
const group = (name: string) => screen.getByRole("group", { name });
const stateOf = (el: HTMLElement) =>
  el.closest("[data-state]")?.getAttribute("data-state") ?? null;

describe("the status summary (AC-4, AC-5, Block 4)", () => {
  it('nothing low or missing: one role="status" line reading "Found 5 of 5 details.", after the heading and before the form', async () => {
    renderConfirm({ toast: false });
    await formReady();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    const status = summary();
    expect(status).toHaveTextContent(/^Found 5 of 5 details\.$/);
    expect(status.closest("form")).toBeNull();
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(
      h1.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      status.compareDocumentPosition(titleBox()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('voice.md\'s example: kind low and end missing reads "Found 4 of 5 details. Check the kind and add the end time.", and the form is marked to match', async () => {
    renderConfirm({
      toast: false,
      state: marked({}, { confidence: { kind: 0.5 }, missing: ["endsAt"] }),
    });
    await formReady();
    expect(summary()).toHaveTextContent(
      /^Found 4 of 5 details\. Check the kind and add the end time\.$/,
    );
    // fieldStates reaches the form: Kind low, Ends missing, Title plain.
    expect(stateOf(kindTrigger())).toBe("low");
    expect(kindTrigger()).toHaveAccessibleDescription(LOW_TEXT);
    expect(group("Ends")).toHaveAttribute("data-state", "missing");
    expect(field("End date")).toHaveAccessibleDescription(MISSING_TEXT);
    expect(stateOf(titleBox())).toBeNull();
    expect(group("Starts")).not.toHaveAttribute("data-state");
  });

  it('an all-day proposal names the dates: "Check the start date and add the end date."', async () => {
    renderConfirm({
      toast: false,
      state: marked(
        { allDay: true, startsAt: "2026-11-03", endsAt: null },
        { confidence: { startsAt: 0.6 }, missing: ["endsAt"] },
      ),
    });
    await formReady();
    expect(summary()).toHaveTextContent(
      /^Found 4 of 5 details\. Check the start date and add the end date\.$/,
    );
  });

  it("the summary is the proposal's: typing into a missing Title changes neither it nor the marking (PO decision 4)", async () => {
    const { user } = renderConfirm({
      toast: false,
      state: marked({ title: null }, { missing: ["title"] }),
    });
    await formReady();
    expect(summary()).toHaveTextContent(
      /^Found 4 of 5 details\. Add the title\.$/,
    );
    await user.type(titleBox(), "Dinner");
    expect(titleBox()).toHaveValue("Dinner");
    expect(summary()).toHaveTextContent(
      /^Found 4 of 5 details\. Add the title\.$/,
    );
    expect(stateOf(titleBox())).toBe("missing");
    expect(titleBox()).toHaveAccessibleDescription(MISSING_TEXT);
  });

  it("nothing found: the summary reads the nothing-found sentence and every field is empty (AC-5)", async () => {
    const { user } = renderConfirm({
      toast: false,
      state: marked(
        {
          title: null,
          startsAt: null,
          endsAt: null,
          allDay: false,
          location: null,
          kindName: null,
        },
        { missing: ["title", "startsAt", "endsAt", "location", "kind"] },
      ),
    });
    // The kinds have loaded once the list can be opened with them.
    await user.click(kindTrigger());
    await screen.findByRole("option", { name: "Dining" });
    await user.keyboard("{Escape}");
    expect(summary()).toHaveTextContent(
      /^Couldn't find event details\. Fill them in, or try a clearer screenshot\.$/,
    );
    expect(titleBox()).toHaveValue("");
    expect(kindTrigger()).toHaveAccessibleName("Kind,");
    for (const label of [
      "Start date",
      "Start time",
      "End date",
      "End time",
      "Location",
      "Notes",
    ]) {
      expect(field(label), label).toHaveValue("");
    }
    expect(document.querySelectorAll('[data-state="missing"]')).toHaveLength(5);
  });
});

describe("a missing field opens empty, never guessed (AC-2, Block 4)", () => {
  it("a missing start and end open empty instead of the next-whole-hour and +1 h guesses; the confident title and location keep the proposal's", async () => {
    renderConfirm({
      state: marked(
        { startsAt: null, endsAt: null },
        { missing: ["startsAt", "endsAt"] },
      ),
    });
    await formReady();
    for (const label of ["Start date", "Start time", "End date", "End time"]) {
      expect(field(label), label).toHaveValue("");
    }
    expect(titleBox()).toHaveValue("Dinner at Lupa");
    expect(field("Location")).toHaveValue("Lupa, Via Roma 1");
  });

  it("a missing title and location open empty even when the proposal carries text for them; the start keeps the proposal's", async () => {
    renderConfirm({
      state: marked({}, { missing: ["title", "location"] }),
    });
    await formReady();
    expect(titleBox()).toHaveValue("");
    expect(field("Location")).toHaveValue("");
    expect(field("Start date")).toHaveValue("2026-11-03");
    expect(field("Start time")).toHaveValue("19:30");
  });

  it("a missing kind stays empty after the kinds load - the late lookup is skipped", async () => {
    const first = renderConfirm({
      toast: false,
      state: marked({ kindName: "Dining" }, { missing: ["kind"] }),
    });
    await first.user.click(kindTrigger());
    expect(
      await screen.findByRole("option", { name: "Dining" }),
    ).toHaveAttribute("aria-selected", "false");
    await first.user.keyboard("{Escape}");
    await settle();
    expect(kindTrigger()).toHaveAccessibleName("Kind,");
    expect(stateOf(kindTrigger())).toBe("missing");
  });

  it("a low kind keeps the proposal's pick once the kinds load", async () => {
    renderConfirm({
      state: marked({ kindName: "Dining" }, { confidence: { kind: 0.4 } }),
    });
    await formReady("Dining");
    expect(stateOf(kindTrigger())).toBe("low");
  });
});

describe("focus on open (AC-3, Block 4)", () => {
  const RENDERERS = [
    [
      "without RouteFocus",
      (state: CaptureHandoff) => renderConfirm({ state, toast: false }),
    ],
    [
      "after RouteFocus has focused the <h1>",
      (state: CaptureHandoff) => renderFocused(state),
    ],
  ] as const;

  const CASES: [string, () => CaptureHandoff, () => HTMLElement][] = [
    ["nothing low or missing: Title", () => handoff(), titleBox],
    [
      "a missing title: the Title input",
      () => marked({ title: null }, { missing: ["title"] }),
      titleBox,
    ],
    [
      "a low kind: the kind picker's trigger",
      () => marked({}, { confidence: { kind: 0.5 } }),
      kindTrigger,
    ],
    [
      "a missing start: the Start date input",
      () => marked({ startsAt: null, endsAt: null }, { missing: ["startsAt"] }),
      () => field("Start date"),
    ],
    [
      "a missing end: the End date input",
      () => marked({}, { missing: ["endsAt"] }),
      () => field("End date"),
    ],
    [
      "a low location: the Location input",
      () => marked({}, { confidence: { location: 0.3 } }),
      () => field("Location"),
    ],
    [
      "a low title before a missing location: the missing Location wins",
      () =>
        marked(
          { location: null },
          { confidence: { title: 0.2 }, missing: ["location"] },
        ),
      () => field("Location"),
    ],
  ];

  for (const [how, renderWith] of RENDERERS) {
    it.each(CASES)(`${how}: %s`, async (_label, state, target) => {
      renderWith(state());
      await settle();
      await waitFor(() => expect(target()).toHaveFocus());
    });
  }

  it("focus is moved once: after the owner moves to Notes and types, nothing pulls it back", async () => {
    const { user } = renderFocused(
      marked({ title: null }, { missing: ["title"] }),
    );
    await settle();
    await waitFor(() => expect(titleBox()).toHaveFocus());
    await user.click(field("Notes"));
    await user.type(field("Notes"), "Window table");
    await formReady();
    await settle();
    expect(field("Notes")).toHaveFocus();
  });
});

describe('"Save event" waits for Title and Start (AC-6, Block 4)', () => {
  it('a missing title: aria-disabled="true" and described "Add the title to save."; once typed, neither', async () => {
    const { user } = renderConfirm({
      toast: false,
      state: marked({ title: null }, { missing: ["title"] }),
    });
    await formReady();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    const describedBy = saveButton().getAttribute("aria-describedby") ?? "";
    expect(describedBy).not.toBe("");
    expect(document.getElementById(describedBy)).toHaveTextContent(
      /^Add the title to save\.$/,
    );
    expect(saveButton()).toHaveAccessibleDescription("Add the title to save.");
    await user.type(titleBox(), "Dinner");
    expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
    expect(saveButton()).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText(/to save\.$/)).toBeNull();
  });

  it('a missing title and start: "Add the title and the start time to save."; with the start filled, "Add the title to save."', async () => {
    renderConfirm({
      toast: false,
      state: marked(
        { title: null, startsAt: null, endsAt: null },
        { missing: ["title", "startsAt", "endsAt"] },
      ),
    });
    await formReady();
    expect(saveButton()).toHaveAccessibleDescription(
      "Add the title and the start time to save.",
    );
    fireEvent.change(field("Start date"), { target: { value: "2026-11-05" } });
    expect(saveButton()).toHaveAccessibleDescription(
      "Add the title and the start time to save.",
    );
    fireEvent.change(field("Start time"), { target: { value: "18:00" } });
    expect(saveButton()).toHaveAccessibleDescription("Add the title to save.");
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
  });

  it('an all-day missing start: "Add the start date to save."', async () => {
    renderConfirm({
      toast: false,
      state: marked(
        { allDay: true, startsAt: null, endsAt: null },
        { missing: ["startsAt", "endsAt"] },
      ),
    });
    await formReady();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    expect(saveButton()).toHaveAccessibleDescription(
      "Add the start date to save.",
    );
  });

  it("a click while the start is empty saves nothing; once the start is filled, the same click saves", async () => {
    const { user, actions } = renderConfirm({
      state: marked(
        { startsAt: null, endsAt: null },
        { missing: ["startsAt", "endsAt"] },
      ),
    });
    await formReady();
    await user.click(saveButton());
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    fireEvent.change(field("Start date"), { target: { value: "2026-11-05" } });
    fireEvent.change(field("Start time"), { target: { value: "18:00" } });
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
  });
});

describe("an empty end is filled at Save (PO decision 3, Block 4)", () => {
  // Rewritten in CAL-121's RED (Block 4): the device zone on both sides.
  it("timed: the end opens empty and is saved as start + 1 h, with the device zone on both sides", async () => {
    const { user, actions } = renderConfirm({
      state: marked({ endsAt: null }, { missing: ["endsAt"] }),
    });
    await formReady();
    expect(field("End date")).toHaveValue("");
    expect(field("End time")).toHaveValue("");
    expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
      title: "Dinner at Lupa",
      kindId: DINING.id,
      startsAt: nov(3, 19, 30),
      endsAt: nov(3, 20, 30),
      allDay: false,
      location: "Lupa, Via Roma 1",
      notes: null,
      origin: "capture",
      recurrence: null,
      captureJobId: JOB_ID,
      startTz: deviceZone(),
      endTz: deviceZone(),
    });
  });

  // Rewritten in CAL-121's RED (Block 4): saved by its date at UTC midnights,
  // on a device west of UTC where a local midnight is not one.
  it("all day, on a device in Los Angeles: the end date opens empty and is saved as the same day, 3 Nov 00:00Z to 4 Nov 00:00Z, dated 3 Nov", async () => {
    await inZoneAsync("America/Los_Angeles", async () => {
      const { user, actions } = renderConfirm({
        state: marked(
          { allDay: true, startsAt: "2026-11-03", endsAt: null },
          { missing: ["endsAt"] },
        ),
      });
      await formReady();
      expect(field("End date")).toHaveValue("");
      await user.click(saveButton());
      await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
      const saved = actions.createEvent.mock.calls[0]?.[0];
      expect([
        saved?.allDay,
        saved?.startsAt,
        saved?.endsAt,
        saved?.startDate,
        saved?.endDate,
        saved?.startTz,
        saved?.endTz,
      ]).toStrictEqual([
        true,
        new Date("2026-11-03T00:00:00.000Z"),
        new Date("2026-11-04T00:00:00.000Z"),
        "2026-11-03",
        "2026-11-03",
        "America/Los_Angeles",
        "America/Los_Angeles",
      ]);
    });
  });

  it("a missing start and end: the owner fills the start, the end stays empty, and the save ends an hour after the start they chose", async () => {
    const { user, actions } = renderConfirm({
      state: marked(
        { startsAt: null, endsAt: null },
        { missing: ["startsAt", "endsAt"] },
      ),
    });
    await formReady();
    expect(field("Start date")).toHaveValue("");
    fireEvent.change(field("Start date"), { target: { value: "2026-11-05" } });
    fireEvent.change(field("Start time"), { target: { value: "18:00" } });
    expect(field("End date")).toHaveValue("");
    expect(field("End time")).toHaveValue("");
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    const saved = actions.createEvent.mock.calls[0]?.[0];
    expect([saved?.startsAt, saved?.endsAt]).toStrictEqual([
      nov(5, 18, 0),
      nov(5, 19, 0),
    ]);
  });
});

// CAL-024 (AC-2, Contract Block 7 as amended by RED): the confirm screen
// renders the same EventForm, so it carries the Repeat field too, and its
// "Save event" must refuse a series that ends before it starts exactly as
// the sheet does. The proposal starts Tuesday 3 November 2026 19:30.

describe("Repeat on the confirm screen (CAL-024 AC-2)", () => {
  const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const repeatSelect = () => screen.getByRole("combobox", { name: "Repeat" });

  it("Weekly, Ends Never: the event is created with recurrence { weekly, until null, the device zone }", async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    await user.selectOptions(repeatSelect(), "weekly");
    expect(repeatSelect()).toHaveAccessibleDescription("Every Tuesday");
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    expect(actions.createEvent.mock.calls[0]?.[0]?.recurrence).toStrictEqual({
      freq: "weekly",
      until: null,
      tz: DEVICE_TZ,
    });
  });

  it('Ends on 2 November, before the start: "The series must end after it starts." and nothing is created', async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    await user.selectOptions(repeatSelect(), "weekly");
    await user.click(screen.getByRole("radio", { name: "On date" }));
    fireEvent.change(field("Repeat until"), {
      target: { value: "2026-11-02" },
    });
    await user.click(saveButton());
    await settle();
    expect(
      screen.getByText("The series must end after it starts."),
    ).toBeInTheDocument();
    expect(field("Repeat until")).toHaveAttribute("aria-invalid", "true");
    expect(actions.createEvent).not.toHaveBeenCalled();
  });
});

// CAL-049 (EPIC-05 audit, Decided 1; E-RECHECK R1-R5, R15). Test-only: the
// shipped page is believed correct, so each case passes on arrival and is
// earned by the audit mutant its AC names (the story's Deferred
// verifications). Same harness as above; the proposal is PROPOSAL (Tue 3 Nov
// 2026 19:30, Dining) unless a case says otherwise.

const SAVE_FAILED_TEXT = "Couldn't save. Try again.";

/** Every role="alert" on screen that carries the save-failed copy. */
const saveFailedAlerts = () =>
  screen
    .queryAllByRole("alert")
    .filter((a) => (a.textContent ?? "").includes(SAVE_FAILED_TEXT));

describe("CAL-049 AC-1: an all-day proposal keeps its own end at Save", () => {
  it("a 12-14 Nov all-day proposal is saved as the same 12-14 Nov all-day event the sheet would save, not as 12 Nov only", async () => {
    const { user, actions } = renderConfirm({
      state: handoff({
        allDay: true,
        startsAt: "2026-11-12",
        endsAt: "2026-11-14",
      }),
    });
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    const saved = actions.createEvent.mock.calls[0]?.[0];
    const expected = toNewEvent(
      {
        ...newEventValue(nov(12), nov(12), true, DINING.id),
        endDate: "2026-11-14",
      },
      DINING.id,
    );
    expect([saved?.allDay, saved?.startsAt, saved?.endsAt]).toStrictEqual([
      expected.allDay,
      expected.startsAt,
      expected.endsAt,
    ]);
  });

  it("a 12-14 Nov all-day proposal opens with End date 14 Nov, the last day included", async () => {
    renderConfirm({
      state: handoff({
        allDay: true,
        startsAt: "2026-11-12",
        endsAt: "2026-11-14",
      }),
    });
    await formReady();
    expect([
      (field("Start date") as HTMLInputElement).value,
      (field("End date") as HTMLInputElement).value,
    ]).toStrictEqual(["2026-11-12", "2026-11-14"]);
  });
});

describe("CAL-049 AC-2: a partly filled timed end is left to validation, never replaced by start + 1 h", () => {
  const withEnd = () =>
    renderConfirm({ state: handoff({ endsAt: nov(3, 21, 0).toISOString() }) });

  it("End time cleared, End date kept: Save creates nothing and shows the end error", async () => {
    const { user, actions } = withEnd();
    await formReady();
    expect(field("End date")).toHaveValue("2026-11-03");
    fireEvent.change(field("End time"), { target: { value: "" } });
    await user.click(saveButton());
    await settle();
    expect(screen.getByText(END_ERROR)).toBeInTheDocument();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("End date cleared, End time kept: Save creates nothing and shows the end error", async () => {
    const { user, actions } = withEnd();
    await formReady();
    expect(field("End time")).toHaveValue("21:00");
    fireEvent.change(field("End date"), { target: { value: "" } });
    await user.click(saveButton());
    await settle();
    expect(screen.getByText(END_ERROR)).toBeInTheDocument();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });
});

describe("CAL-049 AC-3: submitting the confirm form never lets the browser submit it", () => {
  it("a submit of Save's form has its default action prevented (dispatch returns false)", async () => {
    renderConfirm();
    await formReady();
    const form = saveButton().closest("form") as HTMLFormElement;
    expect(form).not.toBeNull();
    expect(fireEvent.submit(form)).toBe(false);
  });

  it("Enter in the Title submits the form with its default action prevented", async () => {
    const { user } = renderConfirm();
    await formReady();
    const form = saveButton().closest("form") as HTMLFormElement;
    const submits: Event[] = [];
    const record = (e: Event) => submits.push(e);
    form.addEventListener("submit", record);
    try {
      await user.click(titleBox());
      await user.keyboard("{Enter}");
      await settle();
    } finally {
      form.removeEventListener("submit", record);
    }
    expect(submits).toHaveLength(1);
    expect(submits[0]?.defaultPrevented).toBe(true);
  });
});

describe("CAL-049 AC-4: after a failed save the owner can retry", () => {
  it("createEvent refused once, then ok: the second Save creates the event, navigates and toasts", async () => {
    const actions = fakeActions();
    actions.createEvent.mockResolvedValueOnce({
      status: "error",
      code: "42501",
      message: "denied",
      http: 403,
    });
    const { user } = renderConfirm({ actions });
    await formReady();
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      SAVE_FAILED_TEXT,
    );
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
    expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
    expect(await screen.findByText("Added Dinner at Lupa")).toBeInTheDocument();
  });
});

describe("CAL-049 AC-5: the save-failed alert shows only after a failed save", () => {
  it("on open, no alert carries the save-failed text", async () => {
    renderConfirm();
    await formReady();
    expect(saveFailedAlerts()).toHaveLength(0);
    expect(screen.queryByText(SAVE_FAILED_TEXT)).toBeNull();
  });

  it("after a submit refused by validation (end before start), still no alert carries it", async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    fireEvent.change(field("End time"), { target: { value: "18:00" } });
    await user.click(saveButton());
    expect(await screen.findByText(END_ERROR)).toBeInTheDocument();
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(saveFailedAlerts()).toHaveLength(0);
    expect(screen.queryByText(SAVE_FAILED_TEXT)).toBeNull();
  });
});

describe("CAL-049 AC-6: opened exactly on the hour, a proposal with no start starts now", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("at 14:00:00.000 local on 3 Nov, the start is 3 Nov 14:00, not 15:00", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 14, 0, 0, 0));
    renderConfirm({ state: handoff({ startsAt: null, endsAt: null }) });
    await formReady();
    expect([
      (field("Start date") as HTMLInputElement).value,
      (field("Start time") as HTMLInputElement).value,
    ]).toStrictEqual(["2026-11-03", "14:00"]);
  });
});

describe("CAL-049 AC-7: a submit refused for the end puts focus on End date", () => {
  it("end before start: after Save, focus is on the End date input", async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    fireEvent.change(field("End time"), { target: { value: "18:00" } });
    await user.click(saveButton());
    expect(await screen.findByText(END_ERROR)).toBeInTheDocument();
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("End date"));
  });
});

describe("CAL-049 AC-8: the form view's markup", () => {
  it('"Show what was captured" has aria-controls naming the element that holds the captured text', async () => {
    renderConfirm();
    await formReady();
    const toggle = screen.getByRole("button", {
      name: "Show what was captured",
    });
    const id = toggle.getAttribute("aria-controls") ?? "";
    expect(id).not.toBe("");
    const region = document.getElementById(id);
    expect(region).not.toBeNull();
    expect(region).toContainElement(
      screen.getByText("Table for two at Lupa, Tue 3 Nov 19:30"),
    );
  });

  it('the heading "Check the details" is out of the tab order: tabindex="-1"', async () => {
    renderConfirm();
    await formReady();
    expect(
      screen.getByRole("heading", { level: 1, name: "Check the details" }),
    ).toHaveAttribute("tabindex", "-1");
  });
});

// CAL-070 (test-only). The shipped page already satisfies both criteria, so
// each case passes on arrival and is earned by the mutant its AC names (the
// story's Deferred verifications, entries 1 and 2). Same harness as above.

describe("CAL-070 AC-1: an all-day end before its start falls back to the start's day", () => {
  const backwards = () =>
    renderConfirm({
      state: handoff({
        allDay: true,
        startsAt: "2026-11-14",
        endsAt: "2026-11-12",
      }),
    });

  it("a 14 Nov all-day proposal ending 12 Nov opens with Start date and End date both 14 Nov", async () => {
    backwards();
    await formReady();
    expect([
      (field("Start date") as HTMLInputElement).value,
      (field("End date") as HTMLInputElement).value,
    ]).toStrictEqual(["2026-11-14", "2026-11-14"]);
  });

  it("a 14 Nov all-day proposal ending 12 Nov is saved once as an all-day event covering 14 Nov only", async () => {
    const { user, actions } = backwards();
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    await settle();
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    const saved = actions.createEvent.mock.calls[0]?.[0];
    const expected = toNewEvent(
      newEventValue(nov(14), nov(14), true, DINING.id),
      DINING.id,
    );
    expect([saved?.allDay, saved?.startsAt, saved?.endsAt]).toStrictEqual([
      expected.allDay,
      expected.startsAt,
      expected.endsAt,
    ]);
  });
});

describe("CAL-070 AC-2: a refusal on Repeat until alone puts focus on Repeat until", () => {
  // The same helper as the CAL-024 block's (`:1372`), which is scoped to
  // that describe and so not visible here.
  const repeatSelect = () => screen.getByRole("combobox", { name: "Repeat" });

  it("valid end, weekly, Ends on 2 Nov (before the 3 Nov start): Save leaves focus on Repeat until and creates nothing", async () => {
    const { user, actions } = renderConfirm();
    await formReady();
    await user.selectOptions(repeatSelect(), "weekly");
    await user.click(screen.getByRole("radio", { name: "On date" }));
    fireEvent.change(field("Repeat until"), {
      target: { value: "2026-11-02" },
    });
    await user.click(saveButton());
    await settle();
    expect(document.activeElement).toBe(field("Repeat until"));
    expect(actions.createEvent).not.toHaveBeenCalled();
  });
});

// CAL-115 Contract, Block 5 (AC-2 at the capture review screen, as worded
// with the owner at PLANNED: the same order, without Reminder, which this
// screen has never had - CAL-057 Block 3). MECHANICAL: the order is read by
// sorting the named controls by compareDocumentPosition.

describe("CAL-115 the review screen's field order (AC-2, Block 5)", () => {
  it("CAL-115 AC-2: the review screen's fields read Title, Kind, All day, Start date, Start time, End date, End time, Repeat, Location, Notes in document order, and there is no Reminder field", async () => {
    renderConfirm();
    await formReady();
    expect(screen.queryByRole("combobox", { name: "Reminder" })).toBeNull();
    expect(screen.queryByLabelText(/Reminder/)).toBeNull();
    const named: [string, HTMLElement][] = [
      ["Title", titleBox()],
      ["Kind", kindTrigger()],
      ["All day", screen.getByRole("switch", { name: "All day" })],
      ["Start date", field("Start date")],
      ["Start time", field("Start time")],
      ["End date", field("End date")],
      ["End time", field("End time")],
      ["Repeat", screen.getByRole("combobox", { name: "Repeat" })],
      ["Location", screen.getByRole("textbox", { name: "Location" })],
      ["Notes", screen.getByRole("textbox", { name: "Notes" })],
    ];
    const order = [...named]
      .sort(([, a], [, b]) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
      )
      .map(([name]) => name);
    expect(order).toEqual(named.map(([name]) => name));
  });
});

// CAL-121 Contract, Block 8. Not a criterion: a consequence of AC-1. The row
// createEvent answers with is a STORED row - an all-day event at UTC midnights
// with its dates - so west of UTC its startsAt is the evening before on the
// device's clock. After the save the page navigates, and its toast's "View"
// opens a day, by placed(row).startsAt: the device's midnight of startDate.
// The fake below answers with the UTC midnights and dates EXPLICITLY (not the
// input it was given), so the case is red against today's code, which reads
// the row's own startsAt. The process zone is Los Angeles, set here.

/** createEvent answering with the stored row the server returns for an
 *  all-day event dated `startDate` to `endDate`. */
function storedAllDayActions(startDate: string, endDate: string): FakeActions {
  const actions = fakeActions();
  const [y, m, d] = endDate.split("-").map(Number) as [number, number, number];
  actions.createEvent.mockImplementation(async (input) => ({
    status: "ok",
    row: {
      ...input,
      startsAt: new Date(`${startDate}T00:00:00.000Z`),
      endsAt: new Date(Date.UTC(y, m - 1, d + 1)),
      startDate,
      endDate,
      startTz: "America/Los_Angeles",
      endTz: "America/Los_Angeles",
      id: NEW_ID,
      deletedAt: null,
      createdAt: STAMP,
      updatedAt: STAMP,
    },
  }));
  return actions;
}

describe("CAL-121 Block 8: after an all-day capture is saved, the page opens the event's own day, west of UTC", () => {
  it('an all-day proposal for 3 November saved in Los Angeles: the page lands on November\'s month, and "View" opens /day/2026-11-03, not 2 November', async () => {
    await inZoneAsync("America/Los_Angeles", async () => {
      const { user } = renderConfirm({
        state: handoff({ allDay: true, startsAt: "2026-11-03", endsAt: null }),
        actions: storedAllDayActions("2026-11-03", "2026-11-03"),
      });
      await formReady();
      await user.click(saveButton());
      await waitFor(() => expect(where()).toBe("/month/2026-11"));
      const toast = await screen.findByText("Added Dinner at Lupa");
      const host = toast.closest('[role="status"]') as HTMLElement;
      await user.click(within(host).getByRole("button", { name: "View" }));
      await waitFor(() => expect(where()).toBe("/day/2026-11-03"));
      expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
    });
  });

  it("an all-day proposal for 1 December saved in Los Angeles: the page lands on December's month, not November's", async () => {
    await inZoneAsync("America/Los_Angeles", async () => {
      const { user } = renderConfirm({
        state: handoff({ allDay: true, startsAt: "2026-12-01", endsAt: null }),
        actions: storedAllDayActions("2026-12-01", "2026-12-01"),
      });
      await formReady();
      await user.click(saveButton());
      await settle();
      await waitFor(() => expect(where()).not.toBe("/capture/confirm"));
      expect(where()).toBe("/month/2026-12");
    });
  });

  it("with the day view last used, a 1 December all-day capture saved in Los Angeles opens /day/2026-12-01", async () => {
    localStorage.setItem("cc.view", "day");
    await inZoneAsync("America/Los_Angeles", async () => {
      const { user } = renderConfirm({
        state: handoff({ allDay: true, startsAt: "2026-12-01", endsAt: null }),
        actions: storedAllDayActions("2026-12-01", "2026-12-01"),
      });
      await formReady();
      await user.click(saveButton());
      await waitFor(() => expect(where()).not.toBe("/capture/confirm"));
      expect(where()).toBe("/day/2026-12-01");
    });
  });
});

// CAL-151 Contract, Block 5 (AC-1 to AC-5; Design notes, "The notice"). After
// `createEvent` resolves ok, and only for an image capture, the page calls
// `keep(jobId, { dataUrl, mime })` once and does not wait for it; if the keep
// settles not_kept (or rejects), one toast in the design's words replaces
// "Added {title}". `keep` is a vi.fn (renderConfirm's default resolves
// `kept`), except where a test passes `keep: null`: then the page's default
// keepScreenshot runs over the mocked supabase client, and MSW answers
// /storage/v1/* (recorded below) and /rest/v1/capture_jobs.
// MECHANICAL: call counts, arguments, order, requests. SETTLED: the notice's
// words, action and tone, read out of docs/wiki/design/voice.md (Toasts, row
// "Capture saved, screenshot not kept") - the last describe below checks the
// string here against that row.

const NOTICE = "Added Dinner at Lupa. Couldn't keep the screenshot.";

// The downscaled image (as captureImages.test.ts): zero bytes and bytes above
// 127, 16 bytes, so a body that is the base64 text or the data URL differs.
const IMAGE_BYTES = Uint8Array.of(
  0x00,
  0xff,
  0xd8,
  0xff,
  0x80,
  0x7f,
  0x00,
  0x01,
  0xfe,
  0xc3,
  0x28,
  0x0a,
  0x0d,
  0x3d,
  0xd9,
  0xff,
);
const IMAGE_SOURCE = {
  kind: "image",
  dataUrl: `data:image/jpeg;base64,${btoa(String.fromCharCode(...IMAGE_BYTES))}`,
  mime: "image/jpeg",
} as const;
const imageHandoff = (proposal: Partial<Proposal> = {}) =>
  handoff(proposal, IMAGE_SOURCE);
const OBJECT = `/storage/v1/object/captures/${JOB_ID}.jpg`;

type StorageSeen = { method: string; path: string; bytes: number[] };

/** Records every request under /storage/v1/ and answers it with `respond`. */
function onStorage(
  respond: () => Response = () =>
    HttpResponse.json({ Key: `captures/${JOB_ID}.jpg`, Id: "x" }),
): StorageSeen[] {
  const seen: StorageSeen[] = [];
  server.use(
    http.all(`${TEST_ORIGIN}/storage/v1/*`, async ({ request }) => {
      seen.push({
        method: request.method,
        path: new URL(request.url).pathname,
        bytes: [...new Uint8Array(await request.arrayBuffer())],
      });
      return respond();
    }),
  );
  return seen;
}

/** capture_jobs answered with the row each PATCH names. */
function onJobPatches() {
  return onTable("capture_jobs", (req) =>
    HttpResponse.json([{ id: JOB_ID, ...(req.body as object) }]),
  );
}

/** A keep that settles only when the test says so. */
function heldKeep() {
  let settle: (o: Awaited<ReturnType<KeepScreenshot>>) => void = () => {};
  let fail: (e: unknown) => void = () => {};
  const keep = vi.fn<KeepScreenshot>(
    () =>
      new Promise((done, reject) => {
        settle = done;
        fail = reject;
      }),
  );
  return {
    keep,
    settle: (o: Awaited<ReturnType<KeepScreenshot>>) => settle(o),
    fail: (e: unknown) => fail(e),
  };
}

const notKept = (step: "upload" | "link") =>
  vi.fn<KeepScreenshot>(async () => ({ status: "not_kept", step }));

/** Save the default proposal and wait for the navigation. */
async function saveAndLeave(user: ReturnType<typeof userEvent.setup>) {
  await formReady();
  await user.click(saveButton());
  await waitFor(() => expect(where()).toBe("/month/2026-11"));
}

describe("CAL-151 AC-1: a confirmed image capture keeps its screenshot", () => {
  it("keep is called exactly once, with the job id and the handoff's own dataUrl and mime", async () => {
    const { user, keep } = renderConfirm({ state: imageHandoff() });
    await saveAndLeave(user);
    await waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
    expect(keep?.mock.calls[0]).toStrictEqual([
      JOB_ID,
      { dataUrl: IMAGE_SOURCE.dataUrl, mime: "image/jpeg" },
    ]);
  });

  it("keep is called only after createEvent has resolved ok, never while it is in flight", async () => {
    const actions = fakeActions();
    let release: () => void = () => {};
    actions.createEvent.mockImplementation(
      (input) =>
        new Promise((done) => {
          release = () =>
            done({
              status: "ok",
              row: {
                ...input,
                id: NEW_ID,
                deletedAt: null,
                createdAt: STAMP,
                updatedAt: STAMP,
              },
            });
        }),
    );
    const { user, keep } = renderConfirm({ state: imageHandoff(), actions });
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    await settle();
    expect(keep).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
    expect(actions.createEvent.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      keep?.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("with the page's own keep: the image's bytes go to /storage/v1/object/captures/<jobId>.jpg, then the job is PATCHed with that image_path", async () => {
    const uploads = onStorage();
    const patches = onJobPatches();
    const { user } = renderConfirm({
      state: imageHandoff(),
      keep: null,
      jobs: null,
    });
    await saveAndLeave(user);
    await waitFor(() =>
      expect(
        patches.filter((r) => "image_path" in (r.body as object)),
      ).toHaveLength(1),
    );
    expect(uploads).toStrictEqual([
      { method: "POST", path: OBJECT, bytes: [...IMAGE_BYTES] },
    ]);
    expect(
      patches.map((r) => r.body).filter((b) => "image_path" in (b as object)),
    ).toStrictEqual([{ image_path: `${JOB_ID}.jpg` }]);
    expect(patches.map((r) => r.body)).toContainEqual({
      status: "confirmed",
      saved: [PROPOSAL],
    });
    expect(screen.queryByText(/Couldn't keep the screenshot/)).toBeNull();
  });
});

describe("CAL-151 AC-2: a confirmed text capture uploads nothing", () => {
  it("keep is not called", async () => {
    const { user, keep } = renderConfirm();
    await saveAndLeave(user);
    await settle();
    expect(keep).not.toHaveBeenCalled();
  });

  it("with the page's own keep: no request reaches /storage/v1/, and the only PATCH is the confirm's {status, saved}", async () => {
    const uploads = onStorage();
    const patches = onJobPatches();
    const { user } = renderConfirm({ keep: null, jobs: null });
    await saveAndLeave(user);
    await waitFor(() => expect(patches).toHaveLength(1));
    await settle();
    expect(uploads).toStrictEqual([]);
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { status: "confirmed", saved: [PROPOSAL] }],
    ]);
  });
});

describe("CAL-151 AC-3: an image capture discarded or abandoned uploads nothing", () => {
  it("Discard: keep is not called, and the job is marked discarded as before", async () => {
    const { user, keep, jobs } = renderConfirm({ state: imageHandoff() });
    await formReady();
    await user.click(discardButton());
    await screen.findByRole("textbox", { name: "Booking email or text" });
    await settle();
    expect(keep).not.toHaveBeenCalled();
    expect(jobs?.setStatus.mock.calls).toStrictEqual([[JOB_ID, "discarded"]]);
    expect(jobs?.confirm).not.toHaveBeenCalled();
  });

  it("the screen unmounted without saving: keep is not called", async () => {
    const { keep, unmount } = renderConfirm({ state: imageHandoff() });
    await formReady();
    unmount();
    await settle();
    expect(keep).not.toHaveBeenCalled();
  });

  it("navigated away without saving: keep is not called", async () => {
    const { keep, router } = renderConfirm({ state: imageHandoff() });
    await formReady();
    await act(async () => {
      await router.navigate("/capture");
    });
    await settle();
    expect(router.state.location.pathname).toBe("/capture");
    expect(keep).not.toHaveBeenCalled();
  });

  it("Save pressed while blocked (title cleared): keep is not called", async () => {
    const { user, keep, actions } = renderConfirm({ state: imageHandoff() });
    await formReady();
    await user.clear(titleBox());
    await user.click(saveButton());
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
  });

  it("Save pressed while invalid (end before start): keep is not called", async () => {
    const { user, keep } = renderConfirm({ state: imageHandoff() });
    await formReady();
    fireEvent.change(field("End time"), { target: { value: "18:00" } });
    await user.click(saveButton());
    expect(await screen.findByText(END_ERROR)).toBeInTheDocument();
    expect(keep).not.toHaveBeenCalled();
  });

  it("createEvent refused: keep is not called, and the save-failed alert shows as before", async () => {
    const actions = fakeActions();
    actions.createEvent.mockResolvedValue({ status: "offline" });
    const { user, keep } = renderConfirm({ state: imageHandoff(), actions });
    await formReady();
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save. Try again.",
    );
    await settle();
    expect(keep).not.toHaveBeenCalled();
  });

  it("/capture/confirm opened with no handoff: keep is not called", async () => {
    const { keep } = renderConfirm({ state: null });
    await screen.findByText(/Nothing to confirm/);
    await settle();
    expect(keep).not.toHaveBeenCalled();
  });
});

describe("CAL-151 AC-4: the save does not wait on, or fail with, the keep", () => {
  it("a keep that never settles: the job is confirmed, the page navigates and 'Added {title}' shows", async () => {
    const held = heldKeep();
    const { user, jobs } = renderConfirm({
      state: imageHandoff(),
      keep: held.keep,
    });
    await saveAndLeave(user);
    expect(await screen.findByText("Added Dinner at Lupa")).toBeInTheDocument();
    expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [PROPOSAL]]]);
    expect(jobs?.setStatus).not.toHaveBeenCalled();
    expect(held.keep).toHaveBeenCalledTimes(1);
  });

  it.each(["upload", "link"] as const)(
    "keep not_kept at step %s: the event was created, the page navigated, and the notice is the one toast, in the polite region",
    async (step) => {
      const keep = notKept(step);
      const { user, actions } = renderConfirm({ state: imageHandoff(), keep });
      await saveAndLeave(user);
      const notice = await screen.findByText(NOTICE);
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      await expect(
        actions.createEvent.mock.results[0]?.value,
      ).resolves.toMatchObject({ status: "ok" });
      expect(keep).toHaveBeenCalledTimes(1);
      const region = notice.closest('[role="status"]');
      expect(region).not.toBeNull();
      expect(region).toHaveAttribute("aria-live", "polite");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(1);
      expect(screen.queryByText("Added Dinner at Lupa")).toBeNull();
    },
  );

  it("a keep that rejects is treated as not_kept: the notice shows", async () => {
    const keep = vi.fn<KeepScreenshot>(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { user } = renderConfirm({ state: imageHandoff(), keep });
    await saveAndLeave(user);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  });

  it("the keep failing at once, before 'Added {title}' could show, still ends with the notice, not 'Added {title}'", async () => {
    const keep = vi.fn<KeepScreenshot>(() =>
      Promise.resolve({ status: "not_kept", step: "upload" }),
    );
    const { user } = renderConfirm({ state: imageHandoff(), keep });
    await saveAndLeave(user);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    await settle();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText("Added Dinner at Lupa")).toBeNull();
  });

  it("the notice's View opens the event's day with the chip to focus, as 'Added {title}' does", async () => {
    const { user } = renderConfirm({
      state: imageHandoff(),
      keep: notKept("upload"),
    });
    await saveAndLeave(user);
    const notice = await screen.findByText(NOTICE);
    const region = notice.closest('[role="status"]') as HTMLElement;
    await user.click(within(region).getByRole("button", { name: "View" }));
    await waitFor(() => expect(where()).toBe("/day/2026-11-03"));
    expect(routerState()).toStrictEqual({ focusEventId: NEW_ID });
  });

  it("the notice's View is not an undo: Ctrl+Z while it shows does nothing", async () => {
    const { user } = renderConfirm({
      state: imageHandoff(),
      keep: notKept("upload"),
    });
    await saveAndLeave(user);
    await screen.findByText(NOTICE);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await settle();
    expect(where()).toBe("/month/2026-11");
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it("the keep failing after the owner pressed View on 'Added {title}' still shows the notice, with its View", async () => {
    const held = heldKeep();
    const { user } = renderConfirm({ state: imageHandoff(), keep: held.keep });
    await saveAndLeave(user);
    const added = await screen.findByText("Added Dinner at Lupa");
    const region = added.closest('[role="status"]') as HTMLElement;
    await user.click(within(region).getByRole("button", { name: "View" }));
    await waitFor(() => expect(where()).toBe("/day/2026-11-03"));
    expect(screen.queryByText("Added Dinner at Lupa")).toBeNull();
    await act(async () => held.settle({ status: "not_kept", step: "link" }));
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(1);
  });

  it("keep kept: 'Added {title}' stays and no notice is shown", async () => {
    const held = heldKeep();
    const { user } = renderConfirm({ state: imageHandoff(), keep: held.keep });
    await saveAndLeave(user);
    await screen.findByText("Added Dinner at Lupa");
    expect(held.keep).toHaveBeenCalledTimes(1);
    await act(async () =>
      held.settle({ status: "kept", path: `${JOB_ID}.jpg` }),
    );
    await settle();
    expect(screen.getByText("Added Dinner at Lupa")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't keep the screenshot\./)).toBeNull();
  });

  it("outside a ToastProvider a failed keep shows nothing and throws nothing; the save still navigates", async () => {
    const keep = notKept("upload");
    const { user } = renderConfirm({
      state: imageHandoff(),
      keep,
      toast: false,
    });
    await saveAndLeave(user);
    await waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
    await settle();
    expect(screen.queryByText(/Couldn't keep the screenshot/)).toBeNull();
  });

  it("with the page's own keep, offline: the event is saved, nothing is requested from storage, and the notice shows", async () => {
    const uploads = onStorage();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { user, actions } = renderConfirm({
      state: imageHandoff(),
      keep: null,
    });
    await saveAndLeave(user);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    expect(uploads).toStrictEqual([]);
  });

  it("with the page's own keep, the upload refused (HTTP 400, statusCode 403): the notice shows and the job gets no image_path", async () => {
    const uploads = onStorage(() =>
      HttpResponse.json(
        {
          statusCode: "403",
          error: "Unauthorized",
          message: "new row violates row-level security policy",
        },
        { status: 400 },
      ),
    );
    const patches = onJobPatches();
    const { user } = renderConfirm({
      state: imageHandoff(),
      keep: null,
      jobs: null,
    });
    await saveAndLeave(user);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(uploads.map((r) => r.path)).toStrictEqual([OBJECT]);
    expect(
      patches.filter((r) => "image_path" in (r.body as object)),
    ).toStrictEqual([]);
  });
});

describe("CAL-151 AC-5: the event a confirm saves carries the job whose image is kept", () => {
  it("the job id passed to keep is the captureJobId the event was created with", async () => {
    const { user, actions, keep } = renderConfirm({ state: imageHandoff() });
    await saveAndLeave(user);
    await waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
    const created = actions.createEvent.mock.calls[0]?.[0];
    expect(created?.captureJobId).toBe(JOB_ID);
    expect(keep?.mock.calls[0]?.[0]).toBe(created?.captureJobId);
  });
});

describe("CAL-151 AC-4: the notice's words are the design's", () => {
  it('voice.md\'s Toasts row "Capture saved, screenshot not kept" is "Added {title}. Couldn\'t keep the screenshot." with action View', () => {
    const voice = readFileSync(
      join(import.meta.dirname, "../../docs/wiki/design/voice.md"),
      "utf8",
    );
    const row = voice
      .split(/\r?\n/)
      .filter((l) => l.startsWith("| Capture saved, screenshot not kept |"));
    expect(row).toHaveLength(1);
    const cells = (row[0] ?? "").split("|").map((c) => c.trim());
    expect(cells[2]).toBe('"Added {title}. Couldn\'t keep the screenshot."');
    expect(cells[3]).toBe("View");
    expect(
      (cells[2] ?? "").slice(1, -1).replace("{title}", "Dinner at Lupa"),
    ).toBe(NOTICE);
  });
});

// CAL-153 Contract, Block 6 (AC-2 to AC-6). On a save the page records, beside
// the proposal the job holds, the fields as the owner saved them:
// `jobs.confirm(jobId, saved)`, one entry per proposal of the capture. What an
// entry holds is Block 4's table (savedRecord.test.ts has it field by field);
// here it is what the PAGE passes for what the owner did on screen. SETTLED
// values, written by hand. Every wall time below is typed or read as the
// device's own clock, so no case depends on the machine's zone.

/** Save, and wait until the page has left. */
async function saveAndGo(user: ReturnType<typeof userEvent.setup>) {
  await user.click(saveButton());
  await waitFor(() => expect(where()).toBe("/month/2026-11"));
}

/** Pick a kind in the review's kind picker. */
async function pickKind(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(kindTrigger());
  await user.click(await screen.findByRole("option", { name }));
}

/** createEvent refusing the first save, then saving as usual. */
function refusedOnce(): FakeActions {
  const actions = fakeActions();
  actions.createEvent.mockResolvedValueOnce({
    status: "error",
    code: "42501",
    message: "denied",
    http: 403,
  });
  return actions;
}

/** A proposal with no end, marked missing: the form opens with it empty. */
const noEnd = (proposal: Partial<Proposal> = {}) =>
  marked({ ...proposal, endsAt: null }, { missing: ["endsAt"] });

/**
 * AC-2's proposal, in text the form gives back exactly, so what AC-2 sees is
 * the change alone (AC-3's proposals below are the ones it cannot give back).
 */
const PLAIN: Proposal = {
  ...PROPOSAL,
  startsAt: "2026-11-03T19:30:00",
  endsAt: "2026-11-03T21:00:00",
};

describe("CAL-153 AC-2: the record holds the fields as the owner saved them", () => {
  it("kind and title changed: the entry has the new title and the new kind by name, the rest as proposed, and the proposal is untouched", async () => {
    const state = handoff(PLAIN);
    const { user, jobs } = renderConfirm({ state });
    await formReady();
    await user.clear(titleBox());
    await user.type(titleBox(), "Dinner with Sam");
    await pickKind(user, "Gym");
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [
        JOB_ID,
        [
          {
            title: "Dinner with Sam",
            startsAt: "2026-11-03T19:30:00",
            endsAt: "2026-11-03T21:00:00",
            allDay: false,
            location: "Lupa, Via Roma 1",
            kindName: "Gym",
          },
        ],
      ],
    ]);
    expect(state).toStrictEqual(handoff(PLAIN));
  });

  it("over the page's own jobs: the one PATCH is {status, saved} with the changed fields, and names no proposal", async () => {
    const patches = onJobPatches();
    const { user } = renderConfirm({
      state: handoff(PLAIN),
      jobs: null,
    });
    await formReady();
    await user.clear(titleBox());
    await user.type(titleBox(), "Dinner with Sam");
    await pickKind(user, "Gym");
    await saveAndGo(user);
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      [
        "PATCH",
        {
          status: "confirmed",
          saved: [{ ...PLAIN, title: "Dinner with Sam", kindName: "Gym" }],
        },
      ],
    ]);
  });

  it("start, end and location changed: the times are the clock times on the form, and a cleared location is null", async () => {
    const { user, jobs } = renderConfirm({ state: handoff(PLAIN) });
    await formReady();
    fireEvent.change(field("Start date"), { target: { value: "2026-11-04" } });
    fireEvent.change(field("Start time"), { target: { value: "18:15" } });
    fireEvent.change(field("End time"), { target: { value: "22:00" } });
    await user.clear(field("Location"));
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [
        JOB_ID,
        [
          {
            title: "Dinner at Lupa",
            startsAt: "2026-11-04T18:15:00",
            endsAt: "2026-11-04T22:00:00",
            allDay: false,
            location: null,
            kindName: "Dining",
          },
        ],
      ],
    ]);
  });

  it("switched to all day: the entry is all day and its start and end are dates", async () => {
    const { user, jobs } = renderConfirm({ state: handoff(PLAIN) });
    await formReady();
    await user.click(screen.getByRole("switch", { name: "All day" }));
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [
        JOB_ID,
        [
          {
            ...PLAIN,
            allDay: true,
            startsAt: "2026-11-03",
            endsAt: "2026-11-03",
          },
        ],
      ],
    ]);
  });

  it("a proposal with no kind: the kind the owner picked is recorded, by its stored name", async () => {
    const { user, jobs } = renderConfirm({
      state: marked({ ...PLAIN, kindName: null }, { missing: ["kind"] }),
    });
    await pickKind(user, "Travel");
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PLAIN, kindName: "Travel" }]],
    ]);
  });

  // R-2. The owner's pick is not the proposal's kind, so its name can only
  // come from the store: from a lookup that still knows a deleted kind.
  it("the picked kind deleted while the review is open: the entry still has its stored name", async () => {
    const rows = [GYM, DINING, TRAVEL];
    const { user, actions, jobs, kinds } = renderConfirm({
      state: handoff(PLAIN),
      kinds: rows,
    });
    await formReady();
    await pickKind(user, "Gym");
    await formReady("Gym");
    rows[0] = { ...GYM, deletedAt: STAMP };
    await act(() => kinds.refresh());
    // The page has seen the deletion: no live kind has the chosen id.
    expect(kindTrigger()).toHaveAccessibleName("Kind,");
    await saveAndGo(user);
    expect(actions.createEvent.mock.calls[0]?.[0].kindId).toBe(GYM.id);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PLAIN, kindName: "Gym" }]],
    ]);
  });
});

describe("CAL-153 AC-3: a proposal saved unchanged is recorded as the proposal", () => {
  // Text the form cannot give back: a start without seconds or with an
  // offset, a kind in another case, trailing spaces. 3 November in each zone.
  it.each<[string, Partial<Proposal>]>([
    [
      "times without seconds",
      { startsAt: "2026-11-03T19:30", endsAt: "2026-11-03T21:00" },
    ],
    [
      "times with an offset",
      {
        startsAt: "2026-11-03T19:30:00+05:30",
        endsAt: "2026-11-03T21:00:00+05:30",
      },
    ],
    [
      "all day over three days",
      { allDay: true, startsAt: "2026-11-03", endsAt: "2026-11-05" },
    ],
  ])(
    "%s, a trailing space in title and location, and the kind in another case: the entry equals the proposal",
    async (_label, times) => {
      const proposal: Proposal = {
        ...PROPOSAL,
        title: "Dinner at Lupa ",
        location: "Lupa, Via Roma 1 ",
        kindName: "dINING",
        ...times,
      };
      const { user, jobs } = renderConfirm({ state: handoff(proposal) });
      // The kinds arrive after the first render: no kind is shown yet, and
      // that is not a change the owner made.
      expect(kindTrigger()).toHaveAccessibleName("Kind,");
      await formReady();
      await saveAndGo(user);
      expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [proposal]]]);
    },
  );

  it("no end found and none added: the event ends an hour after its start, and the record still says no end", async () => {
    const { user, actions, jobs } = renderConfirm({ state: noEnd() });
    await formReady();
    await saveAndGo(user);
    expect(actions.createEvent.mock.calls[0]?.[0].endsAt).toStrictEqual(
      nov(3, 20, 30),
    );
    expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [PROPOSAL]]]);
  });
});

// Block 4 as amended 2026-12-29: the owner never saw the value.
describe("CAL-153 R-3: a field shown blank and left blank is recorded as null", () => {
  it("a location the reply lists as missing yet gives a value for, left blank: the event has none and neither has the record", async () => {
    const { user, actions, jobs } = renderConfirm({
      state: marked(PLAIN, { missing: ["location"] }),
    });
    await formReady();
    expect(field("Location")).toHaveValue("");
    await saveAndGo(user);
    expect(actions.createEvent.mock.calls[0]?.[0].location).toBeNull();
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PLAIN, location: null }]],
    ]);
  });
});

describe("CAL-153: an end filled by a Save that did not go through is not the owner's (Block 6)", () => {
  /** The first Save refused by the server; the form now shows the filled end. */
  async function refusedSave(state: CaptureHandoff, filledEnd: string) {
    const actions = refusedOnce();
    const view = renderConfirm({ state, actions });
    await formReady();
    expect(field("End date")).toHaveValue("");
    await view.user.click(saveButton());
    await screen.findByRole("alert");
    expect(field("End date")).toHaveValue(filledEnd);
    return { ...view, actions };
  }

  it.each<[string, Partial<Proposal>]>([
    ["timed", {}],
    ["all day", { allDay: true, startsAt: "2026-11-03" }],
  ])(
    "%s: saved again untouched, the record says no end",
    async (_label, proposal) => {
      const { user, actions, jobs } = await refusedSave(
        noEnd(proposal),
        "2026-11-03",
      );
      await saveAndGo(user);
      expect(actions.createEvent).toHaveBeenCalledTimes(2);
      expect(jobs?.confirm.mock.calls).toStrictEqual([
        [JOB_ID, [{ ...PROPOSAL, ...proposal, endsAt: null }]],
      ]);
    },
  );

  it("the end edited between the two presses is recorded as edited", async () => {
    const { user, jobs } = await refusedSave(noEnd(), "2026-11-03");
    fireEvent.change(field("End time"), { target: { value: "22:00" } });
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PROPOSAL, endsAt: "2026-11-03T22:00:00" }]],
    ]);
  });

  // R-1. All day, both ends have a blank time: only the date tells them apart.
  it("all day: the End date changed between the two presses is recorded as changed", async () => {
    const allDay = { allDay: true, startsAt: "2026-11-03" };
    const { user, jobs } = await refusedSave(noEnd(allDay), "2026-11-03");
    fireEvent.change(field("End date"), { target: { value: "2026-11-05" } });
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PROPOSAL, ...allDay, endsAt: "2026-11-05" }]],
    ]);
  });

  it("the start moved between the two presses moves the end with it, and both are recorded", async () => {
    const { user, jobs } = await refusedSave(noEnd(), "2026-11-03");
    fireEvent.change(field("Start time"), { target: { value: "18:00" } });
    expect(field("End time")).toHaveValue("19:00");
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [
        JOB_ID,
        [
          {
            ...PROPOSAL,
            startsAt: "2026-11-03T18:00:00",
            endsAt: "2026-11-03T19:00:00",
          },
        ],
      ],
    ]);
  });

  it("the first Save stopped for want of a kind, before any request: the end it filled is still not recorded", async () => {
    const { user, actions, jobs } = renderConfirm({
      state: marked(
        { kindName: null, endsAt: null },
        { missing: ["kind", "endsAt"] },
      ),
    });
    await user.click(saveButton());
    await settle();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(field("End time")).toHaveValue("20:30");
    await pickKind(user, "Dining");
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PROPOSAL, kindName: "Dining", endsAt: null }]],
    ]);
  });
});

describe("CAL-153 AC-4: a discarded proposal records nothing", () => {
  it('over the page\'s own jobs: the one PATCH is exactly {status: "discarded"}', async () => {
    const patches = onJobPatches();
    const { user } = renderConfirm({ jobs: null });
    await formReady();
    await user.click(discardButton());
    await screen.findByRole("textbox", { name: "Booking email or text" });
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { status: "discarded" }],
    ]);
  });
});

describe("CAL-153 AC-5: a capture that returned several proposals", () => {
  it("three returned, the first reviewed and saved: its fields, then null for each of the others", async () => {
    const base = handoff();
    const item = (title: string) => ({
      proposal: { ...PROPOSAL, title },
      confidence: {},
      missing: [],
    });
    const { user, jobs } = renderConfirm({
      state: {
        ...base,
        response: {
          ...base.response,
          proposals: [
            item("Dinner at Lupa"),
            item("Flight to Lisbon"),
            item("Hotel in Lisbon"),
          ],
          more: false,
        },
      },
    });
    await formReady();
    await user.clear(titleBox());
    await user.type(titleBox(), "Dinner with Sam");
    await saveAndGo(user);
    expect(jobs?.confirm.mock.calls).toStrictEqual([
      [JOB_ID, [{ ...PROPOSAL, title: "Dinner with Sam" }, null, null]],
    ]);
  });
});

describe("CAL-153 AC-6: the event is saved whatever becomes of the record", () => {
  it.each<[string, Awaited<ReturnType<CaptureJobsRepo["confirm"]>>]>([
    ["offline", { status: "offline" }],
    ["conflict", { status: "conflict" }],
    [
      "error",
      { status: "error", code: "PGRST204", message: "no column", http: 400 },
    ],
  ])(
    "confirm resolving %s: the event is created once, the page navigates, 'Added {title}' shows, and nothing is tried again",
    async (_label, outcome) => {
      const jobs = fakeJobs();
      jobs.confirm.mockResolvedValue(outcome);
      const { user, actions } = renderConfirm({ jobs });
      await formReady();
      await saveAndGo(user);
      expect(
        await screen.findByText("Added Dinner at Lupa"),
      ).toBeInTheDocument();
      await settle();
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      expect(jobs.confirm).toHaveBeenCalledTimes(1);
      expect(jobs.setStatus).not.toHaveBeenCalled();
    },
  );

  it("over the page's own jobs, the PATCH refused for a missing column: one PATCH, no second one for the status alone, and the event is saved", async () => {
    const patches = onTable("capture_jobs", () =>
      pgError(
        400,
        "PGRST204",
        "Could not find the 'saved' column of 'capture_jobs' in the schema cache",
      ),
    );
    const { user, actions } = renderConfirm({ jobs: null });
    await formReady();
    await saveAndGo(user);
    expect(await screen.findByText("Added Dinner at Lupa")).toBeInTheDocument();
    await settle();
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    expect(patches.map((r) => r.body)).toStrictEqual([
      { status: "confirmed", saved: [PROPOSAL] },
    ]);
  });

  it("the page waits for the confirm before it leaves, as it waited for the status", async () => {
    const jobs = fakeJobs();
    let release: () => void = () => {};
    jobs.confirm.mockImplementation(
      (id) =>
        new Promise((done) => {
          release = () =>
            done({ status: "ok", row: { id, status: "confirmed" } });
        }),
    );
    const { user, router } = renderConfirm({ jobs });
    await formReady();
    await user.click(saveButton());
    await waitFor(() => expect(jobs.confirm).toHaveBeenCalledTimes(1));
    await settle();
    expect(router.state.location.pathname).toBe("/capture/confirm");
    await act(async () => release());
    await waitFor(() => expect(where()).toBe("/month/2026-11"));
  });
});

// ---------------------------------------------------------------------------
// CAL-158: the zones capture found. SETTLED: every instant, clock time and
// length below is Block 2's measured table or its arithmetic, written by hand;
// the marks are Block 1's table and the sentences Block 4's. MECHANICAL: AC-3
// and AC-5. The device is Chicago (UTC-6 on 3 November 2026) unless a test
// says otherwise, set by inZone / inZoneAsync.

const CHICAGO = "America/Chicago";
const LA = "America/Los_Angeles";
const NY = "America/New_York";
const TOKYO = "Asia/Tokyo";
const ASSUMED_TEXT = "Not found in the text — using your time zone";

/** A flight kind by its booking type, whatever its name; and the reverse. */
const AIR = kind(5, "Air travel", { template: "flight" });
const NAMED_FLIGHTS = kind(6, "Flights");
const ZONED_KINDS = [GYM, DINING, TRAVEL, AIR, NAMED_FLIGHTS];

/** The reply's zones, `missing` computed as the capture function does. */
function zonesOf(
  startTz: string | null,
  endTz: string | null,
  confidence: Zones["confidence"] = {},
): Zones {
  const missing: Zones["missing"] = [];
  if (startTz === null) missing.push("startTz");
  if (endTz === null) missing.push("endTz");
  return { startTz, endTz, confidence, missing };
}

/** AC-1's proposal: 3 November 2026, 10:05 to 18:40, no offsets, no seconds. */
const TRIP: Proposal = {
  ...PROPOSAL,
  title: "Trip east",
  startsAt: "2026-11-03T10:05",
  endsAt: "2026-11-03T18:40",
  kindName: "Travel",
};

/** A handoff whose reply carries `zones` (undefined: a reply without the key). */
function zoned(
  proposal: Partial<Proposal>,
  zones: Zones | undefined,
  extra: Parameters<typeof marked>[1] = {},
): CaptureHandoff {
  const base = marked({ ...TRIP, ...proposal }, extra);
  return zones === undefined
    ? base
    : { ...base, response: { ...base.response, zones } };
}

/** A store whose kinds are ready before the page first renders. */
async function readyStore(rows: Kind[] = ZONED_KINDS): Promise<KindsStore> {
  const store = kindsStoreOf(rows);
  await store.refresh();
  expect(store.getSnapshot().status).toBe("ready");
  return store;
}

/** A store that stays "loading" until `release`. */
function heldStore(rows: Kind[] = ZONED_KINDS) {
  let open: () => void = () => {};
  const gate = new Promise<void>((done) => {
    open = done;
  });
  const store = createKindsStore({
    listAll: vi.fn<SeedRepo["listAll"]>(async () => {
      await gate;
      return { status: "ok", rows: [...rows] };
    }),
    insertMany: vi.fn<SeedRepo["insertMany"]>(),
  });
  const release = async () => {
    open();
    await waitFor(() => expect(store.getSnapshot().status).toBe("ready"));
    await settle();
  };
  return { store, release };
}

const zoneInput = (side: "Start" | "End") =>
  screen.queryByRole("combobox", { name: `${side} time zone` });

/** One zone field as shown: its text, its mark, and what describes it. */
function zoneField(side: "Start" | "End") {
  const input = zoneInput(side);
  if (input === null) return null;
  const helpers = (input.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map((id) => document.getElementById(id)?.textContent ?? null);
  return [(input as HTMLInputElement).value, stateOf(input), ...helpers];
}

/** What the review shows of the two times and their zones. */
function shownZones() {
  const text = (label: string) => (field(label) as HTMLInputElement).value;
  const button = screen.getByRole("button", { name: /^Time zone/ });
  const same = screen.queryByRole("checkbox", {
    name: "Same time zone for start and end",
  });
  return {
    starts: `${text("Start date")} ${text("Start time")}`,
    ends: `${text("End date")} ${text("End time")}`,
    group: button.textContent,
    open: button.getAttribute("aria-expanded"),
    start: zoneField("Start"),
    same: same === null ? null : (same as HTMLInputElement).checked,
    end: zoneField("End"),
    summary: summary().textContent,
  };
}

/** Press Save and return the input createEvent received. */
async function savedEvent(
  user: ReturnType<typeof userEvent.setup>,
  actions: FakeActions,
) {
  expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
  await user.click(saveButton());
  await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
  // createEvent is called before the job is confirmed and the page leaves.
  await settle();
  return actions.createEvent.mock.calls[0]?.[0];
}

/** The four facts of a saved timed event this story is about. */
async function savedZones(
  user: ReturnType<typeof userEvent.setup>,
  actions: FakeActions,
) {
  const saved = await savedEvent(user, actions);
  return [
    saved?.startsAt.toISOString(),
    saved?.endsAt.toISOString(),
    saved?.startTz,
    saved?.endTz,
  ];
}

const TWO_ZONES = zonesOf(LA, NY, { startTz: 0.9, endTz: 0.9 });

/** AC-1's proposal as it must be shown, whatever its kind. */
const TRIP_SHOWN = {
  starts: "2026-11-03 10:05",
  ends: "2026-11-03 18:40",
  group: "Time zone",
  open: "true",
  start: ["Los Angeles · GMT-8", null],
  same: false,
  end: ["New York · GMT-5", null],
  summary: "Found 5 of 5 details.",
};

describe("CAL-158 proposalToFormValue with a review: each side on its own clock (Block 2)", () => {
  // 14:20:30 in Chicago on 26 October 2026 (still daylight time).
  const NOW = new Date("2026-10-26T19:20:30.000Z");

  /** A review with both zones from the reply, unless told otherwise. */
  const reviewOf = (
    startTz: string,
    endTz: string,
    extra: Partial<ReviewZones> = {},
  ): ReviewZones => ({
    startTz,
    endTz,
    startFromReply: true,
    endFromReply: true,
    startMark: null,
    endMark: null,
    found: true,
    ...extra,
  });

  /** On a Chicago device: the form's start, end and zones, one line each. */
  function form(
    startsAt: string | null,
    endsAt: string | null,
    review: ReviewZones,
    allDay = false,
  ): string[] {
    return inZone(CHICAGO, () => {
      expect(deviceZone()).toBe(CHICAGO);
      const v = proposalToFormValue(
        { ...TRIP, startsAt, endsAt, allDay },
        ZONED_KINDS,
        NOW,
        review,
      );
      return [
        `${v.startDate} ${v.startTime} ${v.startTz}`,
        `${v.endDate} ${v.endTime} ${v.endTz}`,
      ];
    });
  }

  it("10:05 Los Angeles to 18:40 New York is shown as the text writes it", () => {
    expect(
      form("2026-11-03T10:05", "2026-11-03T18:40", reviewOf(LA, NY)),
    ).toStrictEqual([
      "2026-11-03 10:05 America/Los_Angeles",
      "2026-11-03 18:40 America/New_York",
    ]);
  });

  it("17:00 Tokyo to 09:30 Los Angeles the same day is 9 h 30 min, not an end before its start: the end is kept", () => {
    expect(
      form("2026-11-03T17:00", "2026-11-03T09:30", reviewOf(TOKYO, LA)),
    ).toStrictEqual([
      "2026-11-03 17:00 Asia/Tokyo",
      "2026-11-03 09:30 America/Los_Angeles",
    ]);
  });

  it.each([
    [
      "half an hour before the start, though its clock reads later",
      "2026-11-03T12:35",
    ],
    [
      "at the start's own instant, though its clock reads later",
      "2026-11-03T13:05",
    ],
    ["that is no time at all", "2026-11-03T25:00"],
    ["missing", null],
  ])(
    "an end %s is replaced by the start + 1 h, on the end zone's clock: 14:05 New York",
    (_label, end) => {
      expect(form("2026-11-03T10:05", end, reviewOf(LA, NY))).toStrictEqual([
        "2026-11-03 10:05 America/Los_Angeles",
        "2026-11-03 14:05 America/New_York",
      ]);
    },
  );

  it("a missing end in the start's zone is 11:05 there; on the device's clock, in Chicago, 13:05", () => {
    expect(form("2026-11-03T10:05", null, reviewOf(LA, LA))[1]).toBe(
      "2026-11-03 11:05 America/Los_Angeles",
    );
    expect(
      form(
        "2026-11-03T10:05",
        null,
        reviewOf(LA, CHICAGO, { endFromReply: false, endMark: "assumed" }),
      )[1],
    ).toBe("2026-11-03 13:05 America/Chicago");
  });

  it("a filled end that passes midnight in the end zone takes the next date there", () => {
    expect(form("2026-11-03T22:30", null, reviewOf(LA, NY))[1]).toBe(
      "2026-11-04 02:30 America/New_York",
    );
  });

  it.each([
    ["Z", "2026-11-03T10:05:00Z", "2026-11-03T18:40Z"],
    [
      "milliseconds and Z",
      "2026-11-03T10:05:00.000Z",
      "2026-11-03T18:40:00.000Z",
    ],
    [
      "the zones' own offsets",
      "2026-11-03T10:05:00-08:00",
      "2026-11-03T18:40:00-05:00",
    ],
    [
      "another zone's offset",
      "2026-11-03T10:05:00+09:00",
      "2026-11-03T18:40:00+09:00",
    ],
    ["a space instead of T", "2026-11-03 10:05", "2026-11-03 18:40:00"],
  ])(
    "on a side with a captured zone the clock time is read and the rest ignored: %s",
    (_label, start, end) => {
      expect(form(start, end, reviewOf(LA, NY))).toStrictEqual([
        "2026-11-03 10:05 America/Los_Angeles",
        "2026-11-03 18:40 America/New_York",
      ]);
    },
  );

  it("on a side left on the device's zone an offset is honoured, beside a side where it is ignored", () => {
    // 18:40-05:00 is 17:40 in Chicago; the start's Z is not read.
    expect(
      form(
        "2026-11-03T10:05:00Z",
        "2026-11-03T18:40:00-05:00",
        reviewOf(LA, CHICAGO, { endFromReply: false, endMark: "assumed" }),
      ),
    ).toStrictEqual([
      "2026-11-03 10:05 America/Los_Angeles",
      "2026-11-03 17:40 America/Chicago",
    ]);
  });

  it("a date alone is 00:00 on the captured zone's clock, on each side", () => {
    expect(form("2026-11-03", "2026-11-04", reviewOf(TOKYO, LA))).toStrictEqual(
      ["2026-11-03 00:00 Asia/Tokyo", "2026-11-04 00:00 America/Los_Angeles"],
    );
  });

  it("dates and hours past the end roll over, as before: 30 February is 2 March, 24:00 is the next day", () => {
    expect(form("2026-02-30T10:05", null, reviewOf(LA, LA))[0]).toBe(
      "2026-03-02 10:05 America/Los_Angeles",
    );
    expect(form("2026-02-30", null, reviewOf(LA, LA))[0]).toBe(
      "2026-03-02 00:00 America/Los_Angeles",
    );
    expect(form("2026-11-03T24:00", null, reviewOf(LA, LA))[0]).toBe(
      "2026-11-04 00:00 America/Los_Angeles",
    );
  });

  it("02:30 on 8 March in Phoenix stays 02:30, though that hour does not exist on the Chicago device's clock", () => {
    expect(
      form(
        "2026-03-08T02:30",
        null,
        reviewOf("America/Phoenix", "America/Phoenix"),
      ),
    ).toStrictEqual([
      "2026-03-08 02:30 America/Phoenix",
      "2026-03-08 03:30 America/Phoenix",
    ]);
  });

  it("a date written another way keeps its clock time too", () => {
    expect(
      form("Nov 3, 2026 10:05", "Nov 3, 2026 18:40", reviewOf(LA, NY)),
    ).toStrictEqual([
      "2026-11-03 10:05 America/Los_Angeles",
      "2026-11-03 18:40 America/New_York",
    ]);
  });

  // R-2. Every text here is one `new Date` parses in Node 24; it refuses
  // "07:05PM" and "T07:05 PM", so those are unusable and not cases.
  it.each<[string, string, string, [string, string], [string, string]]>([
    [
      "07:05 PM is 19:05",
      "2026-11-03 07:05 PM",
      "2026-11-03 11:40 PM",
      [LA, NY],
      ["19:05", "23:40"],
    ],
    [
      "with seconds, 07:05:00 PM is 19:05",
      "2026-11-03 07:05:00 PM",
      "2026-11-03 11:40:00 PM",
      [LA, NY],
      ["19:05", "23:40"],
    ],
    [
      "with a fraction of a second, 07:05:00.000 PM is 19:05",
      "2026-11-03 07:05:00.000 PM",
      "2026-11-03 11:40:00.000 PM",
      [LA, NY],
      ["19:05", "23:40"],
    ],
    [
      "in lower case, 07:05 pm is 19:05",
      "2026-11-03 07:05 pm",
      "2026-11-03 11:40:00 pm",
      [LA, NY],
      ["19:05", "23:40"],
    ],
    [
      "11:00 AM to 01:00 PM keeps its end, two hours on",
      "2026-11-03 11:00 AM",
      "2026-11-03 01:00 PM",
      [LA, LA],
      ["11:00", "13:00"],
    ],
    [
      "12:05 AM is 00:05 and 12:05 PM is 12:05",
      "2026-11-03 12:05 AM",
      "2026-11-03 12:05 PM",
      [LA, LA],
      ["00:05", "12:05"],
    ],
  ])(
    "AM and PM are read, on the captured zone's clock: %s",
    (_label, startsAt, endsAt, [startTz, endTz], [starts, ends]) => {
      expect(form(startsAt, endsAt, reviewOf(startTz, endTz))).toStrictEqual([
        `2026-11-03 ${starts} ${startTz}`,
        `2026-11-03 ${ends} ${endTz}`,
      ]);
    },
  );

  it.each([
    ["missing", null],
    ["that is no time at all", "2026-11-03T25:00"],
  ])(
    "a start %s is the next whole hour now, on the start zone's clock, and the end an hour later on the end zone's",
    (_label, start) => {
      // 14:20:30 in Chicago -> 15:00, which is 13:00 in LA; 16:00 is 17:00 in NY.
      expect(form(start, null, reviewOf(LA, NY))).toStrictEqual([
        "2026-10-26 13:00 America/Los_Angeles",
        "2026-10-26 17:00 America/New_York",
      ]);
    },
  );

  it("all day: the dates are the proposal's and the zones are the review's, which is the one place that decides them", () => {
    // reviewZones never returns this for an all-day proposal; what is pinned
    // is that the page has no second rule of its own (Block 2, amended).
    const [start, end] = form(
      "2026-11-03",
      "2026-11-05",
      reviewOf(TOKYO, TOKYO),
      true,
    );
    expect([start?.slice(0, 10), end?.slice(0, 10)]).toStrictEqual([
      "2026-11-03",
      "2026-11-05",
    ]);
    expect([start?.slice(17), end?.slice(17)]).toStrictEqual([TOKYO, TOKYO]);
  });
});

describe("CAL-158 AC-1, AC-2: two captured zones, on a device in Chicago", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("AC-1: Starts 10:05 and Ends 18:40 as written, each with its Chicago time, the group open on both zones, and the event lasts 5 h 35 min", async () => {
    await inZoneAsync(CHICAGO, async () => {
      renderConfirm({ state: zoned({}, TWO_ZONES), toast: false });
      await formReady("Travel");
      expect(shownZones()).toStrictEqual(TRIP_SHOWN);
      expect(field("Start time")).toHaveAccessibleDescription(
        "12:05 your time",
      );
      expect(field("End time")).toHaveAccessibleDescription(
        "17:40 your time · Lasts 5 h 35 min",
      );
    });
  });

  it("AC-2: saved unchanged, the event is 18:05Z to 23:40Z, Los Angeles to New York", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user, actions } = renderConfirm({ state: zoned({}, TWO_ZONES) });
      await formReady("Travel");
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T18:05:00.000Z",
        "2026-11-03T23:40:00.000Z",
        LA,
        NY,
      ]);
    });
  });

  it("AC-2: 17:00 Tokyo to 09:30 Los Angeles, an end whose clock reads earlier than the start's, is saved as 08:00Z to 17:30Z", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user, actions } = renderConfirm({
        state: zoned(
          { startsAt: "2026-11-03T17:00", endsAt: "2026-11-03T09:30" },
          zonesOf(TOKYO, LA),
        ),
      });
      await formReady("Travel");
      expect(field("End time")).toHaveValue("09:30");
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T08:00:00.000Z",
        "2026-11-03T17:30:00.000Z",
        TOKYO,
        LA,
      ]);
    });
  });

  it("the start moved to 11:05 keeps the real length: the end is 19:40 New York", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user, actions } = renderConfirm({ state: zoned({}, TWO_ZONES) });
      await formReady("Travel");
      fireEvent.change(field("Start time"), { target: { value: "11:05" } });
      expect(field("End time")).toHaveValue("19:40");
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T19:05:00.000Z",
        "2026-11-04T00:40:00.000Z",
        LA,
        NY,
      ]);
    });
  });

  it("All day on hides the group; off again, the times, the zones and the open group are as before", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user } = renderConfirm({
        state: zoned({}, TWO_ZONES),
        toast: false,
      });
      await formReady("Travel");
      const allDay = screen.getByRole("switch", { name: "All day" });
      await user.click(allDay);
      expect(screen.queryByRole("button", { name: /^Time zone/ })).toBeNull();
      await user.click(allDay);
      expect(shownZones()).toStrictEqual(TRIP_SHOWN);
    });
  });

  it("an end left missing opens empty and is filled at Save an hour after the start, on New York's clock: 14:05, saved as 19:05Z", async () => {
    await inZoneAsync(CHICAGO, async () => {
      // The first save is refused, so the end Save filled in can be read.
      const { user, actions, jobs } = renderConfirm({
        actions: refusedOnce(),
        state: zoned({ endsAt: null }, TWO_ZONES, { missing: ["endsAt"] }),
      });
      await formReady("Travel");
      expect(field("End time")).toHaveValue("");
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T18:05:00.000Z",
        "2026-11-03T19:05:00.000Z",
        LA,
        NY,
      ]);
      expect(field("End date")).toHaveValue("2026-11-03");
      expect(field("End time")).toHaveValue("14:05");
      await saveAndGo(user);
      expect(jobs?.confirm.mock.calls).toStrictEqual([
        [JOB_ID, [{ ...TRIP, endsAt: null }]],
      ]);
    });
  });
});

describe("CAL-158 AC-3: no zones and not a flight kind is a typed event on the device's clock", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it.each<[string, string, Zones | undefined]>([
    ["a reply without zones", "Travel", undefined],
    ["both zones null", "Travel", zonesOf(null, null)],
    [
      'both zones null and a kind only NAMED "Flights"',
      "Flights",
      zonesOf(null, null),
    ],
  ])(
    "%s: collapsed on Chicago's zone, and saved as 16:05Z to 00:40Z in it",
    async (_label, kindName, zones) => {
      await inZoneAsync(CHICAGO, async () => {
        const { user, actions } = renderConfirm({
          state: zoned({ kindName }, zones),
          kinds: ZONED_KINDS,
          toast: false,
        });
        await formReady(kindName);
        expect(shownZones()).toStrictEqual({
          starts: "2026-11-03 10:05",
          ends: "2026-11-03 18:40",
          group: "Time zone: Chicago · GMT-6",
          open: "false",
          start: null,
          same: null,
          end: null,
          summary: "Found 5 of 5 details.",
        });
        expect(await savedZones(user, actions)).toStrictEqual([
          "2026-11-03T16:05:00.000Z",
          "2026-11-04T00:40:00.000Z",
          CHICAGO,
          CHICAGO,
        ]);
      });
    },
  );
});

describe("CAL-158 AC-4: a zone the model was not sure of", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("0.79 is low and 0.8 is not: the start zone is marked with its helper, the end zone is plain, and focus still opens on Title", async () => {
    await inZoneAsync(CHICAGO, async () => {
      renderConfirm({
        state: zoned({}, zonesOf(LA, NY, { startTz: 0.79, endTz: 0.8 })),
        toast: false,
      });
      await formReady("Travel");
      expect(shownZones()).toStrictEqual({
        ...TRIP_SHOWN,
        start: ["Los Angeles · GMT-8", "low", LOW_TEXT],
        summary: "Found 5 of 5 details. Check the time zone.",
      });
      await waitFor(() => expect(titleBox()).toHaveFocus());
    });
  });

  it("a low zone that is the device's own: nothing is foreign, and the group still opens with the mark", async () => {
    await inZoneAsync(CHICAGO, async () => {
      renderConfirm({
        state: zoned({}, zonesOf(CHICAGO, CHICAGO, { startTz: 0.79 })),
        toast: false,
      });
      await formReady("Travel");
      expect(shownZones()).toStrictEqual({
        ...TRIP_SHOWN,
        start: ["Chicago · GMT-6", "low", LOW_TEXT],
        same: true,
        end: null,
        summary: "Found 5 of 5 details. Check the time zone.",
      });
    });
  });
});

describe("CAL-158 AC-5: an all-day proposal has its dates, whatever zones the reply carried", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it.each(["Travel", "Air travel"])(
    "%s, 3 to 5 November with Tokyo zones on a Los Angeles device: the dates and the device's zone are saved, and no zone is mentioned",
    async (kindName) => {
      await inZoneAsync(LA, async () => {
        const { user, actions } = renderConfirm({
          state: zoned(
            {
              kindName,
              allDay: true,
              startsAt: "2026-11-03",
              endsAt: "2026-11-05",
            },
            zonesOf(TOKYO, TOKYO, { startTz: 0.5, endTz: 0.5 }),
          ),
          kinds: ZONED_KINDS,
          toast: false,
        });
        await formReady(kindName);
        expect(field("Start date")).toHaveValue("2026-11-03");
        expect(field("End date")).toHaveValue("2026-11-05");
        expect(screen.queryByRole("button", { name: /^Time zone/ })).toBeNull();
        // Read now, compared last: DV-2 is to see the saved zones fail.
        const line = summary().textContent;
        const saved = await savedEvent(user, actions);
        expect([
          saved?.allDay,
          saved?.startDate,
          saved?.endDate,
          saved?.startsAt.toISOString(),
          saved?.endsAt.toISOString(),
          saved?.startTz,
          saved?.endTz,
        ]).toStrictEqual([
          true,
          "2026-11-03",
          "2026-11-05",
          "2026-11-03T00:00:00.000Z",
          "2026-11-06T00:00:00.000Z",
          LA,
          LA,
        ]);
        expect(line).toBe("Found 5 of 5 details.");
      });
    },
  );

  it("All day switched off on it: the group is there, collapsed on the device's zone", async () => {
    await inZoneAsync(LA, async () => {
      const { user } = renderConfirm({
        state: zoned(
          { allDay: true, startsAt: "2026-11-03", endsAt: null },
          zonesOf(TOKYO, TOKYO),
        ),
        toast: false,
      });
      await formReady("Travel");
      await user.click(screen.getByRole("switch", { name: "All day" }));
      expect(
        screen.getByRole("button", { name: /^Time zone/ }),
      ).toHaveAccessibleName("Time zone: Los Angeles · GMT-8");
    });
  });
});

describe("CAL-158 AC-7, AC-6: a flight with a zone missing, whichever comes first, the page or the kinds", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  type Shown = ReturnType<typeof shownZones>;
  const FLIGHT_SHOWN: Shown = {
    ...TRIP_SHOWN,
    summary: "Found 5 of 5 details. Check the arrival time zone.",
  };
  const BOTH_ASSUMED: Shown = {
    ...TRIP_SHOWN,
    start: ["Chicago · GMT-6", "assumed", ASSUMED_TEXT],
    same: true,
    end: null,
    summary: "Found 5 of 5 details. Check the time zone.",
  };
  const ASSUMED_CHICAGO = ["Chicago · GMT-6", "assumed", ASSUMED_TEXT];

  const CASES: {
    name: string;
    proposal?: Partial<Proposal>;
    zones: Zones | undefined;
    shown: Shown;
    saved: string[];
  }[] = [
    {
      name: "only the departure zone found",
      zones: zonesOf(LA, null, { startTz: 0.9 }),
      shown: { ...FLIGHT_SHOWN, end: ASSUMED_CHICAGO },
      saved: [
        "2026-11-03T18:05:00.000Z",
        "2026-11-04T00:40:00.000Z",
        LA,
        CHICAGO,
      ],
    },
    {
      name: "only the arrival zone found",
      zones: zonesOf(null, NY, { endTz: 0.9 }),
      shown: {
        ...FLIGHT_SHOWN,
        start: ASSUMED_CHICAGO,
        summary: "Found 5 of 5 details. Check the departure time zone.",
      },
      saved: [
        "2026-11-03T16:05:00.000Z",
        "2026-11-03T23:40:00.000Z",
        CHICAGO,
        NY,
      ],
    },
    {
      // Read on Chicago's clock the offset counts: 10:05-08:00 is 12:05.
      name: "only the arrival zone found, and an offset on the start",
      proposal: { startsAt: "2026-11-03T10:05:00-08:00" },
      zones: zonesOf(null, NY, { endTz: 0.9 }),
      shown: {
        ...FLIGHT_SHOWN,
        starts: "2026-11-03 12:05",
        start: ASSUMED_CHICAGO,
        summary: "Found 5 of 5 details. Check the departure time zone.",
      },
      saved: [
        "2026-11-03T18:05:00.000Z",
        "2026-11-03T23:40:00.000Z",
        CHICAGO,
        NY,
      ],
    },
    {
      name: "neither zone found",
      zones: zonesOf(null, null),
      shown: BOTH_ASSUMED,
      saved: [
        "2026-11-03T16:05:00.000Z",
        "2026-11-04T00:40:00.000Z",
        CHICAGO,
        CHICAGO,
      ],
    },
    {
      name: "a reply without zones",
      zones: undefined,
      shown: BOTH_ASSUMED,
      saved: [
        "2026-11-03T16:05:00.000Z",
        "2026-11-04T00:40:00.000Z",
        CHICAGO,
        CHICAGO,
      ],
    },
    {
      name: "the departure in the device's own zone and no arrival zone",
      zones: zonesOf(CHICAGO, null, { startTz: 0.9 }),
      shown: {
        ...FLIGHT_SHOWN,
        start: ["Chicago · GMT-6", null],
        end: ASSUMED_CHICAGO,
      },
      saved: [
        "2026-11-03T16:05:00.000Z",
        "2026-11-04T00:40:00.000Z",
        CHICAGO,
        CHICAGO,
      ],
    },
  ];

  it.each(CASES)(
    "kinds ready first: $name",
    async ({ proposal, zones, shown, saved }) => {
      await inZoneAsync(CHICAGO, async () => {
        const { user, actions } = renderConfirm({
          state: zoned({ ...proposal, kindName: "Air travel" }, zones),
          store: await readyStore(),
          toast: false,
        });
        await formReady("Air travel");
        expect(shownZones()).toStrictEqual(shown);
        expect(await savedZones(user, actions)).toStrictEqual(saved);
      });
    },
  );

  it.each(CASES)(
    "kinds after the page: $name",
    async ({ proposal, zones, shown, saved }) => {
      await inZoneAsync(CHICAGO, async () => {
        const { store, release } = heldStore();
        const { user, actions } = renderConfirm({
          state: zoned({ ...proposal, kindName: "Air travel" }, zones),
          store,
          toast: false,
        });
        expect(kindTrigger()).toHaveAccessibleName("Kind,");
        await release();
        await formReady("Air travel");
        expect(shownZones()).toStrictEqual(shown);
        expect(await savedZones(user, actions)).toStrictEqual(saved);
      });
    },
  );

  it("the end missing as well: 4 of 5, the arrival zone to check and the end time to add, and the end filled at Save on Chicago's clock", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { store, release } = heldStore();
      const { user, actions } = renderConfirm({
        state: zoned(
          { kindName: "Air travel", endsAt: null },
          zonesOf(LA, null),
          { missing: ["endsAt"] },
        ),
        store,
        toast: false,
      });
      await release();
      await formReady("Air travel");
      expect(shownZones()).toStrictEqual({
        ...FLIGHT_SHOWN,
        ends: " ",
        end: ASSUMED_CHICAGO,
        summary:
          "Found 4 of 5 details. Check the arrival time zone and add the end time.",
      });
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T18:05:00.000Z",
        "2026-11-03T19:05:00.000Z",
        LA,
        CHICAGO,
      ]);
    });
  });
});

describe("CAL-158 Block 3: kinds that load after the page has opened", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  const DEPARTURE_ONLY = zonesOf(LA, null, { startTz: 0.9 });

  it("before they load the one zone is on both ends; a title typed meanwhile is kept when the end becomes the device's", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { store, release } = heldStore();
      const { user } = renderConfirm({
        state: zoned({ kindName: "Air travel" }, DEPARTURE_ONLY),
        store,
        toast: false,
      });
      expect(shownZones()).toStrictEqual({
        ...TRIP_SHOWN,
        same: true,
        end: null,
      });
      await user.clear(titleBox());
      await user.type(titleBox(), "BA 117");
      await release();
      await formReady("Air travel");
      expect(titleBox()).toHaveValue("BA 117");
      expect(shownZones()).toStrictEqual({
        ...TRIP_SHOWN,
        end: ["Chicago · GMT-6", "assumed", ASSUMED_TEXT],
        summary: "Found 5 of 5 details. Check the arrival time zone.",
      });
    });
  });

  it("Save pressed before they load, with the end missing: the end it filled is not the owner's, so it is empty again, on the device's zone, and the next Save fills 13:05 Chicago", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { store, release } = heldStore();
      // The first request is refused, so the end Save filled in can be read.
      const { user, actions } = renderConfirm({
        actions: refusedOnce(),
        state: zoned({ kindName: "Air travel", endsAt: null }, DEPARTURE_ONLY, {
          missing: ["endsAt"],
        }),
        store,
        toast: false,
      });
      await user.click(saveButton());
      await settle();
      expect(actions.createEvent).not.toHaveBeenCalled();
      expect(field("End time")).toHaveValue("11:05");
      await release();
      await formReady("Air travel");
      expect(shownZones()).toStrictEqual({
        ...TRIP_SHOWN,
        ends: " ",
        end: ["Chicago · GMT-6", "assumed", ASSUMED_TEXT],
        summary:
          "Found 4 of 5 details. Check the arrival time zone and add the end time.",
      });
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T18:05:00.000Z",
        "2026-11-03T19:05:00.000Z",
        LA,
        CHICAGO,
      ]);
      expect(field("End date")).toHaveValue("2026-11-03");
      expect(field("End time")).toHaveValue("13:05");
    });
  });

  it("the start already moved by the owner: their times and zones stay, the summary still names the arrival zone, and the record has the times they left", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { store, release } = heldStore();
      const { user, actions, jobs } = renderConfirm({
        state: zoned({ kindName: "Air travel" }, DEPARTURE_ONLY),
        store,
        toast: false,
      });
      fireEvent.change(field("Start time"), { target: { value: "11:00" } });
      expect(field("End time")).toHaveValue("19:35");
      await release();
      await formReady("Air travel");
      // The arrival is not on the device's zone, so nothing says it is.
      expect(shownZones()).toStrictEqual({
        ...TRIP_SHOWN,
        starts: "2026-11-03 11:00",
        ends: "2026-11-03 19:35",
        end: ["Los Angeles · GMT-8", null],
        summary: "Found 5 of 5 details. Check the arrival time zone.",
      });
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T19:00:00.000Z",
        "2026-11-04T03:35:00.000Z",
        LA,
        LA,
      ]);
      expect(jobs?.confirm.mock.calls).toStrictEqual([
        [
          JOB_ID,
          [
            {
              ...TRIP,
              kindName: "Air travel",
              startsAt: "2026-11-03T11:00:00",
              endsAt: "2026-11-03T19:35:00",
            },
          ],
        ],
      ]);
    });
  });

  it("a kind that becomes a flight kind later, while the review is open, changes nothing", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const rows = [GYM, { ...AIR, template: null }];
      const { kinds } = renderConfirm({
        state: zoned({ kindName: "Air travel" }, DEPARTURE_ONLY),
        store: await readyStore(rows),
        toast: false,
      });
      await formReady("Air travel");
      const before = shownZones();
      expect(before).toStrictEqual({ ...TRIP_SHOWN, same: true, end: null });
      rows[1] = AIR;
      await act(() => kinds.refresh());
      // The form knows: a flight kind's place fields are From and To.
      expect(screen.getByRole("textbox", { name: "From" })).toBeInTheDocument();
      expect(shownZones()).toStrictEqual(before);
    });
  });

  it("the marks are the proposal's kind's, not the picker's: a flight changed to Gym keeps them", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user } = renderConfirm({
        state: zoned({ kindName: "Air travel" }, DEPARTURE_ONLY),
        store: await readyStore(),
        toast: false,
      });
      await formReady("Air travel");
      const before = shownZones();
      expect(before.end).toStrictEqual([
        "Chicago · GMT-6",
        "assumed",
        ASSUMED_TEXT,
      ]);
      await pickKind(user, "Gym");
      await formReady("Gym");
      expect(shownZones()).toStrictEqual(before);
    });
  });

  it("a kind the reply lists as missing is not a flight, even when it names one and the owner then picks it", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user } = renderConfirm({
        state: zoned({ kindName: "Air travel" }, DEPARTURE_ONLY, {
          missing: ["kind"],
        }),
        store: await readyStore(),
        toast: false,
      });
      const shown = {
        ...TRIP_SHOWN,
        same: true,
        end: null,
        summary: "Found 4 of 5 details. Add the kind.",
      };
      expect(shownZones()).toStrictEqual(shown);
      await pickKind(user, "Air travel");
      await formReady("Air travel");
      expect(shownZones()).toStrictEqual(shown);
    });
  });
});

describe("CAL-158 AC-8, AC-6: one zone found and not a flight kind is the zone of both ends", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  const EVENING = { startsAt: "2026-11-03T19:00", endsAt: "2026-11-03T21:00" };

  it.each<[string, string, Zones, unknown[], string, string[]]>([
    [
      "the start's, Los Angeles",
      "Dining",
      zonesOf(LA, null, { startTz: 0.9 }),
      ["Los Angeles · GMT-8", null],
      "Found 5 of 5 details.",
      ["2026-11-04T03:00:00.000Z", "2026-11-04T05:00:00.000Z", LA, LA],
    ],
    [
      "the end's, New York, and it is low",
      "Dining",
      zonesOf(null, NY, { endTz: 0.5 }),
      ["New York · GMT-5", "low", LOW_TEXT],
      "Found 5 of 5 details. Check the time zone.",
      ["2026-11-04T00:00:00.000Z", "2026-11-04T02:00:00.000Z", NY, NY],
    ],
    [
      'the start\'s, for a kind only NAMED "Flights"',
      "Flights",
      zonesOf(LA, null, { startTz: 0.9 }),
      ["Los Angeles · GMT-8", null],
      "Found 5 of 5 details.",
      ["2026-11-04T03:00:00.000Z", "2026-11-04T05:00:00.000Z", LA, LA],
    ],
    [
      "the end's, where the start's id is one this browser does not know",
      "Dining",
      zonesOf("Mars/Olympus", NY, { startTz: 0.9, endTz: 0.9 }),
      ["New York · GMT-5", null],
      "Found 5 of 5 details.",
      ["2026-11-04T00:00:00.000Z", "2026-11-04T02:00:00.000Z", NY, NY],
    ],
  ])(
    "%s: 19:00 to 21:00 there, one field with the box ticked, two hours when saved",
    async (_label, kindName, zones, start, line, saved) => {
      await inZoneAsync(CHICAGO, async () => {
        const { user, actions } = renderConfirm({
          state: zoned({ ...EVENING, kindName }, zones),
          kinds: ZONED_KINDS,
          toast: false,
        });
        await formReady(kindName);
        expect(shownZones()).toStrictEqual({
          starts: "2026-11-03 19:00",
          ends: "2026-11-03 21:00",
          group: "Time zone",
          open: "true",
          start,
          same: true,
          end: null,
          summary: line,
        });
        expect(await savedZones(user, actions)).toStrictEqual(saved);
      });
    },
  );
});

// Block 6: savedRecord.ts is unchanged, and a zone plays no part in it. TRIP's
// times have no seconds, so an entry that was rebuilt from the form instead of
// copied from the proposal differs from it.
describe("CAL-158 Block 6: the saved record still says what the owner changed, and a zone is not in it", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("two zones, saved untouched: the entry is the proposal exactly", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user, jobs } = renderConfirm({ state: zoned({}, TWO_ZONES) });
      await formReady("Travel");
      await saveAndGo(user);
      expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [TRIP]]]);
    });
  });

  it("only the start zone changed: the event moves to 10:05 in Denver, and the entry is still the proposal", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user, actions, jobs } = renderConfirm({
        state: zoned({}, TWO_ZONES),
      });
      await formReady("Travel");
      await user.click(
        screen.getByRole("combobox", { name: "Start time zone" }),
      );
      await user.keyboard("denver{Enter}");
      expect(field("Start time")).toHaveValue("10:05");
      expect(await savedZones(user, actions)).toStrictEqual([
        "2026-11-03T17:05:00.000Z",
        "2026-11-03T23:40:00.000Z",
        "America/Denver",
        NY,
      ]);
      expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [TRIP]]]);
    });
  });

  it("the end time changed to 19:00: the entry has that clock time with no zone, and the start as proposed", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { user, jobs } = renderConfirm({ state: zoned({}, TWO_ZONES) });
      await formReady("Travel");
      fireEvent.change(field("End time"), { target: { value: "19:00" } });
      await saveAndGo(user);
      expect(jobs?.confirm.mock.calls).toStrictEqual([
        [JOB_ID, [{ ...TRIP, endsAt: "2026-11-03T19:00:00" }]],
      ]);
    });
  });

  it("a flight with no end and only its departure zone, kinds late: the guessed end moves from 11:05 Los Angeles to 13:05 Chicago, and the entry still says no end", async () => {
    await inZoneAsync(CHICAGO, async () => {
      const { store, release } = heldStore();
      const proposal = { ...TRIP, kindName: "Air travel", endsAt: null };
      const { user, jobs } = renderConfirm({
        state: zoned(proposal, zonesOf(LA, null)),
        store,
      });
      expect(field("End time")).toHaveValue("11:05");
      await release();
      await formReady("Air travel");
      expect(field("End time")).toHaveValue("13:05");
      await saveAndGo(user);
      expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [proposal]]]);
    });
  });
});

// ---------------------------------------------------------------------------
// CAL-143: the details capture found, on the page (Contract, Blocks 5 and 6).
// SETTLED: the notes createEvent receives (Block 1's format), the summary's
// sentences (Block 3) and the 0.8 threshold, all written by hand. MECHANICAL:
// the rest. A reply's details are fed out of the registry's order. The kinds
// are told apart by booking type: "Air travel" is the flight kind, and the
// kind NAMED "Flights" has no type. DV-1 breaks what these tests save, DV-3
// what the no-detail saves keep.

const LODGING = kind(7, "Places to stay", { template: "hotel" });
const DETAIL_KINDS = [...ZONED_KINDS, LODGING];
const DETAILS_HINT = "These are added to the event's notes when you save.";

type Details = CaptureResponse["details"];

/** A handoff whose reply carries `details` (undefined: a reply without the key). */
function detailed(
  details: Details,
  proposal: Partial<Proposal> = {},
  extra: Parameters<typeof marked>[1] = {},
): CaptureHandoff {
  const base = marked({ kindName: "Air travel", ...proposal }, extra);
  return details === undefined
    ? base
    : { ...base, response: { ...base.response, details } };
}

const K7 = { label: "Confirmation number", value: "K7PLQ2", confidence: 0.95 };
const UA = { label: "Flight number", value: "UA 328", confidence: 0.95 };
const EARLY = { label: "Arrive early", value: "2 hours before" };

const detailsGroup = () =>
  screen.queryByRole("group", { name: "Details for the notes" });

/** The detail lines on screen, in order: label, value and mark. Null: no group. */
function shownDetails() {
  const found = detailsGroup();
  if (found === null) return null;
  return within(found)
    .queryAllByRole("textbox")
    .map((box) => [
      (box as HTMLInputElement).labels?.[0]?.textContent,
      (box as HTMLInputElement).value,
      stateOf(box),
    ]);
}

const detailBox = (label: string) =>
  screen.getByRole("textbox", { name: label });
const removeDetail = (label: string) =>
  screen.getByRole("button", { name: `Remove ${label}` });
const addDetailButton = () =>
  screen.getByRole("button", { name: "Add a detail" });

/** The labels in the open choices, in order. */
const offeredDetails = () =>
  within(screen.getByRole("group", { name: "Choose a detail" }))
    .getAllByRole("button")
    .map((b) => b.textContent);

async function chooseDetail(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await user.click(addDetailButton());
  await user.click(
    within(screen.getByRole("group", { name: "Choose a detail" })).getByRole(
      "button",
      { name: label },
    ),
  );
}

/** The page on `state`, its kinds ready first and its first kind shown. */
async function openDetails(
  state: CaptureHandoff,
  opts: { actions?: FakeActions; kindName?: string; toast?: boolean } = {},
) {
  const view = renderConfirm({
    state,
    actions: opts.actions,
    toast: opts.toast,
    store: await readyStore(DETAIL_KINDS),
  });
  await formReady(opts.kindName ?? "Air travel");
  return view;
}

describe("CAL-143 AC-1, AC-2: the captured details on the review screen", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("AC-1: a flight's confirmation and flight number, sent the other way round, are two lines in the registry's order, each editable and with its own Remove, between To and Notes", async () => {
    const { user } = await openDetails(detailed([UA, K7]));
    expect(shownDetails()).toStrictEqual([
      ["Confirmation number", "K7PLQ2", null],
      ["Flight number", "UA 328", null],
    ]);
    const found = detailsGroup() as HTMLElement;
    expect(found).toHaveAccessibleDescription(DETAILS_HINT);
    expect(
      within(found)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toStrictEqual([
      "Remove confirmation number",
      "Remove flight number",
      "Add a detail",
    ]);
    await user.type(detailBox("Flight number"), "9");
    expect(detailBox("Flight number")).toHaveValue("UA 3289");
    expect(
      detailBox("To").compareDocumentPosition(found) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      found.compareDocumentPosition(field("Notes")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("AC-2: 0.79 is marked with the glyph and the helper a core field has; 0.8 and no confidence are plain", async () => {
    await openDetails(
      detailed([
        { ...K7, confidence: 0.79 },
        { ...UA, confidence: 0.8 },
        EARLY,
      ]),
    );
    expect(shownDetails()).toStrictEqual([
      ["Confirmation number", "K7PLQ2", "low"],
      ["Flight number", "UA 328", null],
      ["Arrive early", "2 hours before", null],
    ]);
    expect(detailBox("Confirmation number")).toHaveAccessibleDescription(
      LOW_TEXT,
    );
    expect(detailBox("Flight number")).not.toHaveAccessibleDescription();
    expect(detailBox("Arrive early")).not.toHaveAccessibleDescription();
    expect(
      detailsGroup()?.querySelectorAll('[data-glyph="warning"]'),
    ).toHaveLength(1);
  });

  it("focus on open is unchanged: a low detail is shown, and Title has the focus", async () => {
    renderFocused(
      detailed([{ ...EARLY, confidence: 0.2 }], { kindName: "Dining" }),
    );
    await formReady();
    await settle();
    expect(shownDetails()).toStrictEqual([
      ["Arrive early", "2 hours before", "low"],
    ]);
    expect(titleBox()).toHaveFocus();
  });
});

describe("CAL-143 AC-3, AC-4, AC-5: what Save writes into the notes", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("AC-3: the typed text, a blank line, then one line per detail in the design's order", async () => {
    const { user, actions } = await openDetails(detailed([EARLY, UA, K7]));
    await user.type(field("Notes"), "Window seat requested");
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Window seat requested\n\nConfirmation number: K7PLQ2\nFlight number: UA 328\nArrive early: 2 hours before",
    );
  });

  it("AC-3: with nothing typed the notes are the lines alone", async () => {
    const { user, actions } = await openDetails(detailed([UA, K7]));
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Confirmation number: K7PLQ2\nFlight number: UA 328",
    );
  });

  it("AC-4: a removed line and a cleared one are not in the notes and an edited one is there as edited; the saved record is still the proposal", async () => {
    const proposal = { ...PLAIN, kindName: "Air travel" };
    const { user, actions, jobs } = await openDetails(
      detailed([EARLY, UA, K7], proposal),
    );
    expect(shownDetails()).toHaveLength(3);
    await user.type(field("Notes"), "Window seat requested");
    await user.click(removeDetail("confirmation number"));
    await user.clear(detailBox("Flight number"));
    await user.clear(detailBox("Arrive early"));
    await user.type(detailBox("Arrive early"), "3 hours before");
    expect(shownDetails()).toStrictEqual([
      ["Flight number", "", null],
      ["Arrive early", "3 hours before", null],
    ]);
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Window seat requested\n\nArrive early: 3 hours before",
    );
    expect(jobs?.confirm.mock.calls).toStrictEqual([[JOB_ID, [proposal]]]);
  });

  it("AC-5: a detail capture did not find is added between the two it did, and saved there", async () => {
    const { user, actions } = await openDetails(detailed([EARLY, K7]));
    expect(shownDetails()).toHaveLength(2);
    await chooseDetail(user, "Flight number");
    expect(shownDetails()).toStrictEqual([
      ["Confirmation number", "K7PLQ2", null],
      ["Flight number", "", null],
      ["Arrive early", "2 hours before", null],
    ]);
    expect(detailBox("Flight number")).toHaveFocus();
    await user.keyboard("UA 328");
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Confirmation number: K7PLQ2\nFlight number: UA 328\nArrive early: 2 hours before",
    );
  });

  it("a removed captured detail added back has its captured value and mark, and is saved", async () => {
    const { user, actions } = await openDetails(
      detailed([{ ...UA, confidence: 0.5 }, K7]),
    );
    expect(shownDetails()).toHaveLength(2);
    await user.click(removeDetail("flight number"));
    expect(shownDetails()).toStrictEqual([
      ["Confirmation number", "K7PLQ2", null],
    ]);
    await chooseDetail(user, "Flight number");
    expect(shownDetails()).toStrictEqual([
      ["Confirmation number", "K7PLQ2", null],
      ["Flight number", "UA 328", "low"],
    ]);
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Confirmation number: K7PLQ2\nFlight number: UA 328",
    );
  });

  it("a detail that says what the location and the typed notes already say is kept: nothing is compared", async () => {
    const { user, actions } = await openDetails(
      detailed([{ label: "What to bring", value: "Lupa, Via Roma 1" }, EARLY]),
    );
    await user.type(field("Notes"), "Arrive early: 2 hours before");
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Arrive early: 2 hours before\n\nArrive early: 2 hours before\nWhat to bring: Lupa, Via Roma 1",
    );
  });
});

describe("CAL-143 AC-6: the kind changed to one with another booking type", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  const STAY = detailed(
    [
      { label: "What to bring", value: "Swimwear" },
      { label: "Guests", value: "2", confidence: 0.5 },
      { label: "Room type", value: "Double" },
    ],
    { kindName: "Places to stay" },
  );
  const STAY_LINES = [
    ["Room type", "Double", null],
    ["Guests", "2", "low"],
    ["What to bring", "Swimwear", null],
  ];

  it.each<[string, string[]]>([
    ["Gym", ["Arrive early", "What to wear", "Before you go"]],
    ["Flights", ["Arrive early", "What to wear", "Before you go"]],
    [
      "Air travel",
      [
        "Confirmation number",
        "Flight number",
        "Arrive early",
        "What to wear",
        "Before you go",
      ],
    ],
  ])(
    "a hotel changed to %s: every line stays in its place and is saved, and only what Add a detail offers changes",
    async (name, offered) => {
      const { user, actions } = await openDetails(STAY, {
        kindName: "Places to stay",
      });
      expect(shownDetails()).toStrictEqual(STAY_LINES);
      await user.click(addDetailButton());
      expect(offeredDetails()).toStrictEqual([
        "Room details",
        "Arrive early",
        "What to wear",
        "Before you go",
      ]);
      await user.click(addDetailButton());
      await pickKind(user, name);
      await formReady(name);
      expect(shownDetails()).toStrictEqual(STAY_LINES);
      await user.click(addDetailButton());
      expect(offeredDetails()).toStrictEqual(offered);
      expect((await savedEvent(user, actions))?.notes).toBe(
        "Room type: Double\nGuests: 2\nWhat to bring: Swimwear",
      );
    },
  );

  it("a hotel line removed under another kind is offered again once the kind is a hotel again; the other lines are as they were left", async () => {
    const { user } = await openDetails(STAY, { kindName: "Places to stay" });
    expect(shownDetails()).toStrictEqual(STAY_LINES);
    await pickKind(user, "Gym");
    await formReady("Gym");
    await user.type(detailBox("What to bring"), ", towel");
    await user.click(removeDetail("room type"));
    await user.click(addDetailButton());
    expect(offeredDetails()).toStrictEqual([
      "Arrive early",
      "What to wear",
      "Before you go",
    ]);
    await user.click(addDetailButton());
    await pickKind(user, "Places to stay");
    await formReady("Places to stay");
    expect(shownDetails()).toStrictEqual([
      ["Guests", "2", "low"],
      ["What to bring", "Swimwear, towel", null],
    ]);
    await chooseDetail(user, "Room type");
    expect(shownDetails()).toStrictEqual([
      ["Room type", "Double", null],
      ["Guests", "2", "low"],
      ["What to bring", "Swimwear, towel", null],
    ]);
  });
});

describe("CAL-143 AC-7: the summary counts the details for the notes", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("it counts the lines as captured, names a low one, stays as the owner edits, and is the page's only status", async () => {
    const { user } = await openDetails(
      detailed(
        [
          { ...EARLY, confidence: 0.79 },
          { label: "What to wear", value: "Layers" },
          { label: "What to wear", value: "A coat" },
          { label: "Gate", value: "B12" },
          { label: "What to bring", value: " " },
        ],
        { kindName: "Dining" },
      ),
      { kindName: "Dining", toast: false },
    );
    const sentence =
      "Found 5 of 5 details. Plus 2 for the notes. Check the notes details.";
    expect(summary().textContent).toBe(sentence);
    expect(shownDetails()).toStrictEqual([
      ["Arrive early", "2 hours before", "low"],
      ["What to wear", "Layers", null],
    ]);
    await user.type(detailBox("What to wear"), " and boots");
    await user.click(removeDetail("arrive early"));
    await chooseDetail(user, "What to bring");
    await chooseDetail(user, "Before you go");
    expect(shownDetails()).toHaveLength(3);
    expect(summary().textContent).toBe(sentence);
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("none of them low: Plus and nothing to check", async () => {
    await openDetails(detailed([EARLY], { kindName: "Dining" }), {
      kindName: "Dining",
      toast: false,
    });
    expect(summary().textContent).toBe(
      "Found 5 of 5 details. Plus 1 for the notes.",
    );
  });

  it("nothing found in the core fields: that sentence alone, with the lines below it", async () => {
    renderConfirm({
      state: detailed(
        [EARLY],
        { title: null, startsAt: null, location: null, kindName: null },
        { missing: ["title", "startsAt", "endsAt", "location", "kind"] },
      ),
      store: await readyStore(DETAIL_KINDS),
      toast: false,
    });
    expect(shownDetails()).toStrictEqual([
      ["Arrive early", "2 hours before", null],
    ]);
    expect(summary().textContent).toBe(
      "Couldn't find event details. Fill them in, or try a clearer screenshot.",
    );
  });
});

describe("CAL-143 AC-8: a proposal with no details", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it.each<[string, Details]>([
    ["a reply without the key", undefined],
    ["an empty list", []],
  ])("%s: the group shows only Add a detail", async (_name, details) => {
    await openDetails(detailed(details), { toast: false });
    expect(shownDetails()).toStrictEqual([]);
    const found = detailsGroup() as HTMLElement;
    expect(found.textContent).toMatch(/^Details for the notesAdd a detail/);
    expect(
      within(found)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toStrictEqual(["Add a detail"]);
    expect(screen.queryByText(DETAILS_HINT)).toBeNull();
    expect(summary().textContent).not.toContain("for the notes");
  });

  // Green on arrival: today's page saves the notes as typed. DV-3 earns it.
  it.each([
    ["one line", "Window table"],
    ["with blank space around it", "  Window table \n"],
  ])(
    "typed notes with no detail are saved as typed: %s",
    async (_name, typed) => {
      const { user, actions } = await openDetails(detailed([]));
      fireEvent.change(field("Notes"), { target: { value: typed } });
      expect((await savedEvent(user, actions))?.notes).toBe(typed);
    },
  );
});

describe("CAL-143 Block 6: the lines through what else happens on the page", {
  timeout: ZONES_TIMEOUT_MS,
}, () => {
  it("kinds that load late: the lines are there from the first render, and an edit, a removal and an addition made before survive; only the choices change", async () => {
    const { store, release } = heldStore(DETAIL_KINDS);
    const { user, actions } = renderConfirm({
      state: detailed([EARLY, UA, K7]),
      store,
    });
    expect(shownDetails()).toStrictEqual([
      ["Confirmation number", "K7PLQ2", null],
      ["Flight number", "UA 328", null],
      ["Arrive early", "2 hours before", null],
    ]);
    await user.type(detailBox("Confirmation number"), "X");
    await user.click(removeDetail("flight number"));
    await user.click(addDetailButton());
    expect(offeredDetails()).toStrictEqual([
      "What to wear",
      "What to bring",
      "Before you go",
    ]);
    await user.click(addDetailButton());
    await chooseDetail(user, "What to bring");
    await user.keyboard("Passport");
    const left = [
      ["Confirmation number", "K7PLQ2X", null],
      ["Arrive early", "2 hours before", null],
      ["What to bring", "Passport", null],
    ];
    expect(shownDetails()).toStrictEqual(left);
    await release();
    await formReady("Air travel");
    // CAL-158's rebuild ran: the form is a flight's.
    expect(detailBox("To")).toHaveValue("Lupa, Via Roma 1");
    expect(shownDetails()).toStrictEqual(left);
    await user.click(addDetailButton());
    expect(offeredDetails()).toStrictEqual([
      "Flight number",
      "What to wear",
      "Before you go",
    ]);
    expect((await savedEvent(user, actions))?.notes).toBe(
      "Confirmation number: K7PLQ2X\nArrive early: 2 hours before\nWhat to bring: Passport",
    );
  });

  it("a Save that fails, then a second press: both carry the details once, and the Notes box still shows only what was typed", async () => {
    const { user, actions } = await openDetails(detailed([UA, K7]), {
      actions: refusedOnce(),
    });
    await user.type(field("Notes"), "Window seat requested");
    const notes =
      "Window seat requested\n\nConfirmation number: K7PLQ2\nFlight number: UA 328";
    expect((await savedEvent(user, actions))?.notes).toBe(notes);
    expect(saveFailedAlerts()).toHaveLength(1);
    expect(field("Notes")).toHaveValue("Window seat requested");
    expect(shownDetails()).toHaveLength(2);
    await saveAndGo(user);
    expect(
      actions.createEvent.mock.calls.map(([input]) => input.notes),
    ).toStrictEqual([notes, notes]);
  });

  it("All day switched on and off: the lines do not change, and an all-day event is saved with them", async () => {
    const { user, actions } = await openDetails(detailed([UA, K7]));
    expect(shownDetails()).toHaveLength(2);
    await user.type(detailBox("Flight number"), "9");
    await user.click(removeDetail("confirmation number"));
    const left = [["Flight number", "UA 3289", null]];
    const allDay = screen.getByRole("switch", { name: "All day" });
    for (const checked of ["true", "false", "true"]) {
      await user.click(allDay);
      expect(allDay).toHaveAttribute("aria-checked", checked);
      expect(shownDetails()).toStrictEqual(left);
    }
    const saved = await savedEvent(user, actions);
    expect([saved?.allDay, saved?.notes]).toStrictEqual([
      true,
      "Flight number: UA 3289",
    ]);
  });
});
