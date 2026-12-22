import type { Locator, Page } from "@playwright/test";
import { format } from "date-fns";
import { expect, type SeededKind, seed, test } from "./fixtures/session.ts";

// CAL-031 AC-4 (responsive layout: 375x812 and 1280x800) and AC-6 (reduced
// motion and focus return) - the browser-only checks jsdom cannot see
// (accessibility.md, "What tests assert", Integration). The numbers are
// settled ones (layout.md, components.md "Event sheet", tokens.md Motion),
// read out rather than calibrated.

const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
/** layout.md: everything tappable, bottom-nav tabs included. */
const TOUCH = 44;
/** components.md, "Event sheet": the docked desktop panel. */
const PANEL = 400;
/** The bottom sheet is 92 vh tall: 0.92 x 812. */
const SHEET_HEIGHT = 0.92 * PHONE.height;
/** tokens.md Motion: --duration-slow, the sheet's slide. */
const SLOW = "0.28s";

const today = new Date();
const thisMonth = format(today, "yyyy-MM");
const at = (hour: number) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour);

const LUNCH = /^Lunch, Restaurant reservations/;

test.beforeAll(async () => {
  await seed.clear();
  const kinds: SeededKind[] = await seed.kinds();
  const restaurant = kinds.find((k) => k.name === "Restaurant reservations");
  if (restaurant === undefined) throw new Error("no Restaurant reservations");
  // One timed event today: a chip in the month cell on the desktop, and a
  // row in the phone's day list for today (the selected day).
  await seed.event({
    title: "Lunch",
    kind_id: restaurant.id,
    starts_at: at(12).toISOString(),
    ends_at: at(13).toISOString(),
  });
});

/** The scrollable width of the page, against the viewport's. */
const scrollWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);

/** The chip that opens Lunch: the month cell's on the desktop, the day list's on the phone. */
function lunchChip(page: Page) {
  return page.getByRole("button", { name: LUNCH });
}

async function openLunch(page: Page) {
  await page.goto(`/month/${thisMonth}`);
  const chip = lunchChip(page);
  await chip.click();
  const sheet = page.getByRole("dialog", { name: "Edit event: Lunch" });
  await expect(sheet).toBeVisible();
  return { chip, sheet };
}

test.describe("at 375x812", () => {
  test.use({ viewport: PHONE });

  test("the month has no horizontal scroll and every bottom-nav tab is at least 44x44 (AC-4)", async ({
    page,
    owner: _owner,
  }) => {
    await page.goto(`/month/${thisMonth}`);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(lunchChip(page)).toBeVisible();
    expect(await scrollWidth(page), "document scrollWidth").toBeLessThanOrEqual(
      PHONE.width,
    );

    const nav = page.getByRole("navigation", { name: "Bottom navigation" });
    await expect(nav).toBeVisible();
    const tabs = nav.locator(":scope > a, :scope > button");
    await expect(tabs).toHaveCount(5);
    const small: string[] = [];
    for (const tab of await tabs.all()) {
      const box = await tab.boundingBox();
      const name = (await tab.textContent()) ?? "?";
      if (box === null || box.width < TOUCH || box.height < TOUCH) {
        small.push(`${name}: ${box?.width}x${box?.height}`);
      }
    }
    expect(small, "bottom-nav tabs under 44x44").toEqual([]);
  });

  test("the sheet opens as a bottom sheet: full width, flush with the bottom, 92% of the height, and no horizontal scroll (AC-4)", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    const box = await sheet.boundingBox();
    expect(box, "the sheet's box").not.toBeNull();
    if (box === null) return;
    expect(box.width, "sheet width").toBeCloseTo(PHONE.width, 1);
    expect(box.x, "sheet left edge").toBeCloseTo(0, 1);
    expect(box.y + box.height, "sheet bottom edge").toBeCloseTo(
      PHONE.height,
      1,
    );
    expect(
      Math.abs(box.height - SHEET_HEIGHT),
      `sheet height ${box.height} against 0.92 x 812 = ${SHEET_HEIGHT}`,
    ).toBeLessThanOrEqual(1);
    expect(
      await scrollWidth(page),
      "scrollWidth with the sheet open",
    ).toBeLessThanOrEqual(PHONE.width);
  });

  test("CAL-115 AC-1: Starts and Ends each have their own row, date and time 3:2, and nothing scrolls sideways", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    await settledBox(sheet, "the sheet");
    await expectDateTimeRows(page, sheet, PHONE, ROW_PHONE);
  });
});

test.describe("at 1280x800", () => {
  test.use({ viewport: DESKTOP });

  test("the bottom nav is hidden, and the sheet docks 400px wide at the right edge while the grid shrinks (AC-4)", async ({
    page,
    owner: _owner,
  }) => {
    await page.goto(`/month/${thisMonth}`);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(
      page.getByRole("navigation", {
        name: "Bottom navigation",
        includeHidden: true,
      }),
    ).toBeHidden();

    const { sheet } = await openLunch(page);
    const box = await sheet.boundingBox();
    expect(box, "the sheet's box").not.toBeNull();
    if (box === null) return;
    expect(box.width, "docked sheet width").toBeCloseTo(PANEL, 1);
    expect(box.x + box.width, "docked sheet right edge").toBeCloseTo(
      DESKTOP.width,
      1,
    );
    const grid = await page.getByRole("grid").boundingBox();
    expect(grid, "the month grid's box").not.toBeNull();
    expect(
      grid?.width ?? Number.POSITIVE_INFINITY,
      "the month grid's width beside the docked sheet",
    ).toBeLessThanOrEqual(DESKTOP.width - PANEL);
  });

  test("opening a chip and pressing Escape leaves focus on that chip (AC-6)", async ({
    page,
    owner: _owner,
  }) => {
    const { chip, sheet } = await openLunch(page);
    await expect(
      sheet.getByRole("button", { name: "Close" }),
      "edit mode opens with focus on Close",
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(
      chip,
      "focus returns to the chip that opened the sheet",
    ).toBeFocused();
  });

  test("with the sheet open and nothing scrolled, the docked sheet lies between the top bar and the bottom of the viewport (CAL-059 AC-1)", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    const box = await settledBox(sheet, "the sheet");
    expect(await scrollTop(page), "document scroll offset").toBe(0);
    expect.soft(box.y, "sheet top edge").toBeGreaterThanOrEqual(TOPBAR);
    expect
      .soft(
        box.y + box.height,
        `sheet bottom edge (y ${box.y}, height ${box.height})`,
      )
      .toBeLessThanOrEqual(DESKTOP.height);
  });

  test("with the sheet open and nothing scrolled, the whole Save button is inside the viewport (CAL-059 AC-2)", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    await settledBox(sheet, "the sheet");
    expect(await scrollTop(page), "document scroll offset").toBe(0);
    // boundingBox() does not scroll the button into view first.
    const save = await settledBox(
      sheet.getByRole("button", { name: "Save" }),
      "the Save button",
    );
    expect.soft(save.y, "Save top edge").toBeGreaterThanOrEqual(0);
    expect
      .soft(
        save.y + save.height,
        `Save bottom edge (y ${save.y}, height ${save.height})`,
      )
      .toBeLessThanOrEqual(DESKTOP.height);
    expect.soft(save.x, "Save left edge").toBeGreaterThanOrEqual(0);
    expect
      .soft(save.x + save.width, "Save right edge")
      .toBeLessThanOrEqual(DESKTOP.width);
  });

  test("opening the docked sheet adds no vertical scroll to the document (CAL-059 AC-3)", async ({
    page,
    owner: _owner,
  }) => {
    await page.goto(`/month/${thisMonth}`);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(lunchChip(page)).toBeVisible();
    const closed = await scrollHeight(page);

    await lunchChip(page).click();
    const sheet = page.getByRole("dialog", { name: "Edit event: Lunch" });
    await expect(sheet).toBeVisible();
    await settledBox(sheet, "the sheet");
    const open = await scrollHeight(page);

    expect(
      open,
      `document scrollHeight with the sheet open (closed: ${closed})`,
    ).toBeLessThanOrEqual(closed);
  });

  test("scrolled to the bottom with the sheet open, the sheet stays below the top bar and the Account button is not covered (CAL-059 AC-4)", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    await settledBox(sheet, "the sheet");
    const topbar = page.getByRole("banner");
    await expect(topbar, "exactly one banner: the top bar").toHaveCount(1);

    // As far down as the document allows; on a document that does not
    // scroll this is a no-op, and the assertions still have to hold.
    const scrolled = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return window.scrollY;
    });
    const maxScroll = await page.evaluate(
      () =>
        document.documentElement.scrollHeight -
        document.documentElement.clientHeight,
    );
    expect(scrolled, "window.scrollY after scrolling to the bottom").toBe(
      Math.max(0, maxScroll),
    );

    const bar = await settledBox(topbar, "the top bar");
    const box = await settledBox(sheet, "the sheet");
    expect.soft(bar.y, `top bar top edge after a ${scrolled}px scroll`).toBe(0);
    expect
      .soft(
        box.y,
        `sheet top edge after a ${scrolled}px scroll (top bar bottom edge ${bar.y + bar.height})`,
      )
      .toBeGreaterThanOrEqual(bar.y + bar.height);
    expect.soft(bar.y + bar.height, "top bar bottom edge").toBe(TOPBAR);

    const account = page.getByRole("button", { name: "Account" });
    const acc = await settledBox(account, "the Account button");
    const cx = acc.x + acc.width / 2;
    const cy = acc.y + acc.height / 2;
    const hit = await page.evaluate(
      ([x, y]) => {
        const el = document.elementFromPoint(x, y);
        const button = document.querySelector('button[aria-label="Account"]');
        if (el === null) return "nothing";
        if (button?.contains(el)) return "Account";
        const dialog = el.closest('[role="dialog"]');
        return dialog === null
          ? `${el.tagName.toLowerCase()}.${el.className}`
          : `${el.tagName.toLowerCase()} inside the sheet ([role=dialog])`;
      },
      [cx, cy] as const,
    );
    expect(
      hit,
      `the element at the Account button's centre (${cx}, ${cy}) after a ${scrolled}px scroll`,
    ).toBe("Account");
  });

  test("CAL-115 AC-1: Starts and Ends each have their own row in the docked panel, date and time 3:2, and nothing scrolls sideways; all day, each date fills its row (AC-5)", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    await settledBox(sheet, "the sheet");
    await expectDateTimeRows(page, sheet, DESKTOP, ROW_DESKTOP);

    // AC-5 in the browser (Contract Block 4): all day on, each date control
    // takes its whole row, and Ends is still below Starts.
    await sheet.getByRole("switch", { name: "All day" }).click();
    await expect(sheet.getByLabel("Start time", { exact: true })).toHaveCount(
      0,
    );
    await expect(sheet.getByLabel("End time", { exact: true })).toHaveCount(0);
    for (const which of ["Start", "End"] as const) {
      const date = sheet.getByLabel(`${which} date`, { exact: true });
      const d = await settledBox(date, `${which} date (all day)`);
      const row = await settledBox(
        date.locator("xpath=.."),
        `${which} date's row (all day)`,
      );
      expect
        .soft(
          Math.abs(d.width - row.width),
          `AC-5: all day, ${which} date width ${d.width} against its row's ${row.width}`,
        )
        .toBeLessThanOrEqual(1);
    }
    const s = await settledBox(
      sheet.getByLabel("Start date", { exact: true }),
      "Start date (all day)",
    );
    const e = await settledBox(
      sheet.getByLabel("End date", { exact: true }),
      "End date (all day)",
    );
    expect
      .soft(
        e.y,
        `AC-5: all day, End date top ${e.y} against Start date bottom ${s.y + s.height}`,
      )
      .toBeGreaterThanOrEqual(s.y + s.height);
  });

  test("CAL-115 AC-3: Tab from the open kind list closes it, keeps the kind, and focuses All day", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    await settledBox(sheet, "the sheet");
    await openKindListOffTheChosenKind(page, sheet);
    await page.keyboard.press("Tab");
    await expect(
      sheet.getByRole("listbox", { name: "Kind" }),
      "the kind list has closed",
    ).toHaveCount(0);
    await expect(
      sheet.getByRole("button", { name: "Kind, Restaurant reservations" }),
      "the kind is unchanged",
    ).toBeVisible();
    await expect(
      sheet.getByRole("switch", { name: "All day" }),
      "Tab lands on the All day switch",
    ).toBeFocused();
  });

  test("CAL-115 AC-3: Shift+Tab from the open kind list closes it, keeps the kind, and focuses the Kind trigger", async ({
    page,
    owner: _owner,
  }) => {
    const { sheet } = await openLunch(page);
    await settledBox(sheet, "the sheet");
    await openKindListOffTheChosenKind(page, sheet);
    await page.keyboard.press("Shift+Tab");
    await expect(
      sheet.getByRole("listbox", { name: "Kind" }),
      "the kind list has closed",
    ).toHaveCount(0);
    const trigger = sheet.getByRole("button", {
      name: "Kind, Restaurant reservations",
    });
    await expect(trigger, "the kind is unchanged").toBeVisible();
    await expect(trigger, "Shift+Tab lands on the Kind trigger").toBeFocused();
  });

  // CAL-168 Contract, Block 3: the browser zone is pinned to UTC for this walk
  // alone. The seeded Lunch carries no zone, so the 0006 trigger stores
  // America/Chicago for it, and the Time zone group is expanded on mount only
  // when the event's zone is not the device's. Any zone but America/Chicago
  // would do; UTC is the one the bug was reproduced under. Lunch at noon in the
  // runner's zone is the same calendar day in UTC for any runner offset from
  // UTC-11 to UTC+11, so it is still a chip in this month's grid.
  test.describe("in a browser zone that is not the event's", () => {
    test.use({ timezoneId: "UTC" });

    test("CAL-115 AC-4, CAL-168 AC-1: Tab from Title to Notes visits every control once, in the v2 order, and never lands on <body>", async ({
      page,
      owner: _owner,
    }) => {
      const { sheet } = await openLunch(page);
      await settledBox(sheet, "the sheet");
      await sheet.getByRole("textbox", { name: "Title" }).focus();
      const record: string[] = [await focusedControl(page)];
      /** aria-expanded of the Start time zone field each time it had focus. */
      const startZoneExpanded: (string | null)[] = [];
      for (
        let presses = 0;
        presses < MAX_TABS && record[record.length - 1] !== "Notes";
        presses += 1
      ) {
        await page.keyboard.press("Tab");
        const name = await focusedControl(page);
        record.push(name);
        if (name === "Start time zone") {
          startZoneExpanded.push(
            await sheet
              .getByRole("combobox", { name: "Start time zone" })
              .getAttribute("aria-expanded"),
          );
        }
      }
      const raw = `the raw record: ${record.join(" | ")}`;
      // The walk went through an open list: the precondition the bug needs.
      expect
        .soft(
          startZoneExpanded,
          `Start time zone's list opened on focus; ${raw}`,
        )
        .toEqual(["true"]);
      // CAL-168 AC-1: focus is on <body> at no point in the walk.
      expect
        .soft(
          record.filter((name) => name.startsWith("<body>")),
          `focus fell to <body>; ${raw}`,
        )
        .toEqual([]);
      // Consecutive repeats collapsed: a native date or time input takes one
      // Tab per segment while it stays the active element (Contract Block 5).
      // The order is CAL-168 Contract Block 3's, read out of components.md
      // "Tab order", not derived from the browser. The Time zone button is
      // aria-disabled (collapse is refused) and still takes focus; End time
      // zone is absent because the two zones are equal.
      const visited = record.filter(
        (name, i) => i === 0 || name !== record[i - 1],
      );
      expect(visited, raw).toEqual([
        "Title",
        "Kind",
        "All day",
        "Start date",
        "Start time",
        "End date",
        "End time",
        "<button> Time zone",
        "Start time zone",
        "Same time zone for start and end",
        "Repeat",
        "Reminder",
        "Location",
        "Notes",
      ]);
    });
  });
});

/** components.md, "App shell and top bar": --size-topbar. */
const TOPBAR = 56;

const scrollTop = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollTop);

const scrollHeight = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollHeight);

/**
 * The element's box once any CSS transition on it (the sheet's 0.28s slide)
 * has finished, so a mid-animation position neither fails nor passes a test.
 */
async function settledBox(locator: Locator, what: string) {
  await locator.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const box = await locator.boundingBox();
  expect(box, `${what}'s box`).not.toBeNull();
  if (box === null) throw new Error(`${what} has no box`);
  return box;
}

/** The open sheet's computed transition-duration. */
const transitionOf = (page: Page) =>
  page
    .locator("[data-sheet]")
    .evaluate((el) => getComputedStyle(el).transitionDuration);

test.describe("with reduced motion", () => {
  test.use({ viewport: DESKTOP, reducedMotion: "reduce" });

  test("the sheet opens with a transition-duration of 0s (AC-6)", async ({
    page,
    owner: _owner,
  }) => {
    await openLunch(page);
    expect(await transitionOf(page)).toBe("0s");
  });
});

test.describe("without reduced motion", () => {
  test.use({ viewport: DESKTOP, reducedMotion: "no-preference" });

  test("control: the sheet's transition-duration is --duration-slow, 0.28s, so the reduced-motion 0s is the media query's doing (AC-6)", async ({
    page,
    owner: _owner,
  }) => {
    await openLunch(page);
    expect(await transitionOf(page)).toBe(SLOW);
  });
});

// CAL-115 (start and end on their own rows; components.md "Event form (v2)",
// layout.md "Form widths that tests can pin"). Every number below is SETTLED
// (Contract Block 4): read out of the design, not calibrated against a run.

/**
 * The date/time row inside the 400px docked panel. layout.md gives 368
 * (400 - 2 x 16); measured in RED (2026-12-03, Chromium 1280x800) it is 367:
 * from 1024px the docked sheet carries a 1px border-left
 * (EventSheet.module.css), so the scrolling body is 399 wide. No scrollbar
 * takes width - the body overflows vertically and its offsetWidth equals its
 * clientWidth (headless Chromium hides scrollbars). Contract Block 4, line 6,
 * as amended by RED.
 */
const ROW_DESKTOP = 367;
/** layout.md: the date/time row at 375 (375 - 2 x 16). */
const ROW_PHONE = 343;
/** --space-2, the gap between a date and its time. */
const GAP = 8;
/** components.md "Event form (v2)" item 4: date : time is 3 : 2. */
const RATIO = 1.5;
/** Block 4: v1's 1:1 pair measures 1.0, a miss of 25 times this. */
const RATIO_TOLERANCE = 0.02;
/** Block 5: AC-4's walk from Title to Notes gives up after this many Tabs. */
const MAX_TABS = 60;

/**
 * Contract Block 4, assertions 1 to 7, on the open sheet of the timed Lunch.
 * Soft, so one run reports every miss with the numbers it measured.
 */
async function expectDateTimeRows(
  page: Page,
  sheet: Locator,
  viewport: { width: number; height: number },
  rowWidth: number,
) {
  const vw = `at ${viewport.width}`;
  const box = (label: string) =>
    settledBox(sheet.getByLabel(label, { exact: true }), label);
  const startDate = await box("Start date");
  const startTime = await box("Start time");
  const endDate = await box("End date");
  const endTime = await box("End time");

  // 1. Separate rows.
  expect
    .soft(
      endDate.y,
      `1 ${vw}: End date top ${endDate.y} against Start date bottom ${startDate.y + startDate.height}`,
    )
    .toBeGreaterThanOrEqual(startDate.y + startDate.height);

  for (const [which, date, time] of [
    ["Start", startDate, startTime],
    ["End", endDate, endTime],
  ] as const) {
    // 2. Date and time share one row.
    expect
      .soft(
        Math.abs(time.y - date.y),
        `2 ${vw}: ${which} time y ${time.y} against ${which} date y ${date.y}`,
      )
      .toBeLessThanOrEqual(1);
    expect
      .soft(
        time.x,
        `2 ${vw}: ${which} time x right of ${which} date x ${date.x}`,
      )
      .toBeGreaterThan(date.x);
    // 4. 3:2.
    const ratio = date.width / time.width;
    expect
      .soft(
        Math.abs(ratio - RATIO),
        `4 ${vw}: ${which} date/time width ${date.width}/${time.width} = ${ratio.toFixed(3)}, want ${RATIO} within ${RATIO_TOLERANCE}`,
      )
      .toBeLessThanOrEqual(RATIO_TOLERANCE);
    // 5. The gap.
    const gap = time.x - (date.x + date.width);
    expect
      .soft(
        Math.abs(gap - GAP),
        `5 ${vw}: ${which} gap ${gap}, want ${GAP} within 1`,
      )
      .toBeLessThanOrEqual(1);
    // 6. The row's width.
    const row = await settledBox(
      sheet.getByLabel(`${which} date`, { exact: true }).locator("xpath=.."),
      `${which} date's row`,
    );
    const filled = date.width + GAP + time.width;
    expect
      .soft(
        Math.abs(filled - row.width),
        `6 ${vw}: ${which} date + ${GAP} + time = ${filled} against the row's ${row.width}`,
      )
      .toBeLessThanOrEqual(1);
    expect
      .soft(
        Math.abs(row.width - rowWidth),
        `6 ${vw}: ${which} row width ${row.width}, want ${rowWidth} within 1`,
      )
      .toBeLessThanOrEqual(1);
  }

  // 3. Aligned.
  expect
    .soft(
      Math.abs(startDate.x - endDate.x),
      `3 ${vw}: Start date x ${startDate.x} against End date x ${endDate.x}`,
    )
    .toBeLessThanOrEqual(1);
  expect
    .soft(
      Math.abs(startDate.width - endDate.width),
      `3 ${vw}: Start date width ${startDate.width} against End date width ${endDate.width}`,
    )
    .toBeLessThanOrEqual(1);

  // 7. Nothing scrolls sideways: not the page, and not any box between the
  // Title input and the dialog (the sheet's .body scrolls, overflow-y: auto).
  expect
    .soft(await scrollWidth(page), `7 ${vw}: document scrollWidth`)
    .toBeLessThanOrEqual(viewport.width);
  const wide = await sheet
    .getByRole("textbox", { name: "Title" })
    .evaluate((input) => {
      const found: string[] = [];
      const dialog = input.closest('[role="dialog"]');
      for (
        let el: HTMLElement | null = input.parentElement;
        el !== null;
        el = el.parentElement
      ) {
        if (el.scrollWidth > el.clientWidth) {
          found.push(
            `<${el.tagName.toLowerCase()} class="${el.className}"> ${el.scrollWidth} > ${el.clientWidth}`,
          );
        }
        if (el === dialog) break;
      }
      return found;
    });
  expect.soft(wide, `7 ${vw}: boxes that scroll sideways`).toEqual([]);
}

/**
 * Opens the kind list from its trigger and moves the active option once, so
 * that it is NOT the chosen kind: a Tab that chose the active option would
 * then change the kind, and the test would see it.
 */
async function openKindListOffTheChosenKind(page: Page, sheet: Locator) {
  await sheet
    .getByRole("button", { name: "Kind, Restaurant reservations" })
    .click();
  const list = sheet.getByRole("listbox", { name: "Kind" });
  await expect(list, "the open kind list has focus").toBeFocused();
  const options = list.getByRole("option");
  const count = await options.count();
  const chosen = await options.evaluateAll((els) =>
    els.findIndex((el) => el.getAttribute("aria-selected") === "true"),
  );
  expect(chosen, "the chosen kind is in the list").toBeGreaterThanOrEqual(0);
  expect(count, "more than one kind to move between").toBeGreaterThan(1);
  await page.keyboard.press(chosen < count - 1 ? "ArrowDown" : "ArrowUp");
  const active = list.locator('[role="option"][data-active="true"]');
  await expect(active, "one active option").toHaveCount(1);
  await expect(
    active,
    "the active option is not the chosen kind",
  ).toHaveAttribute("aria-selected", "false");
}

/** The focused control, by the name AC-2 gives it. */
function focusedControl(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement)) return "nothing";
    const aria = el.getAttribute("aria-label");
    if (aria !== null) return aria.startsWith("Kind,") ? "Kind" : aria;
    if (el.getAttribute("role") === "switch") {
      return (el.textContent ?? "").trim();
    }
    const label =
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement
        ? el.labels?.[0]?.textContent?.trim()
        : undefined;
    return (
      label ??
      `<${el.tagName.toLowerCase()}> ${(el.textContent ?? "").trim().slice(0, 30)}`
    );
  });
}
