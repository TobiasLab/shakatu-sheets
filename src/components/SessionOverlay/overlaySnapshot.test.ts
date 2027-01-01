import { describe, expect, it } from "vitest";
import { createEntry } from "../../domain/session";
import { formatSilver } from "../../format";
import { aggregateDrops } from "./overlaySnapshot";

describe("overlay drops", () => {
    it("combines quantities across prices and sources while excluding expenses", () => {
        const entries = [
            createEntry("Black Stone", 2, 100, "market"),
            { ...createEntry("Black Stone", 3, 200, "market"), source: "recognition" as const },
            createEntry("Trash loot", 15000, 10, "vendor"),
            createEntry("Black Stone", 1, 100, "expense"),
        ];
        expect(aggregateDrops(entries)).toEqual([
            { name: "Black Stone", quantity: 5 },
            { name: "Trash loot", quantity: 15000 },
        ]);
        expect(entries[0].quantity).toBe(2);
    });
});

describe("overlay silver formatting", () => {
    it.each([
        [300_990_000, "300.99M"],
        [-300_990_000, "−300.99M"],
        [999_999, "1M"],
        [-999_999, "−1M"],
        [1_000_000, "1M"],
        [1_239_000_000, "1.24B"],
        [1_375_538_970, "1.38B"],
        [-1_375_538_970, "−1.38B"],
        [(1_375_538_970 * 3_600_000) / 5_413_000, "914.82M"],
        [9_007_199_254_740_991, "9007.2T"],
        [123, "123"],
        [0, "0"],
        [-0.001, "0"],
    ])("rounds %s like the desk", (value, compact) => {
        expect(formatSilver(value, true)).toBe(compact);
    });
});
