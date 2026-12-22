import { LoginFailedError } from "../contexts/authErrors";
import type { TranslationKey } from "../i18n";

export const SUPPORT_EMAIL = "info@trymealbot.com";

/**
 * Login failures that deserve their own sentence.
 *
 * An allow-list, not a catch-all: a status only earns an entry when there is
 * something specific and useful to say. Everything else (5xx, a 422, a
 * network drop that never produced a status at all) gets the caller's generic
 * message. That fallback is imperfect (it guesses at credentials for what may
 * be a dropped connection) and it stays the default anyway, because the
 * alternative is inventing a diagnosis we do not have.
 */
const LOGIN_STATUS_MESSAGES: Partial<Record<number, TranslationKey>> = {
  403: "auth.error.accountDisabled",
  429: "auth.error.tooManyAttempts",
};

/** The sentence for a failed login; render it with `supportEmail: SUPPORT_EMAIL`. */
export function loginErrorKey(error: unknown, otherwise: TranslationKey): TranslationKey {
  return (error instanceof LoginFailedError && LOGIN_STATUS_MESSAGES[error.status]) || otherwise;
}
