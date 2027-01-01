import { useEffect, useMemo, useRef, useState } from "react";
import type { TrendView } from "../../api/preferences";
import { loadSessionTrend } from "../../api/tauri";
import { Icon } from "../../components/Icon/Icon";
import { calculateEntryTotals, calculateQuantityPerHour } from "../../domain/session";
import type { SessionTrendData } from "../../domain/trend";
import { formatDuration, formatSilver, formatSilverRate, silverStyle } from "../../format";
import { useElapsedTime } from "../../hooks/useElapsedTime";
import type { LiveSessionController } from "../../hooks/useLiveSession";
import styles from "./LiveSession.module.css";
import { SessionTrend } from "./SessionTrend";

export function SessionMetrics({
    controller,
    saved,
    finishSaved,
    visible,
    trendView,
    onTrendViewChange,
    onFinish,
}: {
    controller: LiveSessionController;
    saved: boolean;
    finishSaved: boolean;
    visible: boolean;
    trendView: TrendView;
    onTrendViewChange: (view: TrendView) => void;
    onFinish: () => void;
}) {
    const elapsedMs = useElapsedTime(controller.session, visible);
    const entries = controller.session.entries;
    const totals = useMemo(() => calculateEntryTotals(entries), [entries]);
    const { session, databaseLoaded } = controller;
    const net = databaseLoaded ? totals.net : null;
    const netPerHour = net === null ? null : calculateQuantityPerHour(net, elapsedMs);
    const trash = entries.reduce(
        (sum, entry) =>
            entry.valuation !== "expense" && entry.name === controller.spot.trash.name ? sum + entry.quantity : sum,
        0,
    );
    const trashRate = calculateQuantityPerHour(trash, elapsedMs);
    const deductions = totals.net - (totals.gross - totals.expenses);
    const [trend, setTrend] = useState<{ sessionId: string } & SessionTrendData>({
        sessionId: "",
        samples: [],
        drops: [],
    });
    const trendRequest = useRef(0);
    const readout = useRef<HTMLElement>(null);
    useEffect(() => {
        const section = readout.current;
        if (!visible || !section) return;

        const openPanel = () => section.querySelector<HTMLDetailsElement>("details[open]");
        function dismissOutside(event: Event) {
            const panel = openPanel();
            if (panel && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
        }
        function dismissOnEscape(event: KeyboardEvent) {
            if (event.key !== "Escape") return;
            const panel = openPanel();
            if (!panel) return;
            panel.open = false;
            panel.querySelector("summary")?.focus();
        }
        document.addEventListener("pointerdown", dismissOutside);
        document.addEventListener("focusin", dismissOutside);
        document.addEventListener("keydown", dismissOnEscape);
        return () => {
            document.removeEventListener("pointerdown", dismissOutside);
            document.removeEventListener("focusin", dismissOutside);
            document.removeEventListener("keydown", dismissOnEscape);
            const panel = openPanel();
            if (panel) panel.open = false;
        };
    }, [visible]);
    // Every save that changes net records a sample, so reload once each save has finished.
    useEffect(() => {
        if (!databaseLoaded || !visible || !saved) return;
        const request = ++trendRequest.current;
        loadSessionTrend(session.id)
            .then((loaded) => {
                if (request === trendRequest.current) setTrend({ sessionId: session.id, ...loaded });
            })
            .catch(() => {
                if (request === trendRequest.current) setTrend({ sessionId: session.id, samples: [], drops: [] });
            });
    }, [databaseLoaded, visible, saved, session.id]);
    return (
        <section
            ref={readout}
            className={styles.Readout}
            aria-label="Session summary"
            aria-busy={!controller.databaseLoaded}
            data-status={session.status}
        >
            <article className={`${styles.Metric} ${styles.PrimaryMetric}`}>
                <span>Net silver / hour</span>
                <strong style={silverStyle(netPerHour)}>
                    {netPerHour === null ? "—" : formatSilverRate(netPerHour)}
                </strong>
                {trashRate !== null && (
                    <span className={styles.TrashRate}>
                        Trash / hour <b>{formatSilver(trashRate)}</b>
                    </span>
                )}
            </article>
            <article className={styles.Metric}>
                <span>Session net</span>
                <strong style={silverStyle(net)}>{net === null ? "—" : formatSilver(net, true)}</strong>
                <details className={styles.Breakdown}>
                    <summary>Value breakdown</summary>
                    <dl>
                        <div>
                            <dt>Gross value</dt>
                            <dd>{formatSilver(totals.gross, true)}</dd>
                        </div>
                        <div>
                            <dt>Expenses</dt>
                            <dd style={silverStyle(-totals.expenses)}>{formatSilver(-totals.expenses, true)}</dd>
                        </div>
                        <div>
                            <dt>Tax & deductions</dt>
                            <dd style={silverStyle(deductions)}>{formatSilver(deductions, true)}</dd>
                        </div>
                    </dl>
                </details>
            </article>
            <SessionTrend
                samples={trend.sessionId === session.id ? trend.samples : []}
                drops={trend.sessionId === session.id ? trend.drops : []}
                grindSpotId={session.grindSpotId}
                elapsedMs={elapsedMs}
                net={totals.net}
                view={trendView}
                onViewChange={onTrendViewChange}
            />
            <SessionClock
                key={session.id}
                controller={controller}
                finishSaved={finishSaved}
                elapsedMs={elapsedMs}
                onFinish={onFinish}
            />
        </section>
    );
}

function SessionClock({
    controller,
    finishSaved,
    elapsedMs,
    onFinish,
}: {
    controller: LiveSessionController;
    finishSaved: boolean;
    elapsedMs: number;
    onFinish: () => void;
}) {
    const { session, databaseLoaded, dispatch, setCompletedHours, startOrResume } = controller;
    const timeEditable = session.status === "idle" || session.status === "paused";
    const [manualMs, setManualMs] = useState<number>();
    const elapsedSeconds = Math.round(session.elapsedMs / 1_000);
    return (
        <section className={styles.SessionClock} aria-label="Session time">
            <div className={`${styles.Metric} ${styles.ClockReadout}`}>
                <span>
                    {timeEditable && manualMs === elapsedMs && elapsedMs > 0 ? "Manual time" : "Session time"}
                    {session.status === "paused" && <em className={styles.StateBadge}>Paused</em>}
                </span>
                <time>{databaseLoaded ? formatDuration(elapsedMs) : "—"}</time>
            </div>
            <div className={styles.ClockActions}>
                {session.status !== "running" && session.status !== "finished" && (
                    <button
                        className="button primary-button"
                        type="button"
                        disabled={!databaseLoaded}
                        onClick={startOrResume}
                    >
                        <Icon name="play" size={15} />
                        {session.status === "paused" ? "Resume timer" : "Start timer"}
                    </button>
                )}
                {session.status === "running" && (
                    <button
                        className="button"
                        type="button"
                        disabled={!databaseLoaded}
                        onClick={() => dispatch({ type: "pause", now: Date.now() })}
                    >
                        <Icon name="pause" size={15} />
                        Pause timer
                    </button>
                )}
                {(session.status === "running" ||
                    session.status === "paused" ||
                    (session.status === "idle" && session.elapsedMs > 0)) && (
                    <button className="button subtle" type="button" disabled={!databaseLoaded} onClick={onFinish}>
                        Finish
                    </button>
                )}
                {finishSaved && (
                    <button
                        className="button"
                        type="button"
                        disabled={!databaseLoaded}
                        onClick={() => dispatch({ type: "reset", id: session.id })}
                    >
                        New session
                    </button>
                )}
            </div>
            {timeEditable && (
                <details className={styles.ManualTime}>
                    <summary>Enter hours</summary>
                    <form
                        className={styles.CompletedHours}
                        onSubmit={(event) => {
                            const savedMs = setCompletedHours(event);
                            if (savedMs === undefined) return;
                            setManualMs(savedMs);
                            const disclosure = event.currentTarget.closest("details");
                            if (disclosure) {
                                disclosure.open = false;
                                disclosure.querySelector("summary")?.focus();
                            }
                        }}
                    >
                        <label>
                            <span>Hours</span>
                            <input
                                key={session.elapsedMs}
                                name="hours"
                                max={Math.floor(Number.MAX_SAFE_INTEGER / 3_600_000)}
                                type="number"
                                min="0"
                                step="1"
                                inputMode="numeric"
                                disabled={!databaseLoaded}
                                defaultValue={Math.floor(elapsedSeconds / 3_600)}
                            />
                        </label>
                        <label>
                            <span>Minutes</span>
                            <input
                                key={session.elapsedMs}
                                name="minutes"
                                type="number"
                                min="0"
                                max="59"
                                step="1"
                                inputMode="numeric"
                                disabled={!databaseLoaded}
                                defaultValue={Math.floor(elapsedSeconds / 60) % 60}
                            />
                        </label>
                        <label>
                            <span>Seconds</span>
                            <input
                                key={session.elapsedMs}
                                name="seconds"
                                type="number"
                                min="0"
                                max="59"
                                step="1"
                                inputMode="numeric"
                                disabled={!databaseLoaded}
                                defaultValue={elapsedSeconds % 60}
                            />
                        </label>
                        <button className="button" type="submit" disabled={!databaseLoaded}>
                            Save hours
                        </button>
                    </form>
                </details>
            )}
        </section>
    );
}
