import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearSessionHints } from "../auth/sessionHints";
import { catchInstallOffer, useInstallOffer } from "../store/useInstallOffer";
import { InstallApp } from "./InstallApp";

const state = vi.hoisted(() => ({ isMobile: true, isDemo: false, plans: [{ id: 1 }] as { id: number }[] | undefined }));
vi.mock("../contexts/AuthContext", () => ({ useAuth: () => ({ userId: 1, isDemo: state.isDemo }) }));
vi.mock("../hooks/useIsMobile", () => ({ useIsMobile: () => state.isMobile }));
vi.mock("../hooks/useServerState", () => ({ usePlanList: () => ({ data: state.plans }) }));

catchInstallOffer();

/** What Chrome does: the event, with a prompt() that asks once more. */
function offer(prompt = vi.fn(() => Promise.resolve({ outcome: "accepted" }))) {
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt });
  act(() => void window.dispatchEvent(event));
  return { event, prompt };
}
const add = () => screen.queryByRole("button", { name: "Add to home screen" });

describe("InstallApp", () => {
  it("has a manifest Chrome accepts: without a start address it never makes the offer", () => {
    const manifest = JSON.parse(readFileSync(resolve(process.cwd(), "public/site.webmanifest"), "utf-8"));
    expect(manifest).toMatchObject({ id: "/app", start_url: "/app", scope: "/" });
  });

  beforeEach(() => Object.assign(state, { isMobile: true, isDemo: false, plans: [{ id: 1 }] }));
  afterEach(() => {
    act(() => useInstallOffer.setState({ offer: null }));
    clearSessionHints();
  });

  it("waits for the browser's offer, and keeps the browser's own bar away", () => {
    render(<InstallApp />);
    expect(add()).toBeNull();
    const { event } = offer();
    expect(add()).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(true);
  });

  it("asks the browser once and is gone, also when the browser refuses", async () => {
    const { prompt } = offer(vi.fn(() => Promise.reject(new Error("no gesture"))));
    render(<InstallApp />);
    await userEvent.click(add()!);
    expect(prompt).toHaveBeenCalledOnce();
    expect(add()).toBeNull();
  });

  it("does not come back after a sign-out with an offer the browser has already used", async () => {
    offer();
    const first = render(<InstallApp />);
    await userEvent.click(add()!);
    first.unmount();
    clearSessionHints();
    render(<InstallApp />);
    expect(add()).toBeNull();
  });

  it("remembers Not now until the next sign-in", async () => {
    const { prompt } = offer();
    const first = render(<InstallApp />);
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(prompt).not.toHaveBeenCalled();
    first.unmount();
    const second = render(<InstallApp />);
    expect(add()).toBeNull();
    second.unmount();
    clearSessionHints();
    render(<InstallApp />);
    expect(add()).toBeInTheDocument();
  });

  it("goes on Not now also when the browser's storage is full", async () => {
    offer();
    render(<InstallApp />);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(full).toHaveBeenCalledOnce();
    full.mockRestore();
    expect(add()).toBeNull();
  });

  it("goes once the app is on the home screen", () => {
    render(<InstallApp />);
    offer();
    act(() => void window.dispatchEvent(new Event("appinstalled")));
    expect(add()).toBeNull();
  });

  it.each([
    ["on a computer", { isMobile: false }],
    ["in the demo, which is gone in two hours", { isDemo: true }],
    ["before the first plan", { plans: [] }],
    ["while the plans are still loading", { plans: undefined }],
  ])("stays away %s", (_, change) => {
    Object.assign(state, change);
    offer();
    render(<InstallApp />);
    expect(add()).toBeNull();
  });
});
