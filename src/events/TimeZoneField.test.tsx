import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type JSX, useState } from "react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import type { ReviewZones } from "../capture/proposalZones";
import type { EventFormValue } from "../domain/eventForm";
import { parseCss } from "../test/css";
import formStyles from "./EventForm.module.css";
import { TimeZoneField } from "./TimeZoneField";

// CAL-123 Contract, Block 4 (AC-1, AC-2, AC-3; time-zones.md "The Time zone
// group in the event form", "Locked"). MECHANICAL: the button, the region,
// the checkbox, the lock and the sentence are pinned exactly as Block 4 gives
// them. SETTLED: every zone label is read out of Blocks 4 and 5 (and CAL-165's
// rows: "Tokyo · GMT+9", "New York · GMT-5"), never derived here; the
// combobox's own keys are CAL-165's tests' and are only used, not re-tested.
//
// The device zone is set per test with `onDevice`, which asserts the switch
// took (Block 8), and restored to the NAME in force before after each test
// (never by deleting TZ; ConfirmPage.test.tsx's inZone). The group is driven
// through a host that keeps the value in state, so a change is observed both
// as the onChange argument and as what the group then shows.
//
// Budget: each test opens at most two full zone lists (418 ids). Measured in
// RED (see the story's handoff); the explicit timeout below is for the
// instrumented coverage run, and the afterEach that restores the zone (a
// synchronous assignment) carries the same budget.

// The cost is the zone list each opened field builds from the runtime's ids
// (418 on Node 24.19.0, ICU 78.3): 15 s at that size, scaled with the list and
// never below 15 s. The slowest case measured 315 ms locally under --coverage.
const TIMEOUT_MS =
  15_000 * Math.max(1, Intl.supportedValuesOf("timeZone").length / 418);

const CHICAGO = "America/Chicago";
const TOKYO = "Asia/Tokyo";
const NEW_YORK = "America/New_York";
const LA = "America/Los_Angeles";
const LOCKED_TEXT = "A repeating event keeps its time zone.";
const SAME = "Same time zone for start and end";

const BEFORE =
  process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Put the process (the device) in `tz` and assert it took. */
function onDevice(tz: string): void {
  process.env.TZ = tz;
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
}

afterEach(() => {
  process.env.TZ = BEFORE;
  vi.useRealTimers();
  vi.restoreAllMocks();
}, TIMEOUT_MS);

/** Block 1's example: 10 December 2026, 14:00 to 15:00, both zones Chicago. */
function value(extra: Partial<EventFormValue> = {}): EventFormValue {
  return {
    title: "Call",
    kindId: null,
    allDay: false,
    startDate: "2026-12-10",
    startTime: "14:00",
    endDate: "2026-12-10",
    endTime: "15:00",
    location: "",
    notes: "",
    repeat: "none",
    repeatEnds: "never",
    repeatUntil: "",
    startTz: CHICAGO,
    endTz: CHICAGO,
    ...extra,
  };
}

/** CAL-158 Block 5: what the review screen passes. */
type Review = Pick<ReviewZones, "startMark" | "endMark" | "found">;

function setup(
  initial: EventFormValue,
  options: { locked?: boolean; review?: Review } = {},
) {
  const onChange: Mock<(next: EventFormValue) => void> = vi.fn();
  function Host(): JSX.Element {
    const [current, setCurrent] = useState(initial);
    return (
      <TimeZoneField
        value={current}
        locked={options.locked}
        review={options.review}
        onChange={(next: EventFormValue) => {
          onChange(next);
          setCurrent(next);
        }}
      />
    );
  }
  const view = render(<Host />);
  return { user: userEvent.setup(), onChange, container: view.container };
}

const toggle = () => screen.getByRole("button", { name: /^Time zone/ });
const region = () => screen.getByRole("group", { name: "Time zone" });
const startField = () =>
  screen.getByRole("combobox", { name: "Start time zone" });
const endField = () => screen.getByRole("combobox", { name: "End time zone" });
const sameBox = () => screen.getByRole("checkbox", { name: SAME });

describe("TimeZoneField: collapsed on the device's zone (CAL-123 AC-1, Block 4)", {
  timeout: TIMEOUT_MS,
}, () => {
  it('both zones the device\'s: one button, type="button", named exactly "Time zone: Chicago · GMT-6", aria-expanded="false", no aria-controls, and no region', () => {
    onDevice(CHICAGO);
    setup(value());
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    const button = toggle();
    expect(button).toHaveAccessibleName("Time zone: Chicago · GMT-6");
    expect(button).toHaveTextContent("Time zone: Chicago · GMT-6", {
      normalizeWhitespace: false,
    });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).not.toHaveAttribute("aria-controls");
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("a value with no zones of its own is on the device's clock: collapsed, labelled with the device zone", () => {
    onDevice(CHICAGO);
    setup(value({ startTz: null, endTz: undefined }));
    expect(toggle()).toHaveAccessibleName("Time zone: Chicago · GMT-6");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("the label is the start zone at the start instant: Los Angeles on a device there reads GMT-8 on 10 December and GMT-7 on 10 July", () => {
    onDevice(LA);
    setup(value({ startTz: LA, endTz: LA }));
    expect(toggle()).toHaveAccessibleName("Time zone: Los Angeles · GMT-8");
    cleanup();
    setup(
      value({
        startDate: "2026-07-10",
        endDate: "2026-07-10",
        startTz: LA,
        endTz: LA,
      }),
    );
    expect(toggle()).toHaveAccessibleName("Time zone: Los Angeles · GMT-7");
  });

  it("an all-day value renders nothing, where the same value timed renders the button", () => {
    onDevice(CHICAGO);
    setup(value());
    expect(toggle()).toBeInTheDocument();
    const allDay = setup(value({ allDay: true }));
    expect(allDay.container).toBeEmptyDOMElement();
    expect(screen.getAllByRole("button", { name: /^Time zone/ })).toHaveLength(
      1,
    );
  });

  it("an invalid start instant (a cleared date) labels the zone at the current time: GMT-5 in July, where a valid December start reads GMT-6", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-15T17:00:00.000Z"));
    onDevice(CHICAGO);
    setup(value());
    expect(toggle()).toHaveAccessibleName("Time zone: Chicago · GMT-6");
    cleanup();
    setup(value({ startDate: "" }));
    expect(toggle()).toHaveAccessibleName("Time zone: Chicago · GMT-5");
  });

  it("with no usable device zone, a side with no zone of its own renders nothing, where both sides with a zone render the group", () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(
      Intl.DateTimeFormat.prototype,
      "resolvedOptions",
    ).mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone: "" };
    });
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("");
    const named = setup(value({ startTz: TOKYO, endTz: TOKYO }));
    expect(named.container).not.toBeEmptyDOMElement();
    expect(toggle()).toBeInTheDocument();
    const unnamed = setup(value({ startTz: TOKYO, endTz: null }));
    expect(unnamed.container).toBeEmptyDOMElement();
  });
});

describe("TimeZoneField: the disclosure (CAL-123 AC-1, Block 4)", {
  timeout: TIMEOUT_MS,
}, () => {
  it('a click expands: the text becomes "Time zone", aria-expanded="true", aria-controls names the region; a second click collapses', async () => {
    onDevice(CHICAGO);
    const { user, onChange } = setup(value());
    await user.click(toggle());
    const button = toggle();
    expect(button).toHaveAccessibleName("Time zone");
    expect(button).toHaveTextContent(/^Time zone$/);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const group = region();
    expect(group.id).not.toBe("");
    expect(button).toHaveAttribute("aria-controls", group.id);
    expect(button).not.toHaveAttribute("aria-disabled");
    await user.click(button);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveAccessibleName("Time zone: Chicago · GMT-6");
    expect(screen.queryByRole("group")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("expanded, the region holds in DOM order the Start time zone combobox (the start zone's label) and the checked native checkbox, and no End time zone field", async () => {
    onDevice(CHICAGO);
    const { user } = setup(value());
    await user.click(toggle());
    const group = region();
    const start = within(group).getByRole("combobox", {
      name: "Start time zone",
    });
    const same = within(group).getByRole("checkbox", { name: SAME });
    expect(start).toHaveValue("Chicago · GMT-6");
    expect(same.tagName).toBe("INPUT");
    expect(same).toHaveAttribute("type", "checkbox");
    expect(same).toBeChecked();
    expect(
      start.compareDocumentPosition(same) & Node.DOCUMENT_POSITION_FOLLOWING,
      "the checkbox follows the start field",
    ).toBeTruthy();
    expect(
      screen.queryByRole("combobox", { name: "End time zone" }),
    ).toBeNull();
    expect(screen.queryByText(LOCKED_TEXT)).toBeNull();
  });

  it("zones equal to each other but not the device's: expanded on mount, the checkbox checked, collapse refused (aria-disabled, a click changes nothing)", async () => {
    onDevice(CHICAGO);
    const { user, onChange } = setup(value({ startTz: TOKYO, endTz: TOKYO }));
    const button = toggle();
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAccessibleName("Time zone");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(startField()).toHaveValue("Tokyo · GMT+9");
    expect(sameBox()).toBeChecked();
    expect(
      screen.queryByRole("combobox", { name: "End time zone" }),
    ).toBeNull();
    await user.click(button);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(region()).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("zones that differ from each other: expanded on mount, the checkbox unchecked, the End time zone field after it showing the end zone", () => {
    onDevice(CHICAGO);
    setup(value({ startTz: CHICAGO, endTz: NEW_YORK }));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveAttribute("aria-disabled", "true");
    const same = sameBox();
    expect(same).not.toBeChecked();
    const end = endField();
    expect(end).toHaveValue("New York · GMT-5");
    expect(startField()).toHaveValue("Chicago · GMT-6");
    expect(
      same.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING,
      "the end field follows the checkbox",
    ).toBeTruthy();
    expect(region().contains(end)).toBe(true);
  });
});

// R-1 (story ## Regressions): the instant the End time zone field's label is
// read at. Labels are read out (Block 5, CAL-165's rows; R-1's "New York ·
// GMT-4" for 9 March 2026), never derived here.
describe("TimeZoneField: the End time zone field is labelled at the end instant (CAL-123 AC-1, Block 4; R-1)", {
  timeout: TIMEOUT_MS,
}, () => {
  it("zones that differ and a cleared end date: the End time zone field still renders, labelled with the end zone at the current time (GMT-4 in July), and nothing throws", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-15T17:00:00.000Z"));
    onDevice(CHICAGO);
    setup(
      value({
        startTime: "10:05",
        endDate: "",
        endTime: "18:40",
        startTz: LA,
        endTz: NEW_YORK,
      }),
    );
    expect(sameBox()).not.toBeChecked();
    expect(endField()).toHaveValue("New York · GMT-4");
    expect(startField()).toHaveValue("Los Angeles · GMT-8");
  });

  it("an event from 7 to 9 March 2026 (clocks change on 8 March) reads the end zone at the end instant, New York · GMT-4, and the start zone at the start instant, Los Angeles · GMT-8", () => {
    onDevice(CHICAGO);
    setup(
      value({
        startDate: "2026-03-07",
        startTime: "10:05",
        endDate: "2026-03-09",
        endTime: "18:40",
        startTz: LA,
        endTz: NEW_YORK,
      }),
    );
    expect(sameBox()).not.toBeChecked();
    expect(endField()).toHaveValue("New York · GMT-4");
    expect(startField()).toHaveValue("Los Angeles · GMT-8");
  });
});

describe("TimeZoneField: changing the zones (CAL-123 AC-2, AC-3, Block 4)", {
  timeout: TIMEOUT_MS,
}, () => {
  it("AC-2: with the checkbox ticked, Tokyo chosen in Start time zone calls onChange with both zones Tokyo and the four strings unchanged; collapse is then refused", async () => {
    onDevice(CHICAGO);
    const initial = value();
    const { user, onChange } = setup(initial);
    await user.click(toggle());
    await user.tab();
    expect(startField()).toHaveFocus();
    await user.keyboard("tok{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      ...initial,
      startTz: TOKYO,
      endTz: TOKYO,
    });
    expect(startField()).toHaveValue("Tokyo · GMT+9");
    expect(toggle()).toHaveAttribute("aria-disabled", "true");
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("AC-3: unticking calls nothing and shows End time zone at the start zone; New York chosen there changes only the end zone", async () => {
    onDevice(CHICAGO);
    const initial = value({ startTz: TOKYO, endTz: TOKYO });
    const { user, onChange } = setup(initial);
    await user.click(sameBox());
    expect(sameBox()).not.toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
    expect(endField()).toHaveValue("Tokyo · GMT+9");
    await user.tab();
    expect(endField()).toHaveFocus();
    await user.keyboard("new y{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      ...initial,
      endTz: NEW_YORK,
    });
    expect(startField()).toHaveValue("Tokyo · GMT+9");
    expect(endField()).toHaveValue("New York · GMT-5");
  });

  it("with the checkbox unticked, a start zone chosen changes only the start zone", async () => {
    onDevice(CHICAGO);
    const initial = value({ startTz: CHICAGO, endTz: NEW_YORK });
    const { user, onChange } = setup(initial);
    // Focus by Tab, as a keyboard user arrives: the button, then the field.
    await user.tab();
    await user.tab();
    expect(startField()).toHaveFocus();
    await user.keyboard("tok{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ ...initial, startTz: TOKYO });
  });

  it("ticking with the zones different calls onChange with the end zone set to the start zone, and hides End time zone; ticking with them equal calls nothing", async () => {
    onDevice(CHICAGO);
    const initial = value({ startTz: TOKYO, endTz: NEW_YORK });
    const { user, onChange } = setup(initial);
    await user.click(sameBox());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ ...initial, endTz: TOKYO });
    expect(sameBox()).toBeChecked();
    expect(
      screen.queryByRole("combobox", { name: "End time zone" }),
    ).toBeNull();

    // Equal zones: untick then tick again changes no value.
    await user.click(sameBox());
    await user.click(sameBox());
    expect(sameBox()).toBeChecked();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("Tab with the start field's list open moves focus to the checkbox and calls nothing (the Tab order the design pins)", async () => {
    onDevice(CHICAGO);
    const { user, onChange } = setup(value({ startTz: TOKYO, endTz: TOKYO }));
    await user.click(startField());
    expect(startField()).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(sameBox()).toHaveFocus();
    expect(startField()).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("TimeZoneField: locked, for an occurrence of a series (CAL-123 Block 4; time-zones.md Locked)", {
  timeout: TIMEOUT_MS,
}, () => {
  it("unlocked, a click on the checkbox calls onChange; locked, the same click leaves it unchecked and calls nothing", async () => {
    onDevice(CHICAGO);
    const initial = value({ startTz: TOKYO, endTz: NEW_YORK });
    const free = setup(initial);
    await free.user.click(sameBox());
    expect(free.onChange).toHaveBeenCalledTimes(1);
    cleanup();

    const locked = setup(initial, { locked: true });
    expect(sameBox()).not.toBeChecked();
    await locked.user.click(sameBox());
    expect(sameBox()).not.toBeChecked();
    sameBox().focus();
    await locked.user.keyboard(" ");
    expect(sameBox()).not.toBeChecked();
    expect(locked.onChange).not.toHaveBeenCalled();
    expect(endField()).toHaveValue("New York · GMT-5");
  });

  it("zones that differ: both comboboxes and the checkbox are aria-disabled, the comboboxes read-only, the checkbox not disabled (it stays in the Tab order); each is described by the sentence, the region's last element", () => {
    onDevice(CHICAGO);
    setup(value({ startTz: TOKYO, endTz: NEW_YORK }), { locked: true });
    const group = region();
    const sentence = within(group).getByText(LOCKED_TEXT);
    expect(sentence.tagName).toBe("P");
    expect(group.lastElementChild).toBe(sentence);
    expect(sentence).not.toHaveAttribute("aria-live");
    expect(sentence).not.toHaveAttribute("role");
    expect(sentence.id).not.toBe("");
    for (const field of [startField(), endField()]) {
      expect(field).toHaveAttribute("aria-disabled", "true");
      expect(field).toHaveAttribute("readonly");
      expect(field).toHaveAccessibleDescription(LOCKED_TEXT);
      expect(
        (field.getAttribute("aria-describedby") ?? "").split(" "),
      ).toContain(sentence.id);
    }
    const same = sameBox();
    expect(same).toHaveAttribute("aria-disabled", "true");
    expect(same).not.toBeDisabled();
    expect(same).not.toHaveAttribute("tabindex", "-1");
    expect(same).not.toBeChecked();
    expect(same).toHaveAccessibleDescription(LOCKED_TEXT);
    expect(startField()).toHaveValue("Tokyo · GMT+9");
  });

  it("zones equal to each other: the checkbox stays checked and there is no End time zone field", () => {
    onDevice(CHICAGO);
    setup(value({ startTz: TOKYO, endTz: TOKYO }), { locked: true });
    expect(sameBox()).toBeChecked();
    expect(sameBox()).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("combobox", { name: "End time zone" }),
    ).toBeNull();
    expect(startField()).toHaveAttribute("aria-disabled", "true");
  });

  it("the disclosure is not locked: on the device's zone it is collapsed with no sentence, and a click expands it to the locked fields and the sentence", async () => {
    onDevice(CHICAGO);
    const { user, onChange } = setup(value(), { locked: true });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByText(LOCKED_TEXT)).toBeNull();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(startField()).toHaveAttribute("aria-disabled", "true");
    expect(within(region()).getByText(LOCKED_TEXT)).toBeInTheDocument();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a locked start field, focused and typed into with Enter, changes nothing", async () => {
    onDevice(CHICAGO);
    const { user, onChange } = setup(value({ startTz: TOKYO, endTz: TOKYO }), {
      locked: true,
    });
    await user.click(startField());
    expect(startField()).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("seo{ArrowDown}{Enter}");
    expect(startField()).toHaveValue("Tokyo · GMT+9");
    expect(onChange).not.toHaveBeenCalled();
  });
});

// CAL-158 Contract, Block 5 (AC-1, AC-4, AC-7). MECHANICAL: when the group
// opens, the checkbox's first state, and the marks' markup and wiring, exactly
// as Block 5 gives them. The device is in Chicago throughout; the labels are
// the rows above ("Chicago · GMT-6").
const LOW = "Not sure about this — check it";
const ASSUMED = "Not found in the text — using your time zone";

const review = (extra: Partial<Review> = {}): Review => ({
  startMark: null,
  endMark: null,
  found: true,
  ...extra,
});

/** The helper texts an input is described by, in the order it names them. */
const describedBy = (input: HTMLElement): (string | null)[] =>
  (input.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map((id) => document.getElementById(id)?.textContent ?? null);

/** The nearest data-state around a control, inside the region only. */
const markOf = (control: HTMLElement): string | null => {
  const wrapper = control.closest("[data-state]");
  return wrapper !== null && region().contains(wrapper)
    ? wrapper.getAttribute("data-state")
    : null;
};

describe("CAL-158 TimeZoneField: when a review opens the group (AC-1, AC-4, AC-7, Block 5)", {
  timeout: TIMEOUT_MS,
}, () => {
  it("a captured zone equal to the device's: open at first, and the owner may close it", async () => {
    onDevice(CHICAGO);
    const { user } = setup(value(), { review: review() });
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).not.toHaveAttribute("aria-disabled");
    expect(markOf(startField())).toBeNull();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveAccessibleName("Time zone: Chicago · GMT-6");
  });

  it.each<[string, Partial<Review>]>([
    ["the start marked", { startMark: "assumed" }],
    ["the end marked", { endMark: "assumed" }],
  ])("nothing found, %s: open at first", (_label, marks) => {
    onDevice(CHICAGO);
    setup(value(), { review: review({ found: false, ...marks }) });
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("nothing found and nothing marked: collapsed, as with no review", () => {
    onDevice(CHICAGO);
    setup(value(), { review: review({ found: false }) });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveAccessibleName("Time zone: Chicago · GMT-6");
  });

  it("equal zones with one mark on both sides: the box is ticked and one field shows", () => {
    onDevice(CHICAGO);
    setup(value(), {
      review: review({
        startMark: "assumed",
        endMark: "assumed",
        found: false,
      }),
    });
    expect(sameBox()).toBeChecked();
    expect(markOf(startField())).toBe("assumed");
    expect(
      screen.queryByRole("combobox", { name: "End time zone" }),
    ).toBeNull();
  });

  it("equal zones with different marks: the box is not ticked, both fields show, only the second is marked", () => {
    onDevice(CHICAGO);
    setup(value(), { review: review({ endMark: "assumed" }) });
    expect(sameBox()).not.toBeChecked();
    expect(startField()).toHaveValue("Chicago · GMT-6");
    expect(endField()).toHaveValue("Chicago · GMT-6");
    expect(markOf(startField())).toBeNull();
    expect(markOf(endField())).toBe("assumed");
  });
});

describe("CAL-158 TimeZoneField: a marked side (AC-4, AC-7, Block 5; time-zones.md, On the review screen)", {
  timeout: TIMEOUT_MS,
}, () => {
  it("a low start and an assumed end: each field's <div data-state> holds the field and its helper, and the field is described by it", () => {
    onDevice(CHICAGO);
    setup(value({ startTz: LA }), {
      review: review({ startMark: "low", endMark: "assumed" }),
    });
    for (const [input, state, text] of [
      [startField(), "low", LOW],
      [endField(), "assumed", ASSUMED],
    ] as const) {
      const wrapper = input.closest("[data-state]") as HTMLElement;
      expect(wrapper.tagName).toBe("DIV");
      expect(wrapper).toHaveAttribute("data-state", state);
      expect(region().contains(wrapper)).toBe(true);
      expect(within(wrapper).getAllByRole("combobox")).toStrictEqual([input]);
      const helper = within(wrapper).getByText(text);
      expect(helper.tagName).toBe("P");
      expect(helper.id).not.toBe("");
      expect(helper).toHaveClass(formStyles.helper ?? "no .helper class");
      expect(input).toHaveAttribute("aria-describedby", helper.id);
      // A warning, never an error or an announcement.
      expect(input).not.toHaveAttribute("aria-invalid");
      expect(helper).not.toHaveAttribute("aria-live");
      expect(helper).not.toHaveAttribute("role");
    }
    // The checkbox is neither side's, and is described by neither.
    expect(markOf(sameBox())).toBeNull();
    expect(sameBox()).not.toHaveAttribute("aria-describedby");
  });

  it("the warning glyph follows the label's text inside a marked field's label, hidden from the name; an unmarked field has none", () => {
    onDevice(CHICAGO);
    // startField() and endField() match the exact names, glyph or not.
    setup(value({ startTz: LA, endTz: NEW_YORK }), {
      review: review({ startMark: "low" }),
    });
    const label = within(region()).getByText("Start time zone");
    expect(label.tagName).toBe("LABEL");
    const glyph = label.lastElementChild;
    expect(glyph).toHaveAttribute("data-glyph", "warning");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(startField()).toHaveAccessibleName("Start time zone");
    expect(endField()).toHaveAccessibleName("End time zone");
    expect(region().querySelectorAll('[data-glyph="warning"]')).toHaveLength(1);
    expect(markOf(endField())).toBeNull();
    expect(endField()).not.toHaveAttribute("aria-describedby");
  });

  it("marked and locked: the field names its helper first, then the locked sentence", () => {
    onDevice(CHICAGO);
    setup(value({ startTz: LA, endTz: NEW_YORK }), {
      locked: true,
      review: review({ startMark: "low" }),
    });
    expect(describedBy(startField())).toStrictEqual([LOW, LOCKED_TEXT]);
    expect(describedBy(endField())).toStrictEqual([LOCKED_TEXT]);
  });

  it("TimeZoneField.module.css gives a marked side's input the background var(--color-warning-subtle)", () => {
    const css = readFileSync(
      join(import.meta.dirname, "TimeZoneField.module.css"),
      "utf8",
    );
    const tinted = parseCss(css)
      .filter((block) =>
        /(?:^|;)\s*background(?:-color)?\s*:\s*var\(--color-warning-subtle\)\s*(?:;|$)/.test(
          block.body,
        ),
      )
      .map((block) => block.prelude);
    expect(tinted).toHaveLength(1);
    expect(tinted[0]).toMatch(/input/);
  });
});

describe("CAL-158 TimeZoneField: the marks as the owner edits (Block 5; PO decision 6)", {
  timeout: TIMEOUT_MS,
}, () => {
  it("a low zone stays marked after another zone is picked", async () => {
    onDevice(CHICAGO);
    const { user } = setup(value({ startTz: LA, endTz: NEW_YORK }), {
      review: review({ startMark: "low" }),
    });
    await user.click(startField());
    await user.keyboard("tok{Enter}");
    expect(startField()).toHaveValue("Tokyo · GMT+9");
    expect(markOf(startField())).toBe("low");
    expect(describedBy(startField())).toStrictEqual([LOW]);
  });

  it('an assumed zone loses its mark once another zone is picked, since "using your time zone" is no longer true, and has it again on the device\'s', async () => {
    onDevice(CHICAGO);
    const { user } = setup(value({ startTz: LA }), {
      review: review({ endMark: "assumed" }),
    });
    expect(describedBy(endField())).toStrictEqual([ASSUMED]);
    await user.click(endField());
    await user.keyboard("tok{Enter}");
    expect(endField()).toHaveValue("Tokyo · GMT+9");
    expect(markOf(endField())).toBeNull();
    expect(endField()).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText(ASSUMED)).toBeNull();
    expect(region().querySelector('[data-glyph="warning"]')).toBeNull();
    await user.click(endField());
    await user.keyboard("chicago{Enter}");
    expect(endField()).toHaveValue("Chicago · GMT-6");
    expect(describedBy(endField())).toStrictEqual([ASSUMED]);
  });

  it("All day on and off again: the zones, the marks, the unticked box and the open group come back", async () => {
    onDevice(CHICAGO);
    const user = userEvent.setup();
    const timed = value();
    function Host(): JSX.Element {
      const [allDay, setAllDay] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAllDay(!allDay)}>
            All day
          </button>
          <TimeZoneField
            value={{ ...timed, allDay }}
            onChange={() => {}}
            review={review({ endMark: "assumed" })}
          />
        </>
      );
    }
    render(<Host />);
    const allDay = screen.getByRole("button", { name: "All day" });
    expect(markOf(endField())).toBe("assumed");
    await user.click(allDay);
    expect(screen.queryByRole("group")).toBeNull();
    await user.click(allDay);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(sameBox()).not.toBeChecked();
    expect(markOf(startField())).toBeNull();
    expect(markOf(endField())).toBe("assumed");
    // Closed by the owner, it is still closed after All day.
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    await user.click(allDay);
    await user.click(allDay);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });
});
