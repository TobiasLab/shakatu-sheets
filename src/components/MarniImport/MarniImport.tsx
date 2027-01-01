import { useEffect, useRef, useState } from "react";
import { getGrindSpotDrops, grindSpotName, grindSpots } from "../../data/grindSpots";
import { createEntry } from "../../domain/session";
import type { LiveSessionController } from "../../hooks/useLiveSession";
import { type MarniRecognition, recognizeMarniScreenshot } from "../../recognition/marni";
import { Feedback } from "../Feedback/Feedback";
import { FormField } from "../FormField/FormField";
import styles from "./MarniImport.module.css";
import { parseDurationInput, reviewMarniItem } from "./review";

function formatDurationInput(elapsedMs: number | null): string {
    if (elapsedMs === null) return "";
    const seconds = Math.round(elapsedMs / 1_000);
    return [Math.floor(seconds / 3_600), Math.floor((seconds % 3_600) / 60), seconds % 60]
        .map((part) => String(part).padStart(2, "0"))
        .join(":");
}

export function MarniImport({
    controller,
    onPendingChange,
}: {
    controller: LiveSessionController;
    onPendingChange: (pending: boolean) => void;
}) {
    const { session, dispatch, databaseLoaded, market, spotEditable, dropPrice } = controller;
    const input = useRef<HTMLInputElement>(null);
    const [draft, setDraft] = useState<MarniRecognition | null>(null);
    const [duration, setDuration] = useState("");
    const [status, setStatus] = useState("");
    const [progress, setProgress] = useState(0);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    const processing = status !== "";
    const pending = processing || !!draft || !!message || !!error;
    useEffect(() => onPendingChange(pending), [pending, onPendingChange]);
    const canImport = databaseLoaded && spotEditable;
    const drops = getGrindSpotDrops(draft?.grindSpotId ?? session.grindSpotId);
    const elapsedMs = parseDurationInput(duration);
    const rows = draft?.items.map((item) => reviewMarniItem(item, drops, dropPrice)) ?? [];
    const included = rows.filter((row) => row.action === "include");
    const blocked = rows.filter((row) => row.action === "block");
    const skipped = rows.length - included.length - blocked.length;
    const warnings = included.filter((row) => row.status !== "Ready").length;
    const readingPrices = market.marketPrices === null;
    const ready =
        canImport && !processing && !readingPrices && elapsedMs !== null && included.length > 0 && !blocked.length;
    const problems = draft && error ? [error] : [];
    if (draft && !readingPrices && blocked.length) {
        const missing = new Set<string>();
        const manual = new Set<string>();
        for (const row of blocked) {
            (row.status === "No price" ? missing : manual).add(row.item.suggestedDropName);
        }
        if (missing.size) {
            const action =
                draft.grindSpotId === session.grindSpotId
                    ? "Fetch prices in Settings → Market."
                    : `Switch the session to ${grindSpotName(draft.grindSpotId)} and fetch its prices.`;
            problems.push(`No saved price for ${[...missing].join(", ")}. ${action}`);
        }
        if (manual.size) {
            problems.push(`Set ${[...manual].join(", ")} to Ignore item and add manually with a price.`);
        }
    }

    async function chooseScreenshot(file: File | undefined) {
        if (!file || !canImport || processing) return;
        setStatus("Reading screenshot…");
        setMessage("");
        setError("");
        setProgress(0);
        try {
            const result = await recognizeMarniScreenshot(file, session.grindSpotId, (message, value) => {
                setStatus(message);
                setProgress(value);
            });
            setDraft(result);
            setDuration(formatDurationInput(result.elapsedMs));
        } catch (recognitionError) {
            setError(String(recognitionError));
        } finally {
            setStatus("");
            setProgress(0);
            if (input.current) input.current.value = "";
        }
    }

    function updateItem(slot: number, field: "suggestedDropName" | "quantity", value: string) {
        setDraft((current) =>
            current
                ? {
                      ...current,
                      items: current.items.map((item) =>
                          item.slot === slot
                              ? {
                                    ...item,
                                    [field]: value,
                                    ...(field === "quantity" ? { quantityConfidence: 100 } : { matchScore: 0 }),
                                }
                              : item,
                      ),
                  }
                : current,
        );
    }

    function changeGrindSpot(grindSpotId: string) {
        const next = getGrindSpotDrops(grindSpotId);
        setDraft((current) =>
            current
                ? {
                      ...current,
                      grindSpotId,
                      items: current.items.map((item) =>
                          next.some((drop) => drop.name === item.suggestedDropName)
                              ? item
                              : { ...item, suggestedDropName: "", matchScore: null },
                      ),
                  }
                : current,
        );
    }

    function applyImport() {
        if (!draft || !ready || elapsedMs === null) return;
        const entries = included.map(({ drop, quantity, price }) => ({
            ...createEntry(drop.name, quantity, price, drop.valuation),
            source: "recognition" as const,
        }));
        dispatch({ type: "import-recognition", grindSpotId: draft.grindSpotId, elapsedMs, entries });
        setMessage(`Imported ${entries.length} ${entries.length === 1 ? "entry" : "entries"} into the session.`);
        setDraft(null);
        setDuration("");
        setError("");
        input.current?.closest("dialog")?.querySelector("button")?.focus();
    }

    return (
        <section className={styles.ImportPanel} aria-labelledby="marni-import-heading">
            <div className={styles.ImportIntro}>
                <div>
                    <h2 id="marni-import-heading">{draft ? "Review Marni loot" : "Import Marni loot"}</h2>
                    {!draft && !message && (
                        <span>Use a cropped loot tracker screenshot at 80%, 100%, or 120% UI scale.</span>
                    )}
                </div>
                <label className={`button ${styles.FileButton}`} hidden={!canImport}>
                    {processing ? "Reading screenshot..." : "Choose screenshot"}
                    <input
                        ref={input}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={!canImport || processing}
                        onChange={(event) => chooseScreenshot(event.target.files?.[0])}
                    />
                </label>
            </div>
            {!canImport && !message && (
                <p className={styles.Note}>Start with an empty session to import a screenshot.</p>
            )}
            {processing && (
                <div className={styles.Progress} aria-live="polite">
                    <progress aria-label="Screenshot recognition" max="1" value={progress} />
                    <span>{status}</span>
                </div>
            )}
            {error && !draft && <Feedback tone="error">{error}</Feedback>}
            {message && <Feedback tone="success">{message}</Feedback>}
            {draft && (
                <div className={styles.Draft}>
                    <div className={styles.DraftMeta}>
                        <FormField label="Grind spot">
                            <select
                                disabled={processing}
                                value={draft.grindSpotId}
                                onChange={(event) => changeGrindSpot(event.target.value)}
                            >
                                {grindSpots.map((spot) => (
                                    <option key={spot.id} value={spot.id}>
                                        {spot.name}
                                    </option>
                                ))}
                            </select>
                        </FormField>
                        <FormField label="Duration (HH:MM:SS)">
                            <input
                                disabled={processing}
                                value={duration}
                                placeholder="01:00:00"
                                inputMode="numeric"
                                aria-invalid={duration !== "" && elapsedMs === null}
                                onChange={(event) => setDuration(event.target.value)}
                            />
                        </FormField>
                    </div>
                    {problems.length > 0 && (
                        // biome-ignore lint/a11y/noNoninteractiveTabindex: Long lists of missing prices need keyboard scrolling.
                        <p className={styles.Problems} role="alert" tabIndex={0}>
                            {problems.join(" ")}
                        </p>
                    )}
                    <div className={styles.Items}>
                        <div className={styles.ItemsHeader} aria-hidden="true">
                            <span>Slot</span>
                            <span>Item</span>
                            <span>Quantity</span>
                            <span>Status</span>
                        </div>
                        {rows.map(({ item, status, action }) => {
                            const ignored = status === "Ignored";
                            const invalidQuantity = action === "skip" && !ignored;
                            const label = action === "block" && readingPrices ? "Reading prices…" : status;
                            const statusId = `marni-status-${item.slot}`;
                            return (
                                <div
                                    className={styles.Item}
                                    key={item.slot}
                                    data-needs-review={action !== "skip" && status !== "Ready"}
                                >
                                    <img src={item.thumbnail} alt={`Screenshot loot slot ${item.slot + 1}`} />
                                    <FormField label={`Item in slot ${item.slot + 1}`} className={styles.RowField}>
                                        <select
                                            disabled={processing}
                                            value={item.suggestedDropName}
                                            aria-describedby={statusId}
                                            onChange={(event) =>
                                                updateItem(item.slot, "suggestedDropName", event.target.value)
                                            }
                                        >
                                            <option value="">Ignore item</option>
                                            {drops.map((drop) => (
                                                <option key={drop.name} value={drop.name}>
                                                    {drop.name}
                                                </option>
                                            ))}
                                        </select>
                                    </FormField>
                                    <FormField label={`Quantity in slot ${item.slot + 1}`} className={styles.RowField}>
                                        <input
                                            type="number"
                                            min="1"
                                            step="1"
                                            disabled={processing}
                                            value={item.quantity}
                                            aria-invalid={invalidQuantity}
                                            aria-describedby={statusId}
                                            onChange={(event) => updateItem(item.slot, "quantity", event.target.value)}
                                        />
                                    </FormField>
                                    <span
                                        id={statusId}
                                        className={
                                            action === "skip"
                                                ? styles.Skip
                                                : status === "Ready"
                                                  ? styles.Ready
                                                  : styles.Check
                                        }
                                    >
                                        {label}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                    <div className={styles.Actions}>
                        <div aria-live="polite">
                            {warnings > 0 && (
                                <>
                                    <strong>{warnings} to check</strong> among{" "}
                                </>
                            )}
                            {included.length} included · {skipped} skipped
                            {readingPrices
                                ? " · Reading prices…"
                                : blocked.length > 0 && <strong> · {blocked.length} blocked</strong>}
                            {elapsedMs === null && <strong> · Enter a positive duration</strong>}
                        </div>
                        <button
                            className="button subtle"
                            type="button"
                            disabled={processing}
                            onClick={() => {
                                setDraft(null);
                                setError("");
                                if (canImport) input.current?.focus();
                                else input.current?.closest("dialog")?.querySelector("button")?.focus();
                            }}
                        >
                            Cancel
                        </button>
                        <button className="button primary-button" type="button" disabled={!ready} onClick={applyImport}>
                            Import {included.length} {included.length === 1 ? "item" : "items"}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
