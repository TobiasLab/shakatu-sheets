import { describe, expect, it } from "vitest";
import { getGrindSpotDrops } from "../../data/grindSpots";
import type { RecognizedMarniItem } from "../../recognition/marni";
import { parseDurationInput, reviewMarniItem } from "./review";

const drops = getGrindSpotDrops("sycraia-lower-revamp");
const item: RecognizedMarniItem = {
    slot: 0,
    thumbnail: "",
    suggestedDropName: "Black Stone",
    quantity: "3",
    quantityConfidence: 90,
    matchScore: 0.1,
};

function review(changes: Partial<RecognizedMarniItem>, price: number | null = 100) {
    return reviewMarniItem({ ...item, ...changes }, drops, () => ({ price }));
}

describe("Marni screenshot review", () => {
    it("includes three of five slots and flags the low-confidence quantity among those three", () => {
        const rows = [
            review({ suggestedDropName: drops[0].name, quantity: "7351" }, 107_900),
            review({ quantityConfidence: 60 }),
            review({ suggestedDropName: "Caphras Stone", quantity: "76" }, 2_280_000),
            review({ suggestedDropName: "" }),
            review({ suggestedDropName: "Abyssal Essence", quantity: "" }),
        ];
        expect(rows.map((row) => row.status)).toEqual(["Ready", "Check quantity", "Ready", "Ignored", "No quantity"]);
        expect(rows.filter((row) => row.action === "include").map(({ quantity }) => quantity)).toEqual([7351, 3, 76]);
    });

    it("allows a known zero price and blocks missing prices without treating skipped rows as missing", () => {
        expect(review({}, 0)).toMatchObject({ action: "include", price: 0 });
        expect(review({}, null)).toMatchObject({ action: "block", status: "No price" });
        expect(review({ suggestedDropName: "PRI: Tungrad Ring" }, null)).toMatchObject({
            action: "block",
            status: "Manual only",
        });
        expect(review({ suggestedDropName: "Unknown" })).toMatchObject({ action: "block", status: "Unknown item" });
        expect(review({ suggestedDropName: "" }, null).action).toBe("skip");
        for (const quantity of ["", "0", "1.5", "-1", "9007199254740992"])
            expect(review({ quantity }, null).action).toBe("skip");
    });

    it("checks uncertain names and quantities separately and respects corrections", () => {
        expect(review({ matchScore: 0.26 }).status).toBe("Check item");
        expect(review({ matchScore: null, quantityConfidence: 69 }).status).toBe("Check both");
        expect(review({ matchScore: 0.25, quantityConfidence: 70 }).status).toBe("Ready");
        expect(review({ matchScore: 0, quantityConfidence: 100 }).status).toBe("Ready");
    });

    it("requires a positive complete duration within safe millisecond precision", () => {
        expect(parseDurationInput("01:30:13")).toBe(5_413_000);
        for (const duration of ["", "00:00:00", "0:60:00", "1:1:1", "00:00:60", "9007199254740992:00:00"])
            expect(parseDurationInput(duration)).toBeNull();
    });
});
