import { describe, expect, it } from "vitest";
import { defaultLayouts, hasOverlayContent, iconGrid, overlayWidth } from "./overlayLayouts";

describe("overlay icon grid", () => {
    it.each([
        ["pace", 360],
        ["strip", 428],
        ["drops", 364],
    ] as const)("keeps the %s default on Auto, Off and Rows", (layout, width) => {
        const options = defaultLayouts[layout];
        expect(overlayWidth(layout, { ...options, loot: "icons" })).toBe(width);
        expect(overlayWidth(layout, { ...options, loot: "off", iconsPerRow: 7 })).toBe(width);
        expect(overlayWidth(layout, { ...options, loot: "rows", iconsPerRow: 8 })).toBe(width);
    });

    it.each([
        [5, 320],
        [6, 344],
        [7, 398],
        [8, 452],
    ] as const)("fits %i columns at %ipx with both 13px edges", (iconsPerRow, width) => {
        expect(overlayWidth("pace", { ...defaultLayouts.pace, iconsPerRow })).toBe(width);
        expect(iconGrid(width - 26, 102, 0).empty).toBe(iconsPerRow * 2);
        expect(iconGrid(width - 26, 101, 0).empty).toBe(iconsPerRow);
        expect(iconGrid(width - 25, 48, 1).columns).toBe(iconsPerRow);
        if (iconsPerRow > 5) expect(iconGrid(width - 27, 48, 1).columns).toBe(iconsPerRow - 1);
    });

    it("fills complete rows and the last scrolled row", () => {
        expect(iconGrid(372, 210, 8).empty).toBe(20);
        expect(iconGrid(372, 210, 28).empty).toBe(0);
        expect(iconGrid(372, 210, 29).empty).toBe(6);
    });
});

describe("overlay content", () => {
    const headerOnly = {
        ...defaultLayouts.pace,
        timer: false,
        rate: false,
        net: false,
        trash: false,
        loot: "off" as const,
    };

    it("keeps session information visible even if the review count is zero", () => {
        expect(hasOverlayContent(headerOnly)).toBe(false);
    });

    it.each(["timer", "rate", "net", "trash"])("allows just the %s metric", (metric) => {
        expect(hasOverlayContent({ ...headerOnly, [metric]: true })).toBe(true);
    });

    it("allows a drops-only overlay in either view", () => {
        expect(hasOverlayContent({ ...headerOnly, loot: "icons" })).toBe(true);
        expect(hasOverlayContent({ ...headerOnly, loot: "rows" })).toBe(true);
    });
});
