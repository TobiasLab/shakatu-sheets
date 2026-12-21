import { describe, expect, it } from "vitest";
import type { LootDetectionProfile, LootRoiFrame } from "./liveLoot";
import { findLiveLootProfile } from "./liveLootProfiles";
import { lootPanelRows } from "./lootRowPanel";

function profileAt(uiScalePercent: 80 | 100) {
    const artifact = findLiveLootProfile(3440, 1440, uiScalePercent);
    if (!artifact) throw new Error("Missing test profile");
    return artifact.profile;
}
const profile = profileAt(80);

type Colour = [number, number, number];
/** The grey of most loot panels and the orange of some, as the recordings show them. */
const GREY: Colour = [105, 105, 105];
const ORANGE: Colour = [150, 70, 25];

/** Scenery of colour `base` in which every other pixel is `contrast` brighter. */
function scenery(base: Colour, contrast = 40, { width, height }: LootDetectionProfile = profile): LootRoiFrame {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < width * height; index++) {
        const lift = (index + Math.floor(index / width)) % 2 === 0 ? contrast : 0;
        pixels.set([base[0] + lift, base[1] + lift, base[2] + lift, 255], index * 4);
    }
    return { width, height, pixels };
}

/**
 * Draws panels behind the bottom `rows` rows the way the game blends them: the scenery keeps `kept` of itself. The
 * panels start `offset` pixel rows below where the profile puts them.
 */
function withPanels(
    frame: LootRoiFrame,
    rows: number,
    { colour = GREY, kept = 0.4, offset = 0, layout = profile } = {},
): LootRoiFrame {
    const top = Math.ceil(layout.bottomCenter - (rows - 1) * layout.spacing - layout.spacing / 2) + offset;
    for (let index = Math.max(0, top) * frame.width; index < frame.width * frame.height; index++) {
        for (let channel = 0; channel < 3; channel++) {
            const at = index * 4 + channel;
            frame.pixels[at] = Math.round(frame.pixels[at] * kept + colour[channel] * (1 - kept));
        }
    }
    return frame;
}

/**
 * Scenery in which one colour channel is `step` higher from where the bottom row's panel would start, or `offset`
 * pixel rows below that.
 */
function stepped(step: number, { channel = 0, offset = 0, layout = profile } = {}): LootRoiFrame {
    const frame = scenery([40, 50, 30], 40, layout);
    const top = Math.ceil(layout.bottomCenter - layout.spacing / 2) + offset;
    for (let index = top * frame.width; index < frame.width * frame.height; index++) {
        frame.pixels[index * 4 + channel] += step;
    }
    return frame;
}

describe("loot row panels", () => {
    it.each([1, 2, 3, 4])("allows %i rows that lie under a panel edge", (rows) => {
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), rows), profile, rows)).toBe(rows);
    });

    it.each([1, 2, 3])("allows none of %i detected rows where the scenery continues over every line", (rows) => {
        expect(lootPanelRows(scenery([40, 50, 30]), profile, rows)).toBe(0);
        expect(lootPanelRows(scenery([150, 150, 140]), profile, rows)).toBe(0);
    });

    it("allows the rows under the highest panel edge only", () => {
        // Recorded on a pebbled slope: one drop arrived and the detector found two more rows in the pebbles above it.
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 1), profile, 3)).toBe(1);
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 2), profile, 3)).toBe(2);
    });

    it("allows a detected row under a panel edge that lies above the detected rows", () => {
        // The detector missed the upper of two rows, so no panel ends between them.
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 2), profile, 1)).toBe(1);
        // Two rows higher up is further than the rule looks.
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 3), profile, 1)).toBe(0);
    });

    it("allows every row of a full list, whose panels end outside the frame", () => {
        expect(lootPanelRows(scenery([40, 50, 30]), profile, profile.maxRows)).toBe(profile.maxRows);
    });

    it("allows four detected rows where a fifth that the detector missed would end outside the frame", () => {
        expect(lootPanelRows(scenery([40, 50, 30]), profile, 4)).toBe(4);
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 5), profile, 4)).toBe(4);
        // The uncropped frames of old recordings show that line.
        const legacy = findLiveLootProfile(3440, 1440, 80, true)?.profile;
        if (!legacy) throw new Error("Missing test profile");
        expect(lootPanelRows(scenery([40, 50, 30], 40, legacy), legacy, 4)).toBe(0);
        const five = withPanels(scenery([40, 50, 30], 40, legacy), 5, { layout: legacy });
        expect(lootPanelRows(five, legacy, 4)).toBe(4);
    });

    it("sees a panel as grey as the scenery by the texture it flattens", () => {
        expect(lootPanelRows(withPanels(scenery([85, 85, 85]), 1), profile, 1)).toBe(1);
    });

    it("sees a panel that flattens little by its colour", () => {
        const frame = withPanels(scenery([20, 20, 20]), 1, { colour: ORANGE, kept: 0.8 });
        expect(lootPanelRows(frame, profile, 1)).toBe(1);
        // A panel of the scenery's own colour that flattens as little is not seen.
        expect(
            lootPanelRows(withPanels(scenery([20, 20, 20]), 1, { colour: [40, 40, 40], kept: 0.8 }), profile, 1),
        ).toBe(0);
    });

    it("takes a change of colour of 14 for scenery and of 17 in any channel for an edge", () => {
        expect(lootPanelRows(stepped(14), profile, 1)).toBe(0);
        for (const channel of [0, 1, 2]) expect(lootPanelRows(stepped(17, { channel }), profile, 1)).toBe(1);
    });

    it("finds an edge as far off as its strips reach, scaled with the UI", () => {
        // A change of 17 is an edge only where it lies between the strips with all of both.
        expect(lootPanelRows(stepped(17, { offset: 7 }), profile, 1)).toBe(1);
        expect(lootPanelRows(stepped(17, { offset: -7 }), profile, 1)).toBe(1);
        expect(lootPanelRows(stepped(17, { offset: 8 }), profile, 1)).toBe(0);
        const layout = profileAt(100);
        expect(lootPanelRows(stepped(17, { offset: 9, layout }), layout, 1)).toBe(1);
        expect(lootPanelRows(stepped(17, { offset: -9, layout }), layout, 1)).toBe(1);
        expect(lootPanelRows(stepped(17, { offset: 10, layout }), layout, 1)).toBe(0);
    });

    it("compares strips as tall as the UI scale makes them", () => {
        // Every fourth pixel row is brighter. Strips of four rows at 100% all hold one such row; shorter ones would not.
        const layout = profileAt(100);
        const frame = scenery([40, 50, 30], 40, layout);
        for (let y = 0; y < frame.height; y += 4) {
            for (let at = y * frame.width * 4; at < (y + 1) * frame.width * 4; at++) frame.pixels[at] += 80;
        }
        expect(lootPanelRows(frame, layout, 1)).toBe(0);
    });

    it("does not judge a line too near the frame's border for its strips", () => {
        // The fourth row's panel would end four pixel rows into this frame.
        expect(lootPanelRows(scenery([40, 50, 30]), { ...profile, bottomCenter: 140 }, 3)).toBe(3);
    });

    it("looks only at the part of the panel between the item icon and where it thins out", () => {
        const top = Math.ceil(profile.bottomCenter - profile.spacing / 2);
        // A change of 14 is no edge, and one white column more within the part looked at makes it one.
        const painted = (from: number, to: number) => {
            const frame = stepped(14, { channel: 2 });
            for (let y = top; y < frame.height; y++) {
                for (let x = from; x < to; x++)
                    frame.pixels.fill(255, (y * frame.width + x) * 4, (y * frame.width + x + 1) * 4);
            }
            return frame;
        };
        expect(lootPanelRows(painted(0, 16), profile, 1)).toBe(0);
        expect(lootPanelRows(painted(163, profile.width), profile, 1)).toBe(0);
        expect(lootPanelRows(painted(0, 17), profile, 1)).toBe(1);
        expect(lootPanelRows(painted(162, profile.width), profile, 1)).toBe(1);
    });

    it("takes scenery that keeps 0.75 of its texture for scenery and 0.65 for a panel", () => {
        const flattened = (kept: number) => withPanels(scenery([85, 85, 85]), 1, { kept });
        expect(lootPanelRows(flattened(0.75), profile, 1)).toBe(0);
        expect(lootPanelRows(flattened(0.65), profile, 1)).toBe(1);
    });

    it("does not judge a line under scenery too even to show a panel", () => {
        expect(lootPanelRows(scenery([40, 50, 30], 1), profile, 1)).toBe(1);
        expect(lootPanelRows(scenery([40, 50, 30], 2), profile, 1)).toBe(0);
    });

    it.each([-6, -4, -2, 2, 4, 6])("finds a panel edge that lies %i pixel rows off", (offset) => {
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 1, { offset }), profile, 1)).toBe(1);
        expect(lootPanelRows(withPanels(scenery([40, 50, 30]), 2, { offset }), profile, 2)).toBe(2);
    });

    it("judges rows at 100% UI scale", () => {
        const layout = profileAt(100);
        const bare = () => scenery([40, 50, 30], 40, layout);
        expect(lootPanelRows(bare(), layout, 2)).toBe(0);
        expect(lootPanelRows(withPanels(bare(), 2, { layout }), layout, 2)).toBe(2);
        expect(lootPanelRows(withPanels(bare(), 1, { layout }), layout, 3)).toBe(1);
        expect(lootPanelRows(withPanels(bare(), 1, { layout, offset: 7 }), layout, 1)).toBe(1);
    });
});
