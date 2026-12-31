import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type JSX, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { parseCss } from "../test/css";
import { DetailLines } from "./DetailLines";
import type { ReviewDetail } from "./reviewDetails";

// CAL-143 Contract, Block 5 (AC-1, AC-2, AC-5, AC-6, AC-8; accessibility.md
// "Detail line" and "Add a detail"). MECHANICAL: roles, names, wiring and
// where focus goes. The group alone, controlled by a host that keeps the lines
// in state, so a change is seen both as onChange's argument and on screen.
// jsdom has no layout: sizes and wrapping are not tested here.

const LOW_TEXT = "Not sure about this — check it";
const HINT = "These are added to the event's notes when you save.";

const line = (label: string, value = "", low = false): ReviewDetail => ({
  label,
  value,
  low,
});

const CONFIRMATION = line("Confirmation number", "K7PLQ2");
const FLIGHT = line("Flight number", "UA 328");
const EARLY = line("Arrive early", "2 hours before");
const WEAR = line("What to wear", "Layers");
const BRING = line("What to bring", "Passport");
const BEFORE = line("Before you go", "Check in");

function setup(
  initial: ReviewDetail[],
  options: { captured?: ReviewDetail[]; template?: string | null } = {},
) {
  const user = userEvent.setup();
  const onChange = vi.fn<(details: ReviewDetail[]) => void>();
  const submitted = vi.fn<() => void>();
  function Host({ template }: { template: string | null }): JSX.Element {
    const [details, setDetails] = useState(initial);
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitted();
        }}
      >
        <DetailLines
          details={details}
          captured={options.captured ?? initial}
          template={template}
          onChange={(next: ReviewDetail[]) => {
            onChange(next);
            setDetails(next);
          }}
        />
      </form>
    );
  }
  const { rerender } = render(
    <Host
      template={options.template === undefined ? "flight" : options.template}
    />,
  );
  /** The owner chooses a kind of another booking type; the lines stay. */
  const changeTemplate = (template: string | null) =>
    rerender(<Host template={template} />);
  return { user, onChange, submitted, changeTemplate };
}

const group = () =>
  screen.getByRole("group", { name: "Details for the notes" });
const input = (label: string) =>
  screen.getByRole("textbox", { name: label }) as HTMLInputElement;
const remove = (label: string) =>
  screen.getByRole("button", { name: `Remove ${label}` });
const addButton = () => screen.queryByRole("button", { name: "Add a detail" });
const add = () => screen.getByRole("button", { name: "Add a detail" });
const choices = () => screen.queryByRole("group", { name: "Choose a detail" });
const choice = (label: string) =>
  within(screen.getByRole("group", { name: "Choose a detail" })).getByRole(
    "button",
    { name: label },
  );

/** Each line as shown: its label, its value. */
const shown = () =>
  within(group())
    .queryAllByRole("textbox")
    .map((box) => [
      (box as HTMLInputElement).labels?.[0]?.textContent,
      (box as HTMLInputElement).value,
    ]);

/** The labels offered while the choices are open; null while closed. */
const offered = () => {
  const open = choices();
  return open === null
    ? null
    : within(open)
        .queryAllByRole("button")
        .map((b) => b.textContent);
};

describe("CAL-143 AC-1: each detail is a line with an editable value and a Remove (Block 5)", () => {
  it("a fieldset named by its legend, described by the hint, with one text input and one Remove per line", () => {
    setup([CONFIRMATION, FLIGHT]);
    expect(group().tagName).toBe("FIELDSET");
    expect(group().querySelector("legend")).toHaveTextContent(
      /^Details for the notes$/,
    );
    expect(group()).toHaveAccessibleDescription(HINT);
    expect(shown()).toStrictEqual([
      ["Confirmation number", "K7PLQ2"],
      ["Flight number", "UA 328"],
    ]);
    for (const label of ["Confirmation number", "Flight number"]) {
      expect(input(label)).toHaveAttribute("type", "text");
      expect(input(label)).toHaveAttribute("maxlength", "200");
      expect(input(label)).not.toHaveAttribute("aria-describedby");
      expect(input(label).closest("[data-state]")).toBeNull();
    }
    const button = remove("confirmation number");
    expect(button).toHaveAttribute("type", "button");
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(remove("flight number")).toHaveAttribute("type", "button");
  });

  it("Tab goes line by line, value then Remove, and ends on Add a detail", async () => {
    const { user } = setup([CONFIRMATION, FLIGHT]);
    const stops = [
      input("Confirmation number"),
      remove("confirmation number"),
      input("Flight number"),
      remove("flight number"),
      add(),
    ];
    for (const stop of stops) {
      await user.tab();
      expect(stop).toHaveFocus();
    }
  });

  it("typing changes that line's value and no other", async () => {
    const { user, onChange } = setup([CONFIRMATION, FLIGHT]);
    await user.type(input("Flight number"), "9");
    expect(onChange.mock.calls).toStrictEqual([
      [[CONFIRMATION, line("Flight number", "UA 3289")]],
    ]);
    expect(input("Flight number")).toHaveValue("UA 3289");
  });

  it("clearing a value keeps the line, with no error", async () => {
    const { user, onChange } = setup([CONFIRMATION, FLIGHT]);
    await user.clear(input("Flight number"));
    expect(onChange).toHaveBeenLastCalledWith([
      CONFIRMATION,
      line("Flight number"),
    ]);
    expect(shown()).toStrictEqual([
      ["Confirmation number", "K7PLQ2"],
      ["Flight number", ""],
    ]);
    expect(input("Flight number")).not.toHaveAttribute("aria-invalid");
    expect(input("Flight number").closest("[data-state]")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a captured value over 200 characters is shown whole, takes no more, and can be shortened", async () => {
    const long = "a".repeat(250);
    const { user } = setup([line("Before you go", long)]);
    expect(input("Before you go")).toHaveValue(long);
    await user.type(input("Before you go"), "b");
    expect(input("Before you go")).toHaveValue(long);
    await user.type(input("Before you go"), "{Backspace}");
    expect(input("Before you go")).toHaveValue("a".repeat(249));
  });
});

describe("CAL-143 AC-2: a low line is marked as a core field is (Block 5)", () => {
  const LOW = line("Flight number", "UA 328", true);

  it("the glyph in its label, the helper describing its input, data-state on the line; the plain line has none of them", () => {
    setup([CONFIRMATION, LOW]);
    const field = input("Flight number").closest("[data-state]");
    expect(field?.tagName).toBe("DIV");
    expect(field).toHaveAttribute("data-state", "low");
    expect(within(field as HTMLElement).getAllByRole("textbox")).toHaveLength(
      1,
    );
    expect(
      input("Flight number").labels?.[0]?.lastElementChild,
    ).toHaveAttribute("data-glyph", "warning");
    // One id, with no space in it, though the label has one.
    const helperId = input("Flight number").getAttribute("aria-describedby");
    expect(document.getElementById(helperId ?? "")).toHaveTextContent(LOW_TEXT);
    expect(input("Flight number")).toHaveAccessibleDescription(LOW_TEXT);
    expect(input("Flight number")).not.toHaveAttribute("aria-invalid");
    expect(group().querySelectorAll('[data-glyph="warning"]')).toHaveLength(1);
    expect(input("Confirmation number").closest("[data-state]")).toBeNull();
    expect(input("Confirmation number")).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  it("the mark stays while the owner edits", async () => {
    const { user, onChange } = setup([LOW]);
    await user.type(input("Flight number"), "9");
    expect(onChange).toHaveBeenLastCalledWith([
      line("Flight number", "UA 3289", true),
    ]);
    expect(input("Flight number")).toHaveAccessibleDescription(LOW_TEXT);
  });

  it("DetailLines.module.css gives a marked line's input the background var(--color-warning-subtle)", () => {
    const css = readFileSync(
      join(import.meta.dirname, "DetailLines.module.css"),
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
    expect(tinted[0]).toMatch(/\[data-state(?:="low")?\].*input/);
  });
});

describe("CAL-143 Remove: the line goes and focus stays in the group (Block 5)", () => {
  it.each<[string, string, string, string[]]>([
    [
      "the first: the next line's value",
      "confirmation number",
      "Flight number",
      ["Flight number", "Arrive early"],
    ],
    [
      "one in the middle: the next line's value",
      "flight number",
      "Arrive early",
      ["Confirmation number", "Arrive early"],
    ],
    [
      "the last: the previous line's value",
      "arrive early",
      "Flight number",
      ["Confirmation number", "Flight number"],
    ],
  ])("%s", async (_name, removed, focused, left) => {
    const { user, onChange } = setup([CONFIRMATION, FLIGHT, EARLY]);
    await user.click(remove(removed));
    expect(shown().map(([label]) => label)).toStrictEqual(left);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input(focused)).toHaveFocus();
  });

  it("the only one: Add a detail, and the hint goes with it", async () => {
    const { user, onChange } = setup([FLIGHT]);
    await user.click(remove("flight number"));
    expect(onChange.mock.calls).toStrictEqual([[[]]]);
    expect(add()).toHaveFocus();
    expect(screen.queryByText(HINT)).toBeNull();
    expect(group()).not.toHaveAttribute("aria-describedby");
  });
});

describe("CAL-143 AC-5, AC-6: Add a detail (Block 5)", () => {
  it("closed at first; pressed, it opens the group it controls, one button per label; pressed again, it closes", async () => {
    const { user, onChange } = setup([FLIGHT, WEAR]);
    expect(add()).toHaveAttribute("type", "button");
    expect(add()).toHaveAttribute("aria-expanded", "false");
    expect(offered()).toBeNull();
    await user.click(add());
    expect(add()).toHaveAttribute("aria-expanded", "true");
    expect(offered()).toStrictEqual([
      "Confirmation number",
      "Arrive early",
      "What to bring",
      "Before you go",
    ]);
    expect(choices()).toHaveAttribute(
      "id",
      add().getAttribute("aria-controls") ?? "none",
    );
    expect(choice("Arrive early")).toHaveAttribute("type", "button");
    await user.click(add());
    expect(add()).toHaveAttribute("aria-expanded", "false");
    expect(offered()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  // An author `display` beats the browser's own `[hidden]` rule, and the app has
  // no global one, so a flex row of choices would show while closed. jsdom
  // loads no stylesheet: the rule is read as text.
  it("closed choices are not shown by their own layout: the rule that gives them display is only for :not([hidden])", () => {
    setup([]);
    const rules = parseCss(
      readFileSync(join(import.meta.dirname, "DetailLines.module.css"), "utf8"),
    );
    const laidOut = rules.filter((r) => r.prelude.includes(":not([hidden])"));
    expect(laidOut).toHaveLength(1);
    expect(laidOut[0]?.body).toMatch(/(?:^|;)\s*display\s*:\s*flex\s*(?:;|$)/);
    const name = /^\.([\w-]+):not\(\[hidden\]\)$/.exec(
      laidOut[0]?.prelude ?? "",
    )?.[1];
    const closed = document.getElementById(
      add().getAttribute("aria-controls") ?? "",
    );
    expect(closed).toHaveAttribute("hidden");
    expect(closed?.className).toContain(name);
    expect(
      rules
        .filter((r) => r !== laidOut[0] && /(?:^|;)\s*display\s*:/.test(r.body))
        .filter((r) => r.prelude.includes(`.${name}`)),
    ).toStrictEqual([]);
  });

  it.each([
    ["hotel", ["Room type", "Room details", "Guests", "Arrive early"]],
    ["movie", ["Screen", "Seats", "Arrive early"]],
    [null, ["Arrive early"]],
  ])("booking type %s offers its own labels", async (template, expected) => {
    const { user } = setup([WEAR, BRING, BEFORE], { template });
    await user.click(add());
    expect(offered()).toStrictEqual(expected);
  });

  it("by keyboard: Tab from the button reaches the first label, and Enter adds it in its place, closes the choices and focuses its value", async () => {
    const { user, onChange, submitted } = setup([CONFIRMATION, EARLY]);
    add().focus();
    await user.keyboard("{Enter}");
    await user.tab();
    expect(choice("Flight number")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onChange.mock.calls).toStrictEqual([
      [[CONFIRMATION, line("Flight number"), EARLY]],
    ]);
    expect(offered()).toBeNull();
    expect(add()).toHaveAttribute("aria-expanded", "false");
    expect(input("Flight number")).toHaveFocus();
    expect(submitted).not.toHaveBeenCalled();
  });

  it("the first line of all: the hint comes with it", async () => {
    const { user } = setup([]);
    await user.click(add());
    await user.click(choice("Before you go"));
    expect(shown()).toStrictEqual([["Before you go", ""]]);
    expect(group()).toHaveAccessibleDescription(HINT);
    expect(input("Before you go")).toHaveFocus();
  });

  it("Escape in the choices closes them, adds nothing and focuses Add a detail", async () => {
    const { user, onChange } = setup([CONFIRMATION]);
    await user.click(add());
    choice("Arrive early").focus();
    await user.keyboard("{Escape}");
    expect(offered()).toBeNull();
    expect(add()).toHaveAttribute("aria-expanded", "false");
    expect(add()).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a removed captured line is offered again and comes back as captured, value and mark, not as edited", async () => {
    const low = line("Flight number", "UA 328", true);
    const { user, onChange } = setup([CONFIRMATION, low, EARLY]);
    await user.type(input("Flight number"), "9");
    await user.click(remove("flight number"));
    await user.click(add());
    await user.click(choice("Flight number"));
    expect(onChange).toHaveBeenLastCalledWith([CONFIRMATION, low, EARLY]);
    expect(input("Flight number")).toHaveValue("UA 328");
    expect(input("Flight number")).toHaveAccessibleDescription(LOW_TEXT);
    expect(input("Flight number")).toHaveFocus();
  });

  it("nothing left to offer: no button and no choices, before and after the last one is chosen", async () => {
    const { user } = setup([EARLY, WEAR, BRING], { template: null });
    await user.click(add());
    expect(offered()).toStrictEqual(["Before you go"]);
    await user.click(choice("Before you go"));
    expect(input("Before you go")).toHaveFocus();
    expect(addButton()).toBeNull();
    expect(choices()).toBeNull();
    await user.click(remove("before you go"));
    expect(add()).toHaveAttribute("aria-expanded", "false");
  });

  it("choices open when a kind change leaves nothing to offer stay closed when the kind is changed back, until the button is pressed", async () => {
    const { user, onChange, changeTemplate } = setup(
      [CONFIRMATION, FLIGHT, EARLY, WEAR, BRING, BEFORE],
      { template: "hotel" },
    );
    const hotelOnly = ["Room type", "Room details", "Guests"];
    await user.click(add());
    expect(add()).toHaveAttribute("aria-expanded", "true");
    expect(offered()).toStrictEqual(hotelOnly);
    changeTemplate("flight");
    expect(addButton()).toBeNull();
    expect(choices()).toBeNull();
    changeTemplate("hotel");
    expect(add()).toHaveAttribute("aria-expanded", "false");
    expect(offered()).toBeNull();
    await user.click(add());
    expect(add()).toHaveAttribute("aria-expanded", "true");
    expect(offered()).toStrictEqual(hotelOnly);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("CAL-143 AC-8: no line (Block 5)", () => {
  it("the group holds its legend and Add a detail, and nothing else", () => {
    setup([]);
    expect(
      within(group())
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toStrictEqual(["Add a detail"]);
    expect(shown()).toStrictEqual([]);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(group()).not.toHaveAttribute("aria-describedby");
  });

  it("adding and removing announce nothing of their own: no status, no alert", async () => {
    const { user } = setup([FLIGHT]);
    await user.click(remove("flight number"));
    await user.click(add());
    expect(offered()).toContain("Flight number");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
