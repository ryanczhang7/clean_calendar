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
import { type JSX, useState } from "react";
import { MemoryRouter } from "react-router";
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
  CaptureImagesRepo,
  DownloadResult,
  RemoveOutcome,
  RemoveScreenshot,
} from "../data/captureImages";
import type { CaptureJobsRepo } from "../data/captureJobs";
import type { Result } from "../data/result";
import type { Event, EventOverride, Kind, Reminder } from "../data/rows";
import type { CalendarDb, OutboxOp } from "../sync/db";
import type { Drain } from "../sync/drain";
import {
  createOutboxEventActions,
  type EventActions,
} from "../sync/eventActions";
import type { EventsStore } from "../sync/eventsStore";
import type { KindsSnapshot } from "../sync/kindsStore";
import type { OverrideActions } from "../sync/overrideActions";
import {
  createOutboxReminderActions,
  type ReminderActions,
} from "../sync/reminderActions";
import type { RemindersSnapshot, RemindersStore } from "../sync/remindersStore";
import type { SheetSync } from "../sync/sheetSync";
import { freshDb } from "../test/cache-fixtures";
import { ToastHost, ToastProvider } from "../ui/Toast";
// Types only, so this file still loads while ./captureSource does not exist:
// the one test that needs the real module imports it itself, below.
import type { CaptureSource, CaptureSources } from "./captureSource";
import { EventSheet, SAVE_FAILED, type SheetRequest } from "./EventSheet";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-012 Contract, Block 5 (AC-1 to AC-7 at the sheet). The sheet alone
// over a hand-built KindsSnapshot and vi.fn actions resolving
// { status: "ok", row }. A host keeps the request in state: an "Open" button
// sets it with itself as the opener (so the click focuses the opener, as a
// cell or a chip would be), and onClose clears it - the parent's half of the
// contract. MECHANICAL: names, roles and copy are pinned exactly (voice.md,
// accessibility.md "Roles and names"). Every instant uses the local-time
// constructor; "today" is Wed 14 Oct 2026 and nothing here reads the clock.
// Native date and time inputs are set with fireEvent.change (one change event
// with the final value - measured in RED; see EventForm.test.tsx).

const STAMP = "2026-10-16T08:00:00.000001+00:00";
const UPDATED_AT = "2026-10-16T09:15:02.123456+00:00";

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
const TRAVEL = kind(3, "Travel");
const GARDENING = kind(4, "Gardening", { deletedAt: STAMP });
const UNKNOWN_KIND = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function snapshot(live: Kind[], others: Kind[] = []): KindsSnapshot {
  const index = new Map([...live, ...others].map((k) => [k.id, k]));
  return { status: "ready", kinds: live, byId: (id) => index.get(id) };
}

const KINDS = snapshot([GYM, MOVIES, TRAVEL], [GARDENING]);

/** Local time on a day of October 2026. */
const oct = (date: number, hour = 0, minute = 0) =>
  new Date(2026, 9, date, hour, minute);

function event(extra: Partial<Event> = {}): Event {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    title: "Dentist",
    kindId: GYM.id,
    startsAt: oct(14, 9, 0),
    endsAt: oct(14, 10, 30),
    allDay: false,
    location: "Clinic",
    notes: "Bring the card",
    recurrence: null,
    origin: "manual",
    captureJobId: null,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: UPDATED_AT,
    ...extra,
  };
}

const DENTIST = event();
const TRIP = event({
  id: "10000000-0000-4000-8000-000000000002",
  title: "Trip",
  allDay: true,
  startsAt: oct(12),
  endsAt: oct(15),
  location: null,
  notes: null,
});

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
        id: "10000000-0000-4000-8000-000000000099",
        deletedAt: null,
        createdAt: STAMP,
        updatedAt: STAMP,
      },
    })),
    updateEvent: vi.fn<EventActions["updateEvent"]>(async (id, patch) => ({
      status: "ok",
      row: { ...DENTIST, id, ...patch },
    })),
    // CAL-013: EventActions gained these two; the sheet never calls them.
    removeEvent: vi.fn<EventActions["removeEvent"]>(async (e) => ({
      status: "ok",
      row: { ...e, deletedAt: STAMP },
    })),
    restoreEvent: vi.fn<EventActions["restoreEvent"]>(async (e) => ({
      status: "ok",
      row: { ...e, deletedAt: null },
    })),
  };
}

type Make = (opener: HTMLElement) => SheetRequest;

const createAllDay =
  (day: Date): Make =>
  (opener) => ({
    mode: "create",
    start: day,
    end: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1),
    allDay: true,
    opener,
  });

const createTimed =
  (start: Date, end: Date): Make =>
  (opener) => ({ mode: "create", start, end, allDay: false, opener });

const edit =
  (e: Event): Make =>
  (opener) => ({ mode: "edit", event: e, opener });

function Host(props: {
  make: Make;
  kinds: KindsSnapshot;
  actions: FakeActions;
  onClose: () => void;
  /** CAL-045 Block 2: the sheet's door to the outbox; absent → the sheet's default. */
  sync?: SheetSync;
}): JSX.Element {
  const [request, setRequest] = useState<SheetRequest | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={(e) => setRequest(props.make(e.currentTarget))}
      >
        Open
      </button>
      <EventSheet
        request={request}
        kinds={props.kinds}
        actions={props.actions}
        sync={props.sync}
        onClose={() => {
          props.onClose();
          setRequest(null);
        }}
      />
    </>
  );
}

async function openSheet(
  make: Make,
  options: {
    kinds?: KindsSnapshot;
    actions?: FakeActions;
    sync?: SheetSync;
  } = {},
) {
  const user = userEvent.setup();
  const actions = options.actions ?? fakeActions();
  const onClose = vi.fn<() => void>();
  render(
    <MemoryRouter>
      <Host
        make={make}
        kinds={options.kinds ?? KINDS}
        actions={actions}
        onClose={onClose}
        sync={options.sync}
      />
    </MemoryRouter>,
  );
  const opener = screen.getByRole("button", { name: "Open" });
  await user.click(opener);
  return { user, actions, onClose, opener };
}

const sheet = (name: string | RegExp = /event/) =>
  screen.getByRole("dialog", { name });
const title = () => screen.getByRole("textbox", { name: "Title" });
const field = (label: string) => screen.getByLabelText(label) as HTMLElement;
const save = () => screen.getByRole("button", { name: "Save" });
const closeButton = () => screen.getByRole("button", { name: "Close" });
const cancel = () => screen.getByRole("button", { name: "Cancel" });
const allDaySwitch = () => screen.getByRole("switch", { name: "All day" });
const setField = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });

/** CAL-121: run `fn` with the process in zone `tz`, asserting the switch took
 *  effect; restore the zone NAME in force before (never delete TZ - see
 *  ConfirmPage.test.tsx's inZone). For the cases that save an event, whose
 *  stored instants and zones depend on the device zone. */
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

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("no request, no sheet (Block 5)", () => {
  it("renders nothing while the request is null", () => {
    render(
      <MemoryRouter>
        <EventSheet
          request={null}
          kinds={KINDS}
          actions={fakeActions()}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[data-sheet]")).toBeNull();
  });
});

describe("a new event (AC-1, Block 5)", () => {
  it('opens as role="dialog" named "New event": a div, aria-modal="false", data-sheet, labelled by its <h2>', async () => {
    await openSheet(createAllDay(oct(15)));
    const dialog = sheet("New event");
    expect(dialog.tagName).toBe("DIV");
    expect(dialog).toHaveAttribute("aria-modal", "false");
    expect(dialog).toHaveAttribute("data-sheet");
    const heading = within(dialog).getByRole("heading", { level: 2 });
    expect(heading).toHaveTextContent("New event");
    expect(dialog).toHaveAttribute("aria-labelledby", heading.id);
  });

  it("focuses the Title input", async () => {
    await openSheet(createAllDay(oct(15)));
    await waitFor(() => expect(title()).toHaveFocus());
    expect(title()).toHaveValue("");
  });

  it("from a month cell: all day on that day - Start date = End date = 2026-10-15, no time inputs", async () => {
    await openSheet(createAllDay(oct(15)));
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "true");
    expect(field("Start date")).toHaveValue("2026-10-15");
    expect(field("End date")).toHaveValue("2026-10-15");
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByLabelText("End time")).toBeNull();
  });

  it("from a slot: a 1-hour timed event, 15 Oct 14:00 - 15:00", async () => {
    await openSheet(createTimed(oct(15, 14), oct(15, 15)));
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "false");
    expect(field("Start date")).toHaveValue("2026-10-15");
    expect(field("Start time")).toHaveValue("14:00");
    expect(field("End date")).toHaveValue("2026-10-15");
    expect(field("End time")).toHaveValue("15:00");
  });

  it("the header: Close before the heading, no capture line, no Delete (PO decision 1)", async () => {
    await openSheet(createAllDay(oct(15)));
    const dialog = sheet("New event");
    const close = within(dialog).getByRole("button", { name: "Close" });
    expect(close).toHaveAttribute("type", "button");
    const heading = within(dialog).getByRole("heading", { level: 2 });
    expect(
      close.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(dialog).queryByText(/^Captured from text/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  it("Save is a submit button of a <form> in the sheet, enabled with an empty title (PO decision 5); Cancel a plain button", async () => {
    await openSheet(createAllDay(oct(15)));
    expect(title()).toHaveValue("");
    expect(save()).toHaveAttribute("type", "submit");
    expect(save()).toBeEnabled();
    expect(save().closest("form")).not.toBeNull();
    expect(save().closest("form")?.contains(title())).toBe(true);
    expect(cancel()).toHaveAttribute("type", "button");
  });
});

describe("the kind a new event starts with (AC-4, Block 5)", () => {
  it("the last kind used on this device, when live", async () => {
    localStorage.setItem("cc.lastKind", MOVIES.id);
    await openSheet(createAllDay(oct(15)));
    expect(
      screen.getByRole("button", { name: "Kind, Movies" }),
    ).toBeInTheDocument();
  });

  it("with no last kind, the first live kind", async () => {
    await openSheet(createAllDay(oct(15)));
    expect(
      screen.getByRole("button", { name: "Kind, Gym" }),
    ).toBeInTheDocument();
  });

  it("with a last kind since deleted, the first live kind", async () => {
    localStorage.setItem("cc.lastKind", GARDENING.id);
    await openSheet(createAllDay(oct(15)));
    expect(
      screen.getByRole("button", { name: "Kind, Gym" }),
    ).toBeInTheDocument();
  });
});

describe("saving refuses an incomplete form (AC-2, Block 5)", () => {
  it('Save with an empty title: "Give the event a title." on Title, aria-invalid, focus on Title, nothing saved', async () => {
    const { user, actions, onClose } = await openSheet(createAllDay(oct(15)));
    await user.click(save());
    const message = screen.getByText("Give the event a title.");
    expect(title()).toHaveAttribute("aria-invalid", "true");
    expect(title()).toHaveAttribute("aria-describedby", message.id);
    await waitFor(() => expect(title()).toHaveFocus());
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet("New event")).toBeInTheDocument();
  });

  it("a title of spaces only is refused the same way", async () => {
    const { user, actions } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "   ");
    await user.click(save());
    expect(screen.getByText("Give the event a title.")).toBeInTheDocument();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it('timed, End equal to Start: "End must be after start." on End, aria-invalid, focus on End date, nothing saved', async () => {
    const { user, actions } = await openSheet(
      createTimed(oct(15, 14), oct(15, 15)),
    );
    await user.type(title(), "Swim");
    setField("End time", "14:00");
    await user.click(save());
    expect(screen.getByText("End must be after start.")).toBeInTheDocument();
    expect(field("End date")).toHaveAttribute("aria-invalid", "true");
    expect(field("End date")).toHaveAccessibleDescription(
      "End must be after start.",
    );
    await waitFor(() => expect(field("End date")).toHaveFocus());
    expect(title()).not.toHaveAttribute("aria-invalid");
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("all-day, End date before Start date: the end error, nothing saved", async () => {
    const { user, actions } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Trip");
    setField("End date", "2026-10-14");
    await user.click(save());
    expect(screen.getByText("End must be after start.")).toBeInTheDocument();
    await waitFor(() => expect(field("End date")).toHaveFocus());
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("both at once: both messages, and focus goes to Title", async () => {
    const { user, actions } = await openSheet(
      createTimed(oct(15, 14), oct(15, 15)),
    );
    setField("End time", "13:00");
    await user.click(save());
    expect(screen.getByText("Give the event a title.")).toBeInTheDocument();
    expect(screen.getByText("End must be after start.")).toBeInTheDocument();
    await waitFor(() => expect(title()).toHaveFocus());
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("an edit with its title cleared is refused too: updateEvent not called", async () => {
    const { user, actions } = await openSheet(edit(DENTIST));
    await user.clear(title());
    await user.click(save());
    expect(screen.getByText("Give the event a title.")).toBeInTheDocument();
    expect(actions.updateEvent).not.toHaveBeenCalled();
  });
});

describe("the dates through the sheet (AC-3, Block 5)", () => {
  it("Start time 14:00 -> 16:30 on a 14:00 - 15:00 slot event: End time 17:30", async () => {
    await openSheet(createTimed(oct(15, 14), oct(15, 15)));
    setField("Start time", "16:30");
    expect(field("End time")).toHaveValue("17:30");
    expect(field("End date")).toHaveValue("2026-10-15");
  });

  it("All day on hides the time inputs and keeps the dates", async () => {
    const { user } = await openSheet(createTimed(oct(15, 14), oct(15, 15)));
    await user.click(allDaySwitch());
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByLabelText("End time")).toBeNull();
    expect(field("Start date")).toHaveValue("2026-10-15");
    expect(field("End date")).toHaveValue("2026-10-15");
  });

  it("an all-day 12 - 15 Oct (exclusive) event shows End date 2026-10-14", async () => {
    await openSheet(edit(TRIP));
    expect(field("Start date")).toHaveValue("2026-10-12");
    expect(field("End date")).toHaveValue("2026-10-14");
  });

  // Rewritten in CAL-121's RED (Block 4): saved by its dates, at UTC
  // midnights, on a device west of UTC where a local midnight is not one.
  it("an all-day event made 12 - 14 Oct in the form on a device in Los Angeles is saved [12 Oct 00:00Z, 15 Oct 00:00Z) with its two dates", async () => {
    await zoned("America/Los_Angeles", async () => {
      const { user, actions } = await openSheet(createAllDay(oct(12)));
      await user.type(title(), "Trip");
      setField("End date", "2026-10-14");
      await user.click(save());
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      const input = actions.createEvent.mock.calls[0]?.[0];
      expect([
        input?.allDay,
        input?.startsAt,
        input?.endsAt,
        input?.startDate,
        input?.endDate,
      ]).toStrictEqual([
        true,
        new Date("2026-10-12T00:00:00.000Z"),
        new Date("2026-10-15T00:00:00.000Z"),
        "2026-10-12",
        "2026-10-14",
      ]);
    });
  });
});

describe("a cleared start date through the sheet (CAL-043 AC-6)", () => {
  // A date input reports "" while cleared; the form passes it straight to
  // moveStart. MECHANICAL: nothing is thrown or logged, the end keeps its
  // values, and Save shows voice.md's end error instead of sending a request.
  // The shipped code already does this, so the case passed on arrival and is
  // earned by the H13 mutate.sh run in the story's Deferred verifications.
  it("clearing Start date on a timed event: no error logged, End date and End time kept, Save shows the end error and sends nothing", async () => {
    const { user, actions } = await openSheet(edit(DENTIST));
    const errors = vi.spyOn(console, "error");
    setField("Start date", "");
    expect(field("Start date")).toHaveValue("");
    expect(field("End date")).toHaveValue("2026-10-14");
    expect(field("End time")).toHaveValue("10:30");
    const logged = errors.mock.calls.filter((args) =>
      args.some((arg) => arg instanceof Error),
    );
    expect(logged).toStrictEqual([]);
    await user.click(save());
    expect(screen.getByText("End must be after start.")).toBeInTheDocument();
    expect(actions.updateEvent).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("a cleared start date on an all-day event through the sheet (CAL-100 AC-3, AC-4)", () => {
  // MECHANICAL (CAL-100 Contract, Block 4). The all-day twin of CAL-043 AC-6
  // above. A cleared Start date is "", which names no day: Save shows
  // voice.md's end error on the End date input and sends nothing. The error
  // spy is read AFTER Save, so it covers the click as well as the change.
  it("clearing Start date on an existing all-day event: Save shows the end error on End date, sends no update and logs no error (AC-3)", async () => {
    const { user, actions } = await openSheet(edit(TRIP));
    const errors = vi.spyOn(console, "error");
    setField("Start date", "");
    expect(field("Start date")).toHaveValue("");
    expect(field("End date")).toHaveValue("2026-10-14");
    await user.click(save());
    expect(screen.getByText("End must be after start.")).toBeInTheDocument();
    expect(field("End date")).toHaveAttribute("aria-invalid", "true");
    expect(actions.updateEvent).not.toHaveBeenCalled();
    const logged = errors.mock.calls.filter((args) =>
      args.some((arg) => arg instanceof Error),
    );
    expect(logged).toStrictEqual([]);
    errors.mockRestore();
  });

  it("clearing Start date on a new titled all-day event: Save shows the end error and creates nothing (AC-4)", async () => {
    const { user, actions } = await openSheet(createAllDay(oct(12)));
    // The title first, so an empty title is not what stops the Save.
    await user.type(title(), "Trip");
    setField("Start date", "");
    await user.click(save());
    expect(screen.getByText("End must be after start.")).toBeInTheDocument();
    expect(screen.queryByText("Give the event a title.")).toBeNull();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });
});

describe("saving a new event (AC-4, Block 5)", () => {
  // Rewritten in CAL-121's RED (Block 4): a new event carries the device's
  // zone on both sides; a timed one has no date key.
  it("calls createEvent once with every field, origin manual, blank notes null, both zones the device's (Chicago)", async () => {
    await zoned("America/Chicago", async () => {
      const { user, actions } = await openSheet(
        createTimed(oct(15, 14), oct(15, 15)),
      );
      await user.type(title(), "Swim");
      await user.type(
        screen.getByRole("textbox", { name: "Location" }),
        "Pool",
      );
      await user.click(save());
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
        title: "Swim",
        kindId: GYM.id,
        startsAt: new Date("2026-10-15T19:00:00.000Z"),
        endsAt: new Date("2026-10-15T20:00:00.000Z"),
        allDay: false,
        location: "Pool",
        notes: null,
        origin: "manual",
        recurrence: null,
        captureJobId: null,
        startTz: "America/Chicago",
        endTz: "America/Chicago",
      });
      expect(actions.updateEvent).not.toHaveBeenCalled();
    });
  });

  // Rewritten in CAL-121's RED (Block 4): UTC midnights, the dates, the zones.
  it("an all-day new event on a device in Tokyo: location and notes both blank -> null, 15 Oct 00:00Z to 16 Oct 00:00Z, dated 15 Oct", async () => {
    await zoned("Asia/Tokyo", async () => {
      const { user, actions } = await openSheet(createAllDay(oct(15)));
      await user.type(title(), "Hotel");
      await user.click(save());
      expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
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
        startTz: "Asia/Tokyo",
        endTz: "Asia/Tokyo",
      });
    });
  });

  it('closes the sheet, and remembers the kind under "cc.lastKind"', async () => {
    const { user, onClose } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Swim");
    await user.click(screen.getByRole("button", { name: "Kind, Gym" }));
    await user.click(screen.getByRole("option", { name: "Travel" }));
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem("cc.lastKind")).toBe(TRAVEL.id);
  });

  it("the picked kind is the one sent", async () => {
    const { user, actions } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Film");
    await user.click(screen.getByRole("button", { name: "Kind, Gym" }));
    await user.click(screen.getByRole("option", { name: "Movies" }));
    await user.click(save());
    expect(actions.createEvent.mock.calls[0]?.[0]?.kindId).toBe(MOVIES.id);
  });

  it("Enter in Title submits the form", async () => {
    const { user, actions } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Swim{Enter}");
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
  });

  it("focus returns to the opener once saved", async () => {
    const { user, opener } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Swim");
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe("a write that is refused (Block 5, PO decision 6)", () => {
  const REFUSALS: Array<[string, Result<Event>]> = [
    ["offline", { status: "offline" }],
    ["an error", { status: "error", code: "23503", message: "foreign key" }],
    ["a conflict", { status: "conflict" }],
  ];

  it.each(REFUSALS)(
    'create on %s: the sheet stays open with the alert "Couldn\'t save. Try again."',
    async (_label, result) => {
      const actions = fakeActions();
      actions.createEvent.mockResolvedValue(result);
      const { user, onClose } = await openSheet(createAllDay(oct(15)), {
        actions,
      });
      expect(screen.queryByRole("alert")).toBeNull();
      await user.type(title(), "Swim");
      await user.click(save());
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/^Couldn't save\. Try again\.$/);
      expect(sheet("New event")).toBeInTheDocument();
      expect(title()).toHaveValue("Swim");
      expect(onClose).not.toHaveBeenCalled();
      expect(localStorage.getItem("cc.lastKind")).toBeNull();
    },
  );

  it("an edit refused offline: the alert, the sheet open, onClose not called", async () => {
    const actions = fakeActions();
    actions.updateEvent.mockResolvedValue({ status: "offline" });
    const { user, onClose } = await openSheet(edit(DENTIST), { actions });
    await user.type(title(), "!");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save. Try again.",
    );
    expect(sheet("Edit event: Dentist")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  // CAL-089 AC-1: the guard (EventSheet.tsx `saving`) is cleared after a
  // refused write, so Save works again. AC-2: it is set while a write is in
  // flight, so a second press does not write twice.
  it("CAL-089 AC-1: an edit refused offline can be saved again: the second Save writes the same patch and closes", async () => {
    const actions = fakeActions();
    actions.updateEvent.mockResolvedValueOnce({ status: "offline" });
    const { user, onClose } = await openSheet(edit(DENTIST), { actions });
    await user.type(title(), "!");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(SAVE_FAILED);
    expect(onClose).not.toHaveBeenCalled();
    await user.click(save());
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(2));
    expect(actions.updateEvent.mock.calls[1]).toStrictEqual(
      actions.updateEvent.mock.calls[0],
    );
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      DENTIST.id,
      { title: "Dentist!" },
      UPDATED_AT,
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("CAL-089 AC-2: a second Save while a new event's write is in flight does not create it twice, and the sheet closes once it lands", async () => {
    const actions = fakeActions();
    let resolve!: (r: Result<Event>) => void;
    actions.createEvent.mockImplementationOnce(
      () =>
        new Promise<Result<Event>>((r) => {
          resolve = r;
        }),
    );
    const { user, onClose } = await openSheet(createAllDay(oct(15)), {
      actions,
    });
    await user.type(title(), "Swim");
    await user.click(save());
    await waitFor(() => expect(actions.createEvent).toHaveBeenCalledTimes(1));
    await user.click(save());
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    const input = actions.createEvent.mock.calls[0]?.[0];
    if (input === undefined) throw new Error("createEvent was not called");
    await act(async () => {
      resolve({
        status: "ok",
        row: {
          ...input,
          id: "10000000-0000-4000-8000-000000000099",
          deletedAt: null,
          createdAt: STAMP,
          updatedAt: STAMP,
        },
      });
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
  });
});

describe("an existing event (AC-5, Block 5)", () => {
  it('opens named "Edit event: Dentist", with focus on Close', async () => {
    await openSheet(edit(DENTIST));
    const dialog = sheet("Edit event: Dentist");
    expect(within(dialog).getByRole("heading", { level: 2 })).toHaveTextContent(
      "Edit event: Dentist",
    );
    await waitFor(() => expect(closeButton()).toHaveFocus());
  });

  it("every field is filled from the event", async () => {
    await openSheet(edit(DENTIST));
    expect(title()).toHaveValue("Dentist");
    expect(
      screen.getByRole("button", { name: "Kind, Gym" }),
    ).toBeInTheDocument();
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "false");
    expect(field("Start date")).toHaveValue("2026-10-14");
    expect(field("Start time")).toHaveValue("09:00");
    expect(field("End date")).toHaveValue("2026-10-14");
    expect(field("End time")).toHaveValue("10:30");
    expect(screen.getByRole("textbox", { name: "Location" })).toHaveValue(
      "Clinic",
    );
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue(
      "Bring the card",
    );
  });

  // Deferred verification 1's target at the sheet: with patchOf returning
  // every field, this must fail.
  it("changing only the title calls updateEvent(id, { title }, updatedAt) - exactly that patch", async () => {
    const { user, actions } = await openSheet(edit(DENTIST));
    await user.clear(title());
    await user.type(title(), "Dentist at noon");
    await user.click(save());
    expect(actions.updateEvent).toHaveBeenCalledTimes(1);
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      DENTIST.id,
      { title: "Dentist at noon" },
      UPDATED_AT,
    ]);
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("changing the location and the start sends those, with the end the start dragged", async () => {
    const { user, actions } = await openSheet(edit(DENTIST));
    setField("Start time", "11:00");
    await user.clear(screen.getByRole("textbox", { name: "Location" }));
    await user.click(save());
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      DENTIST.id,
      { startsAt: oct(14, 11, 0), endsAt: oct(14, 12, 30), location: null },
      UPDATED_AT,
    ]);
  });

  it("saving closes the sheet and remembers the event's kind", async () => {
    const { user, onClose } = await openSheet(edit(DENTIST));
    await user.type(title(), "!");
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem("cc.lastKind")).toBe(GYM.id);
  });

  it("Save with no change closes the sheet without a request", async () => {
    const { user, actions, onClose } = await openSheet(edit(DENTIST));
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it('a captured event shows "Captured from text, 12 Oct" (its createdAt) in the header, and is as editable', async () => {
    const captured = event({
      title: "Flight to Tokyo",
      origin: "capture",
      captureJobId: "c0ffee00-1234-4567-89ab-cdef01234567",
      createdAt: "2026-10-12T12:00:00.000001+00:00",
    });
    const { user, actions } = await openSheet(edit(captured));
    const dialog = sheet("Edit event: Flight to Tokyo");
    expect(
      within(dialog).getByText("Captured from text, 12 Oct"),
    ).toBeInTheDocument();
    await user.clear(title());
    await user.type(title(), "Flight to Osaka");
    await user.click(save());
    expect(actions.updateEvent.mock.calls[0]?.[1]).toStrictEqual({
      title: "Flight to Osaka",
    });
  });

  it("a manual event shows no capture line", async () => {
    await openSheet(edit(DENTIST));
    expect(screen.queryByText(/^Captured from text/)).toBeNull();
  });
});

describe("closing (AC-6, Block 5, voice.md Discard changes)", () => {
  it.each([
    ["Close", () => closeButton()],
    ["Cancel", () => cancel()],
  ])(
    "clean, %s closes at once: no Discard dialog, onClose once",
    async (_name, button) => {
      const { user, onClose } = await openSheet(edit(DENTIST));
      await user.click(button());
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("clean, Escape inside the sheet closes at once", async () => {
    const { user, onClose } = await openSheet(edit(DENTIST));
    await waitFor(() => expect(closeButton()).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a title changed and changed back is clean: Close closes at once", async () => {
    const { user, onClose } = await openSheet(edit(DENTIST));
    await user.type(title(), "x");
    await user.type(title(), "{Backspace}");
    await user.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", { name: "Discard changes?" }),
    ).toBeNull();
  });

  it.each([
    [
      "Close",
      (u: ReturnType<typeof userEvent.setup>) => u.click(closeButton()),
    ],
    ["Cancel", (u: ReturnType<typeof userEvent.setup>) => u.click(cancel())],
    [
      "Escape",
      async (u: ReturnType<typeof userEvent.setup>) => {
        title().focus();
        await u.keyboard("{Escape}");
      },
    ],
  ])(
    'dirty, %s asks "Discard changes?" - "You\'ve edited this event." - Keep editing / Discard',
    async (_name, press) => {
      const { user, onClose } = await openSheet(edit(DENTIST));
      await user.type(title(), "!");
      await press(user);
      const confirm = await screen.findByRole("dialog", {
        name: "Discard changes?",
      });
      expect(
        within(confirm).getByText("You've edited this event."),
      ).toBeInTheDocument();
      expect(
        within(confirm).getByRole("button", { name: "Keep editing" }),
      ).toBeInTheDocument();
      expect(
        within(confirm).getByRole("button", { name: "Discard" }),
      ).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it("Keep editing closes the question only: the sheet and the edit stay", async () => {
    const { user, onClose } = await openSheet(edit(DENTIST));
    await user.type(title(), "!");
    await user.click(closeButton());
    const confirm = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Keep editing" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Discard changes?" }),
    ).toBeNull();
    expect(sheet("Edit event: Dentist")).toBeInTheDocument();
    expect(title()).toHaveValue("Dentist!");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Discard closes the sheet: onClose once, nothing saved", async () => {
    const { user, onClose, actions } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Swim");
    await user.click(cancel());
    const confirm = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("focus returns to the opener after a clean close", async () => {
    const { user, opener } = await openSheet(edit(DENTIST));
    await waitFor(() => expect(closeButton()).toHaveFocus());
    await user.click(closeButton());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("focus returns to the opener after Discard", async () => {
    const { user, opener } = await openSheet(createAllDay(oct(15)));
    await user.type(title(), "Swim");
    await user.click(closeButton());
    const confirm = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("an opener no longer in the document is not focused, and closing does not throw", async () => {
    const detached = document.createElement("button");
    const { user, onClose } = await openSheet((_opener) => ({
      mode: "edit",
      event: DENTIST,
      opener: detached,
    }));
    await user.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the heading keeps the saved title while the Title field is edited", async () => {
    const { user } = await openSheet(edit(DENTIST));
    await user.type(title(), " at noon");
    expect(sheet("Edit event: Dentist")).toBeInTheDocument();
  });
});

describe("an event whose kind is gone (AC-7, Block 5)", () => {
  const WEEDING = event({
    id: "10000000-0000-4000-8000-000000000003",
    title: "Weeding",
    kindId: GARDENING.id,
  });

  it('a soft-deleted kind: the kind field reads "Kind, Kind removed"', async () => {
    await openSheet(edit(WEEDING));
    expect(
      screen.getByRole("button", { name: "Kind, Kind removed" }),
    ).toBeInTheDocument();
  });

  it("a kind id the store does not know reads the same", async () => {
    await openSheet(edit(event({ kindId: UNKNOWN_KIND })));
    expect(
      screen.getByRole("button", { name: "Kind, Kind removed" }),
    ).toBeInTheDocument();
  });

  it("the removed kind is not offered in the list", async () => {
    const { user } = await openSheet(edit(WEEDING));
    await user.click(
      screen.getByRole("button", { name: "Kind, Kind removed" }),
    );
    expect(screen.queryByRole("option", { name: "Gardening" })).toBeNull();
    expect(
      within(screen.getByRole("listbox")).getAllByRole("option"),
    ).toHaveLength(3);
  });

  it("saving a title change sends a patch without kindId", async () => {
    const { user, actions } = await openSheet(edit(WEEDING));
    await user.type(title(), " beds");
    await user.click(save());
    expect(actions.updateEvent).toHaveBeenCalledTimes(1);
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      WEEDING.id,
      { title: "Weeding beds" },
      UPDATED_AT,
    ]);
    expect(localStorage.getItem("cc.lastKind")).not.toBe(GARDENING.id);
  });

  it("picking a live kind sends kindId", async () => {
    const { user, actions } = await openSheet(edit(WEEDING));
    await user.click(
      screen.getByRole("button", { name: "Kind, Kind removed" }),
    );
    await user.click(screen.getByRole("option", { name: "Gym" }));
    await user.click(save());
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      WEEDING.id,
      { kindId: GYM.id },
      UPDATED_AT,
    ]);
  });
});

// CAL-013 Contract, Block 7 (AC-4 at the sheet; accessibility.md icon-only
// buttons "Delete Flight to Tokyo"). In edit mode, and only when onDelete is
// given, the header carries after the heading a <button type="button">
// named "Delete " + the SAVED title. Pressing it asks nothing even when the
// form is dirty, and calls onDelete(the event) then onClose(). The sheet
// does not write: the page's onDelete does (actions.removeEvent).
describe("the Delete button (CAL-013 AC-4, Block 7)", () => {
  function DeletingHost(props: {
    make: Make;
    actions: FakeActions;
    onDelete?: (event: Event) => void;
    onClose: () => void;
  }): JSX.Element {
    const [request, setRequest] = useState<SheetRequest | null>(null);
    return (
      <>
        <button
          type="button"
          onClick={(e) => setRequest(props.make(e.currentTarget))}
        >
          Open
        </button>
        <EventSheet
          request={request}
          kinds={KINDS}
          actions={props.actions}
          {...(props.onDelete === undefined
            ? {}
            : { onDelete: props.onDelete })}
          onClose={() => {
            props.onClose();
            setRequest(null);
          }}
        />
      </>
    );
  }

  async function openDeleting(make: Make, withDelete = true) {
    const user = userEvent.setup();
    const actions = fakeActions();
    const log: string[] = [];
    const onDelete = vi.fn((e: Event) => {
      log.push(`delete ${e.id}`);
    });
    const onClose = vi.fn(() => {
      log.push("close");
    });
    render(
      <MemoryRouter>
        <DeletingHost
          make={make}
          actions={actions}
          {...(withDelete ? { onDelete } : {})}
          onClose={onClose}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    return { user, actions, log, onDelete, onClose };
  }

  const deleteButton = (name = "Delete Dentist") =>
    screen.getByRole("button", { name });

  it('editing "Dentist" with onDelete: a type="button" named "Delete Dentist" in the header, after the heading', async () => {
    await openDeleting(edit(DENTIST));
    const dialog = sheet("Edit event: Dentist");
    const button = within(dialog).getByRole("button", {
      name: "Delete Dentist",
    });
    expect(button).toHaveAttribute("type", "button");
    expect(button.closest("header")).not.toBeNull();
    const heading = within(dialog).getByRole("heading", { level: 2 });
    expect(
      heading.compareDocumentPosition(button) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(button.closest("form")).toBeNull();
  });

  it("its name keeps the saved title while the Title field is edited", async () => {
    const { user } = await openDeleting(edit(DENTIST));
    await user.type(title(), " at noon");
    expect(title()).toHaveValue("Dentist at noon");
    expect(deleteButton("Delete Dentist")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete Dentist at noon" }),
    ).toBeNull();
  });

  it("pressing it calls onDelete(the event), then onClose - once each - and writes nothing itself", async () => {
    const { user, actions, log, onDelete } = await openDeleting(edit(DENTIST));
    await user.click(deleteButton());
    expect(log).toStrictEqual([`delete ${DENTIST.id}`, "close"]);
    expect(onDelete).toHaveBeenCalledWith(DENTIST);
    expect(actions.removeEvent).not.toHaveBeenCalled();
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it('a dirty sheet deletes without asking "Discard changes?"', async () => {
    const { user, log } = await openDeleting(edit(DENTIST));
    await user.type(title(), " at noon");
    await user.click(deleteButton());
    expect(
      screen.queryByRole("dialog", { name: "Discard changes?" }),
    ).toBeNull();
    expect(log).toStrictEqual([`delete ${DENTIST.id}`, "close"]);
  });

  it('an all-day event gets its own name: "Delete Trip"', async () => {
    await openDeleting(edit(TRIP));
    expect(deleteButton("Delete Trip")).toBeInTheDocument();
  });

  it("a new event has no Delete button even with onDelete; an existing one then does", async () => {
    await openDeleting(createAllDay(oct(15)));
    sheet("New event");
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
    cleanup();
    await openDeleting(edit(DENTIST));
    expect(deleteButton()).toBeInTheDocument();
  });

  it("without onDelete an existing event has no Delete button; with it, it does", async () => {
    await openDeleting(edit(DENTIST), false);
    sheet("Edit event: Dentist");
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
    cleanup();
    await openDeleting(edit(DENTIST));
    expect(deleteButton()).toBeInTheDocument();
  });

  // CAL-025 Contract, Block 4, replacing CAL-024 Block 11's guard: an
  // occurrence's sheet has its Delete button like any event's, and pressing
  // it calls onDelete(the occurrence) then onClose - the page decides the
  // scope (Block 6). The sheet writes nothing and asks nothing itself.
  describe("an occurrence's sheet has Delete (CAL-025 Block 4)", () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const SERIES = event({
      recurrence: { freq: "weekly", until: null, tz },
    });
    const OCCURRENCE: Event = {
      ...SERIES,
      startsAt: new Date(2026, 10, 18, 9, 0),
      endsAt: new Date(2026, 10, 18, 10, 30),
      occurrenceDate: "2026-11-18",
    };

    it('an occurrence with onDelete has "Delete Dentist" in the header, after the heading', async () => {
      await openDeleting(edit(OCCURRENCE));
      const dialog = sheet("Edit event: Dentist");
      const button = within(dialog).getByRole("button", {
        name: "Delete Dentist",
      });
      expect(button).toHaveAttribute("type", "button");
      expect(button.closest("header")).not.toBeNull();
    });

    it("pressing it calls onDelete(the occurrence, occurrenceDate and all), then onClose, writes nothing and opens no dialog of its own", async () => {
      const { user, actions, log, onDelete } = await openDeleting(
        edit(OCCURRENCE),
      );
      await user.click(deleteButton("Delete Dentist"));
      expect(log).toStrictEqual([`delete ${OCCURRENCE.id}`, "close"]);
      expect(onDelete).toHaveBeenCalledWith(OCCURRENCE);
      expect(onDelete.mock.calls[0]?.[0]?.occurrenceDate).toBe("2026-11-18");
      expect(actions.removeEvent).not.toHaveBeenCalled();
      expect(actions.updateEvent).not.toHaveBeenCalled();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("the series row itself (recurrence set, no occurrenceDate) keeps its Delete button", async () => {
      await openDeleting(edit(SERIES));
      expect(deleteButton("Delete Dentist")).toBeInTheDocument();
    });
  });
});

// CAL-024 Contract, Blocks 1, 2 and 7 as amended by RED (AC-2): the sheet
// saves the recurrence the form holds, and refuses a series that ends before
// it starts - the message on Repeat until, focus there, nothing written. The
// device zone is read from Intl, never written as a literal.

describe("repeating events through the sheet (CAL-024 AC-2)", () => {
  const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const repeatSelect = () => screen.getByRole("combobox", { name: "Repeat" });

  // Rewritten in CAL-121's RED (Block 4): the zones are the device's, and
  // recurrence.tz equals startTz.
  it("Weekly, Ends on 30 November 2026, on a device in Tokyo: createEvent stores recurrence { weekly, 2026-11-30, Asia/Tokyo }, and both zones Asia/Tokyo", async () => {
    await zoned("Asia/Tokyo", async () => {
      const { user, actions } = await openSheet(
        createTimed(oct(14, 9), oct(14, 10)),
      );
      await user.type(title(), "Spin");
      await user.selectOptions(repeatSelect(), "weekly");
      expect(repeatSelect()).toHaveAccessibleDescription("Every Wednesday");
      await user.click(screen.getByRole("radio", { name: "On date" }));
      setField("Repeat until", "2026-11-30");
      await user.click(save());
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
        title: "Spin",
        kindId: GYM.id,
        startsAt: new Date("2026-10-14T00:00:00.000Z"),
        endsAt: new Date("2026-10-14T01:00:00.000Z"),
        allDay: false,
        location: null,
        notes: null,
        origin: "manual",
        recurrence: { freq: "weekly", until: "2026-11-30", tz: "Asia/Tokyo" },
        captureJobId: null,
        startTz: "Asia/Tokyo",
        endTz: "Asia/Tokyo",
      });
    });
  });

  it('"Does not repeat" saves recurrence null', async () => {
    const { user, actions } = await openSheet(
      createTimed(oct(14, 9), oct(14, 10)),
    );
    await user.type(title(), "Spin");
    expect(repeatSelect()).toHaveValue("none");
    await user.click(save());
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    expect(actions.createEvent.mock.calls[0]?.[0]?.recurrence).toBeNull();
  });

  it('Ends on a date before the start: "The series must end after it starts." on Repeat until, aria-invalid, focus there, nothing saved', async () => {
    const { user, actions, onClose } = await openSheet(
      createTimed(oct(15, 14), oct(15, 15)),
    );
    await user.type(title(), "Spin");
    await user.selectOptions(repeatSelect(), "weekly");
    await user.click(screen.getByRole("radio", { name: "On date" }));
    setField("Repeat until", "2026-10-14");
    await user.click(save());
    expect(
      screen.getByText("The series must end after it starts."),
    ).toBeInTheDocument();
    expect(field("Repeat until")).toHaveAttribute("aria-invalid", "true");
    expect(field("Repeat until")).toHaveAccessibleDescription(
      "The series must end after it starts.",
    );
    await waitFor(() => expect(field("Repeat until")).toHaveFocus());
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet("New event")).toBeInTheDocument();
  });

  it("Ends On date with no date given is refused the same way", async () => {
    const { user, actions } = await openSheet(
      createTimed(oct(15, 14), oct(15, 15)),
    );
    await user.type(title(), "Spin");
    await user.selectOptions(repeatSelect(), "daily");
    await user.click(screen.getByRole("radio", { name: "On date" }));
    await user.click(save());
    expect(
      screen.getByText("The series must end after it starts."),
    ).toBeInTheDocument();
    expect(actions.createEvent).not.toHaveBeenCalled();
  });

  it("an edit that moves a series' end before its start is refused: updateEvent not called", async () => {
    const series = event({
      recurrence: { freq: "weekly", until: "2026-11-30", tz: DEVICE_TZ },
    });
    const { user, actions } = await openSheet(edit(series));
    expect(field("Repeat until")).toHaveValue("2026-11-30");
    setField("Repeat until", "2026-10-01");
    await user.click(save());
    expect(
      screen.getByText("The series must end after it starts."),
    ).toBeInTheDocument();
    expect(actions.updateEvent).not.toHaveBeenCalled();
  });

  it("an empty title and an early series end: both messages, focus on Title", async () => {
    const { user, actions } = await openSheet(
      createTimed(oct(15, 14), oct(15, 15)),
    );
    await user.selectOptions(repeatSelect(), "weekly");
    await user.click(screen.getByRole("radio", { name: "On date" }));
    setField("Repeat until", "2026-10-14");
    await user.click(save());
    expect(screen.getByText("Give the event a title.")).toBeInTheDocument();
    expect(
      screen.getByText("The series must end after it starts."),
    ).toBeInTheDocument();
    await waitFor(() => expect(title()).toHaveFocus());
    expect(actions.createEvent).not.toHaveBeenCalled();
  });
});

/**
 * CAL-025: the per-test budget of a scope-dialog flow at the sheet. Measured
 * locally in RED (Windows, full unit project under --coverage): the slowest
 * reached 2.2 s, about 1 s of it a findBy waiting out the dialog that does
 * not exist yet. The 5 s default is under 4x that; 15 s is not. No CI figure
 * exists yet.
 */
const SCOPE_FLOW_TIMEOUT_MS = 15_000;

// CAL-025 Contract, Block 4 (AC-1, AC-2, AC-4, AC-6 at the sheet; PO
// decisions 4 and 6). Saving an edit to an OCCURRENCE writes nothing until
// the edit-scope dialog - a sibling of the sheet, as "Discard changes?" is -
// says which: "This event only" is overrides.setOverride(series id, the
// occurrence's date, only the changed fields); "All events in the series" is
// actions.updateEvent(series id, the patch with startsAt/endsAt moved by the
// occurrence's delta, the SERIES row's updatedAt). A patch of `recurrence`
// alone is a series edit with no dialog. The series starts Wed 4 Nov 2026
// 09:00 - 10:30; its 18 November occurrence is what the sheet edits. The
// series row carries its own token, distinct from the occurrence's, so the
// token sent is observably the series'. MECHANICAL: every call is pinned
// exactly with toStrictEqual.

describe("saving an occurrence asks which events (CAL-025 Block 4)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const SERIES_TOKEN = "2026-11-02T09:00:00.000042+00:00";
  const HELPER =
    "Moving the whole series moves every occurrence by the same amount.";
  const nov = (date: number, hour = 0, minute = 0) =>
    new Date(2026, 10, date, hour, minute);

  const SERIES = event({
    title: "Spin",
    location: "Gym hall",
    notes: null,
    startsAt: nov(4, 9),
    endsAt: nov(4, 10, 30),
    recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
    updatedAt: SERIES_TOKEN,
  });
  const OCCURRENCE: Event = {
    ...SERIES,
    startsAt: nov(18, 9),
    endsAt: nov(18, 10, 30),
    occurrenceDate: "2026-11-18",
    // What the page's occurrence carries; the token is not the one to send.
    updatedAt: UPDATED_AT,
  };

  type FakeOverrides = {
    setOverride: Mock<OverrideActions["setOverride"]>;
    cancelOccurrence: Mock<OverrideActions["cancelOccurrence"]>;
    restoreOccurrence: Mock<OverrideActions["restoreOccurrence"]>;
  };

  const overrideRow = (fields: Partial<EventOverride> = {}): EventOverride => ({
    id: "20000000-0000-4000-8000-000000000001",
    eventId: SERIES.id,
    occurrenceDate: "2026-11-18",
    cancelled: false,
    title: null,
    kindId: null,
    startsAt: null,
    endsAt: null,
    allDay: null,
    location: null,
    notes: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

  function fakeOverrides(): FakeOverrides {
    return {
      setOverride: vi.fn<OverrideActions["setOverride"]>(
        async (_id, _date, fields) => ({
          status: "ok",
          row: overrideRow(fields as Partial<EventOverride>),
        }),
      ),
      cancelOccurrence: vi.fn<OverrideActions["cancelOccurrence"]>(
        async () => ({ status: "ok", row: overrideRow({ cancelled: true }) }),
      ),
      restoreOccurrence: vi.fn<OverrideActions["restoreOccurrence"]>(
        async (row) => ({ status: "ok", row: { ...row, cancelled: false } }),
      ),
    };
  }

  function ScopeHost(props: {
    make: Make;
    actions: FakeActions;
    overrides: FakeOverrides;
    onClose: () => void;
  }): JSX.Element {
    const [request, setRequest] = useState<SheetRequest | null>(null);
    return (
      <>
        <button
          type="button"
          onClick={(e) => setRequest(props.make(e.currentTarget))}
        >
          Open
        </button>
        <EventSheet
          request={request}
          kinds={KINDS}
          actions={props.actions}
          overrides={props.overrides}
          onClose={() => {
            props.onClose();
            setRequest(null);
          }}
        />
      </>
    );
  }

  /** The occurrence's sheet, with `series` on the request as Block 6 fills it. */
  const editOccurrence =
    (occurrence: Event = OCCURRENCE, series: Event = SERIES): Make =>
    (opener) => ({ mode: "edit", event: occurrence, series, opener });

  async function openScoped(make: Make = editOccurrence()) {
    const user = userEvent.setup();
    const actions = fakeActions();
    const overrides = fakeOverrides();
    const onClose = vi.fn<() => void>();
    render(
      <MemoryRouter>
        <ScopeHost
          make={make}
          actions={actions}
          overrides={overrides}
          onClose={onClose}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("dialog", { name: "Edit event: Spin" });
    return { user, actions, overrides, onClose };
  }

  const scopeDialog = () =>
    screen.getByRole("alertdialog", { name: "Change which events?" });
  const choose = async (
    user: ReturnType<typeof userEvent.setup>,
    scope: "This event only" | "All events in the series",
    confirm = "Save",
  ) => {
    const dialog = scopeDialog();
    await user.click(within(dialog).getByRole("radio", { name: scope }));
    await user.click(within(dialog).getByRole("button", { name: confirm }));
  };
  const noWrites = (actions: FakeActions, overrides: FakeOverrides) => {
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(actions.createEvent).not.toHaveBeenCalled();
    expect(overrides.setOverride).not.toHaveBeenCalled();
    expect(overrides.cancelOccurrence).not.toHaveBeenCalled();
  };

  it('Save on an edited occurrence writes nothing and opens the alertdialog "Change which events?" beside the sheet, "This event only" checked and focused, no helper', async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    await user.type(title(), " hard");
    await user.click(save());
    const dialog = await screen.findByRole("alertdialog", {
      name: "Change which events?",
    });
    noWrites(actions, overrides);
    expect(onClose).not.toHaveBeenCalled();
    const sheetEl = sheet("Edit event: Spin");
    expect(sheetEl.contains(dialog)).toBe(false);
    expect(dialog.contains(sheetEl)).toBe(false);
    const only = within(dialog).getByRole("radio", { name: "This event only" });
    expect(only).toBeChecked();
    await waitFor(() => expect(only).toHaveFocus());
    expect(
      within(dialog).getByRole("radio", { name: "All events in the series" }),
    ).not.toBeChecked();
    expect(screen.queryByText(HELPER)).toBeNull();
  });

  it('"This event only" on a title change: setOverride(series id, "2026-11-18", { title }) once, no series write, the sheet closes and the kind is remembered (AC-2)', async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    await user.type(title(), " hard");
    await user.click(save());
    await choose(user, "This event only");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(overrides.setOverride.mock.calls).toStrictEqual([
      [SERIES.id, "2026-11-18", { title: "Spin hard" }],
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(overrides.cancelOccurrence).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem("cc.lastKind")).toBe(GYM.id);
  });

  it('a time change shows the helper; "This event only" overrides just startsAt, endsAt and the cleared location (AC-2)', async () => {
    const { user, actions, overrides } = await openScoped();
    setField("Start time", "11:00");
    await user.clear(screen.getByRole("textbox", { name: "Location" }));
    await user.click(save());
    await screen.findByRole("alertdialog", { name: "Change which events?" });
    expect(within(scopeDialog()).getByText(HELPER)).toBeInTheDocument();
    await choose(user, "This event only");
    await waitFor(() => expect(overrides.setOverride).toHaveBeenCalledTimes(1));
    expect(overrides.setOverride.mock.calls[0]).toStrictEqual([
      SERIES.id,
      "2026-11-18",
      { startsAt: nov(18, 11), endsAt: nov(18, 12, 30), location: null },
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
  });

  it('"All events in the series" on a title change: updateEvent(series id, { title }, the SERIES token) once, no override (AC-4)', async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    await user.type(title(), " hard");
    await user.click(save());
    await choose(user, "All events in the series");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls).toStrictEqual([
      [SERIES.id, { title: "Spin hard" }, SERIES_TOKEN],
    ]);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  it('"All events" on a move of the 18th to the 20th moves the series by two days: 6 Nov 09:00 - 10:30, not 20 Nov (AC-6, PO decision 6)', async () => {
    const { user, actions, overrides } = await openScoped();
    setField("Start date", "2026-11-20");
    await user.click(save());
    await screen.findByRole("alertdialog", { name: "Change which events?" });
    expect(within(scopeDialog()).getByText(HELPER)).toBeInTheDocument();
    await choose(user, "All events in the series");
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      SERIES.id,
      { startsAt: nov(6, 9), endsAt: nov(6, 10, 30) },
      SERIES_TOKEN,
    ]);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  it('"All events" on a title and time change: the title verbatim, the times by the delta (11:00 on the 18th -> 11:00 on the 4th)', async () => {
    const { user, actions } = await openScoped();
    await user.type(title(), " hard");
    setField("Start time", "11:00");
    await user.click(save());
    await choose(user, "All events in the series");
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      SERIES.id,
      { title: "Spin hard", startsAt: nov(4, 11), endsAt: nov(4, 12, 30) },
      SERIES_TOKEN,
    ]);
  });

  it("a change to the repeat rule alone is a series edit with no dialog: updateEvent(series id, { recurrence }, the SERIES token) (PO decision 4)", async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Repeat" }),
      "daily",
    );
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(actions.updateEvent.mock.calls).toStrictEqual([
      [
        SERIES.id,
        { recurrence: { freq: "daily", until: null, tz: DEVICE_TZ } },
        SERIES_TOKEN,
      ],
    ]);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  it('a title and repeat change with "This event only": the title in the override, the repeat rule on the series (PO decision 4)', async () => {
    const { user, actions, overrides } = await openScoped();
    await user.type(title(), " hard");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Repeat" }),
      "daily",
    );
    await user.click(save());
    await choose(user, "This event only");
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(overrides.setOverride.mock.calls).toStrictEqual([
      [SERIES.id, "2026-11-18", { title: "Spin hard" }],
    ]);
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      SERIES.id,
      { recurrence: { freq: "daily", until: null, tz: DEVICE_TZ } },
      SERIES_TOKEN,
    ]);
  });

  it('a title and repeat change with "All events": one series write carrying both', async () => {
    const { user, actions, overrides } = await openScoped();
    await user.type(title(), " hard");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Repeat" }),
      "daily",
    );
    await user.click(save());
    await choose(user, "All events in the series");
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      SERIES.id,
      {
        title: "Spin hard",
        recurrence: { freq: "daily", until: null, tz: DEVICE_TZ },
      },
      SERIES_TOKEN,
    ]);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  it("Cancel on the dialog returns to the sheet with the edit intact: nothing written, the sheet open", async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    await user.type(title(), " hard");
    await user.click(save());
    await user.click(
      within(scopeDialog()).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sheet("Edit event: Spin")).toBeInTheDocument();
    expect(title()).toHaveValue("Spin hard");
    noWrites(actions, overrides);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape on the dialog cancels it and only it: nothing written, the sheet still open with the edit (AC-6)", async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    setField("Start date", "2026-11-20");
    await user.click(save());
    await screen.findByRole("alertdialog", { name: "Change which events?" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sheet("Edit event: Spin")).toBeInTheDocument();
    expect(field("Start date")).toHaveValue("2026-11-20");
    expect(
      screen.queryByRole("dialog", { name: "Discard changes?" }),
    ).toBeNull();
    noWrites(actions, overrides);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a refused override shows "Couldn\'t save. Try again." in the sheet, the dialog closed, the sheet open', async () => {
    const { user, overrides, onClose } = await openScoped();
    overrides.setOverride.mockResolvedValue({ status: "offline" });
    await user.type(title(), " hard");
    await user.click(save());
    await choose(user, "This event only");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Couldn't save\. Try again\.$/,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sheet("Edit event: Spin")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a refused series write shows the same alert with "All events"', async () => {
    const { user, actions, onClose } = await openScoped();
    actions.updateEvent.mockResolvedValue({ status: "conflict" });
    await user.type(title(), " hard");
    await user.click(save());
    await choose(user, "All events in the series");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Couldn't save\. Try again\.$/,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  // AC-1's "no dialog for a non-recurring event", at the sheet. These pass
  // today (nothing asks); they pin that the dialog is keyed on
  // occurrenceDate and on a non-empty patch, not shown for every edit.
  it("Save with no change on an occurrence closes the sheet: no dialog, no write", async () => {
    const { user, actions, overrides, onClose } = await openScoped();
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    noWrites(actions, overrides);
  });

  it("a plain event's edit saves at once: updateEvent(id, { title }, its token), no dialog, no override", async () => {
    const { user, actions, overrides } = await openScopedPlain(DENTIST);
    await user.type(title(), "!");
    await user.click(save());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(actions.updateEvent.mock.calls).toStrictEqual([
      [DENTIST.id, { title: "Dentist!" }, UPDATED_AT],
    ]);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  it("the series row itself (recurrence, no occurrenceDate) saves at once too: no dialog", async () => {
    const { user, actions, overrides } = await openScopedPlain(SERIES);
    await user.type(title(), "!");
    await user.click(save());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(actions.updateEvent.mock.calls).toStrictEqual([
      [SERIES.id, { title: "Spin!" }, SERIES_TOKEN],
    ]);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  it("a new event saves at once: createEvent, no dialog", async () => {
    const user = userEvent.setup();
    const actions = fakeActions();
    const overrides = fakeOverrides();
    render(
      <MemoryRouter>
        <ScopeHost
          make={createAllDay(oct(15))}
          actions={actions}
          overrides={overrides}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.type(title(), "Swim");
    await user.click(save());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(actions.createEvent).toHaveBeenCalledTimes(1);
    expect(overrides.setOverride).not.toHaveBeenCalled();
  });

  async function openScopedPlain(e: Event) {
    const user = userEvent.setup();
    const actions = fakeActions();
    const overrides = fakeOverrides();
    render(
      <MemoryRouter>
        <ScopeHost
          make={edit(e)}
          actions={actions}
          overrides={overrides}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    return { user, actions, overrides };
  }
});

// CAL-045 Contract, Blocks 2 and 4 (AC-1 to AC-4 at the sheet). An event whose
// cached copy says `sync: "failed"` asks the injected SheetSync for its failed
// op and shows it as a role="alert" strip at the top of the form, "{title}
// couldn't sync." (voice.md, "Sync failed (4xx)") then the stored message,
// with Retry and Discard (components.md, "Event sheet", error). The SheetSync
// is three vi.fns; nothing here touches IndexedDB. MECHANICAL: the copy is
// voice.md's, the values the fixtures'. The two text parts are matched as two
// needles inside the strip's own text, in that order, so neither can be met by
// anything else on the page.
describe("a failed sync in the sheet (CAL-045 AC-1 to AC-4)", () => {
  type FakeSync = {
    failedOp: Mock<SheetSync["failedOp"]>;
    retry: Mock<SheetSync["retry"]>;
    discard: Mock<SheetSync["discard"]>;
  };

  const THEIRS_STAMP = "2026-10-21T10:00:00.000009+00:00";
  /** The optimistic copy the cache holds: the owner's refused edit. */
  const MINE: Event = { ...DENTIST, title: "Mine", sync: "failed" };
  /** The server's copy, as discard hands it back: no sync key. */
  const THEIRS: Event = {
    ...DENTIST,
    title: "Theirs",
    location: "Harbour Rd",
    updatedAt: THEIRS_STAMP,
  };

  /** failedOp answers `first`, then null; retry and discard resolve. */
  function fakeSync(
    first: { seq: number; message: string } | null = {
      seq: 7,
      message: "invalid input",
    },
  ): FakeSync {
    const failedOp = vi.fn<SheetSync["failedOp"]>(async () => null);
    failedOp.mockResolvedValueOnce(first);
    return {
      failedOp,
      retry: vi.fn<SheetSync["retry"]>(async () => {}),
      discard: vi.fn<SheetSync["discard"]>(async () => THEIRS),
    };
  }

  /** The strip, once failedOp has answered. */
  const strip = () => screen.findByRole("alert");

  /** "{title} couldn't sync." then the message, both inside the strip, in order. */
  function expectStripText(el: HTMLElement, lead: string, message: string) {
    const text = el.textContent ?? "";
    const start = text.indexOf(lead);
    expect(start, `strip text ${JSON.stringify(text)}`).toBeGreaterThanOrEqual(
      0,
    );
    expect(
      text.indexOf(message, start + lead.length),
      `strip text ${JSON.stringify(text)}`,
    ).toBeGreaterThan(start);
  }

  /** Lets a call that should not happen have its chance to. */
  async function settle(): Promise<void> {
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
  }

  describe("the strip (AC-1)", () => {
    it('an event whose op failed shows a role="alert" strip: "Dentist couldn\'t sync." then "invalid input"', async () => {
      const sync = fakeSync();
      await openSheet(edit({ ...DENTIST, sync: "failed" }), { sync });
      const el = await strip();
      expectStripText(el, "Dentist couldn't sync.", "invalid input");
      expect(sync.failedOp).toHaveBeenCalledWith(DENTIST.id);
    });

    it('the strip holds "Retry" and "Discard", both type="button", inside the sheet', async () => {
      const sync = fakeSync();
      await openSheet(edit({ ...DENTIST, sync: "failed" }), { sync });
      const el = await strip();
      const retry = within(el).getByRole("button", { name: "Retry" });
      const discard = within(el).getByRole("button", { name: "Discard" });
      expect(retry).toHaveAttribute("type", "button");
      expect(discard).toHaveAttribute("type", "button");
      expect(sheet("Edit event: Dentist").contains(el)).toBe(true);
    });

    it("the strip comes before the Title field in document order", async () => {
      await openSheet(edit({ ...DENTIST, sync: "failed" }), {
        sync: fakeSync(),
      });
      const el = await strip();
      expect(
        el.compareDocumentPosition(title()) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("the copy uses the event's own title", async () => {
      await openSheet(edit({ ...TRIP, sync: "failed" }), {
        sync: fakeSync({ seq: 3, message: "check violated" }),
      });
      expectStripText(await strip(), "Trip couldn't sync.", "check violated");
    });
  });

  describe("Retry (AC-2)", () => {
    it("Retry calls retry(7) once, then the strip is gone when failedOp answers null", async () => {
      const sync = fakeSync();
      const { user } = await openSheet(edit({ ...DENTIST, sync: "failed" }), {
        sync,
      });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Retry" }));
      expect(sync.retry.mock.calls).toStrictEqual([[7]]);
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(sync.failedOp).toHaveBeenLastCalledWith(DENTIST.id);
      expect(sheet("Edit event: Dentist")).toBeInTheDocument();
    });

    it('Retry refused again: the strip stays, showing the new message "still bad"', async () => {
      const sync = fakeSync();
      sync.failedOp.mockResolvedValueOnce({ seq: 7, message: "still bad" });
      const { user } = await openSheet(edit({ ...DENTIST, sync: "failed" }), {
        sync,
      });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain("still bad"),
      );
      expectStripText(
        screen.getByRole("alert"),
        "Dentist couldn't sync.",
        "still bad",
      );
      expect(screen.getByRole("alert").textContent).not.toContain(
        "invalid input",
      );
    });
  });

  describe("Discard (AC-3)", () => {
    it("Discard calls discard(7, the event's id); the fields show the server copy and the strip is gone", async () => {
      const sync = fakeSync();
      const { user, onClose } = await openSheet(edit(MINE), { sync });
      expect(title()).toHaveValue("Mine");
      const el = await strip();
      expectStripText(el, "Mine couldn't sync.", "invalid input");
      await user.click(within(el).getByRole("button", { name: "Discard" }));
      expect(sync.discard.mock.calls).toStrictEqual([[7, DENTIST.id]]);
      await waitFor(() => expect(title()).toHaveValue("Theirs"));
      expect(screen.getByRole("textbox", { name: "Location" })).toHaveValue(
        "Harbour Rd",
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(sheet()).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('after Discard the sheet is clean: Close closes at once, no "Discard changes?"', async () => {
      const { user, onClose } = await openSheet(edit(MINE), {
        sync: fakeSync(),
      });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Discard" }));
      await waitFor(() => expect(title()).toHaveValue("Theirs"));
      await user.click(closeButton());
      expect(
        screen.queryByRole("dialog", { name: "Discard changes?" }),
      ).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("after Discard focus stays inside the sheet", async () => {
      const { user } = await openSheet(edit(MINE), { sync: fakeSync() });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Discard" }));
      await waitFor(() => expect(title()).toHaveValue("Theirs"));
      await waitFor(() =>
        expect(sheet().contains(document.activeElement)).toBe(true),
      );
    });

    it("after Discard a Save patches against the server copy: only the changed title, with the server's updatedAt", async () => {
      const { user, actions } = await openSheet(edit(MINE), {
        sync: fakeSync(),
      });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Discard" }));
      await waitFor(() => expect(title()).toHaveValue("Theirs"));
      await user.type(title(), " 2");
      await user.click(save());
      expect(actions.updateEvent.mock.calls).toStrictEqual([
        [DENTIST.id, { title: "Theirs 2" }, THEIRS_STAMP],
      ]);
    });

    it("Discard of an event that is then gone (discard resolves null) closes the sheet", async () => {
      const sync = fakeSync();
      sync.discard.mockResolvedValue(null);
      const { user, onClose } = await openSheet(edit(MINE), { sync });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Discard" }));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  // Pass on arrival: nothing renders a strip today. Earned at GATES by
  // deferred verification 2 (at the source) - see the story's handoff.
  describe("no failed op, no strip (AC-4)", () => {
    const SAVING: Event = { ...DENTIST, sync: "saving" };
    it.each([
      ['sync: "saving" (an op merely queued)', SAVING],
      ["no sync key (no op at all)", DENTIST],
    ])(
      "%s: no strip, no Retry, no Discard, and failedOp is never called",
      async (_name, e) => {
        const sync = fakeSync();
        await openSheet(edit(e), { sync });
        await settle();
        expect(title()).toHaveValue("Dentist");
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
        expect(sync.failedOp).not.toHaveBeenCalled();
      },
    );

    it("a new event never asks for a failed op", async () => {
      const sync = fakeSync();
      await openSheet(createAllDay(oct(15)), { sync });
      await settle();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(sync.failedOp).not.toHaveBeenCalled();
    });
  });

  // CAL-067 (EPIC-04 audit, Decided 8). Every case below passes on arrival
  // against the shipped sheet; each describe is earned by the one mutant
  // the story's Deferred verifications 1 to 3 name (EventSheet.tsx :157,
  // :154 and :306 on 375344f).
  describe("CAL-067 AC-1: Discard when the server copy keeps the cached stamp", () => {
    /** The server's copy when the refused update never changed the row: MINE's own stamp. */
    const THEIRS_SAME_STAMP: Event = { ...THEIRS, updatedAt: MINE.updatedAt };

    /** Open MINE, edit its title in the sheet, press Discard, and wait for the server copy. */
    async function editThenDiscard() {
      const sync = fakeSync();
      sync.discard.mockResolvedValue(THEIRS_SAME_STAMP);
      const opened = await openSheet(edit(MINE), { sync });
      const el = await strip();
      await opened.user.type(title(), " edited");
      expect(title()).toHaveValue("Mine edited");
      await opened.user.click(
        within(el).getByRole("button", { name: "Discard" }),
      );
      await waitFor(() => expect(title()).toHaveValue("Theirs"));
      return { ...opened, sync };
    }

    it("an edited sheet, Discarded to a server copy with the same updatedAt, shows the server copy's fields", async () => {
      const { sync, onClose } = await editThenDiscard();
      expect(screen.getByRole("textbox", { name: "Location" })).toHaveValue(
        "Harbour Rd",
      );
      expect(sync.discard.mock.calls).toStrictEqual([[7, DENTIST.id]]);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(sheet()).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('after that Discard the sheet is clean: Close closes at once, no "Discard changes?"', async () => {
      const { user, onClose } = await editThenDiscard();
      await user.click(closeButton());
      expect(
        screen.queryByRole("dialog", { name: "Discard changes?" }),
      ).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("after that Discard a Save sends only what changed from the server copy, with its updatedAt", async () => {
      const { user, actions } = await editThenDiscard();
      await user.type(title(), " 2");
      await user.click(save());
      expect(actions.updateEvent.mock.calls).toStrictEqual([
        [DENTIST.id, { title: "Theirs 2" }, UPDATED_AT],
      ]);
    });
  });

  describe("CAL-067 AC-2: a replacement belongs to its request", () => {
    /**
     * One EventSheet that stays mounted across two requests: "Open" edits
     * MINE, "Open other" edits TRIP. The sheet's replaced row must survive
     * the close between them, so this host - not the file's Host, which
     * opens one request - is what the criterion needs.
     */
    function TwoEventHost(props: {
      actions: FakeActions;
      sync: SheetSync;
      onClose: () => void;
    }): JSX.Element {
      const [request, setRequest] = useState<SheetRequest | null>(null);
      return (
        <>
          <button
            type="button"
            onClick={(e) => setRequest(edit(MINE)(e.currentTarget))}
          >
            Open
          </button>
          <button
            type="button"
            onClick={(e) => setRequest(edit(TRIP)(e.currentTarget))}
          >
            Open other
          </button>
          <EventSheet
            request={request}
            kinds={KINDS}
            actions={props.actions}
            sync={props.sync}
            onClose={() => {
              props.onClose();
              setRequest(null);
            }}
          />
        </>
      );
    }

    it("after a Discard replaced one event's row, a different event opens with its own title and fields", async () => {
      const user = userEvent.setup();
      const sync = fakeSync();
      const onClose = vi.fn<() => void>();
      render(
        <MemoryRouter>
          <TwoEventHost actions={fakeActions()} sync={sync} onClose={onClose} />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole("button", { name: "Open" }));
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Discard" }));
      await waitFor(() => expect(title()).toHaveValue("Theirs"));
      await user.click(closeButton());
      expect(screen.queryByRole("dialog")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Open other" }));
      expect(
        screen.getByRole("dialog", { name: "Edit event: Trip" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("dialog", { name: "Edit event: Theirs" }),
      ).toBeNull();
      expect(title()).toHaveValue("Trip");
      expect(screen.getByRole("textbox", { name: "Location" })).toHaveValue("");
      expect(allDaySwitch()).toHaveAttribute("aria-checked", "true");
    });
  });

  describe("CAL-067 AC-3: a second Retry", () => {
    it("a Retry the server refuses again can be pressed again: retry is called a second time with the same seq", async () => {
      const sync = fakeSync(); // 1st ask: { seq: 7, message: "invalid input" }
      sync.failedOp.mockResolvedValueOnce({ seq: 7, message: "still bad" }); // 2nd
      // 3rd and later: null (fakeSync's default)
      const { user } = await openSheet(edit({ ...DENTIST, sync: "failed" }), {
        sync,
      });
      const el = await strip();
      await user.click(within(el).getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain("still bad"),
      );
      await user.click(
        within(screen.getByRole("alert")).getByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() =>
        expect(sync.retry.mock.calls).toStrictEqual([[7], [7]]),
      );
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });
  });
});

// CAL-055 AC-4 (EPIC-05 audit, Decided 7): the picker's Escape is its own.
// Earned by deleting KindPicker.tsx:103-104 (Escape's preventDefault and
// stopPropagation together), after which the sheet's Escape handler also
// sees the key and closes the sheet.
describe("CAL-055 AC-4: Escape in the open kind list closes the list, not the sheet", () => {
  it("Escape with the kind list open closes the list, focuses the trigger, and leaves the sheet open", async () => {
    const { user, onClose } = await openSheet(edit(DENTIST));
    await user.click(screen.getByRole("button", { name: "Kind, Gym" }));
    const list = screen.getByRole("listbox", { name: "Kind" });
    await waitFor(() => expect(list).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Kind, Gym" })).toHaveFocus();
    expect(sheet("Edit event: Dentist")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// CAL-057 Contract, Block 4 (AC-2, AC-3, AC-4 at the sheet). The sheet with
// two new optional props: `reminderActions` (setReminder / clearReminder) and
// `remindersStore` (what useReminder reads). The fake store is the
// overridesStoreOf() discipline of CalendarPage.test.tsx: loading until
// refresh(), then ready with the rows it was built with - so the default case
// is also the "store loads after the sheet opens" case Block 4 names. AC-2 is
// driven over a REAL CalendarDb (freshDb) with the outbox event and reminder
// actions over it, and reads db.outbox in seq order; everything else uses
// vi.fn actions. MECHANICAL: every call is pinned exactly.
//
// Budget: these are sheet flows of the same shape as CAL-025's scope flows
// (open, a few user-event steps, Save), whose slowest was measured at 2.2 s
// locally under --coverage (SCOPE_FLOW_TIMEOUT_MS, above); the same 15 s is
// used here. Not measured for these cases: in RED they fail at the first
// query for the Reminder field. The hooks this block adds (opening and
// closing the real db) carry the same budget.

describe("CAL-057 the Reminder field in the sheet (AC-2, AC-3, AC-4, Block 4)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const NEW_ID = "10000000-0000-4000-8000-000000000099";

  function template(
    eventId: string,
    minutesBefore: number,
    extra: Partial<Reminder> = {},
  ): Reminder {
    return {
      id: "30000000-0000-4000-8000-000000000001",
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

  /** Loading until refresh(), then ready with `rows`; `publish` swaps rows in later. */
  function remindersStoreOf(
    rows: Reminder[] = [],
    options: { refreshPublishes?: boolean } = {},
  ): RemindersStore & { publish: (next: Reminder[]) => void } {
    let snap: RemindersSnapshot = { status: "loading", reminders: [] };
    const listeners = new Set<() => void>();
    const publish = (next: Reminder[]) => {
      snap = { status: "ready", reminders: [...next] };
      for (const listener of listeners) listener();
    };
    return {
      refresh: async () => {
        if (options.refreshPublishes !== false) publish(rows);
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSnapshot: () => snap,
      publish,
    };
  }

  type FakeReminders = {
    setReminder: Mock<ReminderActions["setReminder"]>;
    clearReminder: Mock<ReminderActions["clearReminder"]>;
  };

  function fakeReminders(): FakeReminders {
    return {
      setReminder: vi.fn<ReminderActions["setReminder"]>(
        async (eventId, minutesBefore) => ({
          status: "ok",
          row: template(eventId, minutesBefore),
        }),
      ),
      clearReminder: vi.fn<ReminderActions["clearReminder"]>(
        async (eventId) => ({
          status: "ok",
          row: template(eventId, 30, { deletedAt: STAMP }),
        }),
      ),
    };
  }

  function ReminderHost(props: {
    make: Make;
    actions: EventActions;
    reminderActions: ReminderActions;
    remindersStore: RemindersStore;
    /** An occurrence's "This event only"; absent -> the sheet's default. */
    overrides?: OverrideActions;
    onClose: () => void;
  }): JSX.Element {
    const [request, setRequest] = useState<SheetRequest | null>(null);
    return (
      <>
        <button
          type="button"
          onClick={(e) => setRequest(props.make(e.currentTarget))}
        >
          Open
        </button>
        <EventSheet
          request={request}
          kinds={KINDS}
          actions={props.actions}
          overrides={props.overrides}
          reminderActions={props.reminderActions}
          remindersStore={props.remindersStore}
          onClose={() => {
            props.onClose();
            setRequest(null);
          }}
        />
      </>
    );
  }

  async function openWithReminders<
    A extends EventActions = FakeActions,
    R extends ReminderActions = FakeReminders,
  >(
    make: Make,
    options: {
      store?: RemindersStore;
      actions?: A;
      reminders?: R;
      overrides?: OverrideActions;
    } = {},
  ) {
    const user = userEvent.setup();
    const actions = (options.actions ?? fakeActions()) as A;
    const reminders = (options.reminders ?? fakeReminders()) as R;
    const store = options.store ?? remindersStoreOf();
    const onClose = vi.fn<() => void>();
    render(
      <MemoryRouter>
        <ReminderHost
          make={make}
          actions={actions}
          reminderActions={reminders}
          remindersStore={store}
          overrides={options.overrides}
          onClose={onClose}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    return { user, actions, reminders, onClose };
  }

  const reminderSelect = () =>
    screen.getByRole("combobox", { name: "Reminder" }) as HTMLSelectElement;
  const findReminderSelect = async () =>
    (await screen.findByRole("combobox", {
      name: "Reminder",
    })) as HTMLSelectElement;
  /** The first call of `a` came before the first call of `b`. */
  const calledBefore = (a: Mock, b: Mock) => {
    const first = a.mock.invocationCallOrder[0];
    const second = b.mock.invocationCallOrder[0];
    expect(first, "first mock was called").toBeDefined();
    expect(second, "second mock was called").toBeDefined();
    expect(first as number).toBeLessThan(second as number);
  };

  describe("a new event (AC-2, over a real CalendarDb)", () => {
    let db: CalendarDb;
    beforeEach(() => {
      db = freshDb();
    }, SCOPE_FLOW_TIMEOUT_MS);
    afterEach(() => {
      db.close();
    }, SCOPE_FLOW_TIMEOUT_MS);

    const outboxActions = () => {
      // Offline, so neither action starts the drain; the run never settles,
      // as in reminderActions.test.ts.
      const drain = {
        run: vi.fn<Pick<Drain, "run">["run"]>(() => new Promise(() => {})),
      };
      return {
        actions: createOutboxEventActions(db, drain, () => false),
        reminders: createOutboxReminderActions(db, drain, () => false),
      };
    };
    const opsInSeqOrder = async (): Promise<OutboxOp[]> =>
      db.outbox.orderBy("seq").toArray();

    it('saved with "30 minutes before": the outbox holds the events insert, then a reminders insert for that event with minutesBefore 30 and occurrenceDate null', async () => {
      const { actions, reminders } = outboxActions();
      const { user, onClose } = await openWithReminders(
        createTimed(oct(15, 14), oct(15, 15)),
        { actions, reminders },
      );
      await user.type(title(), "Swim");
      await user.selectOptions(await findReminderSelect(), "30 minutes before");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      const ops = await opsInSeqOrder();
      expect(ops.map((o) => [o.op, o.table])).toStrictEqual([
        ["insert", "events"],
        ["insert", "reminders"],
      ]);
      const [eventOp, reminderOp] = ops as [OutboxOp, OutboxOp];
      expect((eventOp.patch as { title: string }).title).toBe("Swim");
      expect(reminderOp.patch).toStrictEqual({
        eventId: eventOp.id,
        minutesBefore: 30,
        sentAt: null,
        occurrenceDate: null,
      });
      expect(eventOp.seq as number).toBeLessThan(reminderOp.seq as number);
    });

    it('saved with "None" (the new event\'s default): the outbox holds the events insert alone', async () => {
      const { actions, reminders } = outboxActions();
      const { user, onClose } = await openWithReminders(
        createTimed(oct(15, 14), oct(15, 15)),
        { actions, reminders },
      );
      expect(await findReminderSelect()).toHaveValue("none");
      await user.type(title(), "Swim");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect((await opsInSeqOrder()).map((o) => [o.op, o.table])).toStrictEqual(
        [["insert", "events"]],
      );
    });
  });

  describe("a new event (AC-2, AC-4, over vi.fn actions)", () => {
    it("setReminder(the created row's id, 30) is called once, after createEvent, and clearReminder never", async () => {
      const { user, actions, reminders } = await openWithReminders(
        createTimed(oct(15, 14), oct(15, 15)),
      );
      await user.type(title(), "Swim");
      await user.selectOptions(await findReminderSelect(), "30 minutes before");
      await user.click(save());
      await waitFor(() =>
        expect(reminders.setReminder).toHaveBeenCalledTimes(1),
      );
      expect(reminders.setReminder.mock.calls[0]).toStrictEqual([NEW_ID, 30]);
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      calledBefore(actions.createEvent, reminders.setReminder);
      expect(reminders.clearReminder).not.toHaveBeenCalled();
    });

    it('a new all-day event with "At time": the helper reads "At 09:00 on the day" and setReminder(id, -540) is called (AC-4)', async () => {
      const { user, reminders } = await openWithReminders(
        createAllDay(oct(15)),
      );
      await user.type(title(), "Hotel");
      await user.selectOptions(await findReminderSelect(), "At time");
      expect(reminderSelect()).toHaveAccessibleDescription(
        "At 09:00 on the day",
      );
      await user.click(save());
      await waitFor(() =>
        expect(reminders.setReminder).toHaveBeenCalledTimes(1),
      );
      expect(reminders.setReminder.mock.calls[0]).toStrictEqual([NEW_ID, -540]);
    });

    it('a new timed event with "At time": setReminder(id, 0), and no helper', async () => {
      const { user, reminders } = await openWithReminders(
        createTimed(oct(15, 14), oct(15, 15)),
      );
      await user.type(title(), "Swim");
      await user.selectOptions(await findReminderSelect(), "At time");
      expect(reminderSelect()).not.toHaveAttribute("aria-describedby");
      await user.click(save());
      await waitFor(() =>
        expect(reminders.setReminder).toHaveBeenCalledTimes(1),
      );
      expect(reminders.setReminder.mock.calls[0]).toStrictEqual([NEW_ID, 0]);
    });

    it("a refused createEvent writes no reminder", async () => {
      const actions = fakeActions();
      actions.createEvent.mockResolvedValue({ status: "offline" });
      const { user, reminders } = await openWithReminders(
        createTimed(oct(15, 14), oct(15, 15)),
        { actions },
      );
      await user.type(title(), "Swim");
      await user.selectOptions(await findReminderSelect(), "30 minutes before");
      await user.click(save());
      expect(await screen.findByRole("alert")).toHaveTextContent(SAVE_FAILED);
      expect(reminders.setReminder).not.toHaveBeenCalled();
    });
  });

  describe("an existing event with a reminder (AC-3)", () => {
    it('its sheet shows the reminder: a template of 30 shows "30 minutes before"', async () => {
      await openWithReminders(edit(DENTIST), {
        store: remindersStoreOf([template(DENTIST.id, 30)]),
      });
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      const shown = reminderSelect().selectedOptions[0];
      expect(shown?.textContent).toBe("30 minutes before");
    });

    it("another event's template, a cleared one or an occurrence's row is not this event's reminder: None", async () => {
      await openWithReminders(edit(DENTIST), {
        store: remindersStoreOf([
          template(TRIP.id, 30),
          template(DENTIST.id, 60, {
            id: "30000000-0000-4000-8000-000000000002",
            deletedAt: STAMP,
          }),
          template(DENTIST.id, 120, {
            id: "30000000-0000-4000-8000-000000000003",
            occurrenceDate: "2026-10-14",
          }),
        ]),
      });
      expect(await findReminderSelect()).toHaveValue("none");
    });

    it("a store that loads after the sheet opens still fills the untouched field", async () => {
      const store = remindersStoreOf([], { refreshPublishes: false });
      await openWithReminders(edit(DENTIST), { store });
      expect(await findReminderSelect()).toHaveValue("none");
      act(() => store.publish([template(DENTIST.id, 1440)]));
      await waitFor(() => expect(reminderSelect()).toHaveValue("1440"));
    });

    it('changed to "1 hour before" and saved: setReminder(id, 60) once - the reminder alone is a change the sheet saves, and the sheet closes', async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 30)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "1 hour before");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(reminders.setReminder.mock.calls).toStrictEqual([
        [DENTIST.id, 60],
      ]);
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      expect(actions.updateEvent).not.toHaveBeenCalled();
    });

    it('set to "None" and saved: clearReminder(id) once, setReminder never', async () => {
      const { user, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 30)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "None");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(reminders.clearReminder.mock.calls).toStrictEqual([[DENTIST.id]]);
      expect(reminders.setReminder).not.toHaveBeenCalled();
    });

    it('the reminder alone changed makes the sheet dirty: Close asks "Discard changes?"', async () => {
      const { user, onClose } = await openWithReminders(edit(DENTIST), {
        store: remindersStoreOf([template(DENTIST.id, 30)]),
      });
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "5 minutes before");
      await user.click(closeButton());
      expect(
        await screen.findByRole("dialog", { name: "Discard changes?" }),
      ).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("the reminder changed and changed back is clean: Save closes with no write at all", async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 30)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "1 day before");
      await user.selectOptions(reminderSelect(), "30 minutes before");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(reminders.setReminder).not.toHaveBeenCalled();
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      expect(actions.updateEvent).not.toHaveBeenCalled();
    });

    it("the title and the reminder both changed: updateEvent first, then setReminder(id, 15)", async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 30)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.type(title(), "!");
      await user.selectOptions(reminderSelect(), "15 minutes before");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent.mock.calls).toStrictEqual([
        [DENTIST.id, { title: "Dentist!" }, UPDATED_AT],
      ]);
      expect(reminders.setReminder.mock.calls).toStrictEqual([
        [DENTIST.id, 15],
      ]);
      calledBefore(actions.updateEvent, reminders.setReminder);
    });

    it("a refused reminder write is a failed save: the alert shows and the sheet stays open", async () => {
      const reminders = fakeReminders();
      reminders.setReminder.mockResolvedValue({ status: "offline" });
      const { user, onClose } = await openWithReminders(edit(DENTIST), {
        store: remindersStoreOf([template(DENTIST.id, 30)]),
        reminders,
      });
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "2 hours before");
      await user.click(save());
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /^Couldn't save\. Try again\.$/,
      );
      expect(sheet("Edit event: Dentist")).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("CAL-088: a reminder-only save that was refused can be saved again: the second Save writes and closes", async () => {
      const reminders = fakeReminders();
      reminders.setReminder.mockResolvedValueOnce({
        status: "error",
        code: "23503",
        message: "foreign key",
      });
      const { user, onClose } = await openWithReminders(edit(DENTIST), {
        store: remindersStoreOf([template(DENTIST.id, 30)]),
        reminders,
      });
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "1 hour before");
      await user.click(save());
      expect(await screen.findByRole("alert")).toHaveTextContent(SAVE_FAILED);
      expect(onClose).not.toHaveBeenCalled();
      await user.click(save());
      await waitFor(() =>
        expect(reminders.setReminder).toHaveBeenCalledTimes(2),
      );
      expect(reminders.setReminder.mock.calls).toStrictEqual([
        [DENTIST.id, 60],
        [DENTIST.id, 60],
      ]);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(reminders.clearReminder).not.toHaveBeenCalled();
    });

    it("an event without a reminder, set to 10 minutes and saved: setReminder(id, 10)", async () => {
      const { user, reminders } = await openWithReminders(edit(DENTIST));
      expect(await findReminderSelect()).toHaveValue("none");
      await user.selectOptions(reminderSelect(), "10 minutes before");
      await user.click(save());
      await waitFor(() =>
        expect(reminders.setReminder).toHaveBeenCalledTimes(1),
      );
      expect(reminders.setReminder.mock.calls[0]).toStrictEqual([
        DENTIST.id,
        10,
      ]);
    });
  });

  describe("the touched rule (Block 4)", () => {
    it('a stored value the select does not list (45) shows "None", and saving after editing only the title calls neither setReminder nor clearReminder', async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 45)]) },
      );
      expect(await findReminderSelect()).toHaveValue("none");
      await user.type(title(), "!");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent).toHaveBeenCalledTimes(1);
      expect(reminders.setReminder).not.toHaveBeenCalled();
      expect(reminders.clearReminder).not.toHaveBeenCalled();
    });
  });

  describe("an all-day event (AC-4)", () => {
    it('"At time" chosen: the helper reads "At 09:00 on the day", the select is described by it, and setReminder(id, -540) is called', async () => {
      const { user, reminders } = await openWithReminders(edit(TRIP));
      await user.selectOptions(await findReminderSelect(), "At time");
      const helper = screen.getByText("At 09:00 on the day");
      expect(helper.getAttribute("id") ?? "").not.toBe("");
      expect(reminderSelect().getAttribute("aria-describedby")).toBe(
        helper.getAttribute("id"),
      );
      await user.click(save());
      await waitFor(() =>
        expect(reminders.setReminder).toHaveBeenCalledTimes(1),
      );
      expect(reminders.setReminder.mock.calls[0]).toStrictEqual([
        TRIP.id,
        -540,
      ]);
    });

    it('a stored -540 shows "At time" with the helper', async () => {
      await openWithReminders(edit(TRIP), {
        store: remindersStoreOf([template(TRIP.id, -540)]),
      });
      await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
      expect(reminderSelect()).toHaveAccessibleDescription(
        "At 09:00 on the day",
      );
    });
  });

  // Return to RED 1 (diff review 1, Must fix 1; Contract Block 4, "Amended at
  // GATES -> RED"): a stored "At time" counts as chosen even untouched, so an
  // All-day switch rewrites it to what the field and its helper show. With
  // All day unchanged nothing extra is written.
  describe('a stored "At time" across an All-day switch (Block 4, amended)', () => {
    it('a timed event stored "At time" (0), All day turned on, saved with Reminder untouched: setReminder(id, -540) once, clearReminder never', async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 0)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
      await user.click(allDaySwitch());
      expect(reminderSelect()).toHaveAccessibleDescription(
        "At 09:00 on the day",
      );
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent).toHaveBeenCalledTimes(1);
      expect(reminders.setReminder.mock.calls).toStrictEqual([
        [DENTIST.id, -540],
      ]);
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      calledBefore(actions.updateEvent, reminders.setReminder);
    });

    it('an all-day event stored "At time" (-540), All day turned off, saved with Reminder untouched: setReminder(id, 0) once, clearReminder never', async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(TRIP),
        { store: remindersStoreOf([template(TRIP.id, -540)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
      await user.click(allDaySwitch());
      expect(reminderSelect()).not.toHaveAttribute("aria-describedby");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent).toHaveBeenCalledTimes(1);
      expect(reminders.setReminder.mock.calls).toStrictEqual([[TRIP.id, 0]]);
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      calledBefore(actions.updateEvent, reminders.setReminder);
    });

    it('a stored "At time" (0) with All day NOT switched and only the title changed: updateEvent once, no reminder write', async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 0)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
      await user.type(title(), "!");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent.mock.calls).toStrictEqual([
        [DENTIST.id, { title: "Dentist!" }, UPDATED_AT],
      ]);
      expect(reminders.setReminder).not.toHaveBeenCalled();
      expect(reminders.clearReminder).not.toHaveBeenCalled();
    });

    // CAL-087 AC-1, AC-2: only a stored "At time" is rewritten by a switch.
    // A numbered reminder means the same minutes either way, so it is kept.
    it("CAL-087 AC-1: a timed event stored 30 minutes before, All day turned on, saved with Reminder untouched: updateEvent once, setReminder and clearReminder never", async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(DENTIST),
        { store: remindersStoreOf([template(DENTIST.id, 30)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      expect(allDaySwitch()).not.toBeChecked();
      await user.click(allDaySwitch());
      expect(reminderSelect()).toHaveValue("30");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent).toHaveBeenCalledTimes(1);
      expect(reminders.setReminder.mock.calls).toStrictEqual([]);
      expect(reminders.clearReminder.mock.calls).toStrictEqual([]);
    });

    it("CAL-087 AC-2: an all-day event stored 1 day before (1440), All day turned off, saved with Reminder untouched: updateEvent once, setReminder and clearReminder never", async () => {
      const { user, actions, reminders, onClose } = await openWithReminders(
        edit(TRIP),
        { store: remindersStoreOf([template(TRIP.id, 1440)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("1440"));
      expect(allDaySwitch()).toBeChecked();
      await user.click(allDaySwitch());
      expect(reminderSelect()).toHaveValue("1440");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(actions.updateEvent).toHaveBeenCalledTimes(1);
      expect(reminders.setReminder.mock.calls).toStrictEqual([]);
      expect(reminders.clearReminder.mock.calls).toStrictEqual([]);
    });
  });

  describe("an occurrence (Block 4: one template per event, the series')", () => {
    it("shows the series' template, and a reminder-only change writes it on the series id with no scope dialog", async () => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const series = event({
        recurrence: { freq: "weekly", until: null, tz },
      });
      const occurrence: Event = {
        ...series,
        startsAt: oct(21, 9),
        endsAt: oct(21, 10, 30),
        occurrenceDate: "2026-10-21",
      };
      const { user, actions, reminders, onClose } = await openWithReminders(
        (opener) => ({ mode: "edit", event: occurrence, series, opener }),
        { store: remindersStoreOf([template(series.id, 30)]) },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.selectOptions(reminderSelect(), "1 hour before");
      await user.click(save());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(
        screen.queryByRole("alertdialog", { name: "Change which events?" }),
      ).toBeNull();
      expect(reminders.setReminder.mock.calls).toStrictEqual([[series.id, 60]]);
      expect(actions.updateEvent).not.toHaveBeenCalled();
      expect(actions.createEvent).not.toHaveBeenCalled();
    });

    // Block 4: "After an edit-scope answer the reminder is written once the
    // scoped write succeeds." The title change asks which events; "This event
    // only" writes an override of the title on the occurrence's date, and the
    // reminder - one template per event - still goes on the series id, once,
    // after the override.
    it('the title and the reminder changed, "This event only": setOverride first, then setReminder(series id, 60) once', async () => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const series = event({
        recurrence: { freq: "weekly", until: null, tz },
        updatedAt: "2026-10-02T09:00:00.000042+00:00",
      });
      const occurrence: Event = {
        ...series,
        startsAt: oct(21, 9),
        endsAt: oct(21, 10, 30),
        occurrenceDate: "2026-10-21",
        updatedAt: UPDATED_AT,
      };
      const overrides = {
        setOverride: vi.fn<OverrideActions["setOverride"]>(
          async (eventId, occurrenceDate) => ({
            status: "ok",
            row: {
              id: "20000000-0000-4000-8000-000000000001",
              eventId,
              occurrenceDate,
              cancelled: false,
              title: "Dentist!",
              kindId: null,
              startsAt: null,
              endsAt: null,
              allDay: null,
              location: null,
              notes: null,
              createdAt: STAMP,
              updatedAt: STAMP,
            },
          }),
        ),
        cancelOccurrence: vi.fn<OverrideActions["cancelOccurrence"]>(),
        restoreOccurrence: vi.fn<OverrideActions["restoreOccurrence"]>(),
      };
      const { user, actions, reminders, onClose } = await openWithReminders(
        (opener) => ({ mode: "edit", event: occurrence, series, opener }),
        { store: remindersStoreOf([template(series.id, 30)]), overrides },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("30"));
      await user.type(title(), "!");
      await user.selectOptions(reminderSelect(), "1 hour before");
      await user.click(save());
      // Nothing is written until the scope is answered.
      const dialog = await screen.findByRole("alertdialog", {
        name: "Change which events?",
      });
      expect(overrides.setOverride).not.toHaveBeenCalled();
      expect(reminders.setReminder).not.toHaveBeenCalled();
      await user.click(
        within(dialog).getByRole("radio", { name: "This event only" }),
      );
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(overrides.setOverride.mock.calls).toStrictEqual([
        [series.id, "2026-10-21", { title: "Dentist!" }],
      ]);
      expect(reminders.setReminder.mock.calls).toStrictEqual([[series.id, 60]]);
      calledBefore(overrides.setOverride, reminders.setReminder);
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      expect(actions.updateEvent).not.toHaveBeenCalled();
    });
  });

  // Return to RED 2 (diff review 2, Must fix 1 and 2; Contract Block 4,
  // "Amended again"): an untouched "At time" is rewritten only when All day
  // was switched in THIS sheet AND the save writes the series - never on
  // "This event only". A date whose own override made it all-day, of a timed
  // series at "At time" (0), is not a switch: the sheet opens clean.
  describe('a series stored "At time" (0), on one date (Block 4, amended again)', () => {
    function weeklySeries(): Event {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return event({
        recurrence: { freq: "weekly", until: null, tz },
        updatedAt: "2026-10-02T09:00:00.000042+00:00",
      });
    }

    /** As occurrencesIn builds it: the series id, the override's allDay and times. */
    function occurrenceOf(series: Event, allDay: boolean): Event {
      return {
        ...series,
        allDay,
        startsAt: allDay ? oct(21) : oct(21, 9),
        endsAt: allDay ? oct(22) : oct(21, 10, 30),
        occurrenceDate: "2026-10-21",
        updatedAt: UPDATED_AT,
      };
    }

    function fakeOverrides() {
      return {
        setOverride: vi.fn<OverrideActions["setOverride"]>(
          async (eventId, occurrenceDate, fields) => ({
            status: "ok",
            row: {
              id: "20000000-0000-4000-8000-000000000001",
              eventId,
              occurrenceDate,
              cancelled: false,
              title: fields.title ?? null,
              kindId: null,
              startsAt: null,
              endsAt: null,
              allDay: fields.allDay ?? null,
              location: null,
              notes: null,
              createdAt: STAMP,
              updatedAt: STAMP,
            },
          }),
        ),
        cancelOccurrence: vi.fn<OverrideActions["cancelOccurrence"]>(),
        restoreOccurrence: vi.fn<OverrideActions["restoreOccurrence"]>(),
      };
    }

    async function openOccurrence(allDay: boolean) {
      const series = weeklySeries();
      const occurrence = occurrenceOf(series, allDay);
      const overrides = fakeOverrides();
      const opened = await openWithReminders(
        (opener) => ({ mode: "edit", event: occurrence, series, opener }),
        { store: remindersStoreOf([template(series.id, 0)]), overrides },
      );
      await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
      return { ...opened, series, overrides };
    }

    async function answerThisEventOnly(
      user: ReturnType<typeof userEvent.setup>,
    ) {
      const dialog = await screen.findByRole("alertdialog", {
        name: "Change which events?",
      });
      await user.click(
        within(dialog).getByRole("radio", { name: "This event only" }),
      );
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
    }

    it.each([
      [
        "Close",
        (u: ReturnType<typeof userEvent.setup>) => u.click(closeButton()),
      ],
      [
        "Escape",
        async (u: ReturnType<typeof userEvent.setup>) => {
          title().focus();
          await u.keyboard("{Escape}");
        },
      ],
    ])(
      'a date overridden to all-day, opened and left with no edit: %s closes at once - no "Discard changes?", onClose once, no reminder write',
      async (_name, press) => {
        const { user, reminders, overrides, onClose } =
          await openOccurrence(true);
        expect(allDaySwitch()).toBeChecked();
        await press(user);
        expect(
          screen.queryByRole("dialog", { name: "Discard changes?" }),
        ).toBeNull();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(reminders.setReminder).not.toHaveBeenCalled();
        expect(reminders.clearReminder).not.toHaveBeenCalled();
        expect(overrides.setOverride).not.toHaveBeenCalled();
      },
    );

    it('a date overridden to all-day, only the title changed, "This event only": setOverride(title) once, the series\' reminder not written', async () => {
      const { user, actions, reminders, overrides, series, onClose } =
        await openOccurrence(true);
      await user.type(title(), "!");
      await user.click(save());
      await answerThisEventOnly(user);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(overrides.setOverride.mock.calls).toStrictEqual([
        [series.id, "2026-10-21", { title: "Dentist!" }],
      ]);
      expect(reminders.setReminder).not.toHaveBeenCalled();
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      expect(actions.updateEvent).not.toHaveBeenCalled();
    });

    it('a timed date, All day switched on, Reminder untouched, "This event only": setOverride carrying allDay: true once, the series\' reminder not written', async () => {
      const { user, actions, reminders, overrides, series, onClose } =
        await openOccurrence(false);
      expect(allDaySwitch()).not.toBeChecked();
      await user.click(allDaySwitch());
      await user.click(save());
      await answerThisEventOnly(user);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(overrides.setOverride).toHaveBeenCalledTimes(1);
      const [eventId, date, fields] = overrides.setOverride.mock.calls[0] ?? [];
      expect([eventId, date]).toStrictEqual([series.id, "2026-10-21"]);
      expect(fields).toMatchObject({ allDay: true });
      expect(reminders.setReminder).not.toHaveBeenCalled();
      expect(reminders.clearReminder).not.toHaveBeenCalled();
      expect(actions.updateEvent).not.toHaveBeenCalled();
    });

    // Return to RED 3 (diff review 3, Must fix 1; Contract Block 4, "Amended
    // a third time"): the template is the series', so on an occurrence "At
    // time" is converted with the SERIES' All day, never the date's. A timed
    // series is reminded at its start (0) even when picked on a date its
    // override made all-day; only an "All events" save that switches the
    // series' All day converts by the new value.
    describe('"At time" on a date is the SERIES\' All day (Block 4, amended a third time)', () => {
      async function openStored(allDay: boolean, minutesBefore: number) {
        const series = weeklySeries();
        const occurrence = occurrenceOf(series, allDay);
        const overrides = fakeOverrides();
        const opened = await openWithReminders(
          (opener) => ({ mode: "edit", event: occurrence, series, opener }),
          {
            store: remindersStoreOf([template(series.id, minutesBefore)]),
            overrides,
          },
        );
        return { ...opened, series, overrides };
      }

      it('a timed series (template 15), a date overridden to all-day, "At time" picked and saved with no other change: setReminder(series id, 0) once - not -540 - with no scope question, and no "At 09:00 on the day" helper', async () => {
        const { user, actions, reminders, overrides, series, onClose } =
          await openStored(true, 15);
        await waitFor(() => expect(reminderSelect()).toHaveValue("15"));
        expect(allDaySwitch()).toBeChecked();
        await user.selectOptions(reminderSelect(), "At time");
        expect(reminderSelect()).toHaveValue("at");
        // The series is timed: its "At time" fires at each date's start.
        expect
          .soft(reminderSelect(), "the series is timed: no 09:00 helper")
          .not.toHaveAttribute("aria-describedby");
        await user.click(save());
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(
          screen.queryByRole("alertdialog", { name: "Change which events?" }),
        ).toBeNull();
        expect(reminders.setReminder.mock.calls).toStrictEqual([
          [series.id, 0],
        ]);
        expect(reminders.clearReminder).not.toHaveBeenCalled();
        expect(overrides.setOverride).not.toHaveBeenCalled();
        expect(actions.updateEvent).not.toHaveBeenCalled();
      });

      // CAL-087 AC-3: the mirror of the case above. The series is all-day
      // and the date's override made it timed, so the series' All day (true)
      // and the date's (false) differ, and "At time" converts with the
      // series': -540, not 0.
      it('CAL-087 AC-3: an all-day series (template 15), a date overridden to timed, "At time" picked and saved with no other change: setReminder(series id, -540) once - not 0 - with no scope question', async () => {
        const series: Event = {
          ...weeklySeries(),
          allDay: true,
          startsAt: oct(14),
          endsAt: oct(15),
        };
        const occurrence = occurrenceOf(series, false);
        const overrides = fakeOverrides();
        const { user, actions, reminders, onClose } = await openWithReminders(
          (opener) => ({ mode: "edit", event: occurrence, series, opener }),
          { store: remindersStoreOf([template(series.id, 15)]), overrides },
        );
        await waitFor(() => expect(reminderSelect()).toHaveValue("15"));
        // The date really is timed, unlike its series.
        expect(allDaySwitch()).not.toBeChecked();
        await user.selectOptions(reminderSelect(), "At time");
        expect(reminderSelect()).toHaveValue("at");
        await user.click(save());
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(
          screen.queryByRole("alertdialog", { name: "Change which events?" }),
        ).toBeNull();
        expect(reminders.setReminder.mock.calls).toStrictEqual([
          [series.id, -540],
        ]);
        expect(reminders.clearReminder).not.toHaveBeenCalled();
        expect(overrides.setOverride).not.toHaveBeenCalled();
        expect(actions.updateEvent).not.toHaveBeenCalled();
      });

      it('a timed series (template 15), a date overridden to all-day, the title changed and "At time" picked, "This event only": setOverride(title) once, then setReminder(series id, 0) once - not -540', async () => {
        const { user, actions, reminders, overrides, series, onClose } =
          await openStored(true, 15);
        await waitFor(() => expect(reminderSelect()).toHaveValue("15"));
        await user.type(title(), "!");
        await user.selectOptions(reminderSelect(), "At time");
        await user.click(save());
        await answerThisEventOnly(user);
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(overrides.setOverride.mock.calls).toStrictEqual([
          [series.id, "2026-10-21", { title: "Dentist!" }],
        ]);
        expect(reminders.setReminder.mock.calls).toStrictEqual([
          [series.id, 0],
        ]);
        calledBefore(overrides.setOverride, reminders.setReminder);
        expect(reminders.clearReminder).not.toHaveBeenCalled();
        expect(actions.updateEvent).not.toHaveBeenCalled();
      });

      it('a timed date of a series stored "At time" (0), All day switched on, Reminder untouched, "All events in the series": updateEvent once, then setReminder(series id, -540) once', async () => {
        const { user, actions, reminders, overrides, series, onClose } =
          await openStored(false, 0);
        await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
        expect(allDaySwitch()).not.toBeChecked();
        await user.click(allDaySwitch());
        await user.click(save());
        const dialog = await screen.findByRole("alertdialog", {
          name: "Change which events?",
        });
        await user.click(
          within(dialog).getByRole("radio", {
            name: "All events in the series",
          }),
        );
        await user.click(within(dialog).getByRole("button", { name: "Save" }));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(actions.updateEvent).toHaveBeenCalledTimes(1);
        expect(reminders.setReminder.mock.calls).toStrictEqual([
          [series.id, -540],
        ]);
        calledBefore(actions.updateEvent, reminders.setReminder);
        expect(reminders.clearReminder).not.toHaveBeenCalled();
        expect(overrides.setOverride).not.toHaveBeenCalled();
      });

      // CAL-072 AC-1 (Contract Block 2): on "This event only" the series'
      // All day is not written, so "At time" converts with the series'
      // STORED All day (timed -> 0), whatever the date's All day now is.
      it('a timed date of a timed series (template 15), All day switched on and "At time" picked, "This event only": setOverride carrying allDay: true once, then setReminder(series id, 0) once - the series\' timed "At time", not -540', async () => {
        const { user, actions, reminders, overrides, series, onClose } =
          await openStored(false, 15);
        await waitFor(() => expect(reminderSelect()).toHaveValue("15"));
        expect(allDaySwitch()).not.toBeChecked();
        await user.click(allDaySwitch());
        await user.selectOptions(reminderSelect(), "At time");
        await user.click(save());
        await answerThisEventOnly(user);
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(overrides.setOverride).toHaveBeenCalledTimes(1);
        const [eventId, date, fields] =
          overrides.setOverride.mock.calls[0] ?? [];
        expect([eventId, date]).toStrictEqual([series.id, "2026-10-21"]);
        expect(fields).toMatchObject({ allDay: true });
        expect(reminders.setReminder.mock.calls).toStrictEqual([
          [series.id, 0],
        ]);
        expect(reminders.clearReminder).not.toHaveBeenCalled();
        expect(actions.updateEvent).not.toHaveBeenCalled();
      });

      // CAL-072 AC-2 (Contract Block 2, PO decision 1): with All day switched
      // in this sheet the field's basis is what an "All events" save would
      // write, so the 09:00 helper shows before the scope is known, and goes
      // when the switch is turned back off. Nothing is saved.
      it('a timed date of a timed series stored "At time" (0): switching All day on describes the Reminder as "At 09:00 on the day", switching it back off removes the helper', async () => {
        const { user, reminders, overrides } = await openStored(false, 0);
        await waitFor(() => expect(reminderSelect()).toHaveValue("at"));
        expect(reminderSelect()).not.toHaveAttribute("aria-describedby");
        await user.click(allDaySwitch());
        expect(reminderSelect()).toHaveAccessibleDescription(
          "At 09:00 on the day",
        );
        await user.click(allDaySwitch());
        expect(reminderSelect()).not.toHaveAttribute("aria-describedby");
        expect(reminders.setReminder).not.toHaveBeenCalled();
        expect(overrides.setOverride).not.toHaveBeenCalled();
      });
    });
  });
});

// CAL-099 AC-2 (audit EPIC-03-2026-11-29, Decided 3, survivor K145).
// Earned by KindPicker.tsx:145 as tabIndex={1}: the open list is then the
// one element in the sheet with a positive tabindex. The second test is the
// control: with the list closed the mutant is not rendered, so it passes
// either way.
describe("CAL-099 AC-2: nothing in the sheet has a positive tabindex", () => {
  const tabindexed = (dialog: HTMLElement) => [
    ...dialog.querySelectorAll("[tabindex]"),
  ];
  const positive = (dialog: HTMLElement) =>
    tabindexed(dialog)
      .map((el) => el.getAttribute("tabindex"))
      .filter((value) => Number(value) > 0);

  it("a new event with the kind list open: the list has a tabindex, and no tabindex in the sheet is above 0", async () => {
    const { user } = await openSheet(createAllDay(oct(15)));
    await user.click(screen.getByRole("button", { name: "Kind, Gym" }));
    const dialog = sheet("New event");
    const list = within(dialog).getByRole("listbox", { name: "Kind" });
    expect(tabindexed(dialog)).toContain(list);
    expect(positive(dialog)).toStrictEqual([]);
  });

  it("control: a new event with the kind list closed has no tabindex above 0", async () => {
    await openSheet(createAllDay(oct(15)));
    const dialog = sheet("New event");
    expect(within(dialog).queryByRole("listbox")).toBeNull();
    expect(positive(dialog)).toStrictEqual([]);
  });
});

// CAL-115 Contract, Block 5 (AC-2 at the sheet; components.md "Event form
// (v2)"). The sheet always passes `reminder` to EventForm, so both the
// create and the edit sheet carry all eleven controls. MECHANICAL: the order
// is read by sorting the named controls by compareDocumentPosition, so a
// failure prints the whole order the sheet actually has.

describe("CAL-115 the sheet's field order (AC-2, Block 5)", () => {
  const V2_ORDER = [
    "Title",
    "Kind",
    "All day",
    "Start date",
    "Start time",
    "End date",
    "End time",
    "Repeat",
    "Reminder",
    "Location",
    "Notes",
  ];

  function fieldsInDocumentOrder(): string[] {
    const named: [string, HTMLElement][] = [
      ["Title", title()],
      ["Kind", screen.getByRole("button", { name: /^Kind,/ })],
      ["All day", allDaySwitch()],
      ["Start date", field("Start date")],
      ["Start time", field("Start time")],
      ["End date", field("End date")],
      ["End time", field("End time")],
      ["Repeat", screen.getByRole("combobox", { name: "Repeat" })],
      ["Reminder", screen.getByRole("combobox", { name: "Reminder" })],
      ["Location", screen.getByRole("textbox", { name: "Location" })],
      ["Notes", screen.getByRole("textbox", { name: "Notes" })],
    ];
    return named
      .sort(([, a], [, b]) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
      )
      .map(([name]) => name);
  }

  it.each([
    ["create", createTimed(oct(15, 14), oct(15, 15))],
    ["edit", edit(DENTIST)],
  ] as const)(
    "CAL-115 AC-2: the %s sheet's fields read Title, Kind, All day, Start date, Start time, End date, End time, Repeat, Reminder, Location, Notes in document order",
    async (_mode, make) => {
      await openSheet(make);
      expect(fieldsInDocumentOrder()).toEqual(V2_ORDER);
    },
  );
});

// CAL-123 Contract, Block 6 (time-zones.md "Locked"; the owner's "Lock it",
// 2026-12-08): an edit of an occurrence of a series passes `zonesLocked` to
// the form; a one-off event and a new event given a repeat rule do not. And
// the layering the zone combobox promises: Escape with a zone list open is
// the list's, the next one the sheet's. MECHANICAL. The device is Chicago
// (`zoned` asserts it took); the event is stored in Tokyo so the group opens
// expanded. Budget: SCOPE_FLOW_TIMEOUT_MS, the sheet flows' measured budget
// (above); each case opens at most one full zone list.

describe("CAL-123 the Time zone group in the sheet (Block 6)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const LOCKED_TEXT = "A repeating event keeps its time zone.";
  const startZone = () =>
    screen.getByRole("combobox", { name: "Start time zone" });

  /** 10 December 2026, 14:00 to 15:00 in Tokyo (05:00Z to 06:00Z). */
  const inTokyo = (extra: Partial<Event> = {}): Event =>
    event({
      title: "Standup",
      startsAt: new Date("2026-12-10T05:00:00.000Z"),
      endsAt: new Date("2026-12-10T06:00:00.000Z"),
      startTz: "Asia/Tokyo",
      endTz: "Asia/Tokyo",
      ...extra,
    });

  it("an occurrence of a series opens with its zones shown and locked (aria-disabled, described by the sentence); the same event as a one-off is not locked", async () => {
    await zoned("America/Chicago", async () => {
      const series = inTokyo({
        recurrence: { freq: "weekly", until: null, tz: "Asia/Tokyo" },
      });
      const occurrence: Event = { ...series, occurrenceDate: "2026-12-10" };
      await openSheet((opener) => ({
        mode: "edit",
        event: occurrence,
        series,
        opener,
      }));
      expect(startZone()).toHaveValue("Tokyo · GMT+9");
      expect(startZone()).toHaveAttribute("aria-disabled", "true");
      expect(startZone()).toHaveAccessibleDescription(LOCKED_TEXT);
      expect(
        screen.getByRole("checkbox", {
          name: "Same time zone for start and end",
        }),
      ).toHaveAttribute("aria-disabled", "true");
      cleanup();

      await openSheet(edit(inTokyo()));
      expect(startZone()).toHaveValue("Tokyo · GMT+9");
      expect(startZone()).not.toHaveAttribute("aria-disabled");
      expect(screen.queryByText(LOCKED_TEXT)).toBeNull();
    });
  });

  it("a new event given a repeat rule in the form is not locked", async () => {
    await zoned("America/Chicago", async () => {
      const { user } = await openSheet(createTimed(oct(15, 14), oct(15, 15)));
      await user.selectOptions(
        screen.getByRole("combobox", { name: "Repeat" }),
        "weekly",
      );
      await user.click(screen.getByRole("button", { name: /^Time zone/ }));
      expect(startZone()).not.toHaveAttribute("aria-disabled");
      expect(screen.queryByText(LOCKED_TEXT)).toBeNull();
    });
  });

  it("Escape with a zone list open closes the list and leaves the sheet open with no Discard changes? dialog; a second Escape reaches the sheet", async () => {
    await zoned("America/Chicago", async () => {
      const { user, onClose } = await openSheet(edit(DENTIST));
      await user.click(screen.getByRole("button", { name: /^Time zone/ }));
      await user.tab();
      expect(startZone()).toHaveFocus();
      expect(startZone()).toHaveAttribute("aria-expanded", "true");
      await user.keyboard("{Escape}");
      expect(startZone()).toHaveAttribute("aria-expanded", "false");
      expect(sheet("Edit event: Dentist")).toBeInTheDocument();
      expect(
        screen.queryByRole("dialog", { name: "Discard changes?" }),
      ).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      await user.keyboard("{Escape}");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});

// CAL-139 Contract, Blocks 1, 5 and 6 at the sheet (AC-2 through the form,
// AC-6, and the dirty check behind "Discard changes?"). The flight kind is
// "Kind 8" with the flight template - never a kind named "Flight(s)" (Block
// 0). MECHANICAL: the createEvent argument and the setOverride call are
// pinned exactly. The scope flow reuses CAL-025's measured budget, 15 s; the
// file's hooks are synchronous localStorage and mock resets.

const FLIGHT_KIND = kind(8, "Kind 8", { template: "flight" });
const FLIGHT_KINDS = snapshot([FLIGHT_KIND, GYM, MOVIES]);

describe("CAL-139 AC-2 through the sheet: From and To typed on a flight kind reach createEvent (Block 7)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  it("a new event on Kind 8, From SFO and To JFK typed: createEvent once with location JFK and details { from: SFO }", async () => {
    await zoned("America/Chicago", async () => {
      const { user, actions } = await openSheet(
        createTimed(oct(15, 14), oct(15, 15)),
        { kinds: FLIGHT_KINDS },
      );
      await user.type(title(), "Flight home");
      await user.type(screen.getByRole("textbox", { name: "From" }), "SFO");
      await user.type(screen.getByRole("textbox", { name: "To" }), "JFK");
      expect(screen.queryByRole("textbox", { name: "Location" })).toBeNull();
      await user.click(save());
      expect(actions.createEvent).toHaveBeenCalledTimes(1);
      expect(actions.createEvent.mock.calls[0]?.[0]).toStrictEqual({
        title: "Flight home",
        kindId: FLIGHT_KIND.id,
        startsAt: new Date("2026-10-15T19:00:00.000Z"),
        endsAt: new Date("2026-10-15T20:00:00.000Z"),
        allDay: false,
        location: "JFK",
        notes: null,
        origin: "manual",
        recurrence: null,
        captureJobId: null,
        startTz: "America/Chicago",
        endTz: "America/Chicago",
        details: { from: "SFO" },
      });
    });
  });

  it('an existing flight with only its From edited is dirty: Close asks "Discard changes?"', async () => {
    const flight = event({
      title: "Flight home",
      kindId: FLIGHT_KIND.id,
      location: "JFK",
      details: { from: "SFO" },
    });
    const { user, onClose } = await openSheet(edit(flight), {
      kinds: FLIGHT_KINDS,
    });
    const from = screen.getByRole("textbox", { name: "From" });
    expect(from).toHaveValue("SFO");
    await user.clear(from);
    await user.type(from, "OAK");
    await user.click(closeButton());
    await screen.findByRole("dialog", { name: "Discard changes?" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("an existing flight saved after an edit to From alone: updateEvent with { details: { from: OAK } }", async () => {
    const flight = event({
      title: "Flight home",
      kindId: FLIGHT_KIND.id,
      location: "JFK",
      details: { from: "SFO" },
    });
    const { user, actions } = await openSheet(edit(flight), {
      kinds: FLIGHT_KINDS,
    });
    const from = screen.getByRole("textbox", { name: "From" });
    await user.clear(from);
    await user.type(from, "OAK");
    await user.click(save());
    await waitFor(() => expect(actions.updateEvent).toHaveBeenCalledTimes(1));
    expect(actions.updateEvent.mock.calls[0]).toStrictEqual([
      flight.id,
      { details: { from: "OAK" } },
      UPDATED_AT,
    ]);
  });
});

describe("CAL-139 AC-6: one occurrence of a repeating flight edited to a different From (Block 6)", {
  timeout: SCOPE_FLOW_TIMEOUT_MS,
}, () => {
  const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const SERIES_TOKEN = "2026-11-02T09:00:00.000042+00:00";
  const nov = (date: number, hour = 0, minute = 0) =>
    new Date(2026, 10, date, hour, minute);

  const SERIES = event({
    title: "Commute flight",
    kindId: FLIGHT_KIND.id,
    location: "JFK",
    notes: null,
    details: { from: "SFO" },
    startsAt: nov(4, 9),
    endsAt: nov(4, 10, 30),
    recurrence: { freq: "weekly", until: null, tz: DEVICE_TZ },
    updatedAt: SERIES_TOKEN,
  });
  const OCCURRENCE: Event = {
    ...SERIES,
    startsAt: nov(18, 9),
    endsAt: nov(18, 10, 30),
    occurrenceDate: "2026-11-18",
    updatedAt: UPDATED_AT,
  };

  function fakeOverrides() {
    const row = (fields: Partial<EventOverride>): EventOverride => ({
      id: "20000000-0000-4000-8000-000000000001",
      eventId: SERIES.id,
      occurrenceDate: "2026-11-18",
      cancelled: false,
      title: null,
      kindId: null,
      startsAt: null,
      endsAt: null,
      allDay: null,
      location: null,
      notes: null,
      createdAt: STAMP,
      updatedAt: STAMP,
      ...fields,
    });
    return {
      setOverride: vi.fn<OverrideActions["setOverride"]>(
        async (_id, _date, fields) => ({
          status: "ok",
          row: row(fields as Partial<EventOverride>),
        }),
      ),
      cancelOccurrence: vi.fn<OverrideActions["cancelOccurrence"]>(
        async () => ({ status: "ok", row: row({ cancelled: true }) }),
      ),
      restoreOccurrence: vi.fn<OverrideActions["restoreOccurrence"]>(
        async (r) => ({ status: "ok", row: { ...r, cancelled: false } }),
      ),
    };
  }

  function FlightScopeHost(props: {
    actions: FakeActions;
    overrides: ReturnType<typeof fakeOverrides>;
    onClose: () => void;
  }): JSX.Element {
    const [request, setRequest] = useState<SheetRequest | null>(null);
    return (
      <>
        <button
          type="button"
          onClick={(e) =>
            setRequest({
              mode: "edit",
              event: OCCURRENCE,
              series: SERIES,
              opener: e.currentTarget,
            })
          }
        >
          Open
        </button>
        <EventSheet
          request={request}
          kinds={FLIGHT_KINDS}
          actions={props.actions}
          overrides={props.overrides}
          onClose={() => {
            props.onClose();
            setRequest(null);
          }}
        />
      </>
    );
  }

  async function editFromToOak(scope: string) {
    const user = userEvent.setup();
    const actions = fakeActions();
    const overrides = fakeOverrides();
    const onClose = vi.fn<() => void>();
    render(
      <MemoryRouter>
        <FlightScopeHost
          actions={actions}
          overrides={overrides}
          onClose={onClose}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("dialog", { name: "Edit event: Commute flight" });
    const from = screen.getByRole("textbox", { name: "From" });
    expect(from).toHaveValue("SFO");
    await user.clear(from);
    await user.type(from, "OAK");
    await user.click(save());
    const dialog = await screen.findByRole("alertdialog", {
      name: "Change which events?",
    });
    await user.click(within(dialog).getByRole("radio", { name: scope }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    return { actions, overrides };
  }

  it('"This event only": setOverride(series id, "2026-11-18", { details: { from: OAK } }) once, and the series is not written', async () => {
    const { actions, overrides } = await editFromToOak("This event only");
    expect(overrides.setOverride.mock.calls).toStrictEqual([
      [SERIES.id, "2026-11-18", { details: { from: "OAK" } }],
    ]);
    expect(actions.updateEvent).not.toHaveBeenCalled();
    expect(overrides.cancelOccurrence).not.toHaveBeenCalled();
  });
});

// CAL-152 Contract, Block 5, and the Design notes "Sheet header", "Viewer" and
// "Remove" (AC-1, AC-4, AC-5, AC-6 at the sheet). The sheet is handed its
// capture sources, the viewer's download, the Remove and the events snapshot
// as props, each a fake here. Strings are read out of the Design notes /
// voice.md "Screenshot" exactly. MECHANICAL: by role and name; the call
// counts; where focus is. Where focus lands in a REAL browser after Escape
// and after a finished Remove is also pinned by e2e/screenshot.spec.ts.

describe("CAL-152 the screenshot in the sheet (AC-1, AC-4, AC-5, AC-6, Block 5)", () => {
  const JOB = "c0ffee00-1234-4567-89ab-cdef01234567";
  const OTHER_JOB = "5d1e9f30-7a2b-4c6d-8e0f-1a2b3c4d5e6f";
  const PATH = `${JOB}.png`;
  const CAPTURED_AT = "2026-10-12T12:00:00.000001+00:00";

  const SHOT = {
    lineImage: "Captured from a screenshot, 12 Oct",
    lineText: "Captured from text, 12 Oct",
    view: "View screenshot",
    offline: "The screenshot needs a connection.",
    viewer: "Screenshot",
    alt: "Screenshot this event was captured from",
    removeScreenshot: "Remove screenshot",
    confirmTitle: "Remove the screenshot?",
    confirmOne: "The event stays. You can't undo this.",
    confirmTwoOthers:
      "The event stays. You can't undo this. It is also removed from 2 other events.",
    cancel: "Cancel",
    remove: "Remove",
    toast: "Removed the screenshot",
  } as const;

  const IMAGE_SOURCE: CaptureSource = { inputKind: "image", imagePath: PATH };
  const IMAGE_GONE: CaptureSource = { inputKind: "image", imagePath: null };
  const TEXT_SOURCE: CaptureSource = { inputKind: "text", imagePath: null };

  const FLIGHT = event({
    id: "10000000-0000-4000-8000-000000000011",
    title: "Flight to Tokyo",
    origin: "capture",
    captureJobId: JOB,
    createdAt: CAPTURED_AT,
  });
  const HOTEL = event({
    id: "10000000-0000-4000-8000-000000000012",
    title: "Hotel in Tokyo",
    origin: "capture",
    captureJobId: JOB,
    createdAt: CAPTURED_AT,
  });
  const TRAIN = event({
    id: "10000000-0000-4000-8000-000000000013",
    title: "Train to Kyoto",
    origin: "capture",
    captureJobId: JOB,
    createdAt: CAPTURED_AT,
  });
  const ELSEWHERE = event({
    id: "10000000-0000-4000-8000-000000000014",
    title: "Museum",
    origin: "capture",
    captureJobId: OTHER_JOB,
    createdAt: CAPTURED_AT,
  });

  type FakeSources = {
    remembered: Mock<CaptureSources["remembered"]>;
    lookup: Mock<CaptureSources["lookup"]>;
    imageRemoved: Mock<CaptureSources["imageRemoved"]>;
  };

  function fakeSources(
    remembered: CaptureSource | null,
    answer: CaptureSource | null | Promise<CaptureSource | null> = remembered,
  ): FakeSources {
    return {
      remembered: vi.fn<CaptureSources["remembered"]>(() => remembered),
      lookup: vi.fn<CaptureSources["lookup"]>(() => Promise.resolve(answer)),
      imageRemoved: vi.fn<CaptureSources["imageRemoved"]>(),
    };
  }

  const snapshotOf = (events: Event[]): Pick<EventsStore, "getSnapshot"> => {
    const snap = { status: "ready" as const, events };
    return { getSnapshot: () => snap };
  };

  let onLine: ReturnType<typeof deviceOnline>;
  function deviceOnline() {
    return vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  }

  beforeEach(() => {
    onLine = deviceOnline();
    let n = 0;
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => {
        n += 1;
        return `blob:http://localhost/object-${n}`;
      }),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  });

  /** One "Open <title>" button per event, each opening that event's sheet. */
  function ShotHost(props: {
    events: Event[];
    sources: CaptureSources;
    images: Pick<CaptureImagesRepo, "download">;
    removeScreenshot: RemoveScreenshot;
    snapshot: Pick<EventsStore, "getSnapshot">;
    onClose: () => void;
  }): JSX.Element {
    const [request, setRequest] = useState<SheetRequest | null>(null);
    return (
      <>
        {props.events.map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={(click) =>
              setRequest({
                mode: "edit",
                event: e,
                opener: click.currentTarget,
              })
            }
          >
            {`Open ${e.title}`}
          </button>
        ))}
        <EventSheet
          request={request}
          kinds={KINDS}
          actions={fakeActions()}
          onDelete={vi.fn()}
          captureSources={props.sources}
          images={props.images}
          removeScreenshot={props.removeScreenshot}
          events={props.snapshot}
          onClose={() => {
            props.onClose();
            setRequest(null);
          }}
        />
      </>
    );
  }

  function renderShot(
    options: {
      sources?: CaptureSources;
      events?: Event[];
      snapshot?: Event[];
      download?: Mock<CaptureImagesRepo["download"]>;
      remove?: Mock<RemoveScreenshot>;
      toasts?: boolean;
    } = {},
  ) {
    const user = userEvent.setup();
    const sources = options.sources ?? fakeSources(IMAGE_SOURCE);
    const events = options.events ?? [FLIGHT];
    const download =
      options.download ??
      vi.fn<CaptureImagesRepo["download"]>(
        async () =>
          ({
            status: "ok",
            blob: new Blob([Uint8Array.of(1, 2, 3)], { type: "image/png" }),
          }) satisfies DownloadResult,
      );
    const remove =
      options.remove ??
      vi.fn<RemoveScreenshot>(
        async () => ({ status: "removed" }) satisfies RemoveOutcome,
      );
    const onClose = vi.fn<() => void>();
    const host = (
      <ShotHost
        events={events}
        sources={sources}
        images={{ download }}
        removeScreenshot={remove}
        snapshot={snapshotOf(options.snapshot ?? events)}
        onClose={onClose}
      />
    );
    render(
      <MemoryRouter>
        {options.toasts ? (
          <ToastProvider>
            {host}
            <ToastHost />
          </ToastProvider>
        ) : (
          host
        )}
      </MemoryRouter>,
    );
    return { user, sources, download, remove, onClose };
  }

  async function openShot(
    user: ReturnType<typeof userEvent.setup>,
    e: Event = FLIGHT,
  ) {
    await user.click(screen.getByRole("button", { name: `Open ${e.title}` }));
    const dialog = screen.getByRole("dialog", {
      name: `Edit event: ${e.title}`,
    });
    // Let a lookup the sheet started on mount answer.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    return dialog;
  }

  const viewButton = (dialog: HTMLElement) =>
    within(dialog).getByRole("button", { name: SHOT.view });
  const queryViewButton = (dialog: HTMLElement) =>
    within(dialog).queryByRole("button", { name: SHOT.view });

  async function openViewer(
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
  ) {
    await user.click(viewButton(dialog));
    await screen.findByRole("img", { name: SHOT.alt });
    return screen.getByRole("dialog", { name: SHOT.viewer });
  }

  describe("what the header offers (AC-1, Design notes table)", () => {
    it('an image capture with a stored image, online: "Captured from a screenshot, 12 Oct" and a "View screenshot" button', async () => {
      const { user } = renderShot();
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(viewButton(dialog)).not.toHaveAttribute("aria-disabled", "true");
      expect(within(dialog).queryByText(SHOT.lineText)).toBeNull();
    });

    it("an image capture with no image stored: the screenshot line, and no button", async () => {
      const { user } = renderShot({ sources: fakeSources(IMAGE_GONE) });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
    });

    it("a text capture: v1's line, unchanged, and no button", async () => {
      const { user } = renderShot({ sources: fakeSources(TEXT_SOURCE) });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineText)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
      expect(within(dialog).queryByText(SHOT.lineImage)).toBeNull();
    });

    it("a job not known yet (nothing remembered, the lookup finds nothing): v1's text line, and no button", async () => {
      const { user } = renderShot({ sources: fakeSources(null, null) });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineText)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
    });

    it("a capture with no job id: v1's line, and no lookup at all", async () => {
      const sources = fakeSources(IMAGE_SOURCE);
      const orphan = event({
        title: "Orphan",
        origin: "capture",
        captureJobId: null,
        createdAt: CAPTURED_AT,
      });
      const { user } = renderShot({ sources, events: [orphan] });
      const dialog = await openShot(user, orphan);
      expect(within(dialog).getByText(SHOT.lineText)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
      expect(sources.lookup).not.toHaveBeenCalled();
    });

    it("a manual event: no capture line, no button, no lookup", async () => {
      const sources = fakeSources(IMAGE_SOURCE);
      const { user } = renderShot({ sources, events: [DENTIST] });
      const dialog = await openShot(user, DENTIST);
      expect(within(dialog).queryByText(/^Captured from/)).toBeNull();
      expect(queryViewButton(dialog)).toBeNull();
      expect(sources.lookup).not.toHaveBeenCalled();
    });

    it("online, the lookup runs once on mount, for this event's job", async () => {
      const sources = fakeSources(IMAGE_SOURCE);
      const { user } = renderShot({ sources });
      await openShot(user);
      expect(sources.lookup.mock.calls).toStrictEqual([[JOB]]);
    });

    it("the remembered answer shows at once, before the lookup has answered", async () => {
      const never = new Promise<CaptureSource | null>(() => {});
      const { user } = renderShot({
        sources: fakeSources(IMAGE_SOURCE, never),
      });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(viewButton(dialog)).toBeInTheDocument();
    });

    it("the lookup's answer replaces what was remembered: the line and button just appear, and focus stays on Close", async () => {
      let answer: (value: CaptureSource | null) => void = () => {};
      const later = new Promise<CaptureSource | null>((resolve) => {
        answer = resolve;
      });
      const { user } = renderShot({
        sources: fakeSources(TEXT_SOURCE, later),
      });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineText)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
      await act(async () => {
        answer(IMAGE_SOURCE);
      });
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(viewButton(dialog)).toBeInTheDocument();
      expect(
        within(dialog).getByRole("button", { name: "Close" }),
      ).toHaveFocus();
    });

    it("a lookup answering 'no image any more' takes the remembered button away", async () => {
      const { user } = renderShot({
        sources: fakeSources(IMAGE_SOURCE, IMAGE_GONE),
      });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
    });

    it("DOM order in the header: Close, Delete, View screenshot, then Title (Tab order)", async () => {
      const { user } = renderShot();
      const dialog = await openShot(user);
      const order = [
        within(dialog).getByRole("button", { name: "Close" }),
        within(dialog).getByRole("button", { name: `Delete ${FLIGHT.title}` }),
        viewButton(dialog),
        within(dialog).getByRole("textbox", { name: "Title" }),
      ];
      for (let i = 1; i < order.length; i++) {
        const before = order[i - 1] as HTMLElement;
        const after = order[i] as HTMLElement;
        expect(
          before.compareDocumentPosition(after) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          `${before.getAttribute("aria-label") ?? before.textContent} before ${after.getAttribute("aria-label") ?? after.textContent}`,
        ).toBeTruthy();
      }
      expect(viewButton(dialog).getAttribute("tabindex")).not.toBe("-1");
    });
  });

  describe("offline (AC-5, Design notes table)", () => {
    it('the remembered image shows the button aria-disabled, described by a visible "The screenshot needs a connection."; no lookup', async () => {
      onLine.mockReturnValue(false);
      const sources = fakeSources(IMAGE_SOURCE);
      const { user } = renderShot({ sources });
      const dialog = await openShot(user);
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      const button = viewButton(dialog);
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(SHOT.offline);
      expect(within(dialog).getByText(SHOT.offline)).toBeVisible();
      expect(sources.lookup).not.toHaveBeenCalled();
    });

    it("pressing the disabled button opens nothing", async () => {
      onLine.mockReturnValue(false);
      const { user, download } = renderShot();
      const dialog = await openShot(user);
      await user.click(viewButton(dialog));
      expect(screen.queryByRole("dialog", { name: SHOT.viewer })).toBeNull();
      expect(download).not.toHaveBeenCalled();
    });

    it("the connection returning runs the lookup once, and the button is enabled", async () => {
      onLine.mockReturnValue(false);
      const sources = fakeSources(IMAGE_SOURCE);
      const { user } = renderShot({ sources });
      const dialog = await openShot(user);
      expect(sources.lookup).not.toHaveBeenCalled();
      onLine.mockReturnValue(true);
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      expect(sources.lookup.mock.calls).toStrictEqual([[JOB]]);
      expect(viewButton(dialog)).not.toHaveAttribute("aria-disabled", "true");
      expect(within(dialog).queryByText(SHOT.offline)).toBeNull();
    });
  });

  describe("the viewer from the sheet (AC-6, Block 5)", () => {
    it("View screenshot opens the viewer as a sibling of the sheet, not inside it, and downloads the job's path", async () => {
      const { user, download } = renderShot();
      const dialog = await openShot(user);
      const viewer = await openViewer(user, dialog);
      expect(dialog.contains(viewer)).toBe(false);
      expect(download.mock.calls).toStrictEqual([[PATH]]);
    });

    it("Escape closes the viewer, not the sheet, and focus returns to View screenshot", async () => {
      const { user, onClose } = renderShot();
      const dialog = await openShot(user);
      await openViewer(user, dialog);
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: SHOT.viewer })).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: /Edit event/ })).toBe(dialog);
      expect(viewButton(dialog)).toHaveFocus();
    });

    it("an edited form stays edited through the viewer, and no Discard changes? is asked", async () => {
      const { user } = renderShot();
      const dialog = await openShot(user);
      await user.clear(title());
      await user.type(title(), "Flight to Osaka");
      await openViewer(user, dialog);
      await user.keyboard("{Escape}");
      expect(title()).toHaveValue("Flight to Osaka");
      expect(
        screen.queryByRole("dialog", { name: "Discard changes?" }),
      ).toBeNull();
    });
  });

  describe("Remove from the sheet (AC-4, Block 5)", () => {
    it("the confirmation counts the OTHER live events of this capture from the snapshot: two others", async () => {
      const { user } = renderShot({
        snapshot: [FLIGHT, HOTEL, TRAIN, ELSEWHERE, DENTIST],
      });
      const dialog = await openShot(user);
      await openViewer(user, dialog);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      const confirm = screen.getByRole("alertdialog", {
        name: SHOT.confirmTitle,
      });
      expect(
        within(confirm).getByText(SHOT.confirmTwoOthers, { exact: true }),
      ).toBeInTheDocument();
    });

    it("this event alone in the snapshot: the one-event body", async () => {
      const { user } = renderShot({ snapshot: [FLIGHT, ELSEWHERE] });
      const dialog = await openShot(user);
      await openViewer(user, dialog);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      const confirm = screen.getByRole("alertdialog", {
        name: SHOT.confirmTitle,
      });
      expect(
        within(confirm).getByText(SHOT.confirmOne, { exact: true }),
      ).toBeInTheDocument();
    });

    it("confirmed: removeScreenshot(job, path), imageRemoved(job), the line stays with no button, the viewer closes, focus on the sheet's Close, the status toast", async () => {
      const sources = fakeSources(IMAGE_SOURCE);
      const { user, remove } = renderShot({ sources, toasts: true });
      const dialog = await openShot(user);
      await openViewer(user, dialog);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      await user.click(
        within(
          screen.getByRole("alertdialog", { name: SHOT.confirmTitle }),
        ).getByRole("button", { name: SHOT.remove }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: SHOT.viewer })).toBeNull(),
      );
      expect(remove.mock.calls).toStrictEqual([[JOB, PATH]]);
      expect(sources.imageRemoved.mock.calls).toStrictEqual([[JOB]]);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(queryViewButton(dialog)).toBeNull();
      expect(
        within(dialog).getByRole("button", { name: "Close" }),
      ).toHaveFocus();
      const status = screen
        .getAllByRole("status")
        .find((s) => s.textContent?.includes(SHOT.toast));
      expect(status).toHaveTextContent(SHOT.toast);
    });

    it("confirmed with no toast provider: no toast and nothing throws", async () => {
      const { user } = renderShot();
      const dialog = await openShot(user);
      await openViewer(user, dialog);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      await user.click(
        within(
          screen.getByRole("alertdialog", { name: SHOT.confirmTitle }),
        ).getByRole("button", { name: SHOT.remove }),
      );
      await waitFor(() => expect(queryViewButton(dialog)).toBeNull());
      expect(screen.queryByText(SHOT.toast)).toBeNull();
    });

    it("cancelled: nothing changes - no remove, no imageRemoved, the viewer and the button stay", async () => {
      const sources = fakeSources(IMAGE_SOURCE);
      const { user, remove } = renderShot({ sources });
      const dialog = await openShot(user);
      await openViewer(user, dialog);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      await user.click(
        within(
          screen.getByRole("alertdialog", { name: SHOT.confirmTitle }),
        ).getByRole("button", { name: SHOT.cancel }),
      );
      expect(remove).not.toHaveBeenCalled();
      expect(sources.imageRemoved).not.toHaveBeenCalled();
      expect(
        screen.getByRole("dialog", { name: SHOT.viewer }),
      ).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(viewButton(dialog)).toBeInTheDocument();
    });

    it("after a Remove, another event from the same capture opens with no View screenshot, even before its lookup answers", async () => {
      // The server's state, as a capture_jobs row: the Remove clears it.
      let serverPath: string | null = PATH;
      const get = vi.fn<CaptureJobsRepo["get"]>(async (id) => ({
        status: "ok",
        row: { id, inputKind: "image", imagePath: serverPath },
      }));
      const items = new Map<string, string>();
      const storage = {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => {
          items.set(k, v);
        },
        removeItem: (k: string) => {
          items.delete(k);
        },
      };
      // A computed specifier: Vite resolves a literal one when it transforms
      // the file, which would fail the whole file while the module is absent.
      const captureSourceModule = "./captureSource";
      const { createCaptureSources } = (await import(
        /* @vite-ignore */ captureSourceModule
      )) as typeof import("./captureSource");
      const sources = createCaptureSources({ get }, storage);
      const remove = vi.fn<RemoveScreenshot>(async () => {
        serverPath = null;
        return { status: "removed" };
      });
      const { user } = renderShot({
        sources,
        events: [FLIGHT, HOTEL],
        remove,
      });

      const first = await openShot(user, FLIGHT);
      await openViewer(user, first);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      await user.click(
        within(
          screen.getByRole("alertdialog", { name: SHOT.confirmTitle }),
        ).getByRole("button", { name: SHOT.remove }),
      );
      await waitFor(() => expect(queryViewButton(first)).toBeNull());
      await user.click(within(first).getByRole("button", { name: "Close" }));

      // The lookup for the second sheet never answers: what it shows is
      // what this device remembered after the Remove.
      get.mockImplementation(() => new Promise(() => {}));
      const second = await openShot(user, HOTEL);
      expect(within(second).getByText(SHOT.lineImage)).toBeInTheDocument();
      expect(queryViewButton(second)).toBeNull();
    });

    it("a lookup still in flight when the Remove finishes does not bring View screenshot back when its old answer arrives (R-2)", async () => {
      type Answer = Awaited<ReturnType<CaptureJobsRepo["get"]>>;
      let answer: (value: Answer) => void = () => {};
      const get = vi.fn<CaptureJobsRepo["get"]>(
        () =>
          new Promise<Answer>((resolve) => {
            answer = resolve;
          }),
      );
      // Remembered from an earlier open, so the button is there while the
      // lookup is still waiting.
      const items = new Map([
        [`cc.captureSource.${JOB}`, JSON.stringify(IMAGE_SOURCE)],
      ]);
      const storage = {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => {
          items.set(k, v);
        },
        removeItem: (k: string) => {
          items.delete(k);
        },
      };
      const captureSourceModule = "./captureSource";
      const { createCaptureSources } = (await import(
        /* @vite-ignore */ captureSourceModule
      )) as typeof import("./captureSource");
      const { user, remove } = renderShot({
        sources: createCaptureSources({ get }, storage),
      });

      const dialog = await openShot(user);
      expect(get.mock.calls).toStrictEqual([[JOB]]);
      await openViewer(user, dialog);
      await user.click(
        screen.getByRole("button", { name: SHOT.removeScreenshot }),
      );
      await user.click(
        within(
          screen.getByRole("alertdialog", { name: SHOT.confirmTitle }),
        ).getByRole("button", { name: SHOT.remove }),
      );
      await waitFor(() => expect(queryViewButton(dialog)).toBeNull());
      expect(remove.mock.calls).toStrictEqual([[JOB, PATH]]);

      // The row as it was read before the Remove cleared it.
      await act(async () => {
        answer({
          status: "ok",
          row: { id: JOB, inputKind: "image", imagePath: PATH },
        });
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(get).toHaveBeenCalledTimes(1);
      expect(
        queryViewButton(dialog),
        "View screenshot after the old answer arrived",
      ).toBeNull();
      expect(within(dialog).getByText(SHOT.lineImage)).toBeInTheDocument();
    });
  });
});
