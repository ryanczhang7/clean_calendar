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
import type { CaptureResponse, Proposal } from "../../shared/captureSchema";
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
    toast?: boolean;
  } = {},
) {
  const user = userEvent.setup();
  const actions = opts.actions ?? fakeActions();
  const jobs = opts.jobs === null ? undefined : (opts.jobs ?? fakeJobs());
  const keep = opts.keep === null ? undefined : (opts.keep ?? fakeKeep());
  const kinds = kindsStoreOf(opts.kinds ?? [GYM, DINING, TRAVEL]);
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

beforeEach(() => {
  media = installMatchMedia({ width: 1280, colorScheme: "light" });
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  media.restore();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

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
