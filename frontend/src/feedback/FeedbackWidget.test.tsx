import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders, setMobileViewport } from "../test/test-utils";
import { FeedbackWidget } from "./FeedbackWidget";
import { TAB_BAR_HEIGHT } from "../components/nav/Navigation";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import * as api from "../api";
import styles from "./FeedbackWidget.module.css";

vi.mock("../api", () => ({
  authFetch: vi.fn(),
  submitFeedback: vi.fn(),
}));

const mockedAuthFetch = api.authFetch as ReturnType<typeof vi.fn>;

function signedIn(canSendFeedback: boolean): void {
  window.localStorage.setItem("mealbot_user_id", "1");
  mockedAuthFetch.mockImplementation((path: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve(
          path === "/users"
            ? { id: 1, email: "a@b.c", is_demo: false, can_send_feedback: canSendFeedback }
            : {},
        ),
    }),
  );
}

let underPointer: Element[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  underPointer = [];
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => underPointer,
  });
});

describe("FeedbackWidget", () => {
  it("sits above the phone tab bar, and in the corner on a desktop", async () => {
    // The tab bar is fixed to the bottom of a phone; a bubble at the old
    // corner offset would sit on the Shopping tab.
    signedIn(true);
    setMobileViewport(true);
    const phone = renderWithProviders(<FeedbackWidget />);
    const onPhone = await screen.findByRole("button", { name: "Report a problem or an idea" });
    expect(onPhone.style.bottom).toContain(`${TAB_BAR_HEIGHT}px`);
    phone.unmount();
    setMobileViewport(false);
    renderWithProviders(<FeedbackWidget />);
    const onDesktop = await screen.findByRole("button", { name: "Report a problem or an idea" });
    // The corner comes from the module (jsdom applies none of it, vitest
    // css: false), so no inline offset may override it on a desktop.
    expect(onDesktop).toHaveClass(styles.bubble);
    expect(onDesktop.style.bottom).toBe("");
    const css = readFileSync(
      resolve(process.cwd(), "src/feedback/FeedbackWidget.module.css"),
      "utf8",
    );
    expect(css).toMatch(/\.bubble \{[^}]*bottom: 1\.5rem;/);
  });

  it("does not show for someone outside the feedback audience", async () => {
    signedIn(false);
    renderWithProviders(<FeedbackWidget />);
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith("/users"));
    expect(screen.queryByRole("button", { name: "Report a problem or an idea" })).toBeNull();
  });

  it("points at a thing, then sends the report with where it was", async () => {
    signedIn(true);
    vi.mocked(api.submitFeedback).mockResolvedValue({ id: 3, status: "new" });
    const lock = vi.fn();
    renderWithProviders(
      <>
        <h2>Tuesday</h2>
        <button onClick={lock}>Lock</button>
        <FeedbackWidget />
      </>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Report a problem or an idea" }));
    expect(screen.getByText(/Click the thing you want to report/)).toBeInTheDocument();

    const target = screen.getByRole("button", { name: "Lock" });
    underPointer = [target];
    fireEvent.mouseDown(target, { clientX: 5, clientY: 5, button: 0 });
    fireEvent.mouseUp(target, { clientX: 5, clientY: 5, button: 0 });
    fireEvent.click(target);
    expect(lock).not.toHaveBeenCalled();

    expect(await screen.findByText('About: "Lock"')).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Point again" })).toBeVisible();

    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(/what happened/i), "Lock does nothing on Tuesday.");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(api.submitFeedback).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(api.submitFeedback).mock.calls[0][0];
    expect(sent.context).toMatchObject({
      heading: "Tuesday",
      element: { tag: "button", description: 'button "Lock"' },
      language: "en",
    });
    expect(sent.page).toBe(window.location.pathname);
  });

  it("can report without pointing", async () => {
    signedIn(true);
    renderWithProviders(<FeedbackWidget />);
    fireEvent.click(await screen.findByRole("button", { name: "Report a problem or an idea" }));
    fireEvent.click(screen.getByRole("button", { name: "Report without pointing" }));
    expect(await screen.findByPlaceholderText(/what happened/i)).toBeInTheDocument();
    expect(screen.queryByText(/^About:/)).toBeNull();
  });

  it("hides the bubble while picking and brings it back on cancel", async () => {
    signedIn(true);
    renderWithProviders(<FeedbackWidget />);
    fireEvent.click(await screen.findByRole("button", { name: "Report a problem or an idea" }));
    expect(screen.queryByRole("button", { name: "Report a problem or an idea" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(await screen.findByRole("button", { name: "Report a problem or an idea" })).toBeInTheDocument();
  });
});
