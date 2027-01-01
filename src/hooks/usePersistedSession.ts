import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { listFinishedSessions, loadActiveSession, reopenSession, saveSession, supportsTauriApi } from "../api/tauri";
import type { OverlayTimerRequest } from "../components/SessionOverlay/overlaySnapshot";
import { grindSpots } from "../data/grindSpots";
import { createSession, pauseRestoredSession, reduceSession, type SessionState } from "../domain/session";

import { createSessionPersistence } from "./sessionPersistence";

export type DatabaseStatus = "loading" | "ready" | "saving" | "error";

/** How long closing waits for a render that may still save loot read during the close; usually one frame. */
const CLOSE_COMMIT_WAIT_MS = 250;

export function usePersistedSession(beforeClose: () => Promise<void>, onRecovered: () => void) {
    const beforeCloseRef = useRef(beforeClose);
    const onRecoveredRef = useRef(onRecovered);
    useLayoutEffect(() => {
        beforeCloseRef.current = beforeClose;
        onRecoveredRef.current = onRecovered;
    }, [beforeClose, onRecovered]);
    const [session, dispatch] = useReducer(reduceSession, undefined, () => createSession());
    const [databaseLoaded, setDatabaseLoaded] = useState(false);
    const [databaseStatus, setDatabaseStatus] = useState<DatabaseStatus>("loading");
    const [databaseError, setDatabaseError] = useState("");
    const [closeError, setCloseError] = useState("");
    const [startupError, setStartupError] = useState("");
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [savedFinish, setSavedFinish] = useState<SessionState | null>(null);
    const saveErrors = useRef(new Map<string, string>());
    const persistenceQueue = useRef(
        createSessionPersistence(async (snapshot) => {
            setDatabaseStatus("saving");
            try {
                await saveSession(snapshot);
                setSavedFinish(snapshot.status === "finished" ? snapshot : null);
                saveErrors.current.delete(snapshot.id);
                const outstandingError = saveErrors.current.values().next().value;
                setDatabaseError(outstandingError ?? "");
                setDatabaseStatus(outstandingError === undefined ? "ready" : "error");
            } catch (error) {
                saveErrors.current.set(snapshot.id, String(error));
                setDatabaseError(String(error));
                setDatabaseStatus("error");
                throw error;
            }
        }),
    );
    const [closing, setClosing] = useState(false);
    const closingRef = useRef(false);
    const commitWaiters = useRef<Array<() => void>>([]);

    useEffect(() => {
        if (!supportsTauriApi()) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        void import("@tauri-apps/api/window")
            .then(async ({ getCurrentWindow }) => {
                const windowHandle = getCurrentWindow();
                const stop = await windowHandle.onCloseRequested(async (event) => {
                    event.preventDefault();
                    if (closingRef.current) return;
                    closingRef.current = true;
                    setClosing(true);
                    try {
                        await beforeCloseRef.current?.();
                        // Loot read while closing is dispatched but queued for saving only when React commits it.
                        await new Promise<void>((resolve) => {
                            commitWaiters.current.push(resolve);
                            window.setTimeout(resolve, CLOSE_COMMIT_WAIT_MS);
                        });
                        await persistenceQueue.current.flush();
                        await windowHandle.destroy();
                    } catch (error) {
                        setCloseError(`Could not close safely. ${String(error)}. Close again to retry.`);
                        closingRef.current = false;
                        setClosing(false);
                    }
                });
                if (disposed) stop();
                else unlisten = stop;
            })
            .catch((error) => {
                if (!disposed) {
                    setCloseError(`Could not register safe window close: ${String(error)}`);
                }
            });
        return () => {
            disposed = true;
            unlisten?.();
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        loadStartingSession(loadAttempt > 0)
            .then((startingSession) => {
                if (cancelled) return;
                if (loadAttempt > 0 && startingSession.status === "idle") {
                    persistenceQueue.current.markClean(startingSession);
                }
                dispatch({ type: "hydrate", session: startingSession });
                setDatabaseLoaded(true);
                setDatabaseStatus("ready");
                if (loadAttempt > 0) {
                    setStartupError("");
                    onRecoveredRef.current();
                }
            })
            .catch((error: unknown) => {
                if (cancelled) return;
                setStartupError(String(error) || "Unable to read the active session.");
                setDatabaseStatus("error");
            });
        return () => {
            cancelled = true;
        };
    }, [loadAttempt]);

    function retryLoad() {
        if (!startupError || databaseLoaded || databaseStatus === "loading") return;
        setDatabaseStatus("loading");
        setLoadAttempt((count) => count + 1);
    }

    function retrySave() {
        void persistenceQueue.current.savePending().catch(() => undefined);
    }

    useLayoutEffect(() => {
        if (!databaseLoaded) return;
        void persistenceQueue.current.update(session).catch(() => undefined);
    }, [session, databaseLoaded]);

    // Runs after every commit, after the snapshot above is queued.
    useLayoutEffect(() => {
        for (const resolve of commitWaiters.current.splice(0)) resolve();
    });

    useEffect(() => {
        if (!databaseLoaded) return;
        return persistenceQueue.current.startAutosave();
    }, [databaseLoaded]);

    function requestOverlayTimer(request: OverlayTimerRequest): string | null {
        if (!databaseLoaded || closingRef.current) return "The session is not available for timer changes.";
        if (request.sessionId !== session.id) return "The current session has changed. Try again.";
        const valid =
            (request.action === "start" && session.status === "idle") ||
            (request.action === "pause" && session.status === "running") ||
            (request.action === "resume" && session.status === "paused");
        if (!valid) return "The timer state has changed. Try again.";
        dispatch({ type: request.action, now: Date.now() });
        return null;
    }

    function onSessionCorrected(corrected: SessionState) {
        if (savedFinish !== session || session.id !== corrected.id || corrected.status !== "finished") return;
        persistenceQueue.current.markClean(corrected);
        setSavedFinish(corrected);
        dispatch({ type: "hydrate", session: corrected });
    }

    async function reopen(id: string) {
        // Rust judges from saved data whether the active session may be replaced, so staged edits must land first.
        await persistenceQueue.current.flush();
        dispatch({ type: "hydrate", session: await reopenSession(id) });
    }

    return {
        session,
        dispatch,
        databaseLoaded,
        databaseStatus,
        databaseError,
        closeError,
        closing,
        onSessionCorrected,
        requestOverlayTimer,
        reopen,
        startupError,
        retryLoad,
        retrySave,
        finishSaved: savedFinish === session,
    };
}

export async function loadStartingSession(retry = false): Promise<SessionState> {
    const storedSession = await loadActiveSession(retry);
    if (storedSession) return pauseRestoredSession(storedSession, Date.now());
    // A new session continues at the last finished session's spot; without history, or when that spot has left the
    // catalog, it uses the default spot.
    const history = await listFinishedSessions({
        region: null,
        grindSpotId: null,
        finishedFromMs: null,
        finishedBeforeMs: null,
        offset: 0,
        limit: 1,
    }).catch((error) => {
        if (retry) throw error;
        return null;
    });
    const lastSession = history?.records[0]?.session;
    if (!lastSession) return createSession();
    const knownSpot = grindSpots.some((spot) => spot.id === lastSession.grindSpotId);
    return knownSpot ? createSession(lastSession.region, lastSession.grindSpotId) : createSession(lastSession.region);
}
