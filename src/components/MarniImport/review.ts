import type { DropTemplate } from "../../data/grindSpots";
import type { RecognizedMarniItem } from "../../recognition/marni";

export function parseDurationInput(value: string): number | null {
    const match = value.match(/^(\d+):([0-5]\d):([0-5]\d)$/);
    if (!match) return null;
    const elapsedMs = (Number(match[1]) * 3_600 + Number(match[2]) * 60 + Number(match[3])) * 1_000;
    return Number.isSafeInteger(elapsedMs) && elapsedMs > 0 ? elapsedMs : null;
}

export function reviewMarniItem(
    item: RecognizedMarniItem,
    drops: readonly DropTemplate[],
    priceFor: (drop: DropTemplate) => { price: number | null },
) {
    if (!item.suggestedDropName) return { item, status: "Ignored", action: "skip" } as const;
    const quantity = Number(item.quantity);
    if (!Number.isSafeInteger(quantity) || quantity <= 0)
        return { item, status: item.quantity.trim() ? "Invalid quantity" : "No quantity", action: "skip" } as const;
    const drop = drops.find((candidate) => candidate.name === item.suggestedDropName);
    if (!drop) return { item, status: "Unknown item", action: "block" } as const;
    const { price } = priceFor(drop);
    if (price === null || !Number.isSafeInteger(price) || price < 0)
        return { item, status: drop.marketItemId === undefined ? "Manual only" : "No price", action: "block" } as const;
    const checkItem = item.matchScore === null || item.matchScore > 0.25;
    const checkQuantity = item.quantityConfidence < 70;
    let status = "Ready";
    if (checkItem && checkQuantity) status = "Check both";
    else if (checkItem) status = "Check item";
    else if (checkQuantity) status = "Check quantity";
    return { item, status, action: "include", drop, quantity, price } as const;
}
