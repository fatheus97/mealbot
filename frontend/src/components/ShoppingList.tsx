import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { useShowPieces } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useShoppingTicks, useTickShoppingItem } from "../hooks/useServerState";
import { formatAmount } from "../utils/pieces";
import { formatISODate } from "../utils/planDates";
import type { IngredientAmount } from "../types";
import { InfoHint } from "./InfoHint";
import ui from "../theme/ui.module.css";
import styles from "./ShoppingList.module.css";

// Plain-text render for Copy and Share, e.g. "Eggs — 200g\nMilk — 500g".
// It follows what is on screen: a list copied to the phone and read in the
// aisle should not switch units on the reader.
function listToText(items: IngredientAmount[], showPieces: boolean): string {
  return items
    .map((i) => `${i.name} — ${formatAmount(i.quantity_grams, i.canonical_name, showPieces).text}`)
    .join("\n");
}

interface ShoppingListProps {
  /** The plan the ticks are saved on (B3), so they outlive this screen. */
  planId: number;
  items: IngredientAmount[];
  /** The plan's first day, for the line above the title. */
  startDate: string | null;
}

/** A plan's shopping list: the Shopping screen, and under a draft on New. */
export function ShoppingList({ planId, items, startDate }: ShoppingListProps) {
  const { t, locale } = useI18n();
  const showPieces = useShowPieces();
  const isMobile = useIsMobile();
  // By name: the server names ticked lines as this list does.
  const ticked = new Set(useShoppingTicks(planId).data?.ticked);
  const tick = useTickShoppingItem(planId);
  const [copied, setCopied] = useState(false);
  // Feature-detected, not gated on the phone: a desktop browser that can
  // share gets the button too, and Copy is always there.
  const canShare = typeof navigator.share === "function";

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    // Best effort: with no Clipboard API the optional chain skips the lot.
    void navigator.clipboard?.writeText(listToText(items, showPieces)).then(
      () => setCopied(true),
      () => undefined,
    );
  };

  // Rejections include the user closing the share sheet.
  const share = () => {
    void navigator.share({ title: t("planner.shoppingList"), text: listToText(items, showPieces) }).catch(() => undefined);
  };

  const done = items.filter((item) => ticked.has(item.name)).length;

  return (
    <section className={`${styles.screen}${isMobile ? ` ${styles.phone}` : ""}`}>
      <div className={styles.head}>
        <div>
          {startDate && <p className={ui.eyebrow}>{t("today.planFrom", { date: formatISODate(startDate, locale) })}</p>}
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{t("nav.shopping")}</h2>
            <InfoHint text={t("planner.shoppingListHint")} label={t("planner.shoppingListHintLabel")} />
          </div>
        </div>
        <p className={styles.count}>{t("shopping.inBasket", { done, total: items.length })}</p>
      </div>

      <ul className={styles.list}>
        {items.map((item) => {
          // A piece count is what you count into the trolley ("8 eggs"), so the
          // list shows it; the exact grams stay in the title, since the count
          // comes from a typical piece weight.
          const a = formatAmount(item.quantity_grams, item.canonical_name, showPieces);
          return (
            <li key={item.name}>
              <label className={styles.row}>
                <input
                  type="checkbox"
                  className={styles.box}
                  checked={ticked.has(item.name)}
                  onChange={(e) => tick.mutate({ name: item.name, ticked: e.target.checked })}
                />
                {/* The label names the box: "Eggs 200g". The space keeps the
                    two apart there; flex layout drops it on screen. */}
                <span className={styles.name}>{item.name}</span>{" "}
                <span className={styles.qty} title={a.isPieces ? a.exactGrams : undefined}>{a.text}</span>
              </label>
            </li>
          );
        })}
      </ul>

      {/* The box has already sprung back; this says why. */}
      {tick.isError && <p role="alert" className={ui.alert}>{t("shopping.tickFailed")}</p>}
      <p role="note" className={styles.note}>{t("shopping.pantryLeftOff")}</p>

      <div className={styles.footer}>
        <button type="button" onClick={copy} aria-label={t("planner.copyLabel")} className={ui.secondary}>
          {copied ? t("planner.copied") : t("planner.copy")}
        </button>
        {canShare && (
          <button type="button" onClick={share} aria-label={t("planner.shareLabel")} className={ui.primary}>
            {t("planner.share")}
          </button>
        )}
      </div>
    </section>
  );
}
