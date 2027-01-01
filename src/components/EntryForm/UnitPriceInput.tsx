import { useState } from "react";
import { parseUnitPrice } from "../../domain/itemLists";
import { formatSilver } from "../../format";

export function UnitPriceInput({
    value,
    disabled,
    onChange,
    label,
    describedBy,
}: {
    value: string;
    disabled: boolean;
    onChange: (value: string) => void;
    label?: string;
    describedBy?: string;
}) {
    const [editing, setEditing] = useState(false);
    const price = parseUnitPrice(value);
    return (
        <input
            type="text"
            inputMode="numeric"
            required
            aria-label={label}
            aria-describedby={describedBy}
            aria-invalid={value !== "" && price === null}
            disabled={disabled}
            placeholder="Required"
            value={editing || price === null ? value : formatSilver(price)}
            onFocus={(event) => {
                setEditing(true);
                event.currentTarget.value = value;
                event.currentTarget.select();
            }}
            onBlur={() => setEditing(false)}
            onChange={(event) => onChange(event.target.value.replace(/,/g, ""))}
        />
    );
}
