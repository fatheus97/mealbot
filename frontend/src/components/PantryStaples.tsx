import { useState, useEffect, useRef } from "react";
import { useAuth } from "../contexts/AuthContext.tsx";
import { useQueryClient } from "@tanstack/react-query";
import { cachedShelf, useStaples, useUpdateStaples } from "../hooks/useServerState";
import { useSaveTracker } from "../hooks/useSaveTracker";
import { useI18n, type PluralKey, type TranslationKey } from "../i18n";
import { Trans } from "../i18n/Trans";
import { InfoHint } from "./InfoHint";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";

// Keep in step with MAX_STAPLES in app/api/pantry.py — a client-side guard so we
// give a friendly message instead of letting the PUT 422.
const MAX_STAPLES = 200;

/**
 * The save result, which has two genuinely different sources: our own copy
 * (translatable) and whatever the API sent back (English until the backend
 * `detail` strings are translated). The union keeps that distinction visible
 * rather than storing a server string where a dictionary key is expected — the
 * shape that would quietly render `staples.saved` to a user if the two were
 * ever confused.
 */
type Notice = { ok: boolean } & (
  | { key: TranslationKey }
  | { pluralKey: PluralKey; count: number }
  | { raw: string }
);

/**
 * The "always have" pantry-staples editor, the Pantry section of Settings. A staple's name
 * is excluded from the generated shopping list server-side, so salt/oil/flour
 * stop landing on every list. Each add or remove saves the whole list at once
 * (its own useStaples hook / PUT /api/staples, one at a time per the shelf
 * mutation's scope); the server normalizes + dedups.
 *
 * Complements the "Include spices" preference: that toggles the fuzzy seasoning
 * category (salt, pepper, herbs) the model classifies; this is a precise, named
 * list for real groceries you keep stocked (oil, flour, rice) that are never
 * "spices" and so can't be dropped by that toggle.
 */
export function PantryStaples() {
  const { userId } = useAuth();
  const { t, tn } = useI18n();
  const queryClient = useQueryClient();
  const { data: serverStaples, dataUpdatedAt, isLoading, error: fetchError } = useStaples(userId);
  const updateStaples = useUpdateStaples();
  const { saving, track } = useSaveTracker();

  // Resolve at RENDER, so a language switch reaches a notice already on screen.
  const noticeText = (n: Notice) =>
    "raw" in n ? n.raw : "pluralKey" in n ? tn(n.pluralKey, n.count) : t(n.key);

  const [items, setItems] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const lastServerSig = useRef<string | null>(null);
  // The version of the list the chips were seeded from. A save sends it, so a
  // change made on another device meanwhile is refused (409), not overwritten.
  const seededToken = useRef<string | null>(null);

  // Seed the working list from the server only when the server list actually
  // changes (initial load + after our own saves) — never on a no-op refetch,
  // and never while a save of these chips is on its way: the list it would
  // bring lacks the chips still being sent.
  useEffect(() => {
    if (!serverStaples || userId === null || saving) return;
    // dataUpdatedAt re-runs this for a reload that moved only the token (a
    // partner saved the same names): the list stays the same reference.
    seededToken.current = cachedShelf(queryClient, "staples", userId)?.token ?? null;
    const sig = JSON.stringify(serverStaples.map((s) => s.name));
    if (sig !== lastServerSig.current) {
      lastServerSig.current = sig;
      setItems(serverStaples.map((s) => s.name));
    }
  }, [serverStaples, dataUpdatedAt, saving, queryClient, userId]);

  // Not before the list has loaded: the chip would block the seed, and its
  // save would replace the whole list, with no version to refuse it by.
  const editsFrozen = !serverStaples || userId === null;

  // Each change saves the whole list it made. The saves run one at a time, and
  // a save made from the same list as the one before it carries that one's
  // returned version (useUpdateShelf), so quick edits never refuse each other.
  const save = (next: string[]) => {
    if (userId === null) return;
    setItems(next);
    setNotice(null);
    track(
      updateStaples.mutateAsync({ userId, items: next.map((name) => ({ name })), token: seededToken.current }),
      (failure) => {
        if (!failure) {
          setNotice({ key: "staples.saved", ok: true });
          return;
        }
        // Back to what is stored: the last list saved, or after a refusal the
        // one the hook reloads.
        lastServerSig.current = null;
        const e = failure.error;
        setNotice(
          e instanceof Error ? { raw: e.message, ok: false } : { key: "staples.saveFailed", ok: false },
        );
      },
    );
  };

  const addStaple = () => {
    const name = input.trim();
    // The button is disabled for the same reason; Enter needs this.
    if (!name || editsFrozen) return;
    // Client-side dedup mirrors the server's case-insensitive rule so the chip
    // list doesn't show a duplicate that the save would silently collapse.
    if (items.some((s) => s.toLowerCase() === name.toLowerCase())) {
      setInput("");
      return;
    }
    if (items.length >= MAX_STAPLES) {
      setNotice({ pluralKey: "staples.max", count: MAX_STAPLES, ok: false });
      return;
    }
    setInput("");
    save([...items, name]);
  };

  const removeStaple = (index: number) => save(items.filter((_, i) => i !== index));

  return (
    <div className={styles.stack}>
      <p className={styles.note}>
        {/* One sentence with a bold run, not three fragments: the setting it
            names is a noun phrase that Czech inflects with the sentence. */}
        <Trans
          k="staples.hint"
          nodes={{ includeSpices: <strong>{t("staples.hintIncludeSpices")}</strong> }}
        />
      </p>

      {isLoading && <p className={styles.note}>{t("staples.loading")}</p>}
      {/* Only with no list to show: a failed background refresh leaves it intact. */}
      {fetchError && !serverStaples && (
        <p className={fetchError instanceof TypeError ? styles.note : styles.error}>
          {fetchError instanceof TypeError
            ? t("staples.connecting")
            : t("staples.loadFailed", { message: fetchError.message })}
        </p>
      )}

      {items.length > 0 ? (
        <div className={ui.chips}>
          {items.map((name, i) => (
            <span key={`${name}-${i}`} className={ui.chip}>
              {name}
              <button
                type="button"
                aria-label={t("staples.remove", { name })}
                onClick={() => removeStaple(i)}
                className={ui.chipRemove}
              >
                {"×"}
              </button>
            </span>
          ))}
        </div>
      ) : (
        serverStaples && <p className={styles.note}>{t("staples.empty")}</p>
      )}

      <div className={styles.inline}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addStaple();
            }
          }}
          placeholder={t("staples.placeholder")}
          maxLength={100}
          aria-label={t("staples.newStapleLabel")}
          className={ui.field}
        />
        <button type="button" data-used="staples" onClick={addStaple} disabled={editsFrozen} className={ui.secondary}>
          {t("staples.add")}
        </button>
        <InfoHint label={t("staples.matchHintLabel")} text={t("staples.matchHint")} />
      </div>

      {/* Reserved line, so a status appearing never moves anything (CLS). */}
      <p
        aria-live="polite"
        className={`${styles.status} ${
          saving || !notice ? styles.note : notice.ok ? `${styles.note} ${styles.ok}` : styles.error
        }`}
      >
        {saving ? t("staples.saving") : notice ? noticeText(notice) : ""}
      </p>
    </div>
  );
}
