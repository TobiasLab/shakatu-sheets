import { memo, type ReactNode, useMemo } from "react";
import { getDropIcon, getGrindSpot } from "../../data/grindSpots";
import { calculateEntryTotals, calculateQuantityPerHour } from "../../domain/session";
import { formatDuration, formatSilver, silverStyle } from "../../format";
import { useElapsedTime } from "../../hooks/useElapsedTime";
import { Icon } from "../Icon/Icon";
import { OverlayTimerButton } from "./OverlayTimerButton";
import { aggregateDrops, formatOverlaySilver, type OverlaySnapshot } from "./overlaySnapshot";
import styles from "./SessionOverlay.module.css";

const quantityFormatter = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
const badgeFormatter = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });
const rateFormatter = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function hourly(quantity: number, elapsedMs: number) {
    const rate = calculateQuantityPerHour(quantity, elapsedMs);
    return rate === null ? "—" : rateFormatter.format(rate < 10 ? rate : Math.round(rate));
}

type PanelProps = Pick<OverlaySnapshot, "session" | "layout" | "options" | "pendingReviews"> & {
    visible: boolean;
    layerShell: boolean;
    controls?: { drag: ReactNode; buttons: ReactNode; timerEnabled: boolean };
};

export function OverlayPanel({ session, layout, options, pendingReviews, visible, layerShell, controls }: PanelProps) {
    const { entries, grindSpotId } = session;
    const spot = getGrindSpot(grindSpotId);
    const elapsedMs = useElapsedTime(session, visible);
    const net = useMemo(() => calculateEntryTotals(entries).net, [entries]);
    const drops = useMemo(() => aggregateDrops(entries), [entries]);
    const trash = drops.find((drop) => drop.name === spot.trash.name)?.quantity ?? 0;
    const visibleDrops = useMemo(
        () => drops.filter((drop) => !options.hiddenItems.includes(drop.name)),
        [drops, options.hiddenItems],
    );
    const strip = layout === "strip";
    const timer = options.timer && (
        <div className={styles.Clock} data-status={session.status}>
            <span>{session.status === "paused" ? "Paused" : strip ? "Time" : "Session time"}</span>
            <time title="Session time">
                <span className="sr-only">Session time: </span>
                {formatDuration(elapsedMs)}
            </time>
            {controls ? (
                <OverlayTimerButton key={session.id} session={session} enabled={controls.timerEnabled} />
            ) : (
                session.status !== "finished" && (
                    <span className={styles.TimerButton}>
                        <Icon name={session.status === "running" ? "pause" : "play"} size={16} />
                    </span>
                )
            )}
        </div>
    );
    const secondary = (
        <>
            {options.net && <OverlaySilver label="Session net" value={net} />}
            {options.trash && (
                <div className={styles.Trash}>
                    <span>Trash / hour</span>
                    <b>{hourly(trash, elapsedMs)}</b>
                </div>
            )}
        </>
    );
    const metrics = (options.timer || options.rate || options.net || options.trash) && (
        <section className={styles.Metrics} aria-label="Session earnings">
            {options.rate && (
                <OverlaySilver label="Silver / hour" value={calculateQuantityPerHour(net, elapsedMs)} primary />
            )}
            {layout === "pace" ? (
                <>
                    {timer}
                    {(options.net || options.trash) && <div className={styles.Secondary}>{secondary}</div>}
                </>
            ) : (
                <>
                    {secondary}
                    {timer}
                </>
            )}
        </section>
    );
    const attention = pendingReviews === 1 ? "1 drop needs attention" : `${pendingReviews} drops need attention`;
    return (
        <>
            {strip && options.spot && <div className={styles.Spot}>{spot.name}</div>}
            <header className={styles.Header}>
                {controls?.drag ?? (
                    <span className={styles.DragHandle}>
                        <Icon name="grip" size={16} /> {options.spot && !strip && spot.name}
                    </span>
                )}
                {strip && metrics}
                {options.reviews && pendingReviews > 0 && (
                    <span className={styles.Pending} title={attention}>
                        <span className="sr-only">{attention}</span>
                        <span aria-hidden="true">
                            <Icon name="warning" size={13} />
                            {pendingReviews}
                        </span>
                    </span>
                )}
                {controls?.buttons ?? (
                    <>
                        {layerShell && (
                            <span className={styles.DisplayButton}>
                                <Icon name="monitor" size={15} />
                            </span>
                        )}
                        <span className={styles.Close}>
                            <Icon name="close" size={16} />
                        </span>
                    </>
                )}
            </header>
            {!strip && metrics}
            {options.loot !== "off" && (
                <OverlayDrops
                    drops={visibleDrops}
                    grindSpotId={grindSpotId}
                    elapsedMs={options.loot === "rows" ? elapsedMs : null}
                    filtered={drops.length > 0}
                />
            )}
        </>
    );
}

function OverlaySilver({ value, label, primary = false }: { value: number | null; label: string; primary?: boolean }) {
    const fullAmount = value === null ? "—" : formatSilver(value);
    const title = primary ? "Net silver per hour" : "Session net silver";
    return (
        <div className={primary ? styles.Rate : styles.Net}>
            <span>{label}</span>
            <strong style={silverStyle(value)} title={`${title}: ${fullAmount}`}>
                <span className="sr-only">
                    {title}: {fullAmount}
                </span>
                <span aria-hidden="true">{value === null ? "—" : formatOverlaySilver(value)}</span>
            </strong>
        </div>
    );
}

const OverlayDrops = memo(function OverlayDrops({
    drops,
    grindSpotId,
    elapsedMs,
    filtered,
}: {
    drops: ReturnType<typeof aggregateDrops>;
    grindSpotId: string;
    elapsedMs: number | null;
    filtered: boolean;
}) {
    const rows = elapsedMs !== null;
    const items = useMemo(
        () =>
            drops.map(({ name, quantity }) => ({
                name,
                quantity,
                icon: getDropIcon(grindSpotId, name),
                formatted: quantityFormatter.format(quantity),
            })),
        [drops, grindSpotId],
    );
    return (
        <>
            {rows && drops.length > 0 && (
                <div className={styles.Legend} aria-hidden="true">
                    <span>Item</span>
                    <span>Qty</span>
                    <span>Per hour</span>
                </div>
            )}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: The loot list scrolls independently and needs keyboard access. */}
            <ul className={rows ? styles.Rows : styles.Drops} aria-label="Dropped items" tabIndex={0}>
                {items.map(({ name, quantity, icon, formatted }) => {
                    const rate = rows ? hourly(quantity, elapsedMs) : null;
                    const label = `${name}: ${formatted}${rate === null ? "" : `, ${rate} per hour`}`;
                    return (
                        <li key={name} title={label} aria-label={label}>
                            {icon ? (
                                <img src={icon} alt="" />
                            ) : (
                                <span className={styles.Fallback} aria-hidden="true">
                                    {name.slice(0, 2)}
                                </span>
                            )}
                            {rows && <span className={styles.Item}>{name}</span>}
                            <span className={styles.Quantity}>
                                {!rows && quantity >= 100_000 ? badgeFormatter.format(quantity) : formatted}
                            </span>
                            {rows && <span className={styles.Hourly}>{rate}</span>}
                        </li>
                    );
                })}
            </ul>
            {drops.length === 0 && <p className={styles.Empty}>{filtered ? "All drops hidden" : "No drops yet"}</p>}
        </>
    );
});
