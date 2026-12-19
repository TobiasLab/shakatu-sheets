import { describe, expect, it } from "vitest";
import { normalLootColumn } from "./displayCapture";
import type { LootDetectionProfile, LootRoiFrame } from "./liveLoot";
import { findLiveLootProfile } from "./liveLootProfiles";
import { LootBrightnessLedger, lootRowOpacities, lootTextLuminanceSample } from "./lootBrightnessLedger";

function profileAt(uiScalePercent: 80 | 100) {
    const artifact = findLiveLootProfile(3440, 1440, uiScalePercent);
    if (!artifact) throw new Error("Missing test profile");
    return artifact.profile;
}
const profile = profileAt(80);
/** What fully shown text reads in the Korean recordings at 80% UI scale. */
const FULL = 228;

/** Paints comb-shaped "text" into the bottom `rows` slots over uniform scenery. */
function frameWithRows(
    scenery: number,
    rows: number,
    text: [number, number, number],
    { width, height, maxRows, bottomCenter, spacing }: LootDetectionProfile = profile,
): LootRoiFrame {
    const pixels = new Uint8ClampedArray(width * height * 4).fill(scenery);
    for (let slot = maxRows - rows; slot < maxRows; slot++) {
        const center = bottomCenter - (maxRows - slot - 1) * spacing;
        for (let x = normalLootColumn(width, 0.27); x < normalLootColumn(width, 0.55); x++) {
            if (x % 5 >= 3) continue;
            for (let y = center - 4; y <= center + 4; y++) pixels.set(text, (y * width + x) * 4);
        }
    }
    return { width, height, pixels };
}

describe("loot row opacity", () => {
    it.each([20, 150])("reads a fully shown row as 1 over scenery at luminance %i", (scenery) => {
        const opacities = lootRowOpacities(frameWithRows(scenery, 2, [FULL, FULL, FULL]), profile, FULL);
        expect(opacities.slice(3)).toEqual([1, 1]);
        expect(opacities.slice(0, 3)).toEqual([0, 0, 0]);
    });

    it("reads rows at 100% UI scale", () => {
        const scaled = profileAt(100);
        const opacities = lootRowOpacities(frameWithRows(20, 2, [FULL, FULL, FULL], scaled), scaled, FULL);
        expect(opacities).toEqual([0, 0, 0, 1, 1]);
    });

    it.each([20, 150])("reads a half-faded row as one half over scenery at luminance %i", (scenery) => {
        const faded = Math.round((FULL + scenery) / 2);
        const opacities = lootRowOpacities(frameWithRows(scenery, 1, [faded, faded, faded]), profile, FULL);
        expect(opacities[4]).toBeCloseTo(0.5, 2);
    });

    it("ignores bright saturated scenery that only looks like text by contrast", () => {
        expect(lootRowOpacities(frameWithRows(20, 1, [240, 200, 60]), profile, FULL)[4]).toBe(0);
    });

    it("reports a slot it cannot measure against scenery nearly as bright as the text", () => {
        expect(lootRowOpacities(frameWithRows(200, 1, [FULL, FULL, FULL]), profile, FULL)).toEqual(
            Array.from({ length: profile.maxRows }, () => Number.NaN),
        );
    });
});

const unmeasurable = Array.from({ length: 5 }, () => Number.NaN);

/** How many bottom rows a detector finds that sees a row wherever the ledger reads one. */
function rowsShown(opacities: number[]) {
    const shown = [...opacities].reverse().findIndex((opacity) => !(opacity >= 0.5));
    return shown < 0 ? opacities.length : shown;
}

/**
 * Feeds opacity frames (top slot first) the way the coordinator does: the tracker's count for a frame arrives after
 * the next frame was pushed. The last frame is then held so every difference has time to settle. Unless
 * `detectedRows` says otherwise, the row detector finds the rows the ledger reads.
 */
function audit(frames: number[][], counted: Record<number, number> = {}, detectedRows?: number[]) {
    const ledger = new LootBrightnessLedger();
    const held = Array.from({ length: 20 }, () => frames[frames.length - 1]);
    [...frames, ...held].forEach((opacities, frame) => {
        const detected = detectedRows?.[Math.min(frame, detectedRows.length - 1)];
        ledger.push(frame, opacities, detected ?? rowsShown(opacities));
        for (let count = counted[frame - 1] ?? 0; count > 0; count--) ledger.counted(frame - 1);
    });
    return ledger.takeEvents();
}

// Recorded: an identical drop arrives in frame 3, just as the previous bottom row starts to fade.
const replacedAtExpiry = [
    [0.25, 0.28, 0.99, 1, 1],
    [0.26, 0.29, 0.69, 1, 1],
    [0.25, 0.28, 0.47, 0.8, 1],
    [0.25, 0.41, 0.69, 1, 1],
    [0.21, 0.28, 0.47, 0.81, 0.99],
    [0.23, 0.29, 0.34, 0.63, 0.99],
    [0.19, 0.28, 0.26, 0.4, 1],
];

// One row, then a second in frame 1 and a third in frame 4.
const twoArrivals = [
    [0.2, 0.2, 0.2, 0.2, 1],
    [0.2, 0.2, 0.2, 1, 1],
    [0.2, 0.2, 0.2, 1, 1],
    [0.2, 0.2, 0.2, 1, 1],
    [0.2, 0.2, 1, 1, 1],
];

describe("loot text luminance", () => {
    it.each([20, 150])("is what the newest row's text reads over scenery at luminance %i", (scenery) => {
        expect(lootTextLuminanceSample(frameWithRows(scenery, 2, [FULL, FULL, FULL]), profile)).toBe(FULL);
        const scaled = profileAt(100);
        expect(lootTextLuminanceSample(frameWithRows(scenery, 1, [238, 238, 238], scaled), scaled)).toBe(238);
    });

    it("is what most of the text reaches, not its brightest pixels", () => {
        const frame = frameWithRows(20, 1, [FULL, FULL, FULL]);
        for (let x = normalLootColumn(profile.width, 0.27); x < normalLootColumn(profile.width, 0.55); x += 10) {
            frame.pixels.set([255, 255, 255], (profile.bottomCenter * profile.width + x) * 4);
        }
        expect(lootTextLuminanceSample(frame, profile)).toBe(FULL);
    });

    it("is not read from a slot that holds nothing brighter than its background", () => {
        expect(lootTextLuminanceSample(frameWithRows(200, 0, [FULL, FULL, FULL]), profile)).toBeUndefined();
        expect(lootTextLuminanceSample(frameWithRows(20, 0, [FULL, FULL, FULL]), profile)).toBeUndefined();
    });

    /** Pushes frames that each show `rows` rows of gray `text`, all found by the detector. */
    function show(ledger: LootBrightnessLedger, firstFrame: number, frames: number, rows: number, text: number) {
        for (let frame = firstFrame; frame < firstFrame + frames; frame++) {
            ledger.pushFrame(frame, frameWithRows(20, rows, [text, text, text]), profile, rows);
        }
    }

    it("is learned from the capture before any frame is measured", () => {
        const ledger = new LootBrightnessLedger();
        show(ledger, 0, 31, 1, 200);
        expect(ledger.textLuminance).toBeUndefined();
        expect(ledger.arrivalBounds(30)).toBeUndefined();
        show(ledger, 31, 1, 1, 200);
        expect(ledger.textLuminance).toBe(200);
        // Only against the luminance of this capture does a second row read as fully shown and prove its arrival.
        show(ledger, 32, 1, 2, 200);
        expect(ledger.arrivalBounds(32)).toEqual({ low: 1, high: 1 });
    });

    it("breaks the measurement when the learned value changes", () => {
        const ledger = new LootBrightnessLedger();
        show(ledger, 0, 40, 1, 200);
        // Brighter rows still read as fully shown, and nothing arrives.
        show(ledger, 40, 40, 1, FULL);
        expect(ledger.textLuminance).toBe(200);
        expect(ledger.arrivalBounds(79)).toEqual({ low: 0, high: 0 });
        show(ledger, 80, 2, 1, FULL);
        expect(ledger.textLuminance).toBe(FULL);
        // The frame before was read with the other value, so the two cannot be compared.
        expect(ledger.arrivalBounds(80)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
        expect(ledger.arrivalBounds(81)).toEqual({ low: 0, high: 0 });
    });

    it("is the commonest reading, so fading rows do not lower it", () => {
        const ledger = new LootBrightnessLedger();
        show(ledger, 0, 20, 1, FULL);
        for (let step = 0; step < 31; step++) show(ledger, 20 + step, 1, 1, 100 + step * 4);
        expect(ledger.textLuminance).toBeUndefined();
        show(ledger, 51, 12, 1, FULL);
        expect(ledger.textLuminance).toBe(FULL);
    });

    it("follows the latest minute of rows", () => {
        const ledger = new LootBrightnessLedger();
        const brighter = frameWithRows(20, 1, [250, 250, 250]);
        const text = frameWithRows(20, 1, [FULL, FULL, FULL]);
        for (let frame = 0; frame < 2000; frame++) ledger.pushFrame(frame, brighter, profile, 1);
        expect(ledger.textLuminance).toBe(250);
        for (let frame = 2000; frame < 2600; frame++) ledger.pushFrame(frame, text, profile, 1);
        expect(ledger.textLuminance).toBe(FULL);
    });

    it("is not learned from frames without a detected row", () => {
        const ledger = new LootBrightnessLedger();
        for (let frame = 0; frame < 40; frame++) {
            ledger.pushFrame(frame, frameWithRows(20, 1, [FULL, FULL, FULL]), profile, 0);
        }
        expect(ledger.textLuminance).toBeUndefined();
    });
});

describe("loot brightness ledger", () => {
    it("reports an identical drop that replaced a row just as it started to fade", () => {
        expect(audit(replacedAtExpiry)).toEqual([{ kind: "missed", frame: 3, count: 1 }]);
    });

    it("stays silent when the tracker counted the same drop", () => {
        expect(audit(replacedAtExpiry, { 3: 1 })).toEqual([]);
    });

    it("tolerates the tracker attributing a drop to a neighbouring frame", () => {
        expect(audit(replacedAtExpiry, { 4: 1 })).toEqual([]);
    });

    it("dates each missed drop by its own frame", () => {
        expect(audit(twoArrivals)).toEqual([
            { kind: "missed", frame: 1, count: 1 },
            { kind: "missed", frame: 4, count: 1 },
        ]);
    });

    it("keeps a missed drop's frame when the tracker dates a later drop a frame late", () => {
        expect(audit(twoArrivals, { 5: 1 })).toEqual([{ kind: "missed", frame: 1, count: 1 }]);
    });

    it("reports drops of one frame as one event", () => {
        const frames = [
            [0.2, 0.2, 0.2, 0.2, 1],
            [0.2, 0.2, 1, 1, 1],
        ];
        expect(audit(frames)).toEqual([{ kind: "missed", frame: 1, count: 2 }]);
    });

    it("still matches a count the tracker reports several frames late", () => {
        const ledger = new LootBrightnessLedger();
        twoArrivals.slice(0, 4).forEach((opacities, frame) => {
            ledger.push(frame, opacities, rowsShown(opacities));
        });
        ledger.counted(1);
        for (let frame = 4; frame < 24; frame++) ledger.push(frame, twoArrivals[3], rowsShown(twoArrivals[3]));
        expect(ledger.takeEvents()).toEqual([]);
    });

    it("counts a row that starts fading where a dimmer fading row was a frame earlier", () => {
        // Recorded: the arrival in frame 3 pushes the fading row out of sight and the row below starts to fade in its
        // place, a little brighter than the old one.
        const frames = [
            [0.2, 0.2, 0.21, 0.99, 1],
            [0.2, 0.22, 0.19, 0.88, 1],
            [0.24, 0.25, 0.61, 1, 0.99],
            [0.22, 0.41, 0.7, 1, 0.99],
            [0.24, 0.32, 0.46, 0.99, 0.99],
            [0.25, 0.28, 0.28, 1, 0.99],
        ];
        expect(audit(frames, { 2: 1 })).toEqual([{ kind: "missed", frame: 3, count: 1 }]);
    });

    it("counts a drop that arrives while the oldest row starts fading", () => {
        // Recorded: three fully shown rows stay three, and the row pushed up is suddenly fading.
        const frames = [
            [0.29, 0.22, 0.98, 1, 1],
            [0.29, 0.22, 0.98, 1, 1],
            [0.32, 0.69, 1, 1, 1],
            [0.24, 0.46, 0.8, 1, 1],
        ];
        expect(audit(frames, { 2: 1 })).toEqual([]);
        expect(audit(frames)).toEqual([{ kind: "missed", frame: 2, count: 1 }]);
    });

    it("reports a drop the tracker counted while the rows only faded", () => {
        // Recorded: the top row fades out and nothing arrives, but the tracker counted a drop in frame 3.
        const frames = [
            [0.29, 0.21, 0.89, 1, 1],
            [0.28, 0.21, 0.71, 1, 1],
            [0.28, 0.2, 0.49, 1, 1],
            [0.28, 0.2, 0.44, 1, 1],
            [0.26, 0.21, 0.31, 1, 1],
        ];
        expect(audit(frames, { 3: 1 })).toEqual([{ kind: "phantom", frame: 3, count: 1 }]);
        expect(audit(frames)).toEqual([]);
    });

    it("does not count scenery above a fading row as another drop", () => {
        const frames = [
            [0.2, 0.2, 0.2, 1, 1],
            [0.2, 0.2, 0.2, 0.88, 1],
            [0.2, 0.52, 0.62, 1, 1],
        ];
        expect(audit(frames, { 2: 1 })).toEqual([]);
    });

    it("does not take dim scenery above the rows for a row that started fading", () => {
        const frames = [
            [0.2, 0.2, 0.2, 0.2, 1],
            [0.2, 0.2, 0.2, 0.55, 1],
            [0.2, 0.2, 0.2, 0.2, 1],
        ];
        expect(audit(frames)).toEqual([]);
    });

    it("takes a row that arrives as the row above fades out of sight for one arrival", () => {
        // Recorded: the new row pushes the others up in frame 3, and the row that was fading drops below the floor.
        const frames = [
            [0.14, 1, 0.99, 1, 0.99],
            [0.14, 1, 0.99, 1, 0.99],
            [0.12, 0.79, 0.99, 1, 0.99],
            [0.47, 0.79, 0.99, 1, 0.99],
            [0.33, 0.6, 0.99, 0.99, 0.99],
            [0.19, 0.37, 0.99, 0.99, 0.99],
        ];
        expect(audit(frames, { 3: 1 })).toEqual([]);
    });

    it("does not take scenery that brightens a fading row for an arrival", () => {
        // Recorded: shiny scenery passes behind the rows. Nothing arrives, and two rows cannot start fading at once
        // as differently as an arrival in frame 3 would need.
        const frames = [
            [0.44, 0.81, 0.99, 0.99, 0.99],
            [0.46, 0.62, 0.99, 0.99, 0.99],
            [0.44, 0.62, 0.99, 0.99, 0.99],
            [0.44, 0.69, 0.87, 0.99, 0.99],
            [0.4, 0.39, 0.62, 0.99, 0.99],
            [0.17, 0.09, 0.43, 0.69, 0.99],
        ];
        expect(audit(frames)).toEqual([]);
    });

    it("does not let a barely fading row vanish to make room for an arrival", () => {
        // Recorded: the rows only fade, but the tracker counted a fragment of one in frame 5.
        const frames = [
            [0.99, 1, 0.99, 0.99, 0.99],
            [0.88, 1, 0.99, 0.99, 0.99],
            [0.61, 1, 0.99, 0.99, 0.99],
            [0.38, 0.8, 0.99, 0.99, 0.99],
            [0.25, 0.52, 0.88, 0.99, 0.99],
            [0.19, 0.46, 0.79, 0.99, 0.99],
            [0.15, 0.29, 0.54, 0.88, 0.99],
            [0.15, 0.16, 0.34, 0.6, 0.99],
        ];
        expect(audit(frames, { 5: 1 })).toEqual([{ kind: "phantom", frame: 5, count: 1 }]);
    });

    it("tells how many rows can have arrived in a frame until it settles", () => {
        const ledger = new LootBrightnessLedger();
        ledger.push(0, unmeasurable, 1);
        ledger.push(1, [0.2, 0.2, 0.2, 0.2, 1], 1);
        ledger.push(2, [0.2, 0.2, 0.2, 1, 1], 2);
        expect([0, 1, 2, 3].map((frame) => ledger.arrivalBounds(frame))).toEqual([
            undefined,
            { low: 0, high: Number.POSITIVE_INFINITY },
            { low: 1, high: 1 },
            undefined,
        ]);
    });

    it("takes rows that hold their reading for nothing new, unless the list is full", () => {
        // Fully shown rows read against too high a text luminance look like fading rows that never fade.
        const bounds = (held: number[], detectedRows: number) => {
            const ledger = new LootBrightnessLedger();
            for (let frame = 0; frame < 4; frame++) ledger.push(frame, held, detectedRows);
            return ledger.arrivalBounds(3);
        };
        // With a free slot an arrival would have shown, however the rows are read.
        expect(bounds([0.2, 0.2, 0.89, 0.89, 0.89], 3)).toEqual({ low: 0, high: 0 });
        // A full list hides one behind rows that read alike.
        expect(bounds([0.89, 0.89, 0.89, 0.89, 0.89], 5)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
    });

    it("does not take a repeated frame for an arrival", () => {
        // A fading stack looks like a shifted copy of itself, so "one row arrived" fits a repeat of it. That alone
        // proves no arrival: "none arrived" is unexplained in a full list, not contradicted.
        const ledger = new LootBrightnessLedger();
        const fading = [0.47, 0.7, 1, 1, 1];
        ledger.push(0, fading, 5);
        ledger.push(1, fading, 5);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: 1 });
    });

    it("proves nothing about a row that the ledger misreads as it arrives", () => {
        const ledger = new LootBrightnessLedger();
        ledger.push(0, [0.2, 0.2, 0.2, 0.89, 0.89], 2);
        ledger.push(1, [0.2, 0.2, 0.89, 0.89, 0.89], 3);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
    });

    it("proves nothing about a row that only the row detector finds, until it has been there a frame", () => {
        const ledger = new LootBrightnessLedger();
        const unread = [0.2, 0.2, 0.2, 0.2, 0.2];
        ledger.push(0, unread, 0);
        ledger.push(1, unread, 1);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
        // The detector found it a frame earlier and nothing else changed, so nothing arrived.
        ledger.push(2, unread, 1);
        expect(ledger.arrivalBounds(2)).toEqual({ low: 0, high: 0 });
        // In a full list of rows the ledger cannot read, an arrival would change nothing it can see.
        ledger.push(3, unread, 5);
        ledger.push(4, unread, 5);
        expect(ledger.arrivalBounds(4)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
    });

    it("proves nothing where a reading rose without the row detector finding a row", () => {
        const ledger = new LootBrightnessLedger();
        ledger.push(0, [0.2, 0.2, 0.2, 0.2, 1], 1);
        // Too dim for a row that just started fading, and no row to the detector: scenery, most likely.
        ledger.push(1, [0.2, 0.2, 0.2, 0.55, 1], 1);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
    });

    it("does not take a fully shown reading the row detector did not find for a new row", () => {
        const ledger = new LootBrightnessLedger();
        ledger.push(0, [0.2, 0.2, 0.2, 0.2, 1], 1);
        ledger.push(1, [0.2, 0.2, 0.2, 1, 1], 0);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
    });

    it("counts only rows the detector found as fully shown", () => {
        const frames = [
            [0.2, 0.2, 0.2, 0.2, 0.2],
            [0.2, 0.2, 0.2, 0.2, 1],
        ];
        expect(audit(frames, {}, [0, 0])).toEqual([]);
        expect(audit(frames, {}, [0, 1])).toEqual([{ kind: "missed", frame: 1, count: 1 }]);
    });

    it("does not take rows the detector lost for a frame for new ones", () => {
        const ledger = new LootBrightnessLedger();
        const shown = [0.2, 0.2, 0.2, 1, 1];
        [2, 0, 2].forEach((detectedRows, frame) => {
            ledger.push(frame, shown, detectedRows);
        });
        expect(ledger.arrivalBounds(2)).toEqual({ low: 0, high: 0 });
    });

    it("trusts the tracker while every slot holds a fully shown row", () => {
        const frames = [
            [0.2, 1, 1, 1, 1],
            [1, 1, 1, 1, 1],
            [1, 1, 1, 1, 1],
        ];
        expect(audit(frames, { 1: 1, 2: 1 })).toEqual([]);
    });

    it("counts drops that arrived while the rows could not be measured", () => {
        const frames = [[0.2, 0.2, 0.2, 0.2, 1], unmeasurable, unmeasurable, [0.2, 0.2, 0.2, 1, 1]];
        expect(audit(frames)).toEqual([{ kind: "missed", frame: 3, count: 1 }]);
        expect(audit(frames, { 1: 1 })).toEqual([]);
    });

    it("trusts the tracker for drops it counted before the rows could first be measured", () => {
        const frames = [unmeasurable, unmeasurable, [0.2, 0.2, 0.2, 1, 1]];
        expect(audit(frames, { 0: 1, 1: 1 })).toEqual([]);
    });

    it("trusts the tracker for drops that came and went while the rows could not be measured", () => {
        const gap = Array.from({ length: 30 }, () => unmeasurable);
        const frames = [[0.2, 0.2, 0.2, 0.2, 1], ...gap, [0.2, 0.2, 0.2, 0.2, 1]];
        expect(audit(frames, { 3: 1, 4: 1 })).toEqual([]);
    });

    it("matches a drop counted early in a long stretch that could not be measured", () => {
        const gap = Array.from({ length: 30 }, () => unmeasurable);
        const frames = [[0.2, 0.2, 0.2, 0.2, 1], ...gap, [0.2, 0.2, 0.2, 1, 1]];
        expect(audit(frames, { 2: 1 })).toEqual([]);
        expect(audit(frames)).toEqual([{ kind: "missed", frame: 31, count: 1 }]);
    });
});
