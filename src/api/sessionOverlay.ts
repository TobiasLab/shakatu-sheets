import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { defaultLayouts, type OverlayLayouts } from "../components/SessionOverlay/overlayLayouts";
import {
    OVERLAY_TIMER_REQUEST,
    OVERLAY_TIMER_RESULT,
    type OverlayTimerAction,
    type OverlayTimerResult,
} from "../components/SessionOverlay/overlaySnapshot";

export async function loadOverlayLayouts() {
    return (await invoke<OverlayLayouts | null>("load_overlay_layouts")) ?? defaultLayouts;
}

export function saveOverlayLayouts(layouts: OverlayLayouts) {
    return invoke<void>("save_overlay_layouts", { layouts });
}

export function loadOverlayOpacity() {
    return invoke<number>("load_overlay_opacity");
}

export function saveOverlayOpacity(opacity: number) {
    return invoke<void>("save_overlay_opacity", { opacity });
}

export async function requestOverlayTimer(sessionId: string, action: OverlayTimerAction) {
    const requestId = crypto.randomUUID();
    let complete: (error: string | null) => void = () => undefined;
    const response = new Promise<string | null>((resolve) => {
        complete = resolve;
    });
    const stop = await listen<OverlayTimerResult>(OVERLAY_TIMER_RESULT, ({ payload }) => {
        if (payload.requestId === requestId) complete(payload.error);
    });
    const timeout = window.setTimeout(() => complete("The main window did not respond. Try again."), 5_000);
    try {
        await emitTo("main", OVERLAY_TIMER_REQUEST, { requestId, sessionId, action });
        const error = await response;
        if (error) throw new Error(error);
    } finally {
        window.clearTimeout(timeout);
        stop();
    }
}

export function sessionOverlayUsesLayerShell() {
    return invoke<boolean>("session_overlay_uses_layer_shell");
}

export function sessionOverlaySupportsOpacity() {
    return invoke<boolean>("session_overlay_supports_opacity");
}

export function adjustSessionOverlay(
    action: "move" | "resize" | "nextMonitor" | "fit" | "beginMove" | "beginResize" | "finish" | "cancel",
    dx = 0,
    dy = 0,
) {
    return invoke<void>("adjust_session_overlay", { action, dx: Math.round(dx), dy: Math.round(dy) });
}
