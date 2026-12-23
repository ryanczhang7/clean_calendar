import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Component, type JSX, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  type MockInstance,
  vi,
} from "vitest";
import type {
  CaptureImagesRepo,
  DownloadResult,
  RemoveOutcome,
  RemoveScreenshot,
} from "../data/captureImages";
import { ScreenshotViewer } from "./ScreenshotViewer";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-152 Contract, Block 6, and the Design notes "Viewer" and "Remove"
// (AC-2 to AC-6 at the component). Mounted means open. Every string is read
// out of the Design notes / voice.md "Screenshot", exactly, including the
// U+2026 in "Loading the screenshot…". MECHANICAL: roles, names, states, call
// counts. jsdom has no URL.createObjectURL / revokeObjectURL (stubbed here
// and the revoke asserted) and never fires an <img>'s load; the image really
// decoding under the production policy is e2e/screenshot.spec.ts's (AC-2).
// showModal/close and the Escape -> `cancel` close request are stubbed in
// src/test/setup.ts; that stub sends Escape to the LAST open modal <dialog>
// in document order, as a browser sends it to the top of the top layer.

const JOB = "c0ffee00-1234-4567-89ab-cdef01234567";
const PATH = `${JOB}.png`;

const TEXT = {
  title: "Screenshot",
  alt: "Screenshot this event was captured from",
  region: "Screenshot image",
  actual: "Actual size",
  removeScreenshot: "Remove screenshot",
  loading: "Loading the screenshot…",
  offline: "The screenshot needs a connection.",
  loadFailed: "Couldn't load the screenshot. Try again.",
  retry: "Retry",
  confirmTitle: "Remove the screenshot?",
  confirmOne: "The event stays. You can't undo this.",
  confirmOneOther:
    "The event stays. You can't undo this. It is also removed from 1 other event.",
  confirmTwoOthers:
    "The event stays. You can't undo this. It is also removed from 2 other events.",
  confirmFiveOthers:
    "The event stays. You can't undo this. It is also removed from 5 other events.",
  cancel: "Cancel",
  remove: "Remove",
  removeFailed: "Couldn't remove the screenshot. Try again.",
} as const;

type Download = CaptureImagesRepo["download"];

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const IMAGE = new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], {
  type: "image/png",
});
const OK: DownloadResult = { status: "ok", blob: IMAGE };

let urls: Mock<(blob: Blob) => string>;
let revoked: Mock<(url: string) => void>;
let onLine: MockInstance<() => boolean>;

beforeEach(() => {
  let n = 0;
  urls = vi.fn((_blob: Blob) => {
    n += 1;
    return `blob:http://localhost/object-${n}`;
  });
  revoked = vi.fn((_url: string) => {});
  Object.defineProperty(URL, "createObjectURL", {
    value: urls,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    value: revoked,
    configurable: true,
    writable: true,
  });
  onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

/** Records whether anything below it threw while rendering. */
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render(): ReactNode {
    return this.state.failed ? <p>boundary caught</p> : this.props.children;
  }
}

function setup(
  options: {
    others?: number;
    download?: Mock<Download>;
    remove?: Mock<RemoveScreenshot>;
  } = {},
) {
  const user = userEvent.setup();
  const download =
    options.download ??
    vi.fn<Download>(async () => OK satisfies DownloadResult);
  const remove =
    options.remove ??
    vi.fn<RemoveScreenshot>(
      async () => ({ status: "removed" }) satisfies RemoveOutcome,
    );
  const onClose = vi.fn<() => void>();
  const onRemoved = vi.fn<() => void>();
  const view = (): JSX.Element => (
    <Boundary>
      <ScreenshotViewer
        jobId={JOB}
        path={PATH}
        others={options.others ?? 0}
        images={{ download }}
        remove={remove}
        onClose={onClose}
        onRemoved={onRemoved}
      />
    </Boundary>
  );
  const rendered = render(view());
  return { user, download, remove, onClose, onRemoved, ...rendered };
}

const viewer = () => screen.getByRole("dialog", { name: TEXT.title });
const image = () => screen.getByRole("img", { name: TEXT.alt });
const removeScreenshotButton = () =>
  screen.getByRole("button", { name: TEXT.removeScreenshot });
const confirm = () =>
  screen.getByRole("alertdialog", { name: TEXT.confirmTitle });
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function shown(options: Parameters<typeof setup>[0] = {}) {
  const ctx = setup(options);
  await screen.findByRole("img", { name: TEXT.alt });
  return ctx;
}

async function openConfirm(options: Parameters<typeof setup>[0] = {}) {
  const ctx = await shown(options);
  await ctx.user.click(removeScreenshotButton());
  confirm();
  return ctx;
}

describe("the viewer opens (Design notes, Viewer; AC-6)", () => {
  it('is a modal <dialog> named "Screenshot" by its <h2>, opened with showModal', async () => {
    await shown();
    const dialog = viewer();
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = dialog.getAttribute("aria-labelledby") ?? "";
    const heading = document.getElementById(labelledBy);
    expect(heading?.tagName).toBe("H2");
    expect(heading).toHaveTextContent(TEXT.title);
  });

  it("focus starts on Close, an icon-only button named Close", async () => {
    await shown();
    const close = within(viewer()).getByRole("button", { name: "Close" });
    expect(close).toHaveFocus();
  });

  it("Tab order in the shown state: Close, the image region, Actual size, Remove screenshot", async () => {
    await shown();
    const dialog = viewer();
    const order = [
      within(dialog).getByRole("button", { name: "Close" }),
      within(dialog).getByRole("group", { name: TEXT.region }),
      within(dialog).getByRole("button", { name: TEXT.actual }),
      within(dialog).getByRole("button", { name: TEXT.removeScreenshot }),
    ];
    for (let i = 1; i < order.length; i++) {
      const before = order[i - 1] as HTMLElement;
      const after = order[i] as HTMLElement;
      expect(
        before.compareDocumentPosition(after) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});

describe("loading and shown (Block 6, AC-2)", () => {
  it("online: loading is a status reading the Design notes' text, the body aria-busy, and download is called once with the path", async () => {
    const pending = deferred<DownloadResult>();
    const download = vi.fn<Download>(() => pending.promise);
    setup({ download });
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(TEXT.loading);
    expect(viewer().querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(download.mock.calls).toStrictEqual([[PATH]]);
    expect(screen.queryByRole("img", { name: TEXT.alt })).toBeNull();
    expect(screen.queryByRole("button", { name: TEXT.actual })).toBeNull();
  });

  it("ok: the image has the text alternative and its src is the object URL made from the downloaded blob (AC-6)", async () => {
    await shown();
    expect(urls.mock.calls).toStrictEqual([[IMAGE]]);
    expect(image()).toHaveAttribute("src", "blob:http://localhost/object-1");
    expect(image()).toHaveAttribute("alt", TEXT.alt);
    expect(screen.queryByText(TEXT.loading)).toBeNull();
  });

  it('the image sits in a focusable group "Screenshot image" (tabindex 0), fitted at the start', async () => {
    await shown();
    const region = screen.getByRole("group", { name: TEXT.region });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toContainElement(image());
    expect(region).toHaveAttribute("data-zoom", "fit");
  });

  it("Actual size is a toggle with one fixed name: aria-pressed false -> true -> false, data-zoom fit -> actual -> fit", async () => {
    const { user } = await shown();
    const region = screen.getByRole("group", { name: TEXT.region });
    const toggle = screen.getByRole("button", { name: TEXT.actual });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(screen.getByRole("button", { name: TEXT.actual })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(region).toHaveAttribute("data-zoom", "actual");
    expect(screen.queryByRole("button", { name: /fit/i })).toBeNull();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(region).toHaveAttribute("data-zoom", "fit");
  });

  it("the object URL is not revoked while its image is shown, and is revoked when the viewer unmounts", async () => {
    const { unmount } = await shown();
    expect(revoked).not.toHaveBeenCalled();
    unmount();
    expect(revoked.mock.calls).toStrictEqual([
      ["blob:http://localhost/object-1"],
    ]);
  });

  it("unmounted while the download is still running: the late image makes no object URL, which nothing would revoke (R-3)", async () => {
    const pending = deferred<DownloadResult>();
    const download = vi.fn<Download>(() => pending.promise);
    const { unmount } = setup({ download });
    expect(download).toHaveBeenCalledTimes(1);
    unmount();
    pending.resolve(OK);
    await flush();
    expect(urls).not.toHaveBeenCalled();
  });

  it("the device going offline after the image is shown leaves the image in place", async () => {
    await shown();
    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(image()).toBeInTheDocument();
    expect(screen.queryByText(TEXT.offline)).toBeNull();
  });
});

describe("the error state: image missing or the load failed (AC-5, Block 6)", () => {
  it.each<[string, () => Promise<DownloadResult>]>([
    [
      "an error (missing object)",
      async () => ({
        status: "error",
        code: "404",
        message: "Object not found",
        http: 400,
      }),
    ],
    [
      "offline while the device says online",
      async () => ({ status: "offline" }),
    ],
    [
      "a download that rejects",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])(
    "%s: an alert reading the Design notes' text, a Retry button, no image, and nothing throws",
    async (_label, answer) => {
      const download = vi.fn<Download>(answer);
      setup({ download });
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(TEXT.loadFailed);
      expect(
        screen.getByRole("button", { name: TEXT.retry }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("img", { name: TEXT.alt })).toBeNull();
      expect(screen.queryByText("boundary caught")).toBeNull();
      expect(viewer()).toHaveAttribute("open");
    },
  );

  it("the <img> failing to decode (its error event) is the same error state", async () => {
    await shown();
    fireEvent.error(image());
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT.loadFailed);
    expect(
      screen.getByRole("button", { name: TEXT.retry }),
    ).toBeInTheDocument();
  });

  it("Retry downloads again and moves focus to Close; a success then shows the image", async () => {
    const download = vi
      .fn<Download>()
      .mockResolvedValueOnce({ status: "offline" })
      .mockResolvedValueOnce(OK);
    const { user } = setup({ download });
    await user.click(await screen.findByRole("button", { name: TEXT.retry }));
    expect(download.mock.calls).toStrictEqual([[PATH], [PATH]]);
    expect(
      within(viewer()).getByRole("button", { name: "Close" }),
    ).toHaveFocus();
    expect(await screen.findByRole("img", { name: TEXT.alt })).toHaveAttribute(
      "src",
      "blob:http://localhost/object-1",
    );
  });

  it("a second failure shows the alert again", async () => {
    const download = vi.fn<Download>(async () => ({ status: "offline" }));
    const { user } = setup({ download });
    await user.click(await screen.findByRole("button", { name: TEXT.retry }));
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT.loadFailed);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("an image that failed to decode, retried: the old object URL is revoked once the newer one replaces it", async () => {
    const { user } = await shown();
    fireEvent.error(image());
    await user.click(await screen.findByRole("button", { name: TEXT.retry }));
    expect(await screen.findByRole("img", { name: TEXT.alt })).toHaveAttribute(
      "src",
      "blob:http://localhost/object-2",
    );
    expect(revoked).toHaveBeenCalledWith("blob:http://localhost/object-1");
    expect(revoked).not.toHaveBeenCalledWith("blob:http://localhost/object-2");
  });

  it("the device going offline in the error state changes nothing by itself", async () => {
    setup({ download: vi.fn<Download>(async () => ({ status: "offline" })) });
    await screen.findByRole("alert");
    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(TEXT.loadFailed);
    expect(screen.queryByText(TEXT.offline)).toBeNull();
  });

  it('"Remove screenshot" works in the error state', async () => {
    const download = vi.fn<Download>(async () => ({
      status: "error",
      code: "404",
      message: "Object not found",
      http: 400,
    }));
    const { user, remove } = setup({ download });
    await screen.findByRole("alert");
    const button = removeScreenshotButton();
    expect(button).not.toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    await user.click(
      within(confirm()).getByRole("button", { name: TEXT.remove }),
    );
    expect(remove.mock.calls).toStrictEqual([[JOB, PATH]]);
  });
});

describe("the offline state (AC-5, Block 6, PO decision 6)", () => {
  it("mounted offline: a status reading the Design notes' text, no Retry, and download is not called", async () => {
    onLine.mockReturnValue(false);
    const { download } = setup();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(TEXT.offline);
    expect(screen.queryByRole("button", { name: TEXT.retry })).toBeNull();
    await flush();
    expect(download).not.toHaveBeenCalled();
  });

  it('"Remove screenshot" is aria-disabled and described by the offline text; pressing it opens nothing', async () => {
    onLine.mockReturnValue(false);
    const { user, remove } = setup();
    const button = removeScreenshotButton();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(TEXT.offline);
    await user.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it("the connection returning starts loading with no press, and the image is shown", async () => {
    onLine.mockReturnValue(false);
    const { download } = setup();
    expect(download).not.toHaveBeenCalled();
    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByRole("img", { name: TEXT.alt })).toBeVisible();
    expect(download.mock.calls).toStrictEqual([[PATH]]);
  });

  it('"Remove screenshot" while offline is aria-disabled in the shown state too, and opens nothing', async () => {
    const { user, remove } = await shown();
    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    const button = removeScreenshotButton();
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("closing (AC-6, Block 6)", () => {
  it("Escape calls onClose exactly once per press", async () => {
    const { user, onClose } = await shown();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("Escape is prevented: the parent unmounts the viewer, the browser's own close does not", async () => {
    await shown();
    const cancel = new Event("cancel", { cancelable: true });
    act(() => {
      viewer().dispatchEvent(cancel);
    });
    expect(cancel.defaultPrevented).toBe(true);
  });

  it("Close calls onClose once", async () => {
    const { user, onClose } = await shown();
    await user.click(within(viewer()).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a click on the backdrop (the <dialog> itself) does nothing", async () => {
    const { user, onClose } = await shown();
    await user.click(viewer());
    expect(onClose).not.toHaveBeenCalled();
    expect(viewer()).toHaveAttribute("open");
  });
});

describe("the confirmation (AC-4, Design notes Remove)", () => {
  it.each([
    [0, TEXT.confirmOne],
    [1, TEXT.confirmOneOther],
    [2, TEXT.confirmTwoOthers],
    [5, TEXT.confirmFiveOthers],
  ])(
    'others = %i: an alertdialog "Remove the screenshot?" whose body is one <p> reading exactly %j',
    async (others, body) => {
      await openConfirm({ others });
      const paragraphs = [...confirm().querySelectorAll("p")].filter(
        (p) => p.textContent === body,
      );
      expect(paragraphs).toHaveLength(1);
      expect(within(confirm()).getByText(body, { exact: true })).toBe(
        paragraphs[0],
      );
    },
  );

  it("is a sibling of the viewer's <dialog>, not inside it", async () => {
    await openConfirm();
    expect(viewer().contains(confirm())).toBe(false);
    expect(confirm().contains(viewer())).toBe(false);
  });

  it("buttons Cancel then Remove, in DOM order; Remove is the danger variant; focus on Cancel", async () => {
    await openConfirm();
    const buttons = within(confirm()).getAllByRole("button");
    expect(buttons.map((b) => b.textContent?.trim())).toStrictEqual([
      TEXT.cancel,
      TEXT.remove,
    ]);
    expect(
      within(confirm()).getByRole("button", { name: TEXT.remove }),
    ).toHaveAttribute("data-variant", "danger");
    expect(
      within(confirm()).getByRole("button", { name: TEXT.cancel }),
    ).toHaveFocus();
  });

  it("Cancel closes only the confirmation: nothing is removed, the image stays, focus is on Remove screenshot", async () => {
    const { user, remove, onClose, onRemoved } = await openConfirm();
    await user.click(
      within(confirm()).getByRole("button", { name: TEXT.cancel }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
    expect(image()).toBeInTheDocument();
    expect(removeScreenshotButton()).toHaveFocus();
  });

  it("Escape closes only the confirmation: the viewer stays open and onClose is not called", async () => {
    const { user, remove, onClose } = await openConfirm();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(viewer()).toHaveAttribute("open");
    expect(onClose).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(removeScreenshotButton()).toHaveFocus();
  });
});

describe("removing (AC-4, Block 6)", () => {
  it("Remove calls remove(jobId, path) once; while it runs Remove is aria-busy and still named Remove, Cancel aria-disabled", async () => {
    const pending = deferred<RemoveOutcome>();
    const remove = vi.fn<RemoveScreenshot>(() => pending.promise);
    const { user } = await openConfirm({ remove });
    const button = within(confirm()).getByRole("button", { name: TEXT.remove });
    await user.click(button);
    expect(remove.mock.calls).toStrictEqual([[JOB, PATH]]);
    const busy = within(confirm()).getByRole("button", { name: TEXT.remove });
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(
      within(confirm()).getByRole("button", { name: TEXT.cancel }),
    ).toHaveAttribute("aria-disabled", "true");
    await act(async () => {
      pending.resolve({ status: "removed" });
    });
  });

  it("while it runs, a second Remove, a press on Cancel and Escape all do nothing", async () => {
    const pending = deferred<RemoveOutcome>();
    const remove = vi.fn<RemoveScreenshot>(() => pending.promise);
    const { user, onClose, onRemoved } = await openConfirm({ remove });
    await user.click(
      within(confirm()).getByRole("button", { name: TEXT.remove }),
    );
    await user.click(
      within(confirm()).getByRole("button", { name: TEXT.remove }),
    );
    await user.click(
      within(confirm()).getByRole("button", { name: TEXT.cancel }),
    );
    await user.keyboard("{Escape}");
    expect(remove).toHaveBeenCalledTimes(1);
    expect(confirm()).toBeInTheDocument();
    expect(viewer()).toHaveAttribute("open");
    expect(onClose).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ status: "removed" });
    });
    expect(onRemoved).toHaveBeenCalledTimes(1);
  });

  it("removed: onRemoved is called exactly once, and onClose is not", async () => {
    const { user, onRemoved, onClose } = await openConfirm();
    await user.click(
      within(confirm()).getByRole("button", { name: TEXT.remove }),
    );
    await flush();
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(["delete", "clear"] as const)(
    "not_removed at %s: the confirmation stays with the alert line, buttons back to normal, focus on Remove, and Remove retries",
    async (step) => {
      const remove = vi
        .fn<RemoveScreenshot>()
        .mockResolvedValueOnce({ status: "not_removed", step })
        .mockResolvedValueOnce({ status: "removed" });
      const { user, onRemoved } = await openConfirm({ remove });
      await user.click(
        within(confirm()).getByRole("button", { name: TEXT.remove }),
      );
      const alert = await within(confirm()).findByRole("alert");
      expect(alert).toHaveTextContent(TEXT.removeFailed);
      const again = within(confirm()).getByRole("button", {
        name: TEXT.remove,
      });
      expect(again).not.toHaveAttribute("aria-busy", "true");
      expect(
        within(confirm()).getByRole("button", { name: TEXT.cancel }),
      ).not.toHaveAttribute("aria-disabled", "true");
      expect(again).toHaveFocus();
      expect(onRemoved).not.toHaveBeenCalled();

      await user.click(again);
      expect(remove.mock.calls).toStrictEqual([
        [JOB, PATH],
        [JOB, PATH],
      ]);
      await flush();
      expect(onRemoved).toHaveBeenCalledTimes(1);
    },
  );

  it("a remove that rejects throws nothing: no error boundary, no unhandled rejection, the viewer stays and onRemoved is not called", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const remove = vi.fn<RemoveScreenshot>(async () => {
        throw new TypeError("Failed to fetch");
      });
      const { user, onRemoved } = await openConfirm({ remove });
      await user.click(
        within(confirm()).getByRole("button", { name: TEXT.remove }),
      );
      await flush();
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
      expect(screen.queryByText("boundary caught")).toBeNull();
      expect(viewer()).toHaveAttribute("open");
      expect(onRemoved).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("a download that rejects throws nothing either: no unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      setup({
        download: vi.fn<Download>(async () => {
          throw new TypeError("Failed to fetch");
        }),
      });
      await screen.findByRole("alert");
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
      expect(screen.queryByText("boundary caught")).toBeNull();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
