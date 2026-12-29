import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { TermsUpdateBanner } from "./TermsUpdateBanner";
import * as AuthCtx from "../../contexts/AuthContext";
import { TermsVersionStaleError } from "../../api";
import { useLocaleStore, DEFAULT_LOCALE } from "../../store/useLocaleStore";
import type { AuthState, TermsUpdate } from "../../types";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ui from "../../theme/ui.module.css";

const UPDATE: TermsUpdate = {
  version: "2026-11-01",
  summary: { en: "Requests can now go to OpenAI.", cs: "Požadavky teď mohou jít i do OpenAI." },
};

/** Baseline: a logged-in user with a change due — the only state that renders. */
function authState(over: Partial<AuthState> = {}): AuthState {
  return {
    userId: 1,
    termsUpdate: UPDATE,
    acceptTerms: vi.fn().mockResolvedValue(undefined),
    ...over,
  } as unknown as AuthState;
}

beforeEach(() => vi.restoreAllMocks());
// In act(): afterEach runs LIFO, so this fires while the banner is still mounted.
afterEach(() =>
  act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false })),
);

describe("TermsUpdateBanner", () => {
  it("shows the server's summary and the English documents", () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    renderWithProviders(<TermsUpdateBanner open />);
    expect(screen.getByText(/changed our privacy policy and terms/i)).toBeInTheDocument();
    expect(screen.getByText(UPDATE.summary.en!)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  });

  it("speaks Czech and links the Czech editions in a Czech UI", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    renderWithProviders(<TermsUpdateBanner open />);
    expect(screen.getByText(UPDATE.summary.cs!)).toBeInTheDocument();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/cs/privacy",
      "/cs/terms",
    ]);
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it("falls back to English when the summary lacks the UI locale", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(
      authState({ termsUpdate: { version: "v", summary: { en: "English only." } } }),
    );
    renderWithProviders(<TermsUpdateBanner open />);
    expect(screen.getByText("English only.")).toBeInTheDocument();
  });

  it("offers no way to dismiss it other than agreeing", () => {
    // The point of the notice: it stays until the server has recorded "I agree".
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    renderWithProviders(<TermsUpdateBanner open />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["I agree"]);
  });

  it("is only its headline on the other screens, one tap from the rest", async () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    const { rerender } = renderWithProviders(<TermsUpdateBanner open={false} />);
    const headline = screen.getByText(/changed our privacy policy and terms/i);
    expect(headline).toBeVisible();
    expect(screen.getByText(UPDATE.summary.en!)).not.toBeVisible();
    await userEvent.click(headline);
    expect(screen.getByRole("button", { name: "I agree" })).toBeVisible();
    // Today has it open, and the next screen starts with the headline again.
    rerender(<TermsUpdateBanner open />);
    expect(screen.getByText(UPDATE.summary.en!)).toBeVisible();
    rerender(<TermsUpdateBanner open={false} />);
    expect(screen.getByText(UPDATE.summary.en!)).not.toBeVisible();
  });

  it("records agreement to the version it showed", async () => {
    const state = authState();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(state);
    renderWithProviders(<TermsUpdateBanner open />);
    await userEvent.click(screen.getByRole("button", { name: "I agree" }));
    expect(state.acceptTerms).toHaveBeenCalledWith("2026-11-01");
  });

  it("explains a stale version instead of a generic failure", async () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(
      authState({ acceptTerms: vi.fn().mockRejectedValue(new TermsVersionStaleError()) }),
    );
    renderWithProviders(<TermsUpdateBanner open />);
    await userEvent.click(screen.getByRole("button", { name: "I agree" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed again/i);
  });

  it("asks to retry when saving fails", async () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(
      authState({ acceptTerms: vi.fn().mockRejectedValue(new Error("network")) }),
    );
    renderWithProviders(<TermsUpdateBanner open />);
    await userEvent.click(screen.getByRole("button", { name: "I agree" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/try again/i);
    expect(screen.getByRole("button", { name: "I agree" })).toBeEnabled();
  });

  it("sits on the neutral banner skin, with its agree button the primary one", () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    renderWithProviders(<TermsUpdateBanner open />);
    const banner = screen.getByRole("region", { name: /changed our privacy policy/i });
    expect(banner).toHaveClass(ui.bannerPlain);
    expect(screen.getByRole("button", { name: /i agree/i })).toHaveClass(ui.primary);
  });

  it("leaves its border colour to the skin", () => {
    // jsdom applies no stylesheet, so read the rule. A border shorthand resets
    // border-color and, when this sheet loads after ui's, draws an ink border
    // instead of the skin's hairline (seen in the browser).
    const css = readFileSync(
      resolve(process.cwd(), "src/components/auth/TermsUpdateBanner.module.css"),
      "utf8",
    );
    expect(css).toMatch(/\.banner\s*\{[^}]*border-style:\s*solid;/);
    expect(css).not.toMatch(/\.banner\s*\{[^}]*\bborder:/);
  });

  it("renders NOTHING when no change is due", () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ termsUpdate: null }));
    const { container } = renderWithProviders(<TermsUpdateBanner open />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders NOTHING when logged out", () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ userId: null }));
    const { container } = renderWithProviders(<TermsUpdateBanner open />);
    expect(container).toBeEmptyDOMElement();
  });
});
