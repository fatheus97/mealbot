import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/test-utils";
import { InviteRegisterModal } from "./InviteRegisterModal";
import * as api from "../api";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { setMobileViewport } from "../test/media";
import ui from "../theme/ui.module.css";
import styles from "./auth/AccountDialog.module.css";

// InviteRegisterModal reads registerViaInvite off the real AuthContext, which
// calls authFetch("/config") on mount and authFetch("/auth/login") during the
// auto-login leg. Bare mocks here; the default behaviour is (re)installed in
// beforeEach so a per-test override (e.g. a failing /auth/login) can't leak into
// later tests (vi.clearAllMocks clears calls, not implementations).
vi.mock("../api", () => ({
  authFetch: vi.fn(),
  redeemInvite: vi.fn(),
}));

// A valid login profile, and an inert (ok:false) response — cast to Response
// since the mocks only touch .ok / .json.
const LOGIN_OK = {
  ok: true,
  json: () => Promise.resolve({ id: 5, email: "beta@example.com", is_admin: false }),
} as unknown as Response;
const INERT = { ok: false, json: () => Promise.resolve(null) } as unknown as Response;

function setUrl(search: string) {
  window.history.replaceState(null, "", `/${search}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  setUrl("");
  // Default: /auth/login succeeds, everything else (incl. /config) is inert.
  vi.mocked(api.authFetch).mockImplementation((path: string) =>
    Promise.resolve(typeof path === "string" && path.includes("/auth/login") ? LOGIN_OK : INERT),
  );
  vi.mocked(api.redeemInvite).mockResolvedValue(undefined);
});
afterEach(() => setUrl(""));

describe("InviteRegisterModal", () => {
  it("renders nothing without an invite param", () => {
    renderWithProviders(<InviteRegisterModal />);
    expect(
      screen.queryByRole("heading", { name: /create your account/i }),
    ).not.toBeInTheDocument();
  });

  it("opens on ?invite and strips the token from the URL immediately", async () => {
    setUrl("?invite=secret-tok&keep=1");
    renderWithProviders(<InviteRegisterModal />);

    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();
    // The single-use secret must not linger in the address bar / history.
    await waitFor(() => expect(window.location.search).not.toContain("invite"));
    expect(window.location.search).toContain("keep=1");
  });

  it("reads as a sign-up form to password managers, not a login", () => {
    // Chrome suggests a strong password on a new-password field of a real
    // <form>; an account field marked "username" files the result under it.
    setUrl("?invite=tok");
    renderWithProviders(<InviteRegisterModal />);
    const email = screen.getByPlaceholderText("Email");
    const form = email.closest("form");
    if (!form) throw new Error("the invite fields are not in a <form>");
    expect(email).toHaveAttribute("autocomplete", "username");
    expect(email).toHaveAttribute("name", "email");
    const passwords = [...form.querySelectorAll('input[type="password"]')].map((i) => [
      i.getAttribute("name"),
      i.getAttribute("autocomplete"),
    ]);
    expect(passwords).toEqual([
      ["new-password", "new-password"],
      ["confirm-password", "new-password"],
    ]);
    expect(form.querySelector('button[type="submit"]')).not.toBeNull();
    expect(form.querySelector('[autocomplete="off"], [autocomplete="current-password"]')).toBeNull();
  });

  it("redeems the invite and closes on success", async () => {
    setUrl("?invite=tok-xyz");
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);

    await user.type(screen.getByPlaceholderText("Email"), "beta@example.com");
    await user.type(screen.getByPlaceholderText("Password"), "BetaPass123");
    await user.type(screen.getByPlaceholderText("Confirm password"), "BetaPass123");
    // Consent gates the submit button, so tick it first.
    await user.click(screen.getByRole("checkbox", { name: /i accept the/i }));
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() =>
      expect(api.redeemInvite).toHaveBeenCalledWith("tok-xyz", "beta@example.com", "BetaPass123", true),
    );
    // Auto-logged-in → the modal closes.
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: /create your account/i }),
      ).not.toBeInTheDocument(),
    );
  });

  it("gates submit on password complexity and confirmation match", async () => {
    setUrl("?invite=tok");
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);

    await user.type(screen.getByPlaceholderText("Email"), "a@b.com");
    const submit = screen.getByRole("button", { name: /create account/i });

    await user.type(screen.getByPlaceholderText("Password"), "short");
    expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await user.clear(screen.getByPlaceholderText("Password"));
    await user.type(screen.getByPlaceholderText("Password"), "ValidPass123");
    await user.type(screen.getByPlaceholderText("Confirm password"), "Nope123456");
    expect(screen.getByText(/don't match/i)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    expect(api.redeemInvite).not.toHaveBeenCalled();
  });

  it("surfaces a friendly error for an invalid/expired link and stays on the form", async () => {
    setUrl("?invite=stale");
    vi.mocked(api.redeemInvite).mockRejectedValueOnce(
      new Error("This invite link is invalid or has expired."),
    );
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);

    await user.type(screen.getByPlaceholderText("Email"), "x@y.com");
    await user.type(screen.getByPlaceholderText("Password"), "ValidPass123");
    await user.type(screen.getByPlaceholderText("Confirm password"), "ValidPass123");
    // Consent gates the submit button, so tick it first.
    await user.click(screen.getByRole("checkbox", { name: /i accept the/i }));
    await user.click(screen.getByRole("button", { name: /create account/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid or has expired/i);
    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();
  });

  it("shows the sign-in prompt when the account is created but auto-login fails", async () => {
    setUrl("?invite=tok-si");
    // redeem succeeds, but every authFetch (incl. /auth/login) is inert → login()
    // throws → registerViaInvite wraps it as AutoLoginAfterRegisterError.
    vi.mocked(api.authFetch).mockResolvedValue(INERT);
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);

    await user.type(screen.getByPlaceholderText("Email"), "beta@example.com");
    await user.type(screen.getByPlaceholderText("Password"), "BetaPass123");
    await user.type(screen.getByPlaceholderText("Confirm password"), "BetaPass123");
    // Consent gates the submit button, so tick it first.
    await user.click(screen.getByRole("checkbox", { name: /i accept the/i }));
    await user.click(screen.getByRole("button", { name: /create account/i }));

    // The distinct "account created, just sign in" panel — NOT a red error — so the
    // invitee doesn't retry and hit a 409 on their now-taken email.
    expect(await screen.findByText(/couldn't sign you in automatically/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.redeemInvite).toHaveBeenCalledWith("tok-si", "beta@example.com", "BetaPass123", true);
  });

  describe("in Czech", () => {
    // Worth pinning harder than the other modals: public registration is
    // closed, so an invite link is currently the ONLY way a new user reaches
    // the app at all. This form is the whole front door.
    beforeEach(() => {
      setUrl("?invite=tok-cs");
      useLocaleStore.setState({ locale: "cs", explicit: true });
    });
    afterEach(() =>
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }),
    );

    it("renders no English on the form", async () => {
      renderWithProviders(<InviteRegisterModal />);
      await screen.findByRole("button", { name: /vytvořit účet/i });
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });

    it("states a failed password rule as a whole Czech sentence", async () => {
      // Same fragment bug as ResetPasswordModal — the two carried BYTE-IDENTICAL
      // copies of passwordProblem, so fixing one would have left this one
      // rendering "Password needs a digit." under a Czech UI.
      const user = userEvent.setup();
      renderWithProviders(<InviteRegisterModal />);
      await user.type(await screen.findByPlaceholderText(/^heslo$/i), "abcdefg1");
      expect(await screen.findByText(/^Heslo .*\.$/)).toBeInTheDocument();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });
  });
});

// The new look (step 11b): the password dialogs' panel, the error under the
// buttons, and one reserved line for the password hint.
describe("InviteRegisterModal layout", () => {
  /** True when `later` comes after `earlier` in the document. */
  const follows = (earlier: Element, later: Element) =>
    (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const panel = () => screen.getByRole("dialog").firstElementChild;

  beforeEach(() => setUrl("?invite=tok"));
  afterEach(() => setMobileViewport(false));

  it("fills a phone's screen", () => {
    setMobileViewport(true);
    renderWithProviders(<InviteRegisterModal />);
    expect(panel()).toHaveClass(ui.dialog, ui.dialogFull);
  });

  it("floats as a panel on a computer", () => {
    setMobileViewport(false);
    renderWithProviders(<InviteRegisterModal />);
    expect(panel()).toHaveClass(ui.dialog);
    expect(panel()).not.toHaveClass(ui.dialogFull);
  });

  it("puts a failed request's error under the buttons, where it moves none of them", async () => {
    vi.mocked(api.redeemInvite).mockRejectedValueOnce(
      new Error("This invite link is invalid or has expired."),
    );
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);
    await user.type(screen.getByPlaceholderText("Email"), "x@y.com");
    await user.type(screen.getByPlaceholderText("Password"), "ValidPass123");
    await user.type(screen.getByPlaceholderText("Confirm password"), "ValidPass123");
    await user.click(screen.getByRole("checkbox", { name: /i accept the/i }));
    const submit = screen.getByRole("button", { name: /create account/i });
    await user.click(submit);
    expect(follows(submit, await screen.findByRole("alert"))).toBe(true);
  });

  it("has the hint line before anything is typed, so the hint appearing moves nothing", async () => {
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);
    const line = document.querySelector(`.${styles.hint}`);
    expect(line).not.toBeNull();
    expect(line).toBeEmptyDOMElement();
    const terms = screen.getByRole("checkbox", { name: /i accept the/i });
    expect(follows(line!, terms)).toBe(true);
    const next = line!.nextElementSibling;

    await user.type(screen.getByPlaceholderText("Password"), "short");
    // The same element, now holding the rule, with nothing inserted after it.
    expect(line).toBeInTheDocument();
    expect(line).toHaveTextContent(/at least 8 characters/i);
    expect(line!.nextElementSibling).toBe(next);
  });

  it("shows one line at a time: the first unmet rule before the mismatch", async () => {
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);
    await user.type(screen.getByPlaceholderText("Password"), "short");
    await user.type(screen.getByPlaceholderText("Confirm password"), "other");
    expect(document.querySelector(`.${styles.hint}`)).toHaveTextContent(/at least 8 characters/i);
    expect(screen.queryByText(/don't match/i)).not.toBeInTheDocument();
  });
});

describe("InviteRegisterModal while the request is running", () => {
  it("keeps Escape and the backdrop from closing it, then closes on success", async () => {
    setUrl("?invite=tok-busy");
    let release: () => void = () => {};
    vi.mocked(api.redeemInvite).mockReturnValue(new Promise<void>((res) => { release = res; }));
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);
    await user.type(screen.getByPlaceholderText("Email"), "beta@example.com");
    await user.type(screen.getByPlaceholderText("Password"), "BetaPass123");
    await user.type(screen.getByPlaceholderText("Confirm password"), "BetaPass123");
    await user.click(screen.getByRole("checkbox", { name: /i accept the/i }));
    await user.click(screen.getByRole("button", { name: /create account/i }));

    // The invite is spent by this request: closing now would hide whether an
    // account was made, with the token already gone from the URL.
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog"));
    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();

    release();
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: /create your account/i }),
      ).not.toBeInTheDocument(),
    );
  });
});

describe("InviteRegisterModal's confirm field", () => {
  it("must be filled in: a valid password alone does not enable Create account", async () => {
    setUrl("?invite=tok-confirm");
    const user = userEvent.setup();
    renderWithProviders(<InviteRegisterModal />);
    await user.type(screen.getByPlaceholderText("Email"), "beta@example.com");
    await user.type(screen.getByPlaceholderText("Password"), "BetaPass123");
    await user.click(screen.getByRole("checkbox", { name: /i accept the/i }));
    const submit = screen.getByRole("button", { name: /create account/i });
    expect(submit).toBeDisabled();

    await user.type(screen.getByPlaceholderText("Confirm password"), "BetaPass123");
    expect(submit).toBeEnabled();
  });
});
