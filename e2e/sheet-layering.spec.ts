import type { Locator, Page } from "@playwright/test";
import { addDays, format, isSameMonth } from "date-fns";
import { expect, type SeededKind, seed, test } from "./fixtures/session.ts";

// CAL-184 AC-1 to AC-3: on a phone the event sheet lies over the bottom bar.
// The question is what is AT a button's position, not where the button is:
// before the fix Save's box was inside the viewport and under the bar. So
// every check here is a hit-test, and AC-3's first case is its control: with
// no sheet open the same instrument names the bar.

const PHONE = { width: 375, height: 812 };
/** Clear of the buttons' 8px corner radius and of sub-pixel edges. */
const INSET = 4;
/** A covered button fails in seconds, not after the 30s test timeout. */
const CLICK = { timeout: 5_000 };

// The seeded day, fixed when the file loads. Each case taps this day's cell
// itself, so a run that crosses midnight still looks at the day it seeded.
const today = new Date();
const thisMonth = format(today, "yyyy-MM");
const at = (hour: number) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour);
/** A day of the same month with no events: tomorrow, or yesterday on the month's last day. */
const emptyDay = isSameMonth(addDays(today, 1), today)
  ? addDays(today, 1)
  : addDays(today, -1);

// Before each case, not once: AC-1 renames Lunch and AC-2 fills the empty day.
test.beforeEach(async () => {
  await seed.clear();
  const kinds: SeededKind[] = await seed.kinds();
  const restaurant = kinds.find((k) => k.name === "Restaurant reservations");
  if (restaurant === undefined) throw new Error("no Restaurant reservations");
  await seed.event({
    title: "Lunch",
    kind_id: restaurant.id,
    starts_at: at(12).toISOString(),
    ends_at: at(13).toISOString(),
    // This machine's zone, so that Lunch's name ends at its times. In another
    // zone (CI runs in UTC) the row would add ", 06:00 Chicago time".
    start_tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
});

const dayList = (page: Page, day: Date) =>
  page.getByRole("region", {
    name: `Events on ${format(day, "EEE d MMM")}`,
    exact: true,
  });

/** The month with the seeded day tapped; Lunch's row, so events and kinds are loaded. */
async function openMonth(page: Page): Promise<Locator> {
  await page.goto(`/month/${thisMonth}`);
  await page
    .locator(`[role="gridcell"][data-day="${format(today, "yyyy-MM-dd")}"]`)
    .click();
  const row = dayList(page, today).getByRole("button", {
    name: /^Lunch, Restaurant reservations/,
  });
  await expect(row, "Lunch's row in the day list").toBeVisible();
  return row;
}

/** The open sheet named `name`, its transitions finished and the document at the top. */
async function settledSheet(page: Page, name: string): Promise<Locator> {
  await expect(
    page.getByRole("dialog", { name, exact: true }),
    `the sheet "${name}"`,
  ).toBeVisible();
  const sheet = page.locator("[data-sheet]");
  await sheet.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  // The click that opened the sheet may have scrolled its target into view.
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(
    await page.evaluate(() => document.documentElement.scrollTop),
    "document scroll offset",
  ).toBe(0);
  return sheet;
}

async function openLunch(page: Page): Promise<Locator> {
  await (await openMonth(page)).click();
  return settledSheet(page, "Edit event: Lunch");
}

async function boxOf(locator: Locator, what: string) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`${what} has no box`);
  return box;
}

type Point = { x: number; y: number };

/**
 * What a finger at `point` would touch, as one word: the button's own name
 * when the element is `button` or inside it, `bottom bar: {tab}`, `sheet`,
 * else the tag and class.
 */
async function hitAt(
  page: Page,
  point: Point,
  button?: { locator: Locator; name: string },
): Promise<string> {
  const target = button ? await button.locator.elementHandle() : null;
  return page.evaluate(
    ({ x, y, target, name }) => {
      const el = document.elementFromPoint(x, y);
      if (el === null) return "nothing";
      if (target?.contains(el)) return name;
      if (el.closest("nav[data-bottomnav]") !== null) {
        const tab = el.closest("a, button");
        return `bottom bar: ${tab?.textContent?.trim() ?? "no tab"}`;
      }
      if (el.closest("[data-sheet]") !== null) return "sheet";
      return `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""}`;
    },
    { ...point, target, name: button?.name ?? "" },
  );
}

/** Save and Cancel: each whole box in the viewport, and each reachable at five points. */
async function expectFooterReachable(page: Page, sheet: Locator) {
  for (const name of ["Save", "Cancel"]) {
    const locator = sheet.getByRole("button", { name, exact: true });
    const { x, y, width, height } = await boxOf(locator, name);
    const right = x + width;
    const bottom = y + height;
    const where = `${name} (x ${x} to ${right}, y ${y} to ${bottom})`;
    expect.soft(x, `${where}: left edge`).toBeGreaterThanOrEqual(0);
    expect.soft(y, `${where}: top edge`).toBeGreaterThanOrEqual(0);
    expect.soft(right, `${where}: right edge`).toBeLessThanOrEqual(PHONE.width);
    expect
      .soft(bottom, `${where}: bottom edge`)
      .toBeLessThanOrEqual(PHONE.height);

    const points: Record<string, Point> = {
      centre: { x: x + width / 2, y: y + height / 2 },
      "top left": { x: x + INSET, y: y + INSET },
      "top right": { x: right - INSET, y: y + INSET },
      "bottom left": { x: x + INSET, y: bottom - INSET },
      "bottom right": { x: right - INSET, y: bottom - INSET },
    };
    for (const [at, point] of Object.entries(points)) {
      // Soft, so one run names every covered point and still tries the click.
      expect
        .soft(
          await hitAt(page, point, { locator, name }),
          `the element at ${where}, ${at} (${point.x}, ${point.y})`,
        )
        .toBe(name);
    }
  }
}

/** The five bottom-bar tabs' names and centres. */
async function tabCentres(page: Page) {
  const tabs = page.locator(
    "nav[data-bottomnav] > a, nav[data-bottomnav] > button",
  );
  await expect(tabs, "bottom-bar tabs").toHaveText([
    "Month",
    "Week",
    "Day",
    "Legend",
    "Capture",
  ]);
  const centres: { name: string; point: Point }[] = [];
  for (const tab of await tabs.all()) {
    const name = ((await tab.textContent()) ?? "").trim();
    const { x, y, width, height } = await boxOf(tab, name);
    centres.push({ name, point: { x: x + width / 2, y: y + height / 2 } });
  }
  return centres;
}

test.describe("at 375x812", () => {
  test.use({ viewport: PHONE });

  test("editing an event, Save and Cancel are not covered, and a click on Save saves the new title (CAL-184 AC-1)", async ({
    page,
    owner: _owner,
  }) => {
    const sheet = await openLunch(page);
    await expectFooterReachable(page, sheet);

    await sheet
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Late lunch");
    await sheet.getByRole("button", { name: "Save", exact: true }).click(CLICK);
    await expect(sheet, "the sheet closes on Save").toHaveCount(0);
    // The exact name: no ", saving" marker, so no write is left in flight to
    // land after the next case has cleared the database.
    await expect(
      dayList(page, today).getByRole("button"),
      "the day list's only row",
    ).toHaveAccessibleName(
      "Late lunch, Restaurant reservations, 12:00 to 13:00",
    );
  });

  test("adding an event from the day list, Save and Cancel are not covered, and a click on Save puts the event on that day (CAL-184 AC-2)", async ({
    page,
    owner: _owner,
  }) => {
    await openMonth(page);
    await page
      .getByRole("gridcell", {
        name: `${format(emptyDay, "EEEE d MMMM")}, no events`,
        exact: true,
      })
      .click();
    const list = dayList(page, emptyDay);
    await list.getByRole("button", { name: "Add", exact: true }).click();
    const sheet = await settledSheet(page, "New event");
    await expectFooterReachable(page, sheet);

    await sheet
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Picnic by the lake");
    await sheet.getByRole("button", { name: "Save", exact: true }).click(CLICK);
    await expect(sheet, "the sheet closes on Save").toHaveCount(0);
    // Whatever kind the sheet offered first; no ", saving" marker, as above.
    await expect(
      list.getByRole("button"),
      "the day list's only row",
    ).toHaveAccessibleName(/^Picnic by the lake, [^,]+, all day$/);
  });

  test("control: with no sheet open, each bottom-bar tab is what is at its own centre (CAL-184 AC-3)", async ({
    page,
    owner: _owner,
  }) => {
    await openMonth(page);
    for (const { name, point } of await tabCentres(page)) {
      expect
        .soft(
          await hitAt(page, point),
          `no sheet: the element at ${name}'s centre (${point.x}, ${point.y})`,
        )
        .toBe(`bottom bar: ${name}`);
    }
  });

  test("with the event sheet open, the sheet is what is at each bottom-bar tab's centre (CAL-184 AC-3)", async ({
    page,
    owner: _owner,
  }) => {
    const row = await openMonth(page);
    const centres = await tabCentres(page);
    await row.click();
    await settledSheet(page, "Edit event: Lunch");
    for (const { name, point } of centres) {
      expect
        .soft(
          await hitAt(page, point),
          `sheet open: the element at ${name}'s centre (${point.x}, ${point.y})`,
        )
        .toBe("sheet");
    }
  });
});
