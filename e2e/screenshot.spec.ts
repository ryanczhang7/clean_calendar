import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { format } from "date-fns";
import {
  captures,
  expect,
  type SeededKind,
  seed,
  solidPng,
  test,
} from "./fixtures/session.ts";

// CAL-152 Contract, Block 8 (AC-2, AC-4, AC-5, AC-6 in a real browser). The
// preview serves public/_headers' policy (CAL-107), and the auto `csp`
// fixture fails any test whose document raised a violation it did not take.
// Seeded with the service key: an image capture job, its object
// `<jobId>.png` in `captures`, the row's image_path, and captured events
// pointing at the job. Read back with the service key. Each test seeds its
// own job and removes the jobs and objects it made.
//
// AC-2's negative control is DV-1 (GATES): with ` blob:` taken out of
// img-src in public/_headers, the AC-2 test MUST fail - on the precondition
// (the served img-src names blob:), on naturalWidth staying 0, and on a
// recorded img-src violation whose blocked URI is "blob". The three are soft
// so that one run shows all of them.

const TAGS = ["wcag2a", "wcag2aa", "wcag21aa"];

const PNG_WIDTH = 48;
const PNG_HEIGHT = 32;
const PNG = solidPng(PNG_WIDTH, PNG_HEIGHT);

const SHOT = {
  view: "View screenshot",
  viewer: "Screenshot",
  alt: "Screenshot this event was captured from",
  removeScreenshot: "Remove screenshot",
  confirmTitle: "Remove the screenshot?",
  confirmOneOther:
    "The event stays. You can't undo this. It is also removed from 1 other event.",
  cancel: "Cancel",
  remove: "Remove",
  offline: "The screenshot needs a connection.",
  loadFailed: "Couldn't load the screenshot. Try again.",
  retry: "Retry",
  toast: "Removed the screenshot",
} as const;

const today = new Date();
const thisMonth = format(today, "yyyy-MM");
const at = (hour: number) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour);
/** The header line for an event created today (createdAt is the insert's now()). */
const LINE = `Captured from a screenshot, ${format(today, "d MMM")}`;

let flights: SeededKind | undefined;
const madeJobs: string[] = [];
const madeObjects: string[] = [];

test.beforeEach(async () => {
  await seed.clear();
  const kinds = await seed.kinds();
  flights = kinds.find((k) => k.name === "Flights");
  if (flights === undefined) throw new Error("no Flights kind");
});

test.afterEach(async () => {
  await seed.clear();
  await captures.removeObjects(madeObjects.splice(0));
  await captures.removeJobs(madeJobs.splice(0));
});

/**
 * An image capture with its screenshot stored, and one captured event per
 * title, at 09:00, 11:00, ... today. `stored: false` leaves the object out
 * while the row still names it (the image missing).
 */
async function seedCapture(
  titles: string[],
  options: { stored?: boolean } = {},
): Promise<{ jobId: string; path: string }> {
  const kind = flights;
  if (kind === undefined) throw new Error("beforeEach seeds the kinds");
  const jobId = await captures.job();
  madeJobs.push(jobId);
  const path = `${jobId}.png`;
  if (options.stored !== false) {
    await captures.putObject(path, PNG);
    madeObjects.push(path);
  }
  await captures.setImagePath(jobId, path);
  for (const [i, title] of titles.entries()) {
    await seed.event({
      title,
      kind_id: kind.id,
      starts_at: at(9 + 2 * i).toISOString(),
      ends_at: at(10 + 2 * i).toISOString(),
      origin: "capture",
      capture_job_id: jobId,
    });
  }
  return { jobId, path };
}

/** Opens `title`'s sheet from the month, once the lookup has offered the button. */
async function openSheet(page: Page, title: string) {
  await page
    .getByRole("button", { name: new RegExp(`^${title}, Flights`) })
    .click();
  const sheet = page.getByRole("dialog", { name: `Edit event: ${title}` });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(LINE, { exact: true })).toBeVisible();
  return sheet;
}

async function openViewer(page: Page, title: string) {
  const sheet = await openSheet(page, title);
  const view = sheet.getByRole("button", { name: SHOT.view });
  await view.click();
  const viewer = page.getByRole("dialog", { name: SHOT.viewer });
  await expect(viewer).toBeVisible();
  return { sheet, view, viewer };
}

/** The image's naturalWidth, 0 until it has decoded (and for a refused image). */
const naturalWidth = (page: Page) =>
  page
    .getByRole("img", { name: SHOT.alt })
    .evaluate((img) => (img as HTMLImageElement).naturalWidth);

/** The served policy's img-src sources, from the document response. */
function imgSrcOf(policy: string | undefined): string[] {
  const directive = (policy ?? "")
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find(([name]) => name?.toLowerCase() === "img-src");
  return directive?.slice(1) ?? [];
}

test("the stored screenshot is displayed under the production policy, with no violation reported (AC-2, AC-6 alt)", async ({
  page,
  owner: _owner,
  csp,
}) => {
  await seedCapture(["Flight to Tokyo"]);
  const softly = expect.configure({ soft: true });

  const response = await page.goto(`/month/${thisMonth}`);
  softly(
    imgSrcOf(response?.headers()["content-security-policy"]),
    "precondition: the served policy's img-src names blob: (public/_headers)",
  ).toContain("blob:");

  await openViewer(page, "Flight to Tokyo");
  const img = page.getByRole("img", { name: SHOT.alt });
  await softly(img, "the image is displayed").toBeVisible();
  expect(await img.getAttribute("src")).toMatch(/^blob:/);
  await softly
    .poll(() => naturalWidth(page), {
      message: "the image decoded and is displayed: naturalWidth is the PNG's",
    })
    .toBe(PNG_WIDTH);

  const violations = await csp.take();
  softly(
    violations.filter((v) => v.effectiveDirective === "img-src"),
    "no img-src violation was recorded",
  ).toEqual([]);
  expect(violations, "no violation of any directive").toEqual([]);
});

test("Remove, confirmed, deletes the object and clears image_path; the other event of the capture no longer offers View screenshot; focus goes to the sheet's Close (AC-4)", async ({
  page,
  owner: _owner,
}) => {
  const { jobId, path } = await seedCapture([
    "Flight to Tokyo",
    "Hotel in Tokyo",
  ]);
  await page.goto(`/month/${thisMonth}`);
  const { sheet } = await openViewer(page, "Flight to Tokyo");
  await expect.poll(() => naturalWidth(page)).toBe(PNG_WIDTH);

  await page.getByRole("button", { name: SHOT.removeScreenshot }).click();
  const confirm = page.getByRole("alertdialog", { name: SHOT.confirmTitle });
  await expect(confirm).toBeVisible();
  await expect(
    confirm.getByText(SHOT.confirmOneOther, { exact: true }),
  ).toBeVisible();
  await confirm.getByRole("button", { name: SHOT.remove, exact: true }).click();

  await expect(confirm).toBeHidden();
  await expect(page.getByRole("dialog", { name: SHOT.viewer })).toBeHidden();
  await expect(sheet.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(sheet.getByText(LINE, { exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: SHOT.view })).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: SHOT.toast }),
  ).toBeVisible();

  await expect
    .poll(() => captures.hasObject(path), {
      message: "the object is gone from the bucket",
    })
    .toBe(false);
  expect(await captures.imagePath(jobId), "the job's image_path").toBeNull();

  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  const other = await openSheet(page, "Hotel in Tokyo");
  // Give the sheet's lookup time to answer: the button must stay away.
  await page.waitForTimeout(500);
  await expect(other.getByRole("button", { name: SHOT.view })).toHaveCount(0);
});

test("Remove cancelled, by Cancel or by Escape, changes nothing: object, path, image and button all stay (AC-4)", async ({
  page,
  owner: _owner,
}) => {
  const { jobId, path } = await seedCapture(["Flight to Tokyo"]);
  await page.goto(`/month/${thisMonth}`);
  const { sheet, viewer } = await openViewer(page, "Flight to Tokyo");
  await expect.poll(() => naturalWidth(page)).toBe(PNG_WIDTH);
  const removeScreenshot = page.getByRole("button", {
    name: SHOT.removeScreenshot,
  });
  const confirm = page.getByRole("alertdialog", { name: SHOT.confirmTitle });

  await removeScreenshot.click();
  await confirm.getByRole("button", { name: SHOT.cancel }).click();
  await expect(confirm).toBeHidden();
  await expect(viewer).toBeVisible();
  await expect(removeScreenshot).toBeFocused();

  await removeScreenshot.click();
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(viewer).toBeVisible();
  await expect(page.getByRole("img", { name: SHOT.alt })).toBeVisible();

  expect(
    await captures.hasObject(path),
    "the object is still in the bucket",
  ).toBe(true);
  expect(await captures.imagePath(jobId), "the job's image_path").toBe(path);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(sheet.getByRole("button", { name: SHOT.view })).toBeVisible();
});

test("Escape closes the viewer and focus returns to View screenshot; the sheet stays open (AC-6)", async ({
  page,
  owner: _owner,
}) => {
  await seedCapture(["Flight to Tokyo"]);
  await page.goto(`/month/${thisMonth}`);
  const { sheet, view, viewer } = await openViewer(page, "Flight to Tokyo");
  await expect(
    viewer.getByRole("button", { name: "Close" }),
    "focus starts on the viewer's Close",
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(view).toBeFocused();
});

test("the image missing from the bucket: the viewer shows the alert and Retry, and nothing throws (AC-5)", async ({
  page,
  owner: _owner,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await seedCapture(["Flight to Tokyo"], { stored: false });
  await page.goto(`/month/${thisMonth}`);
  const { viewer } = await openViewer(page, "Flight to Tokyo");
  await expect(viewer.getByRole("alert")).toHaveText(SHOT.loadFailed);
  await expect(viewer.getByRole("button", { name: SHOT.retry })).toBeVisible();
  await expect(page.getByRole("img", { name: SHOT.alt })).toHaveCount(0);
  expect(errors, "uncaught errors on the page").toEqual([]);
});

test("offline after one online open: View screenshot is aria-disabled with its description, and pressing it opens nothing (AC-5)", async ({
  page,
  context,
  owner: _owner,
}) => {
  await seedCapture(["Flight to Tokyo"]);
  await page.goto(`/month/${thisMonth}`);
  const first = await openSheet(page, "Flight to Tokyo");
  await expect(first.getByRole("button", { name: SHOT.view })).toBeVisible();
  await first.getByRole("button", { name: "Close" }).click();
  await expect(first).toBeHidden();

  await context.setOffline(true);
  try {
    const sheet = await openSheet(page, "Flight to Tokyo");
    const view = sheet.getByRole("button", { name: SHOT.view });
    await expect(view).toHaveAttribute("aria-disabled", "true");
    await expect(view).toHaveAccessibleDescription(SHOT.offline);
    await expect(sheet.getByText(SHOT.offline, { exact: true })).toBeVisible();
    // Forced: a plain click() waits for "enabled", which aria-disabled never is,
    // so the press would never be delivered. This one is, and must open nothing.
    await view.click({ force: true });
    await page.waitForTimeout(300);
    await expect(page.getByRole("dialog", { name: SHOT.viewer })).toHaveCount(
      0,
    );
  } finally {
    await context.setOffline(false);
  }
});

/** Zero axe violations, reported as rule id -> nodes, judged at rest (a11y.spec.ts). */
async function expectNoViolations(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished)),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .analyze();
  expect(
    violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => n.target.join(" ")),
    })),
    "axe violations",
  ).toEqual([]);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the viewer showing the image has no axe violations in ${colorScheme}`, async ({
    page,
    owner: _owner,
  }) => {
    await page.emulateMedia({ colorScheme });
    await seedCapture(["Flight to Tokyo"]);
    await page.goto(`/month/${thisMonth}`);
    await openViewer(page, "Flight to Tokyo");
    await expect.poll(() => naturalWidth(page)).toBe(PNG_WIDTH);
    await expectNoViolations(page);
  });

  test(`the viewer in its error state has no axe violations in ${colorScheme}`, async ({
    page,
    owner: _owner,
  }) => {
    await page.emulateMedia({ colorScheme });
    await seedCapture(["Flight to Tokyo"], { stored: false });
    await page.goto(`/month/${thisMonth}`);
    const { viewer } = await openViewer(page, "Flight to Tokyo");
    await expect(viewer.getByRole("alert")).toHaveText(SHOT.loadFailed);
    await expectNoViolations(page);
  });
}
