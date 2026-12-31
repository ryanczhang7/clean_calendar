import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type JSX, useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import type { Kind } from "../data/rows";
import { blocksAt, parseCss, propertyValue } from "../test/css";
import { KindPicker } from "./KindPicker";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-012 Contract, Block 3 (AC-4, AC-7; components.md "Kind picker",
// voice.md "Kind removed"). The unit alone in a MemoryRouter (for the
// "Manage kinds…" link) over hand-built kinds. MECHANICAL: the trigger is a
// button named "Kind, {name}" with aria-haspopup="listbox" and
// aria-expanded; the open list is a listbox named "Kind" of one option per
// live kind, named by the kind's name, aria-selected on the chosen one; the
// last row is the link. Keyboard movement is either aria-activedescendant on
// the listbox or real focus on the option (GREEN's choice) - `isActive`
// accepts both and nothing else.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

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
const MOVIES = kind(2, "Movies", { colorLight: "#7E3FB8" });
const TRAVEL = kind(3, "Travel", { colorLight: "#BD8200" });
const LIVE = [GYM, MOVIES, TRAVEL];

/** A controlled host: the picker's value follows its onChange. */
function Host(props: {
  initial: string | null;
  removed: boolean;
  onChange: (id: string) => void;
}): JSX.Element {
  const [value, setValue] = useState(props.initial);
  return (
    <>
      <button type="button">Elsewhere</button>
      <KindPicker
        kinds={LIVE}
        value={value}
        removed={props.removed && value === props.initial}
        onChange={(id) => {
          props.onChange(id);
          setValue(id);
        }}
      />
    </>
  );
}

/** CAL-116 Contract, Block 3: the router location, so a navigation is observable. */
function LocationProbe(): JSX.Element {
  const { pathname } = useLocation();
  return <output data-testid="location">{pathname}</output>;
}

function renderPicker(
  initial: string | null = GYM.id,
  removed = false,
): { user: ReturnType<typeof userEvent.setup>; onChange: Mock } {
  const user = userEvent.setup();
  const onChange = vi.fn<(id: string) => void>();
  render(
    <MemoryRouter>
      <Host initial={initial} removed={removed} onChange={onChange} />
      <LocationProbe />
    </MemoryRouter>,
  );
  return { user, onChange };
}

const trigger = (name: string) =>
  screen.getByRole("button", { name: `Kind, ${name}` });
const listbox = () => screen.getByRole("listbox", { name: "Kind" });
const option = (name: string) =>
  within(listbox()).getByRole("option", { name });

/** The option the keyboard is on: focused, or the listbox's activedescendant. */
function isActive(el: HTMLElement): boolean {
  if (document.activeElement === el) return true;
  const id = el.getAttribute("id");
  return id !== null && listbox().getAttribute("aria-activedescendant") === id;
}

describe("the trigger (Block 3)", () => {
  it('is a button named "Kind, Gym", aria-haspopup="listbox", collapsed', () => {
    renderPicker(GYM.id);
    const button = trigger("Gym");
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAttribute("aria-haspopup", "listbox");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("shows the chosen kind's swatch (its initial, hidden) and its name", () => {
    renderPicker(MOVIES.id);
    const button = trigger("Movies");
    expect(button).toHaveTextContent("Movies");
    const hidden = button.querySelector('[aria-hidden="true"]');
    expect(hidden).not.toBeNull();
    expect(hidden).toHaveTextContent("M");
  });

  it("is named after whichever live kind is the value", () => {
    renderPicker(TRAVEL.id);
    expect(trigger("Travel")).toBeInTheDocument();
  });
});

describe("the open list (Block 3)", () => {
  it('a click opens the listbox "Kind": aria-expanded true, one option per live kind, in order', async () => {
    const { user } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    expect(trigger("Gym")).toHaveAttribute("aria-expanded", "true");
    const options = within(listbox()).getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAccessibleName("Gym");
    expect(options[1]).toHaveAccessibleName("Movies");
    expect(options[2]).toHaveAccessibleName("Travel");
    expect(options.map((o) => o.getAttribute("aria-selected"))).toStrictEqual([
      "true",
      "false",
      "false",
    ]);
  });

  it("each option carries its kind's swatch, hidden from assistive tech", async () => {
    const { user } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    const swatch = option("Movies").querySelector('[aria-hidden="true"]');
    expect(swatch).not.toBeNull();
    expect(swatch).toHaveTextContent("M");
  });

  it("aria-selected marks the current value only", async () => {
    const { user } = renderPicker(MOVIES.id);
    await user.click(trigger("Movies"));
    expect(option("Movies")).toHaveAttribute("aria-selected", "true");
    expect(option("Gym")).toHaveAttribute("aria-selected", "false");
    expect(option("Travel")).toHaveAttribute("aria-selected", "false");
  });

  it('the last row is the link "Manage kinds…" to /kinds, inside the list', async () => {
    const { user } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    const link = within(listbox()).getByRole("link", { name: "Manage kinds…" });
    expect(link).toHaveAttribute("href", "/kinds");
    const rows = [...listbox().children];
    expect(rows.at(-1)?.contains(link)).toBe(true);
    expect(rows.at(-1)).toHaveAttribute("role", "presentation");
  });

  it("the listbox is a sibling of the trigger, not inside it", async () => {
    const { user } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    expect(trigger("Gym").contains(listbox())).toBe(false);
  });
});

describe("choosing (Block 3)", () => {
  it("clicking Movies calls onChange(Movies) once and closes the list", async () => {
    const { user, onChange } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    await user.click(option("Movies"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(MOVIES.id);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger("Movies")).toHaveAttribute("aria-expanded", "false");
  });

  it("ArrowDown on the trigger opens the list on the chosen option", async () => {
    const { user } = renderPicker(MOVIES.id);
    trigger("Movies").focus();
    await user.keyboard("{ArrowDown}");
    expect(listbox()).toBeInTheDocument();
    expect(isActive(option("Movies"))).toBe(true);
  });

  it("ArrowDown again moves to the next option, and Enter picks it", async () => {
    const { user, onChange } = renderPicker(GYM.id);
    trigger("Gym").focus();
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowDown}");
    expect(isActive(option("Movies"))).toBe(true);
    expect(isActive(option("Gym"))).toBe(false);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(MOVIES.id);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("ArrowUp moves back: Gym, down to Travel, up to Movies; Space picks it", async () => {
    const { user, onChange } = renderPicker(GYM.id);
    trigger("Gym").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(isActive(option("Travel"))).toBe(true);
    await user.keyboard("{ArrowUp}");
    expect(isActive(option("Movies"))).toBe(true);
    await user.keyboard(" ");
    expect(onChange).toHaveBeenCalledWith(MOVIES.id);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Escape closes the list, focuses the trigger, and changes nothing", async () => {
    const { user, onChange } = renderPicker(GYM.id);
    trigger("Gym").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger("Gym")).toHaveFocus();
    expect(trigger("Gym")).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a pointerdown outside closes the list and changes nothing", async () => {
    const { user, onChange } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    expect(listbox()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a pointerdown inside the list does not close it before the click lands", async () => {
    const { user, onChange } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    await user.click(option("Travel"));
    expect(onChange).toHaveBeenCalledWith(TRAVEL.id);
  });
});

describe("a removed kind (AC-7, Block 3, voice.md)", () => {
  it('the trigger reads "Kind, Kind removed", with the neutral swatch', () => {
    renderPicker(null, true);
    const button = trigger("Kind removed");
    expect(button).toHaveTextContent("Kind removed");
    const neutral = button.querySelector('[data-neutral="true"]');
    expect(neutral).not.toBeNull();
    expect(neutral).toHaveAttribute("aria-hidden");
    expect(neutral).toHaveTextContent("?");
  });

  it("the list offers the live kinds only, none of them selected", async () => {
    const { user } = renderPicker(null, true);
    await user.click(trigger("Kind removed"));
    const options = within(listbox()).getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(
      within(listbox()).queryByRole("option", { name: /removed/i }),
    ).toBeNull();
    for (const o of options) {
      expect(o).not.toHaveAttribute("aria-selected", "true");
    }
  });

  it("picking a live kind calls onChange with it, and the trigger then names it", async () => {
    const { user, onChange } = renderPicker(null, true);
    await user.click(trigger("Kind removed"));
    await user.click(option("Travel"));
    expect(onChange).toHaveBeenCalledWith(TRAVEL.id);
    expect(trigger("Travel")).toBeInTheDocument();
  });
});

describe("describedBy lands on the trigger (CAL-021 Block 2, AC-1, AC-2)", () => {
  it('describedBy="kind-state" becomes the trigger\'s aria-describedby, and without it the trigger has none', () => {
    const view = render(
      <MemoryRouter>
        <p id="kind-state">Not sure about this — check it</p>
        <KindPicker
          kinds={LIVE}
          value={GYM.id}
          removed={false}
          onChange={() => {}}
          describedBy="kind-state"
        />
      </MemoryRouter>,
    );
    expect(trigger("Gym")).toHaveAttribute("aria-describedby", "kind-state");
    expect(trigger("Gym")).toHaveAccessibleDescription(
      "Not sure about this — check it",
    );
    view.unmount();
    renderPicker(GYM.id);
    expect(trigger("Gym")).not.toHaveAttribute("aria-describedby");
  });

  it("the described trigger still opens its listbox and picks a kind", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(id: string) => void>();
    render(
      <MemoryRouter>
        <p id="kind-state">Not found in the text — add it</p>
        <KindPicker
          kinds={LIVE}
          value={null}
          removed={false}
          onChange={onChange}
          describedBy="kind-state"
        />
      </MemoryRouter>,
    );
    const button = screen.getByRole("button", { name: "Kind," });
    expect(button).toHaveAttribute("aria-describedby", "kind-state");
    await user.click(button);
    await user.click(option("Travel"));
    expect(onChange).toHaveBeenCalledWith(TRAVEL.id);
  });
});

// CAL-055 (EPIC-05 audit, Decided 7). The shipped picker already satisfies
// every case below; each is earned by the KindPicker.tsx mutant(s) its AC
// names (story ## Deferred verifications). "Default prevented" is read from
// fireEvent.keyDown's return value - false when the handler called
// preventDefault - because user.keyboard hides it.

/** The listbox's active option, read two ways: aria-activedescendant and data-active. */
function activeOptionIds(): {
  activedescendant: string | null;
  marked: string[];
} {
  const box = listbox();
  return {
    activedescendant: box.getAttribute("aria-activedescendant"),
    marked: [
      ...box.querySelectorAll('[role="option"][data-active="true"]'),
    ].map((el) => el.getAttribute("id") ?? ""),
  };
}

describe("CAL-055 AC-1: the closed trigger's keys", () => {
  it("Tab on the closed trigger does not open the list and is not default-prevented", () => {
    renderPicker(GYM.id);
    const button = trigger("Gym");
    button.focus();
    const notPrevented = fireEvent.keyDown(button, { key: "Tab" });
    expect(notPrevented).toBe(true);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("ArrowUp on the closed trigger opens the list on the chosen kind, default prevented", () => {
    renderPicker(MOVIES.id);
    const button = trigger("Movies");
    button.focus();
    const notPrevented = fireEvent.keyDown(button, { key: "ArrowUp" });
    expect(notPrevented).toBe(false);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(listbox().getAttribute("aria-activedescendant")).toBe(
      option("Movies").id,
    );
  });

  it("ArrowUp on the closed trigger with no chosen kind opens the list on the first", () => {
    renderPicker(null);
    const button = screen.getByRole("button", { name: "Kind," });
    button.focus();
    const notPrevented = fireEvent.keyDown(button, { key: "ArrowUp" });
    expect(notPrevented).toBe(false);
    expect(listbox().getAttribute("aria-activedescendant")).toBe(
      option("Gym").id,
    );
  });

  it("ArrowDown on the closed trigger opens the list, default prevented", () => {
    renderPicker(GYM.id);
    const button = trigger("Gym");
    button.focus();
    const notPrevented = fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(notPrevented).toBe(false);
    expect(listbox()).toBeInTheDocument();
  });
});

// CAL-116 Contract, Block 7: this describe's first test ("ArrowDown on the
// last option keeps it active, and Enter then chooses it") asserted the
// defect CAL-116 removes - the active row could not pass the last kind. It
// is replaced by "CAL-116 AC-1" below, test 1.
describe("CAL-055 AC-2: the list's arrows stop at the ends", () => {
  it("ArrowUp on the first option keeps it active, default prevented", () => {
    renderPicker(GYM.id);
    fireEvent.keyDown(trigger("Gym"), { key: "ArrowDown" });
    expect(activeOptionIds().activedescendant).toBe(option("Gym").id);
    const notPrevented = fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expect(notPrevented).toBe(false);
    expect(activeOptionIds()).toStrictEqual({
      activedescendant: option("Gym").id,
      marked: [option("Gym").id],
    });
  });

  it("ArrowDown in the middle of the list is default-prevented", () => {
    renderPicker(GYM.id);
    fireEvent.keyDown(trigger("Gym"), { key: "ArrowDown" });
    const notPrevented = fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    expect(notPrevented).toBe(false);
    expect(activeOptionIds().activedescendant).toBe(option("Movies").id);
  });
});

describe("CAL-055 AC-3: a picker with no kinds", () => {
  // CAL-116 Contract, Block 7 and PO decision 4: with no kinds the list
  // opens with "Manage kinds…" active, so the listbox now names the link
  // (it named nothing before), and Enter goes to /kinds.
  it("opened with no kinds, Manage kinds… is the active row, and Enter throws nothing, calls no onChange, and goes to /kinds", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(id: string) => void>();
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      render(
        <MemoryRouter>
          <KindPicker
            kinds={[]}
            value={null}
            removed={false}
            onChange={onChange}
          />
          <LocationProbe />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole("button", { name: "Kind," }));
      expect(within(listbox()).queryAllByRole("option")).toHaveLength(0);
      expect(listbox()).toHaveAttribute(
        "aria-activedescendant",
        manageLink().id,
      );
      expect(manageLink().id).toMatch(/^.+-manage$/);
      const { marked } = activeRow();
      expect(marked).toHaveLength(1);
      expect(marked[0]).toBe(manageRow());
      expect(pathname()).toBe("/");
      expect(() =>
        fireEvent.keyDown(listbox(), { key: "Enter" }),
      ).not.toThrow();
      expect(errors).toStrictEqual([]);
      expect(onChange).not.toHaveBeenCalled();
      expect(pathname()).toBe("/kinds");
    } finally {
      window.removeEventListener("error", onError);
    }
  });
});

describe("CAL-055 AC-5: Tab closes the open list", () => {
  it("Tab in the open list closes it", () => {
    renderPicker(GYM.id);
    fireEvent.keyDown(trigger("Gym"), { key: "ArrowDown" });
    expect(listbox()).toBeInTheDocument();
    fireEvent.keyDown(listbox(), { key: "Tab" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger("Gym")).toHaveAttribute("aria-expanded", "false");
  });
});

describe("CAL-055 AC-6: focus returns to the trigger after a choice", () => {
  it("choosing a kind by click puts focus on the trigger", async () => {
    const { user } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    await user.click(option("Movies"));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger("Movies")).toHaveFocus();
  });

  it("choosing a kind by Enter puts focus on the trigger", async () => {
    const { user } = renderPicker(GYM.id);
    trigger("Gym").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger("Movies")).toHaveFocus();
  });
});

describe("CAL-055 AC-7: exactly one option shows as active", () => {
  it("after ArrowDown, exactly one option carries data-active and it is the one aria-activedescendant names", () => {
    renderPicker(GYM.id);
    fireEvent.keyDown(trigger("Gym"), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    const { activedescendant, marked } = activeOptionIds();
    expect(marked).toHaveLength(1);
    expect(marked[0]).toBe(activedescendant);
    expect(activedescendant).toBe(option("Movies").id);
    expect(option("Gym")).not.toHaveAttribute("data-active");
    expect(option("Travel")).not.toHaveAttribute("data-active");
  });
});

// CAL-099 AC-1 (audit EPIC-03-2026-11-29, Decided 3, survivor K145).
describe("CAL-099 AC-1: the open list is focusable but outside the tab order", () => {
  it('the open listbox has tabindex "-1" exactly', async () => {
    const { user } = renderPicker(GYM.id);
    await user.click(trigger("Gym"));
    expect(listbox()).toHaveAttribute("tabindex", "-1");
  });
});

// CAL-116 Contract, Blocks 2 and 3. The open list's rows are the kinds, then
// "Manage kinds…" (index kinds.length). "X is the active row" means all
// three of: the listbox's aria-activedescendant is X's id (the link's id,
// `${baseId}-manage`, for "Manage kinds…"); exactly one element inside the
// listbox carries data-active="true"; and that element is X's <li>. Every
// test but AC-1's first reaches "Manage kinds…" with End, so the DV-1
// mutation (ArrowDown clamped to the last kind) kills exactly two tests.
// "Default prevented" is fireEvent.keyDown's return value, as for CAL-055.

const pathname = () => screen.getByTestId("location").textContent;
const manageLink = () =>
  within(listbox()).getByRole("link", { name: "Manage kinds…" });
const manageRow = () => manageLink().closest("li");

/** The active row, read two ways, over EVERY element in the listbox - not only options. */
function activeRow(): { activedescendant: string | null; marked: Element[] } {
  const box = listbox();
  return {
    activedescendant: box.getAttribute("aria-activedescendant"),
    marked: [...box.querySelectorAll('[data-active="true"]')],
  };
}

/** The id the "Manage kinds…" link must carry: the options' `${baseId}` + "-manage". */
function expectedManageId(): string {
  const first = within(listbox()).getAllByRole("option")[0];
  const id = first?.getAttribute("id") ?? "";
  expect(id).toMatch(/^.+-option-0$/);
  return id.replace(/-option-0$/, "-manage");
}

function expectManageActive(): void {
  const want = expectedManageId();
  const { activedescendant, marked } = activeRow();
  expect(
    activedescendant,
    'aria-activedescendant names the "Manage kinds…" link',
  ).toBe(want);
  expect(manageLink().getAttribute("id")).toBe(want);
  expect(marked, 'exactly one row carries data-active="true"').toHaveLength(1);
  expect(marked[0], 'the data-active row is "Manage kinds…"').toBe(manageRow());
}

function expectKindActive(name: string): void {
  const { activedescendant, marked } = activeRow();
  expect(activedescendant, `aria-activedescendant names ${name}`).toBe(
    option(name).id,
  );
  expect(marked, 'exactly one row carries data-active="true"').toHaveLength(1);
  expect(marked[0], `the data-active row is ${name}`).toBe(option(name));
}

/** Open the list (chosen Gym) and press End: "Manage kinds…" becomes active. */
function openOnManage(): void {
  fireEvent.keyDown(trigger("Gym"), { key: "ArrowDown" });
  expectKindActive("Gym");
  fireEvent.keyDown(listbox(), { key: "End" });
  expectManageActive();
}

describe("CAL-116 AC-1: Arrow Down reaches Manage kinds…", () => {
  it("ArrowDown on the last kind makes Manage kinds… the active row, default prevented, focus still on the listbox", () => {
    renderPicker(TRAVEL.id);
    fireEvent.keyDown(trigger("Travel"), { key: "ArrowDown" });
    expectKindActive("Travel");
    const notPrevented = fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    expectManageActive();
    for (const o of within(listbox()).getAllByRole("option")) {
      expect(o).not.toHaveAttribute("data-active");
    }
    expect(document.activeElement).toBe(listbox());
    expect(notPrevented).toBe(false);
  });

  it("ArrowDown on Manage kinds… keeps it active, default prevented", () => {
    renderPicker(GYM.id);
    openOnManage();
    const notPrevented = fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    expectManageActive();
    expect(notPrevented).toBe(false);
  });
});

describe("CAL-116 AC-2: Enter on Manage kinds… goes to the kinds page", () => {
  it("Enter on Manage kinds… goes to /kinds, calls no onChange, default prevented", () => {
    const { onChange } = renderPicker(GYM.id);
    openOnManage();
    expect(pathname()).toBe("/");
    const notPrevented = fireEvent.keyDown(listbox(), { key: "Enter" });
    expect(pathname()).toBe("/kinds");
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger("Gym")).toBeInTheDocument();
    expect(notPrevented).toBe(false);
  });

  it("Space on Manage kinds… does the same", () => {
    const { onChange } = renderPicker(GYM.id);
    openOnManage();
    expect(pathname()).toBe("/");
    const notPrevented = fireEvent.keyDown(listbox(), { key: " " });
    expect(pathname()).toBe("/kinds");
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger("Gym")).toBeInTheDocument();
    expect(notPrevented).toBe(false);
  });

  it('KindPicker.module.css gives .manage[data-active="true"] the background var(--color-selection)', () => {
    const css = readFileSync(
      join(import.meta.dirname, "KindPicker.module.css"),
      "utf8",
    );
    const rules = blocksAt(parseCss(css), '.manage[data-active="true"]');
    expect(rules.length).toBeGreaterThan(0);
    const body = rules.map((r) => r.body).join(";");
    expect(propertyValue(body, "background")).toBe("var(--color-selection)");
  });
});

describe("CAL-116 AC-3: Arrow Up and End around Manage kinds…", () => {
  it("ArrowUp on Manage kinds… makes the last kind active, default prevented", () => {
    renderPicker(GYM.id);
    openOnManage();
    const notPrevented = fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expectKindActive("Travel");
    expect(notPrevented).toBe(false);
  });

  const FROM: Record<string, Kind> = {
    Gym: GYM,
    Movies: MOVIES,
    Travel: TRAVEL,
  };

  it.each(["Gym", "Movies", "Travel", "Manage kinds…"])(
    "End from %s lands on Manage kinds…, default prevented",
    (from) => {
      const chosen = FROM[from];
      if (chosen === undefined) {
        renderPicker(GYM.id);
        openOnManage();
      } else {
        renderPicker(chosen.id);
        fireEvent.keyDown(trigger(from), { key: "ArrowDown" });
        expectKindActive(from);
      }
      const notPrevented = fireEvent.keyDown(listbox(), { key: "End" });
      expectManageActive();
      expect(notPrevented).toBe(false);
    },
  );

  it("Home from Manage kinds… lands on the first kind, default prevented", () => {
    renderPicker(GYM.id);
    openOnManage();
    const notPrevented = fireEvent.keyDown(listbox(), { key: "Home" });
    expectKindActive("Gym");
    expect(notPrevented).toBe(false);
  });
});

describe("CAL-116 AC-4: Tab closes the list from any row", () => {
  /** Chosen is Gym, so every row below differs from the chosen kind. */
  function reach(row: string): void {
    if (row === "Manage kinds…") {
      openOnManage();
      return;
    }
    fireEvent.keyDown(trigger("Gym"), { key: "ArrowDown" });
    const steps = row === "Movies" ? 1 : 2;
    for (let i = 0; i < steps; i += 1) {
      fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    }
    expectKindActive(row);
  }

  function expectClosedUnchanged(onChange: Mock): void {
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger("Gym")).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
    expect(pathname()).toBe("/");
  }

  it.each(["Movies", "Travel", "Manage kinds…"])(
    "Tab from %s closes the list, calls no onChange, stays on /, and is not default-prevented",
    (row) => {
      const { onChange } = renderPicker(GYM.id);
      reach(row);
      const notPrevented = fireEvent.keyDown(listbox(), { key: "Tab" });
      expectClosedUnchanged(onChange);
      expect(notPrevented).toBe(true);
    },
  );

  it("Shift+Tab from Manage kinds… does the same", () => {
    const { onChange } = renderPicker(GYM.id);
    reach("Manage kinds…");
    const notPrevented = fireEvent.keyDown(listbox(), {
      key: "Tab",
      shiftKey: true,
    });
    expectClosedUnchanged(onChange);
    expect(notPrevented).toBe(true);
  });
});

// CAL-159 Contract, Blocks 2 to 4. The kinds change under the open list, with
// no key pressed in between: the active row follows its row, not its index.
// Option ids may change with a kind's position, so no id is held across a
// re-render - expectKindActive and expectManageActive read everything again.
// For a kind as the active row the value is null, so nothing here can pass by
// landing on the chosen kind.

const DANCE = kind(4, "Dance");
const XRAY = kind(5, "Xray");

/** The picker over `kinds`; setKinds re-renders the same mounted picker. */
function renderKinds(
  kinds: Kind[],
  value: string | null,
): { onChange: Mock; setKinds: (next: Kind[]) => void } {
  const onChange = vi.fn<(id: string) => void>();
  const tree = (now: Kind[]) => (
    <MemoryRouter>
      <KindPicker
        kinds={now}
        value={value}
        removed={false}
        onChange={onChange}
      />
      <LocationProbe />
    </MemoryRouter>
  );
  const { rerender } = render(tree(kinds));
  const setKinds = (next: Kind[]) => {
    const before = listbox();
    rerender(tree(next));
    // Block 2 rule 8: a change closes nothing, moves no focus, chooses
    // nothing and goes nowhere.
    expect(listbox(), "the listbox is the same element").toBe(before);
    expect(document.activeElement, "focus is still on the listbox").toBe(
      before,
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(pathname()).toBe("/");
  };
  return { onChange, setKinds };
}

/** Open the list with no chosen kind and Arrow Down to `kinds[index]`. */
function openOnKind(
  kinds: Kind[],
  index: number,
): ReturnType<typeof renderKinds> {
  const picker = renderKinds(kinds, null);
  fireEvent.keyDown(screen.getByRole("button", { name: "Kind," }), {
    key: "ArrowDown",
  });
  for (let i = 0; i < index; i += 1) {
    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
  }
  expectKindActive(kinds[index]?.name ?? "no such kind");
  return picker;
}

function expectEnterGoesToKinds(onChange: Mock): void {
  fireEvent.keyDown(listbox(), { key: "Enter" });
  expect(pathname()).toBe("/kinds");
  expect(onChange).not.toHaveBeenCalled();
}

describe("CAL-159 AC-1: Manage kinds… stays active when a kind is added", () => {
  it("Gym, Movies, Travel gains Dance: Manage kinds… is still active, and Enter goes to /kinds with no onChange", () => {
    const { onChange, setKinds } = renderKinds(LIVE, GYM.id);
    openOnManage();
    setKinds([...LIVE, DANCE]);
    expectManageActive();
    expectEnterGoesToKinds(onChange);
  });

  it("Gym, Movies, Travel gains Dance: Arrow Up from Manage kinds… lands on Dance", () => {
    const { setKinds } = renderKinds(LIVE, GYM.id);
    openOnManage();
    setKinds([...LIVE, DANCE]);
    fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expectKindActive("Dance");
  });
});

describe("CAL-159 AC-2: Manage kinds… stays active when a kind is removed", () => {
  it("Gym, Movies, Travel loses Travel: Manage kinds… is still active, and Enter goes to /kinds with no onChange", () => {
    const { onChange, setKinds } = renderKinds(LIVE, GYM.id);
    openOnManage();
    setKinds([GYM, MOVIES]);
    expectManageActive();
    expectEnterGoesToKinds(onChange);
  });
});

describe("CAL-159 AC-5: the active row is a real row of the open list", () => {
  it("after a kind is removed under Manage kinds…, aria-activedescendant names an element inside the listbox and one row is marked", () => {
    const { setKinds } = renderKinds(LIVE, GYM.id);
    openOnManage();
    setKinds([GYM, MOVIES]);
    const { activedescendant, marked } = activeRow();
    const named = document.getElementById(activedescendant ?? "");
    expect(
      named,
      "aria-activedescendant names an element that exists",
    ).not.toBeNull();
    expect(listbox().contains(named), "and it is inside the listbox").toBe(
      true,
    );
    expect(marked, 'exactly one row carries data-active="true"').toHaveLength(
      1,
    );
  });
});

describe("CAL-159 AC-3: an active kind stays active wherever it moves", () => {
  it.each<[string, Kind[]]>([
    ["Xray is added before it", [XRAY, GYM, MOVIES, TRAVEL]],
    ["Gym is removed before it", [MOVIES, TRAVEL]],
    ["the order becomes Travel, Movies, Gym", [TRAVEL, MOVIES, GYM]],
    ["the order becomes Travel, Gym, Movies", [TRAVEL, GYM, MOVIES]],
  ])("Movies is still active when %s, and Enter chooses Movies", (_, after) => {
    const { onChange, setKinds } = openOnKind(LIVE, 1);
    setKinds(after);
    expectKindActive("Movies");
    fireEvent.keyDown(listbox(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(MOVIES.id);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  // A sync delivers fresh objects for every kind, so the copies matter: the
  // active kind is followed by its id, not by being the same object, and not
  // by its name.
  it("Movies, re-read as a fresh object named Films, is still active when Xray is added before it, and Enter chooses its id", () => {
    const { onChange, setKinds } = openOnKind(LIVE, 1);
    setKinds([XRAY, { ...GYM }, { ...MOVIES, name: "Films" }, { ...TRAVEL }]);
    expectKindActive("Films");
    fireEvent.keyDown(listbox(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(MOVIES.id);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("CAL-159 AC-4: a removed active kind hands over to the kind in its position", () => {
  it("Movies removed from Gym, Movies, Travel: Travel is active", () => {
    const { setKinds } = openOnKind(LIVE, 1);
    setKinds([GYM, TRAVEL]);
    expectKindActive("Travel");
  });

  it("Travel, the last kind, removed: Movies, now the last, is active", () => {
    const { setKinds } = openOnKind(LIVE, 2);
    setKinds([GYM, MOVIES]);
    expectKindActive("Movies");
  });

  it("Gym, the only kind, removed: Manage kinds… is active", () => {
    const { setKinds } = openOnKind([GYM], 0);
    setKinds([]);
    // expectManageActive() reads the first option, and there is none.
    const { activedescendant, marked } = activeRow();
    expect(manageLink().id).toMatch(/.-manage$/);
    expect(activedescendant).toBe(manageLink().id);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toBe(manageRow());
  });

  it("Movies removed as Xray is added first: Gym, now at Movies' index, is active", () => {
    const { setKinds } = openOnKind(LIVE, 1);
    setKinds([XRAY, GYM, TRAVEL]);
    expectKindActive("Gym");
  });

  it("Movies moved down by Xray, then removed: its latest position counts, so Travel is active", () => {
    const { setKinds } = openOnKind(LIVE, 1);
    setKinds([XRAY, GYM, MOVIES, TRAVEL]);
    expectKindActive("Movies");
    setKinds([XRAY, GYM, TRAVEL]);
    expectKindActive("Travel");
  });

  it("Movies removed, then Xray added first: Travel, which took over, is still active", () => {
    const { setKinds } = openOnKind(LIVE, 1);
    setKinds([GYM, TRAVEL]);
    expectKindActive("Travel");
    setKinds([XRAY, GYM, TRAVEL]);
    expectKindActive("Travel");
  });

  it("Movies removed, then back: Travel, which took over, is still active", () => {
    const { setKinds } = openOnKind(LIVE, 1);
    setKinds([GYM, TRAVEL]);
    expectKindActive("Travel");
    setKinds(LIVE);
    expectKindActive("Travel");
  });
});

// CAL-160 Contract, Blocks 2 and 4. A row is an <li>: a kind's option, or the
// one around "Manage kinds…" (not the link inside it). "Scrolled into view" is
// one scrollIntoView({ block: "nearest" }) on the row that is active after the
// action, and nothing on any other element. jsdom has no scrollIntoView, so
// the spy is put on the prototype for this describe only and taken off again:
// every other test in this file runs without one, which is what tests that
// the picker does not throw when it is missing.
describe("CAL-160: a row made active by the keyboard is scrolled into view", () => {
  const spy = vi.fn();
  let original: PropertyDescriptor | undefined;

  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    spy.mockClear();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: spy,
    });
  });

  afterEach(() => {
    if (original === undefined) {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    } else {
      Object.defineProperty(Element.prototype, "scrollIntoView", original);
    }
  });

  /** Exactly one call since the spy was cleared, on `row`, asking for "nearest" only. */
  function expectScrolledOnce(row: Element | null): void {
    expect(spy, "one row is scrolled, once").toHaveBeenCalledTimes(1);
    expect(spy.mock.contexts[0], "the scrolled element is the row").toBe(row);
    expect(spy.mock.calls[0]).toStrictEqual([{ block: "nearest" }]);
  }

  /** Mount with the kind named `chosen` as the value and open the list on it. */
  function openOnChosen(chosen: string): void {
    renderPicker(LIVE.find((k) => k.name === chosen)?.id);
    fireEvent.keyDown(trigger(chosen), { key: "ArrowDown" });
    expectKindActive(chosen);
  }

  describe("AC-1: a key that makes a different kind active scrolls that kind's row", () => {
    it.each([
      ["ArrowDown", "Gym", "Movies"],
      ["ArrowUp", "Movies", "Gym"],
      ["Home", "Travel", "Gym"],
    ])("%s from %s scrolls %s", (key, from, to) => {
      openOnChosen(from);
      spy.mockClear();
      fireEvent.keyDown(listbox(), { key });
      expectKindActive(to);
      expectScrolledOnce(option(to));
    });
  });

  describe("AC-2: a key that makes Manage kinds… active scrolls its row", () => {
    it.each([
      ["End", "Gym"],
      ["ArrowDown", "Travel"],
    ])("%s from %s scrolls the Manage kinds… row", (key, from) => {
      openOnChosen(from);
      spy.mockClear();
      fireEvent.keyDown(listbox(), { key });
      expectManageActive();
      expectScrolledOnce(manageRow());
    });
  });

  describe("AC-3: opening the list scrolls the row it opens on", () => {
    // Gym is at index 0, where `active` already is at mount.
    it.each([
      ["Gym", GYM],
      ["Travel", TRAVEL],
    ])("a click with %s chosen scrolls its row", async (name, chosen) => {
      const { user } = renderPicker(chosen.id);
      await user.click(trigger(name));
      expectKindActive(name);
      expectScrolledOnce(option(name));
    });

    it.each(["ArrowDown", "ArrowUp"])(
      "%s on the trigger with Movies chosen scrolls the Movies row",
      (key) => {
        renderPicker(MOVIES.id);
        fireEvent.keyDown(trigger("Movies"), { key });
        expectKindActive("Movies");
        expectScrolledOnce(option("Movies"));
      },
    );

    it("a click with no chosen kind scrolls the first row, Gym", async () => {
      const { user } = renderPicker(null);
      await user.click(screen.getByRole("button", { name: "Kind," }));
      expectKindActive("Gym");
      expectScrolledOnce(option("Gym"));
    });

    it("a click with no kinds at all scrolls the Manage kinds… row", async () => {
      const user = userEvent.setup();
      render(
        <MemoryRouter>
          <KindPicker
            kinds={[]}
            value={null}
            removed={false}
            onChange={vi.fn<(id: string) => void>()}
          />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole("button", { name: "Kind," }));
      // expectManageActive() reads the first option, and there is none.
      const { marked } = activeRow();
      expect(marked).toHaveLength(1);
      expect(marked[0]).toBe(manageRow());
      expectScrolledOnce(manageRow());
    });

    it("opening it again on the row it was closed on scrolls that row again", async () => {
      const { user } = renderPicker(GYM.id);
      await user.click(trigger("Gym"));
      fireEvent.keyDown(listbox(), { key: "Escape" });
      expect(screen.queryByRole("listbox")).toBeNull();
      spy.mockClear();
      await user.click(trigger("Gym"));
      expectKindActive("Gym");
      expectScrolledOnce(option("Gym"));
    });
  });

  describe("AC-4: a key that leaves the active row where it was scrolls nothing", () => {
    it("ArrowUp on the first row, Gym", () => {
      openOnChosen("Gym");
      spy.mockClear();
      fireEvent.keyDown(listbox(), { key: "ArrowUp" });
      expectKindActive("Gym");
      expect(spy).not.toHaveBeenCalled();
    });

    it.each(["ArrowDown", "End"])("%s on Manage kinds…", (key) => {
      renderPicker(GYM.id);
      openOnManage();
      spy.mockClear();
      fireEvent.keyDown(listbox(), { key });
      expectManageActive();
      expect(spy).not.toHaveBeenCalled();
    });
  });

  // The criteria are silent on a change of `kinds` under the open list; these
  // two are the Contract's (Block 2, rules 6 and 7), confirmed by the owner.
  describe("the kinds change under the open list", () => {
    it("rule 7: the active row keeps its index, so the same kinds, or fresh copies of them, scroll nothing", () => {
      const { setKinds } = openOnKind(LIVE, 1);
      spy.mockClear();
      setKinds(LIVE);
      expectKindActive("Movies");
      expect(spy, "after the same array").not.toHaveBeenCalled();
      setKinds(LIVE.map((k) => ({ ...k })));
      expectKindActive("Movies");
      expect(spy, "after fresh copies").not.toHaveBeenCalled();
    });

    it("rule 6: Xray added before the active row, Movies, moves it down, so Movies is scrolled", () => {
      const { setKinds } = openOnKind(LIVE, 1);
      spy.mockClear();
      setKinds([XRAY, GYM, MOVIES, TRAVEL]);
      expectKindActive("Movies");
      expectScrolledOnce(option("Movies"));
    });
  });
});
