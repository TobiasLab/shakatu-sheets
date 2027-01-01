import { type FormEvent, useId, useRef, useState } from "react";
import type { DropTemplate } from "../../data/grindSpots";
import { parseUnitPrice } from "../../domain/itemLists";
import { saleMultiplier, type Valuation } from "../../domain/session";
import { formatSilver } from "../../format";
import type { LiveSessionController } from "../../hooks/useLiveSession";
import { Feedback } from "../Feedback/Feedback";
import { FormField } from "../FormField/FormField";
import { SelectionButton } from "../SelectionButton/SelectionButton";
import styles from "./EntryForm.module.css";
import { UnitPriceInput } from "./UnitPriceInput";

type EntryFormProps = Pick<
    LiveSessionController,
    "spot" | "session" | "market" | "drops" | "editingDisabled" | "addEntry" | "dropPrice"
>;

export function EntryForm({ spot, session, market, drops, editingDisabled, addEntry, dropPrice }: EntryFormProps) {
    const [selectedName, setSelectedName] = useState(spot.trash.name);
    const [quantity, setQuantity] = useState("1");
    const [manualPrice, setManualPrice] = useState<string | null>(null);
    const [customName, setCustomName] = useState("");
    const [valuation, setValuation] = useState<Valuation>(spot.trash.valuation);
    const [query, setQuery] = useState("");
    const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const nameInput = useRef<HTMLInputElement>(null);
    const quantityInput = useRef<HTMLInputElement>(null);
    const priceSourceId = useId();
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const visibleDrops = drops.filter((drop) => drop.name.toLocaleLowerCase().includes(normalizedQuery));
    const expenseMode = valuation === "expense";
    const submitLabel = expenseMode ? "Add expense" : "Add to ledger";
    const selectedDrop = drops.find((drop) => drop.name === selectedName) ?? spot.trash;
    const selectedVisible = visibleDrops.some((drop) => drop.name === selectedName);
    const { price, region } = dropPrice(selectedDrop);
    const unitPrice = manualPrice ?? String(price ?? "");
    const fallback = manualPrice === null && region !== null && region !== session.region;
    const parsedQuantity = Number(quantity);
    const parsedPrice = parseUnitPrice(unitPrice);
    const lineValue =
        parsedPrice !== null && Number.isSafeInteger(parsedQuantity) && parsedQuantity > 0
            ? parsedQuantity * parsedPrice * saleMultiplier(valuation)
            : null;

    function priceSource() {
        if (manualPrice !== null) return "Manual price";
        if (region)
            return fallback
                ? `${region.toUpperCase()} fallback · ${session.region.toUpperCase()} session`
                : `${region.toUpperCase()} market`;
        if (price !== null) return "Vendor price";
        if (selectedDrop.marketItemId === undefined) return "Manual price required";
        if (market.marketPrices === null) return "Reading prices…";
        return market.marketError ? "Price unavailable" : "No saved price";
    }

    function recordExpense() {
        if (!expenseMode) {
            setValuation("expense");
            setCustomName("");
            setQuantity("1");
            setManualPrice("");
            setFeedback(null);
        }
        requestAnimationFrame(() => nameInput.current?.focus());
    }

    function chooseDrop(drop: DropTemplate) {
        setSelectedName(drop.name);
        setCustomName(drop.name);
        setValuation(drop.valuation);
        setManualPrice(null);
        setQuantity("1");
        setFeedback(null);
        requestAnimationFrame(() => {
            quantityInput.current?.focus();
            quantityInput.current?.select();
        });
    }

    function incrementQuantity(amount: number) {
        setFeedback(null);
        const currentQuantity = Number(quantity);
        const baseQuantity = Number.isSafeInteger(currentQuantity) && currentQuantity >= 0 ? currentQuantity : 0;
        setQuantity(String(baseQuantity + amount));
        quantityInput.current?.focus();
    }

    function submitEntry(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const name = customName.trim() || (expenseMode ? "" : selectedDrop.name);
        const error = addEntry(name, parsedQuantity, parsedPrice, valuation);
        setFeedback({
            text: error ?? `Added ${formatSilver(parsedQuantity)} × ${name} to the ledger.`,
            error: error !== null,
        });
        if (error) return;
        setQuantity("1");
        window.requestAnimationFrame(() => {
            quantityInput.current?.focus();
            quantityInput.current?.select();
        });
    }

    return (
        <aside className={`panel ${styles.EntryPanel}`} data-mode={expenseMode ? "expense" : "loot"}>
            <div className={styles.Toolbar}>
                <fieldset className="segmented">
                    <legend className="sr-only">Entry type</legend>
                    <button
                        type="button"
                        aria-pressed={!expenseMode}
                        disabled={editingDisabled}
                        onClick={() => {
                            if (expenseMode) chooseDrop(selectedDrop);
                            requestAnimationFrame(() => searchInput.current?.focus());
                        }}
                    >
                        Loot
                    </button>
                    <button type="button" aria-pressed={expenseMode} disabled={editingDisabled} onClick={recordExpense}>
                        Expense
                    </button>
                </fieldset>
                {!expenseMode && (
                    <span>
                        {drops.length} items from {spot.name}
                    </span>
                )}
            </div>
            <div className={styles.EntryWorkspace}>
                <section className={styles.ItemPicker} aria-label={`${spot.name} loot items`} hidden={expenseMode}>
                    <label className={styles.SearchField}>
                        <span className="sr-only">Find an item</span>
                        <input
                            ref={searchInput}
                            type="search"
                            value={query}
                            disabled={editingDisabled}
                            placeholder={`Search ${spot.name} loot…`}
                            onChange={(event) => {
                                setQuery(event.target.value);
                                setFeedback(null);
                            }}
                        />
                    </label>
                    <div className={styles.ItemList}>
                        {visibleDrops.map((drop) => {
                            const { price } = dropPrice(drop);
                            const selected = !expenseMode && selectedName === drop.name;
                            return (
                                <SelectionButton
                                    key={drop.name}
                                    disabled={editingDisabled}
                                    selected={selected}
                                    onClick={() => chooseDrop(drop)}
                                >
                                    <span className={styles.ItemIcon}>
                                        {drop.icon && <img src={drop.icon} alt="" />}
                                    </span>
                                    <strong className={styles.ItemName} title={drop.name}>
                                        {drop.name}
                                    </strong>
                                    <span className={styles.ItemKind}>
                                        {drop.valuation === "market" ? "Market" : "Vendor"}
                                    </span>
                                    <span className={styles.ItemPrice}>
                                        {price === null ? "—" : formatSilver(price, true)}
                                    </span>
                                </SelectionButton>
                            );
                        })}
                        {visibleDrops.length === 0 && (
                            <div className={styles.NoResults}>
                                <strong>No matching loot</strong>
                                <button
                                    className="button subtle"
                                    type="button"
                                    onClick={() => {
                                        setQuery("");
                                        searchInput.current?.focus();
                                    }}
                                >
                                    Clear search
                                </button>
                            </div>
                        )}
                    </div>
                </section>
                {!expenseMode && !selectedVisible ? (
                    <p className={styles.EmptySelection}>No item selected</p>
                ) : (
                    <form className={styles.Form} onSubmit={submitEntry} onChange={() => setFeedback(null)}>
                        {!expenseMode && (
                            <div className={styles.SelectedDrop}>
                                <span className={styles.SelectedIcon}>
                                    {selectedDrop.icon && <img src={selectedDrop.icon} alt="" />}
                                </span>
                                <div>
                                    <strong>{selectedDrop.name}</strong>
                                    <small>
                                        {valuation === "market" ? "Market · 84.5% after tax" : "Vendor · full value"}
                                    </small>
                                </div>
                            </div>
                        )}
                        <FormField label={expenseMode ? "Expense name" : "Entry name"}>
                            <input
                                ref={nameInput}
                                value={customName}
                                disabled={editingDisabled}
                                required={valuation === "expense"}
                                placeholder={valuation === "expense" ? "e.g. Elixir rotation" : selectedDrop.name}
                                onChange={(event) => setCustomName(event.target.value)}
                            />
                        </FormField>
                        <div className={styles.FormRow}>
                            <div className={styles.QuantityControl}>
                                <FormField label="Quantity">
                                    <input
                                        ref={quantityInput}
                                        type="number"
                                        min="1"
                                        step="1"
                                        required
                                        value={quantity}
                                        disabled={editingDisabled}
                                        onFocus={(event) => event.currentTarget.select()}
                                        onChange={(event) => setQuantity(event.target.value)}
                                    />
                                </FormField>
                                <fieldset className={styles.QuantitySteps}>
                                    <legend>Quick quantity increments</legend>
                                    {[1, 10, 100, 1_000].map((amount) => (
                                        <button
                                            key={amount}
                                            type="button"
                                            disabled={editingDisabled}
                                            aria-label={`Increase quantity by ${amount}`}
                                            onClick={() => incrementQuantity(amount)}
                                        >
                                            +{amount === 1_000 ? "1K" : amount}
                                        </button>
                                    ))}
                                </fieldset>
                            </div>
                            <div>
                                <FormField label="Unit price">
                                    <UnitPriceInput
                                        value={unitPrice}
                                        disabled={editingDisabled}
                                        describedBy={expenseMode ? undefined : priceSourceId}
                                        onChange={setManualPrice}
                                    />
                                </FormField>
                                {!expenseMode && (
                                    <small id={priceSourceId} className={styles.PriceSource} data-fallback={fallback}>
                                        {priceSource()}
                                    </small>
                                )}
                            </div>
                        </div>
                        {!expenseMode && (
                            <FormField label="Valuation">
                                <select
                                    value={valuation}
                                    disabled={editingDisabled}
                                    onChange={(event) => {
                                        const next = event.target.value as Valuation;
                                        setValuation(next);
                                        if (next === "expense") {
                                            setManualPrice(unitPrice);
                                            nameInput.current?.focus();
                                        }
                                    }}
                                >
                                    <option value="market">Market (84.5%)</option>
                                    <option value="vendor">Vendor (100%)</option>
                                    <option value="expense">Expense</option>
                                </select>
                            </FormField>
                        )}
                        <div className={styles.Submit}>
                            <span className={styles.LineValue} aria-live="polite">
                                {lineValue !== null &&
                                    (expenseMode ? (
                                        <>
                                            Net change{" "}
                                            <strong className="negative">{formatSilver(-lineValue, true)}</strong>
                                        </>
                                    ) : (
                                        <>
                                            Adds <strong>{formatSilver(lineValue, true)}</strong>
                                            {valuation === "market" ? " after tax" : ""}
                                        </>
                                    ))}
                            </span>
                            <button
                                className="button primary-button"
                                type="submit"
                                disabled={editingDisabled}
                                aria-label={submitLabel}
                                aria-keyshortcuts="Enter"
                            >
                                <span>{submitLabel}</span>
                                <kbd>Enter</kbd>
                            </button>
                        </div>
                        {feedback && <Feedback tone={feedback.error ? "error" : "success"}>{feedback.text}</Feedback>}
                    </form>
                )}
            </div>
        </aside>
    );
}
