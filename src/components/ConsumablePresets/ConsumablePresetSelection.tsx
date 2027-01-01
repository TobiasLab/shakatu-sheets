import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { loadConsumablePresets } from "../../api/tauri";
import { type ConsumablePreset, consumableCost, validateConsumableItems } from "../../domain/consumablePreset";
import { createEntry, type SessionEntry, type SessionState } from "../../domain/session";
import { formatSilver } from "../../format";
import { Feedback } from "../Feedback/Feedback";
import { SelectionButton } from "../SelectionButton/SelectionButton";
import styles from "./ConsumablePresets.module.css";

type SelectionProps = {
    session: SessionState;
    disabled: boolean;
    selectedId?: string;
    onPendingChange?: (pending: boolean) => void;
    onApply: (entries: SessionEntry[], presetId: string) => void | Promise<void>;
};

export function useRegionalPresets(region: SessionState["region"], active = true) {
    const [result, setResult] = useState<{
        region: SessionState["region"];
        presets: ConsumablePreset[];
        error: string;
    } | null>(null);
    const [reload, setReload] = useState(0);
    function retry() {
        setReload((value) => value + 1);
    }
    useEffect(() => {
        setResult(null);
        if (!active) return;
        let cancelled = false;
        const load = isTauri() ? loadConsumablePresets() : Promise.resolve([]);
        void load
            .then((value) => {
                if (!cancelled)
                    setResult({ region, presets: value.filter((preset) => preset.region === region), error: "" });
            })
            .catch((reason: unknown) => {
                if (!cancelled) setResult({ region, presets: [], error: `Could not load presets: ${String(reason)}` });
            });
        window.addEventListener("consumable-presets-saved", retry);
        return () => {
            cancelled = true;
            window.removeEventListener("consumable-presets-saved", retry);
        };
    }, [region, active, reload]);
    const current = result?.region === region ? result : null;
    return { presets: current?.presets ?? [], loading: !current, loadError: current?.error ?? "", retry };
}

export function ConsumablePresetSelection(props: SelectionProps) {
    const presets = useRegionalPresets(props.session.region);
    return <PresetOptions key={props.selectedId} {...props} {...presets} />;
}

export function PresetOptions({
    session,
    disabled,
    selectedId,
    onPendingChange,
    onApply,
    presets,
    loading,
    loadError,
    retry,
}: SelectionProps & ReturnType<typeof useRegionalPresets>) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [pendingId, setPendingId] = useState("");
    const chosen = useRef<HTMLButtonElement>(null);
    const applied = useRef<HTMLButtonElement>(null);
    const applying = useRef(false);
    const current = session.entries.filter((entry) => entry.garmothConsumableId !== undefined);
    const currentCost = consumableCost(current);
    const pending = presets.find((preset) => preset.id === pendingId);
    const change = pending ? currentCost - consumableCost(pending.items) : 0;
    const desk = selectedId === undefined;

    useLayoutEffect(() => {
        if (selectedId) applied.current?.focus();
    }, [selectedId]);

    function chooseReplacement(id: string) {
        setPendingId(id);
        onPendingChange?.(id !== "");
    }

    async function apply(preset: ConsumablePreset) {
        if (preset.id === selectedId || disabled || applying.current) return;
        try {
            validateConsumableItems(preset.items);
            const entries = preset.items.map((item) => ({
                ...createEntry(item.name, item.quantity, item.unitPrice, "expense"),
                garmothConsumableId: item.itemId,
            }));
            applying.current = true;
            setBusy(true);
            setError("");
            await onApply(entries, preset.id);
            chooseReplacement("");
        } catch (reason) {
            setError(String(reason instanceof Error ? reason.message : reason));
        } finally {
            applying.current = false;
            setBusy(false);
        }
    }
    return (
        <div className={`${styles.Root} ${styles.Editor}`} data-desk={desk}>
            {loading && <Feedback>Loading presets…</Feedback>}
            {!loading && !loadError && presets.length === 0 && (
                <Feedback>
                    No {session.region.toUpperCase()} presets. Add one in Settings → Integrations → Consumable presets.
                </Feedback>
            )}
            {presets.length > 0 && current.length > 0 && (
                <div className={styles.Current}>
                    <span>{session.region.toUpperCase()}</span>
                    Current preset expenses
                    <strong>{formatSilver(currentCost, true)}</strong>
                </div>
            )}
            <div className={styles.PresetList}>
                {presets.map((preset) => (
                    <SelectionButton
                        key={preset.id}
                        ref={preset.id === selectedId ? applied : undefined}
                        className={styles.PresetRow}
                        selected={(pending?.id ?? selectedId) === preset.id}
                        disabled={loading || busy || disabled}
                        onClick={(event) => {
                            setError("");
                            if (!current.length) return void apply(preset);
                            chosen.current = event.currentTarget;
                            chooseReplacement(preset.id === selectedId ? "" : preset.id);
                        }}
                    >
                        <strong title={preset.name}>{preset.name}</strong>{" "}
                        {selectedId === preset.id ? (
                            <small className={styles.Applied}>Applied</small>
                        ) : (
                            <small>
                                {preset.items.length} {preset.items.length === 1 ? "item" : "items"}
                            </small>
                        )}{" "}
                        <span className={styles.PresetCost}>{formatSilver(-consumableCost(preset.items), true)}</span>
                    </SelectionButton>
                ))}
            </div>
            {pending && (
                <div className={styles.Replacement}>
                    <div aria-live="polite">
                        <strong>
                            Replace {current.length} {current.length === 1 ? "consumable" : "consumables"} with{" "}
                            {pending.items.length}
                        </strong>
                        <span>
                            {change === 0
                                ? "Session net stays the same"
                                : `Session net ${change > 0 ? "rises" : "falls"} by ${formatSilver(Math.abs(change), true)}`}
                        </span>
                    </div>
                    <button
                        type="button"
                        className="button subtle"
                        disabled={busy || disabled}
                        onClick={() => {
                            chooseReplacement("");
                            setError("");
                            chosen.current?.focus();
                        }}
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        className={desk ? "button primary-button" : "button"}
                        disabled={busy || disabled}
                        onClick={() => void apply(pending)}
                    >
                        Apply preset
                    </button>
                </div>
            )}
            {(loadError || error) && <Feedback tone="error">{loadError || error}</Feedback>}
            {loadError && (
                <button type="button" className="button" disabled={loading || busy} onClick={retry}>
                    Retry
                </button>
            )}
        </div>
    );
}
