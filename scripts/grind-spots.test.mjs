import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    findRecordedDrop,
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
                // A Condensed Twilight Echo cannot be sold, so it is priced by an accessory it opens into.
                if (drop.marketItemId !== undefined && !drop.name.startsWith("Condensed Twilight Echo"))
                    expect(drop.garmothKey).toBe(`${drop.marketItemId}_0`);
            }
        }
    });

    it("drops loot the highest-tier patches removed from Inner Edania but keeps its icon for older sessions", () => {
        const eventHorizon = getGrindSpotDrops("garmoth-218").map((drop) => drop.name);
        for (const spotId of [
            "aphrodon-temple",
            "hermesia-inner-castle",
            "magaia-temple",
            "garmoth-216",
            "garmoth-217",
        ]) {
            const names = getGrindSpotDrops(spotId).map((drop) => drop.name);
            for (const name of ["Corrupt Oil of Immortality", "Refined Origin of Hunger"]) {
                expect(names).not.toContain(name);
                expect(eventHorizon).toContain(name);
                expect(findRecordedDrop(spotId, name)).toEqual(findRecordedDrop("garmoth-218", name));
            }
            expect(names.some((name) => /(Crimson|Violet|Sunset) Primordial/.test(name))).toBe(false);
        }
        for (const spotId of ["aphrodon-temple", "hermesia-inner-castle", "magaia-temple"]) {
            expect(getGrindSpotDrops(spotId).map((drop) => drop.name)).toContain("Sealed Black Magic Crystal");
        }
        expect(getDropIcon("garmoth-218", "Corrupt Oil of Immortality")).toBe("/items/garmoth/1178.webp");
        expect(getDropIcon("aphrodon-temple", "Not a drop")).toBeUndefined();
    });

    it("replaces Twilight of the End with a Condensed Twilight Echo from Hermesia up", () => {
        for (const [spotId, tier, itemId] of [
            ["hermesia-inner-castle", "I", 890106],
            ["magaia-temple", "II", 890107],
            ["garmoth-216", "III", 890108],
            ["garmoth-217", "III", 890108],
            ["garmoth-218", "III", 890108],
        ]) {
            const drops = getGrindSpotDrops(spotId);
            expect(drops.filter((drop) => drop.name.includes("Twilight"))).toEqual([
                {
                    name: `Condensed Twilight Echo ${tier}`,
                    icon: `/items/garmoth/${itemId}.webp`,
                    garmothKey: `${itemId}_0`,
                    valuation: "market",
                    unitPrice: null,
                    marketItemId: 821422,
                    garmothUnlisted: true,
                },
            ]);
            expect(existsSync(`public/items/garmoth/${itemId}.webp`)).toBe(true);
            expect(getMarketItemIds(spotId)).toContain(821422);
            for (const [piece, iconId] of [
                ["Earring", 821422],
                ["Ring", 821423],
                ["Belt", 821424],
                ["Necklace", 821421],
            ]) {
                expect(findRecordedDrop(spotId, `Twilight of the End - ${piece}`)).toMatchObject({
                    icon: `/items/garmoth/${iconId}.webp`,
                    // Only the Earring's price is still fetched, and the other pieces share it.
                    marketItemId: 821422,
                });
            }
        }
        // A Ring from opening an Echo at Aphrodon must not be counted as the Earring that drops there.
        const aphrodon = getGrindSpotDrops("aphrodon-temple").map((drop) => drop.name);
        expect(parseLootItem("Twilight of the End - Earring x 1", aphrodon)).toBe("Twilight of the End - Earring");
        expect(parseLootItem("Twilight of the End - Ring x 1", aphrodon)).toBeNull();
    });

    it("carries the December 17 loot of the spots below Inner Edania", () => {
        const added = {
            "zephyros-castle": ["Crystallized Despair", "Essence of Dawn"],
            "garmoth-165": ["Essence of Dawn"],
            "garmoth-97": ["Void Tainted Whispers"],
            "garmoth-169": [
                "Kabua's Fragment",
                "Kabua's Artifact",
                "Dehkia's Fragment",
                "Dehkia's Artifact - All Damage Reduction",
                "Dehkia's Artifact - All Evasion",
                "Ah'krad",
            ],
            "garmoth-110": [
                "Essence of Dawn",
                "Crystal of Stalwart Fortitude",
                "Crystal of Dogged Patience",
                "Crystal of Unyielding Spirit",
            ],
        };
        // Aetherion, Nymphamare, Orbita and Tenebraum Castle, and the three Dark Energy Floodlands.
        for (const garmothId of [183, 184, 185, 193, 208, 209, 210]) {
            added[`garmoth-${garmothId}`] = ["Crystallized Despair", "Essence of Dawn"];
        }
        for (const [spotId, names] of Object.entries(added)) {
            expect(getGrindSpotDrops(spotId).map((drop) => drop.name)).toEqual(expect.arrayContaining(names));
        }
        for (const [spotId, name, unitPrice, garmothKey, replaced] of [
            ["garmoth-97", "Bronze Fragment of Deep Delusion", 60_524, "980251_0", "Bronze Fragment of Delusion"],
            ["garmoth-110", "Shining Starlit Jade Powder", 131_278, "980250_0", "Starlit Jade Powder"],
        ]) {
            const spot = grindSpots.find((candidate) => candidate.id === spotId);
            expect(spot.trash).toMatchObject({ name, unitPrice, garmothKey, garmothUnlisted: true });
            const names = getGrindSpotDrops(spotId).map((drop) => drop.name);
            expect(names).not.toContain(replaced);
            expect(getDropIcon(spotId, replaced)).toBe(spot.trash.icon);
            expect(parseLootItem(`${name} x 6`, names)).toBe(name);
        }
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
