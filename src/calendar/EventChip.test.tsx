import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Event, type EventRow, type Kind, toEvent } from "../data/rows";
import { occurrencesIn } from "../sync/useOccurrences";
import { blocksAt, parseCss, propertyValue } from "../test/css";
import { installMatchMedia } from "../test/media";
import {
  type ChipCommand,
  type ChipKind,
  chipName,
  chipRoute,
  EventChip,
} from "./EventChip";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-009 AC-3, AC-4 and AC-8 (on the chip), Contract Block 5. MECHANICAL:
// the accessible names are Block 5's table verbatim; the colours are the
// kind's own, chosen by useColorScheme() through the installMatchMedia stub
// (jsdom applies no media query, PO decision 6). jsdom computes no cascade,
// so the chip's colours are asserted as INLINE styles and the neutral rule
// is read out of EventChip.module.css with src/test/css.ts. The all-day text
// colours are READ OUT of CAL-006's table (colour.test.ts, PALETTE): Gym
// light #2E7D32 takes white text, Gym dark #9BD69B takes #1B1B1F.

const STAMP = "2026-10-16T08:00:00.000001+00:00";
const WHITE = "#FFFFFF";
const DARK_TEXT = "#1B1B1F";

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

const LIVE: ChipKind = { status: "live", kind: GYM, initial: "Gy" };
const REMOVED: ChipKind = { status: "removed" };

function ev(extra: Partial<Event>): Event {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    title: "Dentist",
    kindId: GYM.id,
    startsAt: new Date(2026, 9, 14, 9, 0),
    endsAt: new Date(2026, 9, 14, 10, 30),
    allDay: false,
    location: null,
    notes: null,
    recurrence: null,
    origin: "manual",
    captureJobId: null,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

const TIMED = ev({});
const ALL_DAY = ev({
  title: "Hotel",
  allDay: true,
  startsAt: new Date(2026, 9, 14),
  endsAt: new Date(2026, 9, 15),
});

let media: ReturnType<typeof installMatchMedia> | null = null;

afterEach(() => {
  media?.restore();
  media = null;
});

function renderChip(
  event: Event,
  kind: ChipKind,
  colorScheme: "light" | "dark" = "light",
) {
  media = installMatchMedia({ colorScheme, width: 1280 });
  render(
    <MemoryRouter>
      <EventChip event={event} kind={kind} />
    </MemoryRouter>,
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(1);
  return buttons[0] as HTMLElement;
}

/** Every element inside the chip carrying an inline background. */
function coloured(chip: HTMLElement): HTMLElement[] {
  return [...chip.querySelectorAll<HTMLElement>("*")].filter(
    (el) => el.style.background !== "" || el.style.backgroundColor !== "",
  );
}

/** The element holding `text`, which must sit under aria-hidden inside the chip. */
function hiddenText(chip: HTMLElement, text: string): HTMLElement {
  const el = within(chip).getByText(text);
  const hidden = el.closest('[aria-hidden="true"]');
  expect(hidden, `"${text}" is not inside an aria-hidden element`).not.toBe(
    null,
  );
  expect(chip.contains(hidden)).toBe(true);
  expect(hidden).not.toBe(chip);
  return el;
}

describe("chipName(event, kind) - Block 5's table", () => {
  it('timed, live kind: "{title}, {kind name}, {HH:mm} to {HH:mm}"', () => {
    expect(chipName(TIMED, LIVE)).toBe("Dentist, Gym, 09:00 to 10:30");
  });

  it('all-day, live kind: "{title}, {kind name}, all day"', () => {
    expect(chipName(ALL_DAY, LIVE)).toBe("Hotel, Gym, all day");
  });

  it('timed, removed kind: the kind segment is dropped and the name ends ", kind removed"', () => {
    expect(chipName(TIMED, REMOVED)).toBe(
      "Dentist, 09:00 to 10:30, kind removed",
    );
  });

  it('all-day, removed kind: "{title}, all day, kind removed"', () => {
    expect(chipName(ALL_DAY, REMOVED)).toBe("Hotel, all day, kind removed");
  });

  it("writes times as 24-hour local HH:mm, zero-padded", () => {
    const morning = ev({
      startsAt: new Date(2026, 9, 14, 7, 5),
      endsAt: new Date(2026, 9, 14, 8, 0),
    });
    const evening = ev({
      startsAt: new Date(2026, 9, 14, 14, 30),
      endsAt: new Date(2026, 9, 14, 23, 45),
    });
    expect(chipName(morning, LIVE)).toBe("Dentist, Gym, 07:05 to 08:00");
    expect(chipName(evening, LIVE)).toBe("Dentist, Gym, 14:30 to 23:45");
  });

  it("an event past midnight reads its end's clock time", () => {
    const late = ev({
      title: "Night train",
      startsAt: new Date(2026, 9, 14, 23, 0),
      endsAt: new Date(2026, 9, 15, 1, 0),
    });
    expect(chipName(late, LIVE)).toBe("Night train, Gym, 23:00 to 01:00");
  });
});

describe("a timed event in a live kind (AC-3, Block 5)", () => {
  it("is one button, type=button, named by chipName, marked data-allday=false and not neutral", () => {
    const chip = renderChip(TIMED, LIVE);
    expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30");
    expect(chip.tagName).toBe("BUTTON");
    expect(chip).toHaveAttribute("type", "button");
    expect(chip).toHaveAttribute("data-allday", "false");
    expect(chip).not.toHaveAttribute("data-neutral");
    expect(chip).not.toHaveAttribute("title");
  });

  it("shows the kind's initial and the text '{HH:mm} {title}', both hidden from the accessibility tree", () => {
    const chip = renderChip(TIMED, LIVE);
    hiddenText(chip, "Gy");
    hiddenText(chip, "09:00 Dentist");
  });

  it("carries the colour on a dot in the kind's light colour, and none on the button itself, under the light scheme", () => {
    const chip = renderChip(TIMED, LIVE, "light");
    const dots = coloured(chip);
    expect(dots).toHaveLength(1);
    expect(dots[0]).toHaveStyle({ background: GYM.colorLight });
    expect(dots[0]?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(chip.style.background).toBe("");
    expect(chip.style.backgroundColor).toBe("");
  });

  it("colours the dot with the kind's dark colour under the dark scheme", () => {
    const chip = renderChip(TIMED, LIVE, "dark");
    const dots = coloured(chip);
    expect(dots).toHaveLength(1);
    expect(dots[0]).toHaveStyle({ background: GYM.colorDark });
    expect(dots[0]).not.toHaveStyle({ background: GYM.colorLight });
  });
});

describe("an all-day event in a live kind (AC-3, Block 5)", () => {
  it('is a button named "..., all day", marked data-allday=true, showing the initial and the title', () => {
    const chip = renderChip(ALL_DAY, LIVE);
    expect(chip).toHaveAccessibleName("Hotel, Gym, all day");
    expect(chip).toHaveAttribute("type", "button");
    expect(chip).toHaveAttribute("data-allday", "true");
    expect(chip).not.toHaveAttribute("data-neutral");
    hiddenText(chip, "Gy");
    hiddenText(chip, "Hotel");
    expect(chip.textContent).not.toMatch(/\d\d:\d\d/);
  });

  it("is filled with the kind's light colour, in the text colour domain/colour chooses, under the light scheme", () => {
    const chip = renderChip(ALL_DAY, LIVE, "light");
    expect(chip).toHaveStyle({ background: GYM.colorLight, color: WHITE });
  });

  it("is filled with the kind's dark colour, in the text colour domain/colour chooses, under the dark scheme", () => {
    const chip = renderChip(ALL_DAY, LIVE, "dark");
    expect(chip).toHaveStyle({ background: GYM.colorDark, color: DARK_TEXT });
    expect(chip).not.toHaveStyle({ background: GYM.colorLight });
  });
});

describe("an event whose kind is removed (AC-4, Block 5)", () => {
  it('a timed chip is marked data-neutral, shows "?", is named "..., kind removed" and carries no inline colour', () => {
    const chip = renderChip(TIMED, REMOVED);
    expect(chip).toHaveAccessibleName("Dentist, 09:00 to 10:30, kind removed");
    expect(chip).toHaveAttribute("data-neutral", "true");
    expect(chip).toHaveAttribute("data-allday", "false");
    hiddenText(chip, "?");
    hiddenText(chip, "09:00 Dentist");
    expect(within(chip).queryByText("Gy")).toBeNull();
    expect(chip.getAttribute("style") ?? "").toBe("");
    expect(coloured(chip)).toStrictEqual([]);
  });

  it('an all-day chip is marked data-neutral, shows "?", is named "..., all day, kind removed" and carries no inline colour', () => {
    const chip = renderChip(ALL_DAY, REMOVED, "dark");
    expect(chip).toHaveAccessibleName("Hotel, all day, kind removed");
    expect(chip).toHaveAttribute("data-neutral", "true");
    expect(chip).toHaveAttribute("data-allday", "true");
    hiddenText(chip, "?");
    expect(chip.getAttribute("style") ?? "").toBe("");
    expect(coloured(chip)).toStrictEqual([]);
  });

  it('EventChip.module.css gives .chip[data-neutral="true"] the background var(--color-chip-neutral), chip text and a dashed border', () => {
    const css = readFileSync(
      join(import.meta.dirname, "EventChip.module.css"),
      "utf8",
    );
    const rules = blocksAt(parseCss(css), '.chip[data-neutral="true"]');
    expect(rules.length).toBeGreaterThan(0);
    const body = rules.map((r) => r.body).join(";");
    expect(propertyValue(body, "background")).toBe("var(--color-chip-neutral)");
    expect(propertyValue(body, "color")).toBe("var(--color-chip-text-light)");
    expect(propertyValue(body, "border")).toMatch(/^1px dashed currentcolor$/i);
  });
});

// CAL-010 Contract, Block 2 (PO decisions 2 and 3): the week/day block is a
// variant of the one chip. Same button, same chipName, data-variant="block",
// FILLED like the all-day chip, title then a time line only when the block
// is at least 2 x MIN_BLOCK_HEIGHT = 40px tall. No dot. CAL-009's cases above
// are unchanged.

function renderBlock(
  event: Event,
  kind: ChipKind,
  height: number,
  colorScheme: "light" | "dark" = "light",
) {
  media = installMatchMedia({ colorScheme, width: 1280 });
  render(
    <MemoryRouter>
      <EventChip event={event} kind={kind} variant="block" height={height} />
    </MemoryRouter>,
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(1);
  return buttons[0] as HTMLElement;
}

describe('a timed event as variant="block" (CAL-010 Block 2)', () => {
  it('is the same one button, type=button, named by chipName, marked data-variant="block"', () => {
    const chip = renderBlock(TIMED, LIVE, 72);
    expect(chip.tagName).toBe("BUTTON");
    expect(chip).toHaveAttribute("type", "button");
    expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30");
    expect(chip).toHaveAttribute("data-variant", "block");
    expect(chip).not.toHaveAttribute("data-neutral");
  });

  it("is filled with the kind's light colour in the text colour domain/colour chooses, under the light scheme", () => {
    const chip = renderBlock(TIMED, LIVE, 72, "light");
    expect(chip).toHaveStyle({ background: GYM.colorLight, color: WHITE });
  });

  it("is filled with the kind's dark colour in the text colour domain/colour chooses, under the dark scheme", () => {
    const chip = renderBlock(TIMED, LIVE, 72, "dark");
    expect(chip).toHaveStyle({ background: GYM.colorDark, color: DARK_TEXT });
    expect(chip).not.toHaveStyle({ background: GYM.colorLight });
  });

  it("has no dot: the button is the only element carrying an inline background", () => {
    const chip = renderBlock(TIMED, LIVE, 72);
    expect(coloured(chip)).toStrictEqual([]);
  });

  it("shows the kind's initial, then the title, not the month chip's '{HH:mm} {title}'", () => {
    const chip = renderBlock(TIMED, LIVE, 72);
    const initial = within(chip).getByText("Gy");
    const title = within(chip).getByText("Dentist");
    expect(
      initial.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(chip).queryByText("09:00 Dentist")).toBeNull();
  });

  it('at 40px tall (2 x MIN_BLOCK_HEIGHT) shows the time line "09:00 – 10:30" after the title', () => {
    const chip = renderBlock(TIMED, LIVE, 40);
    const title = within(chip).getByText("Dentist");
    const time = within(chip).getByText("09:00 – 10:30");
    expect(
      title.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("at 39px tall shows the title on one line and no time", () => {
    const chip = renderBlock(TIMED, LIVE, 39);
    within(chip).getByText("Dentist");
    expect(within(chip).queryByText("09:00 – 10:30")).toBeNull();
    expect(chip.textContent).not.toMatch(/\d\d:\d\d/);
  });

  it('with a removed kind is neutral: data-neutral="true", "?", still data-variant="block", no inline colour', () => {
    const chip = renderBlock(TIMED, REMOVED, 72, "dark");
    expect(chip).toHaveAccessibleName("Dentist, 09:00 to 10:30, kind removed");
    expect(chip).toHaveAttribute("data-neutral", "true");
    expect(chip).toHaveAttribute("data-variant", "block");
    within(chip).getByText("?");
    expect(within(chip).queryByText("Gy")).toBeNull();
    expect(chip.getAttribute("style") ?? "").toBe("");
    expect(coloured(chip)).toStrictEqual([]);
  });
});

describe("the default variant is CAL-009's chip (CAL-010 Block 2)", () => {
  it("with no variant prop renders no data-variant attribute", () => {
    const chip = renderChip(TIMED, LIVE);
    expect(chip).not.toHaveAttribute("data-variant");
  });

  it('with an explicit variant="chip" renders the month chip: no data-variant, the dot, "{HH:mm} {title}"', () => {
    media = installMatchMedia({ colorScheme: "light", width: 1280 });
    render(
      <MemoryRouter>
        <EventChip event={TIMED} kind={LIVE} variant="chip" height={72} />
      </MemoryRouter>,
    );
    const chip = screen.getByRole("button");
    expect(chip).not.toHaveAttribute("data-variant");
    expect(chip.style.background).toBe("");
    expect(coloured(chip)).toHaveLength(1);
    hiddenText(chip, "09:00 Dentist");
  });
});

// CAL-011 Contract, Block 7 (PO decision 9): an optional tabIndex, forwarded
// to the button so the month grid can make its chips -1 (one tab stop);
// absent means no attribute at all, the markup CAL-009 shipped.
describe("the tabIndex prop (CAL-011 Block 7)", () => {
  function renderWith(tabIndex: -1 | 0, variant?: "chip" | "block") {
    media = installMatchMedia({ colorScheme: "light", width: 1280 });
    render(
      <MemoryRouter>
        <EventChip
          event={TIMED}
          kind={LIVE}
          tabIndex={tabIndex}
          {...(variant === undefined ? {} : { variant, height: 72 })}
        />
      </MemoryRouter>,
    );
    return screen.getByRole("button");
  }

  it('tabIndex={-1} puts tabindex="-1" on the chip button', () => {
    expect(renderWith(-1)).toHaveAttribute("tabindex", "-1");
  });

  it('tabIndex={0} puts tabindex="0" on the chip button', () => {
    expect(renderWith(0)).toHaveAttribute("tabindex", "0");
  });

  it("with no tabIndex the button carries no tabindex attribute", () => {
    expect(renderChip(TIMED, LIVE)).not.toHaveAttribute("tabindex");
  });

  it("tabIndex={-1} reaches the block variant's button too", () => {
    expect(renderWith(-1, "block")).toHaveAttribute("tabindex", "-1");
  });
});

// CAL-012 Contract, Block 6 (AC-5): an optional onActivate on the button's
// click - Enter and Space come with the button - that stops the click there,
// so a chip inside a month cell does not also activate the cell. Absent, no
// handler: the click still reaches the cell (CAL-011's select-on-click), and
// the markup is the markup shipped.
describe("onActivate (CAL-012 Block 6)", () => {
  function renderInCell(
    variant: "chip" | "block" | undefined,
    onActivate?: (event: Event) => void,
  ) {
    media = installMatchMedia({ colorScheme: "light", width: 1280 });
    const user = userEvent.setup();
    const onCell = vi.fn();
    render(
      <MemoryRouter>
        {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a stand-in for the month cell, observed for clicks only */}
        <div data-testid="cell" onClick={onCell}>
          <EventChip
            event={TIMED}
            kind={LIVE}
            {...(variant === undefined ? {} : { variant, height: 72 })}
            {...(onActivate === undefined ? {} : { onActivate })}
          />
        </div>
      </MemoryRouter>,
    );
    return { user, onCell, chip: screen.getByRole("button") };
  }

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "a click on the %s calls onActivate once with the event, and does not reach the cell",
    async (_label, variant) => {
      const onActivate = vi.fn<(event: Event) => void>();
      const { user, onCell, chip } = renderInCell(variant, onActivate);
      await user.click(chip);
      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(onActivate).toHaveBeenCalledWith(TIMED);
      expect(onCell).not.toHaveBeenCalled();
    },
  );

  it.each(["{Enter}", " "])(
    "%j on the focused chip calls onActivate",
    async (key) => {
      const onActivate = vi.fn<(event: Event) => void>();
      const { user, chip } = renderInCell(undefined, onActivate);
      chip.focus();
      await user.keyboard(key);
      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(onActivate).toHaveBeenCalledWith(TIMED);
    },
  );

  it("without onActivate a click still reaches the cell", async () => {
    const { user, onCell, chip } = renderInCell(undefined);
    await user.click(chip);
    expect(onCell).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "the %s's markup is the same with and without onActivate",
    (_label, variant) => {
      const { chip: plain } = renderInCell(variant);
      const without = plain.outerHTML;
      cleanupChip();
      const { chip: active } = renderInCell(variant, vi.fn());
      expect(active.outerHTML).toBe(without);
    },
  );
});

/** Unmount and drop the media stub between two renders in one case. */
function cleanupChip(): void {
  cleanup();
  media?.restore();
  media = null;
}

// CAL-013 Contract, Block 5 (AC-3, AC-4 at the chip; accessibility.md
// "Delete / Backspace", "Alt+arrows", "Alt+Shift+Down/Up"). With onCommand,
// a mapped key calls onCommand(event, command, the chip button), is
// preventDefault-ed and does NOT propagate (the month grid's arrows and the
// page's shortcuts never see it); any other key, or one with Ctrl or Meta
// held, is left alone. dragProps are spread onto the button. The button
// carries data-event-id={event.id} always (the page's focus hook, Block 8).
// Each "left alone" case is paired with a mapped key in the same render, so
// it cannot pass against a chip that ignores keys altogether.
describe("onCommand, dragProps and data-event-id (CAL-013 Block 5)", () => {
  type OnCommand = (
    event: Event,
    command: ChipCommand,
    chip: HTMLElement,
  ) => void;

  function renderCommanding(
    variant: "chip" | "block" | undefined,
    props: {
      onCommand?: OnCommand;
      dragProps?: {
        onPointerDown?: () => void;
        onClickCapture?: () => void;
      };
      event?: Event;
    } = {},
  ) {
    media = installMatchMedia({ colorScheme: "light", width: 1280 });
    const onParentKey = vi.fn<(key: string) => void>();
    render(
      <MemoryRouter>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a stand-in for the grid, observed for keys only */}
        <div data-testid="parent" onKeyDown={(e) => onParentKey(e.key)}>
          <EventChip
            event={props.event ?? TIMED}
            kind={LIVE}
            {...(variant === undefined ? {} : { variant, height: 72 })}
            {...(props.onCommand === undefined
              ? {}
              : { onCommand: props.onCommand })}
            {...(props.dragProps === undefined
              ? {}
              : { dragProps: props.dragProps })}
          />
        </div>
      </MemoryRouter>,
    );
    return { onParentKey, chip: screen.getByRole("button") };
  }

  type Keys = { key: string } & Partial<
    Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" | "altKey">
  >;

  /** keydown on the chip; true when it was preventDefault-ed. */
  const press = (chip: HTMLElement, init: Keys) =>
    !fireEvent.keyDown(chip, init);

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "the %s's button carries data-event-id = the event's id",
    (_label, variant) => {
      const { chip } = renderCommanding(variant);
      expect(chip).toHaveAttribute("data-event-id", TIMED.id);
    },
  );

  it.each<[string, ChipCommand, Keys]>([
    ["Delete", "delete", { key: "Delete" }],
    ["Backspace", "delete", { key: "Backspace" }],
    ["Alt+ArrowLeft", "left", { key: "ArrowLeft", altKey: true }],
    ["Alt+ArrowRight", "right", { key: "ArrowRight", altKey: true }],
    ["Alt+ArrowUp", "up", { key: "ArrowUp", altKey: true }],
    ["Alt+ArrowDown", "down", { key: "ArrowDown", altKey: true }],
    [
      "Alt+Shift+ArrowDown",
      "lengthen",
      { key: "ArrowDown", altKey: true, shiftKey: true },
    ],
    [
      "Alt+Shift+ArrowUp",
      "shorten",
      { key: "ArrowUp", altKey: true, shiftKey: true },
    ],
  ])(
    "%s calls onCommand(event, %j, the button) once, preventDefaults, and stops at the chip",
    (_label, command, init) => {
      const onCommand = vi.fn<OnCommand>();
      const { chip, onParentKey } = renderCommanding(undefined, { onCommand });
      expect(press(chip, init)).toBe(true);
      expect(onCommand).toHaveBeenCalledTimes(1);
      expect(onCommand).toHaveBeenCalledWith(TIMED, command, chip);
      expect(onParentKey).not.toHaveBeenCalled();
    },
  );

  it("the block variant maps keys the same: Alt+Shift+ArrowDown is lengthen, with the block's button", () => {
    const onCommand = vi.fn<OnCommand>();
    const { chip } = renderCommanding("block", { onCommand });
    expect(
      press(chip, { key: "ArrowDown", altKey: true, shiftKey: true }),
    ).toBe(true);
    expect(onCommand).toHaveBeenCalledWith(TIMED, "lengthen", chip);
  });

  it.each<[string, Keys]>([
    ["ArrowRight without Alt", { key: "ArrowRight" }],
    ["Shift+ArrowDown without Alt", { key: "ArrowDown", shiftKey: true }],
    ["Ctrl+Alt+ArrowRight", { key: "ArrowRight", altKey: true, ctrlKey: true }],
    ["Meta+Alt+ArrowLeft", { key: "ArrowLeft", altKey: true, metaKey: true }],
    ["Ctrl+Delete", { key: "Delete", ctrlKey: true }],
    ["Meta+Backspace", { key: "Backspace", metaKey: true }],
    ["x", { key: "x" }],
    ["Escape", { key: "Escape" }],
  ])(
    "%s is left alone - no command, not prevented, it reaches the parent; Delete then is a command",
    (_label, init) => {
      const onCommand = vi.fn<OnCommand>();
      const { chip, onParentKey } = renderCommanding(undefined, { onCommand });
      expect(press(chip, init)).toBe(false);
      expect(onCommand).not.toHaveBeenCalled();
      expect(onParentKey).toHaveBeenCalledWith(init.key);
      press(chip, { key: "Delete" });
      expect(onCommand).toHaveBeenCalledTimes(1);
    },
  );

  it("without onCommand, Delete is left alone: not prevented, it reaches the parent; with onCommand it is not", () => {
    const { chip, onParentKey } = renderCommanding(undefined);
    expect(press(chip, { key: "Delete" })).toBe(false);
    expect(onParentKey).toHaveBeenCalledWith("Delete");
    cleanupChip();
    const onCommand = vi.fn<OnCommand>();
    const active = renderCommanding(undefined, { onCommand });
    expect(press(active.chip, { key: "Delete" })).toBe(true);
    expect(active.onParentKey).not.toHaveBeenCalled();
  });

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "the %s spreads dragProps onto its button: pointerdown and the click's capture reach them",
    (_label, variant) => {
      const onPointerDown = vi.fn();
      const onClickCapture = vi.fn();
      const { chip } = renderCommanding(variant, {
        dragProps: { onPointerDown, onClickCapture },
      });
      fireEvent.pointerDown(chip, { button: 0, clientX: 5, clientY: 5 });
      fireEvent.click(chip);
      expect(onPointerDown).toHaveBeenCalledTimes(1);
      expect(onClickCapture).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "the %s's markup is the same with and without onCommand and dragProps, and carries data-event-id",
    (_label, variant) => {
      const { chip: plain } = renderCommanding(variant);
      const without = plain.outerHTML;
      cleanupChip();
      const { chip: active } = renderCommanding(variant, {
        onCommand: vi.fn<OnCommand>(),
        dragProps: { onPointerDown: vi.fn(), onClickCapture: vi.fn() },
      });
      expect(active.outerHTML).toBe(without);
      expect(active).toHaveAttribute("data-event-id", TIMED.id);
    },
  );
});

// CAL-015 AC-1 and AC-5 at the chip, Contract Block 6 (accessibility.md,
// Roles and names; components.md, Event chip states). `event.sync`, set only
// by the cached events store, appends ", saving" / ", not synced" LAST to the
// name, marks the button data-sync, and for "failed" adds an aria-hidden "!"
// badge after the title. Without `sync` the markup is the markup shipped.
describe("the sync marker (CAL-015 AC-1, AC-5, Block 6)", () => {
  const SAVING = { ...TIMED, sync: "saving" as const };
  const FAILED = { ...TIMED, sync: "failed" as const };

  it.each([
    [SAVING, LIVE, "Dentist, Gym, 09:00 to 10:30, saving"],
    [FAILED, LIVE, "Dentist, Gym, 09:00 to 10:30, not synced"],
    [
      { ...ALL_DAY, sync: "saving" as const },
      LIVE,
      "Hotel, Gym, all day, saving",
    ],
    [SAVING, REMOVED, "Dentist, 09:00 to 10:30, kind removed, saving"],
    [FAILED, REMOVED, "Dentist, 09:00 to 10:30, kind removed, not synced"],
  ])("chipName ends with the marker, last: %#", (event, kind, name) => {
    expect(chipName(event, kind)).toBe(name);
  });

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    'saving: the %s is named "..., saving" and marked data-sync="saving", with no badge',
    (_label, variant) => {
      const chip =
        variant === undefined
          ? renderChip(SAVING, LIVE)
          : renderBlock(SAVING, LIVE, 60);
      expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30, saving");
      expect(chip).toHaveAttribute("data-sync", "saving");
      expect(chip.querySelector("[data-badge]")).toBeNull();
    },
  );

  it.each([
    ["chip", undefined, "09:00 Dentist"],
    ["block", "block", "Dentist"],
  ] as const)(
    'failed: the %s is named "..., not synced", marked data-sync="failed", with an aria-hidden "!" badge after the title',
    (_label, variant, titleText) => {
      const chip =
        variant === undefined
          ? renderChip(FAILED, LIVE)
          : renderBlock(FAILED, LIVE, 60);
      expect(chip).toHaveAccessibleName(
        "Dentist, Gym, 09:00 to 10:30, not synced",
      );
      expect(chip).toHaveAttribute("data-sync", "failed");
      const badges = chip.querySelectorAll('[data-badge="true"]');
      expect(badges).toHaveLength(1);
      const badge = badges[0] as HTMLElement;
      expect(badge.tagName).toBe("SPAN");
      expect(badge).toHaveAttribute("aria-hidden", "true");
      expect(badge.textContent).toBe("!");
      const title = hiddenText(chip, titleText);
      expect(
        title.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    },
  );

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "without sync the %s carries no data-sync and no badge",
    (_label, variant) => {
      const chip =
        variant === undefined
          ? renderChip(TIMED, LIVE)
          : renderBlock(TIMED, LIVE, 60);
      expect(chip).not.toHaveAttribute("data-sync");
      expect(chip.querySelector("[data-badge]")).toBeNull();
      expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30");
    },
  );

  it('EventChip.module.css: .chip[data-sync="saving"] has a 2px dashed outline; .chip[data-sync="failed"] uses the danger colour', () => {
    const css = parseCss(
      readFileSync(join(import.meta.dirname, "EventChip.module.css"), "utf8"),
    );
    const saving = blocksAt(css, '.chip[data-sync="saving"]')
      .map((r) => r.body)
      .join(";");
    expect(propertyValue(saving, "outline")).toMatch(/^2px dashed /);
    const failed = blocksAt(css, '.chip[data-sync="failed"]')
      .map((r) => r.body)
      .join(";");
    expect(failed).toContain("var(--color-danger)");
  });
});

// CAL-024 Contract, Block 6 (AC-4; components.md "Event chip", Recurring;
// accessibility.md's name order). MECHANICAL: ", repeats {pattern}" comes
// after the time (or ", kind removed") part and before the sync marker - the
// v2 wording since CAL-134 (the fixtures start Wednesday 14 October 2026, so
// weekly reads "every Wednesday" and yearly "every year on 14 October"); both
// variants render <svg data-glyph="repeat" aria-hidden="true" width="12"
// height="12"> after the title text when the event recurs, and nothing when
// it does not. The glyph's path is not pinned.

describe("a recurring event's chip (CAL-024 AC-4, Block 6)", () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const WEEKLY = ev({ recurrence: { freq: "weekly", until: null, tz } });
  const DAILY = ev({ recurrence: { freq: "daily", until: "2026-11-30", tz } });
  const YEARLY_ALL_DAY = {
    ...ALL_DAY,
    recurrence: { freq: "yearly" as const, until: null, tz },
  };

  it.each([
    [WEEKLY, LIVE, "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday"],
    [DAILY, LIVE, "Dentist, Gym, 09:00 to 10:30, repeats every day"],
    [
      YEARLY_ALL_DAY,
      LIVE,
      "Hotel, Gym, all day, repeats every year on 14 October",
    ],
    [
      WEEKLY,
      REMOVED,
      "Dentist, 09:00 to 10:30, kind removed, repeats every Wednesday",
    ],
    [
      { ...WEEKLY, sync: "saving" as const },
      LIVE,
      "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday, saving",
    ],
    [
      { ...YEARLY_ALL_DAY, sync: "failed" as const },
      REMOVED,
      "Hotel, all day, kind removed, repeats every year on 14 October, not synced",
    ],
  ])(
    "chipName puts the repeat after the time or kind-removed part and before the sync marker: %#",
    (event, kind, name) => {
      expect(chipName(event, kind)).toBe(name);
    },
  );

  it("an occurrence (occurrenceDate set) is named the same way", () => {
    expect(chipName({ ...WEEKLY, occurrenceDate: "2026-11-18" }, LIVE)).toBe(
      "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday",
    );
  });

  it("a non-recurring event's name has no repeat part", () => {
    expect(chipName(TIMED, LIVE)).toBe("Dentist, Gym, 09:00 to 10:30");
    expect(chipName(TIMED, LIVE)).not.toContain("repeats");
  });

  it.each([
    ["chip", undefined, "09:00 Dentist"],
    ["block", "block", "Dentist"],
  ] as const)(
    'the %s carries one <svg data-glyph="repeat" aria-hidden="true" width="12" height="12"> after the title, and the name says so',
    (_label, variant, titleText) => {
      const chip =
        variant === undefined
          ? renderChip(WEEKLY, LIVE)
          : renderBlock(WEEKLY, LIVE, 60);
      const glyphs = chip.querySelectorAll('[data-glyph="repeat"]');
      expect(glyphs).toHaveLength(1);
      const glyph = glyphs[0] as Element;
      expect(glyph.tagName.toLowerCase()).toBe("svg");
      expect(glyph).toHaveAttribute("aria-hidden", "true");
      expect(glyph).toHaveAttribute("width", "12");
      expect(glyph).toHaveAttribute("height", "12");
      const title = hiddenText(chip, titleText);
      expect(
        title.compareDocumentPosition(glyph) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(chip).toHaveAccessibleName(
        "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday",
      );
    },
  );

  it("an all-day recurring chip carries the glyph too", () => {
    const chip = renderChip(YEARLY_ALL_DAY, LIVE);
    expect(chip.querySelectorAll('svg[data-glyph="repeat"]')).toHaveLength(1);
    expect(chip).toHaveAccessibleName(
      "Hotel, Gym, all day, repeats every year on 14 October",
    );
  });

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)("a non-recurring %s has no repeat glyph", (_label, variant) => {
    const chip =
      variant === undefined
        ? renderChip(TIMED, LIVE)
        : renderBlock(TIMED, LIVE, 60);
    expect(chip.querySelector('[data-glyph="repeat"]')).toBeNull();
  });
});

// CAL-025 Contract, Block 3 (AC-1's entry points), replacing CAL-024 Block
// 11's guard: an occurrence - an Event with occurrenceDate set - is moved and
// deleted from its chip exactly as any other event is. The page decides the
// scope (the edit-scope dialog); the chip only reports the command. So for
// an occurrence chip every mapped key calls onCommand(the occurrence, its
// command, the chip), is preventDefault-ed and does not reach the parent,
// and a pointerdown reaches dragProps. Each case renders the plain event
// first, with the same props, so the two are seen to behave identically.
// Name, glyph and activation are unchanged (the last cases).

describe("an occurrence is moved and deleted from its chip like any event (CAL-025 Block 3)", () => {
  type OnCommand = (
    event: Event,
    command: ChipCommand,
    chip: HTMLElement,
  ) => void;
  type Keys = { key: string } & Partial<
    Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" | "altKey">
  >;

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const SERIES = ev({ recurrence: { freq: "weekly", until: null, tz } });
  const OCCURRENCE: Event = {
    ...SERIES,
    startsAt: new Date(2026, 10, 18, 9, 0),
    endsAt: new Date(2026, 10, 18, 10, 30),
    occurrenceDate: "2026-11-18",
  };

  /** Every handler the chip can take, all spies, around a key-observing parent. */
  function renderWired(event: Event, variant?: "block") {
    media = installMatchMedia({ colorScheme: "light", width: 1280 });
    const user = userEvent.setup();
    const onCommand = vi.fn<OnCommand>();
    const onActivate = vi.fn<(event: Event) => void>();
    const onPointerDown = vi.fn();
    const onClickCapture = vi.fn();
    const onParentKey = vi.fn<(key: string) => void>();
    render(
      <MemoryRouter>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a stand-in for the grid, observed for keys only */}
        <div data-testid="parent" onKeyDown={(e) => onParentKey(e.key)}>
          <EventChip
            event={event}
            kind={LIVE}
            {...(variant === undefined ? {} : { variant, height: 72 })}
            onActivate={onActivate}
            onCommand={onCommand}
            dragProps={{ onPointerDown, onClickCapture }}
          />
        </div>
      </MemoryRouter>,
    );
    return {
      user,
      onCommand,
      onActivate,
      onPointerDown,
      onClickCapture,
      onParentKey,
      chip: screen.getByRole("button"),
    };
  }

  /** keydown on the chip; true when it was preventDefault-ed. */
  const press = (chip: HTMLElement, init: Keys) =>
    !fireEvent.keyDown(chip, init);

  const MAPPED: [string, ChipCommand, Keys][] = [
    ["Delete", "delete", { key: "Delete" }],
    ["Backspace", "delete", { key: "Backspace" }],
    ["Alt+ArrowLeft", "left", { key: "ArrowLeft", altKey: true }],
    ["Alt+ArrowRight", "right", { key: "ArrowRight", altKey: true }],
    ["Alt+ArrowUp", "up", { key: "ArrowUp", altKey: true }],
    ["Alt+ArrowDown", "down", { key: "ArrowDown", altKey: true }],
    [
      "Alt+Shift+ArrowDown",
      "lengthen",
      { key: "ArrowDown", altKey: true, shiftKey: true },
    ],
    [
      "Alt+Shift+ArrowUp",
      "shorten",
      { key: "ArrowUp", altKey: true, shiftKey: true },
    ],
  ];

  it.each(MAPPED)(
    "%s on an occurrence chip is %j, exactly as on a plain event: onCommand(the occurrence, command, the chip) once, prevented, not seen by the parent",
    (_label, command, init) => {
      const plain = renderWired(TIMED);
      expect(press(plain.chip, init)).toBe(true);
      expect(plain.onCommand).toHaveBeenCalledTimes(1);
      expect(plain.onCommand).toHaveBeenCalledWith(TIMED, command, plain.chip);
      expect(plain.onParentKey).not.toHaveBeenCalled();
      cleanupChip();
      const occurrence = renderWired(OCCURRENCE);
      expect(press(occurrence.chip, init), "occurrence keydown prevented").toBe(
        true,
      );
      expect(occurrence.onCommand).toHaveBeenCalledTimes(1);
      expect(occurrence.onCommand).toHaveBeenCalledWith(
        OCCURRENCE,
        command,
        occurrence.chip,
      );
      // The occurrence itself, occurrenceDate and all - not the series row.
      expect(occurrence.onCommand.mock.calls[0]?.[0]?.occurrenceDate).toBe(
        "2026-11-18",
      );
      expect(occurrence.onParentKey).not.toHaveBeenCalled();
    },
  );

  it("the occurrence block (week/day) deletes and lengthens: onCommand(occurrence, delete) then (occurrence, lengthen)", () => {
    const occurrence = renderWired(OCCURRENCE, "block");
    expect(press(occurrence.chip, { key: "Delete" })).toBe(true);
    expect(
      press(occurrence.chip, {
        key: "ArrowDown",
        altKey: true,
        shiftKey: true,
      }),
    ).toBe(true);
    expect(occurrence.onCommand.mock.calls).toStrictEqual([
      [OCCURRENCE, "delete", occurrence.chip],
      [OCCURRENCE, "lengthen", occurrence.chip],
    ]);
  });

  it("a series row with no occurrenceDate keeps its commands: Delete is still delete", () => {
    const series = renderWired(SERIES);
    expect(press(series.chip, { key: "Delete" })).toBe(true);
    expect(series.onCommand).toHaveBeenCalledWith(
      SERIES,
      "delete",
      series.chip,
    );
  });

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "a pointerdown on an occurrence %s reaches dragProps, as on a plain one: a drag can start",
    (_label, variant) => {
      const plain = renderWired(TIMED, variant);
      fireEvent.pointerDown(plain.chip, { button: 0, clientX: 5, clientY: 5 });
      fireEvent.click(plain.chip);
      expect(plain.onPointerDown).toHaveBeenCalledTimes(1);
      expect(plain.onClickCapture).toHaveBeenCalledTimes(1);
      cleanupChip();
      const occurrence = renderWired(OCCURRENCE, variant);
      fireEvent.pointerDown(occurrence.chip, {
        button: 0,
        clientX: 5,
        clientY: 5,
      });
      fireEvent.click(occurrence.chip);
      expect(
        occurrence.onPointerDown,
        "occurrence did not reach dragProps.onPointerDown",
      ).toHaveBeenCalledTimes(1);
      expect(
        occurrence.onClickCapture,
        "occurrence did not reach dragProps.onClickCapture",
      ).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["chip", undefined],
    ["block", "block"],
  ] as const)(
    "a click on an occurrence %s still opens it: onActivate(the occurrence) once",
    async (_label, variant) => {
      const { user, chip, onActivate } = renderWired(OCCURRENCE, variant);
      await user.click(chip);
      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(onActivate).toHaveBeenCalledWith(OCCURRENCE);
    },
  );

  it.each(["{Enter}", " "])(
    "%j on a focused occurrence chip still calls onActivate(the occurrence), and no command",
    async (key) => {
      const { user, chip, onActivate, onCommand } = renderWired(OCCURRENCE);
      chip.focus();
      await user.keyboard(key);
      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(onActivate).toHaveBeenCalledWith(OCCURRENCE);
      expect(onCommand).not.toHaveBeenCalled();
    },
  );

  it("its name and glyph are unchanged: the occurrence chip reads as the series does, with the repeat glyph", () => {
    const chip = renderWired(OCCURRENCE).chip;
    expect(chip).toHaveAccessibleName(
      "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday",
    );
    expect(chip.querySelectorAll('svg[data-glyph="repeat"]')).toHaveLength(1);
  });
});

// CAL-057 Contract, Block 5 (AC-5; components.md "Event chip", Reminder;
// accessibility.md:99's name order: repeats, then reminder, then the sync
// marker). MECHANICAL: chipName's optional third parameter inserts
// ", reminder {phrase}" after the repeats part and before the sync marker;
// the chip reads ChipRemindersContext (event id -> the live template's
// minutesBefore) with event.id, and when it has a value both variants carry
// one <svg data-glyph="bell" aria-hidden="true" width="12" height="12"> after
// the title and are named with the phrase. The phrases are written out by
// hand from the AC, not computed with reminderPhrase. The glyph's path, and
// its order relative to the repeat glyph, are not pinned.

describe("CAL-057 a chip with a reminder (AC-5, Block 5)", () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const WEEKLY = ev({ recurrence: { freq: "weekly", until: null, tz } });

  it.each([
    [30, "Dentist, Gym, 09:00 to 10:30, reminder 30 minutes before"],
    [0, "Dentist, Gym, 09:00 to 10:30, reminder at start time"],
    [1440, "Dentist, Gym, 09:00 to 10:30, reminder 1 day before"],
    [60, "Dentist, Gym, 09:00 to 10:30, reminder 1 hour before"],
    [120, "Dentist, Gym, 09:00 to 10:30, reminder 2 hours before"],
    [5, "Dentist, Gym, 09:00 to 10:30, reminder 5 minutes before"],
  ])("chipName(event, kind, %j) is %j", (minutes, name) => {
    expect(chipName(TIMED, LIVE, minutes)).toBe(name);
  });

  it('an all-day event at -540: "..., all day, reminder at 09:00 on the day"', () => {
    expect(chipName(ALL_DAY, LIVE, -540)).toBe(
      "Hotel, Gym, all day, reminder at 09:00 on the day",
    );
  });

  it.each([
    [
      WEEKLY,
      LIVE,
      "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday, reminder 30 minutes before",
    ],
    [
      { ...WEEKLY, sync: "saving" as const },
      LIVE,
      "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday, reminder 30 minutes before, saving",
    ],
    [
      { ...TIMED, sync: "failed" as const },
      REMOVED,
      "Dentist, 09:00 to 10:30, kind removed, reminder 30 minutes before, not synced",
    ],
  ])(
    "the reminder comes after the repeats part and before the sync marker (accessibility.md:99): %#",
    (event, kind, name) => {
      expect(chipName(event, kind, 30)).toBe(name);
    },
  );

  it("without the third argument the name has no reminder part", () => {
    expect(chipName(TIMED, LIVE)).toBe("Dentist, Gym, 09:00 to 10:30");
    expect(chipName(TIMED, LIVE, undefined)).toBe(
      "Dentist, Gym, 09:00 to 10:30",
    );
  });

  describe("the chip under ChipRemindersContext", () => {
    // Block 5's new module is loaded here rather than at the top of the file:
    // a static import of a module RED cannot write would fail this whole file
    // at import, taking every earlier case down with it - and so would a
    // dynamic import of a literal path, which Vite resolves when it
    // transforms the file (measured in RED: "Failed to resolve import
    // ./chipReminders" for the whole file). The path is held in a constant
    // so it resolves at run time, failing only this block's hook. The type
    // still names the module, so typecheck pins its export. Only these cases
    // need the context; chipName's cases above do not.
    const CHIP_REMINDERS = "./chipReminders";
    let chipReminders: typeof import("./chipReminders");
    beforeAll(async () => {
      chipReminders = await import(/* @vite-ignore */ CHIP_REMINDERS);
    });

    function renderWithReminders(
      event: Event,
      reminders: ReadonlyMap<string, number>,
      variant?: "block",
    ): HTMLElement {
      const { ChipRemindersContext } = chipReminders;
      media = installMatchMedia({ colorScheme: "light", width: 1280 });
      render(
        <MemoryRouter>
          <ChipRemindersContext.Provider value={reminders}>
            <EventChip
              event={event}
              kind={LIVE}
              variant={variant}
              height={60}
            />
          </ChipRemindersContext.Provider>
        </MemoryRouter>,
      );
      const buttons = screen.getAllByRole("button");
      expect(buttons).toHaveLength(1);
      return buttons[0] as HTMLElement;
    }

    it.each([
      ["chip", undefined, "09:00 Dentist"],
      ["block", "block", "Dentist"],
    ] as const)(
      'a live reminder of 30: the %s carries one <svg data-glyph="bell" aria-hidden="true" width="12" height="12"> after the title, and is named ", reminder 30 minutes before"',
      (_label, variant, titleText) => {
        const chip = renderWithReminders(
          TIMED,
          new Map([[TIMED.id, 30]]),
          variant,
        );
        const bells = chip.querySelectorAll('[data-glyph="bell"]');
        expect(bells).toHaveLength(1);
        const bell = bells[0] as Element;
        expect(bell.tagName.toLowerCase()).toBe("svg");
        expect(bell).toHaveAttribute("aria-hidden", "true");
        expect(bell).toHaveAttribute("width", "12");
        expect(bell).toHaveAttribute("height", "12");
        const title = hiddenText(chip, titleText);
        expect(
          title.compareDocumentPosition(bell) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(chip).toHaveAccessibleName(
          "Dentist, Gym, 09:00 to 10:30, reminder 30 minutes before",
        );
      },
    );

    it.each([
      [0, "Dentist, Gym, 09:00 to 10:30, reminder at start time"],
      [1440, "Dentist, Gym, 09:00 to 10:30, reminder 1 day before"],
    ])("a live reminder of %j: the chip is named %j", (minutes, name) => {
      const chip = renderWithReminders(TIMED, new Map([[TIMED.id, minutes]]));
      expect(chip).toHaveAccessibleName(name);
      expect(chip.querySelectorAll('svg[data-glyph="bell"]')).toHaveLength(1);
    });

    it("a recurring event with a reminder carries both glyphs, and the name says repeats then reminder", () => {
      const chip = renderWithReminders(WEEKLY, new Map([[WEEKLY.id, 30]]));
      expect(chip.querySelectorAll('svg[data-glyph="repeat"]')).toHaveLength(1);
      expect(chip.querySelectorAll('svg[data-glyph="bell"]')).toHaveLength(1);
      expect(chip).toHaveAccessibleName(
        "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday, reminder 30 minutes before",
      );
    });

    it("an occurrence reads its series' reminder, keyed by the series id it carries", () => {
      const occurrence: Event = {
        ...WEEKLY,
        startsAt: new Date(2026, 9, 21, 9, 0),
        endsAt: new Date(2026, 9, 21, 10, 30),
        occurrenceDate: "2026-10-21",
      };
      const chip = renderWithReminders(
        occurrence,
        new Map([[WEEKLY.id, 1440]]),
      );
      expect(chip.querySelectorAll('svg[data-glyph="bell"]')).toHaveLength(1);
      expect(chip).toHaveAccessibleName(
        "Dentist, Gym, 09:00 to 10:30, repeats every Wednesday, reminder 1 day before",
      );
    });

    it.each([
      [
        "no entry for this event (another event's reminder)",
        new Map([["10000000-0000-4000-8000-000000000002", 30]]),
      ],
      ["an empty map", new Map<string, number>()],
    ])(
      "%s: no bell, and the name has no reminder part",
      (_label, reminders) => {
        const chip = renderWithReminders(TIMED, reminders);
        expect(chip.querySelector('[data-glyph="bell"]')).toBeNull();
        expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30");
      },
    );
  });
});

// CAL-074 Contract, Block 3. Both variants put data-chip-key={chipKey(event)}
// on the button: the id for a plain event, `<id>@<occurrenceDate>` for an
// occurrence (Block 2, src/sync/useOccurrences.ts). The expected values are
// written out by hand, not computed with chipKey. data-event-id stays the
// series id. MECHANICAL.
describe("CAL-074 the chip carries its occurrence's key (Block 3)", () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const OCCURRENCE = ev({
    recurrence: { freq: "daily", until: null, tz },
    occurrenceDate: "2026-11-03",
  });

  it.each([
    [
      "chip",
      "a plain event: the id",
      TIMED,
      "10000000-0000-4000-8000-000000000001",
    ],
    [
      "block",
      "a plain event: the id",
      TIMED,
      "10000000-0000-4000-8000-000000000001",
    ],
    [
      "chip",
      "an occurrence: id@occurrenceDate",
      OCCURRENCE,
      "10000000-0000-4000-8000-000000000001@2026-11-03",
    ],
    [
      "block",
      "an occurrence: id@occurrenceDate",
      OCCURRENCE,
      "10000000-0000-4000-8000-000000000001@2026-11-03",
    ],
  ] as const)(
    "the %s variant, %s: data-chip-key is the occurrence key, and data-event-id is still the series id",
    (variant, _case, event, key) => {
      const chip =
        variant === "block"
          ? renderBlock(event, LIVE, 72)
          : renderChip(event, LIVE);
      expect(chip.tagName).toBe("BUTTON");
      expect(chip).toHaveAttribute("data-chip-key", key);
      expect(chip).toHaveAttribute(
        "data-event-id",
        "10000000-0000-4000-8000-000000000001",
      );
    },
  );
});

// CAL-124 Contract, Blocks 2 and 3 (AC-1, AC-2, AC-3). SETTLED: every name
// below is read out of Block 2's worked list ("Dinner in Ginza, Restaurant
// reservations, 03:05 to 05:05, 19:05 Tokyo time"), not derived; the 60px
// threshold is Block 3's (3 x MIN_BLOCK_HEIGHT, `>=`), pinned at 60 and 59.
// MECHANICAL: the line is `[data-zone-time="true"]`, aria-hidden, the
// button's last child. The chip reads the device zone itself, so each case
// puts the process in a zone with process.env.TZ (as EventForm.test.tsx's
// onDevice) and the afterEach puts back the zone in force before; no case
// relies on the machine's zone. Instants are UTC literals for the same
// reason. AC-3's negative controls are exact names (`toBe`) and the absence
// of any data-zone-time element: "the v1 name", not "no Tokyo in it".
describe("CAL-124 a chip whose event is in another zone (AC-1, AC-2, AC-3)", () => {
  const LA_TZ = "America/Los_Angeles";
  const LONDON_TZ = "Europe/London";
  const ZONE_BEFORE =
    process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** Put the process (the device) in `tz` and assert it took. */
  function onDevice(tz: string): void {
    process.env.TZ = tz;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
  }

  afterEach(() => {
    process.env.TZ = ZONE_BEFORE;
  });

  const RESTAURANTS: Kind = {
    ...GYM,
    id: "00000000-0000-4000-8000-000000000002",
    name: "Restaurant reservations",
  };
  const DINING: ChipKind = { status: "live", kind: RESTAURANTS, initial: "Re" };

  /** Block 2's event: 10:05Z to 12:05Z, 03:05 to 05:05 in Los Angeles. */
  const dinner = (extra: Partial<Event> = {}): Event =>
    ev({
      title: "Dinner in Ginza",
      kindId: RESTAURANTS.id,
      startsAt: new Date("2026-10-13T10:05:00Z"),
      endsAt: new Date("2026-10-13T12:05:00Z"),
      startTz: "Asia/Tokyo",
      ...extra,
    });

  const V1_NAME = "Dinner in Ginza, Restaurant reservations, 03:05 to 05:05";
  const TOKYO_NAME = `${V1_NAME}, 19:05 Tokyo time`;

  function renderZoned(
    event: Event,
    kind: ChipKind,
    options: {
      variant?: "chip" | "block";
      height?: number;
      zoneLine?: boolean;
    },
  ): HTMLElement {
    media = installMatchMedia({ colorScheme: "light", width: 1280 });
    render(
      <MemoryRouter>
        <EventChip
          event={event}
          kind={kind}
          variant={options.variant}
          height={options.height}
          zoneLine={options.zoneLine}
        />
      </MemoryRouter>,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    return buttons[0] as HTMLElement;
  }

  const zoneLines = () =>
    document.querySelectorAll<HTMLElement>("[data-zone-time]");

  describe("the accessible name (AC-1, AC-3, Block 2)", () => {
    it("puts the start time in the event's zone and its city directly after the time part", () => {
      onDevice(LA_TZ);
      expect(chipName(dinner(), DINING)).toBe(TOKYO_NAME);
    });

    it("keeps the repeat, the reminder and the sync marker after the zone part, in that order", () => {
      onDevice(LA_TZ);
      const weekly = dinner({
        recurrence: { freq: "weekly", until: null, tz: LA_TZ },
        sync: "saving",
      });
      expect(chipName(weekly, DINING, 30)).toBe(
        "Dinner in Ginza, Restaurant reservations, 03:05 to 05:05, 19:05 Tokyo time, repeats every Tuesday, reminder 30 minutes before, saving",
      );
    });

    it("with its kind removed, keeps the zone part next to the time, before 'kind removed' (PO decision 1)", () => {
      onDevice(LA_TZ);
      expect(chipName(dinner(), REMOVED)).toBe(
        "Dinner in Ginza, 03:05 to 05:05, 19:05 Tokyo time, kind removed",
      );
    });

    it("is exactly the v1 name for Vancouver on a Los Angeles device: different ids, same offset (AC-3)", () => {
      onDevice(LA_TZ);
      expect(chipName(dinner({ startTz: "America/Vancouver" }), DINING)).toBe(
        V1_NAME,
      );
    });

    it("is exactly the v1 name for an event in the device's own zone, and for one with no zone", () => {
      onDevice(LA_TZ);
      expect(chipName(dinner({ startTz: LA_TZ }), DINING)).toBe(V1_NAME);
      expect(chipName(dinner({ startTz: null }), DINING)).toBe(V1_NAME);
    });

    it("compares offsets at the event's start: Reykjavik on a London device is the v1 name in January and gains '12:00 Reykjavik time' in July (AC-3)", () => {
      onDevice(LONDON_TZ);
      const reykjavik = (start: string, end: string) =>
        dinner({
          title: "Lunch",
          startsAt: new Date(start),
          endsAt: new Date(end),
          startTz: "Atlantic/Reykjavik",
        });
      expect(
        chipName(
          reykjavik("2026-01-15T12:00:00Z", "2026-01-15T13:00:00Z"),
          DINING,
        ),
      ).toBe("Lunch, Restaurant reservations, 12:00 to 13:00");
      expect(
        chipName(
          reykjavik("2026-07-15T12:00:00Z", "2026-07-15T13:00:00Z"),
          DINING,
        ),
      ).toBe(
        "Lunch, Restaurant reservations, 13:00 to 14:00, 12:00 Reykjavik time",
      );
    });

    it("is the v1 name for an all-day event in another zone", () => {
      onDevice(LA_TZ);
      const hotel = ev({
        title: "Hotel",
        allDay: true,
        startsAt: new Date("2026-10-13T00:00:00Z"),
        endsAt: new Date("2026-10-14T00:00:00Z"),
        startTz: "Asia/Tokyo",
      });
      expect(chipName(hotel, LIVE)).toBe("Hotel, Gym, all day");
    });

    it("reads the device zone on every call: the same event on a Tokyo device has no zone part", () => {
      onDevice(LA_TZ);
      expect(chipName(dinner(), DINING)).toBe(TOKYO_NAME);
      onDevice("Asia/Tokyo");
      expect(chipName(dinner(), DINING)).toBe(
        "Dinner in Ginza, Restaurant reservations, 19:05 to 21:05",
      );
    });

    it.each([
      ["the month chip (default variant)", { variant: "chip" as const }],
      ["a short week block", { variant: "block" as const, height: 24 }],
      [
        "a tall Day-view block",
        { variant: "block" as const, height: 96, zoneLine: true },
      ],
    ])("is the button's name on %s", (_surface, options) => {
      onDevice(LA_TZ);
      expect(renderZoned(dinner(), DINING, options)).toHaveAccessibleName(
        TOKYO_NAME,
      );
    });
  });

  describe("the visible zone line on a Day-view block (AC-2, AC-3, Block 3)", () => {
    it('at 60px tall (3 x MIN_BLOCK_HEIGHT) shows "19:05 Tokyo time" as the button\'s last child, aria-hidden, after the time line', () => {
      onDevice(LA_TZ);
      const chip = renderZoned(dinner(), DINING, {
        variant: "block",
        height: 60,
        zoneLine: true,
      });
      const lines = zoneLines();
      expect(lines).toHaveLength(1);
      const line = lines[0] as HTMLElement;
      expect(line.tagName).toBe("SPAN");
      expect(line).toHaveAttribute("data-zone-time", "true");
      expect(line).toHaveAttribute("aria-hidden", "true");
      expect(line.textContent).toBe("19:05 Tokyo time");
      expect(chip.lastElementChild).toBe(line);
      const time = within(chip).getByText("03:05 – 05:05");
      expect(
        time.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("at 59px tall shows no zone line, and its text is the v1 block's", () => {
      onDevice(LA_TZ);
      const chip = renderZoned(dinner(), DINING, {
        variant: "block",
        height: 59,
        zoneLine: true,
      });
      expect(zoneLines()).toHaveLength(0);
      within(chip).getByText("03:05 – 05:05");
      const shown = chip.textContent;
      cleanup();
      const v1 = renderZoned(dinner({ startTz: null }), DINING, {
        variant: "block",
        height: 59,
      });
      expect(shown).toBe(v1.textContent);
    });

    it.each([
      ["zoneLine absent", undefined],
      ["zoneLine false", false],
    ])(
      "with %s shows no zone line even at 96px (a week block)",
      (_c, zoneLine) => {
        onDevice(LA_TZ);
        renderZoned(dinner(), DINING, {
          variant: "block",
          height: 96,
          zoneLine,
        });
        expect(zoneLines()).toHaveLength(0);
      },
    );

    it("shows no zone line for Vancouver on a Los Angeles device, at 96px with zoneLine (AC-3)", () => {
      onDevice(LA_TZ);
      const chip = renderZoned(
        dinner({ startTz: "America/Vancouver" }),
        DINING,
        {
          variant: "block",
          height: 96,
          zoneLine: true,
        },
      );
      expect(zoneLines()).toHaveLength(0);
      expect(chip).toHaveAccessibleName(V1_NAME);
    });

    it("shows no zone line for Reykjavik on a London device in January, and shows '12:00 Reykjavik time' in July (AC-3)", () => {
      onDevice(LONDON_TZ);
      const lunch = (start: string, end: string) =>
        dinner({
          title: "Lunch",
          startsAt: new Date(start),
          endsAt: new Date(end),
          startTz: "Atlantic/Reykjavik",
        });
      renderZoned(
        lunch("2026-01-15T12:00:00Z", "2026-01-15T13:30:00Z"),
        DINING,
        {
          variant: "block",
          height: 72,
          zoneLine: true,
        },
      );
      expect(zoneLines()).toHaveLength(0);
      cleanup();
      renderZoned(
        lunch("2026-07-15T12:00:00Z", "2026-07-15T13:30:00Z"),
        DINING,
        {
          variant: "block",
          height: 72,
          zoneLine: true,
        },
      );
      expect([...zoneLines()].map((l) => l.textContent)).toStrictEqual([
        "12:00 Reykjavik time",
      ]);
    });

    it("the default variant (month chip) never shows a zone line, whatever zoneLine and height say, and its text is v1's", () => {
      onDevice(LA_TZ);
      const chip = renderZoned(dinner(), DINING, {
        variant: "chip",
        height: 96,
        zoneLine: true,
      });
      expect(zoneLines()).toHaveLength(0);
      const shown = chip.textContent;
      cleanup();
      const v1 = renderZoned(dinner({ startTz: null }), DINING, {
        variant: "chip",
      });
      expect(shown).toBe(v1.textContent);
    });
  });
});

// CAL-134 Contract, Blocks 1 to 5 (AC-1 to AC-4). MECHANICAL, strings
// SETTLED: the repeat part is CAL-131's `repeatPattern` for the rule and the
// occurrence's own date (Block 2), first letter lower-cased (Block 3), with
// no end. Every expected name is read out of Block 3's table and written out
// by hand, never computed with repeatPattern; every name assertion is the
// WHOLE name by equality (Block 5) - `toContain` would pass with ", 10 times"
// after the pattern, which is the one thing AC-2 excludes. 13 October 2026 is
// a Tuesday.
describe("CAL-134 a repeating event's name says how it repeats (AC-1 to AC-4)", () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** Local time on a day of October 2026. */
  const oct = (date: number, hour = 0, minute = 0) =>
    new Date(2026, 9, date, hour, minute);

  /** AC-1's series: weekly from Tuesday 13 October, 09:00 to 10:30, Gym. */
  const TUESDAYS = ev({
    startsAt: oct(13, 9),
    endsAt: oct(13, 10, 30),
    recurrence: { freq: "weekly", until: null, tz },
  });
  const TUESDAY_NAME = "Dentist, Gym, 09:00 to 10:30, repeats every Tuesday";

  /** The one occurrence the real expander draws on `date` October. */
  function occurrenceOn(series: Event, date: number): Event {
    const found = occurrencesIn([series], [], oct(date), oct(date + 1));
    expect(found.map((o) => o.occurrenceDate)).toStrictEqual([
      `2026-10-${String(date).padStart(2, "0")}`,
    ]);
    return found[0] as Event;
  }

  describe("AC-1: an occurrence of a weekly Tuesday series", () => {
    it('its chip is named "Dentist, Gym, 09:00 to 10:30, repeats every Tuesday"', () => {
      const chip = renderChip(occurrenceOn(TUESDAYS, 20), LIVE);
      expect(chip).toHaveAccessibleName(TUESDAY_NAME);
      expect(chip.querySelectorAll('svg[data-glyph="repeat"]')).toHaveLength(1);
    });

    it('its week/day block is named "Dentist, Gym, 09:00 to 10:30, repeats every Tuesday"', () => {
      const block = renderBlock(occurrenceOn(TUESDAYS, 20), LIVE, 60);
      expect(block).toHaveAccessibleName(TUESDAY_NAME);
    });

    it("chipName keeps the order: repeat, then reminder, then the sync marker", () => {
      const saving = { ...occurrenceOn(TUESDAYS, 20), sync: "saving" as const };
      expect(chipName(saving, LIVE, 30)).toBe(
        "Dentist, Gym, 09:00 to 10:30, repeats every Tuesday, reminder 30 minutes before, saving",
      );
    });

    it("with its kind removed, the repeat part still follows 'kind removed'", () => {
      expect(chipName(occurrenceOn(TUESDAYS, 20), REMOVED)).toBe(
        "Dentist, 09:00 to 10:30, kind removed, repeats every Tuesday",
      );
    });
  });

  describe('AC-2: "every 2 weeks on Monday and Thursday, 10 times"', () => {
    const SERIES = ev({
      startsAt: oct(12, 9),
      endsAt: oct(12, 10, 30),
      recurrence: {
        freq: "weekly",
        interval: 2,
        byWeekday: [1, 4],
        count: 10,
        until: null,
        tz,
      },
    });
    const NAME =
      "Dentist, Gym, 09:00 to 10:30, repeats every 2 weeks on Monday and Thursday";

    it("each of the four occurrences the expander draws from 12 to 31 October is named with the pattern and no end", () => {
      const occurrences = occurrencesIn([SERIES], [], oct(12), oct(31));
      expect(occurrences.map((o) => o.occurrenceDate)).toStrictEqual([
        "2026-10-12",
        "2026-10-15",
        "2026-10-26",
        "2026-10-29",
      ]);
      media = installMatchMedia({ colorScheme: "light", width: 1280 });
      render(
        <MemoryRouter>
          {occurrences.map((o) => (
            <EventChip key={o.occurrenceDate} event={o} kind={LIVE} />
          ))}
        </MemoryRouter>,
      );
      const chips = screen.getAllByRole("button");
      expect(chips).toHaveLength(4);
      for (const chip of chips) expect(chip).toHaveAccessibleName(NAME);
    });
  });

  // Block 3's other rows, read out. The date is handed over as the
  // occurrence's own (Block 2, step 1); the fixture's startsAt (Wednesday
  // 14 October) is deliberately NOT that day.
  it.each([
    [
      "weekly, on Tuesday 20 October",
      { freq: "weekly", until: null, tz },
      "2026-10-20",
      "repeats every Tuesday",
    ],
    [
      "every 2 weeks on Monday and Thursday, 10 times, on Thursday 15 October",
      {
        freq: "weekly",
        interval: 2,
        byWeekday: [1, 4],
        count: 10,
        until: null,
        tz,
      },
      "2026-10-15",
      "repeats every 2 weeks on Monday and Thursday",
    ],
    [
      "the same rule on Monday 26 October",
      {
        freq: "weekly",
        interval: 2,
        byWeekday: [1, 4],
        count: 10,
        until: null,
        tz,
      },
      "2026-10-26",
      "repeats every 2 weeks on Monday and Thursday",
    ],
    [
      "weekly Monday to Friday, on Wednesday 14 October",
      { freq: "weekly", byWeekday: [1, 2, 3, 4, 5], until: null, tz },
      "2026-10-14",
      "repeats every weekday",
    ],
    [
      "daily until 30 November",
      { freq: "daily", until: "2026-11-30", tz },
      "2026-10-20",
      "repeats every day",
    ],
    [
      "monthly on the last Friday, on 27 November",
      { freq: "monthly", monthly: "last", until: null, tz },
      "2026-11-27",
      "repeats every month on the last Friday",
    ],
    [
      "every 3 months, on 13 October",
      { freq: "monthly", interval: 3, until: null, tz },
      "2026-10-13",
      "repeats every 3 months on day 13",
    ],
    [
      "yearly, on 14 October",
      { freq: "yearly", until: null, tz },
      "2026-10-14",
      "repeats every year on 14 October",
    ],
  ] as const)(
    "Block 3's table: %s",
    (_label, recurrence, occurrenceDate, part) => {
      expect(chipName(ev({ recurrence, occurrenceDate }), LIVE)).toBe(
        `Dentist, Gym, 09:00 to 10:30, ${part}`,
      );
    },
  );

  describe("Block 2: the date the sentence is made for", () => {
    const HOTEL = ev({ title: "Hotel", allDay: true });
    const HOTEL_NAME = (part: string) => `Hotel, Gym, all day, ${part}`;

    it("an occurrence moved to another day keeps its generated date: 20 October's occurrence drawn on Thursday 22nd still reads every Tuesday", () => {
      const moved = {
        ...occurrenceOn(TUESDAYS, 20),
        startsAt: oct(22, 9),
        endsAt: oct(22, 10, 30),
      };
      expect(chipName(moved, LIVE)).toBe(TUESDAY_NAME);
    });

    it("no occurrenceDate, a dated all-day row: its startDate (Tuesday 20 October), not the day of startsAt in its zone (Monday 19th in Chicago)", () => {
      const dated = {
        ...HOTEL,
        startsAt: new Date("2026-10-20T00:00:00Z"),
        endsAt: new Date("2026-10-21T00:00:00Z"),
        startDate: "2026-10-20",
        endDate: "2026-10-20",
        startTz: "America/Chicago",
        recurrence: {
          freq: "weekly" as const,
          until: null,
          tz: "America/Chicago",
        },
      };
      expect(chipName(dated, LIVE)).toBe(HOTEL_NAME("repeats every Tuesday"));
    });

    it("occurrenceDate wins over a dated row's startDate", () => {
      const dated = {
        ...HOTEL,
        startDate: "2026-10-20",
        endDate: "2026-10-20",
        occurrenceDate: "2026-10-21",
        recurrence: { freq: "weekly" as const, until: null, tz },
      };
      expect(chipName(dated, LIVE)).toBe(HOTEL_NAME("repeats every Wednesday"));
    });

    // 2026-10-13T20:00Z is Tuesday 13:00 in Los Angeles and Wednesday 05:00
    // in Tokyo: the zone the day is read in decides the weekday.
    it.each([
      [null, "Asia/Tokyo", "repeats every Wednesday"],
      ["Asia/Tokyo", "America/Los_Angeles", "repeats every Wednesday"],
      ["America/Los_Angeles", "Asia/Tokyo", "repeats every Tuesday"],
    ] as const)(
      "no occurrenceDate and not dated: the day of startsAt in startTz %j, else recurrence.tz %j - %j",
      (startTz, ruleTz, part) => {
        const series = {
          ...HOTEL,
          startsAt: new Date("2026-10-13T20:00:00Z"),
          endsAt: new Date("2026-10-14T20:00:00Z"),
          startTz,
          recurrence: { freq: "weekly" as const, until: null, tz: ruleTz },
        };
        expect(chipName(series, LIVE)).toBe(HOTEL_NAME(part));
      },
    );

    // R-2 (diff review round 1, finding 3): step 3 writes the start's wall
    // day zero-padded. 2027-01-04T20:00Z is Tuesday 5 January 2027, 05:00,
    // in Tokyo (and still 4 January in UTC): the day read in startTz is
    // 2027-01-05, a single-digit month AND day.
    it('no occurrenceDate and not dated, a yearly rule starting Tuesday 5 January 2027 in Tokyo: "repeats every year on 5 January"', () => {
      const series = {
        ...HOTEL,
        startsAt: new Date("2027-01-04T20:00:00Z"),
        endsAt: new Date("2027-01-05T20:00:00Z"),
        startTz: "Asia/Tokyo",
        recurrence: {
          freq: "yearly" as const,
          until: null,
          tz: "Asia/Tokyo",
        },
      };
      expect(chipName(series, LIVE)).toBe(
        HOTEL_NAME("repeats every year on 5 January"),
      );
    });
  });

  // Block 4, second bullet (PO decision 5): a readable rule and no usable
  // date. The name says the bare word "repeats", the glyph stays, nothing
  // throws.
  describe("a readable rule with no usable date (Block 4, PO decision 5)", () => {
    const HOTEL = ev({ title: "Hotel", allDay: true });
    it.each([
      [
        'a dated weekly row on "2026-02-30"',
        {
          ...HOTEL,
          startDate: "2026-02-30",
          endDate: "2026-02-30",
          recurrence: { freq: "weekly" as const, until: null, tz },
        },
      ],
      [
        'a weekly occurrence dated "not-a-date"',
        {
          ...HOTEL,
          occurrenceDate: "not-a-date",
          recurrence: { freq: "weekly" as const, until: null, tz },
        },
      ],
      [
        'a dated daily row on "2026-02-30"',
        {
          ...HOTEL,
          startDate: "2026-02-30",
          endDate: "2026-02-30",
          recurrence: { freq: "daily" as const, until: null, tz },
        },
      ],
      // R-1 (diff review round 1, finding 2): Block 2 itself cannot produce
      // a day - no occurrenceDate, not dated, and the zone step 3 reads the
      // start in is not a zone. The throw comes from the date, not the rule.
      [
        'a weekly series with no occurrenceDate, not dated, startTz "Mars/Phobos"',
        {
          ...HOTEL,
          startTz: "Mars/Phobos",
          recurrence: { freq: "weekly" as const, until: null, tz },
        },
      ],
      [
        'a weekly series with no occurrenceDate, not dated, no startTz and recurrence.tz "Mars/Phobos"',
        {
          ...HOTEL,
          startTz: null,
          recurrence: {
            freq: "weekly" as const,
            until: null,
            tz: "Mars/Phobos",
          },
        },
      ],
    ])(
      '%s is named "Hotel, Gym, all day, repeats" and keeps its glyph',
      (_label, event) => {
        expect(() => chipName(event, LIVE)).not.toThrow();
        expect(chipName(event, LIVE)).toBe("Hotel, Gym, all day, repeats");
        const chip = renderChip(event, LIVE);
        expect(chip).toHaveAccessibleName("Hotel, Gym, all day, repeats");
        expect(chip.querySelectorAll('svg[data-glyph="repeat"]')).toHaveLength(
          1,
        );
      },
    );
  });

  // AC-3 and AC-4 through the stored row (Block 4, first bullet): since
  // CAL-130 `toEvent` maps a rule `parseRecurrence` refuses to
  // `recurrence: null`. These pass on arrival - the chip already says nothing
  // for null - and are earned at GATES by DV-2 (a toRecurrence that hands the
  // chip a rule where the parser refused one).
  describe("a stored row through toEvent (AC-3, AC-4)", () => {
    function row(recurrence: EventRow["recurrence"]): EventRow {
      return {
        id: "10000000-0000-4000-8000-000000000001",
        title: "Dentist",
        kind_id: GYM.id,
        starts_at: oct(13, 9).toISOString(),
        ends_at: oct(13, 10, 30).toISOString(),
        all_day: false,
        location: null,
        notes: null,
        recurrence,
        origin: "manual",
        capture_job_id: null,
        deleted_at: null,
        created_at: STAMP,
        updated_at: STAMP,
        start_date: null,
        end_date: null,
        start_tz: null,
        end_tz: null,
        details: null,
      };
    }

    it("AC-3: a non-repeating stored row: the name says nothing about repeating, and there is no repeat glyph", () => {
      const chip = renderChip(toEvent(row(null)), LIVE);
      expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30");
      expect(chip.querySelector('[data-glyph="repeat"]')).toBeNull();
    });

    it.each([
      ["a bare string", "weekly"],
      ["an unknown frequency", { freq: "hourly", until: null, tz }],
      ["interval 0", { freq: "weekly", interval: 0, until: null, tz }],
      ["weekday 7", { freq: "weekly", byWeekday: [7], until: null, tz }],
    ])(
      "AC-4: a stored rule the app cannot read (%s): nothing throws, the name says nothing about repeating, and there is no repeat glyph",
      (_label, recurrence) => {
        let chip: HTMLElement | undefined;
        expect(() => {
          chip = renderChip(toEvent(row(recurrence)), LIVE);
        }).not.toThrow();
        expect(chip).toHaveAccessibleName("Dentist, Gym, 09:00 to 10:30");
        expect(chip?.querySelector('[data-glyph="repeat"]')).toBeNull();
      },
    );
  });
});

// CAL-140 Contract, Blocks 0 and 2 (AC-3, AC-4, AC-5). A flight is an event
// whose kind is live and whose booking type adds From
// (`hasFromField(kind)`), never a kind's name: the flight kind here is named
// "Kind 3", and the non-flight kinds include one NAMED "Flights" with no
// booking type. From is `fromOf(event.details)`, To is `event.location`.
// SETTLED: the strings are Block 1's and Block 2's tables, read out
// (kind-templates.md and voice.md verbatim). MECHANICAL: the name by
// equality; the visible text as the chip's WHOLE textContent with toBe; the
// time line found by `data-route`, the needle Block 2 adds. The "no route"
// assertions (AC-4, AC-5) pass on arrival in RED - nothing draws a route yet -
// and are earned by DV-2 and DV-3 in GATES.
describe("CAL-140 a flight's chip shows and says its route (AC-3, AC-4, AC-5)", () => {
  const FLIGHT_KIND: Kind = {
    ...GYM,
    id: "00000000-0000-4000-8000-000000000003",
    name: "Kind 3",
    template: "flight",
  };
  const FLIGHT: ChipKind = { status: "live", kind: FLIGHT_KIND, initial: "K3" };

  const flight = (
    from: string | null,
    to: string | null,
    extra: Partial<Event> = {},
  ): Event =>
    ev({
      title: "Flight to New York",
      kindId: FLIGHT_KIND.id,
      startsAt: new Date(2026, 9, 14, 10, 5),
      endsAt: new Date(2026, 9, 14, 15, 40),
      location: to,
      details: from === null ? null : { from },
      ...extra,
    });

  const SFO_JFK = flight("San Francisco (SFO)", "JFK");
  const NAME = "Flight to New York, Kind 3, from SFO to JFK, 10:05 to 15:40";

  const routes = (chip: HTMLElement) =>
    chip.querySelectorAll<HTMLElement>("[data-route]");

  describe("chipRoute(event, kind): a flight's route, else null (Block 2)", () => {
    it("a flight from 'San Francisco (SFO)' to 'JFK' has { text: 'SFO → JFK', spoken: 'from SFO to JFK' }", () => {
      expect(chipRoute(SFO_JFK, FLIGHT)).toStrictEqual({
        text: "SFO → JFK",
        spoken: "from SFO to JFK",
      });
    });

    it("reads From out of details and To out of location: only From is 'From SFO', only To is 'To JFK', neither is null", () => {
      expect(
        chipRoute(flight("San Francisco (SFO)", null), FLIGHT),
      ).toStrictEqual({ text: "From SFO", spoken: "from SFO" });
      expect(chipRoute(flight(null, "JFK"), FLIGHT)).toStrictEqual({
        text: "To JFK",
        spoken: "to JFK",
      });
      expect(chipRoute(flight(null, null), FLIGHT)).toBeNull();
    });

    it("a details.from that is not a string is no From: the route is 'To JFK'", () => {
      const odd = flight(null, "JFK", { details: { from: 42 } });
      expect(chipRoute(odd, FLIGHT)).toStrictEqual({
        text: "To JFK",
        spoken: "to JFK",
      });
    });
  });

  describe("the accessible name says the route after the kind, in words (AC-3, Block 2's table)", () => {
    it.each([
      ["both places", SFO_JFK, NAME],
      [
        "only From",
        flight("San Francisco (SFO)", null),
        "Flight to New York, Kind 3, from SFO, 10:05 to 15:40",
      ],
      [
        "only To",
        flight(null, "JFK"),
        "Flight to New York, Kind 3, to JFK, 10:05 to 15:40",
      ],
      [
        "neither: today's name",
        flight(null, null),
        "Flight to New York, Kind 3, 10:05 to 15:40",
      ],
      [
        "an all-day flight",
        flight("San Francisco (SFO)", "JFK", {
          allDay: true,
          startsAt: new Date(2026, 9, 14),
          endsAt: new Date(2026, 9, 15),
        }),
        "Flight to New York, Kind 3, from SFO to JFK, all day",
      ],
    ])("%s: chipName is the whole name", (_c, event, name) => {
      expect(chipName(event, FLIGHT)).toBe(name);
    });

    it("every later part stays where it is: the route, then the time, the repeat, the reminder and the sync marker", () => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const event = flight("San Francisco (SFO)", "JFK", {
        recurrence: { freq: "weekly", until: null, tz },
        occurrenceDate: "2026-10-14",
        sync: "failed",
      });
      expect(chipName(event, FLIGHT, 30)).toBe(
        "Flight to New York, Kind 3, from SFO to JFK, 10:05 to 15:40, repeats every Wednesday, reminder 30 minutes before, not synced",
      );
    });

    it("never carries the arrow: a screen reader is given 'from SFO to JFK', not 'SFO → JFK'", () => {
      const name = chipName(SFO_JFK, FLIGHT);
      expect(name).toBe(NAME);
      expect(name).not.toContain("→");
    });

    it.each([
      ["the month chip", undefined, undefined],
      ["a 72px block", "block", 72],
      ["a 39px block (no time line)", "block", 39],
    ] as const)(
      "%s's button is named with the route",
      (_c, variant, height) => {
        media = installMatchMedia({ colorScheme: "light", width: 1280 });
        render(
          <MemoryRouter>
            <EventChip
              event={SFO_JFK}
              kind={FLIGHT}
              variant={variant}
              height={height}
            />
          </MemoryRouter>,
        );
        expect(screen.getByRole("button")).toHaveAccessibleName(NAME);
      },
    );
  });

  describe("the week and day block shows the route on its time line, after the times (AC-3, Block 2)", () => {
    it.each([
      ["72px", 72],
      ["40px (2 x MIN_BLOCK_HEIGHT)", 40],
    ])(
      'at %s the time line is one aria-hidden span[data-route="true"] reading "10:05 – 15:40 · SFO → JFK", after the title',
      (_c, height) => {
        const chip = renderBlock(SFO_JFK, FLIGHT, height);
        const lines = routes(chip);
        expect(lines).toHaveLength(1);
        const line = lines[0] as HTMLElement;
        expect(line.tagName).toBe("SPAN");
        expect(line).toHaveAttribute("data-route", "true");
        expect(line).toHaveAttribute("aria-hidden", "true");
        expect(line).not.toHaveAttribute("data-zone-time");
        expect(line.textContent).toBe("10:05 – 15:40 · SFO → JFK");
        const title = within(chip).getByText("Flight to New York");
        expect(
          title.compareDocumentPosition(line) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(chip.textContent).toBe(
          "K3Flight to New York10:05 – 15:40 · SFO → JFK",
        );
      },
    );

    it.each([
      [
        "only From",
        "10:05 – 15:40 · From SFO",
        flight("San Francisco (SFO)", null),
      ],
      ["only To", "10:05 – 15:40 · To JFK", flight(null, "JFK")],
      [
        "a long To, cut at 16",
        "10:05 – 15:40 · Heathrow → Paris Charles de…",
        flight("Heathrow, London", "Paris Charles de Gaulle Airport"),
      ],
    ])("%s: the time line reads %j", (_c, text, event) => {
      const chip = renderBlock(event, FLIGHT, 72);
      const lines = routes(chip);
      expect(lines).toHaveLength(1);
      expect((lines[0] as HTMLElement).textContent).toBe(text);
    });

    it("a flight with neither place has today's time line: '10:05 – 15:40', no data-route", () => {
      const chip = renderBlock(flight(null, null), FLIGHT, 72);
      expect(routes(chip)).toHaveLength(0);
      within(chip).getByText("10:05 – 15:40");
      expect(chip.textContent).toBe("K3Flight to New York10:05 – 15:40");
    });

    it("under 40px (39px) there is no time line and so no visible route: the title only, while the name still says it", () => {
      const chip = renderBlock(SFO_JFK, FLIGHT, 39);
      expect(routes(chip)).toHaveLength(0);
      expect(chip.textContent).toBe("K3Flight to New York");
      expect(chip).toHaveAccessibleName(NAME);
    });
  });

  describe("the month chip shows the title and no route (AC-4, Block 2)", () => {
    it("a timed flight's month chip reads '10:05 Flight to New York', nothing more, and carries no data-route", () => {
      const chip = renderChip(SFO_JFK, FLIGHT);
      hiddenText(chip, "10:05 Flight to New York");
      expect(chip.textContent).toBe("K310:05 Flight to New York");
      expect(routes(chip)).toHaveLength(0);
      expect(chip).toHaveAccessibleName(NAME);
    });

    it("an all-day flight's month chip reads the title alone and carries no data-route; its name still says the route", () => {
      const chip = renderChip(
        flight("San Francisco (SFO)", "JFK", {
          allDay: true,
          startsAt: new Date(2026, 9, 14),
          endsAt: new Date(2026, 9, 15),
        }),
        FLIGHT,
      );
      expect(chip.textContent).toBe("K3Flight to New York");
      expect(routes(chip)).toHaveLength(0);
      expect(chip).toHaveAccessibleName(
        "Flight to New York, Kind 3, from SFO to JFK, all day",
      );
    });
  });

  // AC-5: a non-flight kind that holds a From renders exactly as the same
  // event with no From - compared whole (name, and the button's outerHTML on
  // each surface) and pinned absolutely (today's name, no data-route).
  describe("a non-flight kind that holds a From is as the same event with no From (AC-5, Block 0)", () => {
    const NON_FLIGHT: [string, ChipKind, string][] = [
      [
        "a kind NAMED 'Flights' with template null",
        {
          status: "live",
          kind: { ...GYM, name: "Flights", template: null },
          initial: "Fl",
        },
        "Flight to New York, Flights, 10:05 to 15:40",
      ],
      [
        "a kind NAMED 'Flights' with no template key",
        {
          status: "live",
          kind: { ...GYM, name: "Flights" },
          initial: "Fl",
        },
        "Flight to New York, Flights, 10:05 to 15:40",
      ],
      [
        "a hotel kind",
        {
          status: "live",
          kind: { ...GYM, name: "Kind 4", template: "hotel" },
          initial: "K4",
        },
        "Flight to New York, Kind 4, 10:05 to 15:40",
      ],
      [
        "a kind whose template is 'Flight' (not a booking type the registry knows)",
        {
          status: "live",
          kind: { ...GYM, name: "Kind 5", template: "Flight" },
          initial: "K5",
        },
        "Flight to New York, Kind 5, 10:05 to 15:40",
      ],
      [
        "a removed kind (PO decision 4)",
        REMOVED,
        "Flight to New York, 10:05 to 15:40, kind removed",
      ],
    ];

    const holding = flight("San Francisco (SFO)", "JFK");
    const without = flight(null, "JFK");

    it.each(NON_FLIGHT)("%s: chipRoute is null", (_c, kind) => {
      expect(chipRoute(holding, kind)).toBeNull();
    });

    it.each(NON_FLIGHT)(
      "%s: the name is today's, without the route, and the same as with no From",
      (_c, kind, name) => {
        expect(chipName(holding, kind)).toBe(name);
        expect(chipName(holding, kind)).toBe(chipName(without, kind));
      },
    );

    it.each(NON_FLIGHT)(
      "%s: the month chip, a 72px block and a 39px block are each the same markup as with no From, and none carries data-route",
      (_c, kind, name) => {
        const surfaces = [
          { variant: undefined, height: undefined },
          { variant: "block", height: 72 },
          { variant: "block", height: 39 },
        ] as const;
        for (const s of surfaces) {
          const html = (event: Event) => {
            media?.restore();
            media = installMatchMedia({ colorScheme: "light", width: 1280 });
            const { container, unmount } = render(
              <MemoryRouter>
                <EventChip
                  event={event}
                  kind={kind}
                  variant={s.variant}
                  height={s.height}
                />
              </MemoryRouter>,
            );
            const chip = within(container).getByRole("button");
            expect(
              chip,
              `${s.variant ?? "chip"} ${s.height}`,
            ).toHaveAccessibleName(name);
            expect(
              routes(chip),
              `${s.variant ?? "chip"} ${s.height}`,
            ).toHaveLength(0);
            const out = chip.outerHTML;
            unmount();
            return out;
          };
          expect(html(holding), `${s.variant ?? "chip"} ${s.height}`).toBe(
            html(without),
          );
        }
      },
    );

    it("the 72px block of the kind named 'Flights' reads today's time line, '10:05 – 15:40', whole", () => {
      const named = NON_FLIGHT[0]?.[1] as ChipKind;
      const chip = renderBlock(holding, named, 72);
      expect(chip.textContent).toBe("FlFlight to New York10:05 – 15:40");
    });
  });
});
