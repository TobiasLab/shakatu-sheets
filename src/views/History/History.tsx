import { useEffect, useRef, useState } from "react";
import type { TrendView } from "../../api/preferences";
import {
    deleteFinishedSession,
    type FinishedSessionRecord,
    type GarmothSettings,
    type HistoryResult,
    listFinishedSessions,
    loadGarmothSettings,
    loadHistoryAnalytics,
    loadSessionTrend,
    resolveGarmothUpload,
} from "../../api/tauri";
import { EmptyState, Feedback } from "../../components/Feedback/Feedback";
import { Icon } from "../../components/Icon/Icon";
import { SelectionButton } from "../../components/SelectionButton/SelectionButton";
import { grindSpotName, grindSpots } from "../../data/grindSpots";
import type { ConsistencyView, HistoryAnalytics } from "../../domain/analytics";
import { historyDateBoundary, netPerHour, rankSpots, summarizeHistory } from "../../domain/history";
import { calculateTotals, type SessionState } from "../../domain/session";
import { hasRecordedTrend, type SessionTrendData, SPIKE_MIN_UNIT_VALUE } from "../../domain/trend";
import { formatDuration, formatSilver, formatTimestamp, silverStyle } from "../../format";
import { buildGarmothUpload, type GarmothUploadPreview, getGarmothUploadNotice } from "../../garmoth";
import type { DatabaseStatus } from "../../hooks/usePersistedSession";
import { SessionTrend } from "../LiveSession/SessionTrend";
import type { CalendarView } from "./Calendar";
import type { ClosedSections } from "./Collapsible";
import { GarmothUploadDialog } from "./GarmothUploadDialog";
import styles from "./History.module.css";
import type { HistoryAnalyticsPanel } from "./HistoryAnalytics";
import { RecordedEntries } from "./RecordedEntries";
import { SpotComparisons } from "./SpotComparisons";

function localDateOffset(days: number) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dateScope(from: string, through: string) {
    if (from && through) return from === through ? from : `${from} – ${through}`;
    if (from) return `From ${from}`;
    if (through) return `Through ${through}`;
    return "All dates";
}

export function HistoryView({
    initialRegion,
    databaseLoaded,
    databaseStatus,
    pendingFinish,
    onReopen,
    onOpenSettings,
    onSessionCorrected,
    onSessionDeleted,
    trendView,
    onTrendViewChange,
}: {
    trendView: TrendView;
    onTrendViewChange: (view: TrendView) => void;
    initialRegion: "eu" | "na";
    databaseLoaded: boolean;
    databaseStatus: DatabaseStatus;
    pendingFinish: boolean;
    onReopen: (id: string) => Promise<void>;
    onOpenSettings: () => void;
    onSessionCorrected: (session: SessionState) => void;
    onSessionDeleted: (id: string) => void;
}) {
    const [page, setPage] = useState<{ scope: string; result: HistoryResult | null; error: string } | null>(null);
    const [mode, setMode] = useState<"sessions" | "analytics">("sessions");
    const [charts, setCharts] = useState<{
        scope: string;
        requestId: number;
        result: HistoryAnalytics | null;
        error: string;
        Panel: typeof HistoryAnalyticsPanel | null;
    } | null>(null);
    const [comparisonsExpanded, setComparisonsExpanded] = useState<boolean | null>(null);
    const [filtersHidden, setFiltersHidden] = useState(false);
    // Kept here rather than in the panel, which unmounts while analytics reload.
    const [consistencyView, setConsistencyView] = useState<ConsistencyView>("total");
    const [calendarView, setCalendarView] = useState<CalendarView>("time");
    const [closedSections, setClosedSections] = useState<ClosedSections>(new Set());
    // null follows the live session's region; "all" lists every region together.
    const [selectedRegion, setRegion] = useState<"eu" | "na" | "all" | null>(null);
    const region = selectedRegion ?? initialRegion;
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");
    const [offset, setOffset] = useState(0);
    const [loading, setLoading] = useState(false);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [reopenError, setReopenError] = useState("");
    const [reopening, setReopening] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [deleteError, setDeleteError] = useState("");
    const [deleteMessage, setDeleteMessage] = useState("");
    const [restoreFocus, setRestoreFocus] = useState<{
        sessionId: string | null;
        target: "select" | "delete";
    } | null>(null);
    const [grindSpotFilter, setGrindSpotFilter] = useState("all");
    const [garmothSettings, setGarmothSettings] = useState<GarmothSettings | null>(null);
    const [uploadReview, setUploadReview] = useState<FinishedSessionRecord | null>(null);
    const uploadButton = useRef<HTMLButtonElement>(null);
    const [uploading, setUploading] = useState(false);
    const [resolvingUpload, setResolvingUpload] = useState(false);
    // Focus moves after the commit that re-enables or replaces the Garmoth check buttons.
    const [uploadFocus, setUploadFocus] = useState<"upload" | "on-garmoth" | "not-there" | null>(null);
    const onGarmothButton = useRef<HTMLButtonElement>(null);
    const notThereButton = useRef<HTMLButtonElement>(null);
    const [uploadMessage, setUploadMessage] = useState("");
    const [uploadError, setUploadError] = useState("");
    const [settingsError, setSettingsError] = useState("");
    const [garmothSettingsLoaded, setGarmothSettingsLoaded] = useState(false);
    const [trend, setTrend] = useState<({ sessionId: string } & SessionTrendData) | null>(null);
    const reloadButton = useRef<HTMLButtonElement>(null);
    const filterBar = useRef<HTMLFieldSetElement>(null);
    const spotFilter = useRef<HTMLSelectElement>(null);
    const historySelectButtons = useRef(new Map<string, HTMLButtonElement>());
    const historyDeleteButtons = useRef(new Map<string, HTMLButtonElement>());
    const historyRequestId = useRef(0);
    const analyticsRequestId = useRef(0);
    const previousButton = useRef<HTMLButtonElement>(null);
    const nextButton = useRef<HTMLButtonElement>(null);
    const pageFocus = useRef<"previous" | "next" | null>(null);

    // Hide earlier results immediately, including while the next read waits for a session save.
    const scope = JSON.stringify([region, grindSpotFilter, fromDate, toDate]);
    const history = page?.scope === scope ? page.result : null;
    const error = page?.scope === scope ? page.error : "";
    const records = history?.records ?? (error ? [] : null);
    const analytics = charts?.scope === scope ? charts : null;

    function updateRecords(change: (records: FinishedSessionRecord[]) => FinishedSessionRecord[]) {
        setPage((current) =>
            current?.result && current.scope === scope
                ? { ...current, result: { ...current.result, records: change(current.result.records) } }
                : current,
        );
    }

    function historyFilters() {
        const finishedFromMs = historyDateBoundary(fromDate);
        const finishedBeforeMs = historyDateBoundary(toDate, true);
        if (finishedFromMs !== null && finishedBeforeMs !== null && finishedFromMs >= finishedBeforeMs) {
            throw new Error("The From date must be on or before the To date.");
        }
        return {
            region: region === "all" ? null : region,
            grindSpotId: grindSpotFilter === "all" ? null : grindSpotFilter,
            finishedFromMs,
            finishedBeforeMs,
        };
    }

    async function loadHistory(showLoading = true) {
        const requestId = ++historyRequestId.current;
        setLoading(true);
        if (showLoading) {
            setPage(null);
            setDeleteError("");
            setDeleteMessage("");
        }
        try {
            const result = await listFinishedSessions({ ...historyFilters(), offset, limit: 20 });
            const finished = result.records;
            if (requestId !== historyRequestId.current) return "";
            setPage({ scope, result, error: "" });
            setSelectedId((current) =>
                finished.some((record) => record.session.id === current) ? current : (finished[0]?.session.id ?? null),
            );
            return "";
        } catch (loadError) {
            if (requestId !== historyRequestId.current) return "";
            const detail = String(loadError);
            setPage({ scope, result: null, error: detail });
            return detail;
        } finally {
            if (requestId === historyRequestId.current) setLoading(false);
        }
    }

    // Page loads wait for an in-flight save so a just-finished session is listed; autosaves leave a shown page alone.
    const waitingForSave = databaseStatus === "saving" && records === null;
    useEffect(() => {
        if (databaseLoaded && !waitingForSave) void loadHistory();
        return () => {
            historyRequestId.current += 1;
        };
    }, [databaseLoaded, waitingForSave, pendingFinish, scope, offset]);

    // Analytics have their own request order and error, so switching views or a failed read leaves the page alone.
    async function loadAnalytics() {
        const requestId = ++analyticsRequestId.current;
        setCharts(null);
        try {
            // The panel's code loads with its first data, so startup does not parse it. A lazy component would add React's
            // 300 ms Suspense throttle to the first open.
            const [result, { HistoryAnalyticsPanel: Panel }] = await Promise.all([
                loadHistoryAnalytics({ ...historyFilters(), rareMinUnitValue: SPIKE_MIN_UNIT_VALUE }),
                import("./HistoryAnalytics"),
            ]);
            if (requestId === analyticsRequestId.current) {
                setCharts({ scope, requestId, result, error: "", Panel });
            }
        } catch (loadError) {
            if (requestId === analyticsRequestId.current) {
                setCharts({ scope, requestId, result: null, error: String(loadError), Panel: null });
            }
        }
    }

    useEffect(() => {
        if (databaseLoaded && !waitingForSave && mode === "analytics") void loadAnalytics();
        return () => {
            analyticsRequestId.current += 1;
        };
    }, [databaseLoaded, waitingForSave, pendingFinish, mode, scope]);

    useEffect(() => {
        if (!filterBar.current) return;
        const observer = new IntersectionObserver(([entry]) => setFiltersHidden(!entry.isIntersecting), {
            root: document.getElementById("workspace"),
        });
        observer.observe(filterBar.current);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (databaseLoaded) {
            setGarmothSettingsLoaded(false);
            loadGarmothSettings()
                .then((loaded) => {
                    setGarmothSettings(loaded);
                    setSettingsError("");
                })
                .catch((failure) => {
                    setGarmothSettings(null);
                    setSettingsError(String(failure));
                })
                .finally(() => setGarmothSettingsLoaded(true));
        }
    }, [databaseLoaded]);

    const pageRecords = records ?? [];
    const historyTotals = summarizeHistory(
        history?.spotSummaries ?? [],
        grindSpotFilter === "all" ? null : grindSpotFilter,
    );
    const trackedMs = historyTotals.elapsedMs;
    const timedCount = historyTotals.sessionCount - historyTotals.zeroDurationCount;
    const historyRate = netPerHour(historyTotals);
    const comparisonSpots = rankSpots(history?.spotSummaries ?? []);
    const scopeCount = analytics?.result?.sessions.length ?? historyTotals.sessionCount;
    const scopeSpot = grindSpotFilter === "all" ? "All grind spots" : grindSpotName(grindSpotFilter);
    const selected = pageRecords.find((record) => record.session.id === selectedId) ?? pageRecords[0];
    const selectedTotals = selected ? calculateTotals(selected.session.entries, selected.session.elapsedMs) : null;
    const selectedRate = selected?.session.elapsedMs && selectedTotals ? selectedTotals.netPerHour : null;
    const selectedSessionId = selected?.session.id;
    const selectedTrend = trend !== null && trend.sessionId === selectedSessionId ? trend : null;
    const selectedSamples = selectedTrend?.samples ?? [];
    let uploadPreview: GarmothUploadPreview | null = null;
    let uploadPreviewError = "";
    if (selected) {
        try {
            uploadPreview = buildGarmothUpload(selected.session);
        } catch (previewFailure) {
            uploadPreviewError = String(previewFailure);
        }
    }
    const uploadCharacter = garmothSettings?.characters.find(
        (character) => character.id === garmothSettings.selectedCharacterId,
    );
    const actionBusy = uploading || resolvingUpload || reopening || deletingId !== null;
    const dateError = fromDate && toDate && fromDate > toDate ? "The From date must be on or before the To date." : "";
    function clearFilters() {
        resetPage();
        setRegion(null);
        setFromDate("");
        setToDate("");
        setGrindSpotFilter("all");
        spotFilter.current?.focus();
    }
    const hasFilters = Boolean(fromDate || toDate) || grindSpotFilter !== "all" || region !== initialRegion;
    const recentRange =
        !toDate && fromDate === localDateOffset(-6) ? 7 : !toDate && fromDate === localDateOffset(-29) ? 30 : null;

    function resetPage() {
        setOffset(0);
        setSelectedId(null);
        setReopenError("");
        setDeleteError("");
        setUploadMessage("");
        setUploadError("");
    }

    function selectSpot(id: string) {
        resetPage();
        setGrindSpotFilter(id);
    }

    function changePage(nextOffset: number) {
        pageFocus.current = nextOffset < (history?.offset ?? 0) ? "previous" : "next";
        setOffset(nextOffset);
        setSelectedId(null);
        setReopenError("");
        setUploadMessage("");
        setUploadError("");
    }

    // Finished sessions are immutable, so samples load once per selection; a slower earlier request is ignored.
    useEffect(() => {
        // Analytics hide the receipt, so its trend waits until Sessions show again.
        if (!selectedSessionId || mode === "analytics") return;
        let current = true;
        loadSessionTrend(selectedSessionId)
            .then((loaded) => {
                if (current) setTrend({ sessionId: selectedSessionId, ...loaded });
            })
            .catch(() => {
                if (current) setTrend({ sessionId: selectedSessionId, samples: [], drops: [] });
            });
        return () => {
            current = false;
        };
    }, [selectedSessionId, mode]);

    useEffect(() => {
        if (!pageFocus.current || loading || records === null) return;
        const button = pageFocus.current === "previous" ? previousButton.current : nextButton.current;
        const target =
            button && !button.disabled
                ? button
                : (historySelectButtons.current.get(records[0]?.session.id) ?? reloadButton.current);
        target?.focus();
        pageFocus.current = null;
    }, [loading, records]);

    useEffect(() => {
        if (!restoreFocus || deletingId !== null) return;
        const target = restoreFocus.sessionId
            ? ((restoreFocus.target === "select" ? historySelectButtons : historyDeleteButtons).current.get(
                  restoreFocus.sessionId,
              ) ?? reloadButton.current)
            : (historySelectButtons.current.get(pageRecords[0]?.session.id) ?? reloadButton.current);
        if (!target) return;
        target.focus();
        setRestoreFocus(null);
    }, [deletingId, restoreFocus, pageRecords]);

    useEffect(() => {
        if (!uploadFocus || resolvingUpload) return;
        const target =
            uploadFocus === "upload"
                ? uploadButton.current && !uploadButton.current.disabled
                    ? uploadButton.current
                    : reloadButton.current
                : uploadFocus === "on-garmoth"
                  ? onGarmothButton.current
                  : notThereButton.current;
        target?.focus();
        setUploadFocus(null);
    }, [resolvingUpload, uploadFocus]);

    async function reopenSelected() {
        if (!selected) return;
        setReopening(true);
        setReopenError("");
        try {
            await onReopen(selected.session.id);
        } catch (reopenFailure) {
            setReopenError(String(reopenFailure));
            setReopening(false);
        }
    }

    async function deleteRecord(record: FinishedSessionRecord) {
        if (deletingId !== null) return;
        const name = grindSpotName(record.session.grindSpotId);
        const confirmed = window.confirm(
            `Delete the ${name} session from ${formatTimestamp(record.finishedAt)}? This permanently removes the session and all of its entries.`,
        );
        if (!confirmed) return;

        historyRequestId.current += 1;
        const deletedIndex = pageRecords.findIndex((candidate) => candidate.session.id === record.session.id);
        const nextFocusId =
            pageRecords[deletedIndex + 1]?.session.id ?? pageRecords[deletedIndex - 1]?.session.id ?? null;
        const deletingSelected = selected?.session.id === record.session.id;
        setDeletingId(record.session.id);
        setDeleteError("");
        setDeleteMessage("");
        try {
            await deleteFinishedSession(record.session.id);
            onSessionDeleted(record.session.id);
            updateRecords((current) => current.filter((candidate) => candidate.session.id !== record.session.id));
            if (deletingSelected) {
                setSelectedId(nextFocusId);
                setReopenError("");
                setUploadMessage("");
                setUploadError("");
            }
            setRestoreFocus({ sessionId: nextFocusId, target: deletingSelected ? "select" : "delete" });
            setDeleteMessage(`Deleted the ${name} session from ${formatTimestamp(record.finishedAt)}.`);
            const refreshError = await loadHistory(false);
            if (refreshError) {
                setDeleteError(`Session was deleted, but history could not be refreshed: ${refreshError}`);
            }
        } catch (deleteFailure) {
            setDeleteError(`Could not delete session: ${String(deleteFailure)}`);
            setRestoreFocus({ sessionId: record.session.id, target: "delete" });
            void loadHistory(false);
        } finally {
            setDeletingId((current) => (current === record.session.id ? null : current));
        }
    }

    async function resolveUnknownUpload(sessionId: string, uploaded: boolean) {
        setResolvingUpload(true);
        setUploadMessage("");
        setUploadError("");
        try {
            const status = await resolveGarmothUpload(sessionId, uploaded);
            updateRecords((current) =>
                current.map((record) =>
                    record.session.id === sessionId ? { ...record, garmothUploadStatus: status } : record,
                ),
            );
            setUploadMessage(
                status === null
                    ? "Recorded as not on Garmoth. You can upload it again."
                    : uploaded
                      ? "Recorded as uploaded to Garmoth."
                      : "Recorded that the repeat upload did not arrive. The session stays uploaded from its earlier upload.",
            );
            setUploadFocus("upload");
            void loadHistory(false);
        } catch (failure) {
            setUploadError(`Could not record the Garmoth check: ${String(failure)}`);
            setUploadFocus(uploaded ? "on-garmoth" : "not-there");
        } finally {
            setResolvingUpload(false);
        }
    }

    const emptyHistory = (
        <EmptyState
            title={hasFilters ? "No sessions match these filters" : "No completed sessions yet"}
            action={
                hasFilters ? (
                    <button className="button subtle" type="button" onClick={clearFilters}>
                        Clear filters
                    </button>
                ) : undefined
            }
        >
            {hasFilters ? undefined : `Finish a session in ${region.toUpperCase()} to see it here.`}
        </EmptyState>
    );

    function uploadStatusLabel() {
        if (selected?.garmothUploadStatus === "success") return "Uploaded";
        if (selected?.garmothUploadStatus === "unknown") return "Confirmation unknown";
        if (!garmothSettingsLoaded) return "Loading connection…";
        if (!uploadCharacter) return "Connect a character to share";
        if (uploadPreviewError) return "Upload unavailable";
        return "Ready for review";
    }

    return (
        <>
            <header className="topbar">
                <div className={styles.Heading}>
                    <h1>Session history</h1>
                    <fieldset className="segmented" aria-label="History view" disabled={actionBusy}>
                        {(["sessions", "analytics"] as const).map((value) => (
                            <button
                                key={value}
                                type="button"
                                aria-pressed={mode === value}
                                onClick={() => {
                                    if (value === "analytics" && mode !== "analytics") setCharts(null);
                                    setMode(value);
                                }}
                            >
                                {value === "sessions" ? "Sessions" : "Analytics"}
                            </button>
                        ))}
                    </fieldset>
                </div>
                <button
                    ref={reloadButton}
                    className="button subtle"
                    type="button"
                    disabled={!databaseLoaded || actionBusy}
                    onClick={() => {
                        void loadHistory();
                        if (mode === "analytics") void loadAnalytics();
                    }}
                >
                    Reload
                </button>
            </header>
            <fieldset
                ref={filterBar}
                className={styles.FilterBar}
                aria-label="Filters"
                disabled={!databaseLoaded || actionBusy}
            >
                <fieldset className="segmented" aria-label="Recorded region">
                    {(["all", "eu", "na"] as const).map((value) => (
                        <button
                            key={value}
                            type="button"
                            aria-pressed={region === value}
                            onClick={() => {
                                resetPage();
                                setRegion(value);
                            }}
                        >
                            {value === "all" ? "All" : value.toUpperCase()}
                        </button>
                    ))}
                </fieldset>
                <select
                    ref={spotFilter}
                    className={styles.SpotFilter}
                    aria-label="Grind spot"
                    value={grindSpotFilter}
                    onChange={(event) => selectSpot(event.target.value)}
                >
                    <option value="all">All grind spots</option>
                    {grindSpotFilter !== "all" && !grindSpots.some((spot) => spot.id === grindSpotFilter) && (
                        <option value={grindSpotFilter}>{grindSpotFilter}</option>
                    )}
                    {history?.spotSummaries
                        .filter(
                            (spot) =>
                                spot.grindSpotId !== grindSpotFilter &&
                                !grindSpots.some((known) => known.id === spot.grindSpotId),
                        )
                        .map((spot) => (
                            <option key={spot.grindSpotId} value={spot.grindSpotId}>
                                {spot.grindSpotId}
                            </option>
                        ))}
                    {grindSpots.map((spot) => (
                        <option key={spot.id} value={spot.id}>
                            {spot.name}
                        </option>
                    ))}
                </select>
                <div className={styles.DateRange}>
                    <label>
                        <input
                            type="date"
                            aria-label="Completed from"
                            aria-invalid={Boolean(dateError)}
                            aria-describedby={dateError ? "history-date-error" : undefined}
                            min="1970-01-01"
                            value={fromDate}
                            onChange={(event) => {
                                resetPage();
                                setFromDate(event.target.value);
                            }}
                        />
                        {!fromDate && <span aria-hidden="true">From date</span>}
                    </label>
                    <span aria-hidden="true">–</span>
                    <label>
                        <input
                            type="date"
                            aria-label="Completed through"
                            aria-invalid={Boolean(dateError)}
                            aria-describedby={dateError ? "history-date-error" : undefined}
                            min="1970-01-01"
                            id="history-completed-through"
                            value={toDate}
                            onChange={(event) => {
                                resetPage();
                                setToDate(event.target.value);
                            }}
                        />
                        {!toDate && <span aria-hidden="true">Through date</span>}
                    </label>
                </div>
                <fieldset className="segmented" aria-label="Recent sessions">
                    {([7, 30] as const).map((days) => (
                        <button
                            key={days}
                            type="button"
                            aria-pressed={recentRange === days}
                            onClick={() => {
                                resetPage();
                                setFromDate(localDateOffset(1 - days));
                                setToDate("");
                            }}
                        >
                            {days} days
                        </button>
                    ))}
                </fieldset>
                {hasFilters && (
                    <button className="button subtle" type="button" onClick={clearFilters}>
                        Clear filters
                    </button>
                )}
            </fieldset>
            <div className={styles.ScopeAnchor}>
                {mode === "analytics" && filtersHidden && (
                    <section className={styles.Scope} aria-label="Analytics filters">
                        <span>{region === "all" ? "All regions" : region.toUpperCase()}</span>
                        <strong title={scopeSpot}>{scopeSpot}</strong>
                        {scopeCount > 0 && (
                            <span>
                                {scopeCount} {scopeCount === 1 ? "session" : "sessions"} ·
                            </span>
                        )}
                        <span>{dateScope(fromDate, toDate)}</span>
                        <button
                            type="button"
                            className="button subtle"
                            onClick={() => {
                                document.getElementById("workspace")?.scrollTo(0, 0);
                                spotFilter.current?.focus({ preventScroll: true });
                            }}
                        >
                            Edit filters <span aria-hidden="true">↑</span>
                        </button>
                    </section>
                )}
            </div>
            {mode === "analytics" && error && !dateError && (
                <Feedback
                    tone="error"
                    action={
                        <button
                            className="button"
                            type="button"
                            disabled={loading || actionBusy}
                            onClick={() => void loadHistory()}
                        >
                            Retry overview
                        </button>
                    }
                >
                    Could not load the overview. {error}
                </Feedback>
            )}
            {history && !error && historyTotals.sessionCount > 0 && (
                <section className={styles.Overview} aria-label="Filtered history summary">
                    <div>
                        <span>
                            Recorded net · {historyTotals.sessionCount}{" "}
                            {historyTotals.sessionCount === 1 ? "session" : "sessions"}
                        </span>
                        <strong style={silverStyle(historyTotals.net)}>{formatSilver(historyTotals.net, true)}</strong>
                    </div>
                    <div>
                        <span>Time tracked</span>
                        <strong>{formatDuration(trackedMs)}</strong>
                    </div>
                    <div>
                        <span>Net / hour</span>
                        <strong style={silverStyle(historyRate)}>
                            {historyRate === null ? "—" : formatSilver(historyRate, true)}
                        </strong>
                        {historyTotals.zeroDurationCount > 0 && (
                            <span className={styles.TimedCount}>
                                {timedCount} timed {timedCount === 1 ? "session" : "sessions"}
                            </span>
                        )}
                    </div>
                </section>
            )}
            {history && !error && comparisonSpots.length > 0 && (
                <SpotComparisons
                    spots={comparisonSpots}
                    selectedSpotId={grindSpotFilter}
                    expanded={comparisonsExpanded}
                    onExpandedChange={setComparisonsExpanded}
                    disabled={actionBusy || loading}
                    onSelect={selectSpot}
                />
            )}
            {deleteMessage && <Feedback tone="success">{deleteMessage}</Feedback>}
            {deleteError && <Feedback tone="error">{deleteError}</Feedback>}

            {mode === "analytics" && !dateError ? (
                analytics === null ? (
                    <Feedback>Reading analytics…</Feedback>
                ) : analytics.result === null || analytics.Panel === null ? (
                    <Feedback
                        tone="error"
                        action={
                            <button
                                className="button"
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void loadAnalytics()}
                            >
                                Retry analytics
                            </button>
                        }
                    >
                        Could not load analytics. {analytics.error}
                    </Feedback>
                ) : analytics.result.sessions.length === 0 ? (
                    emptyHistory
                ) : (
                    <analytics.Panel
                        key={analytics.requestId}
                        analytics={analytics.result}
                        grindSpotId={grindSpotFilter === "all" ? null : grindSpotFilter}
                        region={region === "all" ? null : region}
                        consistencyView={consistencyView}
                        onConsistencyViewChange={setConsistencyView}
                        calendarView={calendarView}
                        onCalendarViewChange={setCalendarView}
                        closed={closedSections}
                        onClosedChange={setClosedSections}
                    />
                )
            ) : !databaseLoaded || records === null ? (
                <Feedback>Reading completed sessions…</Feedback>
            ) : error ? (
                <Feedback
                    id={dateError ? "history-date-error" : undefined}
                    tone="error"
                    action={
                        <button
                            className="button"
                            type="button"
                            disabled={loading || actionBusy}
                            onClick={() => (dateError ? clearFilters() : void loadHistory())}
                        >
                            {dateError ? "Clear filters" : "Retry history"}
                        </button>
                    }
                >
                    {dateError || `Could not load session history. ${error}`}
                </Feedback>
            ) : records.length === 0 ? (
                emptyHistory
            ) : (
                <div className={styles.HistoryGrid}>
                    <section className={`panel ${styles.ListPanel}`}>
                        <div className="panel-heading">
                            <div>
                                <h2 aria-live="polite">
                                    {(history?.offset ?? 0) + 1}–{(history?.offset ?? 0) + pageRecords.length} of{" "}
                                    {history?.totalCount ?? pageRecords.length} sessions
                                </h2>
                            </div>
                            <nav className={styles.Pagination} aria-label="History pages">
                                <button
                                    className="button subtle"
                                    type="button"
                                    ref={previousButton}
                                    disabled={actionBusy || loading || !history || history.offset === 0}
                                    onClick={() => changePage(Math.max(0, (history?.offset ?? 0) - 20))}
                                >
                                    Previous
                                </button>
                                <button
                                    className="button subtle"
                                    type="button"
                                    disabled={
                                        actionBusy || loading || !history || history.offset + 20 >= history.totalCount
                                    }
                                    ref={nextButton}
                                    onClick={() => changePage((history?.offset ?? 0) + 20)}
                                >
                                    Next
                                </button>
                            </nav>
                        </div>
                        <div className={styles.HistoryList}>
                            {pageRecords.map((record) => {
                                const totals = calculateTotals(record.session.entries, record.session.elapsedMs);
                                const rate = record.session.elapsedMs > 0 ? totals.netPerHour : null;
                                const selectedRecord = record.session.id === selected?.session.id;
                                return (
                                    <div className={styles.HistoryRow} key={record.session.id}>
                                        <SelectionButton
                                            className={`${styles.HistorySelect} ${selectedRecord ? styles.Selected : ""}`}
                                            selected={selectedRecord}
                                            disabled={actionBusy}
                                            ref={(element) => {
                                                if (element)
                                                    historySelectButtons.current.set(record.session.id, element);
                                                else historySelectButtons.current.delete(record.session.id);
                                            }}
                                            onClick={() => {
                                                setSelectedId(record.session.id);
                                                setReopenError("");
                                                setDeleteError("");
                                                setUploadMessage("");
                                                setUploadError("");
                                            }}
                                        >
                                            <span>
                                                <strong>{grindSpotName(record.session.grindSpotId)}</strong>
                                                <small>
                                                    {formatTimestamp(record.finishedAt)} ·{" "}
                                                    {/* One selected region is already named by the filter above. */}
                                                    {region === "all" && `${record.session.region.toUpperCase()} · `}
                                                    {formatDuration(record.session.elapsedMs)}
                                                </small>
                                            </span>
                                            <span className={styles.HistoryValue}>
                                                <strong style={silverStyle(rate)}>
                                                    {rate === null ? "—" : `${formatSilver(rate, true)}/h`}
                                                </strong>
                                                <small style={silverStyle(totals.net)}>
                                                    {formatSilver(totals.net, true)} net
                                                </small>
                                            </span>
                                        </SelectionButton>
                                        <button
                                            className={styles.DeleteButton}
                                            type="button"
                                            disabled={actionBusy}
                                            aria-label={`Delete ${grindSpotName(record.session.grindSpotId)} session from ${formatTimestamp(record.finishedAt)}`}
                                            ref={(element) => {
                                                if (element)
                                                    historyDeleteButtons.current.set(record.session.id, element);
                                                else historyDeleteButtons.current.delete(record.session.id);
                                            }}
                                            onClick={() => void deleteRecord(record)}
                                        >
                                            {deletingId === record.session.id ? "Deleting..." : "Delete"}
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    {selected && selectedTotals && (
                        <section className={`panel ${styles.DetailPanel}`}>
                            <div className="panel-heading">
                                <div>
                                    <p className="eyebrow">{formatTimestamp(selected.finishedAt)} · Completed</p>
                                    <h2>{grindSpotName(selected.session.grindSpotId)}</h2>
                                </div>
                                <div className={styles.DetailActions}>
                                    <span>{selected.session.region.toUpperCase()}</span>
                                    {selected.garmothUploadStatus === null ? (
                                        <button
                                            className="button"
                                            type="button"
                                            disabled={!databaseLoaded || databaseStatus === "saving" || actionBusy}
                                            onClick={reopenSelected}
                                        >
                                            {reopening ? "Reopening..." : "Reopen"}
                                        </button>
                                    ) : (
                                        <small className={styles.ReopenLocked}>
                                            <Icon name="lock" size={14} />
                                            {selected.garmothUploadStatus === "success"
                                                ? "Locked after upload"
                                                : "Locked until the upload is resolved"}
                                        </small>
                                    )}
                                </div>
                            </div>
                            {reopenError && <Feedback tone="error">{reopenError}</Feedback>}
                            <div className={styles.HistorySummary}>
                                <div>
                                    <span>Duration</span>
                                    <strong>{formatDuration(selected.session.elapsedMs)}</strong>
                                </div>
                                <div>
                                    <span>Session net</span>
                                    <strong style={silverStyle(selectedTotals.net)}>
                                        {formatSilver(selectedTotals.net, true)}
                                    </strong>
                                </div>
                                <div>
                                    <span>Net / hour</span>
                                    <strong style={silverStyle(selectedRate)}>
                                        {selectedRate === null ? "—" : formatSilver(selectedRate, true)}
                                    </strong>
                                </div>
                                {hasRecordedTrend(selectedSamples, selected.session.elapsedMs) && (
                                    <SessionTrend
                                        samples={selectedSamples}
                                        drops={selectedTrend?.drops ?? []}
                                        grindSpotId={selected.session.grindSpotId}
                                        elapsedMs={selected.session.elapsedMs}
                                        net={selectedTotals.net}
                                        view={trendView}
                                        onViewChange={onTrendViewChange}
                                    />
                                )}
                            </div>
                            <RecordedEntries key={selected.session.id} session={selected.session} />
                            <div className={styles.GarmothUpload}>
                                <div className={styles.UploadHeading}>
                                    <div>
                                        <span>Garmoth upload</span>
                                        <strong>{uploadStatusLabel()}</strong>
                                    </div>
                                    {selected.garmothUploadStatus === "unknown" ? (
                                        <div className={styles.UploadActions}>
                                            <button
                                                ref={onGarmothButton}
                                                className="button"
                                                type="button"
                                                disabled={actionBusy}
                                                onClick={() => void resolveUnknownUpload(selected.session.id, true)}
                                            >
                                                It's on Garmoth
                                            </button>
                                            <button
                                                ref={notThereButton}
                                                className="button subtle"
                                                type="button"
                                                disabled={actionBusy}
                                                onClick={() => void resolveUnknownUpload(selected.session.id, false)}
                                            >
                                                It's not there
                                            </button>
                                        </div>
                                    ) : !garmothSettingsLoaded ? null : !uploadCharacter ? (
                                        <button
                                            className="button subtle"
                                            type="button"
                                            disabled={actionBusy}
                                            onClick={onOpenSettings}
                                        >
                                            Open Settings
                                        </button>
                                    ) : (
                                        <button
                                            // A repeat upload creates a second remote session, so it is not the main action.
                                            className={
                                                selected.garmothUploadStatus === "success"
                                                    ? "button"
                                                    : "button primary-button"
                                            }
                                            type="button"
                                            disabled={actionBusy || !uploadPreview}
                                            ref={uploadButton}
                                            onClick={() => {
                                                setUploadError("");
                                                setUploadMessage("");
                                                setUploadReview(selected);
                                            }}
                                        >
                                            {uploading
                                                ? "Uploading..."
                                                : selected.garmothUploadStatus === "success"
                                                  ? "Upload again"
                                                  : "Upload to Garmoth"}
                                        </button>
                                    )}
                                </div>
                                {uploadPreview && (
                                    <div className={styles.UploadPreview}>
                                        {/* One line in the app's usual "a · b" form; the non-breaking space keeps each dot with the item before it. */}
                                        {[
                                            uploadCharacter?.name,
                                            `${uploadPreview.input.minutes} ${uploadPreview.input.minutes === 1 ? "minute" : "minutes"}`,
                                            `${formatSilver(uploadPreview.input.total, true)} total`,
                                            `${formatSilver(uploadPreview.input.hourly, true)}/h`,
                                            `${uploadPreview.mappedDropCount} recorded ${uploadPreview.mappedDropCount === 1 ? "drop" : "drops"}`,
                                            `${uploadPreview.consumableCount} ${uploadPreview.consumableCount === 1 ? "consumable" : "consumables"}`,
                                        ]
                                            .filter(Boolean)
                                            .join("\u00a0· ")}
                                    </div>
                                )}
                                {selected.garmothUploadStatus === null && garmothSettingsLoaded && !uploadCharacter && (
                                    <p>Save an API key and upload character in Settings before uploading.</p>
                                )}
                                {selected.garmothUploadStatus === null && settingsError && (
                                    <p className={styles.UploadError} role="alert">
                                        Could not read Garmoth settings: {settingsError}
                                    </p>
                                )}
                                {uploadPreview && uploadPreview.omittedEntries.length > 0 && (
                                    <Feedback>{getGarmothUploadNotice(uploadPreview)}</Feedback>
                                )}
                                {uploadPreviewError && <Feedback tone="error">{uploadPreviewError}</Feedback>}
                                {selected.garmothUploadStatus === "unknown" && !uploadError && (
                                    <p className={styles.UploadError} role="alert">
                                        Garmoth did not confirm this upload. Check your Garmoth grind tracker, then
                                        record whether the session is there. Uploading again stays blocked until then to
                                        avoid a duplicate.
                                    </p>
                                )}
                                {(uploadMessage || uploadError) && (
                                    <p
                                        className={uploadError ? styles.UploadError : styles.UploadSuccess}
                                        role={uploadError ? "alert" : "status"}
                                    >
                                        {uploadError || uploadMessage}
                                    </p>
                                )}
                            </div>
                        </section>
                    )}
                </div>
            )}
            {uploadReview && uploadCharacter && (
                <GarmothUploadDialog
                    record={uploadReview}
                    characterName={uploadCharacter.name}
                    initialBuffIds={garmothSettings?.buffIds ?? []}
                    // Submitting saves the selection as the default for the next review.
                    onBuffsSubmitted={(buffIds) => setGarmothSettings((current) => current && { ...current, buffIds })}
                    onBusy={setUploading}
                    onClose={() => {
                        setUploadReview(null);
                        requestAnimationFrame(() =>
                            (uploadButton.current ?? onGarmothButton.current ?? reloadButton.current)?.focus(),
                        );
                    }}
                    onResult={(result) => {
                        updateRecords((current) =>
                            current.map((record) =>
                                record.session.id === uploadReview.session.id
                                    ? {
                                          ...record,
                                          session: result.savedSession ?? record.session,
                                          garmothUploadStatus:
                                              result.status === "failed" ? record.garmothUploadStatus : result.status,
                                      }
                                    : record,
                            ),
                        );
                        if (result.savedSession) onSessionCorrected(result.savedSession);
                        if (result.status === "success") setUploadMessage(result.message);
                        else setUploadError(result.message);
                        void loadHistory(false);
                    }}
                />
            )}
        </>
    );
}
