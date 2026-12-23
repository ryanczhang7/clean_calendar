import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOnline } from "./useOnline";

// CAL-152 Contract, Block 4 (AC-5; PO decision 6: "offline" is the device's
// own report). `useOnline()` is navigator.onLine, following the window's
// `online` and `offline` events through useSyncExternalStore. MECHANICAL.

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Makes navigator.onLine read `value` from now on; returns the spy. */
function deviceSays(value: boolean) {
  return vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
}

describe("useOnline (CAL-152 Block 4)", () => {
  it("is true when the device says it is online", () => {
    deviceSays(true);
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);
  });

  it("is false when the device says it is offline", () => {
    deviceSays(false);
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(false);
  });

  it("turns false on the window's offline event, and true again on online, re-rendering each time", () => {
    const onLine = deviceSays(true);
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);

    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);

    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
  });

  it("reads navigator.onLine, not the event's name: an online event while the device still says offline stays false", () => {
    const onLine = deviceSays(false);
    const { result } = renderHook(() => useOnline());
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(false);
    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
  });

  it("stops listening when unmounted: every listener it added on window is removed", () => {
    deviceSays(true);
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const { unmount } = renderHook(() => useOnline());
    const mine = added.mock.calls
      .filter(([type]) => type === "online" || type === "offline")
      .map(([type, listener]) => [type, listener]);
    expect(mine.map(([type]) => type).sort()).toStrictEqual([
      "offline",
      "online",
    ]);
    unmount();
    const gone = removed.mock.calls.map(([type, listener]) => [type, listener]);
    for (const pair of mine) expect(gone).toContainEqual(pair);
  });

  it("is true where there is no navigator", () => {
    vi.stubGlobal("navigator", undefined);
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);
  });
});
