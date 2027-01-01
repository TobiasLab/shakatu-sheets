import { grindSpotName } from "../../data/grindSpots";
import { netPerHour, type SpotSummary } from "../../domain/history";
import { formatDuration, formatSilver, silverStyle } from "../../format";
import styles from "./History.module.css";

export function SpotComparisons({
    spots,
    selectedSpotId,
    expanded,
    onExpandedChange,
    disabled,
    onSelect,
}: {
    spots: SpotSummary[];
    selectedSpotId: string;
    expanded: boolean | null;
    onExpandedChange: (expanded: boolean) => void;
    disabled: boolean;
    onSelect: (id: string) => void;
}) {
    const open = expanded ?? spots.length <= 5;
    const best = spots[0];
    const bestRate = netPerHour(best);
    const timedCount = best.sessionCount - best.zeroDurationCount;
    return (
        <details
            className={styles.Comparisons}
            aria-label="Grind spot comparisons"
            open={open}
            onToggle={(event) => {
                if (event.currentTarget.open !== open) onExpandedChange(event.currentTarget.open);
            }}
        >
            <summary className={styles.ComparisonHeading}>
                <h2>
                    Compare {spots.length} grind {spots.length === 1 ? "spot" : "spots"}
                </h2>
                {bestRate === null ? (
                    <span>No timed sessions</span>
                ) : (
                    <span>
                        Best rate
                        <strong title={grindSpotName(best.grindSpotId)}>{grindSpotName(best.grindSpotId)}</strong>
                        <b style={silverStyle(bestRate)}>{formatSilver(bestRate, true)}/h</b>
                        {timedCount} timed {timedCount === 1 ? "session" : "sessions"}
                    </span>
                )}
            </summary>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable tables need keyboard access. */}
            <section className={styles.ComparisonScroll} aria-label="Spot earnings table" tabIndex={0}>
                <table>
                    <thead>
                        <tr>
                            <th scope="col">Grind spot</th>
                            <th scope="col">Net / hour</th>
                            <th scope="col">Sessions</th>
                            <th scope="col">Time tracked</th>
                            <th scope="col">Recorded net</th>
                        </tr>
                    </thead>
                    <tbody>
                        {spots.map((spot) => {
                            const rate = netPerHour(spot);
                            return (
                                <tr key={spot.grindSpotId} data-selected={selectedSpotId === spot.grindSpotId}>
                                    <th scope="row">
                                        <button
                                            type="button"
                                            className="button subtle"
                                            aria-pressed={selectedSpotId === spot.grindSpotId}
                                            disabled={disabled}
                                            onClick={() => onSelect(spot.grindSpotId)}
                                        >
                                            {grindSpotName(spot.grindSpotId)}
                                        </button>
                                    </th>
                                    <td>
                                        <span className={styles.Rate} style={silverStyle(rate)}>
                                            {rate !== null && rate > 0 && bestRate !== null && bestRate > 0 && (
                                                <i
                                                    aria-hidden="true"
                                                    style={{ width: `${(rate / bestRate) * 100}%` }}
                                                />
                                            )}
                                            {rate === null ? "—" : `${formatSilver(rate, true)}/h`}
                                        </span>
                                    </td>
                                    <td>
                                        {spot.sessionCount}
                                        {spot.zeroDurationCount > 0 && (
                                            <small>{spot.sessionCount - spot.zeroDurationCount} timed</small>
                                        )}
                                    </td>
                                    <td>{formatDuration(spot.elapsedMs)}</td>
                                    <td style={silverStyle(spot.net)}>{formatSilver(spot.net, true)}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </section>
        </details>
    );
}
