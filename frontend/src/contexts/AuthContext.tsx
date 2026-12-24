import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { StoreSubscription, AuthLoginResponse, AuthState, BillingProfile, TermsUpdate, UserProfile } from "../types";
import {
  acceptTermsVersion,
  authFetch,
  grantHealthConsentRequest,
  HealthConsentStaleError,
  redeemInvite,
  resendVerificationEmail,
  TermsVersionStaleError,
  updateUserProfile,
  withdrawHealthConsentRequest,
} from "../api.ts";
import { offerFor } from "../appstore/mealbotStore";
import { HEALTH_CONSENT_VERSION } from "../legal";
import { useUpdateUserProfile, useUserProfile } from "../hooks/useServerState";
import { ACCOUNT_LANGUAGE, useLocaleStore } from "../store/useLocaleStore";
import { usePreferencesStore } from "../store/usePreferencesStore";
import { useUseUpStore } from "../store/useUseUpStore";
import { AutoLoginAfterRegisterError, LoginFailedError, RegisterFailedError } from "./authErrors";
import { captureAttribution, getStoredAttribution } from "../utils/attribution";
import { dropKeptShopping } from "../utils/keptShopping";
import { clearSessionHints, readTermsUpdateHint, storeSessionHints } from "../auth/sessionHints";

const AuthContext = createContext<AuthState | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  // localStorage entries are a UI render hint to avoid a logged-out flash
  // on reload. The cookie is the real source of truth — the bootstrap
  // effect below reconciles by calling /api/users.
  const [userId, setUserId] = useState<number | null>(() => {
    const stored = window.localStorage.getItem("mealbot_user_id");
    return stored ? Number(stored) : null;
  });
  const [email, setEmail] = useState<string>(() => window.localStorage.getItem("mealbot_user_email") || "");
  const [onboardingCompleted, setOnboardingCompletedState] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_onboarding") === "true"
  );
  // Display preference, mirrored here like the other profile-derived render
  // hints so a leaf renderer can read it without a react-query subscription.
  // Defaults false everywhere, so a component rendered outside the provider (or
  // in a bare unit test) simply shows grams.
  const [showPieces, setShowPieces] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_show_pieces") === "true"
  );
  const [isDemo, setIsDemo] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_is_demo") === "true"
  );
  const [isAdmin, setIsAdmin] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_is_admin") === "true"
  );
  // Billing render hints (same pattern as isAdmin): avoid a wrong-copy flash of
  // the subscription banner on reload. Reconciled by the bootstrap /users call.
  const [subscriptionStatus, setSubscriptionStatus] = useState<string>(
    () => window.localStorage.getItem("mealbot_subscription_status") || "none"
  );
  const [currentPeriodEnd, setCurrentPeriodEnd] = useState<string | null>(
    () => window.localStorage.getItem("mealbot_current_period_end")
  );
  const [cancelAtPeriodEnd, setCancelAtPeriodEnd] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_cancel_at_period_end") === "true"
  );
  const [isSubscribed, setIsSubscribed] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_is_subscribed") === "true"
  );
  // Not persisted: it is somebody else's address, and until the profile loads the
  // hints above already read as "nothing to pay".
  const [householdAccessEmail, setHouseholdAccessEmail] = useState<string | null>(null);
  const [householdAccessLasts, setHouseholdAccessLasts] = useState(false);
  // Not persisted: the widget simply appears once the profile loads (it is
  // fixed-position, so there is no layout shift to avoid).
  const [canSendFeedback, setCanSendFeedback] = useState(false);
  // Not persisted either: the banner reads them, and its plain "subscribe"
  // variant is what shows for the one round-trip before the profile loads.
  const [trialRefused, setTrialRefused] = useState(false);
  const [trialAvailable, setTrialAvailable] = useState(true);
  // ponytail: no render hint, so someone whose App Store payment failed sees the
  // "subscribe" banner until the profile loads. Add one if that ever bothers anyone;
  // everybody else is hinted as subscribed and sees no banner.
  const [appleSubscription, setAppleSubscription] = useState<StoreSubscription | null>(null);
  const [googleSubscription, setGoogleSubscription] = useState<StoreSubscription | null>(null);
  const [storeProductIds, setStoreProductIds] = useState<string[]>([]);
  const [isComped, setIsComped] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_is_comped") === "true"
  );
  // Hinted like isComped: a comped account Stripe still bills gets a banner,
  // which must paint on first render rather than push the page down later.
  const [hasStripeCustomer, setHasStripeCustomer] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_has_stripe_customer") === "true"
  );
  // Seeded from the hint, defaulting TRUE when absent (unlike the flags above,
  // which default false). Two reasons: an optimistic default merely delays the
  // nag by one round-trip whereas a pessimistic one would flash "confirm your
  // email" at every verified user on every load; and seeding from the hint
  // means a returning UNVERIFIED user gets the banner on first paint instead of
  // having it shove the page down a round-trip later (CLS). The hint is only
  // written for the unverified case — see storeSessionHints.
  const [emailVerified, setEmailVerified] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_email_verified") !== "false"
  );
  // Seeded from the render hint for the same CLS reason as emailVerified; see
  // storeSessionHints. A missing locale in a hinted summary falls back to
  // English in the banner, and /users replaces the hint a round-trip later.
  const [termsUpdate, setTermsUpdate] = useState<TermsUpdate | null>(readTermsUpdateHint);
  // Seeded from a hint like showPieces, so a consenting user does not see the
  // consent checkbox flash under their diet chips for a round-trip (CLS).
  // Without the hint it starts false: asking is the safe default.
  const [healthConsent, setHealthConsent] = useState<boolean>(
    () => window.localStorage.getItem("mealbot_health_consent") === "true"
  );
  const [healthConsentAt, setHealthConsentAt] = useState<string | null>(null);
  // null = /config not yet resolved; boolean = resolved value. Using null
  // as the unresolved sentinel lets the UI avoid a flash of the wrong
  // copy (e.g. rendering the "closed alpha" notice for the 50-200ms
  // round-trip on deployments where registration is actually open).
  const [demoEnabled, setDemoEnabled] = useState<boolean | null>(null);
  const [registrationEnabled, setRegistrationEnabled] = useState<boolean | null>(null);
  // Whether the annual plan is offered (from /config). Defaults false so the paywall
  // shows monthly-only until config resolves — never a toggle that 400s on submit.
  const [annualBillingAvailable, setAnnualBillingAvailable] = useState<boolean>(false);
  const [householdsEnabled, setHouseholdsEnabled] = useState<boolean>(false);
  const queryClient = useQueryClient();

  // The profile the screens read, read again after a save and when the page is
  // back in view (useUserProfile), so a change made on another device reaches
  // a page left open. Its show_pieces wins over the copy above, which is the
  // render hint and what the last login or consent answer said.
  const { data: savedProfile } = useUserProfile(userId, { passive: true });
  const shownPieces = savedProfile?.show_pieces ?? showPieces;
  // applyProfile writes the same key at login; once the query has the
  // profile it is the source of truth, so this write follows it.
  useEffect(() => {
    if (savedProfile) window.localStorage.setItem("mealbot_show_pieces", String(savedProfile.show_pieces));
  }, [savedProfile]);

  // The account takes the language of the app it is open in, on load and on a
  // switch: emails are written from the account. A plan or a scan does not wait
  // for this, its own request names the language (authFetch). Keyed on the
  // stored value, not the profile, so a save that failed is tried again on the
  // next load or switch, not at once and for ever.
  const accountLanguage = savedProfile?.language;
  const appLanguage = ACCOUNT_LANGUAGE[useLocaleStore((s) => s.locale)];
  const { mutate: saveProfile } = useUpdateUserProfile();
  useEffect(() => {
    if (accountLanguage && accountLanguage !== appLanguage) saveProfile({ language: appLanguage });
  }, [accountLanguage, appLanguage, saveProfile]);

  const applyBilling = useCallback((profile: BillingProfile) => {
    // Defensive ?? / Boolean, so a pre-billing cached payload or a test mock
    // without these fields degrades to "not subscribed", not undefined.
    setSubscriptionStatus(profile.subscription_status ?? "none");
    setCurrentPeriodEnd(profile.current_period_end ?? null);
    setCancelAtPeriodEnd(Boolean(profile.cancel_at_period_end));
    setIsSubscribed(Boolean(profile.is_subscribed));
    setHouseholdAccessEmail(profile.household_access_email ?? null);
    setHouseholdAccessLasts(Boolean(profile.household_access_lasts));
    setIsComped(Boolean(profile.is_comped));
    setHasStripeCustomer(Boolean(profile.has_stripe_customer));
    setTrialRefused(Boolean(profile.trial_refused));
    setTrialAvailable(profile.trial_available ?? true);
    setAppleSubscription(profile.apple_subscription ?? null);
    setGoogleSubscription(profile.google_subscription ?? null);
    setStoreProductIds(offerFor(profile).ids);
  }, []);

  // A subscription is paid for, canceled or fixed on Stripe's page, which may be
  // open in another tab or on another device. The page left open took no notice:
  // it went on offering the trial, over a button that starts a second
  // subscription. Each newly read copy is applied once, during render and not in
  // an effect, so no frame shows the old state; refreshProfile and the login
  // answers write the same state directly. (Guarded: a payload without the field
  // says nothing about it.)
  const [seenProfile, setSeenProfile] = useState<UserProfile>();
  if (savedProfile && savedProfile !== seenProfile) {
    setSeenProfile(savedProfile);
    if (savedProfile.subscription_status) applyBilling(savedProfile);
  }

  const applyProfile = useCallback((profile: AuthLoginResponse, demoFlag: boolean) => {
    setUserId(profile.id);
    setEmail(profile.email);
    setIsDemo(demoFlag);
    setIsAdmin(Boolean(profile.is_admin));
    setOnboardingCompletedState(profile.onboarding_completed);
    setShowPieces(Boolean(profile.show_pieces));
    window.localStorage.setItem("mealbot_show_pieces", String(Boolean(profile.show_pieces)));
    applyBilling(profile);
    setCanSendFeedback(Boolean(profile.can_send_feedback));
    // `?? true` so a payload predating this field (or a test mock without it)
    // reads as verified rather than nagging someone who has nothing to do.
    setEmailVerified(profile.email_verified ?? true);
    setTermsUpdate(profile.terms_update ?? null);
    const consent = Boolean(profile.health_consent);
    setHealthConsent(consent);
    // The consent on record, current or not: Settings offers to withdraw it.
    setHealthConsentAt(profile.health_consent_at ?? null);
    window.localStorage.setItem("mealbot_health_consent", String(consent));
    // The landing page's login/register/demo modals write these same hints
    // before handing off to /app — see auth/sessionHints.ts for why that
    // matters (this provider's bootstrap only reconciles when a hint exists).
    storeSessionHints(profile, demoFlag);
  }, [applyBilling]);

  const clearLocal = useCallback(() => {
    setUserId(null);
    setEmail("");
    setIsDemo(false);
    setIsAdmin(false);
    setOnboardingCompletedState(false);
    setShowPieces(false);
    window.localStorage.removeItem("mealbot_show_pieces");
    setSubscriptionStatus("none");
    setCurrentPeriodEnd(null);
    setCancelAtPeriodEnd(false);
    setIsSubscribed(false);
    setHouseholdAccessEmail(null);
    setHouseholdAccessLasts(false);
    setIsComped(false);
    setHasStripeCustomer(false);
    setTrialRefused(false);
    setTrialAvailable(true);
    setAppleSubscription(null);
    setStoreProductIds([]);
    setCanSendFeedback(false);
    setEmailVerified(true);
    setTermsUpdate(null);
    setHealthConsent(false);
    setHealthConsentAt(null);
    window.localStorage.removeItem("mealbot_health_consent");
    // AskBeforeAi's yes: its text says that signing out takes it back, and the
    // privacy policy that what we keep on the device is cleared then.
    window.localStorage.removeItem("mealbot_ai_yes");
    // The step reached in each recipe: "cookmode:…", one key per dish.
    const kept = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i));
    for (const key of kept) {
      if (key?.startsWith("cookmode:")) window.localStorage.removeItem(key);
    }
    dropKeptShopping();
    clearSessionHints();

    // Prevent cross-account leakage: drop cached server data and reset
    // the persisted preferences store to defaults. Component-local state
    // (e.g. App's openedPlan) is cleared via the userId-keyed remount in App.tsx.
    queryClient.clear();
    // Reset in-memory state first; clearStorage() last so the persist
    // middleware's reset write doesn't immediately re-populate the entry.
    usePreferencesStore.getState().reset();
    void usePreferencesStore.persist.clearStorage();
    // The New forms' use-up chips name this account's fridge food.
    useUseUpStore.getState().reset();
  }, [queryClient]);

  const refreshProfile = useCallback(async (): Promise<AuthLoginResponse | null> => {
    // Re-sync billing state after a Stripe redirect. The webhook that flips the
    // subscription can land just after the browser returns, so callers may retry.
    // Swallow network blips: callers use `void refreshProfile()`, so a throw
    // would surface as an unhandled rejection.
    try {
      const r = await authFetch("/users");
      if (!r?.ok) return null;
      const profile = (await r.json()) as AuthLoginResponse;
      if (profile && typeof profile.id === "number" && typeof profile.email === "string") {
        applyProfile(profile, Boolean(profile.is_demo));
        return profile;
      }
    } catch {
      // Transient failure — leave the current (hinted) state in place.
    }
    return null;
  }, [applyProfile]);

  // Which features this server offers. An answer that does not come leaves the
  // demo, the annual price and households hidden, but not the sign-up: as on the
  // landing page, it is closed only when the server says so.
  const readConfig = useCallback(async (): Promise<boolean> => {
    try {
      const r = await authFetch("/config");
      if (r?.ok) {
        const data = (await r.json()) as {
          demo_mode?: boolean;
          registration_enabled?: boolean;
          annual_billing_available?: boolean;
          households_enabled?: boolean;
        } | null;
        setDemoEnabled(Boolean(data?.demo_mode));
        setRegistrationEnabled(Boolean(data?.registration_enabled));
        setAnnualBillingAvailable(Boolean(data?.annual_billing_available));
        setHouseholdsEnabled(Boolean(data?.households_enabled));
        return true;
      }
    } catch {
      // No answer, or one that is not ours.
    }
    setRegistrationEnabled((known) => known ?? true);
    return false;
  }, []);

  useEffect(() => {
    // Capture first-touch acquisition attribution as early as possible, before
    // any navigation drops the landing URL's ?utm_* params. No-op once stored.
    captureAttribution();

    // Read both until the server answers: the app also opens without a signal
    // (public/sw.js), and stays open when the signal is back. With a userId
    // hint the profile says whether the cookie still holds: authFetch handles a
    // 401 via refresh, and if both fail it dispatches mealbot:logout, which
    // clears the UI state and the hint.
    let timer: number | undefined;
    let left = false;
    const read = async (haveConfig: boolean, haveProfile: boolean) => {
      const [config, profile] = await Promise.all([
        haveConfig || readConfig(),
        haveProfile || !window.localStorage.getItem("mealbot_user_id") || refreshProfile().then(Boolean),
      ]);
      if (!left && !(config && profile)) timer = window.setTimeout(() => void read(config, profile), 10_000);
    };
    void read(false, false);
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, [readConfig, refreshProfile]);

  const resendVerification = useCallback(async (): Promise<void> => {
    await resendVerificationEmail();
    // The server answers the same for an address already confirmed and sends
    // nothing; the profile says which it was, and the banner goes if so.
    await refreshProfile();
  }, [refreshProfile]);

  // The link is often confirmed in another browser (an ad opens in Facebook's
  // own, the mail in the phone's). Coming back here must notice, or the banner
  // keeps asking and every "generate" looks locked until a reload.
  useEffect(() => {
    if (userId === null || emailVerified) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") void refreshProfile();
    };
    document.addEventListener("visibilitychange", onReturn);
    return () => document.removeEventListener("visibilitychange", onReturn);
  }, [userId, emailVerified, refreshProfile]);

  const acceptTerms = useCallback(
    async (version: string): Promise<void> => {
      try {
        const profile = await acceptTermsVersion(version);
        applyProfile(profile, Boolean(profile.is_demo));
      } catch (err) {
        // Stale: the server wants a newer version. Re-read the profile so the
        // banner shows the summary actually being asked about, then let the
        // banner say why it changed under the user's cursor.
        if (err instanceof TermsVersionStaleError) await refreshProfile();
        throw err;
      }
    },
    [applyProfile, refreshProfile],
  );

  const grantHealthConsent = useCallback(async (): Promise<void> => {
    try {
      const profile = await grantHealthConsentRequest(HEALTH_CONSENT_VERSION);
      applyProfile(profile, Boolean(profile.is_demo));
      // The household shows a member's profile only with a current consent.
      void queryClient.invalidateQueries({ queryKey: ['household'] });
    } catch (err) {
      if (err instanceof HealthConsentStaleError) await refreshProfile();
      throw err;
    }
  }, [applyProfile, refreshProfile, queryClient]);

  const withdrawHealthConsent = useCallback(async (): Promise<void> => {
    const profile = await withdrawHealthConsentRequest();
    applyProfile(profile, Boolean(profile.is_demo));
    // Saved plans just lost their diets and allergens on the server; drop the
    // cached copies so nothing on screen still claims them.
    await queryClient.invalidateQueries();
  }, [applyProfile, queryClient]);

  const setOnboardingCompleted = (value: boolean) => {
    setOnboardingCompletedState(value);
    if (value) {
      window.localStorage.setItem("mealbot_onboarding", "true");
    } else {
      window.localStorage.removeItem("mealbot_onboarding");
    }
  };

  // First run ends when the person picks a way in on Welcome. Here at once, so
  // Welcome goes as its choice opens; the server's copy follows. A save that
  // fails takes the flag back: the server still says first run, so Welcome
  // shows again the next time Today has nothing to show, a retry for free.
  const completeOnboarding = useCallback(() => {
    setOnboardingCompleted(true);
    updateUserProfile({ onboarding_completed: true }).catch((err: unknown) => {
      // Welcome comes back on the next empty Today; the warning explains why.
      console.warn("Saving onboarding_completed failed:", err);
      setOnboardingCompleted(false);
    });
  }, []);

  const login = useCallback(async (newEmail: string, password: string): Promise<void> => {
    const resp = await authFetch("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: newEmail, password }),
    });
    if (!resp.ok) throw new LoginFailedError(resp.status);
    const profile = (await resp.json()) as AuthLoginResponse;
    // Trust the server's is_demo (same call shape as bootstrap above) so all
    // three entry paths — bootstrap, login, loginDemo — use the same source
    // of truth. /auth/login never produces a demo account today, but this
    // keeps future endpoint changes from quietly desyncing the UI flag.
    applyProfile(profile, Boolean(profile.is_demo));
  }, [applyProfile]);

  const register = useCallback(async (
    newEmail: string,
    password: string,
    // The user's actual checkbox state, not a constant — see redeemInvite.
    acceptTerms: boolean,
  ): Promise<void> => {
    // POST /users/register returns 201 with a plain message, not a token, so
    // we auto-login immediately after so the UI lands on an authenticated
    // session without a second user interaction.
    const resp = await authFetch("/users/register", {
      method: "POST",
      // Replay the first-touch attribution captured on landing so the signup is
      // traceable to its campaign. Absent keys are simply omitted (→ NULL).
      body: JSON.stringify({
        email: newEmail,
        password,
        accept_terms: acceptTerms,
        ...getStoredAttribution(),
      }),
    });
    if (!resp.ok) {
      // 403 when registration_enabled flipped server-side between /config
      // and submit; 4xx for duplicate email / weak password (backend
      // rejects per its own rules); 429 for the per-IP limits.
      throw new RegisterFailedError(resp.status);
    }
    // Distinguish a login-phase failure from a register-phase failure so
    // the caller can tell the user "your account was created, just sign
    // in" instead of "registration failed" (which would prompt them to
    // try again and hit a 409).
    try {
      await login(newEmail, password);
    } catch (err) {
      throw new AutoLoginAfterRegisterError(err);
    }
  }, [login]);

  const registerViaInvite = useCallback(
    async (
      token: string,
      newEmail: string,
      password: string,
      acceptTerms: boolean,
    ): Promise<void> => {
      // Redeem the invite (201, message-only) then auto-login so the invitee
      // lands in an authenticated session — frictionless beta onboarding, unlike
      // password-reset which deliberately does NOT log in. A login-phase failure
      // is wrapped so the caller can say "account created, just sign in".
      await redeemInvite(token, newEmail, password, acceptTerms);
      try {
        await login(newEmail, password);
      } catch (err) {
        throw new AutoLoginAfterRegisterError(err);
      }
    },
    [login],
  );

  const loginDemo = useCallback(async (): Promise<void> => {
    const resp = await authFetch("/auth/demo", { method: "POST" });
    if (!resp.ok) throw new Error(`Demo session failed: ${resp.status}`);
    const profile = (await resp.json()) as AuthLoginResponse;
    applyProfile(profile, Boolean(profile.is_demo));
  }, [applyProfile]);

  const logout = useCallback(async (): Promise<void> => {
    // Fire-and-forget server-side revocation. If the server is unreachable
    // or returns 401, the local clear below still runs — the user must not
    // get trapped in a "can't log out" UI state.
    try {
      await authFetch("/auth/logout", { method: "POST" });
    } catch (err) {
      console.warn("Server-side logout failed:", err);
    }
    clearLocal();
  }, [clearLocal]);

  useEffect(() => {
    // Force-logout signal from authFetch (refresh dead). We only clear the
    // local UI state — NOT call logout() — because the server cookies are
    // already gone, and recursing into POST /auth/logout would just race
    // another 401 → refresh → dispatch cycle.
    const handleForceLogout = () => clearLocal();
    window.addEventListener("mealbot:logout", handleForceLogout);
    return () => window.removeEventListener("mealbot:logout", handleForceLogout);
  }, [clearLocal]);

  // A gate refused something (api.ts, authFetch): the consent or verification
  // state this tab shows may be out of date, so re-read it from the server.
  useEffect(() => {
    const onForbidden = () => {
      if (userId !== null) void refreshProfile();
    };
    window.addEventListener("mealbot:forbidden", onForbidden);
    return () => window.removeEventListener("mealbot:forbidden", onForbidden);
  }, [userId, refreshProfile]);

  return (
    <AuthContext.Provider value={{ userId, email, onboardingCompleted, showPieces: shownPieces, isDemo, isAdmin, demoEnabled, registrationEnabled, annualBillingAvailable, householdsEnabled, subscriptionStatus, currentPeriodEnd, cancelAtPeriodEnd, isSubscribed, householdAccessEmail, householdAccessLasts, isComped, hasStripeCustomer, trialRefused, trialAvailable, appleSubscription, googleSubscription, storeProductIds, canSendFeedback, emailVerified, termsUpdate, acceptTerms, healthConsent, healthConsentAt, grantHealthConsent, withdrawHealthConsent, resendVerification, login, logout, completeOnboarding, loginDemo, register, registerViaInvite, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

// Custom hook with strict null-checking
// alternative fix is to move this to useAuth.ts
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
}

/**
 * The "show pieces instead of grams" display preference.
 *
 * Provider-TOLERANT, unlike useAuth: ingredient lists are leaf renderers that
 * appear in isolated unit tests and in surfaces mounted outside AuthProvider.
 * No provider means "preference unknown", which must degrade to grams — always
 * the correct rendering — rather than throwing.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useShowPieces(): boolean {
  return useContext(AuthContext)?.showPieces ?? false;
}
