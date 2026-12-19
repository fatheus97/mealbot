import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTodayISO } from "./useTodayISO";

describe("useTodayISO", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("turns at local midnight on a page left in view, with nobody touching it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 19, 23, 58, 30));
    const { result, unmount } = renderHook(() => useTodayISO());
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current).toBe("2026-12-19");
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current).toBe("2026-12-20");
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
