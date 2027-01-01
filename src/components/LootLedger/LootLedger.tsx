import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { getDropIcon } from "../../data/grindSpots";
import { parseUnitPrice } from "../../domain/itemLists";
import {
    calculateQuantityPerHour,
    entryContribution,
    type SessionEntry,
    type SessionState,
} from "../../domain/session";
import { formatSilver } from "../../format";
import { useElapsedTime } from "../../hooks/useElapsedTime";
import { EmptyState, Feedback } from "../Feedback/Feedback";
import { Icon } from "../Icon/Icon";
import styles from "./LootLedger.module.css";

// Both decimals always show: the rates change every second, and a fixed width keeps the column's decimals aligned.
const quantityRateFormatter = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantityFormatter = new Intl.NumberFormat("en");

type UpdateEntry = (id: string, quantityChange: number, unitPrice: number) => void;

function LedgerNumber({
    entry,
    field,
    disabled,
    onUpdate,
}: {
    entry: SessionEntry;
    field: "quantity" | "unitPrice";
    disabled: boolean;
    onUpdate: UpdateEntry;
}) {
    const [draft, setDraft] = useState<{ value: string; original: number } | null>(null);
    const [focused, setFocused] = useState(false);
    const [error, setError] = useState("");
    const errorId = useId();
    const formatted = quantityFormatter.format(entry[field]);
    const label = field === "quantity" ? "Quantity" : "Unit price";

    function commitEdit() {
        setFocused(false);
        if (draft === null) return;
        const number = parseUnitPrice(draft.value);
        if (number === null || (field === "quantity" && number === 0)) {
            setError(`Edit not saved. Use a whole number of ${field === "quantity" ? 1 : 0} or more.`);
            return;
        }
        const quantityChange = field === "quantity" ? number - draft.original : 0;
        const quantity = entry.quantity + quantityChange;
        if (!Number.isSafeInteger(quantity)) {
            setError("Edit not saved. The combined quantity is too large.");
            return;
        }
        const unitPrice = field === "unitPrice" ? number : entry.unitPrice;
        if (entry.garmothConsumableId !== undefined && !Number.isSafeInteger(quantity * unitPrice)) {
            setError("Edit not saved. The consumable cost is too large.");
            return;
        }
        setDraft(null);
        setError("");
        if (number !== draft.original) onUpdate(entry.id, quantityChange, unitPrice);
    }

    return (
        <td>
            <input
                type="text"
                inputMode="numeric"
                value={disabled ? formatted : (draft?.value ?? (focused ? String(entry[field]) : formatted))}
                title={formatted}
                disabled={disabled}
                aria-label={`${label} for ${entry.name}`}
                aria-invalid={!disabled && !!error}
                aria-describedby={!disabled && error ? errorId : undefined}
                onFocus={(event) => {
                    setFocused(true);
                    event.currentTarget.value = draft?.value ?? String(entry[field]);
                    event.currentTarget.select();
                }}
                onChange={(event) => {
                    setDraft({ value: event.target.value, original: draft?.original ?? entry[field] });
                    setError("");
                }}
                onBlur={commitEdit}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") {
                        event.preventDefault();
                        setDraft(null);
                        setError("");
                    }
                }}
            />
            {!disabled && !error && draft && field === "quantity" && entry.quantity > draft.original && (
                <small role="status">
                    +{quantityFormatter.format(entry.quantity - draft.original)} added while editing
                </small>
            )}
            {!disabled && error && (
                <small id={errorId} className={styles.EditError} role="alert">
                    {error}
                </small>
            )}
        </td>
    );
}

function LedgerEntryRow({
    entry,
    elapsedMs,
    grindSpotId,
    editingDisabled,
    confirming,
    onConfirm,
    onRemove,
    onUpdate,
}: {
    entry: SessionEntry;
    elapsedMs: number;
    grindSpotId: string;
    editingDisabled: boolean;
    confirming: SessionEntry | null;
    onConfirm: (entry: SessionEntry | null) => void;
    onRemove: (entry: SessionEntry) => void;
    onUpdate: UpdateEntry;
}) {
    const icon = getDropIcon(grindSpotId, entry.name);
    const quantityPerHour = calculateQuantityPerHour(entry.quantity, elapsedMs);
    const formattedQuantityRate = quantityPerHour === null ? "—" : quantityRateFormatter.format(quantityPerHour);
    const contribution = entryContribution(entry);
    const gross = entry.quantity * entry.unitPrice;
    const removeButton = useRef<HTMLButtonElement>(null);
    const keepButton = useRef<HTMLButtonElement>(null);
    const promptId = useId();
    const changed = confirming !== null && confirming !== entry;

    useLayoutEffect(() => {
        if (confirming) keepButton.current?.focus();
    }, [confirming, entry]);

    function keepItem() {
        onConfirm(null);
        removeButton.current?.focus();
    }

    return (
        <>
            <tr className={styles.LedgerRow}>
                <td>
                    <div className={styles.ItemCell}>
                        {icon ? (
                            <span className={styles.ItemIcon}>
                                <img src={icon} alt="" />
                            </span>
                        ) : (
                            <span className={`item-swatch ${entry.valuation}`}>
                                {entry.valuation === "expense" ? "−" : "+"}
                            </span>
                        )}
                        <strong className={styles.ItemName} title={entry.name}>
                            {entry.name}
                        </strong>
                    </div>
                </td>
                <LedgerNumber field="quantity" entry={entry} disabled={editingDisabled} onUpdate={onUpdate} />
                <td className={styles.QuantityRate} title={formattedQuantityRate}>
                    {formattedQuantityRate}
                </td>
                <LedgerNumber field="unitPrice" entry={entry} disabled={editingDisabled} onUpdate={onUpdate} />
                <td className={`${styles.EntryValue} ${entry.valuation === "expense" ? "negative" : ""}`}>
                    <span title={formatSilver(contribution)}>{formatSilver(contribution, true)}</span>
                    {entry.valuation === "market" && (
                        <small title={formatSilver(gross)}>{formatSilver(gross, true)} gross</small>
                    )}
                </td>
                <td>
                    {!editingDisabled && (
                        <button
                            ref={removeButton}
                            className={styles.RemoveButton}
                            type="button"
                            aria-label={`Remove ${entry.name}`}
                            aria-expanded={!!confirming}
                            onClick={() => onConfirm(confirming ? null : entry)}
                        >
                            <Icon name="trash" size={15} />
                        </button>
                    )}
                </td>
            </tr>
            {confirming && !editingDisabled && (
                <tr>
                    <td className={styles.ConfirmCell} colSpan={6}>
                        <div className={styles.Confirm}>
                            <div id={promptId} aria-live="polite">
                                {changed && <strong>Entry changed. </strong>}
                                <strong>
                                    Remove {entry.name} × {quantityFormatter.format(entry.quantity)}?
                                </strong>{" "}
                                {contribution === 0
                                    ? "Net stays the same"
                                    : `Net ${contribution < 0 ? "rises" : "falls"} by ${formatSilver(Math.abs(contribution), true)}`}
                            </div>
                            <button
                                type="button"
                                ref={keepButton}
                                className="button"
                                aria-describedby={promptId}
                                onClick={keepItem}
                                onKeyDown={(event) => {
                                    if (event.key === "Escape") keepItem();
                                }}
                            >
                                Keep item
                            </button>
                            <button
                                type="button"
                                className={`button subtle ${styles.ConfirmRemove}`}
                                aria-describedby={promptId}
                                onKeyDown={(event) => {
                                    if (event.key === "Escape") keepItem();
                                }}
                                onClick={() => (changed ? onConfirm(entry) : onRemove(entry))}
                            >
                                {changed ? "Review change" : "Remove"}
                            </button>
                        </div>
                    </td>
                </tr>
            )}
        </>
    );
}

function DropTile({
    name,
    icon,
    quantity,
    value,
    rate,
}: {
    name: string;
    icon: string | undefined;
    quantity: number;
    value: number;
    rate: number | null;
}) {
    const formattedRate = rate === null ? "—" : `${quantityRateFormatter.format(rate)}/h`;
    return (
        <li className={styles.Tile}>
            {icon ? (
                <img src={icon} alt="" />
            ) : (
                <span className={`item-swatch ${styles.TileFallback}`} aria-hidden="true">
                    {name.slice(0, 2)}
                </span>
            )}
            <div className={styles.TileFigures}>
                <strong className={styles.TileQuantity} title={quantityFormatter.format(quantity)}>
                    {quantityFormatter.format(quantity)}
                </strong>
                <span className={styles.TileValue} title={`${formatSilver(value)} after tax`}>
                    {formatSilver(value, true)}
                </span>
            </div>
            <span className={styles.TileName} title={name}>
                {name}
            </span>
            <span className={styles.TileRate} title={formattedRate}>
                {formattedRate}
            </span>
        </li>
    );
}

function DropInventory({
    entries,
    grindSpotId,
    elapsedMs,
}: {
    entries: SessionEntry[];
    grindSpotId: string;
    elapsedMs: number;
}) {
    const drops = new Map<string, { quantity: number; value: number }>();
    let expenseCount = 0;
    let expenseTotal = 0;
    for (const entry of entries) {
        const value = entryContribution(entry);
        if (entry.valuation === "expense") {
            expenseCount += 1;
            expenseTotal += value;
            continue;
        }
        const drop = drops.get(entry.name) ?? { quantity: 0, value: 0 };
        drops.set(entry.name, { quantity: drop.quantity + entry.quantity, value: drop.value + value });
    }
    return (
        <>
            <ul className={styles.Inventory} aria-label="Dropped items">
                {Array.from(drops, ([name, { quantity, value }]) => (
                    <DropTile
                        key={name}
                        name={name}
                        icon={getDropIcon(grindSpotId, name)}
                        quantity={quantity}
                        value={value}
                        rate={calculateQuantityPerHour(quantity, elapsedMs)}
                    />
                ))}
            </ul>
            {drops.size === 0 && <p className={styles.InventoryNote}>No loot yet.</p>}
            {expenseCount > 0 && (
                <p className={styles.InventoryNote}>
                    {expenseCount === 1 ? "1 expense" : `${expenseCount} expenses`} ·{" "}
                    <span className="negative">{formatSilver(expenseTotal, true)}</span>
                </p>
            )}
        </>
    );
}

export function LootLedger({
    title = "Loot ledger",
    mode = "ledger",
    switcher,
    tools,
    loading = false,
    session,
    visible,
    editingDisabled,
    onRemove,
    onUpdate,
}: {
    /** null when the surrounding disclosure already names the ledger. */
    title?: string | null;
    mode?: "inventory" | "ledger";
    switcher?: ReactNode;
    tools?: ReactNode;
    loading?: boolean;
    session: SessionState;
    visible: boolean;
    editingDisabled: boolean;
    onRemove: (entry: SessionEntry) => void;
    onUpdate: UpdateEntry;
}) {
    const { entries, grindSpotId } = session;
    const elapsedMs = useElapsedTime(session, visible);
    const headingId = useId();
    const heading = useRef<HTMLDivElement>(null);
    const body = useRef<HTMLTableSectionElement>(null);
    const search = useRef<HTMLInputElement>(null);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [removal, setRemoval] = useState<{ entry: SessionEntry; index: number } | null>(null);
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const visibleEntries = entries
        .filter(
            (entry) =>
                entry.name.toLocaleLowerCase().includes(normalizedQuery) &&
                (filter === "all" ||
                    (filter === "expense" ? entry.valuation === "expense" : entry.valuation !== "expense")),
        )
        .reverse();
    const pending = removal?.entry;
    const pendingVisible = pending && visibleEntries.some((entry) => entry.id === pending.id);
    useLayoutEffect(() => {
        if (!removal) return;
        if (pendingVisible && mode === "ledger" && visible && !editingDisabled) return;
        setRemoval(null);
        if (!visible || mode !== "ledger" || editingDisabled || entries.some((entry) => entry.id === removal.entry.id))
            return;
        const next = body.current?.rows.item(removal.index)?.querySelector("input");
        const activeView = heading.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
        (next ?? search.current ?? activeView)?.focus();
    }, [entries, removal, pendingVisible, mode, visible, editingDisabled]);
    return (
        <section
            className={`panel ${styles.LedgerPanel}`}
            aria-label={title === null ? "Loot ledger" : undefined}
            aria-labelledby={title === null ? undefined : headingId}
            aria-busy={loading}
        >
            {title !== null && (
                <div className={`panel-heading ${styles.Heading}`}>
                    <div ref={heading} className={styles.Title}>
                        <h2 id={headingId}>{title}</h2>
                        {switcher}
                        {mode === "inventory" && <span>After tax</span>}
                    </div>
                    {tools}
                </div>
            )}
            {loading ? (
                <Feedback>Reading session entries…</Feedback>
            ) : entries.length === 0 ? (
                <EmptyState title={editingDisabled ? "No recorded entries" : "No loot yet"}>
                    {editingDisabled
                        ? "This session has no recorded loot or expenses."
                        : "Set up capture or add your first item."}
                </EmptyState>
            ) : mode === "inventory" ? (
                <DropInventory entries={entries} grindSpotId={grindSpotId} elapsedMs={elapsedMs} />
            ) : (
                <>
                    <div className={styles.LedgerToolbar}>
                        <label className={styles.Search}>
                            <span className="sr-only">Search ledger</span>
                            <input
                                ref={search}
                                type="search"
                                placeholder="Search recorded items…"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </label>
                        <label>
                            <span className="sr-only">Filter ledger</span>
                            <select
                                id={`ledger-filter-${headingId}`}
                                value={filter}
                                onChange={(event) => setFilter(event.target.value)}
                            >
                                <option value="all">All entries</option>
                                <option value="loot">Loot only</option>
                                <option value="expense">Expenses only</option>
                            </select>
                        </label>
                    </div>
                    {visibleEntries.length === 0 ? (
                        <div className={styles.NoResults}>
                            <strong>No matching entries</strong>
                            <button
                                className="button subtle"
                                type="button"
                                onClick={() => {
                                    setQuery("");
                                    setFilter("all");
                                    search.current?.focus();
                                }}
                            >
                                Clear filters
                            </button>
                        </div>
                    ) : (
                        // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable table needs keyboard scrolling in read-only sessions.
                        <section className={styles.LedgerList} tabIndex={0} aria-label="Recorded loot and expenses">
                            <table>
                                <caption className="sr-only">
                                    {editingDisabled
                                        ? "Recorded loot and expenses, read only."
                                        : "Session entries. Quantity and unit price can be edited; Enter saves, Escape cancels."}
                                </caption>
                                <thead>
                                    <tr>
                                        <th scope="col">Item</th>
                                        <th scope="col">Quantity</th>
                                        <th scope="col">Quantity/h</th>
                                        <th scope="col">Unit price</th>
                                        <th scope="col">After tax</th>
                                        <th scope="col">
                                            {!editingDisabled && <span className="sr-only">Remove</span>}
                                        </th>
                                    </tr>
                                </thead>
                                <tbody ref={body}>
                                    {visibleEntries.map((entry, index) => (
                                        <LedgerEntryRow
                                            key={entry.id}
                                            entry={entry}
                                            elapsedMs={elapsedMs}
                                            grindSpotId={grindSpotId}
                                            editingDisabled={editingDisabled}
                                            confirming={pending?.id === entry.id ? pending : null}
                                            onConfirm={(row) => setRemoval(row ? { entry: row, index } : null)}
                                            onRemove={onRemove}
                                            onUpdate={onUpdate}
                                        />
                                    ))}
                                </tbody>
                            </table>
                        </section>
                    )}
                    <div className={styles.LedgerNote}>
                        <span>
                            {visibleEntries.length} of {entries.length} entries
                        </span>
                        <span>
                            {editingDisabled
                                ? "Finished session · read only"
                                : "Edit in place · Enter to save · Esc to cancel"}
                        </span>
                    </div>
                </>
            )}
        </section>
    );
}
