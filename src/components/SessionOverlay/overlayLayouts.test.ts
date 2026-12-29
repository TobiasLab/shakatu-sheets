import { describe, expect, it } from "vitest";
import { defaultLayouts, hasOverlayContent } from "./overlayLayouts";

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
