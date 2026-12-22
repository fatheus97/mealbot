import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { DemoBanner } from "./DemoBanner";
import { __resetAttributionForTests, captureAttribution } from "../utils/attribution";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";

vi.mock("../contexts/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("../appstore/mealbotStore", () => ({ inApp: vi.fn(() => false) }));
import { inApp } from "../appstore/mealbotStore";
import { useAuth } from "../contexts/AuthContext";
const mockedUseAuth = useAuth as unknown as ReturnType<typeof vi.fn>;

/**
 * The banner had no test at all, which is part of why it stayed English: it is
 * the first thing a visitor arriving from the Czech landing page sees, since
 * "Try Demo" is the only door that opens while registration is closed.
 */
describe("DemoBanner", () => {
  beforeEach(() => mockedUseAuth.mockReset());

  it("renders nothing for a normal account", () => {
    mockedUseAuth.mockReturnValue({ isDemo: false });
    const { container } = render(<DemoBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("warns a demo user that the session is temporary", () => {
    mockedUseAuth.mockReturnValue({ isDemo: true });
    render(<DemoBanner />);
    expect(screen.getByText(/auto-deleted in 2 hours/i)).toBeInTheDocument();
  });

  it("leads to the sign-up form with the ad's tags, also after the address lost them", () => {
    window.history.replaceState(null, "", "/app?utm_source=meta&utm_content=42&fbclid=x");
    captureAttribution();
    window.history.replaceState(null, "", "/app");
    mockedUseAuth.mockReturnValue({ isDemo: true, registrationEnabled: true });
    render(<DemoBanner />);
    expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute(
      "href", "/?register=1&utm_source=meta&utm_content=42",
    );
    __resetAttributionForTests();
  });

  it.each([
    ["registration is closed", { registrationEnabled: false }, false],
    ["the page runs in the iPhone app, which must not show the web's prices", { registrationEnabled: true }, true],
  ])("offers no sign-up when %s", (_, auth, app) => {
    vi.mocked(inApp).mockReturnValue(app);
    mockedUseAuth.mockReturnValue({ isDemo: true, ...auth });
    render(<DemoBanner />);
    expect(screen.queryByRole("link")).toBeNull();
    vi.mocked(inApp).mockReturnValue(false);
  });

  it("publishes its height so the frame starts below it, and takes it back", () => {
    // A fixed 48px offset hid the phone top bar once the text wrapped to
    // three lines; the frame reads this variable instead.
    mockedUseAuth.mockReturnValue({ isDemo: true });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(78);
    const root = document.documentElement;
    const { unmount } = render(<DemoBanner />);
    expect(root.style.getPropertyValue("--demo-banner-h")).toBe("78px");
    unmount();
    expect(root.style.getPropertyValue("--demo-banner-h")).toBe("");
  });

  it("publishes nothing for a normal account", () => {
    mockedUseAuth.mockReturnValue({ isDemo: false });
    render(<DemoBanner />);
    expect(document.documentElement.style.getPropertyValue("--demo-banner-h")).toBe("");
  });

  describe("in Czech", () => {
    beforeEach(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    afterEach(() =>
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }),
    );

    it("renders no English and leads to the Czech page", () => {
      mockedUseAuth.mockReturnValue({ isDemo: true, registrationEnabled: true });
      const { container } = render(<DemoBanner />);
      expect(untranslatedEnglishIn(container)).toEqual([]);
      expect(screen.getByRole("link", { name: "Založit účet" })).toHaveAttribute("href", "/cs?register=1");
    });
  });
});
