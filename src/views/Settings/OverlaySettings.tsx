import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { OverlayPanel } from "../../components/SessionOverlay/OverlayPanel";
import {
    hasOverlayContent,
    iconColumns,
    type OverlayLayouts,
    type OverlayOptions,
    overlayWidth,
} from "../../components/SessionOverlay/overlayLayouts";
import overlay from "../../components/SessionOverlay/SessionOverlay.module.css";
import { getDropIcon, getGrindSpotDrops } from "../../data/grindSpots";
import type { GeneralItem } from "../../domain/itemLists";
import type { SessionState } from "../../domain/session";
import type { PersistedSetting } from "../../hooks/usePersistedSetting";
import styles from "./OverlaySettings.module.css";

const switches = [
    ["spot", "Grind spot"],
    ["timer", "Timer & controls"],
    ["rate", "Silver / hour"],
    ["net", "Session net"],
    ["trash", "Trash / hour"],
    ["reviews", "Review count"],
] as const;

const layoutNames = { pace: "Pace", strip: "Strip", drops: "Drops" };

function sampleSession(grindSpotId: string): SessionState {
    const quantities = [5184, 214, 67, 41, 27, 1];
    return {
        id: "preview",
        region: "eu",
        grindSpotId,
        status: "running",
        elapsedMs: 6_072_000,
        startedAt: null,
        entries: getGrindSpotDrops(grindSpotId)
            .slice(0, 6)
            .map(({ name }, i) => ({
                id: String(i),
                name,
                quantity: quantities[i],
                unitPrice: [107900, 190000, 250000, 2400000, 1200000, 703000000][i],
                valuation: "vendor",
                saleMultiplier: 1,
                source: "manual",
                createdAt: 0,
            })),
    };
}

export function OverlaySettings({
    setting,
    layerShell,
    session,
    generalItems,
    pendingReviews,
    opacity,
}: {
    layerShell: boolean;
    setting: PersistedSetting<OverlayLayouts>;
    session: SessionState;
    generalItems: GeneralItem[];
    pendingReviews: number;
    opacity: number;
}) {
    const { active } = setting.value;
    const options = setting.value[active];
    const [choosing, setChoosing] = useState(false);
    const [search, setSearch] = useState("");
    const chooser = useRef<HTMLButtonElement>(null);
    function toggleChooser() {
        setSearch("");
        setChoosing(!choosing);
        requestAnimationFrame(() => chooser.current?.focus());
    }
    const preview = useRef<HTMLDivElement>(null);
    const [dimensions, setDimensions] = useState("");
    useLayoutEffect(() => {
        const panel = preview.current;
        if (!panel) return;
        const observer = new ResizeObserver(() => {
            const { width, height } = panel.getBoundingClientRect();
            setDimensions(`${Math.round(width)} × ${Math.ceil(height)} px`);
        });
        observer.observe(panel);
        return () => observer.disconnect();
    }, []);
    const sample = useMemo(() => sampleSession(session.grindSpotId), [session.grindSpotId]);
    const showSample = session.status === "idle" && !session.entries.length && !session.elapsedMs;
    const previewSession = showSample ? sample : session;
    const collected = new Set(
        previewSession.entries.filter((entry) => entry.valuation !== "expense").map((entry) => entry.name),
    );
    const shown = [...collected].filter((name) => !options.hiddenItems.includes(name)).length;
    const items = new Set([
        ...collected,
        ...getGrindSpotDrops(session.grindSpotId).map((drop) => drop.name),
        ...generalItems.map((item) => item.name),
        ...options.hiddenItems,
    ]);
    const query = search.trim().toLowerCase();
    const matches = [...items].filter((name) => name.toLowerCase().includes(query));
    function update(next: OverlayOptions) {
        if (hasOverlayContent(next)) void setting.update({ ...setting.value, [active]: next });
    }
    return (
        <section id="session-overlay" className={styles.Editor} aria-labelledby="session-overlay-title">
            <div className={styles.Heading}>
                <h3 id="session-overlay-title" tabIndex={-1}>
                    Session overlay
                </h3>
                <fieldset className="segmented" aria-label="Overlay layout">
                    {(["pace", "strip", "drops"] as const).map((layout) => (
                        <button
                            key={layout}
                            type="button"
                            disabled={!setting.loaded}
                            aria-pressed={active === layout}
                            onClick={() => {
                                setChoosing(false);
                                void setting.update({ ...setting.value, active: layout });
                            }}
                        >
                            {layoutNames[layout]}
                        </button>
                    ))}
                </fieldset>
            </div>
            <div className={styles.Body}>
                <fieldset
                    disabled={!setting.loaded}
                    className={styles.Choices}
                    onKeyDown={(event) => {
                        if (choosing && event.key === "Escape") {
                            event.preventDefault();
                            toggleChooser();
                        }
                    }}
                >
                    <legend className="sr-only">Overlay content</legend>
                    {choosing ? (
                        <>
                            <div className={styles.Heading}>
                                <b>{layoutNames[active]} items</b>
                                <button type="button" className="button subtle" ref={chooser} onClick={toggleChooser}>
                                    Done
                                </button>
                            </div>
                            <input
                                type="search"
                                aria-label="Find an item"
                                placeholder="Find an item…"
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                            />
                            <span className={styles.Shown}>
                                Shown{" "}
                                <b>
                                    {shown} of {collected.size} {showSample ? "sample drops" : "collected"}
                                </b>
                            </span>
                            <div className={styles.Items}>
                                {matches.length === 0 && <span role="status">No matching items</span>}
                                {matches.map((name) => {
                                    const icon = getDropIcon(session.grindSpotId, name);
                                    const hidden = options.hiddenItems.includes(name);
                                    return (
                                        <label key={name} className={styles.Toggle}>
                                            {icon && <img src={icon} alt="" loading="lazy" />}
                                            <span>{name}</span>
                                            <input
                                                type="checkbox"
                                                role="switch"
                                                aria-checked={!hidden}
                                                checked={!hidden}
                                                disabled={!hidden && options.hiddenItems.length === items.size - 1}
                                                onChange={() =>
                                                    update({
                                                        ...options,
                                                        hiddenItems: hidden
                                                            ? options.hiddenItems.filter((item) => item !== name)
                                                            : [...options.hiddenItems, name],
                                                    })
                                                }
                                            />
                                        </label>
                                    );
                                })}
                            </div>
                            <span className={styles.Count}>
                                {items.size - options.hiddenItems.length} of {items.size} selected · All spots
                            </span>
                        </>
                    ) : (
                        <>
                            {switches.map(([key, label]) => {
                                const next = { ...options, [key]: !options[key] };
                                return (
                                    <label className={styles.Toggle} key={key}>
                                        <span>{label}</span>
                                        <input
                                            type="checkbox"
                                            role="switch"
                                            aria-checked={options[key]}
                                            checked={options[key]}
                                            disabled={!hasOverlayContent(next)}
                                            onChange={() => update(next)}
                                        />
                                    </label>
                                );
                            })}
                            <div className={styles.Loot}>
                                <div className={styles.Heading}>
                                    <b>Drops</b>
                                    {options.loot !== "off" && (
                                        <button
                                            type="button"
                                            className="button subtle"
                                            ref={chooser}
                                            onClick={toggleChooser}
                                        >
                                            Choose items
                                        </button>
                                    )}
                                </div>
                                <fieldset className="segmented" aria-label="Overlay drops">
                                    {(["off", "icons", "rows"] as const).map((loot) => {
                                        const next = { ...options, loot };
                                        return (
                                            <button
                                                key={loot}
                                                type="button"
                                                aria-pressed={options.loot === loot}
                                                disabled={!hasOverlayContent(next)}
                                                onClick={() => update(next)}
                                            >
                                                {loot === "off" ? "Off" : loot === "icons" ? "Icons" : "Rows"}
                                            </button>
                                        );
                                    })}
                                </fieldset>
                                {options.loot === "icons" && (
                                    <label className={styles.Columns}>
                                        Icons per row
                                        <select
                                            value={options.iconsPerRow ?? "auto"}
                                            onChange={(event) =>
                                                update({
                                                    ...options,
                                                    iconsPerRow: iconColumns.find(
                                                        (count) => count === Number(event.target.value),
                                                    ),
                                                })
                                            }
                                        >
                                            <option value="auto">Auto</option>
                                            {iconColumns.map((count) => (
                                                <option key={count} value={count}>
                                                    {count} · {overlayWidth(active, { ...options, iconsPerRow: count })}
                                                    px
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                            </div>
                        </>
                    )}
                </fieldset>
                <div className={styles.Stage}>
                    <span>
                        {showSample ? "Sample preview" : "Live preview"}
                        {choosing ? " · Hiding items keeps their value in totals" : dimensions && ` · ${dimensions}`}
                    </span>
                    <div className={styles.Center}>
                        <div
                            ref={preview}
                            className={`${overlay.Overlay} ${overlay.Fitting}`}
                            data-layout={active}
                            inert
                            style={{ width: overlayWidth(active, options), maxWidth: "100%", opacity: opacity / 100 }}
                        >
                            <OverlayPanel
                                layout={active}
                                layerShell={layerShell}
                                options={options}
                                session={previewSession}
                                pendingReviews={showSample ? 3 : pendingReviews}
                                visible={!showSample}
                            />
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
}
