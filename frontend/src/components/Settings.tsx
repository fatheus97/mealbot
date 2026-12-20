import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useHousehold, useStaples, useUpdateUserProfile, useUserProfile, useWhitelist } from "../hooks/useServerState";
import { downloadMyData } from "../api";
import { buildContext } from "../feedback/context";
import { useI18n, type TranslationKey } from "../i18n";
import { formatDate, languageAfterIn, localizedName } from "../i18n/localeFormat";
import { Trans } from "../i18n/Trans";
import {
  cameFrom,
  navigate,
  openSettings,
  pathFor,
  useSettingsSection,
  useView,
  type SettingsSection,
} from "../navigation/view";
import { LOCALE_NAMES, UI_LOCALES, useLocaleStore } from "../store/useLocaleStore";
import type { FeedbackContext, MeasurementSystem } from "../types";
import { preferencesFromProfile } from "../utils/preferences";
import { ChangeEmailModal } from "./auth/ChangeEmailModal";
import { SubscriptionSettings } from "./billing/SubscriptionSettings";
import { useSubscriptionSummary } from "./billing/subscriptionView";
import { inApp } from "../appstore/mealbotStore";
import { ChangePasswordModal } from "./auth/ChangePasswordModal";
import { DeleteAccountModal } from "./auth/DeleteAccountModal";
import { FeedbackModal } from "./FeedbackModal";
import { HealthConsentSettings } from "./HealthConsentSettings";
import { HouseholdSettings } from "./HouseholdSettings";
import { InfoHint } from "./InfoHint";
import { PantryStaples } from "./PantryStaples";
import { PreferencesForm, type PreferenceField, type PreferencesFormValues } from "./PreferencesForm";
import { useSaveTracker } from "../hooks/useSaveTracker";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";
import { comparableText } from "../utils/comparableText";

type Group = "cooking" | "account" | "app";

interface Section {
  key: SettingsSection;
  group: Group;
  title: string;
  /** The desktop pane's heading, where the board words it apart from the nav. */
  heading?: string;
  /** Its state in one line, under its row in the phone index. */
  summary: string;
  description?: ReactNode;
  body: ReactNode;
}

const GROUPS: [Group, TranslationKey][] = [
  ["cooking", "settings.group.cooking"],
  ["account", "settings.group.account"],
  ["app", "settings.group.app"],
];

const UNIT_SUMMARIES: Record<MeasurementSystem, TranslationKey> = {
  metric: "settings.summary.unitsMetric",
  imperial: "settings.summary.unitsImperial",
  none: "settings.summary.unitsNone",
};

// The mutation scopes of the saves made here: preferences, pantry staples, the
// household diets. Not every mutation: a plan still generating must not hold
// up a logout.
const SETTINGS_SAVES = ["userProfile", "staples", "dietaryProfile"];
// The longest a logout waits for them: a save that hangs must not trap the
// user in a session they asked to leave.
const LOGOUT_WAIT_MS = 10_000;

/** Resolves once no Settings save is out or queued, or after `ms`. */
function settingsSaved(client: QueryClient, ms: number): Promise<void> {
  const pending = () =>
    client.isMutating({ predicate: (m) => SETTINGS_SAVES.includes(m.options.scope?.id ?? "") }) > 0;
  return new Promise((resolve) => {
    if (!pending()) {
      resolve();
      return;
    }
    const done = () => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const stop = client.getMutationCache().subscribe(() => {
      if (!pending()) done();
    });
    const timer = setTimeout(done, ms);
  });
}

/**
 * Účet a nastavení (boards P-Settings, D-Settings). A phone shows an index of
 * the sections, each opening as its own screen; a desktop shows the section
 * nav beside the open section. The section is in the URL
 * (`/app/settings/<section>`), so a phone's back button returns to the index.
 *
 * Every section stays mounted and is only hidden, as the screens around it
 * are. A setting saves the moment it changes (preferences, pantry staples,
 * the household's diets), with its state shown beside it: there is no Save
 * button to scroll to, and a logout waits for any save still out. Actions keep
 * their own buttons: email, password, export, delete, invites.
 */
export function Settings() {
  const {
    userId,
    email,
    isDemo,
    canSendFeedback,
    isComped,
    appleSubscription,
    householdsEnabled,
    healthConsent,
    healthConsentAt,
    logout,
  } = useAuth();
  const { t, tn, locale } = useI18n();
  const setLocale = useLocaleStore((s) => s.setLocale);
  const isMobile = useIsMobile();
  const titleId = useId();
  const householdShown = householdsEnabled && !isDemo;
  const noReward = isComped || Boolean(appleSubscription) || inApp();

  const { data: profile, isLoading } = useUserProfile(userId);
  const { data: staples } = useStaples(userId);
  const { data: household } = useHousehold(userId, householdShown);
  // To name the stored country and language in the UI language.
  const { data: countries } = useWhitelist("/countries");
  const { data: languages } = useWhitelist("/languages");
  const mutation = useUpdateUserProfile();
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const { saving, track } = useSaveTracker();
  // The last change's field and how its save went, shown in that field's
  // group. A KEY state, not a sentence: it follows a later language switch.
  const [prefsStatus, setPrefsStatus] = useState<{
    at: PreferenceField;
    state: "saving" | "saved" | "failed";
  } | null>(null);
  // Where the form was opened from, taken once at that moment.
  const [feedbackContext, setFeedbackContext] = useState<FeedbackContext | null>(null);
  const [showChangeEmail, setShowChangeEmail] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const subscriptionSummary = useSubscriptionSummary(profile?.subscription_plan);

  const handleExport = async () => {
    setExportError(null);
    setExporting(true);
    try {
      await downloadMyData({
        rateLimited: t("settings.exportRateLimited"),
        fallback: t("settings.exportFailed"),
      });
    } catch (err) {
      setExportError(err instanceof Error ? err.message : t("settings.exportFailed"));
    } finally {
      setExporting(false);
    }
  };

  const initial = profile ? preferencesFromProfile(profile) : null;
  // The form reads its values once, on mount. It starts again from the
  // server's values whenever they change from elsewhere (another device, a
  // refetch on focus), so an untouched copy never shows stale values. Not for
  // its own saves: while they run, each refetch lacks the changes still on
  // their way, and the last one brings back what the form already shows (it
  // can render after the save has settled). A restart would wipe a change, and
  // the focus with the control.
  const initialText = initial ? comparableText(initial) : null;
  const [form, setForm] = useState({ base: initialText, version: 0 });
  // What the form shows since its last change, null since it last started.
  const [formShows, setFormShows] = useState<string | null>(null);
  if (initialText !== form.base) {
    const own = saving || initialText === formShows;
    setForm({ base: initialText, version: own ? form.version : form.version + 1 });
    if (!own) setFormShows(null);
  }

  // Every change saves at once, and only the fields it changed: a stored
  // value the whitelist no longer has (the form flags it) is never sent along
  // with a switch. The PATCHes run one at a time (the mutation's scope).
  const handleChange = (change: Partial<PreferencesFormValues>, values: PreferencesFormValues) => {
    const at = Object.keys(change)[0] as PreferenceField;
    setPrefsStatus({ at, state: "saving" });
    setFormShows(comparableText(values));
    const { country, ...rest } = change;
    // The backend treats default_day_layout [] as "clear", country "" as none.
    track(mutation.mutateAsync(country === undefined ? rest : { ...rest, country: country || null }), (failure) => {
      setPrefsStatus((status) => status && { ...status, state: failure ? "failed" : "saved" });
      // A change that did not save is not stored: show what is. The profile
      // has been refetched by then (the mutation's onSettled).
      if (failure) {
        setForm((current) => ({ ...current, version: current.version + 1 }));
        setFormShows(null);
      }
    });
  };

  const all: (Section & { shown: boolean })[] = [
    {
      key: "preferences",
      group: "cooking",
      shown: true,
      title: t("settings.section.preferences"),
      // The stored values are English names ("Czech"): the summary names them
      // in the UI language ("Česko, recepty v češtině, metrické jednotky").
      summary: initial
        ? [
            initial.country && localizedName(countries, initial.country, "region", locale),
            t("settings.summary.recipesIn", {
              language: languageAfterIn(localizedName(languages, initial.language, "language", locale), locale),
            }),
            t(UNIT_SUMMARIES[initial.measurement_system]),
          ]
            .filter(Boolean)
            .join(", ")
        : "",
      description: t("settings.preferencesText"),
      body: (
        <>
          {isLoading && <p className={styles.note}>{t("settings.loading")}</p>}
          {initial && (
            <PreferencesForm
              key={form.version}
              initialValues={initial}
              onChange={handleChange}
              statusAt={prefsStatus?.at}
              status={
                prefsStatus &&
                (prefsStatus.state === "failed" ? (
                  <span className={styles.error}>{t("settings.saveFailed")}</span>
                ) : (
                  <span className={prefsStatus.state === "saved" ? styles.ok : undefined}>
                    {t(prefsStatus.state === "saved" ? "settings.saved" : "prefs.saving")}
                  </span>
                ))
              }
            />
          )}
        </>
      ),
    },
    {
      key: "pantry",
      group: "cooking",
      shown: true,
      title: t("settings.section.pantry"),
      heading: t("staples.title"),
      summary: staples ? tn("settings.summary.pantry", staples.length) : "",
      body: <PantryStaples />,
    },
    {
      key: "household",
      group: "cooking",
      shown: householdShown,
      title: t("household.title"),
      summary: household ? tn("settings.summary.household", household.members.length) : "",
      description: t("household.hint"),
      body: <HouseholdSettings />,
    },
    {
      key: "health",
      group: "cooking",
      shown: true,
      title: t("settings.section.health"),
      // A consent on record to an older text is not one the planner uses.
      summary: healthConsent
        ? healthConsentAt
          ? t("settings.summary.healthOn", { date: formatDate(healthConsentAt, locale) })
          : t("settings.summary.healthGiven")
        : healthConsentAt
          ? t("settings.summary.healthRenew")
          : t("settings.summary.healthNone"),
      body: <HealthConsentSettings />,
    },
    {
      // Hidden for demo sessions: the address is server-generated, the
      // account is deleted within hours, and a demo password is a random
      // value nobody knows, so both changes could only ever fail.
      key: "account",
      group: "account",
      shown: !isDemo,
      title: t("settings.section.account"),
      summary: email ? t("settings.summary.account", { email }) : "",
      body: (
        <div className={styles.stack}>
          <h3 className={ui.eyebrow}>{t("settings.emailAddress")}</h3>
          <p className={styles.wrap}>{email}</p>
          {/* The hint warns BEFORE the action: the change dialog mentions
              neither the lockout nor the sign-out until it has happened. */}
          <div className={styles.inline}>
            <button type="button" onClick={() => setShowChangeEmail(true)} className={ui.secondary}>
              {t("settings.changeEmail")}
            </button>
            <InfoHint label={t("settings.changeEmailHintLabel")} text={t("settings.changeEmailHint")} />
          </div>
          <div>
            <button type="button" onClick={() => setShowChangePassword(true)} className={ui.secondary}>
              {t("settings.changePassword")}
            </button>
          </div>
        </div>
      ),
    },
    {
      // The banner's state and button (subscriptionView.ts). Shown to demo
      // and comped accounts too, which read their state with no button
      // (unless Stripe still bills a comped one: then the Portal, to cancel).
      key: "subscription",
      group: "account",
      shown: true,
      title: t("settings.section.subscription"),
      summary: subscriptionSummary,
      body: <SubscriptionSettings plan={profile?.subscription_plan} />,
    },
    {
      // Hidden for demo sessions like the account above: a demo account has
      // no password to re-verify, holds nothing worth exporting and is swept
      // within the hour, so both endpoints would only ever refuse it. Export
      // sits ABOVE delete: it is the thing to have done before the other
      // becomes irreversible.
      key: "data",
      group: "account",
      shown: !isDemo,
      title: t("settings.yourData"),
      summary: t("settings.summary.data"),
      body: (
        <div className={styles.stack}>
          <div>
            <button type="button" onClick={() => void handleExport()} disabled={exporting} className={ui.secondary}>
              {exporting ? t("settings.exporting") : t("settings.exportData")}
            </button>
          </div>
          {/* Reserved, so delete does not slide away from under the cursor
              when an export fails (CLS, .claude/rules/frontend.md). */}
          <div className={styles.status}>
            {exportError && (
              <p role="alert" className={styles.error}>
                {exportError}
              </p>
            )}
          </div>
          <div>
            <button type="button" onClick={() => setShowDeleteAccount(true)} className={ui.danger}>
              {t("settings.deleteAccount")}
            </button>
          </div>
        </div>
      ),
    },
    {
      // For whoever the bubble shows for (the server's FEEDBACK_AUDIENCE). It
      // opens the bubble's own form (Q64).
      key: "feedback",
      group: "app",
      shown: canSendFeedback,
      title: t("settings.section.feedback"),
      // The reward comes off our invoice: free access has none, and Apple's is not
      // ours. In the iPhone app nothing is said about what a web subscription costs.
      summary: t(noReward ? "settings.summary.feedbackNoReward" : "settings.summary.feedback"),
      description: noReward ? undefined : t("settings.feedbackHintText"),
      body: (
        <div>
          <button type="button" onClick={() => setFeedbackContext(buildContext(null, locale))} className={ui.secondary}>
            {t("settings.sendFeedback")}
          </button>
        </div>
      ),
    },
    {
      key: "language",
      group: "app",
      shown: true,
      title: t("settings.section.language"),
      summary: LOCALE_NAMES[locale],
      // The app's text is this browser's (useLocaleStore, as the login
      // screen's picker and the static pages read it); what plans are written
      // in is the account's, under Preferences. Nothing ties the two after
      // sign-up, so the text says where the other one is.
      description: (
        <Trans
          k="lang.hint"
          nodes={{
            preferences: (
              <a
                href={`${pathFor("account")}/preferences`}
                // A modified click is the browser's: a new tab or window.
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  openSettings("preferences", { replace: !isMobile });
                }}
                className={styles.link}
              >
                {t("lang.hint.preferencesLink")}
              </a>
            ),
          }}
        />
      ),
      body: (
        <div role="radiogroup" aria-label={t("settings.section.language")} className={`${styles.choices} ${styles.languages}`}>
          {/* Each language named in itself, as in the login screen's picker:
              whoever needs this control may not read the current one. */}
          {UI_LOCALES.map((code) => (
            <label key={code} lang={code} className={`${styles.choice} ${styles.language}`}>
              <input
                type="radio"
                name="app-language"
                value={code}
                checked={locale === code}
                onChange={() => setLocale(code)}
                className={ui.srOnly}
              />
              <span className={styles.choiceTitle}>{LOCALE_NAMES[code]}</span>
            </label>
          ))}
        </div>
      ),
    },
  ];
  const sections = all.filter((section) => section.shown);

  const asked = useSettingsSection();
  const open = sections.find((section) => section.key === asked) ?? null;
  // A desktop always shows a section, the first when the URL names none.
  const shown = isMobile ? open : (open ?? sections[0]);

  // Phone focus, as in the cookbook: a section opens on its Back, and the
  // index returns to the row it left. Coming in from another screen, the
  // control that opened Settings is gone with the top bar, so focus goes to
  // Back too. A page opened at this address in a new tab starts at the top;
  // a reload keeps history.state, so it counts as coming in and focuses Back.
  const visible = useView() === "account";
  const backRef = useRef<HTMLButtonElement>(null);
  const indexRef = useRef<HTMLDivElement>(null);
  const left = useRef<SettingsSection | null>(null);
  const openKey = open?.key ?? null;
  const shownKey = shown?.key;
  useEffect(() => {
    if (isMobile && visible) {
      if (openKey) backRef.current?.focus({ preventScroll: true });
      else if (left.current) {
        indexRef.current
          ?.querySelector<HTMLElement>(`[data-section="${left.current}"]`)
          ?.focus({ preventScroll: true });
      } else if (cameFrom()) backRef.current?.focus({ preventScroll: true });
    } else if (!isMobile && visible && left.current && left.current !== openKey) {
      // A desktop keeps the nav button that switched sections focused. A link
      // inside a section (App language's "Preferences") hides with it, and
      // the focus would drop to the page: it goes to the section opened.
      const active = document.activeElement;
      if (!active || active === document.body || active.closest("[hidden]")) {
        document.getElementById(`${titleId}-${shownKey}`)?.focus({ preventScroll: true });
      }
    }
    left.current = openKey;
  }, [openKey, isMobile, visible, titleId, shownKey]);

  // Back from the index leaves Settings for where it came from; a deep link
  // has nowhere in the app to step back to, so it goes to Today.
  const leave = () => (cameFrom() ? window.history.back() : navigate("today", { replace: true }));
  // Back from a section: the index it was opened from, or the index put in
  // its place when the section was reached another way.
  const backToIndex = () => (cameFrom() === "account" ? window.history.back() : openSettings(null, { replace: true }));

  const logoutButton = (
    <button
      type="button"
      // Every change saves as it is made, but a save still out, or queued
      // behind one, would go with the session: the logout waits for it.
      onClick={() => {
        setLeaving(true);
        void settingsSaved(queryClient, LOGOUT_WAIT_MS).then(logout);
      }}
      disabled={leaving}
      className={`${ui.secondary} ${styles.logout}`}
    >
      {t("auth.logout")}
    </button>
  );

  return (
    <section aria-labelledby={titleId} className={styles.screen}>
      {isMobile ? (
        <div className={ui.subBar}>
          <button
            ref={backRef}
            type="button"
            onClick={open ? backToIndex : leave}
            aria-label={open ? t("settings.backToIndex") : t("settings.back")}
            className={ui.iconButton}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <h2 id={titleId} className={ui.subTitle}>
            {open ? open.title : t("nav.account")}
          </h2>
        </div>
      ) : (
        <header>
          {email && <p className={ui.eyebrow}>{email}</p>}
          <h1 id={titleId} className={styles.title}>
            {t("nav.account")}
          </h1>
        </header>
      )}

      {isMobile && !open && (
        <div ref={indexRef} className={styles.index}>
          {GROUPS.map(([group, label]) => {
            const rows = sections.filter((section) => section.group === group);
            if (rows.length === 0) return null;
            return (
              <Fragment key={group}>
                <h3 className={`${ui.eyebrow} ${styles.group}`}>{t(label)}</h3>
                <div className={styles.rows}>
                  {rows.map((section) => (
                    <button
                      key={section.key}
                      type="button"
                      data-section={section.key}
                      onClick={() => openSettings(section.key)}
                      className={styles.row}
                    >
                      <span className={styles.rowText}>
                        <span className={styles.rowTitle}>{section.title}</span>
                        {/* A space for the row's accessible name ("Spíž 5 položek");
                            a blank between flex items takes no room. */}{" "}
                        <span className={styles.rowSummary}>{section.summary}</span>
                      </span>
                      <span aria-hidden="true" className={styles.chevron}>
                        ›
                      </span>
                    </button>
                  ))}
                </div>
              </Fragment>
            );
          })}
          {logoutButton}
        </div>
      )}

      <div className={isMobile ? undefined : styles.layout}>
        {!isMobile && (
          <div className={styles.nav}>
            <nav aria-label={t("settings.sections")} className={styles.navList}>
              {sections.map((section) => (
                <button
                  key={section.key}
                  type="button"
                  aria-current={section.key === shown?.key ? "page" : undefined}
                  onClick={() => openSettings(section.key, { replace: true })}
                  className={styles.navItem}
                >
                  {section.title}
                </button>
              ))}
            </nav>
            {logoutButton}
          </div>
        )}
        {sections.map((section) => (
          // The plain wrapper carries `hidden`: a class that sets `display`
          // would outrank the attribute.
          <div key={section.key} hidden={section.key !== shown?.key} className={isMobile ? undefined : styles.paneSlot}>
            <div className={isMobile ? styles.sheet : styles.pane}>
              {!isMobile && (
                <h2 id={`${titleId}-${section.key}`} tabIndex={-1} className={styles.paneTitle}>
                  {section.heading ?? section.title}
                </h2>
              )}
              {section.description && <p className={styles.paneText}>{section.description}</p>}
              {section.body}
            </div>
          </div>
        ))}
      </div>

      {feedbackContext && (
        <FeedbackModal page="settings" context={feedbackContext} onClose={() => setFeedbackContext(null)} />
      )}
      {showChangeEmail && <ChangeEmailModal onClose={() => setShowChangeEmail(false)} />}
      {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}
      {showDeleteAccount && <DeleteAccountModal onClose={() => setShowDeleteAccount(false)} />}
    </section>
  );
}
