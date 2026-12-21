import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type JSX, useState } from "react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { LOW_HELPER, MISSING_HELPER } from "../capture/confirmSummary";
import { PlaceFields } from "./PlaceFields";

// CAL-139 Contract, Blocks 3 and 4 (AC-1, AC-3, AC-5 at the component).
// SETTLED copy, read out of docs/wiki/design/kind-templates.md ("Flight
// places: From and To", "Changing an event's kind") and voice.md ("Booking
// type and flight places"): the labels "From", "To", "Location", the
// placeholder "Airport or city", the notice "From ({short}) is kept but not
// shown for this kind.", the button "Add to notes" and "Added to notes.".
// The short place inside the notice is Block 2's table, not derived here.
// MECHANICAL: the onChange patches are pinned exactly - only the keys that
// change. A Host keeps the props in state and merges each patch, as
// EventForm does, so a change is seen both as the patch and on screen.

type Patch = { location?: string; from?: string; notes?: string };
type Props = {
  flight: boolean;
  location: string;
  from: string;
  notes: string;
  state?: "low" | "missing";
};

const NOTICE_SFO = "From (SFO) is kept but not shown for this kind.";
const ADDED = "Added to notes.";

function Host(props: {
  initial: Props;
  onChange: (patch: Patch) => void;
  /** Lets a test flip `flight` from outside, as a kind change does. */
  expose?: (set: (next: Partial<Props>) => void) => void;
}): JSX.Element {
  const [p, setP] = useState(props.initial);
  props.expose?.((next) => setP((prev) => ({ ...prev, ...next })));
  return (
    <PlaceFields
      flight={p.flight}
      location={p.location}
      from={p.from}
      notes={p.notes}
      state={p.state}
      onChange={(patch) => {
        props.onChange(patch);
        setP((prev) => ({ ...prev, ...patch }));
      }}
    />
  );
}

function renderPlaces(initial: Partial<Props> = {}) {
  const user = userEvent.setup();
  const onChange: Mock<(patch: Patch) => void> = vi.fn();
  let setProps: (next: Partial<Props>) => void = () => undefined;
  const view = render(
    <Host
      initial={{
        flight: false,
        location: "JFK",
        from: "",
        notes: "",
        ...initial,
      }}
      onChange={onChange}
      expose={(set) => {
        setProps = set;
      }}
    />,
  );
  return {
    user,
    onChange,
    container: view.container,
    rerenderWith: (next: Partial<Props>) => act(() => setProps(next)),
  };
}

const box = (name: string) => screen.getByRole("textbox", { name });
const noBox = (name: string) =>
  expect(screen.queryByRole("textbox", { name })).toBeNull();
const status = () => screen.getByRole("status");
const addButton = () => screen.getByRole("button", { name: "Add to notes" });
const describedBy = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
const follows = (a: Element, b: Element) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const labelOf = (el: HTMLElement) =>
  (el as HTMLInputElement).labels?.[0] ?? null;
const glyphIn = (el: Element | null) =>
  el?.querySelector('svg[data-glyph="warning"]') ?? null;

afterEach(() => {
  cleanup();
});

describe("CAL-139 PlaceFields, not a flight kind: Location as today (Block 3)", () => {
  it('one textbox "Location" holding location, no "From" and no "To"', () => {
    renderPlaces({ location: "Clinic" });
    expect(box("Location")).toHaveValue("Clinic");
    expect(box("Location")).toHaveAttribute("type", "text");
    noBox("From");
    noBox("To");
  });

  it("Location has no placeholder and no maxLength, as today", () => {
    renderPlaces();
    expect(box("Location")).not.toHaveAttribute("placeholder");
    expect(box("Location")).not.toHaveAttribute("maxlength");
  });

  it("Location is labelled by a visible <label>", () => {
    renderPlaces();
    expect(labelOf(box("Location"))?.textContent).toBe("Location");
  });

  it("typing in Location calls onChange with { location } alone", async () => {
    const { user, onChange } = renderPlaces({ location: "" });
    await user.type(box("Location"), "Pool");
    expect(onChange.mock.lastCall).toStrictEqual([{ location: "Pool" }]);
    expect(
      onChange.mock.calls.every(([p]) => Object.keys(p).join() === "location"),
    ).toBe(true);
  });

  it("a low state marks the Location wrapper: data-state, the glyph in the label, the helper describing the input, no aria-invalid", () => {
    renderPlaces({ state: "low" });
    const input = box("Location");
    const wrapper = input.closest("[data-state]") as HTMLElement;
    expect(wrapper).toHaveAttribute("data-state", "low");
    expect(wrapper).toContainElement(labelOf(input));
    expect(glyphIn(labelOf(input))).toHaveAttribute("aria-hidden", "true");
    expect(input).toHaveAccessibleName("Location");
    expect(input).toHaveAccessibleDescription(LOW_HELPER);
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("a missing state reads the missing helper", () => {
    renderPlaces({ state: "missing" });
    expect(box("Location").closest("[data-state]")).toHaveAttribute(
      "data-state",
      "missing",
    );
    expect(box("Location")).toHaveAccessibleDescription(MISSING_HELPER);
  });

  it("no state: no data-state, no glyph, no aria-describedby", () => {
    const { container } = renderPlaces();
    expect(container.querySelector("[data-state]")).toBeNull();
    expect(glyphIn(container)).toBeNull();
    expect(box("Location")).not.toHaveAttribute("aria-describedby");
  });
});

describe("CAL-139 PlaceFields, a flight kind: From and To where Location was (AC-1, Block 3)", () => {
  it('textboxes "From" holding from and "To" holding location, and no textbox "Location"', () => {
    renderPlaces({ flight: true, from: "SFO", location: "JFK" });
    expect(box("From")).toHaveValue("SFO");
    expect(box("To")).toHaveValue("JFK");
    noBox("Location");
  });

  it('both are text inputs with the placeholder "Airport or city", labelled by visible <label>s', () => {
    renderPlaces({ flight: true });
    for (const name of ["From", "To"]) {
      expect(box(name)).toHaveAttribute("type", "text");
      expect(box(name)).toHaveAttribute("placeholder", "Airport or city");
      expect(labelOf(box(name))?.textContent).toBe(name);
    }
  });

  it("From comes before To in the document, each in its own field wrapper", () => {
    renderPlaces({ flight: true });
    expect(follows(box("From"), box("To"))).toBe(true);
    const fromLabel = labelOf(box("From"));
    const toLabel = labelOf(box("To"));
    expect(fromLabel?.parentElement).not.toBe(toLabel?.parentElement);
    expect(fromLabel?.parentElement).toContainElement(box("From"));
    expect(toLabel?.parentElement).toContainElement(box("To"));
  });

  it("Tab moves From -> To", async () => {
    const { user } = renderPlaces({ flight: true });
    box("From").focus();
    await user.tab();
    expect(box("To")).toHaveFocus();
  });

  it("typing in From calls onChange with { from } alone; in To with { location } alone", async () => {
    const { user, onChange } = renderPlaces({
      flight: true,
      from: "",
      location: "",
    });
    await user.type(box("From"), "SFO");
    expect(onChange.mock.lastCall).toStrictEqual([{ from: "SFO" }]);
    expect(box("From")).toHaveValue("SFO");
    onChange.mockClear();
    await user.type(box("To"), "JFK");
    expect(onChange.mock.lastCall).toStrictEqual([{ location: "JFK" }]);
    expect(box("To")).toHaveValue("JFK");
    expect(
      onChange.mock.calls.every(([p]) => Object.keys(p).join() === "location"),
    ).toBe(true);
  });

  it("with a From stored there is no notice and no Add to notes on a flight kind", () => {
    renderPlaces({ flight: true, from: "SFO" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to notes" })).toBeNull();
  });

  it("neither is validated: no aria-invalid on From or To", () => {
    renderPlaces({ flight: true });
    expect(box("From")).not.toHaveAttribute("aria-invalid");
    expect(box("To")).not.toHaveAttribute("aria-invalid");
  });

  it("a low state marks the To wrapper and To's input, never From", () => {
    renderPlaces({ flight: true, state: "low" });
    const to = box("To");
    expect(to.closest("[data-state]")).toHaveAttribute("data-state", "low");
    expect(glyphIn(labelOf(to))).toHaveAttribute("aria-hidden", "true");
    expect(to).toHaveAccessibleName("To");
    expect(to).toHaveAccessibleDescription(LOW_HELPER);
    expect(box("From").closest("[data-state]")).toBeNull();
    expect(glyphIn(labelOf(box("From")))).toBeNull();
    expect(box("From")).not.toHaveAttribute("aria-describedby");
  });
});

describe("CAL-139 AC-3: the notice when a non-flight kind holds a From (Block 4)", () => {
  it(`From SFO: a role="status" paragraph reads exactly "${NOTICE_SFO}"`, () => {
    renderPlaces({ from: "SFO" });
    expect(status().tagName).toBe("P");
    expect(status().textContent).toBe(NOTICE_SFO);
    noBox("From");
    expect(box("Location")).toHaveValue("JFK");
  });

  it.each([
    ["San Francisco (SFO), Terminal 2", "SFO"],
    ["Paris Charles de Gaulle Airport", "Paris Charles de…"],
    ["London Heathrow, UK", "London Heathrow"],
    ["  Oakland  ", "Oakland"],
  ])(
    "From %j is shown in the notice by its short place, %j (Block 2's table)",
    (from, short) => {
      renderPlaces({ from });
      expect(status().textContent).toBe(
        `From (${short}) is kept but not shown for this kind.`,
      );
    },
  );

  it("the notice sits inside Location's wrapper, after the input, and describes the Location input", () => {
    renderPlaces({ from: "SFO" });
    const input = box("Location");
    const wrapper = labelOf(input)?.parentElement as HTMLElement;
    expect(wrapper).toContainElement(input);
    expect(wrapper).toContainElement(status());
    expect(follows(input, status())).toBe(true);
    const id = status().getAttribute("id") ?? "";
    expect(id).not.toBe("");
    expect(describedBy(input)).toStrictEqual([id]);
  });

  it("with a low state: the helper, then the notice - in the DOM and in aria-describedby", () => {
    renderPlaces({ from: "SFO", state: "low" });
    const input = box("Location");
    const helper = screen.getByText(LOW_HELPER);
    expect(follows(helper, status())).toBe(true);
    expect(describedBy(input)).toStrictEqual([
      helper.getAttribute("id"),
      status().getAttribute("id"),
    ]);
  });

  it('"Add to notes" is a type="button" sibling after the paragraph, not inside it', () => {
    renderPlaces({ from: "SFO" });
    const button = addButton();
    expect(button).toHaveAttribute("type", "button");
    expect(status()).not.toContainElement(button);
    expect(button.parentElement).toBe(status().parentElement);
    expect(follows(status(), button)).toBe(true);
  });

  it('activating it: onChange({ notes }) once in the design\'s wording, "Added to notes.", the button gone, focus on Location', async () => {
    const { user, onChange } = renderPlaces({
      from: "SFO",
      notes: "Window seat",
    });
    const region = status();
    await user.click(addButton());
    expect(onChange.mock.calls).toStrictEqual([
      [{ notes: "Window seat\n\nFrom: SFO" }],
    ]);
    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe(ADDED);
    expect(screen.queryByRole("button", { name: "Add to notes" })).toBeNull();
    expect(box("Location")).toHaveFocus();
  });

  it("empty notes: the line alone, no blank line before it", async () => {
    const { user, onChange } = renderPlaces({ from: "SFO", notes: "" });
    await user.click(addButton());
    expect(onChange.mock.calls).toStrictEqual([[{ notes: "From: SFO" }]]);
  });

  it("the whole From goes into Notes, not the short one", async () => {
    const { user, onChange } = renderPlaces({
      from: "San Francisco (SFO)",
      notes: "Window seat",
    });
    await user.click(addButton());
    expect(onChange.mock.calls).toStrictEqual([
      [{ notes: "Window seat\n\nFrom: San Francisco (SFO)" }],
    ]);
  });

  it('notes already ending with the line: onChange is not called, and the notice still becomes "Added to notes."', async () => {
    const { user, onChange } = renderPlaces({
      from: "SFO",
      notes: "Window seat\n\nFrom: SFO",
    });
    await user.click(addButton());
    expect(onChange).not.toHaveBeenCalled();
    expect(status().textContent).toBe(ADDED);
    expect(screen.queryByRole("button", { name: "Add to notes" })).toBeNull();
    expect(box("Location")).toHaveFocus();
  });

  it("the stored From is untouched: no patch names from", async () => {
    const { user, onChange } = renderPlaces({ from: "SFO", notes: "x" });
    await user.click(addButton());
    expect(onChange.mock.calls.some(([p]) => "from" in p)).toBe(false);
  });

  it("flight on and off again: the kept sentence and the button are back, and pressing again appends nothing", async () => {
    const { user, onChange, rerenderWith } = renderPlaces({
      from: "SFO",
      notes: "Window seat",
    });
    await user.click(addButton());
    expect(onChange).toHaveBeenCalledTimes(1);
    rerenderWith({ flight: true });
    expect(await screen.findByRole("textbox", { name: "From" })).toHaveValue(
      "SFO",
    );
    expect(screen.queryByRole("status")).toBeNull();
    rerenderWith({ flight: false });
    expect((await screen.findByRole("status")).textContent).toBe(NOTICE_SFO);
    await user.click(addButton());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(status().textContent).toBe(ADDED);
  });

  it("the notice follows the From while the field is hidden: a From changed by the host changes the sentence", async () => {
    const { rerenderWith } = renderPlaces({ from: "SFO" });
    const region = status();
    rerenderWith({ from: "OAK" });
    await screen.findByText("From (OAK) is kept but not shown for this kind.");
    expect(screen.getByRole("status")).toBe(region);
  });
});

// AC-5. A new module, so these cannot pass on arrival: the suite fails at
// import in RED. DV-3 (Owner: GATES) earns the absence assertions by reducing
// the notice's condition to "not a flight kind".
describe("CAL-139 AC-5: no notice without a From (Block 3)", () => {
  it.each([
    ['""', ""],
    ['"   " (blank)', "   "],
  ])(
    "not a flight kind, From %s: no role=status element and no Add to notes button",
    (_name, from) => {
      const { container } = renderPlaces({ from, notes: "Window seat" });
      expect(screen.queryByRole("status")).toBeNull();
      expect(container.querySelector('[role="status"]')).toBeNull();
      expect(screen.queryByRole("button", { name: "Add to notes" })).toBeNull();
      expect(container.querySelector("button")).toBeNull();
      expect(box("Location")).not.toHaveAttribute("aria-describedby");
    },
  );
});
