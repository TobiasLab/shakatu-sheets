import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TrendView } from "../../api/preferences";
import { Feedback } from "../../components/Feedback/Feedback";
import { GrindSpotPicker } from "../../components/GrindSpotPicker/GrindSpotPicker";
import type { SpotPreferences } from "../../components/GrindSpotPicker/preferences";
import { Icon } from "../../components/Icon/Icon";
import { LearningFeedback } from "../../components/LearningFeedback/LearningFeedback";
import { LiveLootCapture } from "../../components/LiveLootCapture/LiveLootCapture";
import { focusLootReview } from "../../components/LiveLootCapture/LootReview";
import {
    type CaptureSummary,
    EXIT_DRAIN_LIMIT_MS,
    useLiveLootCapture,
} from "../../components/LiveLootCapture/useLiveLootCapture";
import { LootLedger } from "../../components/LootLedger/LootLedger";
import { addIgnoredItem, type ItemLists, isIgnoredItem, recognitionDictionary } from "../../domain/itemLists";
import { createEntry, mergedEntryQuantity } from "../../domain/session";
import type { LiveSessionController } from "../../hooks/useLiveSession";
import type { PersistedSetting } from "../../hooks/usePersistedSetting";
import type { useSelfImprovement } from "../../hooks/useSelfImprovement";
import type { LootFont } from "../../recognition/lootFont";
import { FinishReviewDialog } from "./FinishReviewDialog";
import styles from "./LiveSession.module.css";
import { SessionMetrics } from "./SessionSummary";
import { ManualEntry, SessionTools } from "./SessionTools";

export function LiveSessionView({
    controller,
    saved,
    finishSaved,
    saveFailed,
    onFinishReviewChange,
    onOpenMarket,
    lootFont,
    lootFontReady,
    debugRoiSamples,
    overlay,
    visible,
    onCaptureStatusChange,
    captureSetupRequest,
    onOpenHistory,
    selfImprovement,
    onOpenSelfImprovement,
    spotPreferences,
    itemLists,
    trendView,
    onTrendViewChange,
    stopCaptureRef,
}: {
    trendView: TrendView;
    onTrendViewChange: (view: TrendView) => void;
    overlay: { openOverlay: () => Promise<void>; error: string; available: boolean };
    onOpenHistory: () => void;
    selfImprovement: ReturnType<typeof useSelfImprovement>;
    onOpenSelfImprovement: () => void;
    controller: LiveSessionController;
    saved: boolean;
    finishSaved: boolean;
    saveFailed: boolean;
    onFinishReviewChange: (open: boolean) => void;
    onOpenMarket: () => void;
    lootFont: LootFont;
    lootFontReady: boolean;
    debugRoiSamples: boolean;
    visible: boolean;
    captureSetupRequest: number;
    spotPreferences: PersistedSetting<SpotPreferences>;
    itemLists: PersistedSetting<ItemLists>;
    onCaptureStatusChange: (status: CaptureSummary) => void;
    /** Filled with the capture's stop function so closing the window can stop recognition before the final save. */
    stopCaptureRef: RefObject<(() => Promise<void>) | null>;
}) {
    const { session, dispatch, databaseLoaded, editingDisabled, spotEditable, spot, drops, changeGrindSpot, market } =
        controller;
    function acceptCapturedLoot(itemName: string, quantity: number, source: "manual" | "recognition" = "recognition") {
        if (!databaseLoaded) return "The local database is still loading.";
        if (session.status === "finished") return "Finished sessions cannot accept more loot.";
        if (!Number.isSafeInteger(quantity) || quantity <= 0) return "Enter a positive whole-number quantity.";
        const drop = drops.find((candidate) => candidate.name === itemName);
        if (!drop) return "The item is not in the active grind-spot profile.";
        const marketPrice = market.currentMarketPrices.find((price) => price.itemId === drop.marketItemId)?.basePrice;
        const unitPrice = marketPrice ?? drop.unitPrice;
        if (unitPrice === null || !Number.isSafeInteger(unitPrice) || unitPrice < 0) {
            return "No valid price is available. Fetch prices in Settings → Market or add this item manually.";
        }
        const entry = { ...createEntry(drop.name, quantity, unitPrice, drop.valuation), source };
        if (!Number.isSafeInteger(mergedEntryQuantity(session.entries, entry)))
            return "The combined item quantity is too large.";
        dispatch({ type: "add-entry", entry });
        return null;
    }

    /** Adds an item to the ignore list and waits for the save; resolves to why it failed, or null. */
    async function ignoreItem(itemName: string) {
        if (!itemLists.loaded) return "Your item lists have not loaded yet. Retry them in Settings.";
        // Ignoring a listed item again still dismisses the captures that read as it.
        if (isIgnoredItem(itemLists.value, itemName)) return null;
        const next = addIgnoredItem(itemLists.value, itemName);
        if (typeof next === "string") return next;
        try {
            await itemLists.update(next);
            return null;
        } catch (error) {
            return `Could not save the ignore list: ${String(error)}`;
        }
    }

    // Recognition updates its lists whenever these identities change, so they change only with the lists.
    const ignoredItems = itemLists.value.ignoredItems;
    const itemDictionary = useMemo(() => recognitionDictionary(drops, ignoredItems), [drops, ignoredItems]);

    const capture = useLiveLootCapture({
        learning: selfImprovement,
        onOpenSelfImprovement,
        lootFont,
        lootFontReady,
        debugRoiSamples,
        visible,
        setupRequest: captureSetupRequest,
        onStatusChange: onCaptureStatusChange,
        databaseLoaded,
        sessionId: session.id,
        sessionStatus: session.status,
        grindSpotId: session.grindSpotId,
        grindSpotName: spot.name,
        itemDictionary,
        ignoredItems,
        onIgnoreItem: ignoreItem,
        onAcceptRecognition: acceptCapturedLoot,
    });
    useLayoutEffect(() => {
        stopCaptureRef.current = () => capture.stopCaptureAfterQueuedDrops(EXIT_DRAIN_LIMIT_MS);
    });
    const finishDialog = useRef<HTMLDialogElement>(null);
    const finishRequest = useRef(0);
    const completion = useRef<HTMLElement>(null);
    const focusCompletion = useRef(false);
    const [preparingReview, setPreparingReview] = useState(false);
    const [finishError, setFinishError] = useState("");
    const [dropView, setDropView] = useState<"inventory" | "ledger">("inventory");
    const unresolved = capture.reviewResults.filter((entry) => !entry.accepted);
    const finished = session.status === "finished";
    const prices = market.marketPriceRegion?.toUpperCase();
    const priceLabel =
        market.marketPrices === null
            ? "Loading prices…"
            : prices && market.currentMarketPrices.length
              ? `${prices} ${market.usingFallbackPrices ? "fallback" : "prices"}`
              : market.marketError
                ? "Prices unavailable"
                : "No saved prices";
    useEffect(() => {
        finishDialog.current?.close();
        onFinishReviewChange(false);
        setPreparingReview(false);
        setFinishError("");
        return () => {
            finishRequest.current += 1;
        };
    }, [session.id]);

    function finishSession() {
        finishDialog.current?.close();
        onFinishReviewChange(false);
        focusCompletion.current = true;
        dispatch({ type: "finish", now: Date.now() });
    }

    // The dialog returns focus to the Finish button, which disappears once the session is finished.
    useEffect(() => {
        if (!finishSaved || !visible || !focusCompletion.current) return;
        focusCompletion.current = false;
        completion.current?.focus();
    }, [finishSaved, visible]);

    async function requestFinish() {
        if (preparingReview || !databaseLoaded || session.status === "finished") return;
        const request = ++finishRequest.current;
        if (session.status === "running") dispatch({ type: "pause", now: Date.now() });
        setPreparingReview(true);
        setFinishError("");
        onFinishReviewChange(true);
        finishDialog.current?.showModal();
        try {
            const remaining = await capture.prepareReview();
            if (request !== finishRequest.current) return;
            if (remaining === null) {
                setFinishError("Capture changed while preparing review. Keep the session open and try again.");
            } else if (remaining === 0) {
                finishSession();
            }
        } catch (error) {
            if (request === finishRequest.current) setFinishError(`Could not finish reading drops: ${String(error)}`);
        } finally {
            if (request === finishRequest.current) setPreparingReview(false);
        }
    }

    function keepSessionOpen() {
        finishRequest.current += 1;
        if (preparingReview) capture.stopCapture();
        setPreparingReview(false);
        finishDialog.current?.close();
        onFinishReviewChange(false);
    }

    return (
        <>
            <header className={styles.DeskHeader}>
                <h1 className="sr-only">Grind desk</h1>
                <GrindSpotPicker
                    spot={spot}
                    region={session.region}
                    locked={!spotEditable}
                    disabled={!spotEditable || !databaseLoaded || market.fetchingPrices || !visible}
                    onSelect={changeGrindSpot}
                    spotPreferences={spotPreferences}
                />
                {!finished && (
                    <button
                        type="button"
                        className="button subtle"
                        disabled={!databaseLoaded}
                        onClick={onOpenMarket}
                        aria-label={`${priceLabel} · Open Market settings`}
                    >
                        {priceLabel} <Icon name="arrow" size={14} />
                    </button>
                )}
                <button
                    type="button"
                    className="button subtle"
                    disabled={!databaseLoaded || !overlay.available}
                    title={
                        overlay.available
                            ? "Open a draggable, always-on-top session window"
                            : "Available in the desktop app"
                    }
                    onClick={overlay.openOverlay}
                >
                    <Icon name="popout" size={15} />
                    Pop out session
                </button>
            </header>
            {overlay.error && (
                <div className={styles.OverlayError}>
                    <Feedback tone="error">{overlay.error}</Feedback>
                </div>
            )}
            <SessionMetrics
                controller={controller}
                saved={saved}
                finishSaved={finishSaved}
                visible={visible}
                trendView={trendView}
                onTrendViewChange={onTrendViewChange}
                onFinish={() => void requestFinish()}
            />
            <FinishReviewDialog
                dialogRef={finishDialog}
                preparing={preparingReview}
                error={finishError}
                unresolvedCount={unresolved.length}
                missedBatches={unresolved.flatMap(({ result }) => (result.status === "dropped" ? [result.count] : []))}
                canFinish={databaseLoaded}
                onKeepOpen={keepSessionOpen}
                onReview={() => {
                    keepSessionOpen();
                    focusLootReview();
                }}
                onFinish={finishSession}
            />
            {finished && !finishSaved && (
                <p role="status">
                    {saveFailed ? "Session still unsaved. Retry the save to finish." : "Saving session…"}
                </p>
            )}
            {finishSaved && (
                <section ref={completion} className={styles.Completion} aria-label="Session complete" tabIndex={-1}>
                    <div>
                        <strong>Session complete</strong>
                        <span>
                            Saved in History · {session.region.toUpperCase()} · {receiptCounts(session.entries)}
                        </span>
                    </div>
                    <button className="button primary-button" type="button" onClick={onOpenHistory}>
                        View history
                    </button>
                </section>
            )}
            {finished ? (
                <LearningFeedback learning={selfImprovement} onOpenSettings={onOpenSelfImprovement} />
            ) : (
                <LiveLootCapture
                    controller={capture}
                    manualEntry={<ManualEntry controller={controller} visible={visible} fromReview />}
                />
            )}
            <LootLedger
                key={session.id}
                title="Drops"
                mode={dropView}
                switcher={
                    <fieldset className="segmented">
                        <legend className="sr-only">Drop view</legend>
                        {(["inventory", "ledger"] as const).map((mode) => (
                            <button
                                key={mode}
                                type="button"
                                aria-pressed={dropView === mode}
                                onClick={() => setDropView(mode)}
                            >
                                {mode === "inventory" ? "Inventory" : "Ledger"}
                            </button>
                        ))}
                    </fieldset>
                }
                tools={!finished && <SessionTools controller={controller} visible={visible} />}
                loading={!databaseLoaded}
                session={session}
                visible={visible}
                editingDisabled={editingDisabled}
                onRemove={(entry) => dispatch({ type: "remove-entry", entry })}
                onUpdate={(id, quantityChange, unitPrice) =>
                    dispatch({ type: "update-entry", id, quantityChange, unitPrice })
                }
            />
        </>
    );
}

function receiptCounts(entries: LiveSessionController["session"]["entries"]) {
    const types = new Set(entries.filter((entry) => entry.valuation !== "expense").map((entry) => entry.name)).size;
    const costs = entries.filter((entry) => entry.valuation === "expense").length;
    return `${types} loot ${types === 1 ? "type" : "types"} · ${costs} ${costs === 1 ? "expense" : "expenses"}`;
}
