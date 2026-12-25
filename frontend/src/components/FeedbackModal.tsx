import { useRef, useState } from "react";
import { ModalShell } from "./ModalShell";
import { DialogError } from "./DialogError";
import { useIsMobile } from "../hooks/useIsMobile";
import { useSubmitFeedback } from "../hooks/useServerState";
import type { FeedbackContext, FeedbackKind, FeedbackScreenshotContentType } from "../types";
import { useI18n, type TranslationKey } from "../i18n";
import { Trans } from "../i18n/Trans";
import { legalHref } from "../i18n/localeFormat";
import { captureScreen } from "../feedback/capture";
import { FEEDBACK_AI_KEY } from "../auth/sessionHints";
import ui from "../theme/ui.module.css";
import styles from "./FeedbackModal.module.css";

// Mirror the backend bounds (core.feedback_gate): the client gates the MIN so the
// user isn't bounced by a server 422, and caps the textarea at the MAX.
const MESSAGE_MIN_LEN = 10;
const MESSAGE_MAX_LEN = 4000;

const KIND_OPTIONS: FeedbackKind[] = ["bug", "feature", "other"];

// Mirrors the backend bounds (feedback_schemas.MAX_SCREENSHOT_BYTES / the
// FeedbackScreenshotContentType literal) so a rejected file never leaves the
// client to bounce off a 422 — same reasoning as MESSAGE_MIN_LEN above.
const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024;
const ALLOWED_SCREENSHOT_TYPES = new Set<string>(["image/png", "image/jpeg"]);

/** The last answer on this phone, or no. */
function saidYes(): boolean {
  try {
    return window.localStorage.getItem(FEEDBACK_AI_KEY) === "yes";
  } catch {
    return false;
  }
}

interface Screenshot {
  base64: string;
  contentType: FeedbackScreenshotContentType;
  previewUrl: string;
}

/**
 * "Send feedback" modal — a logged-in user reports a bug or requests a feature.
 * The ui.dialog panel in the token colours, like the account dialogs.
 */
export function FeedbackModal({
  onClose,
  page,
  context,
  about,
  onRepick,
}: {
  onClose: () => void;
  /** Optional coarse context (e.g. "settings") stored with the report. */
  page?: string;
  /** Where on the screen the report was made (feedback/context.ts). */
  context?: FeedbackContext;
  /** What the user pointed at, in words, e.g. 'About: "Lock"'. */
  about?: string | null;
  /** Go back to pointing; the typed text is lost, so it shows only before typing. */
  onRepick?: () => void;
}) {
  const { t, locale } = useI18n();
  const isMobile = useIsMobile();
  const submit = useSubmitFeedback();
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [screenshot, setScreenshot] = useState<Screenshot | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [capturing, setCapturing] = useState(false);
  const [pictureLarge, setPictureLarge] = useState(false);
  const [aiConsent, setAiConsent] = useState(saidYes);

  const trimmedLen = message.trim().length;
  const tooShort = trimmedLen < MESSAGE_MIN_LEN;

  // Clears the file input's value on every reject path — otherwise selecting
  // the exact same (still-invalid) file again fires no onChange (the browser
  // only fires it when the value actually changes), so a retry does nothing.
  function rejectFile(messageKey: TranslationKey): void {
    setError(t(messageKey));
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  /** Resolves once the picture is in the form, or was refused. */
  function attachFile(file: File): Promise<void> {
    if (!ALLOWED_SCREENSHOT_TYPES.has(file.type)) {
      rejectFile("feedback.screenshotUnsupportedType");
      return Promise.resolve();
    }
    // A 0-byte file (truncated download, failed screenshot tool) would
    // otherwise pass every client gate, then 422 the WHOLE submission
    // server-side (FeedbackCreate's presence check is `is not None`, so an
    // empty string still takes the both-present branch and only fails on
    // `if not decoded`) — losing the user's typed report along with it.
    // Catch it here instead, before it's ever bundled into that request.
    if (file.size === 0) {
      rejectFile("feedback.screenshotEmpty");
      return Promise.resolve();
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      rejectFile("feedback.screenshotTooLarge");
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        // readAsDataURL always yields "data:<type>;base64,<data>" for a Blob.
        const base64 = String(reader.result).split(",")[1] ?? "";
        setScreenshot({
          base64,
          contentType: file.type as FeedbackScreenshotContentType,
          previewUrl: String(reader.result),
        });
        setError(null);
        resolve();
      };
      // Without this, a failed read (permissions, corrupt file, browser quirk)
      // leaves the user staring at the unchanged Attach button with no
      // indication anything happened at all.
      reader.onerror = () => {
        rejectFile("feedback.screenshotReadFailed");
        resolve();
      };
      reader.readAsDataURL(file);
    });
  }

  function onPaste(e: React.ClipboardEvent): void {
    // A source that copies both an image AND text (e.g. a rich webpage
    // selection) would otherwise have its text silently dropped — this
    // handler used to preventDefault() on the mere presence of an image
    // item regardless of what else was on the clipboard. Text wins: let the
    // default paste happen and skip auto-attaching: if the user did want
    // the image too they can still use the Attach button explicitly.
    const hasText = Array.from(e.clipboardData.items).some(
      (i) => i.kind === "string" && i.type === "text/plain",
    );
    if (hasText) return;
    const item = Array.from(e.clipboardData.items).find((i) => i.type.startsWith("image/"));
    if (!item) return;
    const file = item.getAsFile();
    if (!file) return;
    // Otherwise the browser also inserts the image's filename as text.
    e.preventDefault();
    // The picture being taken lands in a moment and would replace this one.
    if (capturing) return;
    void attachFile(file);
  }

  // Only on the user's tap, never on its own: the picture can show diet and
  // allergy settings, and sending that needs an active choice (Q63).
  async function takePicture(): Promise<void> {
    setCapturing(true);
    setError(null);
    try {
      const file = await captureScreen({
        // The feedback dialog itself stays out of the picture.
        exclude: cardRef.current?.closest("[role='dialog']") ?? null,
        area: context?.area ?? null,
      });
      // Still "capturing" until the picture is in the form: Send waits, or the
      // report would go out without the picture the user asked for.
      await attachFile(file);
    } catch {
      setError(t("feedback.pictureFailed"));
    } finally {
      setCapturing(false);
    }
  }

  function removeScreenshot(): void {
    setScreenshot(null);
    setPictureLarge(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function onSubmit(e: React.FormEvent): void {
    e.preventDefault();
    setError(null);
    try {
      window.localStorage.setItem(FEEDBACK_AI_KEY, aiConsent ? "yes" : "no");
    } catch {
      // Not kept: the box is empty again next time.
    }
    submit.mutate(
      {
        kind,
        message: message.trim(),
        page: page ?? null,
        context: context ?? null,
        screenshot_base64: screenshot?.base64 ?? null,
        screenshot_content_type: screenshot?.contentType ?? null,
        ai_consent: aiConsent,
      },
      {
        onSuccess: () => setDone(true),
        onError: (err) =>
          setError(err instanceof Error ? err.message : t("feedback.failed")),
      },
    );
  }

  return (
    <ModalShell onClose={onClose} ariaLabel={t("feedback.title")} zIndex={1200}>
      <div ref={cardRef} className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}>
        {done ? (
          <>
            <h3 className={ui.dialogTitle}>{t("feedback.thanksTitle")}</h3>
            <p className={styles.text}>{t("feedback.thanksBody")}</p>
            <div className={ui.dialogActions}>
              <button type="button" onClick={onClose} className={ui.primary}>
                {t("feedback.done")}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={onSubmit}>
            <h3 className={ui.dialogTitle}>{t("feedback.title")}</h3>
            <p className={styles.intro}>{t("feedback.intro")}</p>

            {about && (
              <div className={styles.about}>
                <span className={styles.aboutText}>{about}</span>
                {/* Hidden, not removed, once there is something to lose: the
                    row keeps its height, so nothing shifts under the cursor. */}
                {onRepick && (
                  <button
                    type="button"
                    onClick={onRepick}
                    className={styles.repick}
                    style={{
                      visibility: message.length === 0 && !screenshot ? "visible" : "hidden",
                    }}
                  >
                    {t("feedback.repick")}
                  </button>
                )}
              </div>
            )}

            <label className={styles.label}>
              {t("feedback.type")}
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as FeedbackKind)}
                className={ui.field}
              >
                {KIND_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {t(`feedbackKind.${value}` as const)}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.label}>
              {t("feedback.details")}
              <textarea
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  setError(null);
                }}
                onPaste={onPaste}
                placeholder={t("feedback.detailsPlaceholder")}
                rows={4}
                maxLength={MESSAGE_MAX_LEN}
                className={`${ui.field} ${styles.message}`}
              />
            </label>
            <div className={styles.count}>
              {message.length}/{MESSAGE_MAX_LEN}
            </div>

            <div className={styles.picture}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg"
                aria-label={t("feedback.attachScreenshot")}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void attachFile(file);
                }}
                style={{ display: "none" }}
              />
              {screenshot ? (
                <div>
                  {/* A tap shows it full width, so it can actually be checked
                      before sending: it may show diet and allergy settings. */}
                  <button
                    type="button"
                    onClick={() => setPictureLarge((v) => !v)}
                    aria-expanded={pictureLarge}
                    title={pictureLarge ? t("feedback.pictureSmaller") : t("feedback.pictureLarger")}
                    className={pictureLarge ? `${styles.preview} ${styles.large}` : styles.preview}
                  >
                    <img
                      src={screenshot.previewUrl}
                      alt={t("feedback.screenshotAlt")}
                      className={styles.previewImage}
                    />
                  </button>
                  <p className={styles.note}>{t("feedback.pictureNotice")}</p>
                  <button type="button" onClick={removeScreenshot} className={ui.secondary}>
                    {t("feedback.removeScreenshot")}
                  </button>
                </div>
              ) : (
                <>
                  <div className={styles.pictureButtons}>
                    <button
                      type="button"
                      onClick={() => void takePicture()}
                      disabled={capturing}
                      className={ui.secondary}
                    >
                      {capturing ? t("feedback.pictureBusy") : t("feedback.addPicture")}
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={capturing}
                      className={ui.secondary}
                    >
                      {t("feedback.attachScreenshot")}
                    </button>
                  </div>
                  {!isMobile && <p className={styles.hint}>{t("feedback.pasteHint")}</p>}
                </>
              )}
            </div>

            <label className={styles.consent}>
              <input
                type="checkbox"
                checked={aiConsent}
                onChange={(e) => setAiConsent(e.target.checked)}
                className={styles.box}
              />
              <span>{t("feedback.aiConsent")}</span>
            </label>
            <p className={styles.note}>
              <Trans
                k="feedback.aiConsentNote"
                nodes={{
                  privacy: (
                    <a
                      href={legalHref(locale, "privacy")}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.link}
                    >
                      {t("feedback.aiConsentNote.privacyLink")}
                    </a>
                  ),
                }}
              />
            </p>

            <div className={ui.dialogActions}>
              <button type="button" onClick={onClose} className={ui.secondary}>
                {t("feedback.cancel")}
              </button>
              <button
                type="submit"
                disabled={submit.isPending || tooShort || capturing}
                title={tooShort ? t("feedback.tooShort") : undefined}
                className={ui.primary}
              >
                {submit.isPending ? t("feedback.sending") : t("feedback.send")}
              </button>
            </div>

            {/* Below the buttons so a failed submit grows the modal downward instead
                of shifting Send/Cancel under the cursor (CLS — see frontend.md). */}
            <DialogError message={error} />
          </form>
        )}
      </div>
    </ModalShell>
  );
}
