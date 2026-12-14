import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    getDropIcon,
    getGrindSpotDrops,
    getMarketItemIds,
    grindSpots,
    supplementalDrops,
} from "../src/data/grindSpots";
import { parseLootItem } from "../src/recognition/lootReadings";

describe("bundled grind spots", () => {
    it("includes current grind spots and distinct Dehkia variants", () => {
        const names = grindSpots.map((spot) => spot.name);
        expect(names).toContain("Hystria Ruins");
        expect(names).toContain("[Dehkia] Hystria Ruins");
        expect(names).toContain("Orc Camp");
        expect(names.some((name) => /\(OLD\)|\(TBD\)/.test(name))).toBe(false);
        expect(new Set(grindSpots.map((spot) => spot.id)).size).toBe(grindSpots.length);
        expect(new Set(grindSpots.map((spot) => spot.garmothId)).size).toBe(grindSpots.length);
    });

    it("ships icons and unambiguous loot mappings for every added spot", () => {
        for (const spot of grindSpots.filter((spot) => spot.id.startsWith("garmoth-"))) {
            const drops = getGrindSpotDrops(spot.id);
            expect(spot.trash.valuation).toBe("vendor");
            expect(spot.trash.unitPrice).toBeGreaterThan(0);
            expect(new Set(drops.map((drop) => drop.name)).size).toBe(drops.length);
            for (const drop of drops) {
                expect(existsSync(`public${drop.icon}`), drop.icon).toBe(true);
                if (drop.marketItemId !== undefined) expect(drop.garmothKey).toBe(`${drop.marketItemId}_0`);
            }
        }
    });

    it("drops loot the highest-tier patches removed from Aphrodon and Hermesia but keeps its icon for older sessions", () => {
        for (const spotId of ["aphrodon-temple", "hermesia-inner-castle"]) {
            const names = getGrindSpotDrops(spotId).map((drop) => drop.name);
            expect(names).toContain("Sealed Black Magic Crystal");
            for (const name of ["Corrupt Oil of Immortality", "Refined Origin of Hunger"]) {
                expect(names).not.toContain(name);
                expect(getDropIcon(spotId, name)).toBe(getDropIcon("magaia-temple", name));
            }
            expect(names.some((name) => name.includes("Primordial"))).toBe(false);
        }
        expect(getDropIcon("magaia-temple", "Corrupt Oil of Immortality")).toBe("/items/garmoth/1178.webp");
        expect(getDropIcon("aphrodon-temple", "Not a drop")).toBeUndefined();
    });

    it("makes supplemental drops recognizable and priced at every spot without duplicate entries", () => {
        for (const spot of grindSpots) {
            const drops = getGrindSpotDrops(spot.id);
            const names = drops.map((drop) => drop.name);
            for (const { name } of supplementalDrops) {
                expect(names.filter((candidate) => candidate === name)).toHaveLength(1);
                expect(parseLootItem(`${name} x 2`, names)).toBe(name);
                expect(existsSync(`public${getDropIcon(spot.id, name)}`)).toBe(true);
            }
            for (const [name, marketItemId] of [
                ["Pure Forest Breath", 50807],
                ["Sharp Black Crystal Shard", 4998],
                ["Magical Shard", 4918],
            ]) {
                expect(getMarketItemIds(spot.id).filter((id) => id === marketItemId)).toEqual([marketItemId]);
                expect(drops.find((drop) => drop.name === name)).toMatchObject({
                    valuation: "market",
                    unitPrice: null,
                    marketItemId,
                });
            }
            for (const [name, unitPrice] of [
                ["Laila's Petal", 500_000],
                ["Cron Stone", 3_000_000],
                // Opening the box shows no loot notification, so the box carries its 100 Cron Stones.
                ["Box of 100 Cron Stones", 300_000_000],
                ["[Event] Purified Devil's Box", 0],
            ]) {
                expect(drops.find((drop) => drop.name === name)).toMatchObject({ valuation: "vendor", unitPrice });
            }
            for (const drop of [spot.trash, ...spot.drops]) {
                expect(drops.find((candidate) => candidate.garmothKey === drop.garmothKey)).toBe(drop);
            }
        }
    });
});
