import { type Dispatch, memo, type SetStateAction, useEffect, useState } from "react";
import { loadPriceHistory } from "../../api/tauri";
import { Feedback } from "../../components/Feedback/Feedback";
import { findRecordedDrop, getDropIcon, getMarketItemIds, grindSpots } from "../../data/grindSpots";
import {
    analyticsSummary,
    type ConsistencyView,
    consumableCost,
    cumulativeNet,
    type HistoryAnalytics,
    itemRates,
    priceHistory,
    repricedValues,
    sessionRates,
} from "../../domain/analytics";
import type { SessionState } from "../../domain/session";
import { formatSignedSilver, formatSilver, formatTimestamp, silverStyle } from "../../format";
import { Calendar, type CalendarView } from "./Calendar";
import { type ClosedSections, Collapsible } from "./Collapsible";
import { Consistency } from "./Consistency";
import { CumulativeChart } from "./CumulativeChart";
import styles from "./HistoryAnalytics.module.css";
import { historyDateRange } from "./HistoryDates";
import { formatChange, MarketPrices } from "./MarketPrices";
import { PacingChart } from "./PacingChart";
import { RareDrops } from "./RareDrops";
import { SessionRateChart } from "./SessionRateChart";

const quantityRateFormatter = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shareFormatter = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

function silverRate(rate: number | null) {
    return rate === null ? "—" : `${formatSignedSilver(rate)}/h`;
}

// History re-renders on every live-session save, while analytics change only with their read, so the panel (its
// chart, tables and log) skips those renders.
export const HistoryAnalyticsPanel = memo(function HistoryAnalyticsPanel({
    analytics,
    grindSpotId,
    region,
    consistencyView,
    onConsistencyViewChange,
    calendarView,
    onCalendarViewChange,
    closed,
    onClosedChange,
}: {
    analytics: HistoryAnalytics;
    grindSpotId: string | null;
    region: SessionState["region"] | null;
    consistencyView: ConsistencyView;
    onConsistencyViewChange: (view: ConsistencyView) => void;
    calendarView: CalendarView;
    onCalendarViewChange: (view: CalendarView) => void;
    closed: ClosedSections;
    onClosedChange: Dispatch<SetStateAction<ClosedSections>>;
}) {
    const summary = analyticsSummary(analytics);
    const points = sessionRates(analytics);
    const items = grindSpotId === null ? [] : itemRates(analytics);
    const cost = consumableCost(analytics);
    const expenseRate = cost.perHour === null ? null : -cost.perHour;
    const recordedRate = (summary.baseRate ?? 0) + (summary.rareRate ?? 0);
    const [pricing, setPricing] = useState<{
        history: ReturnType<typeof priceHistory>;
        repriced: ReturnType<typeof repricedValues>;
    } | null>(null);
    const [priceError, setPriceError] = useState("");
    const [priceAttempt, setPriceAttempt] = useState(0);
    const hasTime = points.length > 0;

    // The panel is keyed by the analytics read. Delayed prices and price retries belong only to that result.
    useEffect(() => {
        if (!hasTime || !region || !grindSpotId || !grindSpots.some((spot) => spot.id === grindSpotId)) return;
        let current = true;
        // Recorded loot can include items a patch has since removed from the spot.
        const marketItemIds = new Map<string, number>();
        for (const { name } of analytics.items) {
            const itemId = findRecordedDrop(grindSpotId, name)?.marketItemId;
            if (itemId !== undefined) marketItemIds.set(name, itemId);
        }
        const ids = new Set([...getMarketItemIds(grindSpotId), ...marketItemIds.values()]);
        loadPriceHistory(region, [...ids])
            .then((imports) => {
                if (!current) return;
                const history = priceHistory(imports);
                const values = repricedValues(analytics, marketItemIds, history);
                setPricing({ history, repriced: values?.importedAt.size ? values : null });
            })
            .catch((error) => {
                if (current) setPriceError(String(error));
            });
        return () => {
            current = false;
        };
    }, [region, grindSpotId, analytics, hasTime, priceAttempt]);

    if (!hasTime) {
        return (
            <section className={styles.Analytics} aria-label="Analytics">
                <p className={styles.Hint}>No sessions with tracked time match these filters.</p>
            </section>
        );
    }
    const repriced = pricing?.repriced;
    const importedAt = repriced ? [...repriced.importedAt.values()] : [];
    return (
        <section className={styles.Analytics} aria-label="Analytics">
            <div className={styles.Readouts}>
                <div>
                    <span>Base after costs</span>
                    <strong style={silverStyle(summary.baseRate)}>{silverRate(summary.baseRate)}</strong>
                </div>
                <div>
                    <span>Rare drops / hour</span>
                    <strong style={silverStyle(summary.rareRate)}>{silverRate(summary.rareRate)}</strong>
                </div>
                <div>
                    <span>Rare share of loot</span>
                    <strong>{summary.rareShare === null ? "—" : shareFormatter.format(summary.rareShare)}</strong>
                </div>
                <div>
                    <span>Costs / hour</span>
                    <strong style={silverStyle(expenseRate)}>
                        {expenseRate === null ? "—" : `${formatSilver(expenseRate, true)}/h`}
                    </strong>
                    {cost.shareOfLoot !== null && <small>{shareFormatter.format(cost.shareOfLoot)} of loot</small>}
                </div>
                {repriced && region && (
                    <div>
                        <span>Net / h at saved {region.toUpperCase()} prices</span>
                        <strong style={silverStyle(repriced.netRate)}>{silverRate(repriced.netRate)}</strong>
                        <small>
                            {historyDateRange(Math.min(...importedAt), Math.max(...importedAt))}
                            {recordedRate > 0 && ` · ${formatChange(repriced.netRate / recordedRate - 1)} vs recorded`}
                        </small>
                    </div>
                )}
            </div>
            {priceError && (
                <Feedback
                    tone="error"
                    action={
                        <button
                            type="button"
                            className="button"
                            onClick={() => {
                                setPriceError("");
                                setPriceAttempt((attempt) => attempt + 1);
                            }}
                        >
                            Retry prices
                        </button>
                    }
                >
                    Could not load saved {region?.toUpperCase()} prices. {priceError}
                </Feedback>
            )}
            <SessionRateChart points={points} average={recordedRate} showSpot={grindSpotId === null} />
            <CumulativeChart points={cumulativeNet(analytics)} showSpot={grindSpotId === null} />
            <Consistency analytics={analytics} view={consistencyView} onViewChange={onConsistencyViewChange} />
            <Calendar analytics={analytics} view={calendarView} onViewChange={onCalendarViewChange} />
            {grindSpotId === null ? (
                <p className={styles.Hint}>Choose a grind spot to see its pacing and items.</p>
            ) : (
                <>
                    <PacingChart pacing={analytics.pacing} />
                    {items.length > 0 && (
                        <Collapsible
                            section="items"
                            title="Items per hour"
                            closed={closed}
                            onClosedChange={onClosedChange}
                        >
                            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable tables need keyboard access. */}
                            <section className={styles.ItemScroll} aria-label="Item rates table" tabIndex={0}>
                                <table>
                                    <thead>
                                        <tr>
                                            <th scope="col">Item</th>
                                            <th scope="col">Per hour</th>
                                            <th scope="col">Session range</th>
                                            <th scope="col">Sessions</th>
                                            <th scope="col">Recorded / h</th>
                                            {repriced && <th scope="col">Repriced / h</th>}
                                            <th scope="col">Share</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {items.map((item) => {
                                            const icon = getDropIcon(grindSpotId, item.name);
                                            const fetchedAt = repriced?.importedAt.get(item.name);
                                            return (
                                                <tr key={item.name}>
                                                    <th scope="row">
                                                        <span className={styles.ItemName}>
                                                            {icon ? (
                                                                <img src={icon} alt="" />
                                                            ) : (
                                                                <b aria-hidden="true" />
                                                            )}
                                                            {item.name}
                                                            {item.rare && <small className={styles.Tag}>Rare</small>}
                                                        </span>
                                                    </th>
                                                    <td>{quantityRateFormatter.format(item.perHour)}</td>
                                                    <td>
                                                        {quantityRateFormatter.format(item.lowRate)}–
                                                        {quantityRateFormatter.format(item.highRate)}
                                                    </td>
                                                    <td>
                                                        {item.sessionCount} / {item.timedSessionCount}
                                                    </td>
                                                    <td>{formatSignedSilver(item.silverPerHour)}/h</td>
                                                    {repriced && (
                                                        <td
                                                            title={
                                                                fetchedAt === undefined
                                                                    ? "Recorded value"
                                                                    : `Price saved ${formatTimestamp(fetchedAt)}`
                                                            }
                                                        >
                                                            {silverRate(repriced.itemPerHour.get(item.name) ?? null)}
                                                        </td>
                                                    )}
                                                    <td>{shareFormatter.format(item.share)}</td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </section>
                        </Collapsible>
                    )}
                    {pricing && region && (
                        <MarketPrices
                            grindSpotId={grindSpotId}
                            history={pricing.history}
                            region={region}
                            closed={closed}
                            onClosedChange={onClosedChange}
                        />
                    )}
                    <RareDrops
                        analytics={analytics}
                        grindSpotId={grindSpotId}
                        closed={closed}
                        onClosedChange={onClosedChange}
                    />
                </>
            )}
        </section>
    );
});
