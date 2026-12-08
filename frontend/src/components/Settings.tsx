import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useHousehold, useStaples, useUpdateUserProfile, useUserProfile } from "../hooks/useServerState";
import { downloadMyData } from "../api";
import { buildContext } from "../feedback/context";
import { useI18n, type TranslationKey } from "../i18n";
import { formatDate } from "../i18n/localeFormat";
import {
  cameFrom,
  navigate,
  openSettings,
  useSettingsSection,
  useView,
  type SettingsSection,
} from "../navigation/view";
import { LOCALE_NAMES, UI_LOCALES, useLocaleStore } from "../store/useLocaleStore";
import type { FeedbackContext, MeasurementSystem } from "../types";
import { preferencesFromProfile } from "../utils/preferences";
import { ChangeEmailModal } from "./auth/ChangeEmailModal";
import { ChangePasswordModal } from "./auth/ChangePasswordModal";
import { ConfirmDialog } from "./ConfirmDialog";
import { DeleteAccountModal } from "./auth/DeleteAccountModal";
import { FeedbackModal } from "./FeedbackModal";
import { HealthConsentSettings } from "./HealthConsentSettings";
import { HouseholdSettings } from "./HouseholdSettings";
import { InfoHint } from "./InfoHint";
import { PantryStaples } from "./PantryStaples";
import { PreferencesForm, type PreferencesFormValues } from "./PreferencesForm";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";

type Group = "cooking" | "account" | "app";

interface Section {
  key: SettingsSection;
  group: Group;
  title: string;
  /** Its state in one line, under its row in the phone index. */
  summary: string;
  description?: string;
  body: ReactNode;
}

const GROUPS: [Group, TranslationKey][] = [
  ["cooking", "settings.group.cooking"],
  ["account", "settings.group.account"],
  ["app", "settings.group.app"],
];

/** The form's values with their keys in one order, so two copies compare as text. */
const canonical = (values: PreferencesFormValues) => JSON.stringify(values, Object.keys(values).sort());

const UNIT_LABELS: Record<MeasurementSystem, TranslationKey> = {
  metric: "prefs.unitsMetric",
  imperial: "prefs.unitsImperial",
  none: "prefs.unitsNone",
};

/**
 * Účet a nastavení (boards P-Settings, D-Settings). A phone shows an index of
 * the sections, each opening as its own screen; a desktop shows the section
 * nav beside the open section. The section is in the URL
 * (`/app/settings/<section>`), so a phone's back button returns to the index.
 *
 * Every section stays mounted and is only hidden, as the screens around it
 * are: unsaved pantry staples or preferences survive a trip to another
 * section, which is why the old popup's discard dialog is gone.
 */
export function Settings() {
  const {
    userId,
    email,
    isDemo,
    canSendFeedback,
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

  const { data: profile, isLoading } = useUserProfile(userId);
  const { data: staples } = useStaples(userId);
  const { data: household } = useHousehold(userId, householdShown);
  const mutation = useUpdateUserProfile();
  // The KEY, not the sentence: an error already translated cannot follow a
  // later language switch.
  const [saveError, setSaveError] = useState<TranslationKey | null>(null);
  const [saved, setSaved] = useState(false);
  // The values this screen last sent, until the profile next changes. Their
  // own refetch must not restart the form: that would reload the country list
  // and wipe an edit made while the save ran.
  const [ownSave, setOwnSave] = useState<string | null>(null);
  // Edited since the form last started or saved. Logout asks first, as it
  // does for unsaved staples: leaving Settings keeps both, a logout does not.
  const [prefsDirty, setPrefsDirty] = useState(false);
  const editedDuringSave = useRef(false);
  const [staplesDirty, setStaplesDirty] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  // Where the form was opened from, taken once at that moment.
  const [feedbackContext, setFeedbackContext] = useState<FeedbackContext | null>(null);
  const [showChangeEmail, setShowChangeEmail] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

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

  const handleEdit = () => {
    editedDuringSave.current = true;
    setSaved(false);
    setPrefsDirty(true);
  };

  const handleSubmit = async (values: PreferencesFormValues) => {
    setSaveError(null);
    setSaved(false);
    setOwnSave(canonical(values));
    editedDuringSave.current = false;
    try {
      await mutation.mutateAsync({
        country: values.country || null,
        language: values.language,
        variability: values.variability,
        measurement_system: values.measurement_system,
        include_spices: values.include_spices,
        show_pieces: values.show_pieces,
        show_nutrition: values.show_nutrition,
        track_snacks: values.track_snacks,
        need_to_use_enabled: values.need_to_use_enabled,
        waste_tracking_enabled: values.waste_tracking_enabled,
        // Send the raw array (possibly []). The backend treats [] as "clear"
        // and a populated list as the new stored layout.
        default_day_layout: values.default_day_layout,
      });
      // An edit made while it ran is not in this save: "Saved" would be false.
      if (!editedDuringSave.current) {
        setSaved(true);
        setPrefsDirty(false);
      }
    } catch {
      setOwnSave(null);
      setSaveError("settings.saveFailed");
    }
  };

  const initial = profile ? preferencesFromProfile(profile) : null;
  // The form reads its values once, on mount. It starts again from the
  // server's values whenever they change from elsewhere (another device, a
  // refetch on focus), so an untouched copy never saves stale values over
  // them. Its own save coming back is not such a change.
  const initialText = initial ? canonical(initial) : null;
  const [form, setForm] = useState({ base: initialText, version: 0 });
  if (initialText !== form.base) {
    const own = initialText === ownSave;
    setForm({ base: initialText, version: own ? form.version : form.version + 1 });
    setOwnSave(null);
    if (!own) setPrefsDirty(false);
  }

  const all: (Section & { shown: boolean })[] = [
    {
      key: "preferences",
      group: "cooking",
      shown: true,
      title: t("settings.section.preferences"),
      summary: initial
        ? [initial.country, initial.language, t(UNIT_LABELS[initial.measurement_system])].filter(Boolean).join(", ")
        : "",
      description: t("settings.preferencesText"),
      body: (
        <>
          {isLoading && <p className={styles.note}>{t("settings.loading")}</p>}
          {initial && (
            <PreferencesForm
              key={form.version}
              initialValues={initial}
              onSubmit={handleSubmit}
              onEdit={handleEdit}
              submitLabel={t("settings.save")}
              loading={mutation.isPending}
            />
          )}
          <p aria-live="polite" className={`${saveError ? styles.error : `${styles.note} ${styles.ok}`} ${styles.status}`}>
            {saveError ? t(saveError) : saved ? t("settings.saved") : ""}
          </p>
        </>
      ),
    },
    {
      key: "pantry",
      group: "cooking",
      shown: true,
      title: t("staples.title"),
      summary: staples ? tn("settings.summary.pantry", staples.length) : "",
      body: <PantryStaples onDirtyChange={setStaplesDirty} />,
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
      summary: email ?? "",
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
            <button type="button" onClick={() => setShowDeleteAccount(true)} className={styles.danger}>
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
      summary: t("settings.summary.feedback"),
      description: t("settings.feedbackHintText"),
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
      description: t("lang.hint"),
      body: (
        <div role="radiogroup" aria-label={t("settings.section.language")} className={styles.choices}>
          {/* Each language named in itself, as in the login screen's picker:
              whoever needs this control may not read the current one. */}
          {UI_LOCALES.map((code) => (
            <label key={code} lang={code} className={styles.choice}>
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
  useEffect(() => {
    if (isMobile && visible) {
      if (openKey) backRef.current?.focus({ preventScroll: true });
      else if (left.current) {
        indexRef.current
          ?.querySelector<HTMLElement>(`[data-section="${left.current}"]`)
          ?.focus({ preventScroll: true });
      } else if (cameFrom()) backRef.current?.focus({ preventScroll: true });
    }
    left.current = openKey;
  }, [openKey, isMobile, visible]);

  // Back from the index leaves Settings for where it came from; a deep link
  // has nowhere in the app to step back to, so it goes to Today.
  const leave = () => (cameFrom() ? window.history.back() : navigate("today", { replace: true }));
  // Back from a section: the index it was opened from, or the index put in
  // its place when the section was reached another way.
  const backToIndex = () => (cameFrom() === "account" ? window.history.back() : openSettings(null, { replace: true }));

  const logoutButton = (
    <button
      type="button"
      // Unsaved edits survive leaving Settings, but not a logout.
      onClick={() => (staplesDirty || prefsDirty ? setConfirmLogout(true) : void logout())}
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
              {!isMobile && <h2 className={styles.paneTitle}>{section.title}</h2>}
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
      {confirmLogout && (
        <ConfirmDialog
          title={t("settings.logoutDiscardTitle")}
          message={t("settings.logoutDiscardBody")}
          confirmLabel={t("settings.logoutDiscardConfirm")}
          cancelLabel={t("settings.logoutDiscardCancel")}
          onConfirm={() => {
            setConfirmLogout(false);
            void logout();
          }}
          onCancel={() => setConfirmLogout(false)}
        />
      )}
    </section>
  );
}
