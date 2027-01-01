import { useEffect, useId, useRef, useState } from "react";
import { type FinishedSessionRecord, type GarmothUploadResult, uploadGarmothSession } from "../../api/tauri";
import { ConsumablePresetSelection } from "../../components/ConsumablePresets/ConsumablePresetSelection";
import { DialogHeader } from "../../components/Dialog/DialogHeader";
import { Feedback } from "../../components/Feedback/Feedback";
import { LootLedger } from "../../components/LootLedger/LootLedger";
import { grindSpots } from "../../data/grindSpots";
import { consumableCost } from "../../domain/consumablePreset";
import { calculateTotals, type SessionEntry } from "../../domain/session";
import { formatDuration, formatSilver, formatTimestamp, silverStyle } from "../../format";
import { buildGarmothUpload, type GarmothUploadPreview, parseGarmothOptions } from "../../garmoth";
import dialogStyles from "../LiveSession/LiveSession.module.css";
import { GarmothBuffPicker } from "./GarmothBuffPicker";
import styles from "./GarmothUploadDialog.module.css";

function OmittedItems({ names, entries }: { names: string[]; entries: SessionEntry[] }) {
    if (!names.length) return <span>No items omitted</span>;
    const quantities = new Map(names.map((name) => [name, 0]));
    for (const entry of entries) {
        const count = quantities.get(entry.name);
        if (count !== undefined && entry.valuation !== "expense") {
            quantities.set(entry.name, count + entry.quantity);
        }
    }
    if (names.length === 1) {
        return (
            <div className={styles.Omission}>
                <div>
                    <strong>1 item omitted from drop list</strong>
                    <span title={names[0]}>{names[0]}</span> × {formatSilver(quantities.get(names[0]) ?? 0)}
                </div>
                Value included in uploaded totals
            </div>
        );
    }
    return (
        <details className={styles.Omissions}>
            <summary>
                <strong>{names.length} items omitted from drop list</strong> · Value included in uploaded totals
            </summary>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Long lists of omitted items scroll independently. */}
            <ul aria-label="Omitted items" tabIndex={0}>
                {[...quantities].map(([name, quantity]) => (
                    <li key={name}>
                        {name} × {formatSilver(quantity)}
                    </li>
                ))}
            </ul>
        </details>
    );
}

export function GarmothUploadDialog({
    record,
    characterName,
    initialBuffIds,
    onBuffsSubmitted,
    onClose,
    onBusy,
    onResult,
}: {
    record: FinishedSessionRecord;
    characterName: string;
    initialBuffIds: number[];
    onBuffsSubmitted: (buffIds: number[]) => void;
    onClose: () => void;
    onBusy: (busy: boolean) => void;
    onResult: (result: GarmothUploadResult) => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const presetHeadingId = useId();
    const reviewId = useId();
    const sending = useRef(false);
    const [snapshot, setSnapshot] = useState(record.session);
    const [consumables, setConsumables] = useState<SessionEntry[] | null>(null);
    const [pendingReplacement, setPendingReplacement] = useState(false);
    const [selectedPresetId, setSelectedPresetId] = useState("");
    const [global, setGlobal] = useState(false);
    const [usedAgris, setUsedAgris] = useState(false);
    const [agrisAmount, setAgrisAmount] = useState("");
    const [buffIds, setBuffIds] = useState(initialBuffIds);
    const [busy, setBusy] = useState(false);
    const [blocked, setBlocked] = useState(record.garmothUploadStatus === "unknown");
    const [error, setError] = useState("");
    const [repeat] = useState(record.garmothUploadStatus === "success");
    const savedConsumables = snapshot.entries.filter((entry) => entry.garmothConsumableId !== undefined);
    const canSelect = !repeat || !savedConsumables.length;
    const draft = consumables
        ? {
              ...snapshot,
              entries: [...snapshot.entries.filter((entry) => entry.garmothConsumableId === undefined), ...consumables],
          }
        : snapshot;
    const totals = calculateTotals(draft.entries, draft.elapsedMs);
    const rate = draft.elapsedMs > 0 ? totals.netPerHour : null;
    let preview: GarmothUploadPreview | undefined;
    let previewError = "";
    try {
        preview = buildGarmothUpload(draft);
    } catch (reason) {
        previewError = String(reason instanceof Error ? reason.message : reason);
    }
    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        return () => element?.close();
    }, []);

    async function upload() {
        if (sending.current || pendingReplacement || blocked || !preview || previewError) return;
        setError("");
        try {
            const options = parseGarmothOptions(global, usedAgris, agrisAmount);
            if (repeat && !window.confirm("Upload this session again? This creates another session on Garmoth."))
                return;
            sending.current = true;
            setBusy(true);
            onBusy(true);
            onBuffsSubmitted(buffIds);
            const result = await uploadGarmothSession({
                ...preview.input,
                ...options,
                buffs: buffIds,
                repeatUpload: repeat,
                expectedSession: snapshot,
                consumableEntries: consumables ?? undefined,
            });
            if (result.savedSession) {
                setSnapshot(result.savedSession);
                setConsumables(null);
            }
            onResult(result);
            if (result.status === "success") onClose();
            else {
                setBlocked(result.status === "unknown");
                setError(result.message);
            }
        } catch (reason) {
            setError(String(reason instanceof Error ? reason.message : reason));
        } finally {
            sending.current = false;
            setBusy(false);
            onBusy(false);
        }
    }

    const spot = grindSpots.find((candidate) => candidate.id === draft.grindSpotId);
    return (
        <dialog
            ref={dialog}
            className={`${dialogStyles.ToolDialog} ${styles.Dialog}`}
            aria-labelledby={titleId}
            onCancel={(event) => {
                event.preventDefault();
                if (!sending.current) onClose();
            }}
        >
            <DialogHeader
                titleId={titleId}
                title="Upload to Garmoth"
                closeLabel="Close Garmoth upload"
                onClose={onClose}
                disabled={busy}
            />
            <div className={styles.Body}>
                <div className={styles.Summary}>
                    <div className={styles.Location}>
                        {spot?.trash.icon && <img src={spot.trash.icon} alt="" width={40} height={40} />}
                        <div>
                            <h3>{spot?.name ?? draft.grindSpotId}</h3>
                            <div className={styles.Context}>{formatTimestamp(record.finishedAt)}</div>
                        </div>
                    </div>
                    <section className={styles.Metrics} aria-label="Session summary">
                        <div className={dialogStyles.Metric}>
                            <span>Net silver / hour</span>
                            <strong style={silverStyle(rate)}>{rate === null ? "—" : formatSilver(rate, true)}</strong>
                        </div>
                        <div className={dialogStyles.Metric}>
                            <span>Session net</span>
                            <strong style={silverStyle(totals.net)}>{formatSilver(totals.net, true)}</strong>
                            <small>
                                Expenses{" "}
                                <span style={silverStyle(-totals.expenses)}>{formatSilver(-totals.expenses)}</span>
                            </small>
                        </div>
                        <div className={dialogStyles.Metric}>
                            <span>Session time</span>
                            <strong>{formatDuration(draft.elapsedMs)}</strong>
                        </div>
                    </section>
                </div>
                {canSelect && (
                    <section className={styles.Presets} aria-labelledby={presetHeadingId}>
                        <div className="panel-heading">
                            <h2 id={presetHeadingId}>Consumable preset</h2>
                            <div className={dialogStyles.EntryTools}>
                                {preview && (
                                    <span className={styles.PresetStatus}>
                                        {preview.consumableCount === 0
                                            ? "No preset applied"
                                            : `${preview.consumableCount} ${preview.consumableCount === 1 ? "consumable" : "consumables"} in this session`}
                                    </span>
                                )}
                                {consumables && (
                                    <button
                                        className="button subtle"
                                        type="button"
                                        disabled={busy || blocked}
                                        onClick={() => {
                                            setConsumables(null);
                                            setSelectedPresetId("");
                                            setPendingReplacement(false);
                                        }}
                                    >
                                        Undo preset selection
                                    </button>
                                )}
                            </div>
                        </div>
                        <ConsumablePresetSelection
                            session={draft}
                            disabled={busy || blocked}
                            selectedId={selectedPresetId}
                            onPendingChange={setPendingReplacement}
                            onApply={(entries, presetId) => {
                                setConsumables(entries);
                                setSelectedPresetId(presetId);
                            }}
                        />
                    </section>
                )}
                <GarmothBuffPicker selected={buffIds} disabled={busy || blocked} onChange={setBuffIds} />
                <details className={styles.Ledger}>
                    <summary>
                        <h2>Loot ledger</h2>
                        <small>
                            {draft.entries.length} {draft.entries.length === 1 ? "entry" : "entries"}
                        </small>
                    </summary>
                    <LootLedger
                        title={null}
                        session={draft}
                        visible
                        editingDisabled
                        onRemove={() => {}}
                        onUpdate={() => {}}
                    />
                </details>
            </div>
            {(error || previewError) && (
                <div className={styles.Error}>
                    <Feedback tone="error">{previewError || error}</Feedback>
                </div>
            )}
            <div id={reviewId} className={styles.Review}>
                <div className={styles.Destination}>
                    {preview && <OmittedItems names={preview.omittedEntries} entries={draft.entries} />}
                    <span>
                        <span title={characterName}>{characterName}</span> · {draft.region.toUpperCase()}
                    </span>
                </div>
                <div className={styles.LocalCosts} aria-live="polite">
                    {pendingReplacement && <strong>Apply or cancel the preset change before uploading.</strong>}
                    {savedConsumables.length > 0 && (
                        <span>
                            Consumables saved locally <b>{formatSilver(-consumableCost(savedConsumables), true)}</b>
                        </span>
                    )}
                    {consumables && (
                        <span>
                            Consumables <b>{formatSilver(-consumableCost(consumables), true)}</b> will be saved locally
                            before sending
                        </span>
                    )}
                </div>
            </div>
            <footer className={styles.Actions}>
                <fieldset className={styles.Options} disabled={busy || blocked}>
                    <legend className="sr-only">Upload options</legend>
                    <label className={styles.Checkbox}>
                        <input type="checkbox" checked={global} onChange={(event) => setGlobal(event.target.checked)} />
                        Contribute to global data
                    </label>
                    <div className={styles.Agris}>
                        <label className={styles.Checkbox}>
                            <input
                                type="checkbox"
                                checked={usedAgris}
                                onChange={(event) => setUsedAgris(event.target.checked)}
                            />
                            Used Agris
                        </label>
                        {usedAgris && (
                            <input
                                aria-label="Agris amount"
                                type="text"
                                inputMode="numeric"
                                placeholder="Unknown"
                                value={agrisAmount}
                                onChange={(event) => setAgrisAmount(event.target.value)}
                            />
                        )}
                    </div>
                </fieldset>
                <button
                    type="button"
                    className="button primary-button"
                    aria-describedby={reviewId}
                    disabled={busy || pendingReplacement || blocked || !!previewError}
                    onClick={() => void upload()}
                >
                    {busy ? "Uploading…" : repeat ? "Upload again" : "Upload to Garmoth"}
                </button>
            </footer>
        </dialog>
    );
}
