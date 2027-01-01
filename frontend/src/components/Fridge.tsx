import { useState, useEffect, useMemo, useCallback, useRef, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext.tsx";
import { useIsMobile } from "../hooks/useIsMobile";
import { cachedShelf, shelfSaveKey, ShelfChangedError, useFridge, useMergeFridge, useRecordWaste, useUpdateFridge, useUserProfile } from "../hooks/useServerState";
import type { FridgeUnit, StockItem, Tin, WasteEntry, RemovalWasteReason } from "../types";
import { ReceiptScanner } from "./ReceiptScanner";
import { FridgeItemEditor, type FridgeItemValues } from "./FridgeItemEditor";
import { ConfirmDialog } from "./ConfirmDialog";
import { FloatingAlert } from "./FloatingAlert";
import { InfoHint } from "./InfoHint";
import { Menu } from "./Menu";
import { PastMeals } from "./PastMeals";
import { Rests } from "./Rests";
import { DateKindHint } from "./DateKindHint";
import { useI18n } from "../i18n";
import { arrivedByHistory, cameFrom, currentView, navigate, useView, type View } from "../navigation/view";
import { isExpired, leftAfterPlans, namesToUseSoon } from "../utils/expiry";
import { todayISO } from "../utils/planDates";
import { formatISODate } from "../utils/planDates";
import { chipKey, useUseUpStore } from "../store/useUseUpStore";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { formatStockAmount, packsText, shownUnit } from "../utils/fridgeUnits";
import { useTodayISO } from "../hooks/useTodayISO";
import ui from "../theme/ui.module.css";
import styles from "./Fridge.module.css";
import confirm from "./ConfirmDialog.module.css";

type PendingRemoval =
  | { kind: "item"; index: number; name: string; amount: string }
  | { kind: "group"; indices: number[]; name: string; batchCount: number };

/** StockItem extended with a stable identity for edit-safe rendering. */
interface EditableStockItem extends StockItem {
  _editId: number;
}

interface GroupedItem {
  key: string;
  displayName: string;
  totalQuantity: number;
  plannedQuantity: number;
  // The unit the total is shown in: the batches' own when they all share it
  // (and, for pieces, one piece weight), else grams, which always add up.
  unit: FridgeUnit;
  pieceGrams: number | null;
  // Batches share a name, so they share this too.
  tin?: Tin;
  earliestExpiration: string | null;
  batchCount: number;
  flatIndices: number[];
}

type SortKey = "name" | "quantity" | "expires";

/** How much of a row the plans will use, never more than it holds: an amount
 *  just lowered here still has the plan's share from before. */
const plannedOf = (item: StockItem) => item.quantity_grams - leftAfterPlans(item);

export function Fridge({
  onStartRestock,
  panel = null,
}: {
  onStartRestock?: () => void;
  /** The right panel's slot on a wide computer: the list lives there, in
   *  view beside every screen, while the editor and scan stay screens. */
  panel?: HTMLElement | null;
}) {
  const { t, tn, locale } = useI18n();
  const { userId } = useAuth();
  const isMobile = useIsMobile();
  // An item's amount in its own unit: "250 g", "1000 ml", "6 ks".
  const amountOf = (item: StockItem, grams = item.quantity_grams) =>
    formatStockAmount(grams, item.unit, item.piece_grams, { t, tn, locale }, item.tin);

  const queryClient = useQueryClient();
  const { data: serverFridge, dataUpdatedAt, isLoading, error: fetchError, refetch } = useFridge(userId);
  // A page in view over midnight: yesterday's meals use nothing any more, and
  // the shopping list beside this one reads itself again then too.
  const today = useTodayISO();
  const readOn = useRef(today);
  useEffect(() => {
    if (readOn.current === today) return;
    readOn.current = today;
    void refetch();
  }, [today, refetch]);
  const savesPending = useIsMutating({ mutationKey: shelfSaveKey("fridge") });
  const updateFridgeMutation = useUpdateFridge();
  const mergeMutation = useMergeFridge();
  // Shares the ['userProfile', userId] query cache with Settings, so this
  // costs no extra request beyond the app's existing profile fetch.
  const { data: profile } = useUserProfile(userId);
  const needToUseEnabled = profile?.need_to_use_enabled ?? true;
  // The New form on screen and its use-up chips: in the right panel, a
  // use-soon row's "+" adds to them (B6, board D-New).
  const useUpTarget = useUseUpStore((s) => s.target);
  const useUpChips = useUseUpStore((s) => (s.target ? s.lists[s.target].chips : null));
  // Opt-in, so the fallback is false: until the profile has loaded, or for a
  // user who never enabled it, the remove dialog asks nothing extra.
  const wasteTrackingEnabled = profile?.waste_tracking_enabled ?? false;
  const recordWasteMutation = useRecordWaste();

  // What the local list was last seeded from, and that list's version: every
  // save sends it, so a list made from an out-of-date copy is refused (409).
  const seededFrom = useRef<StockItem[] | null>(null);
  const seededToken = useRef<string | null>(null);
  const nextEditId = useRef(0);
  const assignId = (): number => nextEditId.current++;
  const [fridge, setFridge] = useState<EditableStockItem[]>([]);
  // A save that failed. The edit is still in the list on screen, and only this
  // says that it is not stored, so it stays until it is, or until dismissed.
  // `again` sends that list once more; null once a reload took the edit away.
  const [failed, setFailed] = useState<{ message: string; again: (() => void) | null } | null>(null);
  // A refused save. It stays until dismissed or the next edit: the edit has just
  // vanished from the list, and this is the only thing that says why.
  const [refusal, setRefusal] = useState<{ message: string } | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  // Whether the amounts are what is at home now, or what the confirmed plans'
  // meals leave of it (owner, 2026-12-27). Only the first can be edited.
  const [wantsLeft, setWantsLeft] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  // Stable group order — only changes on load, save, add, remove, and sort toggle
  const [groupOrder, setGroupOrder] = useState<string[]>([]);
  const [modalState, setModalState] = useState<{ mode: "add" | "edit"; editIndex: number | null } | null>(null);
  // The item editor is a screen of its own (/app/fridge/item), so the phone's
  // Back leaves it as the arrow does. The list stays mounted under it.
  const view = useView();
  const editing = modalState !== null && view === "fridgeItem";
  // Set from the editor closing itself until the view leaves it: in that gap
  // the editor's path is still current with nothing to show, which is also
  // what a reload looks like, and only a reload is sent to the list.
  const leavingEditor = useRef(false);
  // What had the focus when the editor opened, to have it again on return.
  const editorOpener = useRef<HTMLElement | null>(null);
  // The screen it opened from: on a wide computer the list is in the right
  // panel, beside every screen, so the way back is not always the list's.
  const editorFrom = useRef<View | null>(null);
  // Scan is a screen of its own too (/app/fridge/scan). The scanner stays
  // mounted under it, so a review list of paid scans survives leaving it.
  const scanning = view === "scan";
  // Scan is the screen's one way in, so the focus returns to it by a ref:
  // Safari does not focus a clicked button, and a reload has no opener.
  const scanButton = useRef<HTMLButtonElement>(null);
  const scanBack = useRef<HTMLButtonElement>(null);
  const wasScanning = useRef(false);
  // An add that closed the scan screen: say so once the list is back.
  const addedOnReturn = useRef(false);
  // closeScan ran and its step back has not landed yet.
  const leavingScan = useRef(false);
  // "Items added", said on the list the scan screen returns to.
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), 3000);
    return () => clearTimeout(timer);
  }, [added]);
  const sortId = useId();
  const scanTitleId = useId();
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  // The "where did it go?" answer for the removal currently being confirmed.
  // null = unanswered, which is a first-class outcome: the removal goes through
  // and nothing is recorded. Defaulting to either value would bias the data —
  // "eaten" undercounts waste, "thrown out" invents it — and forcing a choice
  // taxes every removal to serve a question the user never asked for.
  const [wasteAnswer, setWasteAnswer] = useState<RemovalWasteReason | null>(null);

  /** Build grouped items from the flat fridge array. */
  const buildGroups = useCallback((items: EditableStockItem[]): GroupedItem[] => {
    const groups = new Map<string, GroupedItem>();

    items.forEach((item, index) => {
      const trimmed = item.name.trim().toLowerCase();
      if (!trimmed) {
        // Blank items get a stable key from their _editId
        const stableKey = `__blank_${item._editId}`;
        groups.set(stableKey, {
          key: stableKey,
          displayName: "",
          totalQuantity: item.quantity_grams,
          plannedQuantity: plannedOf(item),
          unit: shownUnit(item.unit, item.piece_grams),
          pieceGrams: item.piece_grams ?? null,
          earliestExpiration: item.expiration_date ?? null,
          batchCount: 1,
          flatIndices: [index],
        });
        return;
      }

      const existing = groups.get(trimmed);
      if (existing) {
        // Merging into a multi-batch group: switch GroupedItem.key to name-based
        if (existing.batchCount === 1 && existing.key !== trimmed) {
          existing.key = trimmed;
        }
        const before = existing.totalQuantity;
        existing.totalQuantity += item.quantity_grams;
        existing.plannedQuantity += plannedOf(item);
        const unit = shownUnit(item.unit, item.piece_grams);
        const alike = item.piece_grams === existing.pieceGrams;
        if (unit === "ks" && existing.unit === "ks" && !alike && !item.tin && !existing.tin && existing.pieceGrams && item.piece_grams) {
          // Two onions and three bigger ones are five onions.
          existing.pieceGrams = existing.totalQuantity / (before / existing.pieceGrams + item.quantity_grams / item.piece_grams);
        } else if (unit !== existing.unit || (unit === "ks" && !alike)) {
          existing.unit = "g";
          existing.pieceGrams = null;
        }
        existing.flatIndices.push(index);
        existing.batchCount++;
        if (item.expiration_date) {
          if (!existing.earliestExpiration || item.expiration_date < existing.earliestExpiration) {
            existing.earliestExpiration = item.expiration_date;
          }
        }
      } else {
        // Single item: use stable _editId key so edits don't change position
        const stableKey = `__item_${item._editId}`;
        groups.set(trimmed, {
          key: stableKey,
          displayName: item.name,
          totalQuantity: item.quantity_grams,
          plannedQuantity: plannedOf(item),
          unit: shownUnit(item.unit, item.piece_grams),
          pieceGrams: item.piece_grams ?? null,
          tin: item.tin,
          earliestExpiration: item.expiration_date ?? null,
          batchCount: 1,
          flatIndices: [index],
        });
      }
    });

    return Array.from(groups.values());
  }, []);

  /** Sort groups by the current sort key/direction. */
  const sortGroups = useCallback((groups: GroupedItem[], key: SortKey, dir: "asc" | "desc", left = false): string[] => {
    const sorted = [...groups];
    const sortedBy = (g: GroupedItem) => g.totalQuantity - (left ? g.plannedQuantity : 0);
    sorted.sort((a, b) => {
      let cmp: number;
      if (key === "name") {
        cmp = a.displayName.localeCompare(b.displayName);
      } else if (key === "quantity") {
        cmp = sortedBy(a) - sortedBy(b);
      } else {
        const aDate = a.earliestExpiration ?? "";
        const bDate = b.earliestExpiration ?? "";
        if (!aDate && !bDate) cmp = 0;
        else if (!aDate) cmp = 1;
        else if (!bDate) cmp = -1;
        else cmp = aDate.localeCompare(bDate);
      }
      return dir === "asc" ? cmp : -cmp;
    });
    return sorted.map(g => g.key);
  }, []);

  /** Recompute and freeze group order from the current fridge state. */
  const refreshGroupOrder = useCallback((items: EditableStockItem[], key: SortKey, dir: "asc" | "desc") => {
    const groups = buildGroups(items);
    setGroupOrder(sortGroups(groups, key, dir));
  }, [buildGroups, sortGroups]);

  // An edit or remove dialog holds its row by index, into the list it opened on.
  const holdsRow = pendingRemoval !== null || modalState?.mode === "edit";

  useEffect(() => {
    if (!serverFridge || userId === null) return;
    // The list can reload at any moment (a focus refetch brings a partner's
    // edit). Not under a dialog holding a row: the index would then point at
    // something else, and its save goes out with the old token and is refused
    // instead. Not under a save of ours: the local list is ahead of the cache.
    // Except the first seed: until then there is no list for anything to hold.
    if (seededFrom.current !== null && (holdsRow || savesPending > 0)) return;
    // dataUpdatedAt re-runs this for a reload that moved only the token (an
    // empty fridge stays the same reference).
    seededToken.current = cachedShelf(queryClient, "fridge", userId)?.token ?? null;
    if (serverFridge === seededFrom.current) return;
    seededFrom.current = serverFridge;
    const copy: EditableStockItem[] = serverFridge.map(item => ({
      ...JSON.parse(JSON.stringify(item)),
      _editId: assignId(),
    }));
    setFridge(copy);
    refreshGroupOrder(copy, sortKey, sortDir);
    setFailed((f) => f && { ...f, again: null });
  // dataUpdatedAt, savesPending and refusal are not read here: they are what
  // re-runs this when a reload or a hold ends. A sort change re-runs it too and
  // stops at the seededFrom check, so it cannot drop a failed edit.
  }, [serverFridge, dataUpdatedAt, savesPending, holdsRow, refusal, refreshGroupOrder, queryClient, userId, sortKey, sortDir]);

  // Live group data (totals, indices) — recomputes on edits, but ORDER is from groupOrder
  const groupedItems = useMemo(() => buildGroups(fridge), [fridge, buildGroups]);

  const anyPlanned = groupedItems.some((g) => g.plannedQuantity > 0);
  const showsLeft = wantsLeft && anyPlanned;

  // Stable-ordered groups: use frozen order, look up live data. What is left
  // after the plans is not edited, so nothing there needs a frozen order.
  const sortedGroups = useMemo(() => {
    const groupMap = new Map(groupedItems.map(g => [g.key, g]));
    const ordered: GroupedItem[] = [];
    // Render groups in the frozen order
    const order = showsLeft ? sortGroups(groupedItems, sortKey, sortDir, true) : groupOrder;
    for (const key of order) {
      const g = groupMap.get(key);
      if (g) ordered.push(g);
    }
    // Append any new groups not yet in the order (e.g. newly added items)
    for (const g of groupedItems) {
      if (!order.includes(g.key)) ordered.push(g);
    }
    return ordered;
  }, [groupedItems, groupOrder, showsLeft, sortGroups, sortKey, sortDir]);

  /** Persist the given fridge items to the backend. `added` is the row an Add
   *  put among them: it goes in also when the list has changed meanwhile. */
  const persistFridge = (items: EditableStockItem[], onSaved?: () => void, added?: EditableStockItem) => {
    if (!userId) return;
    setRefusal(null);
    setFailed(null);
    // Strip the client-only _editId before sending to the backend.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const clean = ({ _editId, ...rest }: EditableStockItem): StockItem => rest;
    const cleaned = items.filter((item) => item.name.trim() !== "").map(clean);
    // mutateAsync, not mutate's callbacks: those fire only for the observer's
    // latest mutate, so an earlier queued save would succeed or fail unheard.
    updateFridgeMutation.mutateAsync({ userId, items: cleaned, token: seededToken.current }).then(
      () => {
        // Every save carries the whole list, so also the edit that failed before.
        setFailed(null);
        onSaved?.();
      },
      (err: unknown) => {
        if (err instanceof ShelfChangedError) {
          // Forget the seed, so whatever comes back replaces the refused edit,
          // even an empty list, which keeps its reference across a reload.
          seededFrom.current = [];
          if (added) {
            // It takes nothing from what was saved meanwhile, so it goes in too.
            mergeMutation.mutateAsync({
              items: [clean(added)],
              generationIds: [],
              copy: { rateLimited: err.message, fallback: err.message, connectionLost: t("receipt.mergeConnectionLost") },
            }).catch((e: unknown) => setRefusal({ message: e instanceof Error ? e.message : err.message }));
            return;
          }
          setRefusal({ message: err.message });
          return;
        }
        const msg = err instanceof Error ? err.message : t("fridge.unknownError");
        // Without `added`: if only the answer got lost, the row is stored, and
        // adding it to the changed list would double it.
        setFailed({ message: t("fridge.saveFailed", { message: msg }), again: () => persistFridge(items, onSaved) });
      },
    );
  };

  const requestRemoveItem = (index: number) => {
    const item = fridge[index];
    if (!item) return;
    setWasteAnswer(null);
    setPendingRemoval({
      kind: "item",
      index,
      name: item.name || "this item",
      amount: amountOf(item),
    });
  };

  const requestRemoveGroup = (group: GroupedItem) => {
    setWasteAnswer(null);
    setPendingRemoval({
      kind: "group",
      indices: group.flatIndices,
      name: group.displayName || "this group",
      batchCount: group.batchCount,
    });
  };

  const cancelRemoval = () => {
    setPendingRemoval(null);
    setWasteAnswer(null);
  };

  const confirmRemoval = () => {
    if (!pendingRemoval) return;
    const indices =
      pendingRemoval.kind === "item" ? [pendingRemoval.index] : pendingRemoval.indices;
    // Read the outgoing rows BEFORE the splice — after it, the indices point at
    // whatever shifted into their place, and a group removal would report the
    // wrong items entirely.
    const removed = indices
      .map((idx) => fridge[idx])
      .filter((item): item is EditableStockItem => item !== undefined);

    // Sort descending so splices don't shift later indices.
    const sorted = [...indices].sort((a, b) => b - a);
    const updated = [...fridge];
    for (const idx of sorted) updated.splice(idx, 1);
    setFridge(updated);
    refreshGroupOrder(updated, sortKey, sortDir);

    // One entry per BATCH — removing a group of three batches records three
    // rows, because each carries its own quantity and expiry, which is the whole
    // point of keeping them separate.
    const entries: WasteEntry[] =
      wasteTrackingEnabled && wasteAnswer !== null
        ? removed.map((item) => ({
            name: item.name,
            quantity_grams: item.quantity_grams,
            expiration_date: item.expiration_date ?? null,
            date_kind: item.date_kind ?? null,
            reason: wasteAnswer,
            source: "fridge_delete",
          }))
        : [];
    // Recorded only once the removal is accepted: a refused one left the item in
    // the fridge, and redoing it as told would record it twice. The answer is
    // optional metadata, so a failed capture deliberately has no error surface.
    persistFridge(updated, () => {
      if (entries.length > 0) recordWasteMutation.mutate(entries);
    });

    setPendingRemoval(null);
    setWasteAnswer(null);
    if (modalState !== null) closeEditor();
  };

  const openEditor = (state: { mode: "add" | "edit"; editIndex: number | null }) => {
    editorOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    editorFrom.current = view;
    leavingEditor.current = false;
    setModalState(state);
    navigate("fridgeItem");
  };
  const openAddModal = () => openEditor({ mode: "add", editIndex: null });
  const openScan = () => navigate("scan");
  // As the editor closes: a step back when the app pushed the screen.
  const closeScan = () => {
    leavingScan.current = true;
    if (cameFrom() !== null) window.history.back();
    else navigate("fridge", { replace: true });
  };
  const sayAdded = useCallback(() => setAdded(true), []);
  // The add can land after the user left the scan screen (Back while it was
  // on its way). It must not step history then: that would leave whatever
  // screen they went to. The callback dates from the tap, so ask the URL.
  const scanAdded = () => {
    if (currentView() !== "scan") {
      sayAdded();
      return;
    }
    addedOnReturn.current = true;
    // A Back already on its way still reads as "scan" until popstate lands.
    if (!leavingScan.current) closeScan();
  };
  const openEditModal = (flatIndex: number) => openEditor({ mode: "edit", editIndex: flatIndex });

  // Back to the list, the way it came: a step back in history when the app
  // pushed the editor, else the editor's entry becomes the list.
  const closeEditor = () => {
    setModalState(null);
    leavingEditor.current = true;
    if (cameFrom() !== null) window.history.back();
    else navigate("fridge", { replace: true });
  };

  const handleModalOk = (values: FridgeItemValues) => {
    let updated: EditableStockItem[];
    let added: EditableStockItem | undefined;
    if (modalState?.mode === "add") {
      added = {
        name: values.name,
        quantity_grams: values.quantity_grams,
        need_to_use: values.need_to_use,
        expiration_date: values.expiration_date,
        date_kind: values.date_kind,
        unit: values.unit,
        piece_grams: values.piece_grams,
        // Said, so a save under way cannot lend it another row's opened day.
        opened_on: null,
        pack_grams: null,
        _editId: assignId(),
      };
      updated = [...fridge, added];
    } else if (modalState?.mode === "edit" && modalState.editIndex !== null) {
      updated = [...fridge];
      const before = updated[modalState.editIndex];
      // More of it and a later date: a new pack was typed over the open one.
      const isNewPack =
        !!before.opened_on &&
        values.quantity_grams > before.quantity_grams &&
        (values.expiration_date ?? "") > (before.expiration_date ?? "");
      updated[modalState.editIndex] = {
        ...before,
        name: values.name,
        quantity_grams: values.quantity_grams,
        need_to_use: values.need_to_use,
        expiration_date: values.expiration_date,
        date_kind: values.date_kind,
        unit: values.unit,
        piece_grams: values.piece_grams,
        opened_on: isNewPack || !values.opened ? null : before.opened_on ?? todayISO(),
      };
    } else {
      closeEditor();
      return;
    }
    setFridge(updated);
    refreshGroupOrder(updated, sortKey, sortDir);
    persistFridge(updated, undefined, added);
    closeEditor();
  };

  const toggleSort = (key: SortKey) => {
    const newDir = sortKey === key
      ? (sortDir === "asc" ? "desc" : "asc")
      : "asc";
    setSortKey(key);
    setSortDir(newDir);
    // Re-freeze order with current live data
    const groups = buildGroups(fridge);
    setGroupOrder(sortGroups(groups, key, newDir));
  };

  const toggleGroup = (key: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Leaving the editor's path closes it unsaved, as the arrow does: the
  // system Back, or the sidebar on a desktop. Reset while rendering, the way
  // React resets state on a changed input, so no stale editor ever draws.
  const [shownView, setShownView] = useState(view);
  if (view !== shownView) {
    setShownView(view);
    if (view !== "fridgeItem" && modalState !== null) {
      setModalState(null);
      // A remove question asked from the editor goes with it: the list was
      // hidden, so the editor is the only place one could come from.
      setPendingRemoval(null);
      setWasteAnswer(null);
    }
  }

  useEffect(() => {
    if (view !== "fridgeItem") {
      leavingEditor.current = false;
      return;
    }
    if (modalState !== null || leavingEditor.current) return;
    // The editor's path with no item to show: Forward onto it, a reload, or a
    // link. When the app pushed it, the list is the entry behind it, so step
    // back; rewriting it would leave two list entries and a Back that does
    // nothing. A link has nothing behind it in the app, so it becomes the list.
    leavingEditor.current = true;
    if (cameFrom() !== null) window.history.back();
    else navigate("fridge", { replace: true });
  }, [view, modalState]);

  // Back on the screen the editor opened from, the focus goes where it was:
  // the row or Add that opened it. Not under a remove dialog, which places it
  // itself, and not on a screen the user went to instead (a sidebar link
  // keeps the focus it was given).
  // ponytail: a save's answer reseeds the list with new row keys, which
  // remounts the rows and drops this focus to the page; keep _editId across
  // a reseed of the same rows if keyboard users need it after Save too.
  // The editor closes by a step back (closeEditor, the system Back); a link
  // out of it, even to that same screen, is a push.
  useEffect(() => {
    if (view === "fridgeItem") return;
    const opener = editorOpener.current;
    editorOpener.current = null;
    const back = view === editorFrom.current && arrivedByHistory();
    if (opener?.isConnected && back && pendingRemoval === null) opener.focus();
  }, [view, pendingRemoval]);

  // On a wide computer the list and its remove dialog live in the right
  // panel's fridge slot.
  const inPanel = (node: ReactNode) => (panel ? createPortal(node, panel) : node);

  // Into the scan screen, the focus goes to its way back; out of it, to Scan,
  // else it would stay on a hidden control. Never on a first mount. A way out
  // to another screen leaves Scan hidden, and focus() skips a hidden element.
  // "Items added" waits until the list has shown: a live region changed
  // while hidden, or shown with its text in it, is not reliably read out.
  useEffect(() => {
    let sayLater: ReturnType<typeof setTimeout> | undefined;
    if (scanning) scanBack.current?.focus();
    else if (wasScanning.current) {
      leavingScan.current = false;
      scanButton.current?.focus();
      if (addedOnReturn.current) {
        addedOnReturn.current = false;
        // ponytail: a fixed delay past a frame or two; screen readers pick up a
        // region shown with its text already in it unreliably.
        sayLater = setTimeout(sayAdded, 100);
      }
    }
    wasScanning.current = scanning;
    return () => clearTimeout(sayLater);
  }, [scanning, sayAdded]);

  if (!userId) {
    return (
      <section className={styles.screen}>
        <h2 className={styles.title}>{t("fridge.title")}</h2>
        <p className={styles.muted}>{t("fridge.loginPrompt")}</p>
      </section>
    );
  }

  // A group's batches ordered earliest-expiration first (null dates last).
  const sortedBatchIndices = (group: GroupedItem): number[] =>
    [...group.flatIndices].sort((a, b) => {
      const aDate = fridge[a].expiration_date ?? "";
      const bDate = fridge[b].expiration_date ?? "";
      if (!aDate && !bDate) return 0;
      if (!aDate) return 1;
      if (!bDate) return -1;
      return aDate.localeCompare(bDate);
    });

  // A row's date with its kind: the pack's own words, or, for an estimate,
  // just the date — the hint icon (`dateHint` below) is what says it was
  // estimated and whose, so the row text doesn't repeat it on every line
  // (ticket fatheus97/mealbot-tickets#18). An unknown kind (legacy, or typed
  // by hand) and an undated row keep `plain`. A group's line stays plain: its
  // batches carry the kinds.
  const datePhrase = (item: StockItem, plain: string): string => {
    if (!item.expiration_date) return plain;
    const date = item.expiration_date ? formatISODate(item.expiration_date, locale) : "—";
    switch (item.date_kind) {
      case "use_by": return t("storage.rowUseBy", { date });
      case "best_before": return t("storage.rowBestBefore", { date });
      default: return plain;
    }
  };
  const dateHint = (item: StockItem) => (item.expiration_date ? <DateKindHint kind={item.date_kind} opened={!!item.opened_on} /> : null);

  // Past-dated food is out of planning until the user re-dates it, so it says
  // so instead of "use soon", which would contradict it.
  const tags = (batches: StockItem[]) => {
    const packs = batches.length === 1 ? packsText(batches[0], { t, tn, locale }) : null;
    return (
      <>
        {packs && <span className={ui.tag}>{packs}</span>}
        {batches.some((b) => b.opened_on) && <span className={ui.tag}>{t("fridge.opened")}</span>}
        {batches.some(isExpired) ? (
          <span className={`${ui.tag} ${styles.past}`}>{t("receipt.pastDate")}</span>
        ) : needToUseEnabled && batches.some((b) => b.need_to_use) ? (
          <span className={ui.tag}>{t("fridge.useSoon")}</span>
        ) : null}
      </>
    );
  };

  // The panel's "+" on a use-soon row while a New form is on screen: one
  // toggle, so the focus stays on it as it turns to the added tick.
  // Not for food the confirmed plans use up: a new plan cannot count on it.
  const plusButton = (name: string, toUseUp: boolean) => {
    if (!panel || !useUpTarget || !useUpChips || !needToUseEnabled || !toUseUp || !name.trim()) return null;
    const added = useUpChips.some((c) => chipKey(c) === chipKey(name));
    return (
      <button
        type="button"
        aria-pressed={added}
        aria-disabled={!added && useUpChips.length >= FIELD_LIMITS.ingredientsToUse}
        aria-label={t(useUpTarget === "plan_ahead" ? "fridge.addToPlan" : "fridge.addToCook", { name })}
        data-used="use_up"
        onClick={() => useUseUpStore.getState().toggle(useUpTarget, name)}
        className={styles.add}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={added ? 2.4 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={added ? "M5 12.5l4.5 4.5L19 7.5" : "M12 5v14M5 12h14"} />
        </svg>
      </button>
    );
  };

  const groupAmount = (group: GroupedItem, grams: number) =>
    formatStockAmount(grams, group.unit, group.pieceGrams, { t, tn, locale }, group.tin);

  // Under a food the plans will use: how much of it, or, with the amounts
  // showing what is left, how much there is now.
  const planLine = (planned: number, amount: (grams: number) => string, total: number) =>
    planned > 0 ? (
      <span>{showsLeft ? t("fridge.atHome", { amount: amount(total) }) : t("fridge.planned", { amount: amount(planned) })}</span>
    ) : null;

  // Nothing left of it: quieter, so what a new plan can use stands out.
  const rowClass = (add: ReactNode, left: number) =>
    [styles.row, add && styles.withAdd, showsLeft && left <= 0 && styles.gone].filter(Boolean).join(" ");

  // One batch: its name and amount open the editor, the date line sits under
  // them, and × asks to remove it. What is left after the plans is only read:
  // an amount typed there would be taken for the one at home.
  const itemRow = (flatIdx: number, label: string, key: string | number, add: ReactNode = null) => {
    const item = fridge[flatIdx];
    const left = leftAfterPlans(item);
    return (
      <li key={key} className={rowClass(add, left)}>
        {showsLeft ? (
          <div className={styles.open}>
            <span className={styles.name}>{label}</span>
            <span className={styles.qty}>{amountOf(item, left)}</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => openEditModal(flatIdx)}
            aria-label={t("fridge.editItem", { name: label, amount: amountOf(item) })}
            className={styles.open}
          >
            <span className={styles.name}>{label}</span>
            <span className={styles.qty}>{amountOf(item)}</span>
          </button>
        )}
        <p className={styles.when}>
          <span>
            {item.expiration_date ? datePhrase(item, t("fridge.expires", { date: formatISODate(item.expiration_date, locale) })) : "—"}
            {dateHint(item)}
          </span>
          {planLine(plannedOf(item), (grams) => amountOf(item, grams), item.quantity_grams)}
          {tags([item])}
        </p>
        {add}
        {!showsLeft && (
          <button type="button" onClick={() => requestRemoveItem(flatIdx)} aria-label={t("fridge.remove")} className={styles.remove}>
            ×
          </button>
        )}
      </li>
    );
  };

  // Batches of one food: the row opens and closes the group, whose batches
  // sit indented under it. It answers "use soon" for its in-date batches,
  // whatever their order on the server.
  const groupRow = (group: GroupedItem) => {
    const open = expandedGroups.has(group.key);
    const batches = group.flatIndices.map((i) => fridge[i]);
    const add = plusButton(group.displayName, namesToUseSoon(batches).length > 0);
    const left = group.totalQuantity - group.plannedQuantity;
    const amount = groupAmount(group, showsLeft ? left : group.totalQuantity);
    return (
      <li key={group.key}>
        <div className={rowClass(add, left)}>
          <button
            type="button"
            onClick={() => toggleGroup(group.key)}
            aria-expanded={open}
            aria-label={`${group.displayName}, ${amount}`}
            className={styles.open}
          >
            <span className={styles.name}>
              <span aria-hidden="true" className={styles.chevron}>{open ? "▾" : "▸"}</span>
              {group.displayName}
            </span>
            <span className={styles.qty}>{amount}</span>
          </button>
          <p className={styles.when}>
            <span>
              {tn("fridge.batches", group.batchCount)}
              {group.earliestExpiration && ` · ${t("fridge.earliest", { date: formatISODate(group.earliestExpiration, locale) })}`}
            </span>
            {planLine(group.plannedQuantity, (grams) => groupAmount(group, grams), group.totalQuantity)}
            {tags(batches)}
          </p>
          {add}
          {!showsLeft && (
            <button type="button" onClick={() => requestRemoveGroup(group)} aria-label={t("fridge.removeAll")} className={styles.remove}>
              ×
            </button>
          )}
        </div>
        {open && (
          <ul className={styles.batches}>
            {sortedBatchIndices(group).map((flatIdx, n) =>
              itemRow(flatIdx, t("fridge.batchN", { n: n + 1 }), `${group.key}_batch_${n}`),
            )}
          </ul>
        )}
      </li>
    );
  };

  // A food with one pack: its row, with the panel's "+" when use soon.
  const singleRow = (item: EditableStockItem, flatIdx: number) =>
    itemRow(flatIdx, item.name || "—", item._editId, plusButton(item.name, namesToUseSoon([item]).length > 0));

  const sortLabels: Record<SortKey, string> = {
    expires: t("fridge.sortExpires"),
    name: t("fridge.sortName"),
    quantity: t("fridge.sortQty"),
  };

  // Over the editor when the item is one pack of a group: which pack it is.
  const editIndex = modalState?.mode === "edit" ? modalState.editIndex : null;
  const editedPack = (() => {
    if (editIndex === null) return undefined;
    const group = groupedItems.find((g) => g.batchCount > 1 && g.flatIndices.includes(editIndex));
    if (!group) return undefined;
    const n = sortedBatchIndices(group).indexOf(editIndex) + 1;
    return t("fridgeItem.packOf", { name: group.displayName, n, total: group.batchCount });
  })();

  const list = (
    <section className={styles.screen} hidden={!panel && view !== "fridge"}>
      <div className={styles.head}>
        <div>
          {fridge.length > 0 && <p className={ui.eyebrow}>{tn("fridge.count", sortedGroups.length)}</p>}
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{t("fridge.title")}</h2>
            <InfoHint label={t("fridge.titleHintLabel")} text={t("fridge.titleHint")} />
          </div>
        </div>
        {/* Start fresh waits for the first load like Add: the dialog
            captures the list's token. */}
        {onStartRestock && (
          <Menu label={t("fridge.actions")}>
            <div className={ui.menuRow}>
              <button type="button" data-used="start_fresh" onClick={onStartRestock} disabled={!serverFridge} className={ui.menuItem}>
                {t("fridge.startFresh")}
              </button>
              <InfoHint label={t("fridge.startFreshHintLabel")} text={t("fridge.startFreshHint")} />
            </div>
          </Menu>
        )}
      </div>

      {/* Both ways in, up here and not after a possibly long list, so neither
          needs a scroll to reach (feedback report #19, owner 2026-12-27). */}
      <div>
        <div className={styles.actions}>
          {/* Not before the list has loaded: a save would replace the whole
              fridge with what was added, with no version to refuse it by. */}
          <button
            type="button"
            data-used="fridge_add"
            onClick={openAddModal}
            disabled={!serverFridge}
            aria-label={t("fridge.addIngredient")}
            className={`${ui.secondary} ${styles.action}`}
          >
            {t("fridge.addShort")}
          </button>
          <button
            type="button"
            ref={scanButton}
            data-used="scan"
            onClick={openScan}
            aria-label={t("fridge.scan")}
            className={`${ui.primary} ${styles.action}`}
          >
            {t("fridge.scanShort")}
          </button>
        </div>
        {/* Always mounted, so screen readers announce what it says next. */}
        <p role="status" className={styles.status}>{added ? t("receipt.added") : ""}</p>
      </div>

      {serverFridge && <PastMeals focusAfter={scanButton} />}
      {/* In the panel of a wide window Today is right beside it, with the others. */}
      <Rests kept={panel ? "freezer" : "both"} />

      {anyPlanned && (
        <div role="group" aria-label={t("fridge.amounts")} className={styles.sort}>
          {[false, true].map((left) => (
            <button
              key={String(left)}
              type="button"
              onClick={() => setWantsLeft(left)}
              aria-pressed={showsLeft === left}
              className={styles.sortOption}
            >
              {t(left ? "fridge.amountsLeft" : "fridge.amountsNow")}
            </button>
          ))}
        </div>
      )}

      {fridge.length > 0 && (
        <div role="group" aria-labelledby={sortId} className={styles.sort}>
          <span id={sortId} className={styles.sortLabel}>{t("fridge.sort")}</span>
          {(["expires", "name", "quantity"] as SortKey[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => toggleSort(k)}
              aria-pressed={sortKey === k}
              className={styles.sortOption}
            >
              {sortLabels[k]}
              {sortKey === k ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
            </button>
          ))}
        </div>
      )}

      {isLoading && <p className={styles.muted}>{t("fridge.loading")}</p>}
      {/* Only with no list to show: a failed background refresh leaves the
          list intact, and refreshes again on the next focus. */}
      {fetchError && !serverFridge && (
        fetchError instanceof TypeError ? (
          <p className={styles.muted}>{t("fridge.connecting")}</p>
        ) : (
          <p role="alert" className={ui.alert}>{t("planner.errorPrefix") + " " + fetchError.message}</p>
        )
      )}

      {fridge.length > 0 && (
        <ul className={styles.list}>
          {sortedGroups.map((group) =>
            group.batchCount === 1 ? singleRow(fridge[group.flatIndices[0]], group.flatIndices[0]) : groupRow(group),
          )}
        </ul>
      )}
      {serverFridge && fridge.length === 0 && <p className={styles.muted}>{t("fridge.empty")}</p>}
    </section>
  );

  return (
    <>
      {editing && modalState && (
        <FridgeItemEditor
          // A new editor per item: the form seeds its fields once, on mount.
          key={editIndex ?? "new"}
          mode={modalState.mode}
          tin={editIndex !== null ? fridge[editIndex].tin : null}
          initialValues={
            editIndex !== null
              ? {
                  name: fridge[editIndex].name,
                  quantity_grams: fridge[editIndex].quantity_grams,
                  expiration_date: fridge[editIndex].expiration_date ?? null,
                  need_to_use: fridge[editIndex].need_to_use,
                  date_kind: fridge[editIndex].date_kind ?? null,
                  unit: shownUnit(fridge[editIndex].unit, fridge[editIndex].piece_grams),
                  piece_grams: fridge[editIndex].piece_grams ?? null,
                  opened: !!fridge[editIndex].opened_on,
                }
              : {
                  name: "", quantity_grams: 0, expiration_date: null, need_to_use: false, date_kind: null,
                  unit: "g", piece_grams: null,
                }
          }
          context={editedPack}
          onOk={handleModalOk}
          onCancel={closeEditor}
          onRemove={editIndex !== null ? () => requestRemoveItem(editIndex) : undefined}
          needToUseEnabled={needToUseEnabled}
        />
      )}
      {inPanel(list)}
      <section className={styles.scanScreen} hidden={!scanning} aria-labelledby={`${scanTitleId}`}>
        <div className={ui.subBar}>
          {isMobile && (
            <button type="button" ref={scanBack} onClick={closeScan} aria-label={t("fridgeItem.back")} className={ui.iconButton}>
              ‹
            </button>
          )}
          <h2 id={scanTitleId} className={`${ui.subTitle} ${styles.scanTitle}`}>{t("receipt.heading")}</h2>
          {!isMobile && (
            <button type="button" ref={scanBack} onClick={closeScan} aria-label={t("fridgeItem.back")} className={ui.iconButton}>
              ×
            </button>
          )}
        </div>
        <ReceiptScanner currentFridge={fridge} onAdded={scanAdded} active={scanning} />
      </section>
      {refusal && (
        <FloatingAlert dismissLabel={t("fridge.dismissNotice")} onDismiss={() => setRefusal(null)}>
          <div style={{ flex: 1 }}>{refusal.message}</div>
        </FloatingAlert>
      )}
      {/* Floating, not in the list: a save can fail while the editor is up,
          and the list is hidden then. */}
      {failed && (
        <FloatingAlert dismissLabel={t("fridge.dismissNotice")} onDismiss={() => setFailed(null)}>
          <div style={{ flex: 1 }}>
            {failed.message}{" "}
            {failed.again && (
              <button type="button" onClick={failed.again} className={ui.alertButton}>{t("plans.retry")}</button>
            )}
          </div>
        </FloatingAlert>
      )}

      {/* With the panel, the dialog belongs to it, not to this screen (hidden
          then), so it shows wherever the panel does. */}
      {pendingRemoval && inPanel(
        <ConfirmDialog
          title={pendingRemoval.kind === "group" ? t("fridge.removeGroupTitle") : t("fridge.removeItemTitle")}
          message={
            pendingRemoval.kind === "group"
              ? tn("fridge.removeGroupBody", pendingRemoval.batchCount, { name: pendingRemoval.name })
              : t("fridge.removeItemBody", {
                  name: pendingRemoval.name,
                  amount: pendingRemoval.amount,
                })
          }
          confirmLabel={t("fridge.remove")}
          loadingLabel={t("fridge.removing")}
          onConfirm={confirmRemoval}
          onCancel={cancelRemoval}
        >
          {wasteTrackingEnabled && (
            // ConfirmDialog's own classes for the content it carries: token
            // colours on its token panel, so both schemes bring their pair.
            <fieldset className={confirm.group}>
              <legend className={confirm.legend}>{t("fridge.wasteQuestion")}</legend>
              <div className={confirm.choices}>
                {([
                  ["eaten", "fridge.wasteEaten"],
                  ["thrown_out", "fridge.wasteThrownOut"],
                ] as const).map(([value, labelKey]) => (
                  <label key={value} className={confirm.choice}>
                    <input
                      type="radio"
                      name="waste-reason"
                      value={value}
                      checked={wasteAnswer === value}
                      onChange={() => setWasteAnswer(value)}
                    />
                    {t(labelKey)}
                  </label>
                ))}
              </div>
              <p className={confirm.meta}>{t("fridge.wasteOptionalHint")}</p>
            </fieldset>
          )}
        </ConfirmDialog>,
      )}
    </>
  );
}
