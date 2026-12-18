import { useEffect, useId, useState, type ReactNode } from "react";
import { lookupKeepTime } from "../api";
import { useI18n } from "../i18n";
import { useAuth, useShowPieces } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTodayISO } from "../hooks/useTodayISO";
import {
  useFridge,
  useSharedShopping,
  useShoppingTicks,
  useTickSharedShopping,
  useTickShoppingItem,
  type ShoppingLine,
  type SharedTickResult,
} from "../hooks/useServerState";
import { formatAmount, pieceCount } from "../utils/pieces";
import { knownPieceGrams } from "../utils/fridgeUnits";
import { addDaysISO, formatISODate } from "../utils/planDates";
import type { IngredientAmount, StockItem } from "../types";
import { InfoHint } from "./InfoHint";
import { ReceiptScanner } from "./ReceiptScanner";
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

/** The frame both lists share: the line above the title, the title with its
 *  hint, the basket count, then the rest. */
function ListScreen({ eyebrow, hint, count, children }: {
  eyebrow: ReactNode;
  hint: string;
  count?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  return (
    <section className={`${styles.screen}${isMobile ? ` ${styles.phone}` : ""}`}>
      <div className={styles.head}>
        <div>
          {eyebrow && <p className={ui.eyebrow}>{eyebrow}</p>}
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{t("nav.shopping")}</h2>
            <InfoHint text={hint} label={t("planner.shoppingListHintLabel")} />
          </div>
        </div>
        {count && <p className={styles.count}>{count}</p>}
      </div>
      {children}
    </section>
  );
}

function Lines({ items, ticked, onTick }: {
  items: IngredientAmount[];
  ticked: Set<string>;
  onTick: (item: IngredientAmount, ticked: boolean) => void;
}) {
  const showPieces = useShowPieces();
  return (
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
                onChange={(e) => onTick(item, e.target.checked)}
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
  );
}

function CopyShare({ items }: { items: IngredientAmount[] }) {
  const { t } = useI18n();
  const showPieces = useShowPieces();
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

  return (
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
  );
}

interface ShoppingListProps {
  /** The plan the ticks are saved on (B3), so they outlive this screen. */
  planId: number;
  items: IngredientAmount[];
  /** The plan's first day, for the line above the title. */
  startDate: string | null;
}

/** A draft's own shopping list, frozen at generation: the Shopping screen and
 *  the panel while the draft is open, and under it on New. */
export function ShoppingList({ planId, items, startDate }: ShoppingListProps) {
  const { t, locale } = useI18n();
  // By name: the server names ticked lines as this list does.
  const ticked = new Set(useShoppingTicks(planId).data?.ticked);
  const tick = useTickShoppingItem(planId);
  const done = items.filter((item) => ticked.has(item.name)).length;

  return (
    <ListScreen
      eyebrow={startDate && t("today.planFrom", { date: formatISODate(startDate, locale) })}
      hint={t("planner.shoppingListHint")}
      count={t("shopping.inBasket", { done, total: items.length })}
    >
      <Lines items={items} ticked={ticked} onTick={(item, on) => tick.mutate({ name: item.name, ticked: on })} />
      {/* The box has already sprung back; this says why. */}
      {tick.isError && <p role="alert" className={ui.alert}>{t("shopping.tickFailed")}</p>}
      <p role="note" className={styles.note}>{t("shopping.pantryLeftOff")}</p>
      <CopyShare items={items} />
    </ListScreen>
  );
}

// The amount is the one on screen: the server keeps the tick only while the
// line needs no more than that.
const lines = (items: IngredientAmount[], ticked: boolean): ShoppingLine[] =>
  items.map((item) => ({ name: item.name, quantity_grams: item.quantity_grams, ticked }));

// A bought line as a fridge row to review, at the amount the list showed: in
// pieces when the list counts it so ("8 pcs" starts at 8 pcs), else grams. No
// date: a list knows none, where a scan estimates one.
function toFridgeRow(item: IngredientAmount, showPieces: boolean): StockItem {
  const count = showPieces ? pieceCount(item.canonical_name, item.quantity_grams) : null;
  const pieceGrams = count === null ? null : knownPieceGrams(item.canonical_name ?? "");
  const pieces = count !== null && pieceGrams !== null;
  return {
    name: item.name,
    quantity_grams: pieces ? count * pieceGrams : item.quantity_grams,
    need_to_use: false,
    expiration_date: null,
    date_kind: null,
    unit: pieces ? "ks" : "g",
    piece_grams: pieces ? pieceGrams : null,
  };
}

/** How long the review waits for the fridge times before it opens without them. */
const KEEP_TIME_WAIT_MS = 5000;

// Each row dated as a manual add suggests it (FridgeItemEditor): today plus the
// short end of its USDA FoodKeeper time, marked an estimate, so the review tags
// it and says the pack's date wins. One lookup per line, all at once: the
// endpoint takes one name. A failed, empty or late lookup leaves the date empty.
async function withKeepDates(rows: StockItem[], today: string): Promise<StockItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), KEEP_TIME_WAIT_MS);
  try {
    return await Promise.all(
      rows.map((row) =>
        lookupKeepTime(row.name, controller.signal).then(
          (keeps): StockItem =>
            keeps ? { ...row, expiration_date: addDaysISO(today, keeps.low_days), date_kind: "estimated_table" } : row,
          () => row,
        ),
      ),
    );
  } finally {
    clearTimeout(timer);
  }
}

/** The household's one list (Q86): what the meals still to cook in every
 *  confirmed plan need, worked out by the server on each read. */
export function SharedShoppingList() {
  const { t } = useI18n();
  const today = useTodayISO();
  const list = useSharedShopping(today);
  const tick = useTickSharedShopping(today);
  const { userId } = useAuth();
  const fridge = useFridge(userId);
  const showPieces = useShowPieces();
  const askId = useId();
  // The lines "Bought everything" ticked, as the server answered, for its
  // Undo: only those go back, so a line ticked before by hand or by a partner
  // stays ticked. "saving" until that answer is in.
  const [bought, setBought] = useState<IngredientAmount[] | "saving" | null>(null);
  // Which save failed: one box, or the whole list.
  const [failed, setFailed] = useState<"one" | "all" | null>(null);
  // "Add them to the fridge too?", asked once after Bought everything.
  const [ask, setAsk] = useState(false);
  // The ticked lines in the scan review, as they were when it opened.
  const [review, setReview] = useState<StockItem[] | null>(null);
  // Its rows' fridge times are being looked up.
  const [opening, setOpening] = useState(false);
  const [added, setAdded] = useState(false);

  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), 3000);
    return () => clearTimeout(timer);
  }, [added]);

  const items = list.data?.items ?? [];
  const ticked = new Set(list.data?.ticked);
  const done = items.filter((item) => ticked.has(item.name)).length;
  const eyebrow = t("shopping.forAllPlanned");
  const hint = t("shopping.sharedHint");
  const addedNote = added && <p role="status" className={styles.muted}>{t("shopping.toFridgeAdded")}</p>;

  // Before the list's own states: a reload that empties the list (a partner
  // stocked the fridge) must not throw away amounts being typed here.
  if (review) {
    return (
      <ListScreen eyebrow={eyebrow} hint={hint}>
        <ReceiptScanner
          currentFridge={fridge.data ?? []}
          listed={{
            items: review,
            intro: (
              <>
                {t("shopping.toFridgeIntro")}{" "}
                <InfoHint label={t("shopping.toFridgeHintLabel")} text={t("shopping.toFridgeHint")} />
              </>
            ),
            onCancel: () => setReview(null),
          }}
          // The merge reloads the list: what reached the fridge leaves it, and
          // its tick with it. Undo goes too, since unticking food already in
          // the fridge would only put it back on the list.
          onAdded={() => {
            setReview(null);
            setBought(null);
            setAdded(true);
          }}
        />
      </ListScreen>
    );
  }

  if (!list.data) {
    return (
      <ListScreen eyebrow={eyebrow} hint={hint}>
        {list.isError ? (
          <div className={styles.status}>
            <p role="alert" className={ui.alert}>{t("shopping.loadFailed")}</p>
            <button type="button" className={ui.secondary} onClick={() => void list.refetch()}>
              {t("shopping.retry")}
            </button>
          </div>
        ) : (
          <p role="status" className={styles.muted}>{t("shopping.loading")}</p>
        )}
      </ListScreen>
    );
  }

  if (items.length === 0) {
    return (
      <ListScreen eyebrow={eyebrow} hint={hint}>
        {addedNote}
        <p role="status" className={styles.note}>{t("shopping.nothingToBuy")}</p>
      </ListScreen>
    );
  }

  // mutateAsync, not mutate's callbacks: those fire for the last call only,
  // and a box ticked while "Bought everything" saves would swallow its answer.
  const save = async (changed: ShoppingLine[], kind: "one" | "all"): Promise<SharedTickResult | null> => {
    setFailed(null);
    try {
      return await tick.mutateAsync(changed);
    } catch {
      setFailed(kind);
      return null;
    }
  };

  // One request ticks every line not ticked yet. It adds nothing to the
  // fridge; it asks whether to.
  const buyAll = () => {
    const unticked = items.filter((item) => !ticked.has(item.name));
    setBought("saving");
    void save(lines(unticked, true), "all").then((result) => {
      const mine = result?.items.filter((item) => result.changed.includes(item.name)) ?? [];
      setBought(mine.length > 0 ? mine : null);
      setAsk(mine.length > 0);
    });
  };

  const undo = () => {
    if (!Array.isArray(bought)) return;
    const was = bought;
    setBought(null);
    setAsk(false);
    // The ticks are back on screen; so is the way to undo them.
    void save(lines(was, false), "all").then((result) => {
      if (!result) setBought(was);
    });
  };

  // Every ticked line, whoever ticked it: what is in the basket.
  const toFridge = () => {
    setAdded(false);
    setOpening(true);
    const rows = items.filter((item) => ticked.has(item.name)).map((item) => toFridgeRow(item, showPieces));
    void withKeepDates(rows, today).then((dated) => {
      setOpening(false);
      setAsk(false);
      setReview(dated);
    });
  };
  const toFridgeLabel = (label: string) => (opening ? t("shopping.toFridgeOpening") : label);

  return (
    <ListScreen eyebrow={eyebrow} hint={hint} count={t("shopping.inBasket", { done, total: items.length })}>
      <Lines items={items} ticked={ticked} onTick={(item, on) => void save(lines([item], on), "one")} />
      {/* The boxes have already sprung back; this says why. */}
      {failed && (
        <p role="alert" className={ui.alert}>{t(failed === "one" ? "shopping.tickFailed" : "shopping.ticksFailed")}</p>
      )}
      {addedNote}
      {bought ? (
        <div className={styles.status}>
          <p role="status" className={styles.muted}>{t("shopping.boughtAllDone")}</p>
          <button type="button" className={ui.secondary} onClick={undo} disabled={bought === "saving"}>
            {t("shopping.undo")}
          </button>
        </div>
      ) : (
        done < items.length && (
          <button type="button" className={ui.secondary} onClick={buyAll}>{t("shopping.boughtAll")}</button>
        )
      )}
      {ask ? (
        <div role="group" aria-labelledby={askId} className={styles.status}>
          <p id={askId} className={styles.ask}>{t("shopping.toFridgeAsk")}</p>
          <button type="button" className={ui.primary} onClick={toFridge} disabled={opening}>
            {toFridgeLabel(t("shopping.toFridgeYes"))}
          </button>
          <button type="button" className={ui.secondary} onClick={() => setAsk(false)} disabled={opening}>
            {t("shopping.toFridgeNo")}
          </button>
        </div>
      ) : (
        done > 0 && (
          <button type="button" className={ui.secondary} onClick={toFridge} disabled={opening}>
            {toFridgeLabel(t("shopping.toFridgeTicked"))}
          </button>
        )
      )}
      <p role="note" className={styles.note}>{t("shopping.staplesLeftOff")}</p>
      <CopyShare items={items} />
    </ListScreen>
  );
}
