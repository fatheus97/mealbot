import { useState, useRef, useEffect, useEffectEvent, useId, useCallback } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { answerNameQuestion } from "../api";
import { useScanReceipt, useMergeFridge } from "../hooks/useServerState";
import { useAuth } from "../contexts/AuthContext";
import { useBilling } from "../hooks/useBilling";
import { useIsMobile } from "../hooks/useIsMobile";
import { focusIfLost } from "../hooks/useWait";
import type { DateKind, FridgeUnit, ScanSource, ScannedItem, ScannedItemType, StockItem, Tin } from "../types";
import { InfoHint } from "./InfoHint";
import { DateKindHint } from "./DateKindHint";
import { TAB_BAR_TOP_EDGE } from "./nav/Navigation";
import { useI18n } from "../i18n";
import { inApp, thisShop } from "../appstore/mealbotStore";
import { clipboardFile, pastedFile } from "../utils/clipboardFile";
import { isExpired } from "../utils/expiry";
import { UNIT_LABEL, formatStockAmount, inputValue, packsText, parseAmount, shownUnit, toGrams } from "../utils/fridgeUnits";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import styles from "./ReceiptScanner.module.css";

type ScannerState = "idle" | "scanning" | "review" | "error" | "camera";

interface ReceiptScannerProps {
  currentFridge: StockItem[];
  /** Saves the list instead of merging it (Start fresh). Rejecting keeps the rows. */
  onSave?: (items: StockItem[], generationIds: number[]) => Promise<void>;
  /** The Confirm label for onSave, given the number of rows. */
  saveLabel?: (count: number) => string;
  /** The parent holds Confirm, Empty and the pickers (Start fresh, while Finish it runs). */
  disabled?: boolean;
  /** After a merge added the rows (the Scan screen goes back to the fridge). */
  onAdded?: (added: StockItem[]) => void;
  /** False while the host hides the scanner without unmounting it (the scan
   * screen keeps a review of paid scans). Hidden, it lets go of the camera. */
  active?: boolean;
  /** Opens on a review of these rows instead of a scan (the shopping list's
   *  ticked lines): no pickers, `intro` over the rows, and Cancel calls
   *  `onCancel`. Add asks `beforeAdd`, whose sentence stops it and is shown,
   *  then merges them as it does a scan's. */
  listed?: {
    items: StockItem[];
    intro: ReactNode;
    onCancel: () => void;
    beforeAdd: (rows: StockItem[]) => Promise<string | null>;
  };
}

interface ReviewItem {
  name: string;
  // The amount as typed, in the row's unit; `grams` is what it adds (NaN
  // while the field holds no amount). A scanned amount stays exact in grams
  // until the field is edited.
  addedQty: string;
  grams: number;
  unit: FridgeUnit;
  pieceGrams: number | null;
  tin?: Tin;
  // The fridge row it merges into (0 g when none): the merge keeps that
  // row's unit, so the total reads in the row's unit only when they agree.
  existingQty: number;
  existingUnit: FridgeUnit;
  existingPieceGrams: number | null;
  needToUse: boolean;
  itemType?: ScannedItemType;
  expirationDate: string | null;
  // "estimated_table" or "estimated_ai" from the scan, null for a pack with no
  // date. A date the user retypes becomes null (unknown): it may come from the
  // pack, but not which kind it is. A rename makes it null too.
  dateKind: DateKind | null;
  // The day of the photo for an opened pack, else null.
  openedOn: string | null;
  packGrams: number | null;
  // Set for an opened package from a food photo: its full size in grams. The
  // row asks how much is left, and addedQty starts empty until answered.
  packageGrams?: number;
  // Which scan of this review list the row came from (1, 2, ...), for the
  // "also in another scan" flag and the group it is listed under.
  scan: number;
  source: ScanSource;
  // The one row of a scan we ask about: what the scan read and what it became.
  asked?: { read: string; name: string; good?: boolean };
}

// Quick answers to "how much is left?" for an opened package. "Almost nothing"
// is 5%: about a spoonful in a 500 g bag.
const LEFT_FRACTIONS: ReadonlyArray<readonly [number, string]> = [[0.25, "¼"], [0.5, "½"], [0.75, "¾"]];
const ALMOST_EMPTY_FRACTION = 0.05;

const parseQty = (s: string): number => parseAmount(s) || NaN;

// The merge's key: an opened and a closed pack of one date stay two rows.
const rowKey = (item: StockItem) =>
  `${item.name.trim().toLowerCase()}|${item.expiration_date ?? ""}|${item.opened_on ?? ""}`;

// Review rows for `scanned`, each with the fridge row it merges into.
const toReviewItems = (
  scanned: ScannedItem[],
  fridge: StockItem[],
  scan: number,
  source: ScanSource,
): ReviewItem[] => {
  const fridgeLookup = new Map<string, StockItem>();
  for (const item of fridge) {
    fridgeLookup.set(rowKey(item), item);
  }
  return scanned.map((item) => {
    const existing = fridgeLookup.get(rowKey(item));
    const unit = shownUnit(item.unit, item.piece_grams);
    const pieceGrams = unit === "ks" ? (item.piece_grams ?? null) : null;
    return {
      name: item.name,
      addedQty: item.opened ? "" : inputValue(item.quantity_grams, unit, pieceGrams),
      grams: item.opened ? NaN : item.quantity_grams,
      unit,
      pieceGrams,
      tin: item.tin,
      existingQty: existing?.quantity_grams ?? 0,
      existingUnit: shownUnit(existing?.unit, existing?.piece_grams),
      existingPieceGrams: existing?.piece_grams ?? null,
      // The server marks an opened pack use soon; an existing row's flag
      // still carries over.
      needToUse: item.need_to_use || (existing?.need_to_use ?? false),
      itemType: item.item_type,
      expirationDate: item.expiration_date ?? null,
      dateKind: item.date_kind ?? null,
      openedOn: item.opened_on ?? null,
      packGrams: item.pack_grams ?? null,
      packageGrams: item.opened ? item.quantity_grams : undefined,
      scan,
      source,
    };
  });
};

export function ReceiptScanner({ currentFridge, onSave, saveLabel, disabled = false, onAdded, active = true, listed }: ReceiptScannerProps) {
  const { t, tn, locale } = useI18n();
  const { isSubscribed, emailVerified, refreshProfile } = useAuth();
  const { openPaywall } = useBilling();
  const isMobile = useIsMobile();
  // A listed review took the place of the button that opened it, at the end of
  // a long list on a phone: start at its first line, not in its middle.
  const introRef = useRef<HTMLParagraphElement>(null);
  const opensListed = listed !== undefined;
  useEffect(() => {
    if (opensListed) focusIfLost(introRef.current, isMobile);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, []);
  // A listed review is a list from its first render, as after one scan. Its
  // totals read the fridge as it is then; the merge itself sums on the server.
  const [state, setState] = useState<ScannerState>(listed ? "review" : "idle");
  // Receipt or a photo of the food itself. Switchable between scans; one review
  // list can mix both.
  const [source, setSource] = useState<ScanSource>("receipt");
  const sourceGroupName = useId();
  const isFoodPhoto = source === "food_photo";
  const [reviewItems, setReviewItems] = useState<ReviewItem[]>(() =>
    listed ? toReviewItems(listed.items, currentFridge, 1, "receipt") : [],
  );
  // Scans in the review list on screen; 0 means there is no list. Once it is
  // above 0, a new scan appends and any failure keeps the rows (paid scans).
  const [scanCount, setScanCount] = useState(listed ? 1 : 0);
  // machine_generation id of each of those scans, echoed back on merge so the
  // server can capture edits made in the review table. null for a scan whose
  // telemetry write was skipped.
  const [generationIds, setGenerationIds] = useState<(number | null)[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  // An add-another scan that found nothing says so here, under the list.
  const [scanInfo, setScanInfo] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [notice, setNotice] = useState("");
  // The notice clears itself after 3 s. The cleanup drops a pending clear on
  // unmount: a timer left behind fires into a torn-down page (in CI, after
  // jsdom is gone, as `window is not defined` from react-dom).
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  // Camera is being acquired (permission prompt open) — disables the file input
  // and the button so a competing action can't race the in-flight getUserMedia.
  const [cameraOpening, setCameraOpening] = useState(false);
  // The clipboard is being read (the browser asks first): holds the same things.
  const [pasting, setPasting] = useState(false);
  // The preview <video> has metadata (a real frame), so Capture is safe to hit.
  const [videoReady, setVideoReady] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  // Guards against a second openCamera() (e.g. rapid double-tap of "Take photo")
  // racing the first — two getUserMedia calls would strand the first stream.
  const openingRef = useRef(false);
  // Guards the async canvas.toBlob() encode in capturePhoto the same way
  // openingRef guards getUserMedia — one capture at a time, and a cancel/unmount
  // during the encode drops the result instead of firing a scan.
  const capturingRef = useRef(false);
  // A ref mirror of `state` so the async openCamera()/capturePhoto() can read the
  // CURRENT state after their await (the closure's `state` is stale).
  const stateRef = useRef<ScannerState>(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const scanMutation = useScanReceipt();
  const mergeMutation = useMergeFridge();
  // A Confirm in flight, its reload after a 409 included: a second one must not
  // race it with a stale token, or add everything twice.
  // `confirming` also holds Confirm, Empty and the pickers while the parent asks.
  const [saving, setSaving] = useState(false);
  const confirming = saving || disabled;

  // getUserMedia needs a secure context (HTTPS or localhost) and the API present.
  // Evaluated at render (not module load) so it reflects the live environment.
  const cameraSupported =
    typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  // Android's web view cannot ask for the clipboard, so in our Android app the
  // button could only ever fail (crbug.com/1271620).
  const clipboardSupported =
    typeof navigator !== "undefined" && !!navigator.clipboard?.read && !(inApp() && thisShop() === "google");

  // Release the camera (stop every track) — call on capture, cancel, and unmount
  // so a live camera indicator never lingers after the user is done.
  const stopCamera = useCallback(() => {
    capturingRef.current = false;
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  // Hidden by its host, the scanner stops the camera (no live camera, and no
  // camera indicator, on a screen nobody sees) and leaves the camera view for
  // the list or the pickers. A capture still encoding drops its frame, as on
  // Cancel; a permission prompt answered later lets its stream go (openCamera).
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
    if (!active) stopCamera();
  }, [active, stopCamera]);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (!active && state === "camera") setState(scanCount > 0 ? "review" : "idle");
  }

  // Attach the live stream once the <video> for the camera state has mounted.
  useEffect(() => {
    if (state === "camera" && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [state]);

  // Safety net: stop the camera if the component unmounts mid-capture, and track
  // mounted state so an in-flight openCamera() doesn't strand a stream (below).
  // The setup body MUST reset mountedRef to true: under StrictMode (dev) React
  // runs setup→cleanup→setup on mount, and without this the cleanup's `= false`
  // would stick, making openCamera always think it's unmounted.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const stream = streamRef.current;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  // With a review list on screen a failure shows inline and the rows stay: the
  // "error" state would hide them, and they are paid scans.
  const fail = (message: string) => {
    setErrorMessage(message);
    setState(scanCount > 0 ? "review" : "error");
  };

  // Said before there is a photo: the server refuses the scan of this account,
  // and a photo taken first would be lost on the way to the email or to Checkout.
  const refused = () => {
    if (emailVerified && isSubscribed) return false;
    if (emailVerified) openPaywall();
    else fail(t("verify.title"));
    void refreshProfile(); // confirmed or subscribed elsewhere: the next tap works
    return true;
  };

  const openCamera = async () => {
    // Ignore re-entrant calls while a prompt/stream is already in flight or open.
    if (openingRef.current || streamRef.current || refused()) return;
    openingRef.current = true;
    setCameraOpening(true);
    setVideoReady(false);
    setErrorMessage("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      // If we're no longer in a state where the camera should open — unmounted,
      // or the user did something else during the (non-modal) permission prompt
      // that moved us into a busy state (scanning/review/camera) — stop this
      // just-acquired stream instead of clobbering that action and leaking the
      // camera. "idle", "error" and "review" are openable (the button shows in
      // all three, so retry-after-denial and add-another must still work).
      const openableState =
        stateRef.current === "idle" || stateRef.current === "error" || stateRef.current === "review";
      if (!mountedRef.current || !activeRef.current || !openableState) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      setState("camera");
    } catch (err) {
      // Permission denied / no camera / insecure context — degrade to file upload
      // (the idle/error/review state still renders the file input).
      const name = err instanceof DOMException ? err.name : "";
      fail(
        name === "NotAllowedError"
          ? t("receipt.cameraDenied")
          : name === "NotFoundError"
            ? t("receipt.cameraNotFound")
            : t("receipt.cameraFailed"),
      );
    } finally {
      openingRef.current = false;
      setCameraOpening(false);
    }
  };

  const capturePhoto = () => {
    const video = videoRef.current;
    // Guard re-entry: a double-tap of Capture must not fire two encodes → two
    // scans + two telemetry rows for one photo.
    if (!video || capturingRef.current) return;
    capturingRef.current = true;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      stopCamera(); // resets capturingRef
      fail(t("receipt.captureFailed"));
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    // canvas → JPEG deliberately: gives us format control (sidesteps iOS HEIC,
    // which the backend rejects) AND compresses the phone photo before upload.
    canvas.toBlob(
      (blob) => {
        // If the user cancelled (Cancel → idle) or the component unmounted while
        // the encode ran, drop the result — don't fire a /scan they backed out
        // of. Still release the camera.
        if (!mountedRef.current || stateRef.current !== "camera") {
          stopCamera();
          return;
        }
        stopCamera(); // resets capturingRef
        if (!blob) {
          fail(t("receipt.captureFailed"));
          return;
        }
        void handleScan(new File([blob], "receipt.jpg", { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.85,
    );
  };

  const closeCamera = () => {
    stopCamera();
    setState(scanCount > 0 ? "review" : "idle");
  };

  const scanClipboard = async (read: () => Promise<File | null>) => {
    if (refused()) return;
    setPasting(true);
    setErrorMessage("");
    try {
      const file = await read();
      // Left the screen while the browser was asking.
      if (!mountedRef.current || !activeRef.current) return;
      if (!file) {
        fail(t("receipt.clipboardEmpty"));
      } else if (!file.type.startsWith("image/")) {
        // Neither text nor a PDF is ever a photo of food.
        setSource("receipt");
        void handleScan(file, "receipt");
      } else {
        void handleScan(file);
      }
    } catch {
      fail(t("receipt.clipboardFailed"));
    } finally {
      setPasting(false);
    }
  };

  const handleScan = async (file: File, as: ScanSource = source) => {
    // With a list on screen this scan appends to it. The table stays up while
    // it runs (scanMutation.isPending, not the "scanning" state, which hides it).
    const adding = scanCount > 0;
    setState(adding ? "review" : "scanning");
    setErrorMessage("");
    setScanInfo("");

    try {
      const scanResponse = await scanMutation.mutateAsync({
        file,
        source: as,
        copy: { rateLimited: t("receipt.rateLimited"), fallback: t("receipt.scanFailed") },
      });
      const id = scanResponse.generation_id;
      const items = toReviewItems(scanResponse.items, currentFridge, scanCount + 1, as);
      const asked = scanResponse.question && items[scanResponse.question.index];
      if (asked) asked.asked = { read: scanResponse.question!.read, name: asked.name };

      setReviewItems((prev) => (adding ? [...prev, ...items] : items));
      setGenerationIds((prev) => [...(adding ? prev : []), id]);
      setScanCount(scanCount + 1);
      setState("review");
      if (adding && items.length === 0) {
        setScanInfo(as === "food_photo" ? t("receipt.noItemsFoodPhoto") : t("receipt.noItems"));
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : t("receipt.scanFailed"));
    } finally {
      // Reset so selecting the same file again (e.g. after an error) re-triggers onChange.
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void handleScan(file);
  };

  const handleConfirm = async () => {
    const invalidIdx = reviewItems.findIndex((item) => Number.isNaN(item.grams));
    if (invalidIdx !== -1) {
      setConfirmError(
        t("receipt.rowNeedsQty", {
          n: invalidIdx + 1,
          name: reviewItems[invalidIdx].name || t("receipt.unnamed"),
        }),
      );
      return;
    }

    const itemsToMerge: StockItem[] = reviewItems.map((item) => ({
      name: item.name,
      quantity_grams: item.grams,
      need_to_use: item.needToUse,
      expiration_date: item.expirationDate,
      date_kind: item.dateKind,
      opened_on: item.openedOn,
      pack_grams: item.packGrams,
      unit: item.unit,
      piece_grams: item.pieceGrams,
    }));

    // The server compares the scans it can resolve with the WHOLE list, so one
    // unlinked scan would make an unedited save read as edited. Send no ids
    // then: telemetry skipped, never a false correction. Nor over the server's
    // limit of 20, where a prefix would be compared with the whole list.
    const linked = generationIds.filter((id): id is number => id !== null);
    const ids = linked.length === generationIds.length && linked.length <= 20 ? linked : [];
    setSaving(true);
    try {
      const stop = await listed?.beforeAdd(itemsToMerge);
      if (stop) {
        setConfirmError(stop);
        return;
      }
      if (onSave) {
        await onSave(itemsToMerge, ids);
      } else {
        await mergeMutation.mutateAsync({
          items: itemsToMerge,
          generationIds: ids,
          copy: {
            rateLimited: t("receipt.rateLimited"),
            fallback: t("receipt.mergeFailed"),
            connectionLost: t("receipt.mergeConnectionLost"),
          },
        });
        setNotice(t("receipt.added"));
        onAdded?.(itemsToMerge);
      }
      clearList();
    } catch (err) {
      // Stay in review: the "error" state would hide the rows (paid scans).
      setConfirmError(err instanceof Error ? err.message : t("receipt.mergeFailed"));
    } finally {
      setSaving(false);
    }
  };

  const clearList = () => {
    stopCamera(); // defensive: no path should leave a stream live here
    setState("idle");
    setReviewItems([]);
    setScanCount(0);
    setGenerationIds([]);
    setErrorMessage("");
    setScanInfo("");
    setConfirmError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Functional updates: an edit made before a finished scan's rows render must
  // not overwrite the list with the one it was typed into.
  const updateReviewItem = <K extends keyof ReviewItem>(
    index: number,
    field: K,
    value: ReviewItem[K],
  ) => {
    setReviewItems((prev) => prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)));
  };

  // A rename drops an estimate's kind: the table or the AI dated the old
  // name. A pack kind would survive, but a scan never sets one.
  const updateReviewName = (index: number, value: string) => {
    setReviewItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, name: value, dateKind: null } : item)),
    );
  };

  const updateReviewDate = (index: number, value: string | null) => {
    setReviewItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, expirationDate: value, dateKind: null } : item)),
    );
  };

  const removeReviewItem = (index: number) => {
    setReviewItems((prev) => prev.filter((_, i) => i !== index));
  };

  const tall = isMobile ? ` ${ui.tall}` : "";
  const scanLabel = (src: ScanSource, n: number) =>
    tn(src === "food_photo" ? "receipt.groupFoodPhoto" : "receipt.groupReceipt", n);

  // Source, file and camera: always on top, for the first scan and the next.
  const acquiring = cameraOpening || pasting;
  const busy = scanMutation.isPending || acquiring || confirming;
  const pasteAnywhere = useEffectEvent((e: ClipboardEvent) => {
    const at = e.target instanceof Element ? e.target : null;
    const data = e.clipboardData;
    // Another field's own paste, or a dialog's (the feedback form takes pictures).
    if (!data || busy || state === "camera" || e.defaultPrevented || at?.closest("dialog, [role=dialog]")) return;
    if (data.files.length === 0 && at?.matches("textarea, [contenteditable], input:not([type=radio], [type=file])")) return;
    e.preventDefault();
    void scanClipboard(() => pastedFile(data));
  });
  useEffect(() => {
    if (!active) return;
    document.addEventListener("paste", pasteAnywhere);
    return () => document.removeEventListener("paste", pasteAnywhere);
  }, [active]);
  const scanPickers = (
    <>
      <div className={styles.source}>
        <span id={`${sourceGroupName}-label`} className={styles.sourceLabel}>
          <span className={ui.eyebrow}>{t("receipt.sourceLabel")}</span>
          <InfoHint label={t("receipt.foodPhotoHintLabel")} text={t("receipt.foodPhotoHint")} />
        </span>
        {/* Native radios under the labels, so arrow keys move between them. */}
        <div role="radiogroup" aria-labelledby={`${sourceGroupName}-label`} className={styles.segmented}>
          {([["receipt", "receipt.sourceReceipt"], ["food_photo", "receipt.sourceFoodPhoto"]] as const).map(
            ([value, labelKey]) => (
              <label key={value} className={styles.choice}>
                <input
                  type="radio"
                  name={sourceGroupName}
                  className={ui.srOnly}
                  checked={source === value}
                  onChange={() => setSource(value)}
                  disabled={busy}
                />
                {t(labelKey)}
              </label>
            ),
          )}
        </div>
      </div>
      {scanCount > 0 && <p className={ui.eyebrow}>{t("receipt.addAnother")}</p>}
      <div className={styles.pickers}>
        {cameraSupported && (
          <button type="button" onClick={openCamera} disabled={busy} className={ui.secondary}>
            {cameraOpening ? t("receipt.openingCamera") : t("receipt.takePhoto")}
          </button>
        )}
        {clipboardSupported && (
          <button type="button" data-used="scan_clipboard" onClick={() => void scanClipboard(clipboardFile)} disabled={busy} className={ui.secondary}>
            {pasting ? t("receipt.clipboardReading") : t("receipt.fromClipboard")}
          </button>
        )}
        {/* The input under its label, so the whole button opens the picker. */}
        <label className={`${ui.secondary} ${styles.file}`}>
          <input
            ref={fileInputRef}
            type="file"
            className={ui.srOnly}
            // A food photo is never a PDF; the server rejects that pairing too.
            accept={isFoodPhoto ? "image/jpeg,image/png" : "image/jpeg,image/png,application/pdf,.pdf"}
            onClick={(e) => {
              if (refused()) e.preventDefault();
            }}
            onChange={handleFileChange}
            disabled={busy}
          />
          {isFoodPhoto ? t("receipt.selectFoodPhoto") : t("receipt.selectFile")}
        </label>
        {onSave && scanCount === 0 && (
          <button
            type="button"
            className={ui.secondary}
            onClick={() => {
              setSaving(true);
              onSave([], [])
                .catch((err: unknown) => fail(err instanceof Error ? err.message : t("receipt.mergeFailed")))
                .finally(() => setSaving(false));
            }}
            disabled={busy}
          >
            {t("restock.emptyNow")}
          </button>
        )}
      </div>
    </>
  );

  const derive = (item: ReviewItem) => {
    const isInvalid = Number.isNaN(item.grams);
    const isNew = item.existingQty === 0;
    // The merge sums grams and keeps the fridge row's unit: the row's unit
    // when both agree (pieces of one weight), else grams, which always add up.
    const sameUnit =
      item.existingUnit === item.unit && (item.unit !== "ks" || item.existingPieceGrams === item.pieceGrams);
    const total = item.existingQty + item.grams;
    const resultLabel = isInvalid
      ? ""
      : isNew
        ? t("receipt.resultNew")
        : t("receipt.resultTotal", {
            amount: sameUnit
              ? formatStockAmount(total, item.unit, item.pieceGrams, { t, tn, locale }, item.tin)
              : formatStockAmount(total, "g", null, { t, tn, locale }),
          });
    return { isInvalid, isNew, resultLabel };
  };
  // The scans each name came from. Images are not normalized against each
  // other, so a name in two scans may be one food seen twice (a receipt and a
  // photo) or two real packs: flag it, and let the person decide.
  const scansByName = new Map<string, Set<number>>();
  for (const row of reviewItems) {
    const key = row.name.trim().toLowerCase();
    if (key) scansByName.set(key, (scansByName.get(key) ?? new Set<number>()).add(row.scan));
  }
  const flags = (item: ReviewItem) => {
    const twin = (scansByName.get(item.name.trim().toLowerCase())?.size ?? 0) > 1;
    const past = isExpired({ expiration_date: item.expirationDate });
    return (
      <>
        {twin && <p className={styles.twin}>{t("receipt.alsoInOtherScan")}</p>}
        {past && <span className={styles.past}>{t("receipt.pastDate")}</span>}
      </>
    );
  };
  // The amount field and its grams change together; the field shows the row's unit.
  const setAmount = (index: number, amount: (item: ReviewItem) => Pick<ReviewItem, "addedQty" | "grams">) => {
    setReviewItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...amount(item) } : item)));
    setConfirmError("");
  };
  const leftGrams = (grams: number) => Math.max(1, Math.round(grams));
  const setLeft = (index: number, grams: number) =>
    setAmount(index, (item) => ({ grams: leftGrams(grams), addedQty: inputValue(leftGrams(grams), item.unit, item.pieceGrams) }));
  // "How much is left?" for an opened pack. The answer that gave today's
  // amount is shown chosen, in ink.
  const leftPrompt = (item: ReviewItem, index: number) => {
    const packageGrams = item.packageGrams;
    if (packageGrams === undefined) return null;
    const choices: ReadonlyArray<readonly [number, string]> = [
      [ALMOST_EMPTY_FRACTION, t("receipt.leftAlmostEmpty")],
      ...LEFT_FRACTIONS,
    ];
    return (
      <div className={styles.left}>
        <span>
          {t("receipt.openedAsk", { amount: formatStockAmount(packageGrams, item.unit, item.pieceGrams, { t, tn, locale }, item.tin) })}
        </span>
        {choices.map(([fraction, label]) => (
          <button
            key={fraction}
            type="button"
            onClick={() => setLeft(index, packageGrams * fraction)}
            aria-label={t("receipt.itemLeft", { n: index + 1, amount: label })}
            aria-pressed={item.grams === leftGrams(packageGrams * fraction)}
            className={styles.leftChoice}
          >
            {label}
          </button>
        ))}
      </div>
    );
  };
  // "Did we name it right?", at one row of a scan at most. The buttons stay after
  // the answer, so the focus does, and a renamed row is an answer of its own.
  const namePrompt = (item: ReviewItem, index: number) => {
    const { asked } = item;
    if (!asked || (item.name !== asked.name && asked.good === undefined)) return null;
    const answer = (good: boolean) => {
      if (asked.good !== undefined) return;
      void answerNameQuestion(asked.read, good);
      setReviewItems((prev) => prev.map((row, i) => (i === index ? { ...row, asked: { ...asked, good } } : row)));
    };
    return (
      <div className={styles.left}>
        <span>
          {asked.read.toLowerCase() === asked.name.toLowerCase()
            ? t("receipt.nameNew", { name: asked.name })
            : t("receipt.nameChanged", { read: asked.read, name: asked.name })}
        </span>
        {([[true, "receipt.nameYes"], [false, "receipt.nameNo"]] as const).map(([good, label]) => (
          <button
            key={label}
            type="button"
            onClick={() => answer(good)}
            aria-pressed={asked.good === good}
            className={styles.leftChoice}
          >
            {t(label)}
          </button>
        ))}
        <span role="status">
          {asked.good !== undefined && t(asked.good ? "receipt.nameThanks" : "receipt.nameThanksNo")}
        </span>
      </div>
    );
  };
  // Which estimate a row's date is: the intro hint explains the dates in
  // general, this says per row whether the table or the AI set it. A retyped
  // date and a pack with no date have no kind and show nothing.
  const estimateTag = (item: ReviewItem) =>
    item.dateKind === "estimated_table" || item.dateKind === "estimated_ai" ? (
      <span className={styles.estimate}>
        <span className={ui.tag}>{t("storage.kindEstimate")}</span>
        <DateKindHint kind={item.dateKind} opened={item.openedOn !== null} />
      </span>
    ) : null;
  const onQtyChange = (index: number) => (e: ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    if (parseAmount(v) !== null) {
      setAmount(index, (item) => ({ addedQty: v, grams: toGrams(parseQty(v), item.unit, item.pieceGrams) }));
    }
  };
  // One row markup. The scanner's own width picks the layout (a container
  // query): a grid under column labels when wide, else a card with a label over
  // each field. Not the viewport: Start fresh holds it in a narrower dialog.
  const row = (item: ReviewItem, index: number) => {
    const { isInvalid, isNew, resultLabel } = derive(item);
    const packs = packsText(
      { quantity_grams: item.grams, unit: item.unit, piece_grams: item.pieceGrams, pack_grams: item.packGrams },
      { t, tn, locale },
    );
    return (
      <li key={index} className={styles.row}>
        <div className={styles.name}>
          <input
            type="text"
            value={item.name}
            onChange={(e) => updateReviewName(index, e.target.value)}
            aria-label={t("receipt.itemName", { n: index + 1 })}
            className={newForm.field}
          />
          {flags(item)}
        </div>
        <div>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>{t("receipt.qty")}</span>
            <span className={styles.amount}>
              <input
                type="text"
                inputMode="decimal"
                value={item.addedQty}
                onChange={onQtyChange(index)}
                aria-invalid={isInvalid}
                aria-label={t("receipt.itemQty", { n: index + 1 })}
                className={`${newForm.field} ${styles.qty}`}
              />
              <span className={styles.unit}>{t(UNIT_LABEL[item.unit])}</span>
            </span>
          </label>
          <span className={isNew ? styles.resultNew : styles.result}>{resultLabel}</span>
          {packs && <span className={ui.tag}>{packs}</span>}
        </div>
        <div>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>{t("receipt.expires")}</span>
            <input
              type="date"
              value={item.expirationDate ?? ""}
              onChange={(e) => updateReviewDate(index, e.target.value || null)}
              aria-label={t("receipt.itemExpiration", { n: index + 1 })}
              className={`${newForm.field} ${newForm.inline}`}
            />
          </label>
          {estimateTag(item)}
        </div>
        <label className={styles.soon}>
          <input
            type="checkbox"
            checked={item.needToUse}
            onChange={() => updateReviewItem(index, "needToUse", !item.needToUse)}
            aria-label={t("receipt.itemNeedToUse", { n: index + 1 })}
          />
          {t("receipt.useSoon")}
        </label>
        <button
          type="button"
          onClick={() => removeReviewItem(index)}
          aria-label={t("receipt.itemRemove", { n: index + 1 })}
          className={styles.remove}
        >
          ×
        </button>
        {leftPrompt(item, index)}
        {namePrompt(item, index)}
      </li>
    );
  };
  // Rows by the scan they came from, headed when the list holds more than one.
  const groups = [...new Set(reviewItems.map((item) => item.scan))].map((scan) => ({
    scan,
    rows: reviewItems.flatMap((item, index) => (item.scan === scan ? [{ item, index }] : [])),
  }));

  return (
    <div className={styles.scanner}>
      {/* Camera capture: live preview and snap. Snapping draws the frame to a
          canvas, then JPEG, then the same handleScan() as an uploaded file. */}
      {state === "camera" ? (
        <div className={styles.camera}>
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            aria-label={t("receipt.cameraPreview")}
            onLoadedMetadata={() => setVideoReady(true)}
            className={styles.video}
          />
          <div className={styles.pickers}>
            <button
              type="button"
              onClick={capturePhoto}
              disabled={!videoReady}
              title={videoReady ? undefined : t("receipt.waitingForCamera")}
              className={ui.primary}
            >
              {videoReady ? t("receipt.capture") : t("receipt.startingCamera")}
            </button>
            <button type="button" onClick={closeCamera} className={ui.secondary}>
              {t("receipt.cancel")}
            </button>
          </div>
        </div>
      ) : listed ? null : (
        scanPickers
      )}

      {/* Always mounted, so screen readers announce what it says next. */}
      {state !== "camera" && (
        <p role="status" className={styles.status}>
          {state === "scanning" || scanMutation.isPending
            ? isFoodPhoto ? t("receipt.scanningFoodPhoto") : t("receipt.scanning")
            : scanInfo || notice}
        </p>
      )}
      {errorMessage && state !== "camera" && (
        <p role="alert" className={ui.alert}>{errorMessage}</p>
      )}

      {state === "review" && (
        <div className={styles.review}>
          {/* The expiry hint rides on the intro line, once, rather than on
              every row's date. */}
          <p ref={introRef} tabIndex={-1} className={styles.intro}>
            {listed ? listed.intro : (
              <>
                {t("receipt.reviewIntro")}{" "}
                <InfoHint label={t("receipt.expiresHintLabel")} text={t("receipt.expiresHint")} />
              </>
            )}
          </p>
          {reviewItems.length === 0 ? (
            // A listed review is empty only when every row was removed.
            !listed && <p>{isFoodPhoto ? t("receipt.noItemsFoodPhoto") : t("receipt.noItems")}</p>
          ) : (
            <>
              <div aria-hidden="true" className={`${styles.row} ${styles.head}`}>
                <span>{t("receipt.colIngredient")}</span>
                <span>{t("receipt.qty")}</span>
                <span>{t("receipt.expires")}</span>
                <span>{t("receipt.colNeedToUse")}</span>
                <span />
              </div>
              {groups.map(({ scan, rows }) => (
                <div key={scan}>
                  {groups.length > 1 && (
                    <h3 className={styles.group}>{scanLabel(rows[0].item.source, rows.length)}</h3>
                  )}
                  <ul className={styles.list}>{rows.map(({ item, index }) => row(item, index))}</ul>
                </div>
              ))}
            </>
          )}
          {/* Sticks to the bottom of the screen while the list scrolls. A failed
              Add says why right over it: below the list it could be off screen. */}
          <div
            className={styles.footer}
            // Shopping keeps the phone's tab bar, which would cover Cancel and
            // Add: they stick above it, left of the feedback bubble.
            style={listed && isMobile ? { bottom: TAB_BAR_TOP_EDGE, paddingRight: 56 } : undefined}
          >
            {confirmError && <p role="alert" className={`${ui.alert} ${styles.footerAlert}`}>{confirmError}</p>}
            {/* Not while a scan or camera is in flight: it would land after the
                list is gone and reopen a review of the discarded scan. */}
            <button
              type="button"
              onClick={listed ? listed.onCancel : clearList}
              // A listed Cancel closes the review, which cannot stop a save in flight.
              disabled={scanMutation.isPending || acquiring || (listed !== undefined && confirming)}
              className={`${ui.secondary}${tall}`}
            >
              {t("receipt.cancel")}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              // Not while a scan is adding rows (they would miss this save), or
              // the camera or the clipboard is on its way (it would outlive the list).
              disabled={confirming || scanMutation.isPending || acquiring || reviewItems.length === 0}
              className={`${ui.primary} ${styles.add}${tall}`}
            >
              {saving
                ? t(onSave ? "restock.saving" : "receipt.adding")
                : saveLabel ? saveLabel(reviewItems.length) : t("receipt.add")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
