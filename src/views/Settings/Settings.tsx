import { useEffect, useRef, useState } from "react";
import type { Theme } from "../../api/preferences";
import { ConsumablePresetSettings } from "../../components/ConsumablePresets/ConsumablePresetSettings";
import { Feedback } from "../../components/Feedback/Feedback";
import { FormField } from "../../components/FormField/FormField";
import { GrindSpotPicker } from "../../components/GrindSpotPicker/GrindSpotPicker";
import type { SpotPreferences } from "../../components/GrindSpotPicker/preferences";
import type { OverlayLayouts } from "../../components/SessionOverlay/overlayLayouts";
import type { ItemLists } from "../../domain/itemLists";
import type { SessionState } from "../../domain/session";
import { formatTimestamp } from "../../format";
import type { LiveSessionController } from "../../hooks/useLiveSession";
import type { PersistedSetting } from "../../hooks/usePersistedSetting";
import type { useSelfImprovement } from "../../hooks/useSelfImprovement";
import { isLootFont, type LootFont } from "../../recognition/lootFont";
import { GarmothConnectionSettings } from "./GarmothConnectionSettings";
import { ItemListSettings } from "./ItemListSettings";
import { OverlaySettings } from "./OverlaySettings";
import { SelfImprovementSettings } from "./SelfImprovementSettings";
import styles from "./Settings.module.css";

export type SettingsTarget = "self-improvement" | "market" | "integrations";

const sections = [
    ["market", "Market"],
    ["appearance", "Appearance"],
    ["session-overlay", "Session overlay"],
    ["capture-preferences", "Capture"],
    ["items", "Items"],
    ["self-improvement", "Self-improvement"],
    ["integrations", "Integrations"],
    ["consumables", "Consumable presets"],
];

function goToSection(id: string) {
    const section = document.getElementById(id);
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    const heading = section.querySelector<HTMLHeadingElement>("h2, h3");
    (heading ?? section).focus({ preventScroll: true });
}

function SettingsNavigation({ target }: { target: SettingsTarget | null }) {
    const [current, setCurrent] = useState("market");
    const navigation = useRef<HTMLElement>(null);
    useEffect(() => {
        if (target) goToSection(target);
    }, [target]);
    useEffect(() => {
        const workspace = navigation.current?.closest("main");
        if (!workspace) return;
        const destinations = sections.map(([id]) => document.getElementById(id));
        function update() {
            if (!workspace) return;
            const top =
                workspace.getBoundingClientRect().top +
                Number.parseFloat(getComputedStyle(workspace).scrollPaddingTop) +
                2;
            let active = "market";
            for (const section of destinations) {
                if (section && section.getBoundingClientRect().top <= top) active = section.id;
            }
            if (workspace.scrollTop + workspace.clientHeight >= workspace.scrollHeight - 1) {
                // Both final links can land at the scroll limit on a tall display.
                const focused = destinations.find((section) => section?.contains(document.activeElement));
                active = focused && focused.getBoundingClientRect().top >= top - 3 ? focused.id : "consumables";
            }
            setCurrent(active);
        }
        const observer = new ResizeObserver(update);
        observer.observe(workspace);
        for (const section of destinations) if (section) observer.observe(section);
        workspace.addEventListener("scroll", update);
        update();
        return () => {
            observer.disconnect();
            workspace.removeEventListener("scroll", update);
        };
    }, []);

    useEffect(() => {
        const index = navigation.current;
        if (!index) return;
        const reveal = () => {
            const link = index.querySelector<HTMLElement>("[aria-current]");
            if (!link || index.scrollWidth <= index.clientWidth) return;
            if (link.offsetLeft < index.scrollLeft) index.scrollLeft = link.offsetLeft;
            else if (link.offsetLeft + link.offsetWidth > index.scrollLeft + index.clientWidth)
                index.scrollLeft = link.offsetLeft + link.offsetWidth - index.clientWidth;
        };
        const observer = new ResizeObserver(reveal);
        observer.observe(index);
        reveal();
        return () => observer.disconnect();
    }, [current]);

    return (
        <nav ref={navigation} className={styles.SectionNavigation} aria-label="Settings sections">
            {sections.map(([id, label]) => (
                <a
                    key={id}
                    href={`#${id}`}
                    aria-current={current === id ? "location" : undefined}
                    onClick={(event) => {
                        event.preventDefault();
                        setCurrent(id);
                        goToSection(id);
                    }}
                >
                    {label}
                </a>
            ))}
        </nav>
    );
}

// After a failed load, Retry reloads instead of saving the unconfirmed default over the stored value.
function SettingError({ setting }: { setting: Pick<PersistedSetting<unknown>, "error" | "failedTo" | "retry"> }) {
    if (!setting.error) return null;
    return (
        <div role="alert" className={styles.Error}>
            {setting.error}
            <button type="button" className="button" onClick={setting.retry}>
                {setting.failedTo === "load" ? "Retry loading" : "Retry save"}
            </button>
        </div>
    );
}

export function SettingsView({
    marketController,
    theme,
    spotPreferences,
    itemLists,
    onOpenCapture,
    overlayLayouts,
    layerShell,
    pendingReviews,
    overlayOpacity,
    lootFont,
    debugRoiSamples,
    selfImprovement,
    target,
}: {
    marketController: Pick<
        LiveSessionController,
        | "session"
        | "spot"
        | "market"
        | "drops"
        | "databaseLoaded"
        | "editingDisabled"
        | "changeRegion"
        | "spotEditable"
        | "changeGrindSpot"
    >;
    theme: PersistedSetting<Theme>;
    spotPreferences: PersistedSetting<SpotPreferences>;
    itemLists: PersistedSetting<ItemLists>;
    onOpenCapture: () => void;
    layerShell: boolean;
    overlayLayouts: PersistedSetting<OverlayLayouts>;
    pendingReviews: number;
    overlayOpacity: PersistedSetting<number> | null;
    lootFont: PersistedSetting<LootFont>;
    /** Development builds only. */
    debugRoiSamples: PersistedSetting<boolean> | null;
    selfImprovement: ReturnType<typeof useSelfImprovement>;
    target: SettingsTarget | null;
}) {
    const {
        session,
        spot,
        market,
        drops,
        databaseLoaded,
        editingDisabled,
        changeRegion,
        spotEditable,
        changeGrindSpot,
    } = marketController;
    const region = session.region.toUpperCase();
    const priced = new Set(market.currentMarketPrices.map((price) => price.itemId));
    const marketDrops = drops.filter((drop) => drop.marketItemId !== undefined);
    const missing = marketDrops.filter((drop) => drop.marketItemId !== undefined && !priced.has(drop.marketItemId));
    const manual = drops.filter((drop) => drop.marketItemId === undefined && drop.unitPrice === null);
    return (
        <>
            <header className="topbar">
                <div>
                    <h1>Settings</h1>
                </div>
            </header>

            <div className={styles.Layout}>
                <SettingsNavigation target={target} />
                <div className={styles.Content}>
                    <div className={styles.Preferences}>
                        <section id="market" className="panel" aria-labelledby="market-title">
                            <div className="panel-heading">
                                <h2 id="market-title" tabIndex={-1}>
                                    Market
                                </h2>
                            </div>
                            <div className={styles.SettingsForm}>
                                <FormField label="Region">
                                    <select
                                        aria-label="Region"
                                        value={session.region}
                                        disabled={editingDisabled || market.fetchingPrices}
                                        onChange={(event) => changeRegion(event.target.value as SessionState["region"])}
                                        aria-describedby={session.status === "finished" ? "region-locked" : undefined}
                                    >
                                        <option value="eu">EU</option>
                                        <option value="na">NA</option>
                                    </select>
                                </FormField>
                                {session.status === "finished" && (
                                    <p id="region-locked">Start a new session to change region.</p>
                                )}
                                <div className={styles.MarketHeading}>
                                    <h3>Market prices for {spot.name}</h3>
                                    <GrindSpotPicker
                                        compact
                                        locked={!spotEditable}
                                        spot={spot}
                                        region={session.region}
                                        disabled={!spotEditable || !databaseLoaded || market.fetchingPrices}
                                        onSelect={changeGrindSpot}
                                        spotPreferences={spotPreferences}
                                    />
                                </div>
                                <div className={styles.MarketDetails} aria-live="polite">
                                    <div>
                                        {market.marketPrices === null ? (
                                            <strong>Reading saved {region} prices…</strong>
                                        ) : (
                                            <>
                                                {priced.size ? (
                                                    <>
                                                        <strong data-fallback={market.usingFallbackPrices}>
                                                            {market.usingFallbackPrices
                                                                ? `Using ${market.marketPriceRegion?.toUpperCase()} prices for this ${region} session`
                                                                : `Using saved ${region} prices`}
                                                        </strong>
                                                        <span>
                                                            Arsha · {formatTimestamp(market.lastPriceFetch)} ·{" "}
                                                            {marketDrops.length - missing.length} of{" "}
                                                            {marketDrops.length} items priced
                                                        </span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <strong>
                                                            {market.marketError
                                                                ? "Prices unavailable"
                                                                : `No saved ${region} prices for this spot`}
                                                        </strong>
                                                        <span>Fetch from Arsha or enter unit prices manually.</span>
                                                    </>
                                                )}
                                                {missing.length > 0 && (priced.size > 0 || !market.marketError) && (
                                                    <details>
                                                        <summary>
                                                            {missing.length} {missing.length === 1 ? "item" : "items"}{" "}
                                                            without saved prices
                                                        </summary>
                                                        <p>{missing.map((drop) => drop.name).join(", ")}</p>
                                                    </details>
                                                )}
                                                {manual.length > 0 && (
                                                    <details>
                                                        <summary>
                                                            {manual.length}{" "}
                                                            {manual.length === 1 ? "item needs" : "items need"} a manual
                                                            price
                                                        </summary>
                                                        <p>
                                                            Unavailable from Arsha ·{" "}
                                                            {manual.map((drop) => drop.name).join(", ")}
                                                        </p>
                                                    </details>
                                                )}
                                            </>
                                        )}
                                        {market.marketError && <Feedback tone="error">{market.marketError}</Feedback>}
                                    </div>
                                    <button
                                        className="button"
                                        type="button"
                                        disabled={
                                            !databaseLoaded ||
                                            market.fetchingPrices ||
                                            market.marketPrices === null ||
                                            !marketDrops.length
                                        }
                                        onClick={market.fetchMarketPrices}
                                    >
                                        {market.fetchingPrices
                                            ? "Fetching..."
                                            : market.marketPriceRegion !== session.region || !priced.size
                                              ? `Fetch ${region} prices`
                                              : "Refresh prices"}
                                    </button>
                                </div>
                            </div>
                        </section>

                        <section id="appearance" className="panel" aria-labelledby="appearance-title">
                            <div className="panel-heading">
                                <div>
                                    <h2 id="appearance-title" tabIndex={-1}>
                                        Appearance
                                    </h2>
                                </div>
                            </div>
                            <div className={styles.SettingsForm}>
                                <fieldset className={styles.ThemePicker}>
                                    <legend>Theme</legend>
                                    {(
                                        [
                                            { id: "dark", label: "Dark" },
                                            { id: "light", label: "Light" },
                                        ] as const
                                    ).map(({ id, label }) => (
                                        <label key={id} className={`${styles.ThemeOption} ${styles[id] ?? ""}`}>
                                            <input
                                                type="radio"
                                                name="theme"
                                                value={id}
                                                checked={theme.value === id}
                                                onChange={() => theme.update(id)}
                                            />
                                            <span className={styles.ThemePreview} aria-hidden="true">
                                                <i />
                                                <span>
                                                    <b />
                                                    <b />
                                                    <b />
                                                </span>
                                            </span>
                                            <span>{label}</span>
                                        </label>
                                    ))}
                                </fieldset>
                                <SettingError setting={theme} />
                                {overlayOpacity && (
                                    <>
                                        <label htmlFor="overlay-opacity">Overlay opacity</label>
                                        <div className={styles.OpacitySlider}>
                                            <input
                                                id="overlay-opacity"
                                                type="range"
                                                min="25"
                                                max="100"
                                                step="5"
                                                value={overlayOpacity.value}
                                                disabled={!overlayOpacity.loaded}
                                                onChange={(event) => overlayOpacity.update(event.target.valueAsNumber)}
                                            />
                                            <output htmlFor="overlay-opacity">{overlayOpacity.value}%</output>
                                        </div>
                                        {overlayOpacity.saving && <p role="status">Saving opacity…</p>}
                                        <SettingError setting={overlayOpacity} />
                                    </>
                                )}
                            </div>
                            <OverlaySettings
                                setting={overlayLayouts}
                                layerShell={layerShell}
                                session={session}
                                generalItems={itemLists.value.generalItems}
                                pendingReviews={pendingReviews}
                                opacity={overlayOpacity?.value ?? 100}
                            />
                            <SettingError setting={overlayLayouts} />
                        </section>
                        <section id="capture-preferences" className="panel" aria-labelledby="capture-preferences-title">
                            <div className="panel-heading">
                                <div>
                                    <h2 id="capture-preferences-title" tabIndex={-1}>
                                        Capture
                                    </h2>
                                </div>
                            </div>
                            <div className={styles.SettingsForm}>
                                <FormField label="In-game font">
                                    <select
                                        id="loot-font"
                                        value={lootFont.value}
                                        disabled={!lootFont.loaded && !lootFont.error}
                                        aria-describedby="loot-font-description"
                                        onChange={(event) => {
                                            if (isLootFont(event.target.value))
                                                void lootFont.update(event.target.value);
                                        }}
                                    >
                                        <option value="korean">Korean Font</option>
                                        <option value="strong-sword">Strong Sword</option>
                                    </select>
                                </FormField>
                                <p id="loot-font-description">
                                    Changes apply the next time you start capture.
                                    {lootFont.saving && " Saving…"}
                                </p>
                                <SettingError setting={lootFont} />
                                {session.status === "finished" ? (
                                    <p>Start a new session to choose a capture source.</p>
                                ) : (
                                    <button type="button" className="button" onClick={onOpenCapture}>
                                        Go to capture setup
                                    </button>
                                )}
                                <details className={styles.Diagnostics}>
                                    <summary>Privacy & capture details</summary>
                                    <p>
                                        Capture pixels stay in memory and are never uploaded. Self-improvement, when
                                        enabled, stores small item-name and quantity crops from your Needs attention
                                        corrections on this device. Examples stay until deleted or replaced by newer
                                        examples. Automatic placement scans only the highlighted search area. Confirmed
                                        loot crops are processed by the bundled local OCR worker and recognized results
                                        are added automatically. Otherwise only final coordinates, rare-area
                                        confirmation, source dimensions, and BDO UI scale are stored.
                                    </p>
                                </details>
                                {debugRoiSamples && (
                                    <div className={styles.DeveloperOptions}>
                                        <p className="eyebrow">Developer</p>
                                        <label className={styles.Option}>
                                            <span>
                                                <strong>Record ROI samples while the session timer runs</strong>
                                                <small>
                                                    Saves the normal and rare loot crops to{" "}
                                                    <code>dev-samples/live-loot/</code> in this repository, one folder
                                                    for each stretch of running timer. Roughly 10 GB per hour. Never
                                                    uploaded.
                                                </small>
                                            </span>
                                            <input
                                                id="debug-roi-samples"
                                                type="checkbox"
                                                role="switch"
                                                checked={debugRoiSamples.value}
                                                aria-checked={debugRoiSamples.value}
                                                disabled={!debugRoiSamples.loaded}
                                                onChange={(event) => debugRoiSamples.update(event.target.checked)}
                                            />
                                        </label>
                                        <SettingError setting={debugRoiSamples} />
                                    </div>
                                )}
                            </div>
                        </section>
                        <section id="items" className="panel" aria-labelledby="items-title">
                            <div className="panel-heading">
                                <h2 id="items-title" tabIndex={-1}>
                                    Items
                                </h2>
                            </div>
                            <div className={styles.SettingsForm}>
                                <ItemListSettings itemLists={itemLists} />
                                <SettingError setting={itemLists} />
                            </div>
                        </section>
                        <SelfImprovementSettings learning={selfImprovement} />
                    </div>
                    <h2 id="integrations" tabIndex={-1} className={styles.SectionTitle}>
                        Integrations <span>Optional</span>
                    </h2>
                    <div className={styles.SettingsGrid}>
                        <GarmothConnectionSettings />
                        <section
                            id="consumables"
                            className={`panel ${styles.ConsumablesSection}`}
                            aria-labelledby="consumables-settings-title"
                        >
                            <div className="panel-heading">
                                <h2 id="consumables-settings-title" tabIndex={-1}>
                                    Consumable presets
                                </h2>
                            </div>
                            <ConsumablePresetSettings initialRegion={session.region} disabled={!databaseLoaded} />
                        </section>
                    </div>
                </div>
            </div>
        </>
    );
}
