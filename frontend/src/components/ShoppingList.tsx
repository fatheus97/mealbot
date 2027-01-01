import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { lookupKeepTime } from "../api";
import { useI18n, type I18n } from "../i18n";
import { useAuth, useShowPieces } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTodayISO } from "../hooks/useTodayISO";
import {
  useDraftShopping,
  useFridge,
  usePlanList,
  useSharedShopping,
  useStaples,
  useSendKeptTicks,
  useTicksWaiting,
  useTickSharedShopping,
  type ShoppingLine,
  type SharedTickResult,
} from "../hooks/useServerState";
import { countsPieces, formatAmount, pieceCount, tinCount } from "../utils/pieces";
import { knownPieceGrams } from "../utils/fridgeUnits";
import { addDaysISO, formatISODate, isConfirmed } from "../utils/planDates";
import type { IngredientAmount, StockItem } from "../types";
import { InfoHint } from "./InfoHint";
import { ReceiptScanner } from "./ReceiptScanner";
import { TracesNote } from "./TracesNote";
import ui from "../theme/ui.module.css";
import styles from "./ShoppingList.module.css";

// Plain-text render for Copy and Share, e.g. "Eggs — 200 g\nMilk — 500 g".
// It follows what is on screen: a list copied to the phone and read in the
// aisle should not switch units on the reader.
function listToText(items: IngredientAmount[], showPieces: boolean, i18n: I18n): string {
  return items
    .map((i) => `${i.name}: ${formatAmount(i.quantity_grams, i, showPieces, i18n).text}`)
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

/** The lines, each with a box when `tick` is given; a draft's have none. */
function Lines({ items, tick }: {
  items: IngredientAmount[];
  tick?: { ticked: Set<string>; onTick: (item: IngredientAmount, ticked: boolean) => void };
}) {
  const showPieces = useShowPieces();
  const i18n = useI18n();
  return (
    <ul className={styles.list}>
      {items.map((item) => {
        // A piece count is what you count into the trolley ("8 eggs"), so the
        // list shows it; the exact grams stay in the title, since the count
        // comes from a typical piece weight.
        const a = formatAmount(item.quantity_grams, item, showPieces, i18n);
        // The label names the box: "Eggs 200 g". The space keeps the two apart
        // there; flex layout drops it on screen.
        const line = (
          <>
            <span className={styles.name}>{item.name}</span>{" "}
            <span className={styles.qty} title={a.isPieces ? a.exactGrams : undefined}>{a.text}</span>
          </>
        );
        return (
          <li key={item.name}>
            {tick ? (
              <label className={styles.row}>
                <input
                  type="checkbox"
                  className={styles.box}
                  data-used="tick"
                  checked={tick.ticked.has(item.name)}
                  onChange={(e) => tick.onTick(item, e.target.checked)}
                />
                {line}
              </label>
            ) : (
              <span className={styles.row}>{line}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Copies `text` where the Clipboard API is missing or refused, as in some
 *  apps' built-in browsers. False when that does not work either. */
function copyWithoutClipboard(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true; // no keyboard on a phone
  area.style.position = "fixed"; // no scroll to it
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length); // iOS: select() does nothing on a read-only field
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/** `quiet`: another button is the next step, and only one is green. */
function CopyShare({ items, quiet = false }: { items: IngredientAmount[]; quiet?: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const showPieces = useShowPieces();
  const [copied, setCopied] = useState<"planner.copied" | "planner.copyFailed" | null>(null);
  // Feature-detected, not gated on the phone: a desktop browser that can
  // share gets the button too, and Copy is always there.
  const canShare = typeof navigator.share === "function";

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    const text = listToText(items, showPieces, i18n);
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = copyWithoutClipboard(text);
    }
    setCopied(ok ? "planner.copied" : "planner.copyFailed");
  };

  // Rejections include the user closing the share sheet.
  const share = () => {
    void navigator.share({ title: t("planner.shoppingList"), text: listToText(items, showPieces, i18n) }).catch(() => undefined);
  };

  return (
    <div className={styles.footer}>
      <button type="button" data-used="list_copy" onClick={() => void copy()} aria-label={t("planner.copyLabel")} className={ui.secondary}>
        {t(copied ?? "planner.copy")}
      </button>
      {canShare && (
        <button type="button" data-used="list_share" onClick={share} aria-label={t("planner.shareLabel")} className={quiet ? ui.secondary : ui.primary}>
          {t("planner.share")}
        </button>
      )}
    </div>
  );
}

/** Only for those who have any: to the others it says that something is missing. */
function StaplesNote() {
  const { t } = useI18n();
  const { userId } = useAuth();
  const { data: staples } = useStaples(userId);
  return staples?.length ? <p role="note" className={styles.note}>{t("shopping.staplesLeftOff")}</p> : null;
}

/** A failed load with its retry, or the loading line. */
function NotLoaded({ failed, retry }: { failed: boolean; retry: () => void }) {
  const { t } = useI18n();
  return failed ? (
    <div className={styles.status}>
      <p role="alert" className={ui.alert}>{t("shopping.loadFailed")}</p>
      <button type="button" className={ui.secondary} onClick={retry}>
        {t("shopping.retry")}
      </button>
    </div>
  ) : (
    <p role="status" className={styles.muted}>{t("shopping.loading")}</p>
  );
}

/** An open draft's own list (B9): what confirming it would add to the
 *  household's list, on Shopping and in the panel while the draft is open.
 *  No boxes: nothing of it is bought yet, and a tick here could not follow the
 *  line onto the shared list, whose ticks hold the amount and the meals they
 *  covered. Copy and Share are for taking it along anyway. */
export function DraftShoppingList({ planId, startDate, traces }: {
  planId: number;
  /** The form's date until Confirm saves it, as in PlanDraft. */
  startDate: string | null;
  /** The draft's own (TracesNote). */
  traces: string[] | undefined;
}) {
  const { t, locale } = useI18n();
  const list = useDraftShopping(planId, useTodayISO());
  const items = list.data ?? [];
  const eyebrow = (
    <span className={styles.draft}>
      {startDate ? t("shopping.forDraftFrom", { date: formatISODate(startDate, locale) }) : t("shopping.forDraft")}
    </span>
  );
  const hint = t("shopping.draftHint");

  if (!list.data) {
    return (
      <ListScreen eyebrow={eyebrow} hint={hint}>
        <NotLoaded failed={list.isError} retry={() => void list.refetch()} />
      </ListScreen>
    );
  }
  return (
    <ListScreen eyebrow={eyebrow} hint={hint}>
      {items.length === 0 ? (
        <p role="status" className={styles.note}>{t("shopping.draftNothingToBuy")}</p>
      ) : (
        <>
          <TracesNote traces={traces} className={styles.note} />
          <Lines items={items} />
          <StaplesNote />
          <CopyShare items={items} />
        </>
      )}
    </ListScreen>
  );
}

// The amount is the one on screen: the server keeps the tick only while the
// line needs no more than that.
const lines = (items: Pick<IngredientAmount, "name" | "quantity_grams">[], ticked: boolean): ShoppingLine[] =>
  items.map((item) => ({ name: item.name, quantity_grams: item.quantity_grams, ticked }));

// A bought line as a fridge row to review, at the amount the list showed: in
// pieces or tins when the list counts it so ("8 pcs" starts at 8 pcs), else grams. No
// date: a list knows none, where a scan estimates one.
function toFridgeRow(item: IngredientAmount, showPieces: boolean): StockItem {
  const { tin } = item;
  const count = tin
    ? tinCount(item.quantity_grams, tin)
    : countsPieces(item.canonical_name, showPieces) ? pieceCount(item.canonical_name, item.quantity_grams) : null;
  // Whole tins, and never less than the line asked for: 265 g is one tin, and
  // a fridge given 240 g of it would leave 25 g on the list.
  const grams = tin && count !== null ? Math.max(item.quantity_grams, count * tin.grams) : item.quantity_grams;
  const pieceGrams = tin ? grams / (count ?? 1) : knownPieceGrams(item.canonical_name ?? "");
  const pieces = count !== null && pieceGrams !== null;
  return {
    name: item.name,
    quantity_grams: pieces ? count * pieceGrams : item.quantity_grams,
    need_to_use: false,
    expiration_date: null,
    date_kind: null,
    unit: pieces ? "ks" : "g",
    piece_grams: pieces ? pieceGrams : null,
    tin,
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
          ({ keeps }): StockItem =>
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
  const waiting = useTicksWaiting();
  const { userId } = useAuth();
  const fridge = useFridge(userId);
  // Nothing confirmed, nothing planned to buy for.
  const noPlans = usePlanList(userId).data?.every((p) => !isConfirmed(p));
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
  // Its lines the person has been told lost their tick meanwhile.
  const told = useRef(new Set<string>());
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
  useSendKeptTicks(list.data !== undefined, (kept) => void save(kept, "all"));

  // The partner may be unpacking the same shopping: a merge adds, so food both
  // put in would be there twice. Their merge takes its lines off the list, or
  // unticks the ones bought short, so a line no longer ticked is worth asking
  // about, once. ponytail: two Adds within the same second still both land; a
  // check inside the merge, if that ever shows up.
  const beforeAdd = async (rows: StockItem[]): Promise<string | null> => {
    const { data, isError } = await list.refetch();
    // Unknown, then: the merge would add what a partner has put in already.
    if (isError) return t("shopping.loadFailed");
    const gone = (review ?? []).map((line) => line.name).filter(
      (name) => !data?.ticked.includes(name) && !told.current.has(name) && rows.some((row) => row.name === name),
    );
    if (gone.length === 0) return null;
    gone.forEach((name) => told.current.add(name));
    return t("shopping.toFridgeGone", { names: gone.join(", ") });
  };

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
            beforeAdd,
          }}
          // The merge reloads the list: what reached the fridge leaves it, and
          // its tick with it. Undo goes too, since unticking food already in
          // the fridge would only put it back on the list. A line bought short
          // stays with the rest, which nobody has bought, so it is unticked; a
          // row removed or renamed here says nothing about its line.
          onAdded={(rows) => {
            setReview(null);
            setBought(null);
            setAdded(true);
            const short = review.filter((line) => {
              const got = rows.filter((row) => row.name === line.name);
              return got.length > 0 && got.reduce((sum, row) => sum + row.quantity_grams, 0) < line.quantity_grams;
            });
            if (short.length > 0) void save(lines(short, false), "all");
          }}
        />
      </ListScreen>
    );
  }

  // The server answered with an error: a list kept from before would look like
  // today's. Without a signal it shows, and the line under it says so.
  if (!list.data || (list.notReadYet && list.isError && !list.noSignal)) {
    return (
      <ListScreen eyebrow={eyebrow} hint={hint}>
        <NotLoaded failed={list.isError} retry={() => void list.refetch()} />
      </ListScreen>
    );
  }

  if (items.length === 0) {
    return (
      <ListScreen eyebrow={eyebrow} hint={hint}>
        {addedNote}
        <p role="status" className={styles.note}>{t(noPlans ? "shopping.noPlans" : "shopping.nothingToBuy")}</p>
      </ListScreen>
    );
  }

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
      told.current.clear();
      setReview(dated);
    });
  };
  const toFridgeLabel = (label: string) => (opening ? t("shopping.toFridgeOpening") : label);

  return (
    <ListScreen eyebrow={eyebrow} hint={hint} count={t("shopping.inBasket", { done, total: items.length })}>
      <TracesNote traces={list.data.traces} className={styles.note} />
      <Lines items={items} tick={{ ticked, onTick: (item, on) => void save(lines([item], on), "one") }} />
      {(waiting || list.noSignal || list.notReadYet) && (
        <p role="status" className={styles.muted}>
          {t(waiting || list.noSignal ? "shopping.noSignal" : "shopping.loading")}
        </p>
      )}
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
          <button type="button" className={ui.secondary} data-used="bought_all" onClick={buyAll}>{t("shopping.boughtAll")}</button>
        )
      )}
      {ask ? (
        <div role="group" aria-labelledby={askId} className={styles.status}>
          <p id={askId} className={styles.ask}>{t("shopping.toFridgeAsk")}</p>
          <button type="button" className={ui.primary} data-used="list_to_fridge" onClick={toFridge} disabled={opening}>
            {toFridgeLabel(t("shopping.toFridgeYes"))}
          </button>
          <button type="button" className={ui.secondary} onClick={() => setAsk(false)} disabled={opening}>
            {t("shopping.toFridgeNo")}
          </button>
        </div>
      ) : (
        done > 0 && (
          <button type="button" className={ui.secondary} data-used="list_to_fridge" onClick={toFridge} disabled={opening}>
            {toFridgeLabel(t("shopping.toFridgeTicked"))}
          </button>
        )
      )}
      <StaplesNote />
      <CopyShare items={items} quiet={ask} />
    </ListScreen>
  );
}
