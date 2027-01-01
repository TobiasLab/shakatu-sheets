import { useLayoutEffect, useRef, useState } from "react";
import { loadLootFont, saveLootFont } from "./api/lootFont";
import {
    loadItemLists,
    loadSpotPreferences,
    loadTheme,
    loadTrendView,
    saveItemLists,
    saveSpotPreferences,
    saveTheme,
    saveTrendView,
    type Theme,
    type TrendView,
} from "./api/preferences";
import { loadOverlayLayouts, loadOverlayOpacity, saveOverlayLayouts, saveOverlayOpacity } from "./api/sessionOverlay";
import { loadDebugRoiSamplesEnabled, saveDebugRoiSamplesEnabled } from "./api/tauri";
import { AppShell, type AppView } from "./components/AppShell/AppShell";
import type { SpotPreferences } from "./components/GrindSpotPicker/preferences";
import { focusLootReview } from "./components/LiveLootCapture/LootReview";
import type { CaptureSummary } from "./components/LiveLootCapture/useLiveLootCapture";
import { defaultLayouts } from "./components/SessionOverlay/overlayLayouts";
import { emptyItemLists, type ItemLists } from "./domain/itemLists";
import { useLiveSession } from "./hooks/useLiveSession";
import { usePersistedSession } from "./hooks/usePersistedSession";
import { usePersistedSetting } from "./hooks/usePersistedSetting";
import { useSelfImprovement } from "./hooks/useSelfImprovement";
import { useSessionOverlay } from "./hooks/useSessionOverlay";
import type { LootFont } from "./recognition/lootFont";
import { HistoryView } from "./views/History/History";
import { LiveSessionView } from "./views/LiveSession/LiveSession";
import { type SettingsTarget, SettingsView } from "./views/Settings/Settings";

export function App() {
    const [captureSetupRequest, setCaptureSetupRequest] = useState(0);
    const [captureStatus, setCaptureStatus] = useState<CaptureSummary>({
        label: "Capture off",
        tone: "idle",
        pendingReviews: 0,
    });
    const [reviewingFinish, setReviewingFinish] = useState(false);
    const [view, setView] = useState<AppView>("live");
    const theme = usePersistedSetting<Theme>("dark", loadTheme, saveTheme, "theme");
    const spotPreferences = usePersistedSetting<SpotPreferences>(
        { favorites: [], recent: [] },
        loadSpotPreferences,
        saveSpotPreferences,
        "grind spot favorites",
        true,
    );
    // Editing waits for the saved lists, so a failed load is never overwritten with empty ones.
    const itemLists = usePersistedSetting<ItemLists>(emptyItemLists, loadItemLists, saveItemLists, "item lists", true);
    const overlayLayouts = usePersistedSetting(
        defaultLayouts,
        loadOverlayLayouts,
        saveOverlayLayouts,
        "overlay layouts",
        true,
    );
    const overlayOpacity = usePersistedSetting(100, loadOverlayOpacity, saveOverlayOpacity, "opacity");
    const trendView = usePersistedSetting<TrendView>("net", loadTrendView, saveTrendView, "graph view");
    // Capture must not guess the in-game font, so a failed load stays unready until a font is saved.
    const lootFont = usePersistedSetting<LootFont>("korean", loadLootFont, saveLootFont, "in-game font", true);
    const debugRoiSamples = usePersistedSetting(
        false,
        loadDebugRoiSamplesEnabled,
        saveDebugRoiSamplesEnabled,
        "ROI sample recording",
    );
    const selfImprovement = useSelfImprovement();
    const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null);
    const stopCaptureRef = useRef<(() => Promise<void>) | null>(null);
    const settings = [
        overlayLayouts,
        overlayOpacity,
        lootFont,
        theme,
        spotPreferences,
        itemLists,
        debugRoiSamples,
        trendView,
    ];
    const persistedSession = usePersistedSession(
        async () => {
            // Reads drops that paced OCR still holds, briefly, so closing right after a pack keeps them.
            await stopCaptureRef.current?.();
            const flushes = settings.map((setting) => setting.flush());
            // Without a loaded database a failing save must not keep the window open; pending saves still get their chance.
            if (persistedSession.databaseLoaded) await Promise.all(flushes);
            else await Promise.allSettled(flushes);
        },
        () => {
            setView("live");
            for (const setting of settings) {
                if (setting.failedTo === "load" || (!setting.loaded && !setting.saving && !setting.failedTo)) {
                    setting.retry();
                }
            }
            if (!selfImprovement.ready && selfImprovement.available) void selfImprovement.reload();
        },
    );
    const liveSession = useLiveSession(
        persistedSession.session,
        persistedSession.dispatch,
        persistedSession.databaseLoaded,
        itemLists.value.generalItems,
    );

    const overlay = useSessionOverlay(
        {
            session: persistedSession.session,
            theme: theme.value,
            opacity: overlayOpacity.value,
            layout: overlayLayouts.value.active,
            options: overlayLayouts.value[overlayLayouts.value.active],
            timerEnabled: persistedSession.databaseLoaded && !persistedSession.closing && !reviewingFinish,
            pendingReviews: captureStatus.pendingReviews,
        },
        (request) =>
            reviewingFinish
                ? "Finish review is open on the Grind desk."
                : persistedSession.requestOverlayTimer(request),
    );

    function openCaptureSetup() {
        setView("live");
        setCaptureSetupRequest((request) => request + 1);
    }

    function openSettings(target: SettingsTarget) {
        setSettingsTarget(target);
        setView("settings");
    }

    async function reopenFinishedSession(id: string) {
        await persistedSession.reopen(id);
        setView("live");
    }

    useLayoutEffect(() => {
        document.documentElement.dataset.theme = theme.value;
    }, [theme.value]);

    // The app renders only after the saved theme loads, so its content never appears in the wrong theme.
    if (!theme.loaded) return null;

    return (
        <div inert={persistedSession.closing}>
            <AppShell
                view={view}
                onViewChange={(next) => {
                    setSettingsTarget(null);
                    setView(next);
                }}
                databaseStatus={persistedSession.databaseStatus}
                databaseError={persistedSession.databaseError}
                closeError={persistedSession.closeError}
                startupError={persistedSession.startupError}
                onRetryLoad={persistedSession.retryLoad}
                onRetrySave={persistedSession.retrySave}
                session={persistedSession.session}
                captureStatus={captureStatus}
                onOpenReview={() => {
                    setSettingsTarget(null);
                    setView("live");
                    // The desk becomes visible on the next render.
                    requestAnimationFrame(focusLootReview);
                }}
                spotName={liveSession.spot.name}
            >
                <div hidden={view !== "live"}>
                    <LiveSessionView
                        controller={liveSession}
                        saved={persistedSession.databaseStatus === "ready"}
                        finishSaved={persistedSession.finishSaved}
                        saveFailed={persistedSession.databaseStatus === "error"}
                        onFinishReviewChange={setReviewingFinish}
                        selfImprovement={selfImprovement}
                        onOpenSelfImprovement={() => openSettings("self-improvement")}
                        onOpenMarket={() => openSettings("market")}
                        lootFont={lootFont.value}
                        lootFontReady={lootFont.loaded && !lootFont.saving && !lootFont.error}
                        debugRoiSamples={debugRoiSamples.value}
                        overlay={overlay}
                        spotPreferences={spotPreferences}
                        itemLists={itemLists}
                        trendView={trendView.value}
                        onTrendViewChange={trendView.update}
                        onOpenHistory={() => setView("history")}
                        visible={view === "live"}
                        captureSetupRequest={captureSetupRequest}
                        onCaptureStatusChange={setCaptureStatus}
                        stopCaptureRef={stopCaptureRef}
                    />
                </div>
                {view === "history" ? (
                    <HistoryView
                        initialRegion={persistedSession.session.region}
                        databaseLoaded={persistedSession.databaseLoaded}
                        databaseStatus={persistedSession.databaseStatus}
                        onReopen={reopenFinishedSession}
                        onSessionCorrected={persistedSession.onSessionCorrected}
                        onSessionDeleted={(id) => persistedSession.dispatch({ type: "reset", id })}
                        pendingFinish={persistedSession.session.status === "finished" && !persistedSession.finishSaved}
                        onOpenSettings={() => openSettings("integrations")}
                        trendView={trendView.value}
                        onTrendViewChange={trendView.update}
                    />
                ) : view === "settings" ? (
                    <SettingsView
                        marketController={liveSession}
                        theme={theme}
                        spotPreferences={spotPreferences}
                        itemLists={itemLists}
                        onOpenCapture={openCaptureSetup}
                        pendingReviews={captureStatus.pendingReviews}
                        overlayLayouts={overlayLayouts}
                        layerShell={overlay.layerShell}
                        overlayOpacity={overlay.supportsOpacity ? overlayOpacity : null}
                        lootFont={lootFont}
                        debugRoiSamples={import.meta.env.DEV ? debugRoiSamples : null}
                        selfImprovement={selfImprovement}
                        target={settingsTarget}
                    />
                ) : null}
            </AppShell>
        </div>
    );
}
