import { memo, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getDropIcon, getGrindSpot } from "../../data/grindSpots";
import { calculateEntryTotals, calculateQuantityPerHour } from "../../domain/session";
import { formatDuration, formatSilver, silverStyle } from "../../format";
import { useElapsedTime } from "../../hooks/useElapsedTime";
import { Icon } from "../Icon/Icon";
import { OverlayTimerButton } from "./OverlayTimerButton";
import { iconGrid } from "./overlayLayouts";
import { aggregateDrops, type OverlaySnapshot } from "./overlaySnapshot";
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
    const empty = drops.length ? "All drops hidden" : "No drops yet";
    const iconStatus = options.loot === "icons" && !visibleDrops.length && (
        <span className={styles.IconStatus} role="status">
            {empty}
        </span>
    );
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
    const attention =
        pendingReviews === 1 ? "1 review entry needs attention" : `${pendingReviews} review entries need attention`;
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
                {!strip && iconStatus}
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
            {strip && iconStatus}
            {!strip && metrics}
            {options.loot !== "off" && (
                <OverlayDrops
                    drops={visibleDrops}
                    grindSpotId={grindSpotId}
                    elapsedMs={options.loot === "rows" ? elapsedMs : null}
                    preview={!controls}
                    emptyText={empty}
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
                <span aria-hidden="true">{value === null ? "—" : formatSilver(value, true)}</span>
            </strong>
        </div>
    );
}

const OverlayDrops = memo(function OverlayDrops({
    drops,
    grindSpotId,
    elapsedMs,
    preview,
    emptyText,
}: {
    drops: ReturnType<typeof aggregateDrops>;
    grindSpotId: string;
    elapsedMs: number | null;
    preview: boolean;
    emptyText: string;
}) {
    const rows = elapsedMs !== null;
    const list = useRef<HTMLUListElement>(null);
    const [overflow, setOverflow] = useState(false);
    const [emptySlots, setEmptySlots] = useState(0);
    useLayoutEffect(() => {
        const element = list.current;
        const area = element?.parentElement;
        if (!element || !area) return;
        const measure = () => {
            if (rows) {
                setOverflow(element.scrollHeight > element.clientHeight);
                return;
            }
            const width = area.getBoundingClientRect().width;
            const height = element.getBoundingClientRect().height;
            const scrollbar = element.offsetWidth - element.clientWidth;
            const { columns, empty } = iconGrid(width - 24, preview ? 0 : height, drops.length);
            element.style.setProperty("--end-space", `${12 - scrollbar}px`);
            element.style.setProperty("--columns", String(columns));
            setEmptySlots(empty);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [rows, drops.length, preview]);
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
    if (rows && !items.length) return <p className={styles.Empty}>{emptyText}</p>;
    const loot = (
        <ul
            ref={list}
            className={rows ? styles.Rows : styles.Drops}
            aria-label="Dropped items"
            data-drop-count={items.length}
            aria-hidden={!items.length}
            tabIndex={items.length ? 0 : undefined}
        >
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
            {!rows &&
                Array.from({ length: emptySlots }, (_, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: These empty positions have no item identity.
                    <li key={index} data-slot="empty" aria-hidden="true" />
                ))}
        </ul>
    );
    if (!rows) return <div className={styles.IconArea}>{loot}</div>;
    return (
        <>
            <div className={styles.Legend} aria-hidden="true">
                <span>Item{overflow && ` · ${items.length}`}</span>
                <span>Qty</span>
                <span>Per hour</span>
            </div>
            {loot}
        </>
    );
});
