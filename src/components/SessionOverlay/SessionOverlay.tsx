import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { adjustSessionOverlay, sessionOverlayUsesLayerShell } from "../../api/sessionOverlay";
import { getGrindSpot } from "../../data/grindSpots";
import { Icon } from "../Icon/Icon";
import { OverlayPanel } from "./OverlayPanel";
import { layoutWidths } from "./overlayLayouts";
import { OVERLAY_READY, OVERLAY_STATE, OVERLAY_VISIBILITY_CHANGED, type OverlaySnapshot } from "./overlaySnapshot";
import styles from "./SessionOverlay.module.css";
import { useOverlayPlacement } from "./useOverlayPlacement";

export function SessionOverlay() {
    const [snapshot, setSnapshot] = useState<OverlaySnapshot | null>(null);
    const [visible, setVisible] = useState(false);
    const [error, setError] = useState("");
    const [layerShell, setLayerShell] = useState<boolean | null>(null);
    const { active: moving, ...moveHandlers } = useOverlayPlacement("move", setError);
    const { active: resizing, ...resizeHandlers } = useOverlayPlacement("resize", setError);
    useEffect(() => {
        let disposed = false;
        void sessionOverlayUsesLayerShell()
            .then((enabled) => {
                if (!disposed) setLayerShell(enabled);
            })
            .catch((error) => {
                if (!disposed) setError(String(error));
            });
        return () => {
            disposed = true;
        };
    }, []);
    useEffect(() => {
        let disposed = false;
        let revision = 0;
        async function refreshVisibility() {
            const request = ++revision;
            const showing = await getCurrentWindow().isVisible();
            if (!disposed && request === revision) setVisible(showing);
        }
        const refresh = () => {
            void refreshVisibility().catch((error) => {
                if (!disposed) setError(String(error));
            });
        };
        const visibilityStop = listen(OVERLAY_VISIBILITY_CHANGED, refresh);
        void visibilityStop.then(refresh).catch((error) => {
            if (!disposed) setError(String(error));
        });
        const stop = listen<OverlaySnapshot>(OVERLAY_STATE, ({ payload }) => {
            if (!disposed) setSnapshot(payload);
        });
        void stop
            .then(() => {
                if (!disposed) return emitTo("main", OVERLAY_READY);
            })
            .catch((error) => {
                if (!disposed) setError(String(error));
            });
        return () => {
            disposed = true;
            for (const pending of [stop, visibilityStop])
                void pending.then((unlisten) => unlisten()).catch(() => undefined);
        };
    }, []);
    const spotName = snapshot ? getGrindSpot(snapshot.session.grindSpotId).name : "Session overlay";
    const theme = snapshot?.theme;
    useEffect(() => {
        if (theme) document.documentElement.dataset.theme = theme;
    }, [theme]);
    const panel = useRef<HTMLElement>(null);
    const fitted = useRef<{
        settings: string;
        items: number;
        metricsHeight: number;
        width: number;
        height: number;
    } | null>(null);
    useLayoutEffect(() => {
        const element = panel.current;
        if (!element || !visible || !snapshot || layerShell === null || moving || resizing) return;
        const { layout, options } = snapshot;
        const settings = JSON.stringify([layout, options]);
        const metrics = element.querySelector("section");
        const items = element.querySelector("ul")?.childElementCount ?? 0;
        const observer = new ResizeObserver(() => {
            const previous = fitted.current;
            const metricsHeight = metrics?.offsetHeight ?? 0;
            if (previous?.settings === settings) {
                // Respect manual sizing. Recheck on native resize in case an earlier fit is still pending.
                if (Math.abs(innerWidth - previous.width) > 1 || Math.abs(innerHeight - previous.height) > 1) return;
                if (previous.items === items && previous.metricsHeight === metricsHeight) return;
            }
            const width = layoutWidths[layout];
            element.style.width = `${width}px`;
            element.classList.add(styles.Fitting);
            const height = Math.min(480, Math.max(64, Math.ceil(element.getBoundingClientRect().height)));
            element.classList.remove(styles.Fitting);
            element.style.removeProperty("width");
            fitted.current = { settings, items, metricsHeight, width, height };
            if (Math.abs(innerWidth - width) <= 1 && Math.abs(innerHeight - height) <= 1) return;
            void adjustSessionOverlay("fit", width, height).catch((error) => setError(String(error)));
        });
        observer.observe(element);
        // Quantity and rate changes can wrap the readouts even when the item count is unchanged.
        if (metrics) observer.observe(metrics);
        return () => observer.disconnect();
    }, [visible, snapshot, layerShell, moving, resizing]);
    const drag = (
        <button
            type="button"
            className={styles.DragHandle}
            data-dragging={moving}
            aria-label={`Move overlay · ${spotName}`}
            title={`${spotName} · ${
                layerShell ? "Drag or use arrows to move · Shift for larger steps" : "Drag to move overlay"
            }`}
            disabled={layerShell === null}
            {...(layerShell ? moveHandlers : {})}
            onPointerDown={(event) => {
                if (layerShell) moveHandlers.onPointerDown(event);
                else if (event.button === 0)
                    void getCurrentWindow()
                        .startDragging()
                        .catch((error) => setError(String(error)));
            }}
        >
            <Icon name="grip" size={16} /> {snapshot?.options.spot && snapshot.layout !== "strip" && spotName}
        </button>
    );
    const buttons = (
        <>
            {layerShell && (
                <button
                    type="button"
                    className={styles.DisplayButton}
                    aria-label="Move overlay to next display"
                    title="Move overlay to next display"
                    onClick={() => {
                        void adjustSessionOverlay("nextMonitor").catch((error) => setError(String(error)));
                    }}
                >
                    <Icon name="monitor" size={15} />
                </button>
            )}
            <button
                type="button"
                className={styles.Close}
                aria-label="Hide session overlay"
                onClick={() => {
                    void getCurrentWindow()
                        .hide()
                        .then(() => emit(OVERLAY_VISIBILITY_CHANGED))
                        .catch((error) => setError(String(error)));
                }}
            >
                <Icon name="close" size={16} />
            </button>
        </>
    );
    return (
        <main
            ref={panel}
            data-layout={snapshot?.layout}
            className={styles.Overlay}
            style={{ opacity: (snapshot?.opacity ?? 100) / 100 }}
        >
            {snapshot ? (
                <OverlayPanel
                    session={snapshot.session}
                    layout={snapshot.layout}
                    options={snapshot.options}
                    pendingReviews={snapshot.pendingReviews}
                    visible={visible}
                    layerShell={!!layerShell}
                    controls={{ drag, buttons, timerEnabled: snapshot.timerEnabled }}
                />
            ) : (
                <>
                    <header className={styles.Header}>
                        {drag}
                        {buttons}
                    </header>
                    <p className={styles.Empty} role="status">
                        Waiting for the current session…
                    </p>
                </>
            )}
            {(moving || resizing) && (
                <p className={styles.PlacementHint} role="status">
                    {moving ? "Moving" : "Resizing"} · Esc to cancel
                </p>
            )}
            {error && (
                <p className={styles.Error} role="alert">
                    {error}
                </p>
            )}
            {layerShell && (
                <button
                    type="button"
                    className={styles.ResizeHandle}
                    aria-label="Resize overlay"
                    title="Drag or use arrows to resize · Shift for larger steps"
                    {...resizeHandlers}
                >
                    ◢
                </button>
            )}
        </main>
    );
}
