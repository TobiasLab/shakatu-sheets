import type { Theme } from "../../api/preferences";
import type { SessionEntry, SessionState } from "../../domain/session";

import type { OverlayLayout, OverlayOptions } from "./overlayLayouts";

export const OVERLAY_STATE = "session-overlay-state";
export const OVERLAY_VISIBILITY_CHANGED = "session-overlay-visibility-changed";
export const OVERLAY_READY = "session-overlay-ready";
export const OVERLAY_TIMER_REQUEST = "session-overlay-timer-request";
export const OVERLAY_TIMER_RESULT = "session-overlay-timer-result";
export type OverlayTimerAction = "start" | "pause" | "resume";
export type OverlayTimerRequest = { requestId: string; sessionId: string; action: OverlayTimerAction };
export type OverlayTimerResult = { requestId: string; error: string | null };
export type OverlaySnapshot = {
    session: SessionState;
    theme: Theme;
    timerEnabled: boolean;
    opacity: number;
    layout: OverlayLayout;
    options: OverlayOptions;
    pendingReviews: number;
};

export function aggregateDrops(entries: SessionEntry[]) {
    const quantities = new Map<string, number>();
    for (const entry of entries) {
        if (entry.valuation === "expense") continue;
        quantities.set(entry.name, (quantities.get(entry.name) ?? 0) + entry.quantity);
    }
    return Array.from(quantities, ([name, quantity]) => ({ name, quantity }));
}
