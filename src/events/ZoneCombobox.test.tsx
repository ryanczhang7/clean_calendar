import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type JSX, type KeyboardEvent, useState } from "react";
import { describe, expect, it, type Mock, vi } from "vitest";
import { listZones } from "../domain/zoneList";
import { ZoneCombobox } from "./ZoneCombobox";

// CAL-165 Contract, Block 2 (AC-1; time-zones.md "Zone combobox", "The cap",
// "Locked"; accessibility.md "Live regions"). MECHANICAL: roles, names,
// aria-expanded, the active option (aria-activedescendant on the input), the
// rows and each key are pinned exactly as Block 2 gives them.
//
// The harness: the combobox is controlled (its value follows onChange) inside
// a <form> with a submit button, so an Enter that is not prevented submits;
// a parent element's React onKeyDown records every key that reaches it and
// whether it arrived prevented - the shape of EventSheet.tsx's own handler.
// No test sets process.env.TZ: the device zone is the `device` prop.

const LABEL = "Start time zone";
const CHICAGO = "America/Chicago";
const LA = "America/Los_Angeles";
const TOKYO = "Asia/Tokyo";
const SEOUL = "Asia/Seoul";
/** Thursday 10 Dec 2026, noon in Chicago: Los Angeles is GMT-8. */
const AT = new Date("2026-12-10T18:00:00Z");

const ROW = {
  chicago: "Chicago · Central Time · GMT-6",
  la: "Los Angeles · Pacific Time · GMT-8",
  london: "London · United Kingdom Time · GMT",
  utc: "UTC · GMT",
  seoul: "Seoul · Korean Standard Time · GMT+9",
  tokyo: "Tokyo · Japan Standard Time · GMT+9",
  kolkata: "Kolkata · India Standard Time · GMT+5:30",
  sanFrancisco: "San Francisco — Los Angeles · Pacific Time · GMT-8",
} as const;

const CAP_EMPTY = "Type a city or an offset to see more time zones.";
const CAP_QUERY = "Keep typing to narrow the list.";

/** A small list: with device Chicago and value LA, listZones gives these six
 *  (it adds Etc/UTC), by offset then city. No cap row: six is under 50. */
const SMALL = [TOKYO, SEOUL, "Europe/London"] as const;

type Props = Parameters<typeof ZoneCombobox>[0];
type Key = { key: string; prevented: boolean };

function setup(overrides: Partial<Omit<Props, "onChange">> = {}) {
  const onChange: Mock<(zone: string) => void> = vi.fn();
  const onSubmit = vi.fn();
  const keys: Key[] = [];
  function Harness(): JSX.Element {
    const [value, setValue] = useState(overrides.value ?? LA);
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <fieldset
          onKeyDown={(e: KeyboardEvent) =>
            keys.push({
              key: e.key,
              prevented: e.defaultPrevented || e.nativeEvent.defaultPrevented,
            })
          }
        >
          <ZoneCombobox
            label={LABEL}
            at={AT}
            device={CHICAGO}
            {...overrides}
            value={value}
            onChange={(zone: string) => {
              onChange(zone);
              setValue(zone);
            }}
          />
        </fieldset>
        <button type="submit">Save</button>
        <button type="button">Next</button>
      </form>
    );
  }
  render(<Harness />);
  const input = screen.getByRole("combobox", { name: LABEL });
  /** Keys of `name` that reached the parent NOT prevented. */
  const unprevented = (name: string) =>
    keys.filter((k) => k.key === name && !k.prevented).length;
  return { user: userEvent.setup(), input, onChange, onSubmit, unprevented };
}

function listbox(): HTMLElement {
  return screen.getByRole("listbox", { name: LABEL });
}

/** The text of every rendered option, in document order. The option's text
 *  content is exactly its row text (Block 2, amended in RED). */
function optionTexts(container: HTMLElement = listbox()): string[] {
  return within(container)
    .queryAllByRole("option")
    .map((o) => o.textContent ?? "");
}

function option(text: string): HTMLElement {
  const found = within(listbox())
    .queryAllByRole("option")
    .filter((o) => o.textContent === text);
  expect(found, `exactly one option reading "${text}"`).toHaveLength(1);
  return found[0] as HTMLElement;
}

/** The option aria-activedescendant names, or null when the attribute is
 *  absent. A dangling id fails here rather than reading as "none". */
function active(input: HTMLElement): HTMLElement | null {
  const id = input.getAttribute("aria-activedescendant");
  if (id === null) return null;
  const el = document.getElementById(id);
  expect(el, `aria-activedescendant="${id}" names an element`).not.toBeNull();
  expect(el).toHaveAttribute("role", "option");
  return el;
}

function activeText(input: HTMLElement): string | null {
  return active(input)?.textContent ?? null;
}

/** The listbox's direct child whose whole text is `text` (the cap row is a
 *  direct child of the listbox, Block 2). */
function capRow(text: string): HTMLElement {
  const box = listbox();
  const found = [...box.children].filter((c) => c.textContent === text);
  expect(
    found,
    `one direct child of the listbox reading "${text}"`,
  ).toHaveLength(1);
  return found[0] as HTMLElement;
}

describe("ZoneCombobox (AC-1): role, name and expanded state", () => {
  it("is a text combobox named by its visible label, collapsed and showing the zone's short label", () => {
    const { input } = setup();
    expect(input.tagName).toBe("INPUT");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(LABEL).tagName).toBe("LABEL");
    expect(input).toHaveValue("Los Angeles · GMT-8");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("passes describedBy through as aria-describedby", () => {
    const { input } = setup({ describedBy: "zone-help zone-error" });
    expect(input).toHaveAttribute("aria-describedby", "zone-help zone-error");
  });

  it("selects its text on focus, so typing replaces it", () => {
    const { input } = setup();
    act(() => input.focus());
    const value = (input as HTMLInputElement).value;
    expect(value).toBe("Los Angeles · GMT-8");
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    expect((input as HTMLInputElement).selectionEnd).toBe(value.length);
  });

  it("opens on focus with no active option, so Enter changes nothing until an arrow key picks one", async () => {
    const { user, input, onChange, onSubmit, unprevented } = setup({
      zoneIds: SMALL,
    });
    await user.tab();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "true");
    const box = listbox();
    expect(box.tagName).toBe("UL");
    expect(input.getAttribute("aria-controls")).toBe(box.id);
    expect(box.id).not.toBe("");
    expect(input).not.toHaveAttribute("aria-activedescendant");

    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(unprevented("Enter")).toBe(0);

    await user.keyboard("{ArrowDown}");
    expect(activeText(input)).toBe(ROW.chicago);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(CHICAGO);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(unprevented("Enter")).toBe(0);
  });
});

describe("ZoneCombobox (AC-1): the rows", () => {
  it("groups the empty-query list into 'Your time zone' and 'All time zones', with no 'Recent'", async () => {
    const { user, input } = setup({ zoneIds: SMALL });
    await user.tab();
    const box = listbox();
    const yours = within(box).getByRole("group", { name: "Your time zone" });
    const all = within(box).getByRole("group", { name: "All time zones" });
    expect(within(box).queryByRole("group", { name: /recent/i })).toBeNull();
    expect(optionTexts(yours)).toEqual([ROW.chicago]);
    expect(optionTexts(all)).toEqual([
      ROW.la,
      ROW.london,
      ROW.utc,
      ROW.seoul,
      ROW.tokyo,
    ]);
    // The rows are listZones(at, ids) order, and every option is in a group.
    expect(optionTexts()).toEqual([ROW.chicago, ...optionTexts(all)]);
    expect(input).toHaveAttribute("aria-expanded", "true");
  });

  it("marks the chosen zone's row aria-selected and every other row not, each with an id", async () => {
    const { user } = setup({ zoneIds: SMALL });
    await user.tab();
    const options = within(listbox()).getAllByRole("option");
    for (const o of options) {
      expect(o.tagName).toBe("LI");
      expect(o.id).not.toBe("");
      expect(o).toHaveAttribute(
        "aria-selected",
        o.textContent === ROW.la ? "true" : "false",
      );
    }
    expect(new Set(options.map((o) => o.id)).size).toBe(options.length);
  });

  it("adds the device and the chosen zone when the list lacks them", async () => {
    const { user } = setup({ zoneIds: [TOKYO], value: "Asia/Kolkata" });
    await user.tab();
    const box = listbox();
    expect(
      optionTexts(within(box).getByRole("group", { name: "Your time zone" })),
    ).toEqual([ROW.chicago]);
    expect(option(ROW.kolkata)).toHaveAttribute("aria-selected", "true");
    expect(optionTexts()).toEqual([
      ROW.chicago,
      ROW.utc,
      ROW.kolkata,
      ROW.tokyo,
    ]);
  });

  it("has no 'Your time zone' group when the device zone is unknown", async () => {
    const { user } = setup({ zoneIds: SMALL, device: null });
    await user.tab();
    const box = listbox();
    expect(
      within(box).queryByRole("group", { name: "Your time zone" }),
    ).toBeNull();
    expect(
      optionTexts(within(box).getByRole("group", { name: "All time zones" })),
    ).toEqual([ROW.la, ROW.london, ROW.utc, ROW.seoul, ROW.tokyo]);
  });

  it("shows one UTC row, the device's own id, when the device is UTC", async () => {
    const { user, onChange } = setup({
      zoneIds: [TOKYO, "Etc/UTC"],
      device: "UTC",
    });
    await user.tab();
    expect(optionTexts().filter((t) => t === ROW.utc)).toHaveLength(1);
    expect(
      optionTexts(
        within(listbox()).getByRole("group", { name: "Your time zone" }),
      ),
    ).toEqual([ROW.utc]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("UTC");
  });

  it("shows one UTC row, the device's own id, when the device is Etc/UTC and the list has UTC", async () => {
    const { user, onChange } = setup({
      zoneIds: [TOKYO, "UTC"],
      device: "Etc/UTC",
    });
    await user.tab();
    expect(optionTexts().filter((t) => t === ROW.utc)).toHaveLength(1);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("Etc/UTC");
  });

  it("labels every row at `at`: Los Angeles is GMT-7 in July", async () => {
    const { user, input } = setup({
      zoneIds: SMALL,
      at: new Date("2026-07-10T18:00:00Z"),
    });
    expect(input).toHaveValue("Los Angeles · GMT-7");
    await user.tab();
    expect(option("Los Angeles · Pacific Time · GMT-7")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

describe("ZoneCombobox (AC-1): typing filters", () => {
  it("'tok' drops the groups and makes Tokyo the active option", async () => {
    const { user, input } = setup();
    await user.tab();
    await user.keyboard("tok");
    expect(input).toHaveValue("tok");
    expect(within(listbox()).queryAllByRole("group")).toHaveLength(0);
    expect(optionTexts()[0]).toBe(ROW.tokyo);
    expect(activeText(input)).toBe(ROW.tokyo);
  });

  it("'san fr' shows the alias row", async () => {
    const { user, input } = setup();
    await user.tab();
    await user.keyboard("san fr");
    expect(optionTexts()).toEqual([ROW.sanFrancisco]);
    expect(activeText(input)).toBe(ROW.sanFrancisco);
  });

  it("'gmt+9' lists Tokyo and Seoul", async () => {
    const { user } = setup();
    await user.tab();
    await user.keyboard("gmt+9");
    expect(optionTexts()).toEqual(
      expect.arrayContaining([ROW.tokyo, ROW.seoul]),
    );
  });

  it("a query with no match shows the no-match status, quoting the trimmed query, and Enter chooses nothing", async () => {
    const { user, input, onChange } = setup();
    await user.tab();
    await user.keyboard("  zzzz ");
    expect(within(listbox()).queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent(
      "No time zone matches “zzzz”. Try a city or an offset like GMT+9.",
      { normalizeWhitespace: false },
    );
    expect(input).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();

    // The contrast: clear the query, find Tokyo, and Enter chooses it.
    await user.clear(input);
    await user.keyboard("tok{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(TOKYO);
  });
});

describe("ZoneCombobox (AC-1): the arrow keys", () => {
  it("move the active option over options only, wrapping at both ends", async () => {
    const { user, input } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("{ArrowDown}");
    expect(activeText(input)).toBe(ROW.chicago);
    await user.keyboard("{ArrowDown}");
    expect(activeText(input)).toBe(ROW.la);
    await user.keyboard("{ArrowUp}");
    expect(activeText(input)).toBe(ROW.chicago);
    await user.keyboard("{ArrowUp}");
    expect(activeText(input)).toBe(ROW.tokyo);
    await user.keyboard("{ArrowDown}");
    expect(activeText(input)).toBe(ROW.chicago);
  });

  it("ArrowUp from no active option goes to the last option, and Enter chooses it", async () => {
    const { user, input, onChange } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("{ArrowUp}");
    expect(activeText(input)).toBe(ROW.tokyo);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith(TOKYO);
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Tokyo · GMT+9");
  });

  it("ArrowDown opens a closed list", async () => {
    const { user, input } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("{Escape}");
    expect(input).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(listbox()).toBeInTheDocument();
  });
});

describe("ZoneCombobox (AC-1): Enter chooses, Escape closes with the zone unchanged", () => {
  it("Enter chooses the active zone; on the next try Escape closes, restores the label and chooses nothing", async () => {
    const { user, input, onChange, onSubmit, unprevented } = setup();
    await user.tab();
    await user.keyboard("tok{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(TOKYO);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("Tokyo · GMT+9");

    // Out and back in, then a query with an active option, then Escape.
    await user.tab();
    await user.tab({ shift: true });
    expect(input).toHaveFocus();
    await user.keyboard("seoul");
    expect(activeText(input)).toBe(ROW.seoul);
    await user.keyboard("{Escape}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input).toHaveValue("Tokyo · GMT+9");
    // The open-list Escape is the combobox's: the parent never sees it
    // un-prevented. The closed-list Escape is the sheet's: left alone.
    expect(unprevented("Escape")).toBe(0);
    await user.keyboard("{Escape}");
    expect(unprevented("Escape")).toBe(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("ZoneCombobox (AC-1): leaving and clicking", () => {
  it("Tab closes, restores the label, chooses nothing and is not prevented; a later Enter still chooses", async () => {
    const { user, input, onChange, unprevented } = setup();
    await user.tab();
    await user.keyboard("tok");
    expect(activeText(input)).toBe(ROW.tokyo);
    await user.tab();
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    expect(unprevented("Tab")).toBe(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("Los Angeles · GMT-8");

    await user.tab({ shift: true });
    await user.keyboard("tok{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(TOKYO);
  });

  it("a press outside closes and chooses nothing; a click on an option chooses it", async () => {
    const { user, input, onChange } = setup();
    await user.tab();
    await user.keyboard("tok");
    expect(activeText(input)).toBe(ROW.tokyo);
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("Los Angeles · GMT-8");

    // A click focuses and opens; clear() empties the query before typing.
    await user.click(input);
    await user.clear(input);
    await user.keyboard("seoul");
    await user.click(option(ROW.seoul));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(SEOUL);
    expect(input).toHaveAttribute("aria-expanded", "false");
  });
});

describe("ZoneCombobox (AC-1): the cap of 50 options", () => {
  it("renders the device row and the first 49 others for an empty query, then the 'see more' row", async () => {
    const { user } = setup();
    await user.tab();
    const box = listbox();
    const expected = listZones(AT)
      .filter((e) => e.zone !== CHICAGO)
      .slice(0, 49)
      .map((e) => e.label);
    expect(expected).toHaveLength(49);
    expect(
      optionTexts(within(box).getByRole("group", { name: "Your time zone" })),
    ).toEqual([ROW.chicago]);
    expect(
      optionTexts(within(box).getByRole("group", { name: "All time zones" })),
    ).toEqual(expected);
    expect(optionTexts()).toHaveLength(50);

    const cap = capRow(CAP_EMPTY);
    expect(cap).toHaveAttribute("role", "presentation");
    const options = within(box).getAllByRole("option");
    const last = options[options.length - 1] as HTMLElement;
    expect(
      last.compareDocumentPosition(cap) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(CAP_QUERY)).toBeNull();
  });

  it("renders 50 options for a query matching more, then 'Keep typing', and the arrows wrap over options only", async () => {
    const { user, input } = setup();
    await user.tab();
    await user.keyboard("america");
    const box = listbox();
    const options = within(box).getAllByRole("option");
    expect(options).toHaveLength(50);
    const cap = capRow(CAP_QUERY);
    expect(cap).toHaveAttribute("role", "presentation");
    expect(screen.queryByText(CAP_EMPTY)).toBeNull();

    // First option active after typing; up wraps to the 50th, never the cap.
    expect(active(input)).toBe(options[0]);
    await user.keyboard("{ArrowUp}");
    expect(active(input)).toBe(options[49]);
    await user.keyboard("{ArrowDown}");
    expect(active(input)).toBe(options[0]);
  });

  it("has no cap row when 50 or fewer match, empty query or not", async () => {
    const { user, input } = setup({ zoneIds: SMALL });
    await user.tab();
    expect(optionTexts()).toHaveLength(6);
    expect(screen.queryByText(CAP_EMPTY)).toBeNull();
    expect(screen.queryByText(CAP_QUERY)).toBeNull();
    await user.keyboard("gmt+9");
    expect(optionTexts()).toEqual([ROW.seoul, ROW.tokyo]);
    expect(screen.queryByText(CAP_EMPTY)).toBeNull();
    expect(screen.queryByText(CAP_QUERY)).toBeNull();
    expect(input).toHaveAttribute("aria-expanded", "true");
  });
});

describe("ZoneCombobox (AC-1): locked", () => {
  it("is shown, focusable and unchangeable: no list, no selection, Enter prevented, Escape left alone", async () => {
    const { user, input, onChange, onSubmit, unprevented } = setup({
      locked: true,
      describedBy: "zone-lock",
      zoneIds: SMALL,
    });
    expect(input).toHaveAttribute("aria-disabled", "true");
    expect(input).toHaveAttribute("readonly");
    expect(input).not.toBeDisabled();
    expect(input).toHaveAttribute("aria-describedby", "zone-lock");
    expect(input).toHaveValue("Los Angeles · GMT-8");

    act(() => input.focus());
    const el = input as HTMLInputElement;
    expect(el.selectionStart === 0 && el.selectionEnd === el.value.length).toBe(
      false,
    );
    act(() => input.blur());

    await user.tab();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("tok");
    await user.keyboard("{ArrowDown}");
    await user.click(input);
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input).toHaveValue("Los Angeles · GMT-8");

    await user.keyboard("{Enter}");
    expect(unprevented("Enter")).toBe(0);
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(unprevented("Escape")).toBe(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});

// Return 1 to RED (diff review round 1; ## Regressions R-1 to R-6).

describe("ZoneCombobox (AC-1): typing right after a choice or an Escape (R-1)", () => {
  it("after Enter chooses, typing 'seo' searches for 'seo' and makes Seoul active, not appending to the label", async () => {
    const { user, input, onChange } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("tok{Enter}");
    expect(onChange).toHaveBeenCalledWith(TOKYO);
    expect(input).toHaveFocus();
    // No Tab, no clear(): the next keys go straight into the field.
    await user.keyboard("seo");
    expect(input).toHaveValue("seo");
    expect(activeText(input)).toBe(ROW.seoul);
  });

  it("after Escape closes the list, typing 'seo' searches for 'seo' and makes Seoul active, not appending to the label", async () => {
    const { user, input, onChange } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("tok{Escape}");
    expect(input).toHaveValue("Los Angeles · GMT-8");
    expect(input).toHaveFocus();
    await user.keyboard("seo");
    expect(input).toHaveValue("seo");
    expect(activeText(input)).toBe(ROW.seoul);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("ZoneCombobox (AC-1): the active option is scrolled into view (R-2)", () => {
  it("scrolls each option that becomes active, by arrow keys and by typing, with block 'nearest'", async () => {
    // jsdom has no scrollIntoView: define a spy for this test, then put the
    // prototype back exactly as it was (absent), so the other tests run
    // without one - the component must tolerate its absence.
    const had = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    const spy = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: spy,
    });
    try {
      const { user, input } = setup({ zoneIds: SMALL });
      /** The element of the last call, and its arguments. */
      const last = () => ({
        on: spy.mock.contexts[spy.mock.contexts.length - 1] ?? null,
        args: spy.mock.calls[spy.mock.calls.length - 1] ?? null,
      });
      await user.tab();

      await user.keyboard("{ArrowUp}");
      expect(activeText(input)).toBe(ROW.tokyo);
      expect(last().on, "ArrowUp to the last option scrolls it").toBe(
        active(input),
      );
      expect(last().args).toEqual([{ block: "nearest" }]);

      await user.keyboard("{ArrowDown}");
      expect(activeText(input)).toBe(ROW.chicago);
      expect(last().on, "ArrowDown (wrapping) scrolls the first").toBe(
        active(input),
      );
      expect(last().args).toEqual([{ block: "nearest" }]);

      await user.keyboard("{ArrowDown}");
      expect(activeText(input)).toBe(ROW.la);
      expect(last().on, "ArrowDown scrolls the next").toBe(active(input));

      await user.keyboard("seo");
      expect(activeText(input)).toBe(ROW.seoul);
      expect(last().on, "typing scrolls the first match").toBe(active(input));
      expect(last().args).toEqual([{ block: "nearest" }]);
    } finally {
      if (had === undefined)
        delete (Element.prototype as { scrollIntoView?: unknown })
          .scrollIntoView;
      else Object.defineProperty(Element.prototype, "scrollIntoView", had);
    }
  });
});

describe("ZoneCombobox (AC-1): a click on the focused field reopens the list (R-3)", () => {
  it("after a click chooses an option, a click on the field opens the default rows with no active option; a locked field clicked stays closed", async () => {
    const { user, input, onChange } = setup({ zoneIds: SMALL });
    await user.click(input);
    expect(input).toHaveAttribute("aria-expanded", "true");
    await user.click(option(ROW.seoul));
    expect(onChange).toHaveBeenCalledWith(SEOUL);
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveFocus();

    // Focus never left, so no focus event: only the click can open it.
    await user.click(input);
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(
      optionTexts(
        within(listbox()).getByRole("group", { name: "Your time zone" }),
      ),
    ).toEqual([ROW.chicago]);
    expect(optionTexts()).toEqual([
      ROW.chicago,
      ROW.london,
      ROW.utc,
      ROW.seoul,
      ROW.tokyo,
    ]);
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(onChange).toHaveBeenCalledTimes(1);

    // The contrast: a locked field, clicked twice, never opens.
    cleanup();
    const locked = setup({ zoneIds: SMALL, locked: true });
    await locked.user.click(locked.input);
    await locked.user.click(locked.input);
    expect(locked.input).toHaveFocus();
    expect(locked.input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("ZoneCombobox (AC-1): the no-match status sits beside the listbox (R-4)", () => {
  it("with no match, the status is not inside the listbox, and the listbox is still there with no option", async () => {
    const { user, input } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("zzzz");
    expect(input).toHaveAttribute("aria-expanded", "true");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(
      "No time zone matches “zzzz”. Try a city or an offset like GMT+9.",
      { normalizeWhitespace: false },
    );
    const box = listbox();
    expect(within(box).queryAllByRole("option")).toHaveLength(0);
    expect(
      box.contains(status),
      "a listbox may own only options and groups, never a status",
    ).toBe(false);
    expect(input.getAttribute("aria-controls")).toBe(box.id);
  });
});

describe("ZoneCombobox (AC-1): the list flips above when under 200px is free below (R-5)", () => {
  it("marks the open list data-placement='above' at 199px free below the input, and not at 200px or more", async () => {
    const had = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 800,
    });
    try {
      const { user, input } = setup({ zoneIds: SMALL });
      const at = (bottom: number) =>
        vi
          .spyOn(input, "getBoundingClientRect")
          .mockReturnValue(
            DOMRect.fromRect({ x: 0, y: bottom - 40, width: 320, height: 40 }),
          );
      /** The popup carrying the mark: the listbox or an ancestor of it that
       *  is not the field (it does not contain the input). Null when none. */
      const above = () => {
        const marked = listbox().closest('[data-placement="above"]');
        return marked !== null && !marked.contains(input) ? marked : null;
      };

      at(601); // 199px free below
      await user.tab();
      expect(input).toHaveAttribute("aria-expanded", "true");
      expect(above(), "199px free below: the list opens above").not.toBeNull();
      await user.tab();

      at(600); // exactly 200px free: not "under 200px"
      await user.tab({ shift: true });
      expect(input).toHaveAttribute("aria-expanded", "true");
      expect(above(), "200px free below: the list opens below").toBeNull();
      await user.tab();

      at(300); // 500px free
      await user.tab({ shift: true });
      expect(above(), "500px free below: the list opens below").toBeNull();
    } finally {
      if (had === undefined)
        delete (window as { innerHeight?: number }).innerHeight;
      else Object.defineProperty(window, "innerHeight", had);
    }
  });
});

describe("ZoneCombobox (AC-1): a UTC device with the other UTC spelling chosen (R-6)", () => {
  it("device UTC, value Etc/UTC: exactly one row is selected, and choosing it with the keyboard gives Etc/UTC", async () => {
    const { user, input, onChange } = setup({
      zoneIds: [TOKYO],
      device: "UTC",
      value: "Etc/UTC",
    });
    await user.tab();
    const options = within(listbox()).getAllByRole("option");
    const selected = options.filter(
      (o) => o.getAttribute("aria-selected") === "true",
    );
    expect(selected, "exactly one selected option").toHaveLength(1);
    const index = options.indexOf(selected[0] as HTMLElement);
    for (let i = 0; i <= index; i += 1) await user.keyboard("{ArrowDown}");
    expect(active(input)).toBe(selected[0]);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("Etc/UTC");
  });
});

// Return 2 to RED (diff review round 2; ## Regressions R-8).

describe("ZoneCombobox (AC-1): a mouse reopen keeps the label selected (R-8)", () => {
  it("on the focused, closed, unlocked field a mouseup has its default prevented, so the press cannot collapse the selected label; an open field and a locked field leave mouseup alone", async () => {
    const { user, input } = setup({ zoneIds: SMALL });
    await user.tab();
    await user.keyboard("{Escape}");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(
      fireEvent.mouseUp(input),
      "focused, closed, unlocked: mouseup's default is prevented",
    ).toBe(false);

    // Contrast: the open field leaves mouseup alone (the caret may be placed).
    await user.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(
      fireEvent.mouseUp(input),
      "open: mouseup's default is not prevented",
    ).toBe(true);

    // Contrast: a locked field, focused and closed, leaves mouseup alone.
    cleanup();
    const locked = setup({ zoneIds: SMALL, locked: true });
    await locked.user.tab();
    expect(locked.input).toHaveFocus();
    expect(locked.input).toHaveAttribute("aria-expanded", "false");
    expect(
      fireEvent.mouseUp(locked.input),
      "locked: mouseup's default is not prevented",
    ).toBe(true);
  });
});

// CAL-168 Contract, Block 2 (AC-2). MECHANICAL: the open list's tabindex is
// pinned by value, not presence - tabindex="0" would keep the bug. jsdom lays
// nothing out, so it cannot show the browser's half (a scrolling list taken as
// a Tab stop, focus falling to <body>); e2e/layout.spec.ts does.
describe("ZoneCombobox (CAL-168 AC-2): the open list is not a Tab stop of its own", () => {
  it("with the list open on an unlocked field, the listbox has tabindex -1, so the input stays the field's one Tab stop", async () => {
    const { user, input } = setup();
    await user.tab();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(listbox()).toHaveAttribute("tabindex", "-1");
  });
});
