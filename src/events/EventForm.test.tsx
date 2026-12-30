import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type JSX, useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import type { ReviewZones } from "../capture/proposalZones";
import type { Kind } from "../data/rows";
import {
  END_ERROR,
  type EventFormValue,
  type FormErrors,
  REPEAT_UNTIL_ERROR,
  TITLE_ERROR,
} from "../domain/eventForm";
import type { ReminderChoice } from "../domain/reminder";
import { EventForm } from "./EventForm";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-012 Contract, Block 4 (AC-2, AC-3), with the field order CAL-115 gives
// (components.md "Event form (v2)"). The unit alone: controlled by a host that keeps the
// value in state, so a change is observed both as the onChange argument and
// as what the inputs then show. MECHANICAL: labels, roles and the copy are
// pinned exactly. Native date and time inputs are set with fireEvent.change
// - measured in RED on jsdom 30.1.2: user.clear + user.type on a
// type="time" input fires "" then "14:03" then "14:30", three onChanges and
// two bogus intermediate values, while fireEvent.change fires once with the
// final value. Text inputs use user-event.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

function kind(n: number, name: string): Kind {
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
  };
}

const GYM = kind(1, "Gym");
const MOVIES = kind(2, "Movies");

const TIMED: EventFormValue = {
  title: "Dentist",
  kindId: GYM.id,
  allDay: false,
  startDate: "2026-10-14",
  startTime: "09:00",
  endDate: "2026-10-14",
  endTime: "10:30",
  location: "",
  notes: "",
  repeat: "none",
  repeatEnds: "never",
  repeatUntil: "",
};

function Host(props: {
  initial: EventFormValue;
  errors: FormErrors;
  kindRemoved: boolean;
  onChange: (value: EventFormValue) => void;
}): JSX.Element {
  const [value, setValue] = useState(props.initial);
  return (
    <EventForm
      value={value}
      onChange={(next) => {
        props.onChange(next);
        setValue(next);
      }}
      errors={props.errors}
      kinds={[GYM, MOVIES]}
      kindRemoved={props.kindRemoved}
      titleId="the-title"
    />
  );
}

function renderForm(
  options: {
    value?: EventFormValue;
    errors?: FormErrors;
    kindRemoved?: boolean;
  } = {},
) {
  const user = userEvent.setup();
  const onChange: Mock<(value: EventFormValue) => void> = vi.fn();
  const view = render(
    <MemoryRouter>
      <Host
        initial={options.value ?? TIMED}
        errors={options.errors ?? {}}
        kindRemoved={options.kindRemoved ?? false}
        onChange={onChange}
      />
    </MemoryRouter>,
  );
  return { user, onChange, container: view.container };
}

const title = () => screen.getByRole("textbox", { name: "Title" });
const field = (label: string) => screen.getByLabelText(label) as HTMLElement;
const allDaySwitch = () => screen.getByRole("switch", { name: "All day" });
const lastValue = (onChange: Mock<(value: EventFormValue) => void>) =>
  onChange.mock.lastCall?.[0];

// CAL-115 Contract, Block 2: the v2 order (owner, 2026-12-03) - Repeat and
// Reminder above Location, Notes last. The order is read by sorting the named
// controls by compareDocumentPosition, so a failure prints the whole order.
const inDocumentOrder = (named: [string, HTMLElement][]): string[] =>
  [...named]
    .sort(([, a], [, b]) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )
    .map(([name]) => name);

describe("the fields, in components.md's v2 order (CAL-012 Block 4, CAL-115 Block 2)", () => {
  it("Title, Kind, All day, Start date, Start time, End date, End time, Repeat, Location, Notes - in that document order (CAL-115 AC-2)", () => {
    renderForm();
    const named: [string, HTMLElement][] = [
      ["Title", title()],
      ["Kind", screen.getByRole("button", { name: "Kind, Gym" })],
      ["All day", allDaySwitch()],
      ["Start date", field("Start date")],
      ["Start time", field("Start time")],
      ["End date", field("End date")],
      ["End time", field("End time")],
      ["Repeat", screen.getByRole("combobox", { name: "Repeat" })],
      ["Location", screen.getByRole("textbox", { name: "Location" })],
      ["Notes", screen.getByRole("textbox", { name: "Notes" })],
    ];
    expect(inDocumentOrder(named)).toEqual(named.map(([name]) => name));
  });

  it("Title is a one-line text input carrying the given id and maxLength 120, showing the value", () => {
    renderForm();
    const input = title();
    expect(input.tagName).toBe("INPUT");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("id", "the-title");
    expect(input).toHaveAttribute("maxlength", "120");
    expect(input).toHaveValue("Dentist");
  });

  it("Title, Location and Notes are labelled by visible <label>s", () => {
    renderForm();
    for (const name of ["Title", "Location", "Notes"]) {
      const input = screen.getByRole("textbox", { name });
      const labels = (input as HTMLInputElement).labels;
      expect(labels?.length, `${name} has a <label>`).toBeGreaterThan(0);
      expect(labels?.[0]).toHaveTextContent(name);
    }
  });

  it("Notes is a textarea; Location a text input", () => {
    renderForm();
    expect(screen.getByRole("textbox", { name: "Notes" }).tagName).toBe(
      "TEXTAREA",
    );
    expect(screen.getByRole("textbox", { name: "Location" })).toHaveAttribute(
      "type",
      "text",
    );
  });

  it("the dates are native date inputs and the times native time inputs with a 15-minute step", () => {
    renderForm();
    expect(field("Start date")).toHaveAttribute("type", "date");
    expect(field("End date")).toHaveAttribute("type", "date");
    expect(field("Start time")).toHaveAttribute("type", "time");
    expect(field("End time")).toHaveAttribute("type", "time");
    expect(field("Start time")).toHaveAttribute("step", "900");
    expect(field("End time")).toHaveAttribute("step", "900");
  });

  it("shows the value's dates and times", () => {
    renderForm();
    expect(field("Start date")).toHaveValue("2026-10-14");
    expect(field("Start time")).toHaveValue("09:00");
    expect(field("End date")).toHaveValue("2026-10-14");
    expect(field("End time")).toHaveValue("10:30");
  });

  it('All day is a switch, aria-checked="false" on a timed value', () => {
    renderForm();
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "false");
    expect(allDaySwitch()).toHaveAttribute("type", "button");
  });

  // Without the reminder prop (CAL-057 Block 3) there is no Reminder field.
  it("has no Reminder field, and no <form> of its own", () => {
    const { container } = renderForm();
    expect(screen.queryByLabelText(/Reminder/)).toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });

  it("no field is disabled or read-only", () => {
    renderForm();
    for (const el of [
      title(),
      field("Start date"),
      field("Start time"),
      field("End date"),
      field("End time"),
      screen.getByRole("textbox", { name: "Location" }),
      screen.getByRole("textbox", { name: "Notes" }),
    ]) {
      expect(el).toBeEnabled();
      expect(el).not.toHaveAttribute("readonly");
    }
  });

  it('a removed kind reads "Kind, Kind removed" (AC-7)', () => {
    renderForm({ value: { ...TIMED, kindId: null }, kindRemoved: true });
    expect(
      screen.getByRole("button", { name: "Kind, Kind removed" }),
    ).toBeInTheDocument();
  });
});

describe("changes go out through onChange (Block 4)", () => {
  it("typing in Title calls onChange with the new title", async () => {
    const { user, onChange } = renderForm();
    await user.type(title(), "!");
    expect(lastValue(onChange)).toStrictEqual({ ...TIMED, title: "Dentist!" });
  });

  it("typing in Location and Notes", async () => {
    const { user, onChange } = renderForm();
    await user.type(screen.getByRole("textbox", { name: "Location" }), "Pool");
    expect(lastValue(onChange)?.location).toBe("Pool");
    await user.type(screen.getByRole("textbox", { name: "Notes" }), "Lane 3");
    expect(lastValue(onChange)?.notes).toBe("Lane 3");
  });

  it("picking a kind calls onChange with its id", async () => {
    const { user, onChange } = renderForm();
    await user.click(screen.getByRole("button", { name: "Kind, Gym" }));
    await user.click(screen.getByRole("option", { name: "Movies" }));
    expect(lastValue(onChange)).toStrictEqual({ ...TIMED, kindId: MOVIES.id });
  });

  it("changing End time alone moves nothing else", () => {
    const { onChange } = renderForm();
    fireEvent.change(field("End time"), { target: { value: "11:00" } });
    expect(lastValue(onChange)).toStrictEqual({ ...TIMED, endTime: "11:00" });
  });

  it("changing End date alone moves nothing else", () => {
    const { onChange } = renderForm();
    fireEvent.change(field("End date"), { target: { value: "2026-10-15" } });
    expect(lastValue(onChange)).toStrictEqual({
      ...TIMED,
      endDate: "2026-10-15",
    });
  });
});

describe("the start drags the end along (AC-3, Block 4 through moveStart)", () => {
  it("Start time 09:00 -> 14:00 on a 09:00 - 10:30 event: End time shows 15:30", () => {
    const { onChange } = renderForm();
    fireEvent.change(field("Start time"), { target: { value: "14:00" } });
    expect(field("Start time")).toHaveValue("14:00");
    expect(field("End time")).toHaveValue("15:30");
    expect(lastValue(onChange)).toStrictEqual({
      ...TIMED,
      startTime: "14:00",
      endTime: "15:30",
    });
  });

  it("Start date 14 -> 15 Oct: End date shows 15 Oct, times unchanged", () => {
    renderForm();
    fireEvent.change(field("Start date"), { target: { value: "2026-10-15" } });
    expect(field("End date")).toHaveValue("2026-10-15");
    expect(field("End time")).toHaveValue("10:30");
  });

  it("with End not after Start, a new start moves only the start", () => {
    renderForm({ value: { ...TIMED, startTime: "10:00", endTime: "09:00" } });
    fireEvent.change(field("Start time"), { target: { value: "14:00" } });
    expect(field("End time")).toHaveValue("09:00");
    expect(field("End date")).toHaveValue("2026-10-14");
  });
});

describe("All day (AC-3, Block 4)", () => {
  it("switching on calls onChange with allDay true, hides both time inputs, keeps both dates", async () => {
    const { user, onChange } = renderForm();
    await user.click(allDaySwitch());
    expect(lastValue(onChange)).toStrictEqual({ ...TIMED, allDay: true });
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByLabelText("End time")).toBeNull();
    expect(field("Start date")).toHaveValue("2026-10-14");
    expect(field("End date")).toHaveValue("2026-10-14");
  });

  it("switching off again brings the time inputs back with the kept times", async () => {
    const { user } = renderForm();
    await user.click(allDaySwitch());
    await user.click(allDaySwitch());
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "false");
    expect(field("Start time")).toHaveValue("09:00");
    expect(field("End time")).toHaveValue("10:30");
  });

  it("an all-day value renders no time inputs at all", () => {
    renderForm({ value: { ...TIMED, allDay: true } });
    expect(allDaySwitch()).toHaveAttribute("aria-checked", "true");
    expect(document.querySelectorAll('input[type="time"]')).toHaveLength(0);
    expect(document.querySelectorAll('input[type="date"]')).toHaveLength(2);
  });
});

describe("errors on the fields (AC-2, Block 4)", () => {
  it("no errors: no message, and no aria-invalid or aria-describedby on Title or End", () => {
    renderForm();
    expect(screen.queryByText(TITLE_ERROR)).toBeNull();
    expect(screen.queryByText(END_ERROR)).toBeNull();
    for (const el of [title(), field("End date"), field("End time")]) {
      expect(el).not.toHaveAttribute("aria-invalid");
      expect(el).not.toHaveAttribute("aria-describedby");
    }
  });

  it('the title error: "Give the event a title." in a <p> that Title is aria-describedby, aria-invalid="true"', () => {
    renderForm({
      value: { ...TIMED, title: "" },
      errors: { title: TITLE_ERROR },
    });
    const message = screen.getByText("Give the event a title.");
    expect(message.tagName).toBe("P");
    const id = message.getAttribute("id");
    expect(id).toBeTruthy();
    expect(title()).toHaveAttribute("aria-invalid", "true");
    expect(title()).toHaveAttribute("aria-describedby", id);
    expect(title()).toHaveAccessibleDescription("Give the event a title.");
    expect(field("End date")).not.toHaveAttribute("aria-invalid");
  });

  it('the end error: "End must be after start." describing End date and End time, both aria-invalid', () => {
    renderForm({ errors: { end: END_ERROR } });
    const message = screen.getByText("End must be after start.");
    expect(message.tagName).toBe("P");
    for (const el of [field("End date"), field("End time")]) {
      expect(el).toHaveAttribute("aria-invalid", "true");
      expect(el).toHaveAccessibleDescription("End must be after start.");
    }
    expect(title()).not.toHaveAttribute("aria-invalid");
    expect(field("Start date")).not.toHaveAttribute("aria-invalid");
  });

  it("the end error on an all-day value describes End date", () => {
    renderForm({
      value: { ...TIMED, allDay: true },
      errors: { end: END_ERROR },
    });
    expect(field("End date")).toHaveAttribute("aria-invalid", "true");
    expect(field("End date")).toHaveAccessibleDescription(
      "End must be after start.",
    );
  });

  it("both errors at once, each on its own field", () => {
    renderForm({ errors: { title: TITLE_ERROR, end: END_ERROR } });
    expect(title()).toHaveAccessibleDescription("Give the event a title.");
    expect(field("End date")).toHaveAccessibleDescription(
      "End must be after start.",
    );
  });
});

// CAL-021 Contract, Block 2 (AC-1, AC-2; components.md "Confirm screen").
// MECHANICAL: a field whose state is "low" or "missing" carries data-state
// on its wrapper (the .field div, or the Starts / Ends <fieldset>), a
// <svg aria-hidden="true" data-glyph="warning"> in its label or legend, and
// a helper <p id> that every input of the field names in aria-describedby -
// helper first, then the error when both render. A state never sets
// aria-invalid. "confident", and no prop at all, render nothing extra. The
// copy is voice.md's, written out by hand.

type FieldStatesProp = Partial<
  Record<
    "title" | "kind" | "start" | "end" | "location",
    "confident" | "low" | "missing"
  >
>;

const LOW = "Not sure about this — check it";
const MISSING = "Not found in the text — add it";

function StateHost(props: {
  initial: EventFormValue;
  errors: FormErrors;
  fieldStates: FieldStatesProp;
}): JSX.Element {
  const [value, setValue] = useState(props.initial);
  return (
    <EventForm
      value={value}
      onChange={setValue}
      errors={props.errors}
      kinds={[GYM, MOVIES]}
      kindRemoved={false}
      titleId="the-title"
      fieldStates={props.fieldStates}
    />
  );
}

function renderStates(
  fieldStates: FieldStatesProp,
  options: { value?: EventFormValue; errors?: FormErrors } = {},
) {
  const user = userEvent.setup();
  const view = render(
    <MemoryRouter>
      <StateHost
        initial={options.value ?? TIMED}
        errors={options.errors ?? {}}
        fieldStates={fieldStates}
      />
    </MemoryRouter>,
  );
  return { user, container: view.container, unmount: view.unmount };
}

const glyphIn = (el: Element | null) =>
  el?.querySelector('svg[data-glyph="warning"]') ?? null;
const group = (name: string) => screen.getByRole("group", { name });
const labelOf = (el: HTMLElement) =>
  (el as HTMLInputElement).labels?.[0] ?? null;
const locationBox = () => screen.getByRole("textbox", { name: "Location" });
const kindLabel = () => screen.getByText("Kind", { selector: "span" });
const describedBy = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);

/** The helper <p> with this text: its id, which must be non-empty. */
function helper(text: string): { el: HTMLElement; id: string } {
  const el = screen.getByText(text);
  expect(el.tagName).toBe("P");
  const id = el.getAttribute("id") ?? "";
  expect(id).not.toBe("");
  return { el, id };
}

describe("per-field confirm state (CAL-021 Block 2, AC-1, AC-2)", () => {
  it("without fieldStates nothing is marked; with a low Title, Title alone is", () => {
    const first = renderStates({});
    expect(first.container.querySelector("[data-state]")).toBeNull();
    expect(first.container.querySelector("svg[data-glyph]")).toBeNull();
    expect(screen.queryByText(LOW)).toBeNull();
    expect(screen.queryByText(MISSING)).toBeNull();
    expect(title()).not.toHaveAttribute("aria-describedby");
    first.unmount();

    const second = renderStates({ title: "low" });
    expect(second.container.querySelectorAll("[data-state]")).toHaveLength(1);
    expect(title().closest("[data-state]")).toHaveAttribute(
      "data-state",
      "low",
    );
  });

  it('"confident" passed explicitly sets no data-state, no glyph and no helper, beside a missing Location that does', () => {
    const { container } = renderStates({
      title: "confident",
      kind: "confident",
      start: "confident",
      end: "confident",
      location: "missing",
    });
    expect(container.querySelectorAll("[data-state]")).toHaveLength(1);
    expect(title().closest("[data-state]")).toBeNull();
    expect(glyphIn(labelOf(title()))).toBeNull();
    expect(title()).not.toHaveAttribute("aria-describedby");
    expect(locationBox().closest("[data-state]")).toHaveAttribute(
      "data-state",
      "missing",
    );
  });

  it('a low Title: data-state="low" on its wrapper, the glyph in its <label>, the helper describing the input, no aria-invalid', () => {
    renderStates({ title: "low" });
    const wrapper = title().closest("[data-state]") as HTMLElement;
    expect(wrapper).toHaveAttribute("data-state", "low");
    expect(wrapper).toContainElement(labelOf(title()));
    const glyph = glyphIn(labelOf(title()));
    expect(glyph).not.toBeNull();
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    const { el, id } = helper(LOW);
    expect(wrapper).toContainElement(el);
    expect(
      title().compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(title()).toHaveAttribute("aria-describedby", id);
    expect(title()).toHaveAccessibleDescription(LOW);
    expect(title()).toHaveAccessibleName("Title");
    expect(title()).not.toHaveAttribute("aria-invalid");
  });

  it('a missing Title: data-state="missing" and "Not found in the text — add it"', () => {
    renderStates({ title: "missing" }, { value: { ...TIMED, title: "" } });
    expect(title().closest("[data-state]")).toHaveAttribute(
      "data-state",
      "missing",
    );
    expect(glyphIn(labelOf(title()))).toHaveAttribute("aria-hidden", "true");
    expect(title()).toHaveAttribute("aria-describedby", helper(MISSING).id);
    expect(title()).toHaveAccessibleDescription(MISSING);
    expect(title()).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(LOW)).toBeNull();
  });

  it("a low Title with the title error: helper and error both describe it, helper first", () => {
    renderStates(
      { title: "low" },
      { value: { ...TIMED, title: "" }, errors: { title: TITLE_ERROR } },
    );
    const { id } = helper(LOW);
    const errorId = screen.getByText(TITLE_ERROR).getAttribute("id");
    expect(describedBy(title())).toStrictEqual([id, errorId]);
    expect(title()).toHaveAttribute("aria-invalid", "true");
  });

  it("a low Kind: the Kind wrapper is marked, the glyph sits in the Kind label, and the picker trigger is described by the helper", () => {
    renderStates({ kind: "low" });
    const trigger = screen.getByRole("button", { name: "Kind, Gym" });
    const wrapper = trigger.closest("[data-state]") as HTMLElement;
    expect(wrapper).toHaveAttribute("data-state", "low");
    expect(wrapper).toContainElement(kindLabel());
    expect(glyphIn(kindLabel())).toHaveAttribute("aria-hidden", "true");
    expect(trigger).toHaveAttribute("aria-describedby", helper(LOW).id);
    expect(trigger).toHaveAccessibleDescription(LOW);
    expect(trigger).toHaveAccessibleName("Kind, Gym");
    expect(title().closest("[data-state]")).toBeNull();
  });

  it("a missing Start: the Starts fieldset is marked, the glyph is in its legend, and BOTH start inputs are described; Ends is not", () => {
    renderStates(
      { start: "missing" },
      { value: { ...TIMED, startDate: "", startTime: "" } },
    );
    const starts = group("Starts");
    expect(starts.tagName).toBe("FIELDSET");
    expect(starts).toHaveAttribute("data-state", "missing");
    expect(glyphIn(starts.querySelector("legend"))).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    const { el, id } = helper(MISSING);
    expect(starts).toContainElement(el);
    for (const label of ["Start date", "Start time"]) {
      expect(field(label).closest("[data-state]")).toBe(starts);
      expect(field(label)).toHaveAttribute("aria-describedby", id);
      expect(field(label)).toHaveAccessibleDescription(MISSING);
      expect(field(label)).not.toHaveAttribute("aria-invalid");
    }
    expect(group("Ends")).not.toHaveAttribute("data-state");
    expect(field("End date")).not.toHaveAttribute("aria-describedby");
  });

  it("a low End, timed: both end inputs are described by the helper", () => {
    renderStates({ end: "low" });
    const ends = group("Ends");
    expect(ends).toHaveAttribute("data-state", "low");
    expect(glyphIn(ends.querySelector("legend"))).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    const { id } = helper(LOW);
    for (const label of ["End date", "End time"]) {
      expect(field(label)).toHaveAttribute("aria-describedby", id);
      expect(field(label)).toHaveAccessibleDescription(LOW);
    }
    expect(group("Starts")).not.toHaveAttribute("data-state");
  });

  it("a low End on an all-day value: End date, the one end input, is described", () => {
    renderStates({ end: "low" }, { value: { ...TIMED, allDay: true } });
    expect(screen.queryByLabelText("End time")).toBeNull();
    expect(field("End date")).toHaveAttribute(
      "aria-describedby",
      helper(LOW).id,
    );
  });

  it('a missing End with the end error: aria-describedby is "{helperId} {errorId}" on both inputs, the helper rendered before the error', () => {
    renderStates(
      { end: "missing" },
      {
        value: { ...TIMED, endDate: "", endTime: "" },
        errors: { end: END_ERROR },
      },
    );
    const { el, id } = helper(MISSING);
    const error = screen.getByText(END_ERROR);
    const errorId = error.getAttribute("id") ?? "";
    expect(errorId).not.toBe("");
    expect(
      el.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const label of ["End date", "End time"]) {
      expect(field(label)).toHaveAttribute(
        "aria-describedby",
        `${id} ${errorId}`,
      );
      expect(field(label)).toHaveAccessibleDescription(
        `${MISSING} ${END_ERROR}`,
      );
      // The error, not the state, sets aria-invalid.
      expect(field(label)).toHaveAttribute("aria-invalid", "true");
    }
  });

  it("a low Location: its wrapper, its label's glyph and its helper; Notes is never marked", () => {
    renderStates({ location: "low" });
    const wrapper = locationBox().closest("[data-state]") as HTMLElement;
    expect(wrapper).toHaveAttribute("data-state", "low");
    expect(wrapper).toContainElement(labelOf(locationBox()));
    expect(glyphIn(labelOf(locationBox()))).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(locationBox()).toHaveAttribute("aria-describedby", helper(LOW).id);
    expect(locationBox()).toHaveAccessibleDescription(LOW);
    expect(locationBox()).not.toHaveAttribute("aria-invalid");
    expect(
      screen.getByRole("textbox", { name: "Notes" }).closest("[data-state]"),
    ).toBeNull();
  });

  it("all five missing: five marked wrappers with five distinct helper ids; All day and Notes stay plain", () => {
    const { container } = renderStates({
      title: "missing",
      kind: "missing",
      start: "missing",
      end: "missing",
      location: "missing",
    });
    expect(container.querySelectorAll('[data-state="missing"]')).toHaveLength(
      5,
    );
    const ids = screen.getAllByText(MISSING).map((p) => p.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect(
      container.querySelectorAll('svg[data-glyph="warning"]'),
    ).toHaveLength(5);
    expect(allDaySwitch().closest("[data-state]")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Notes" }).closest("[data-state]"),
    ).toBeNull();
  });

  it("the marking stays while the owner types: a missing Title filled in is still marked (PO decision 4)", async () => {
    const { user } = renderStates(
      { title: "missing" },
      { value: { ...TIMED, title: "" } },
    );
    await user.type(title(), "Dinner");
    expect(title()).toHaveValue("Dinner");
    expect(title().closest("[data-state]")).toHaveAttribute(
      "data-state",
      "missing",
    );
    expect(title()).toHaveAccessibleDescription(MISSING);
  });
});

// CAL-024 Contract, Block 2, with CAL-115's order: EventForm renders
// <RepeatField> right after the Ends group and before Location (Notes is
// last), passing errors.repeatUntil; its changes go out through the form's
// own onChange. RepeatField's markup is pinned in RepeatField.test.tsx; here
// only the wiring.

describe("the Repeat field inside the form (CAL-024 AC-1, AC-2, Block 2)", () => {
  it("CAL-115 AC-2: the group named Repeat follows the Ends group and comes before Location, and Notes is the form's last row", () => {
    const { container } = renderForm();
    const repeat = screen.getByRole("group", { name: "Repeat" });
    const ends = screen.getByRole("group", { name: "Ends" });
    const location = screen.getByRole("textbox", { name: "Location" });
    const notes = screen.getByRole("textbox", { name: "Notes" });
    expect(
      ends.compareDocumentPosition(repeat) & Node.DOCUMENT_POSITION_FOLLOWING,
      "Repeat follows the Ends group",
    ).toBeTruthy();
    expect(
      repeat.compareDocumentPosition(location) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "Location follows Repeat",
    ).toBeTruthy();
    const form = container.firstElementChild as HTMLElement;
    expect(
      form.lastElementChild?.contains(notes),
      "the form's last row holds Notes",
    ).toBe(true);
  });

  it('choosing Weekly goes out through onChange as { ...value, repeat: "weekly" } and shows "Every Wednesday"', async () => {
    const { user, onChange } = renderForm();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Repeat" }),
      "weekly",
    );
    expect(lastValue(onChange)).toStrictEqual({ ...TIMED, repeat: "weekly" });
    expect(
      screen.getByRole("combobox", { name: "Repeat" }),
    ).toHaveAccessibleDescription("Every Wednesday");
    expect(
      screen.getByRole("group", { name: "Repeat ends" }),
    ).toBeInTheDocument();
  });

  it("errors.repeatUntil reaches the Repeat until input: aria-invalid and the copy as its description", () => {
    renderForm({
      value: {
        ...TIMED,
        repeat: "weekly",
        repeatEnds: "on",
        repeatUntil: "2026-10-01",
      },
      errors: { repeatUntil: REPEAT_UNTIL_ERROR },
    });
    const until = field("Repeat until");
    expect(until).toHaveAttribute("aria-invalid", "true");
    expect(until).toHaveAccessibleDescription(
      "The series must end after it starts.",
    );
    expect(field("End date")).not.toHaveAttribute("aria-invalid");
  });

  it("the end error does not mark Repeat until, and no repeat error shows without one", () => {
    renderForm({
      value: {
        ...TIMED,
        repeat: "weekly",
        repeatEnds: "on",
        repeatUntil: "2026-11-30",
      },
      errors: { end: END_ERROR },
    });
    expect(field("Repeat until")).not.toHaveAttribute("aria-invalid");
    expect(
      screen.queryByText("The series must end after it starts."),
    ).toBeNull();
  });
});

// CAL-057 Contract, Block 3 (AC-1, AC-4 at the form), with CAL-115's order
// (components.md "Event form (v2)": Reminder right after Repeat, before
// Location). One optional prop, `reminder: { choice, onChange
// }`. Given, the Reminder field renders after Repeat, with allDay taken from
// the form's value; absent, the form has no Reminder field (ConfirmPage does
// not pass it). EventFormValue is not extended: the reminder's choice is held
// by the host, as the sheet holds it. MECHANICAL.

describe("CAL-057 the Reminder field in the form (AC-1, AC-4, Block 3)", () => {
  function ReminderHost(props: {
    initial: EventFormValue;
    choice: ReminderChoice;
    onReminder: (choice: ReminderChoice) => void;
  }): JSX.Element {
    const [value, setValue] = useState(props.initial);
    const [choice, setChoice] = useState(props.choice);
    return (
      <EventForm
        value={value}
        onChange={setValue}
        errors={{}}
        kinds={[GYM, MOVIES]}
        kindRemoved={false}
        titleId="the-title"
        reminder={{
          choice,
          onChange: (next) => {
            props.onReminder(next);
            setChoice(next);
          },
        }}
      />
    );
  }

  function renderWithReminder(
    initial: EventFormValue = TIMED,
    choice: ReminderChoice = "none",
  ) {
    const user = userEvent.setup();
    const onReminder: Mock<(choice: ReminderChoice) => void> = vi.fn();
    render(
      <MemoryRouter>
        <ReminderHost
          initial={initial}
          choice={choice}
          onReminder={onReminder}
        />
      </MemoryRouter>,
    );
    return { user, onReminder };
  }

  const reminderSelect = () =>
    screen.getByRole("combobox", { name: "Reminder" }) as HTMLSelectElement;

  it("CAL-115 AC-2: given the reminder prop, the Reminder select comes after the Repeat select and before Location", () => {
    renderWithReminder();
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    expect(
      repeat.compareDocumentPosition(reminderSelect()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "Reminder follows Repeat",
    ).toBeTruthy();
    expect(
      reminderSelect().compareDocumentPosition(
        screen.getByRole("textbox", { name: "Location" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
      "Location follows Reminder",
    ).toBeTruthy();
  });

  it("without the reminder prop, the form has no Reminder field", () => {
    renderForm();
    expect(screen.queryByRole("combobox", { name: "Reminder" })).toBeNull();
  });

  it("shows the given choice, and a change is handed to reminder.onChange, not to the form's onChange", async () => {
    const { user, onReminder } = renderWithReminder(TIMED, "15");
    expect(reminderSelect()).toHaveValue("15");
    await user.selectOptions(reminderSelect(), "1 hour before");
    expect(onReminder).toHaveBeenCalledTimes(1);
    expect(onReminder).toHaveBeenLastCalledWith("60");
    expect(reminderSelect()).toHaveValue("60");
  });

  it('an all-day value with "At time": the select is described by "At 09:00 on the day" (allDay = value.allDay)', () => {
    renderWithReminder({ ...TIMED, allDay: true }, "at");
    expect(reminderSelect()).toHaveAccessibleDescription("At 09:00 on the day");
  });

  it('turning All day on with "At time" chosen makes the helper appear', async () => {
    const { user } = renderWithReminder(TIMED, "at");
    expect(reminderSelect()).not.toHaveAttribute("aria-describedby");
    await user.click(allDaySwitch());
    expect(reminderSelect()).toHaveAccessibleDescription("At 09:00 on the day");
  });
});

// CAL-115 Contract, Blocks 2 and 5 (AC-1's DOM half, AC-2, AC-5; components.md
// "Event form (v2)"). MECHANICAL: the form root's direct element children are
// its rows, one field per row, in the owner's order - Title, Kind, All day,
// Starts, Ends, Repeat, Reminder (only with the reminder prop), Location,
// Notes. Starts and Ends are each their own <fieldset> directly under the
// root (v1 wrapped both in one div.when), and each fieldset's row - the date
// input's parent - holds the date then, on a timed event, the time. The
// geometry (3:2, widths, no sideways scroll) is e2e/layout.spec.ts's.

describe("CAL-115 the form's rows (AC-1 DOM half, AC-2, AC-5; Block 2)", () => {
  function renderRows(
    options: { value?: EventFormValue; withReminder?: boolean } = {},
  ): HTMLElement {
    const { container } = render(
      <MemoryRouter>
        <EventForm
          value={options.value ?? TIMED}
          onChange={() => undefined}
          errors={{}}
          kinds={[GYM, MOVIES]}
          kindRemoved={false}
          titleId="the-title"
          reminder={
            options.withReminder === true
              ? { choice: "none", onChange: () => undefined }
              : undefined
          }
        />
      </MemoryRouter>,
    );
    return container.firstElementChild as HTMLElement;
  }

  /** "the form root", or the tag and class of whatever else holds `el`. */
  const parentOf = (el: HTMLElement, root: HTMLElement): string => {
    const parent = el.parentElement;
    if (parent === root) return "the form root";
    return parent === null
      ? "no parent"
      : `<${parent.tagName.toLowerCase()} class="${parent.className}">`;
  };

  /** Each row of the root, named by the Block 2 control(s) it contains. */
  function rowNames(root: HTMLElement, withReminder: boolean): string[] {
    const controls: [string, HTMLElement][] = [
      ["Title", title()],
      ["Kind", screen.getByRole("button", { name: "Kind, Gym" })],
      ["All day", allDaySwitch()],
      ["Starts", field("Start date")],
      ["Ends", field("End date")],
      // CAL-123 Block 5 (components.md "Field order", row 6): the Time zone
      // group is its own row, directly after Ends, on a timed event.
      ["Time zone", screen.getByRole("button", { name: /^Time zone/ })],
      ["Repeat", screen.getByRole("combobox", { name: "Repeat" })],
      ...(withReminder
        ? ([
            ["Reminder", screen.getByRole("combobox", { name: "Reminder" })],
          ] as [string, HTMLElement][])
        : []),
      ["Location", screen.getByRole("textbox", { name: "Location" })],
      ["Notes", screen.getByRole("textbox", { name: "Notes" })],
    ];
    return Array.from(root.children).map((row) => {
      const inside = controls
        .filter(([, el]) => row.contains(el))
        .map(([name]) => name);
      return inside.length === 0
        ? `<${row.tagName.toLowerCase()}> with no field`
        : inside.join(" + ");
    });
  }

  it("CAL-115 AC-2, CAL-123 Block 5: with the reminder prop a timed form's rows are exactly Title, Kind, All day, Starts, Ends, Time zone, Repeat, Reminder, Location, Notes", () => {
    const root = renderRows({ withReminder: true });
    expect(rowNames(root, true)).toEqual([
      "Title",
      "Kind",
      "All day",
      "Starts",
      "Ends",
      "Time zone",
      "Repeat",
      "Reminder",
      "Location",
      "Notes",
    ]);
  });

  it("CAL-115 AC-2, CAL-123 Block 5: without the reminder prop the rows are the same nine, with no Reminder", () => {
    const root = renderRows();
    expect(screen.queryByRole("combobox", { name: "Reminder" })).toBeNull();
    expect(rowNames(root, false)).toEqual([
      "Title",
      "Kind",
      "All day",
      "Starts",
      "Ends",
      "Time zone",
      "Repeat",
      "Location",
      "Notes",
    ]);
  });

  it("CAL-115 AC-1: Starts and Ends are separate rows - each fieldset is a direct child of the form root, and its row holds the date then the time", () => {
    const root = renderRows();
    const starts = screen.getByRole("group", { name: "Starts" });
    const ends = screen.getByRole("group", { name: "Ends" });
    expect(starts.tagName, "Starts is a fieldset").toBe("FIELDSET");
    expect(ends.tagName, "Ends is a fieldset").toBe("FIELDSET");
    expect(starts, "Starts and Ends are two groups").not.toBe(ends);
    expect(parentOf(starts, root), "the Starts fieldset's parent").toBe(
      "the form root",
    );
    expect(parentOf(ends, root), "the Ends fieldset's parent").toBe(
      "the form root",
    );
    for (const [group, date, time] of [
      [starts, field("Start date"), field("Start time")],
      [ends, field("End date"), field("End time")],
    ] as const) {
      const row = date.parentElement as HTMLElement;
      expect(group.contains(row), "the date's row is inside its group").toBe(
        true,
      );
      expect(
        Array.from(row.children),
        "the row holds the date then the time, and nothing else",
      ).toEqual([date, time]);
    }
  });

  it("CAL-115 AC-5: all day - no time inputs, and the Starts row and the Ends row each hold exactly one control, its date, in separate fieldsets that are direct children of the root", () => {
    const root = renderRows({ value: { ...TIMED, allDay: true } });
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByLabelText("End time")).toBeNull();
    expect(root.querySelectorAll('input[type="time"]')).toHaveLength(0);
    const starts = screen.getByRole("group", { name: "Starts" });
    const ends = screen.getByRole("group", { name: "Ends" });
    expect(starts, "Starts and Ends are two groups").not.toBe(ends);
    expect(parentOf(starts, root), "the Starts fieldset's parent").toBe(
      "the form root",
    );
    expect(parentOf(ends, root), "the Ends fieldset's parent").toBe(
      "the form root",
    );
    for (const [group, date] of [
      [starts, field("Start date")],
      [ends, field("End date")],
    ] as const) {
      const row = date.parentElement as HTMLElement;
      expect(group.contains(row), "the date's row is inside its group").toBe(
        true,
      );
      expect(Array.from(row.children), "the row holds the date alone").toEqual([
        date,
      ]);
    }
  });
});

// CAL-123 Contract, Block 5 (AC-1, AC-2, AC-3, AC-4; components.md "Field
// order", rows 4 to 6; time-zones.md "Row helpers"). SETTLED: every label and
// helper string is read out of Blocks 4 and 5 ("Time zone: Chicago · GMT-6",
// "12:05 your time", "17:40 your time · Lasts 5 h 35 min") or CAL-165's
// Block 1 (the Mexico City pair), never derived here. The device zone is set
// per test with `onDevice`, which asserts the switch took, and restored to
// the NAME in force before after each test. Budget: these cases open at most
// two full zone lists; TZ_TIMEOUT_MS is generous for the instrumented run,
// and the afterEach is a synchronous assignment.

// 15 s at the 418 ids of Node 24.19.0 (ICU 78.3), scaled with the zone list
// each opened field builds, never below 15 s.
const TZ_TIMEOUT_MS =
  15_000 * Math.max(1, Intl.supportedValuesOf("timeZone").length / 418);
const CHICAGO = "America/Chicago";
const LA = "America/Los_Angeles";
const NEW_YORK = "America/New_York";
const MEXICO_CITY = "America/Mexico_City";
const TOKYO = "Asia/Tokyo";
const ZONE_BEFORE =
  process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Put the process (the device) in `tz` and assert it took. */
function onDevice(tz: string): void {
  process.env.TZ = tz;
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
}

/** 10 December 2026, 10:05 to 18:40, both zones Chicago (Block 5). */
const FLIGHT_DAY: EventFormValue = {
  ...TIMED,
  title: "Flight",
  startDate: "2026-12-10",
  startTime: "10:05",
  endDate: "2026-12-10",
  endTime: "18:40",
  startTz: CHICAGO,
  endTz: CHICAGO,
};

function ZoneHost(props: {
  initial: EventFormValue;
  errors: FormErrors;
  fieldStates?: FieldStatesProp;
  zonesLocked?: boolean;
  zoneReview?: ReviewZones;
  onChange: (value: EventFormValue) => void;
}): JSX.Element {
  const [value, setValue] = useState(props.initial);
  return (
    <EventForm
      value={value}
      onChange={(next) => {
        props.onChange(next);
        setValue(next);
      }}
      errors={props.errors}
      kinds={[GYM, MOVIES]}
      kindRemoved={false}
      titleId="the-title"
      fieldStates={props.fieldStates}
      zonesLocked={props.zonesLocked}
      zoneReview={props.zoneReview}
    />
  );
}

function renderZoned(
  value: EventFormValue,
  options: {
    errors?: FormErrors;
    fieldStates?: FieldStatesProp;
    zonesLocked?: boolean;
    zoneReview?: ReviewZones;
  } = {},
) {
  const user = userEvent.setup();
  const onChange: Mock<(value: EventFormValue) => void> = vi.fn();
  render(
    <MemoryRouter>
      <ZoneHost
        initial={value}
        errors={options.errors ?? {}}
        fieldStates={options.fieldStates}
        zonesLocked={options.zonesLocked}
        zoneReview={options.zoneReview}
        onChange={onChange}
      />
    </MemoryRouter>,
  );
  return { user, onChange };
}

const zoneButtons = () =>
  screen.queryAllByRole("button", { name: /^Time zone/ });
const startZone = () =>
  screen.getByRole("combobox", { name: "Start time zone" });
const endZone = () => screen.getByRole("combobox", { name: "End time zone" });

describe("CAL-123 the Time zone group in the form (AC-1, Block 5)", {
  timeout: TZ_TIMEOUT_MS,
}, () => {
  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  }, TZ_TIMEOUT_MS);

  it('AC-1: a timed value on the device\'s zone has one collapsed button "Time zone: Chicago · GMT-6" after the Ends group and before Repeat, and no Start time zone field; All day on removes it, off brings it back', async () => {
    onDevice(CHICAGO);
    const { user } = renderZoned(FLIGHT_DAY);
    expect(zoneButtons()).toHaveLength(1);
    const button = zoneButtons()[0] as HTMLElement;
    expect(button).toHaveAccessibleName("Time zone: Chicago · GMT-6");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("combobox", { name: "Start time zone" }),
    ).toBeNull();
    const ends = screen.getByRole("group", { name: "Ends" });
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    expect(ends.contains(button), "not inside the Ends fieldset").toBe(false);
    expect(
      ends.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
      "the button follows the Ends group",
    ).toBeTruthy();
    expect(
      button.compareDocumentPosition(repeat) & Node.DOCUMENT_POSITION_FOLLOWING,
      "Repeat follows the button",
    ).toBeTruthy();

    await user.click(allDaySwitch());
    expect(zoneButtons()).toHaveLength(0);
    await user.click(allDaySwitch());
    expect(zoneButtons()).toHaveLength(1);
    expect(zoneButtons()[0]).toHaveAccessibleName("Time zone: Chicago · GMT-6");
  });

  it("a value with no zones of its own (as the form had before CAL-121) is collapsed on the device's zone", () => {
    onDevice(CHICAGO);
    renderZoned({ ...FLIGHT_DAY, startTz: undefined, endTz: undefined });
    expect(zoneButtons()).toHaveLength(1);
    expect(zoneButtons()[0]).toHaveAccessibleName("Time zone: Chicago · GMT-6");
    expect(zoneButtons()[0]).toHaveAttribute("aria-expanded", "false");
  });

  it("zonesLocked reaches the group: the start field is aria-disabled and described by the sentence; without it, the same value's field is not", () => {
    onDevice(CHICAGO);
    const locked = { ...FLIGHT_DAY, startTz: TOKYO, endTz: TOKYO };
    renderZoned(locked);
    expect(startZone()).not.toHaveAttribute("aria-disabled");
    expect(
      screen.queryByText("A repeating event keeps its time zone."),
    ).toBeNull();
    cleanup();
    renderZoned(locked, { zonesLocked: true });
    expect(startZone()).toHaveAttribute("aria-disabled", "true");
    expect(startZone()).toHaveAccessibleDescription(
      "A repeating event keeps its time zone.",
    );
  });
});

describe("CAL-158 the review's zones reach the form's Time zone group (AC-4, AC-7, Block 5)", {
  timeout: TZ_TIMEOUT_MS,
}, () => {
  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  }, TZ_TIMEOUT_MS);

  it("with zoneReview the group opens and the marked side is described by its helper; the same value without it is collapsed", () => {
    onDevice(CHICAGO);
    renderZoned(FLIGHT_DAY, {
      zoneReview: {
        startTz: CHICAGO,
        endTz: CHICAGO,
        startFromReply: true,
        endFromReply: false,
        startMark: "low",
        endMark: "assumed",
        found: true,
      },
    });
    expect(zoneButtons()[0]).toHaveAttribute("aria-expanded", "true");
    expect(startZone()).toHaveAccessibleDescription(
      "Not sure about this — check it",
    );
    expect(endZone()).toHaveAccessibleDescription(
      "Not found in the text — using your time zone",
    );
    cleanup();
    renderZoned(FLIGHT_DAY);
    expect(zoneButtons()[0]).toHaveAttribute("aria-expanded", "false");
  });
});

describe("CAL-123 AC-2 and AC-3 through the form (Block 5)", {
  timeout: TZ_TIMEOUT_MS,
}, () => {
  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  }, TZ_TIMEOUT_MS);

  it("expand; Los Angeles chosen in Start time zone: both zones LA, the four strings unchanged; untick, New York chosen in End time zone: only the end zone; the rows then read 12:05 your time and 17:40 your time · Lasts 5 h 35 min", async () => {
    onDevice(CHICAGO);
    const { user, onChange } = renderZoned(FLIGHT_DAY);
    await user.click(screen.getByRole("button", { name: /^Time zone/ }));
    await user.tab();
    expect(startZone()).toHaveFocus();
    await user.keyboard("los a{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      ...FLIGHT_DAY,
      startTz: LA,
      endTz: LA,
    });
    // AC-2: the displayed wall times are unchanged.
    expect(field("Start date")).toHaveValue("2026-12-10");
    expect(field("Start time")).toHaveValue("10:05");
    expect(field("End date")).toHaveValue("2026-12-10");
    expect(field("End time")).toHaveValue("18:40");

    await user.click(
      screen.getByRole("checkbox", {
        name: "Same time zone for start and end",
      }),
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    await user.tab();
    expect(endZone()).toHaveFocus();
    await user.keyboard("new y{Enter}");
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({
      ...FLIGHT_DAY,
      startTz: LA,
      endTz: NEW_YORK,
    });
    for (const label of ["Start date", "Start time"])
      expect(field(label)).toHaveAccessibleDescription("12:05 your time");
    for (const label of ["End date", "End time"])
      expect(field(label)).toHaveAccessibleDescription(
        "17:40 your time · Lasts 5 h 35 min",
      );
  });
});

describe('CAL-123 AC-4: the Starts row\'s "your time" helper (Block 5)', {
  timeout: TZ_TIMEOUT_MS,
}, () => {
  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  }, TZ_TIMEOUT_MS);

  /** Mexico City, 12:00 to 13:00, on the given day of 2026. */
  const mexicoCity = (date: string): EventFormValue => ({
    ...TIMED,
    startDate: date,
    startTime: "12:00",
    endDate: date,
    endTime: "13:00",
    startTz: MEXICO_CITY,
    endTz: MEXICO_CITY,
  });

  it('device Chicago, start zone Mexico City: in July (offsets differ) the Starts row carries "13:00 your time" on both inputs, a <p> inside the fieldset after the inputs; in December (both UTC-6, ids differ) there is no helper and no aria-describedby', () => {
    onDevice(CHICAGO);
    renderZoned(mexicoCity("2026-07-10"));
    const starts = screen.getByRole("group", { name: "Starts" });
    const { el, id } = helper("13:00 your time");
    expect(starts).toContainElement(el);
    expect(
      field("Start time").compareDocumentPosition(el) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "the helper follows the inputs",
    ).toBeTruthy();
    for (const label of ["Start date", "Start time"]) {
      expect(field(label)).toHaveAttribute("aria-describedby", id);
      expect(field(label)).toHaveAccessibleDescription("13:00 your time");
    }
    cleanup();

    renderZoned(mexicoCity("2026-12-10"));
    expect(screen.queryByText(/your time/)).toBeNull();
    for (const label of ["Start date", "Start time", "End date", "End time"])
      expect(field(label)).not.toHaveAttribute("aria-describedby");
  });

  it("the row helpers order with the confirm state and the error: Starts is {state} {row helper}; Ends is {state} {row helper} {error}, rendered in that order", () => {
    onDevice(CHICAGO);
    const value = { ...FLIGHT_DAY, startTz: LA, endTz: NEW_YORK };
    renderZoned(value, {
      fieldStates: { start: "low", end: "missing" },
      errors: { end: END_ERROR },
    });
    const low = helper(LOW);
    const missing = helper(MISSING);
    const startRow = helper("12:05 your time");
    const endRow = helper("17:40 your time · Lasts 5 h 35 min");
    const error = screen.getByText(END_ERROR);
    const errorId = error.getAttribute("id") ?? "";
    expect(errorId).not.toBe("");
    for (const label of ["Start date", "Start time"])
      expect(describedBy(field(label))).toStrictEqual([low.id, startRow.id]);
    for (const label of ["End date", "End time"])
      expect(describedBy(field(label))).toStrictEqual([
        missing.id,
        endRow.id,
        errorId,
      ]);
    const following = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(following(low.el, startRow.el), "state, then row helper").toBe(true);
    expect(following(missing.el, endRow.el), "state, then row helper").toBe(
      true,
    );
    expect(following(endRow.el, error), "row helper, then error").toBe(true);
    expect(screen.getByRole("group", { name: "Ends" })).toContainElement(
      endRow.el,
    );
  });
});

// CAL-139 Contract, Blocks 0, 3 and 5 (AC-1, AC-3, AC-4 before saving, AC-5
// at the form). The form picks PlaceFields' `flight` from the selected kind's
// booking type, never its name: the flight kind is "Kind 8" with the flight
// template, and a kind NAMED "Flights" has no template (Block 0). A kind
// change is `set({ kindId })` and nothing else (Block 5), so From survives a
// trip through a non-flight kind. SETTLED copy as in PlaceFields.test.tsx.

const FLIGHT_KIND: Kind = { ...kind(8, "Kind 8"), template: "flight" };
const NAMED_FLIGHTS: Kind = { ...kind(9, "Flights"), template: null };
const PLACE_KINDS = [GYM, FLIGHT_KIND, NAMED_FLIGHTS];
const NOTICE_SFO = "From (SFO) is kept but not shown for this kind.";

// A kind-change flow: one or two picker round trips, then Add to notes. No
// passing measurement exists in RED (each test stops at its first failing
// assertion: the slowest, 483 ms locally under --coverage, Windows). 15 s is
// CAL-025's measured budget for a comparable dialog flow; GREEN measures the
// passing tests and records them in its handoff. These describes have no
// hooks; the file's only hooks are the time-zone describes' synchronous
// afterEach assignments.
const PLACE_FLOW_TIMEOUT_MS = 15_000;

/** A flight: kind 8, From SFO, To JFK, notes "Window seat". */
const FLIGHT: EventFormValue = {
  ...TIMED,
  title: "Flight home",
  kindId: FLIGHT_KIND.id,
  location: "JFK",
  from: "SFO",
  notes: "Window seat",
};

function PlaceHost(props: {
  initial: EventFormValue;
  onChange: (value: EventFormValue) => void;
  fieldStates?: FieldStatesProp;
}): JSX.Element {
  const [value, setValue] = useState(props.initial);
  return (
    <EventForm
      value={value}
      onChange={(next) => {
        props.onChange(next);
        setValue(next);
      }}
      errors={{}}
      kinds={PLACE_KINDS}
      kindRemoved={value.kindId === null}
      titleId="the-title"
      fieldStates={props.fieldStates}
    />
  );
}

function renderPlace(initial: EventFormValue, fieldStates?: FieldStatesProp) {
  const user = userEvent.setup();
  const onChange: Mock<(value: EventFormValue) => void> = vi.fn();
  const view = render(
    <MemoryRouter>
      <PlaceHost
        initial={initial}
        onChange={onChange}
        fieldStates={fieldStates}
      />
    </MemoryRouter>,
  );
  return {
    user,
    onChange,
    root: view.container.firstElementChild as HTMLElement,
  };
}

const textbox = (name: string) => screen.getByRole("textbox", { name });
const noTextbox = (name: string) =>
  expect(screen.queryByRole("textbox", { name })).toBeNull();

async function pickKind(
  user: ReturnType<typeof userEvent.setup>,
  from: string,
  to: string,
) {
  await user.click(screen.getByRole("button", { name: `Kind, ${from}` }));
  await user.click(screen.getByRole("option", { name: to }));
}

describe("CAL-139 AC-1: a flight kind's form has From and To where Location was (Blocks 3, 5)", () => {
  it('"From" and "To", To holding the event\'s location, and no field named Location', () => {
    renderPlace(FLIGHT);
    expect(textbox("From")).toHaveValue("SFO");
    expect(textbox("To")).toHaveValue("JFK");
    noTextbox("Location");
    expect(screen.queryByLabelText("Location")).toBeNull();
  });

  it("a flight value with no from key at all shows From empty", () => {
    const { from: _from, ...noFrom } = FLIGHT;
    renderPlace(noFrom);
    expect(textbox("From")).toHaveValue("");
    expect(textbox("To")).toHaveValue("JFK");
  });

  it("the rows: ... Repeat, From, To, Notes - From and To are two rows of the form, in Location's place", () => {
    const { root } = renderPlace(FLIGHT);
    const controls: [string, HTMLElement][] = [
      ["Repeat", screen.getByRole("combobox", { name: "Repeat" })],
      ["From", textbox("From")],
      ["To", textbox("To")],
      ["Notes", textbox("Notes")],
    ];
    const rows = Array.from(root.children)
      .map((row) =>
        controls
          .filter(([, el]) => row.contains(el))
          .map(([name]) => name)
          .join(" + "),
      )
      .filter((name) => name !== "");
    expect(rows.slice(-4)).toStrictEqual(["Repeat", "From", "To", "Notes"]);
  });

  it("typing in From and To goes out through onChange as from and location", async () => {
    const { user, onChange } = renderPlace({
      ...FLIGHT,
      from: "",
      location: "",
    });
    await user.type(textbox("From"), "SFO");
    await user.type(textbox("To"), "JFK");
    expect(onChange.mock.lastCall?.[0]).toStrictEqual({
      ...FLIGHT,
      from: "SFO",
      location: "JFK",
    });
  });

  it("the confirm screen's location state marks To on a flight kind", () => {
    renderPlace(FLIGHT, { location: "low" });
    expect(textbox("To").closest("[data-state]")).toHaveAttribute(
      "data-state",
      "low",
    );
    expect(textbox("To")).toHaveAccessibleDescription(LOW);
    expect(textbox("From").closest("[data-state]")).toBeNull();
  });
});

describe("CAL-139 AC-3: a flight changed to a kind with no booking type (Blocks 4, 5)", {
  timeout: PLACE_FLOW_TIMEOUT_MS,
}, () => {
  it("Location holds JFK, From is not a field, the notice says From (SFO) is kept; the value changed only its kindId", async () => {
    const { user, onChange } = renderPlace(FLIGHT);
    await pickKind(user, "Kind 8", "Gym");
    expect(textbox("Location")).toHaveValue("JFK");
    noTextbox("From");
    noTextbox("To");
    expect(screen.getByRole("status").textContent).toBe(NOTICE_SFO);
    expect(onChange.mock.calls).toStrictEqual([
      [{ ...FLIGHT, kindId: GYM.id }],
    ]);
  });

  it('"Add to notes" appends "From: SFO" after a blank line; the notice becomes "Added to notes."; from is still SFO', async () => {
    const { user, onChange } = renderPlace(FLIGHT);
    await pickKind(user, "Kind 8", "Gym");
    await user.click(screen.getByRole("button", { name: "Add to notes" }));
    expect(onChange.mock.lastCall?.[0]).toStrictEqual({
      ...FLIGHT,
      kindId: GYM.id,
      notes: "Window seat\n\nFrom: SFO",
    });
    expect(textbox("Notes")).toHaveValue("Window seat\n\nFrom: SFO");
    expect(screen.getByRole("status").textContent).toBe("Added to notes.");
  });

  it('a kind NAMED "Flights" with no booking type is not a flight kind: Location and the notice', async () => {
    const { user } = renderPlace(FLIGHT);
    expect(textbox("From")).toHaveValue("SFO");
    await pickKind(user, "Kind 8", "Flights");
    expect(textbox("Location")).toHaveValue("JFK");
    noTextbox("From");
    expect(screen.getByRole("status").textContent).toBe(NOTICE_SFO);
  });

  it("an event saved under a non-flight kind with a From stored shows the notice on open (PO decision 4)", () => {
    renderPlace({ ...FLIGHT, kindId: GYM.id });
    expect(textbox("Location")).toHaveValue("JFK");
    expect(screen.getByRole("status").textContent).toBe(NOTICE_SFO);
  });

  it("a removed kind (kindId null) is not a flight kind: Location, and the notice for a stored From", () => {
    renderPlace({ ...FLIGHT, kindId: null });
    expect(textbox("Location")).toHaveValue("JFK");
    noTextbox("From");
    expect(screen.getByRole("status").textContent).toBe(NOTICE_SFO);
  });
});

describe("CAL-139 AC-4 before saving: back to a flight kind, From is SFO again (Block 5)", {
  timeout: PLACE_FLOW_TIMEOUT_MS,
}, () => {
  it("flight -> Gym -> Kind 8: From SFO and To JFK, and every value on the way carried from SFO and location JFK", async () => {
    const { user, onChange } = renderPlace(FLIGHT);
    await pickKind(user, "Kind 8", "Gym");
    await pickKind(user, "Gym", "Kind 8");
    expect(textbox("From")).toHaveValue("SFO");
    expect(textbox("To")).toHaveValue("JFK");
    expect(screen.queryByRole("status")).toBeNull();
    expect(onChange.mock.calls.map(([v]) => v)).toStrictEqual([
      { ...FLIGHT, kindId: GYM.id },
      { ...FLIGHT, kindId: FLIGHT_KIND.id },
    ]);
  });

  it("after Add to notes and back: From is still SFO", async () => {
    const { user } = renderPlace(FLIGHT);
    await pickKind(user, "Kind 8", "Gym");
    await user.click(screen.getByRole("button", { name: "Add to notes" }));
    await pickKind(user, "Gym", "Kind 8");
    expect(textbox("From")).toHaveValue("SFO");
  });
});

// AC-5 at the form passes on arrival in part (today's form has no notice at
// all); its first assertion - the flight kind's From - does not. The
// PlaceFields suite holds the absence assertions DV-3 earns.
describe("CAL-139 AC-5: a non-flight event that never had a From has no notice (Blocks 0, 3)", () => {
  it.each([
    ["Gym", GYM.id],
    ['the kind NAMED "Flights" with no booking type', NAMED_FLIGHTS.id],
  ])(
    'under %s with From "": Location, no From or To, no status, no Add to notes',
    (_name, kindId) => {
      renderPlace({ ...FLIGHT, kindId: FLIGHT_KIND.id, from: "" });
      expect(textbox("From")).toHaveValue("");
      cleanup();
      renderPlace({ ...FLIGHT, kindId, from: "" });
      expect(textbox("Location")).toHaveValue("JFK");
      noTextbox("From");
      noTextbox("To");
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.queryByRole("button", { name: "Add to notes" })).toBeNull();
    },
  );
});

// CAL-143 Contract, Block 4. MECHANICAL: the review screen's slot, and that a
// form without it (the event sheet) is the form it was. React's own ids differ
// from one render to the next, so they are taken out before comparing.
describe("CAL-143 the slot between the place fields and Notes (Block 4)", () => {
  function markup(value: EventFormValue, slot: boolean) {
    const { container } = render(
      <MemoryRouter>
        <EventForm
          value={value}
          onChange={() => {}}
          errors={{}}
          kinds={PLACE_KINDS}
          kindRemoved={false}
          titleId="the-title"
          {...(slot ? { beforeNotes: <p data-testid="slot">Slot</p> } : {})}
        />
      </MemoryRouter>,
    );
    return container.firstElementChild as HTMLElement;
  }
  const html = (root: HTMLElement) =>
    root.outerHTML.replace(/_r_[0-9a-z]+_/g, "ID");

  it.each([
    ["Location", { ...FLIGHT, kindId: GYM.id, from: "" }],
    ["To", FLIGHT],
  ])(
    "after %s and before Notes, a child of the form's root; without it the markup is the same but for the slot",
    (place, value) => {
      const root = markup(value, true);
      const slot = screen.queryByTestId("slot");
      expect(slot?.parentElement).toBe(root);
      expect(slot?.previousElementSibling).toContainElement(textbox(place));
      expect(slot?.nextElementSibling).toContainElement(textbox("Notes"));
      slot?.remove();
      const withSlot = html(root);
      cleanup();
      expect(html(markup(value, false))).toBe(withSlot);
    },
  );
});
