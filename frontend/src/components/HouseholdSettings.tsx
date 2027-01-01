import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../contexts/AuthContext";
import { joinHousehold, leaveHousehold } from "../api";
import {
  useCreateHouseholdInvite,
  useHousehold,
  useRevokeHouseholdInvite,
} from "../hooks/useServerState";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { useI18n } from "../i18n";
import { formatDate } from "../i18n/localeFormat";
import { pathFor } from "../navigation/view";
import type { HouseholdInviteCreated } from "../types";
import { toggled } from "../utils/dietDraft";
import { DialogError } from "./DialogError";
import { HouseholdPeople } from "./HouseholdPeople";
import { HouseholdProfile } from "./HouseholdProfile";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";

/** Which button a failed request came from: its error goes under that button. */
type ErrorAt = "invite" | "revoke" | "join" | "leave";

const LINK_PARAM = "join";

/** The link an invite is sent as: it opens this section, after a sign-in or a
 *  new account where one is needed. The code in it works for the invited
 *  address only. */
const inviteLink = (code: string) =>
  `${window.location.origin}${pathFor("account")}/household?${LINK_PARAM}=${encodeURIComponent(code)}`;

/** The code, from it or from the whole link pasted in its place. */
const codeIn = (pasted: string) => pasted.trim().split(`${LINK_PARAM}=`).pop()!.split(/[&#]/)[0];

/**
 * The Settings section for sharing a kitchen (docs/household-design.md, "Join
 * and leave"): who is in it, invites, joining, leaving. Hidden
 * unless the server says households are on.
 *
 * A join or a leave moves this account into another household, so every cache
 * the page holds belongs to the old one: both reload the page instead of
 * patching caches one by one.
 *
 * A new invite's link is shown once, here, and exists nowhere else afterwards:
 * the server keeps only a hash of its code. Opened, it puts joining first.
 *
 * The Household section of Settings, which shows `household.hint` above it.
 */
export function HouseholdSettings() {
  const { userId, householdsEnabled, isSubscribed, householdAccessEmail, refreshProfile } = useAuth();
  const { t, locale } = useI18n();
  const shown = householdsEnabled;
  const { data: household, isError } = useHousehold(userId, shown);
  const createInvite = useCreateHouseholdInvite();
  const revokeInvite = useRevokeHouseholdInvite();
  const [inviteEmail, setInviteEmail] = useState("");
  const [created, setCreated] = useState<HouseholdInviteCreated | null>(null);
  const [copied, setCopied] = useState(false);
  const [invited] = useState(() => new URLSearchParams(window.location.search).get(LINK_PARAM));
  const [code, setCode] = useState(invited ?? "");
  useEffect(() => {
    // Read once, above: a code does not stay in the address or the history.
    if (invited) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [invited]);
  const [joining, setJoining] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // Who comes along, once somebody was ticked or unticked by hand.
  const [picked, setPicked] = useState<number[] | null>(null);
  const [failed, setFailed] = useState<{ at: ErrorAt; message: string } | null>(null);

  if (!shown) return null;

  const copy = { rateLimited: t("household.rateLimited"), fallback: t("household.failed") };
  const fail = (at: ErrorAt, err: unknown) =>
    setFailed({ at, message: err instanceof Error ? err.message : t("household.failed") });
  const errorAt = (at: ErrorAt) => (failed?.at === at ? failed.message : null);
  const members = household?.members ?? [];
  const people = household?.people ?? [];
  const along = picked ?? people.filter((p) => p.diet_yours).map((p) => p.id);
  const full = household !== undefined && members.length >= household.max_members;

  const handleInvite = async (event: FormEvent) => {
    event.preventDefault();
    setFailed(null);
    setCopied(false);
    try {
      setCreated(await createInvite.mutateAsync({ email: inviteEmail.trim(), copy }));
      setInviteEmail("");
    } catch (err) {
      fail("invite", err);
    }
  };

  const handleCopy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(inviteLink(created.code));
      setCopied(true);
    } catch {
      // The link stays on screen to copy by hand.
    }
  };

  // Rejections include the user closing the share sheet.
  const share = (invite: HouseholdInviteCreated) =>
    void navigator.share({ text: t("household.shareText"), url: inviteLink(invite.code) }).catch(() => undefined);

  const handleRevoke = async (id: number) => {
    setFailed(null);
    try {
      await revokeInvite.mutateAsync({ id, copy });
      if (created?.id === id) setCreated(null);
    } catch (err) {
      fail("revoke", err);
    }
  };

  const handleJoin = async (event: FormEvent) => {
    event.preventDefault();
    setFailed(null);
    setJoining(true);
    try {
      await joinHousehold(codeIn(code), copy);
      // The page starts from what is remembered here: no offer to somebody covered now.
      await refreshProfile();
      window.location.reload();
    } catch (err) {
      fail("join", err);
      setJoining(false);
    }
  };

  const handleLeave = async () => {
    setFailed(null);
    setLeaving(true);
    try {
      await leaveHousehold(copy, along);
      await refreshProfile();
      window.location.reload();
    } catch (err) {
      fail("leave", err);
      setLeaving(false);
    }
  };

  const joinForm = (
    <form onSubmit={(e) => void handleJoin(e)} className={styles.stack}>
      <h3 className={ui.eyebrow}>{t("household.joinTitle")}</h3>
      <p className={styles.note}>{t(invited ? "household.joinInvited" : "household.joinHint")}</p>
      <div className={styles.inline}>
        {!invited && (
          <input
            required
            maxLength={512}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-label={t("household.joinCode")}
            placeholder={t("household.joinCode")}
            {...FEEDBACK_PRIVATE}
            autoComplete="off"
            className={`${ui.field} ${styles.mono}`}
          />
        )}
        <button type="submit" disabled={joining} className={invited ? ui.primary : ui.secondary}>
          {joining ? t("household.joining") : t("household.joinButton")}
        </button>
      </div>
      <DialogError message={errorAt("join")} />
    </form>
  );

  return (
    <div className={styles.stack}>
      {isError && (
        <p role="alert" className={styles.error}>
          {t("household.loadFailed")}
        </p>
      )}

      {household && (
        <>
          {invited && members.length === 1 && joinForm}

          {/* FEEDBACK_PRIVATE: other people's emails and the invite codes stay
              out of a feedback report's picture and pointing. */}
          <ul aria-label={t("household.members")} {...FEEDBACK_PRIVATE} className={styles.list}>
            {members.map((member) => (
              <li key={member.id} className={styles.wrap}>
                {member.id === userId
                  ? t("household.you", { email: member.email })
                  : member.email}
                {member.needs_consent && member.id !== userId && (
                  <p className={styles.note}>{t("household.memberNeedsConsent")}</p>
                )}
              </li>
            ))}
          </ul>

          {full ? (
            <p className={styles.note}>{t("household.full", { maximum: household.max_members })}</p>
          ) : (
            <form onSubmit={(e) => void handleInvite(e)}>
              <div className={styles.inline}>
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  aria-label={t("household.inviteEmail")}
                  placeholder={t("household.inviteEmail")}
                  className={ui.field}
                />
                <button type="submit" data-used="invite" disabled={createInvite.isPending} className={ui.secondary}>
                  {createInvite.isPending ? t("household.inviting") : t("household.inviteButton")}
                </button>
              </div>
              <DialogError message={errorAt("invite")} />
            </form>
          )}

          {created && (
            <div {...FEEDBACK_PRIVATE} className={styles.box}>
              <p className={`${styles.note} ${styles.wrap}`}>{t("household.codeFor", { email: created.email })}</p>
              <div className={styles.inline}>
                <input
                  readOnly
                  value={inviteLink(created.code)}
                  aria-label={t("household.codeLabel")}
                  onFocus={(e) => e.currentTarget.select()}
                  className={`${ui.field} ${styles.mono}`}
                />
                <button type="button" onClick={() => void handleCopy()} className={ui.secondary}>
                  {copied ? t("household.copied") : t("household.copy")}
                </button>
                {typeof navigator.share === "function" && (
                  <button type="button" onClick={() => share(created)} className={ui.primary}>
                    {t("household.share")}
                  </button>
                )}
              </div>
              <p className={styles.note}>
                {t("household.codeNote", { date: formatDate(created.expires_at, locale) })}
              </p>
            </div>
          )}

          {household.invites.length > 0 && (
            <>
              <h3 className={ui.eyebrow}>{t("household.openInvites")}</h3>
              <ul {...FEEDBACK_PRIVATE} className={styles.list}>
                {household.invites.map((invite) => (
                  <li key={invite.id} className={styles.inline}>
                    <span className={`${styles.rowText} ${styles.wrap}`}>
                      {t("household.inviteUntil", {
                        email: invite.email,
                        date: formatDate(invite.expires_at, locale),
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleRevoke(invite.id)}
                      disabled={revokeInvite.isPending}
                      className={ui.secondary}
                    >
                      {t("household.revoke")}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {/* Outside the list: the refused invite may have been its last one. */}
          <DialogError message={errorAt("revoke")} />

          <HouseholdPeople household={household} />
          <HouseholdProfile />

          {members.length === 1 ? (
            !invited && joinForm
          ) : (
            // The confirm REPLACES the button in place, so nothing the user
            // might click moves (CLS, .claude/rules/frontend.md).
            !confirmingLeave ? (
              <div>
                <button type="button" onClick={() => setConfirmingLeave(true)} className={ui.danger}>
                  {t("household.leave")}
                </button>
              </div>
            ) : (
              <div className={styles.stack}>
                <p>{t("household.leaveConfirm")}</p>
                {people.length > 0 && (
                  <fieldset {...FEEDBACK_PRIVATE} className={styles.fieldset}>
                    <legend className={styles.strong}>{t("people.along")}</legend>
                    {people.map((person) => (
                      <label key={person.id} className={styles.check}>
                        <input
                          type="checkbox"
                          checked={along.includes(person.id)}
                          onChange={() => setPicked(toggled(along, person.id))}
                        />
                        <span className={styles.wrap}>{person.name}</span>
                      </label>
                    ))}
                    <p className={styles.note}>{t("people.alongNote")}</p>
                  </fieldset>
                )}
                {householdAccessEmail ? (
                  <p>{t("household.leaveCovered", { email: householdAccessEmail })}</p>
                ) : (
                  isSubscribed && <p>{t("household.leaveCovering")}</p>
                )}
                <div className={styles.inline}>
                  <button
                    type="button"
                    onClick={() => void handleLeave()}
                    disabled={leaving}
                    className={ui.danger}
                  >
                    {leaving ? t("household.leaving") : t("household.leaveButton")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingLeave(false)}
                    disabled={leaving}
                    className={ui.secondary}
                  >
                    {t("household.cancel")}
                  </button>
                </div>
                <DialogError message={errorAt("leave")} />
              </div>
            )
          )}
        </>
      )}
    </div>
  );
}
