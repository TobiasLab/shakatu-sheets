import { useMemo, useRef, useState } from "react";
import { OverlayPanel } from "../../components/SessionOverlay/OverlayPanel";
import {
    hasOverlayContent,
    layoutWidths,
    type OverlayLayouts,
    type OverlayOptions,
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
    const chooser = useRef<HTMLButtonElement>(null);
    function toggleChooser() {
        setChoosing(!choosing);
        requestAnimationFrame(() => chooser.current?.focus());
    }
    const sample = useMemo(() => sampleSession(session.grindSpotId), [session.grindSpotId]);
    const showSample = session.status === "idle" && !session.entries.length && !session.elapsedMs;
    const items = new Set([
        ...session.entries.filter((entry) => entry.valuation !== "expense").map((entry) => entry.name),
        ...getGrindSpotDrops(session.grindSpotId).map((drop) => drop.name),
        ...generalItems.map((item) => item.name),
        ...options.hiddenItems,
    ]);
    function update(next: OverlayOptions) {
        if (hasOverlayContent(next)) void setting.update({ ...setting.value, [active]: next });
    }
    return (
        <div className={styles.Editor}>
            <div className={styles.Heading}>
                <h3>Session overlay</h3>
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
                            {layout === "pace" ? "Pace" : layout === "strip" ? "Strip" : "Drops"}
                        </button>
                    ))}
                </fieldset>
            </div>
            <div className={styles.Body}>
                <fieldset
                    disabled={!setting.loaded}
                    className={styles.Choices}
                    onKeyDown={(event) => {
                        if (choosing && event.key === "Escape") toggleChooser();
                    }}
                >
                    <legend className="sr-only">Overlay content</legend>
                    {choosing ? (
                        <>
                            <div className={styles.Heading}>
                                <b>Visible drops</b>
                                <button type="button" className="button subtle" ref={chooser} onClick={toggleChooser}>
                                    Done
                                </button>
                            </div>
                            <div className={styles.Items}>
                                {[...items].map((name) => {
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
                                {items.size - options.hiddenItems.length} of {items.size} selected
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
                            </div>
                        </>
                    )}
                </fieldset>
                <div className={styles.Stage}>
                    <span>{showSample ? "Sample preview" : "Live preview"}</span>
                    <div className={styles.Center}>
                        <div
                            className={`${overlay.Overlay} ${overlay.Fitting}`}
                            data-layout={active}
                            inert
                            style={{ width: layoutWidths[active], maxWidth: "100%", opacity: opacity / 100 }}
                        >
                            <OverlayPanel
                                layout={active}
                                layerShell={layerShell}
                                options={options}
                                session={showSample ? sample : session}
                                pendingReviews={showSample ? 3 : pendingReviews}
                                visible={!showSample}
                            />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
