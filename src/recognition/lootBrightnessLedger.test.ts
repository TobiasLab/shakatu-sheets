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

/** Paints comb-shaped "text" into the bottom `rows` slots of `frame`. */
function paintRows(
    frame: LootRoiFrame,
    rows: number,
    text: [number, number, number],
    { maxRows, bottomCenter, spacing }: LootDetectionProfile = profile,
): LootRoiFrame {
    for (let slot = maxRows - rows; slot < maxRows; slot++) {
        const center = bottomCenter - (maxRows - slot - 1) * spacing;
        for (let x = normalLootColumn(frame.width, 0.27); x < normalLootColumn(frame.width, 0.55); x++) {
            if (x % 5 >= 3) continue;
            for (let y = center - 4; y <= center + 4; y++) frame.pixels.set(text, (y * frame.width + x) * 4);
        }
    }
    return frame;
}

/** Rows of comb-shaped "text" over uniform scenery. */
function frameWithRows(
    scenery: number,
    rows: number,
    text: [number, number, number],
    layout: LootDetectionProfile = profile,
): LootRoiFrame {
    const { width, height } = layout;
    return paintRows(
        { width, height, pixels: new Uint8ClampedArray(width * height * 4).fill(scenery) },
        rows,
        text,
        layout,
    );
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

/** How many bottom rows a detector finds that sees a row wherever the ledger reads one or cannot measure. */
function rowsShown(opacities: number[]) {
    const shown = [...opacities].reverse().findIndex((opacity) => opacity < 0.5);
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

    it("has to read a fully shown row again when the learned value changes", () => {
        const ledger = new LootBrightnessLedger();
        show(ledger, 0, 40, 1, 200);
        show(ledger, 40, 41, 1, FULL);
        expect(ledger.textLuminance).toBe(FULL);
        // One frame was read with the new value, and a dimmer row does not read as fully shown.
        show(ledger, 81, 1, 1, 205);
        expect(ledger.arrivalBounds(81)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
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

    it("proves nothing until it has read a fully shown row in two frames running", () => {
        // Fully shown rows read against too high a text luminance look like fading rows that never fade.
        const dim: [number[], number] = [[0.2, 0.2, 0.89, 0.89, 0.89], 3];
        expect(proven([dim, dim, dim, dim])).toEqual(nothing);
        // A drop arrives among them just as the row above it starts to fade and the detector loses that row. The new
        // row reads like the one it replaced, so nothing the ledger sees has changed.
        expect(
            proven([
                [[0.2, 0.2, 0.2, 0.2, 0.89], 1],
                [[0.2, 0.2, 0.2, 0.66, 0.89], 1],
            ]),
        ).toEqual(nothing);
        // One frame is not enough: scenery passes for a fully shown row that long.
        const empty: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 0.2], 0];
        const shown: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 1], 1];
        expect(proven([empty, shown])).toEqual(nothing);
        expect(proven([empty, shown, shown])).toEqual({ low: 0, high: 0 });
        expect(proven([empty, shown, shown], 1)).toEqual(nothing);
    });

    it("proves nothing once the bottom row holds a reading as a fading row would not", () => {
        const shown: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 1], 1];
        const held: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 0.8], 1];
        // A fading row falls every frame, and a repeated frame or two changes nothing about that.
        expect(proven([shown, shown, held, held, held, held])).toEqual({ low: 0, high: 0 });
        // After four it is a fully shown row that the ledger misreads, and so may any other row be.
        expect(proven([shown, shown, held, held, held, held, held])).toEqual(nothing);
        // Two frames of a fully shown row show that it reads rows again.
        expect(proven([shown, shown, held, held, held, held, held, shown])).toEqual(nothing);
        expect(proven([shown, shown, held, held, held, held, held, shown, shown])).toEqual({ low: 0, high: 0 });
    });

    it("proves nothing in a full list of rows that hold their reading", () => {
        // An arrival hides behind rows that read alike, and a full list has no free slot for it to show in.
        const full: [number[], number] = [[1, 1, 1, 1, 1], 5];
        const fading: [number[], number] = [[0.89, 0.89, 0.89, 1, 1], 5];
        expect(proven([full, full, fading, fading])).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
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

    it("takes what the detector finds on an empty list for no arrival when the ledger reads no row there", () => {
        const shown: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 1], 1];
        const bounds = (reading: number) =>
            proven([shown, shown, [[0.2, 0.2, 0.2, 0.2, 0.2], 0], [[0.2, 0.2, 0.2, 0.2, reading], 1]]);
        // Recorded on a carved floor: the detector found a row that read 0.34, and no loot was on screen.
        expect(bounds(0.34)).toEqual({ low: 0, high: 0 });
        expect(bounds(0.49)).toEqual({ low: 0, high: 0 });
        // Too dim for a new row, but a row all the same: it may be one that the ledger misreads.
        expect(bounds(0.5)).toEqual(nothing);
        expect(bounds(0.78)).toEqual(nothing);
        expect(bounds(0.92)).toEqual(nothing);
        expect(bounds(1)).toEqual({ low: 1, high: 1 });
        // The slot read as much before the detector found a row in it, so nothing arrived there.
        expect(proven([shown, shown, [[0.2, 0.2, 0.2, 0.2, 0.72], 0], [[0.2, 0.2, 0.2, 0.2, 0.72], 1]])).toEqual({
            low: 0,
            high: 0,
        });
    });

    it("proves nothing about a row that only the row detector finds above the rows", () => {
        const ledger = new LootBrightnessLedger();
        ledger.push(0, [0.2, 0.2, 0.2, 0.2, 1], 1);
        ledger.push(1, [0.2, 0.2, 0.2, 0.2, 1], 2);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
        // The detector found it a frame earlier and nothing else changed, so nothing arrived.
        ledger.push(2, [0.2, 0.2, 0.2, 0.2, 1], 2);
        expect(ledger.arrivalBounds(2)).toEqual({ low: 0, high: 0 });
        // In a full list of rows the ledger cannot read, an arrival would change nothing it can see.
        const unread = [0.2, 0.2, 0.2, 0.2, 0.2];
        ledger.push(3, unread, 5);
        ledger.push(4, unread, 5);
        expect(ledger.arrivalBounds(4)).toEqual({ low: 0, high: Number.POSITIVE_INFINITY });
    });

    /** What `frames`, each with its opacities and the rows the detector found, prove about `frame`. */
    function proven(frames: [number[], number][], frame = frames.length - 1) {
        const ledger = new LootBrightnessLedger();
        frames.forEach(([opacities, detectedRows], index) => {
            ledger.push(index, opacities, detectedRows);
        });
        return ledger.arrivalBounds(frame);
    }
    const nothing = { low: 0, high: Number.POSITIVE_INFINITY };

    it("reads no row where the row detector finds none, however bright the slot", () => {
        // Recorded on a white stone floor, which reads like fully shown text in every slot. A drop arrives, and the
        // detector finds that one row.
        const shown: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 1], 1];
        expect(proven([shown, shown, [[0.1, 0.57, 0.69, 0.87, 0.39], 0], [[0.86, 1.24, 1.08, 1.12, 1.02], 1]])).toEqual(
            { low: 0, high: 1 },
        );
        // Two frames later nothing arrives: the floor above the row is not that row pushed up.
        expect(
            proven([
                [[1.07, 1.02, 0.91, 0.9, 1.01], 1],
                [[1.03, 1.17, 1.18, 1.12, 1.01], 1],
            ]),
        ).toEqual({ low: 0, high: 0 });
        // Recorded: the floor above two rows could pass for a row that just started fading, which proves no arrival.
        expect(
            proven([
                [[0.73, 0.72, 0.94, 1, 0.99], 2],
                [[0.8, 1.04, 0.85, 1, 1], 2],
            ]),
        ).toEqual({ low: 0, high: 1 });
    });

    it("checks that a displaced row could still be fading when the floor moves away", () => {
        const shown: [number[], number] = [[1.18, 1.16, 1.14, 0.81, 0.98], 1];
        const floor: [number[], number] = [[1.16, 1.16, 0.96, 0.75, 0.98], 1];
        const next = (above: number): [number[], number] => [[0.62, 0.08, 0.08, above, 0.97], 1];
        const ambiguous = { low: 0, high: 1 };
        expect(proven([shown, floor])).toEqual(ambiguous);
        expect(proven([shown, floor, next(0.11)], 1)).toEqual({ low: 0, high: 0 });
        expect(proven([shown, floor, next(0.25)], 1)).toEqual(ambiguous);
        expect(proven([shown, floor, next(Number.NaN)], 1)).toEqual(nothing);
    });

    it("lets a row start fading where the detector no longer finds it", () => {
        // Recorded: a drop arrives as the oldest row starts to fade, and the detector stops finding that row.
        expect(
            proven([
                [[0.25, 0.17, 0.98, 1, 1], 3],
                [[0.24, 0.69, 1, 1, 1], 3],
            ]),
        ).toEqual({ low: 0, high: 1 });
    });

    it("does not take a reading that rose for an arrival where a slot above reads more", () => {
        // Recorded on a stone floor: bright scenery passes behind the list, and the detector finds a third row in it.
        const rows: [number[], number] = [[0.34, 0.45, 0.57, 1, 1], 2];
        expect(proven([rows, [[0.37, 0.86, 0.74, 1, 1], 3]])).toEqual({ low: 0, high: 2 });
        // With nothing brighter above it, the same reading is the top row starting to fade as a drop arrives. Rows
        // that fade alike read up to 0.1 apart.
        expect(proven([rows, [[0.37, 0.46, 0.74, 1, 1], 3]])).toEqual({ low: 1, high: 1 });
        expect(proven([rows, [[0.37, 0.83, 0.74, 1, 1], 3]])).toEqual({ low: 1, high: 2 });
        expect(proven([rows, [[0.37, 0.85, 0.74, 1, 1], 3]])).toEqual({ low: 0, high: 2 });
        // A fading row that brightens is the same.
        const fading: [number[], number] = [[0.2, 0.2, 0.2, 0.6, 1], 2];
        expect(proven([fading, [[0.2, 0.9, 0.3, 0.7, 1], 2]])).toEqual({ low: 0, high: 1 });
        expect(proven([fading, [[0.2, 0.2, 0.3, 0.7, 1], 2]])).toEqual({ low: 1, high: 1 });
    });

    it("takes rows that start fading in one frame for rows that arrived together only if they fade alike", () => {
        const rows: [number[], number] = [[0.34, 0.45, 0.57, 1, 1], 2];
        // Two drops arrive as both rows start to fade. Rows that fade alike read up to 0.1 apart.
        expect(proven([rows, [[0.37, 0.83, 0.74, 1, 1], 4]])).toEqual({ low: 2, high: 2 });
        expect(proven([rows, [[0.37, 0.85, 0.74, 1, 1], 4]])).toEqual(nothing);
        // Where the detector finds no row the reading may be scenery, so it rules nothing out: a drop may have arrived
        // as a row started to fade, was lost by the detector and reads more than it shows.
        expect(proven([rows, [[0.37, 0.85, 0.74, 1, 1], 3]])).toEqual({ low: 0, high: 2 });
        const two: [number[], number] = [[0.2, 0.2, 0.2, 1, 1], 2];
        expect(proven([two, two, [[0.2, 0.2, 0.92, 0.8, 1], 2]])).toEqual({ low: 0, high: 1 });
    });

    it("does not take a row that the detector finds for new while the ledger reads none there", () => {
        // Recorded: a drop arrives in a full list and every row moves up, the top one nearly out of sight. That the
        // detector finds it there, where the slot read less before, does not prove the arrival on its own.
        expect(
            proven([
                [[0.12, 0.79, 0.99, 1, 0.99], 4],
                [[0.47, 0.79, 0.99, 1, 0.99], 5],
            ]),
        ).toEqual({ low: 0, high: 1 });
    });

    it("does not judge a fading row where the detector no longer finds it", () => {
        // The slot may show scenery by then, so a reading that rose there contradicts nothing.
        expect(
            proven([
                [[0.2, 0.2, 0.2, 0.6, 1], 2],
                [[0.2, 0.2, 0.2, 0.7, 1], 1],
            ]),
        ).toEqual({ low: 0, high: 0 });
    });

    it("proves nothing from a fading row that scenery brightens", () => {
        // A drop would have pushed the row up, out of sight faster than rows fade. But what the slot reads is not
        // the row alone, so that no drop arrived is not proven either.
        expect(
            proven([
                [[0.2, 0.2, 0.2, 0.6, 1], 2],
                [[0.2, 0.9, 0.2, 0.7, 1], 2],
            ]),
        ).toEqual(nothing);
        // The same goes for a slot above the rows in which the detector finds a row as scenery brightens it.
        expect(
            proven([
                [[0.3, 0.4, 0.4, 1, 1], 2],
                [[0.3, 0.8, 0.55, 1, 1], 3],
            ]),
        ).toEqual(nothing);
    });

    it("drops what a frame proved when the next frame does not follow from it", () => {
        // Recorded: five rows fade, and in the middle frame bright scenery raises the top one's reading, which only
        // an arrival explains. A frame later that row would have faded out of sight faster than rows do.
        const frames: [number[], number][] = [
            [[0.41, 0.8, 1, 1, 0.99], 4],
            [[0.66, 0.71, 1, 1, 1], 5],
            [[0.19, 0.38, 0.7, 1, 1], 3],
        ];
        expect(proven(frames.slice(0, 2))).toEqual({ low: 1, high: 3 });
        expect(proven(frames, 1)).toEqual(nothing);
    });

    it("proves no more arrivals than rows are still fully shown a frame later", () => {
        const frames: [number[], number][] = [
            [[0.2, 0.2, 0.2, 0.2, 1], 1],
            [[0.2, 0.2, 1, 1, 1], 3],
            [[0.2, 0.2, 0.8, 0.8, 1], 3],
        ];
        expect(proven(frames.slice(0, 2))).toEqual({ low: 2, high: 2 });
        // A row that arrived a frame ago is not fading yet, so the two were not both new.
        expect(proven(frames, 1)).toEqual({ low: 1, high: 2 });
    });

    it("proves nothing while a row may be in a slot that cannot be measured", () => {
        const rows: [number[], number] = [[0.2, 0.2, 0.2, 1, 1], 2];
        // A drop may have pushed the top row there, where it would be starting to fade.
        expect(proven([rows, [[0.2, 0.2, Number.NaN, 1, 1], 2]])).toEqual(nothing);
        expect(proven([rows, [[Number.NaN, 0.2, 0.2, 1, 1], 2]])).toEqual({ low: 0, high: 0 });
    });

    it("counts only rows the detector found as fully shown", () => {
        const frames = [
            [0.2, 0.2, 0.2, 0.2, 1],
            [0.2, 0.2, 0.2, 0.2, 1],
            [0.2, 0.2, 0.2, 1, 1],
        ];
        expect(audit(frames, {}, [1, 1, 1])).toEqual([]);
        expect(audit(frames, {}, [1, 1, 2])).toEqual([{ kind: "missed", frame: 2, count: 1 }]);
    });

    it("does not take rows the detector lost for a frame for new ones", () => {
        const ledger = new LootBrightnessLedger();
        const shown = [0.2, 0.2, 0.2, 1, 1];
        [2, 2, 0, 2].forEach((detectedRows, frame) => {
            ledger.push(frame, shown, detectedRows);
        });
        // The slots read fully shown a frame earlier too, so nothing proves that the rows arrived, or that they did not.
        expect(ledger.arrivalBounds(3)).toEqual({ low: 0, high: 2 });
    });

    it("drops what a frame proved when the detector finds a fully shown row a frame late", () => {
        // A slot above the rows that reads fully shown where the detector finds no row is scenery, so nothing arrived.
        const frames: [number[], number][] = [
            [[0.2, 0.2, 0.2, 0.2, 1], 1],
            [[0.2, 0.2, 0.2, 0.2, 1], 1],
            [[0.2, 0.2, 0.2, 1, 1], 1],
        ];
        expect(proven(frames)).toEqual({ low: 0, high: 0 });
        expect(proven([...frames, [[0.2, 0.2, 0.2, 1, 1], 1]], 2)).toEqual({ low: 0, high: 0 });
        // Unless the detector finds a row there a frame later: then it was a row, and the drop that pushed it up.
        expect(proven([...frames, [[0.2, 0.2, 0.2, 1, 1], 2]], 2)).toEqual(nothing);
        // That row may have started to fade by then.
        expect(proven([...frames, [[0.2, 0.2, 0.2, 0.8, 1], 2]], 2)).toEqual(nothing);
        // A row that arrives a frame later, in a slot that read no row, takes nothing from what the frame proved.
        expect(proven([frames[0], frames[1], [[0.2, 0.2, 0.2, 1, 1], 2]], 1)).toEqual({ low: 0, high: 0 });
    });

    it("does not take a fading row that the detector finds again for a new one", () => {
        // A drop arrives, and the detector finds the fading row above the fully shown ones again, which it had lost.
        const frames: [number[], number][] = [
            [[0.1, 0.1, 0.75, 1, 1], 2],
            [[0.1, 0.62, 1, 1, 1], 4],
        ];
        expect(proven(frames)).toEqual({ low: 1, high: 2 });
        // A row that reads more than the slot it came from did not come from there: both rows are new.
        expect(proven([frames[0], [[0.1, 0.9, 1, 1, 1], 4]])).toEqual({ low: 2, high: 2 });
    });

    it("proves no arrival from a slot that could not be measured a frame earlier", () => {
        const shown: [number[], number] = [[0.2, 0.2, 0.2, 0.2, 1], 1];
        const unmeasured = Number.NaN;
        // The detector found nothing in the frame between, so the frame counts as measured, but the row may have been
        // there all along.
        const blind: [number[], number] = [[unmeasured, unmeasured, unmeasured, unmeasured, unmeasured], 0];
        expect(proven([shown, shown, blind, shown])).toEqual({ low: 0, high: 1 });
        expect(proven([shown, shown, [[0.2, 0.2, 0.2, 0.2, unmeasured], 0], shown])).toEqual({ low: 0, high: 1 });
        const two: [number[], number] = [[0.2, 0.2, 0.2, 1, 1], 2];
        expect(proven([two, two, blind, two])).toEqual({ low: 0, high: 2 });
        // A row the detector finds there may be new or not, even if nothing else could have arrived.
        expect(proven([shown, shown, [[0.2, 0.2, 0.2, unmeasured, 1], 1], [[0.2, 0.2, 0.2, 0.75, 0.75], 2]])).toEqual(
            nothing,
        );
        // Nor is it scenery for reading as no row at all on a list that was empty: it was not measured there either.
        expect(proven([shown, shown, blind, [[0.2, 0.2, 0.2, 0.2, 0.45], 1]])).toEqual(nothing);
    });

    it("drops what a frame proved when the next frame cannot be measured", () => {
        const ledger = new LootBrightnessLedger();
        ledger.push(0, [0.2, 0.2, 0.2, 0.2, 1], 1);
        ledger.push(1, [0.2, 0.2, 0.2, 0.2, 1], 1);
        expect(ledger.arrivalBounds(1)).toEqual({ low: 0, high: 0 });
        ledger.push(2, undefined, 1);
        expect(ledger.arrivalBounds(1)).toEqual(nothing);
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

/** Checkered scenery, with the panels the game draws behind the bottom `panels` rows. */
function sceneryWithPanels(panels: number): LootRoiFrame {
    const { width, height, bottomCenter, spacing } = profile;
    const pixels = new Uint8ClampedArray(width * height * 4);
    const top = panels > 0 ? Math.ceil(bottomCenter - (panels - 1) * spacing - spacing / 2) : height;
    for (let index = 0; index < width * height; index++) {
        const scenery = (index + Math.floor(index / width)) % 2 === 0 ? 80 : 40;
        pixels.fill(index < top * width ? scenery : Math.round(scenery * 0.4 + 63), index * 4, index * 4 + 4);
    }
    return { width, height, pixels };
}

describe("loot row panels in the ledger", () => {
    /** What is known of each frame once the next was pushed, as the tracker asks. Frames are [panels, detected rows]. */
    function boundsOf(frames: [number, number][]) {
        const ledger = new LootBrightnessLedger();
        const bounds: ReturnType<LootBrightnessLedger["arrivalBounds"]>[] = [];
        frames.forEach(([panels, detectedRows], frame) => {
            ledger.pushFrame(frame, sceneryWithPanels(panels), profile, detectedRows);
            if (frame > 0) bounds.push(ledger.arrivalBounds(frame - 1));
        });
        return bounds;
    }
    const none = { low: 0, high: 0 };

    it("allows no more arrivals on an empty list than rows have a panel", () => {
        // Scenery that the detector takes for a row, for two frames and for one.
        expect(
            boundsOf([
                [0, 0],
                [0, 1],
                [0, 1],
                [0, 0],
            ]),
        ).toEqual([undefined, none, none]);
        expect(
            boundsOf([
                [0, 0],
                [0, 1],
                [0, 0],
            ]),
        ).toEqual([undefined, none]);
        // A drop under scenery that the detector takes for two more.
        expect(
            boundsOf([
                [0, 0],
                [1, 3],
                [1, 3],
            ]),
        ).toEqual([undefined, { low: 0, high: 1 }]);
    });

    it("takes back what the panels refused when the next frame shows more rows with a panel", () => {
        // Something hid the panel's edge in the drop's first frame.
        expect(
            boundsOf([
                [0, 0],
                [0, 1],
                [1, 1],
            ]),
        ).toEqual([undefined, undefined]);
        expect(
            boundsOf([
                [0, 0],
                [1, 2],
                [2, 2],
            ]),
        ).toEqual([undefined, undefined]);
        // Fewer rows with a panel a frame later take nothing back.
        expect(
            boundsOf([
                [0, 0],
                [1, 2],
                [0, 2],
            ]),
        ).toEqual([undefined, { low: 0, high: 1 }]);
    });

    it("does not take a list for empty again when a row that had a panel shows none", () => {
        expect(
            boundsOf([
                [0, 0],
                [1, 2],
                [0, 2],
                [0, 3],
                [0, 3],
            ]),
        ).toEqual([undefined, { low: 0, high: 1 }, undefined, undefined]);
    });

    it("forgets what the panels refused once the frame has settled", () => {
        const ledger = new LootBrightnessLedger();
        [0, 1, 1, 1].forEach((detectedRows, frame) => {
            ledger.pushFrame(frame, sceneryWithPanels(0), profile, detectedRows);
        });
        expect([1, 2, 3].map((frame) => ledger.arrivalBounds(frame))).toEqual([undefined, none, none]);
    });

    it("judges rows by their panels until the first row has one", () => {
        const ledger = new LootBrightnessLedger();
        // Scenery the detector takes for a row stays for a frame, then a drop arrives next to it. With that row on
        // the list, the next rows need not be its top.
        const frames: [number, number][] = [
            [0, 0],
            [0, 1],
            [0, 1],
            [1, 2],
            [0, 3],
        ];
        const bounds = frames.map(([panels, detectedRows], frame) => {
            ledger.pushFrame(frame, sceneryWithPanels(panels), profile, detectedRows);
            return ledger.arrivalBounds(frame);
        });
        expect(bounds).toEqual([undefined, { low: 0, high: 0 }, { low: 0, high: 0 }, { low: 0, high: 1 }, undefined]);
    });

    it("does not learn the text luminance from scenery that the detector takes for a row", () => {
        // Every second frame is empty, so every frame with rows is judged.
        const learned = (panels: number, detectedRows: number) => {
            const ledger = new LootBrightnessLedger();
            for (let frame = 0; frame < 80; frame += 2) {
                ledger.pushFrame(frame, sceneryWithPanels(0), profile, 0);
                const rows = paintRows(sceneryWithPanels(panels), 1, [FULL, FULL, FULL]);
                ledger.pushFrame(frame + 1, rows, profile, detectedRows);
            }
            return ledger.textLuminance;
        };
        expect(learned(0, 1)).toBeUndefined();
        expect(learned(1, 1)).toBe(FULL);
        // A row under scenery that the detector takes for two more is text all the same.
        expect(learned(1, 3)).toBe(FULL);
    });

    it("learns the text luminance from rows it does not judge, whatever is behind them", () => {
        const ledger = new LootBrightnessLedger();
        ledger.pushFrame(0, sceneryWithPanels(0), profile, 0);
        // Frame 1 was skipped, so the rows of the frames after it are not known to be the top of the list.
        for (let frame = 2; frame < 42; frame++) {
            ledger.pushFrame(frame, paintRows(sceneryWithPanels(0), 1, [FULL, FULL, FULL]), profile, 1);
        }
        expect(ledger.textLuminance).toBe(FULL);
    });

    it("leaves rows with a panel to the tracker", () => {
        const ledger = new LootBrightnessLedger();
        ledger.pushFrame(0, sceneryWithPanels(0), profile, 0);
        ledger.pushFrame(1, sceneryWithPanels(2), profile, 2);
        expect(ledger.arrivalBounds(1)).toBeUndefined();
    });

    it("does not judge rows that were there before it saw the list empty", () => {
        const first = new LootBrightnessLedger();
        first.pushFrame(0, sceneryWithPanels(0), profile, 1);
        expect(first.arrivalBounds(0)).toBeUndefined();
        // Frame 1 was skipped, and a row may have arrived and started fading in it.
        const skipped = new LootBrightnessLedger();
        skipped.pushFrame(0, sceneryWithPanels(0), profile, 0);
        skipped.pushFrame(2, sceneryWithPanels(0), profile, 1);
        expect(skipped.arrivalBounds(2)).toBeUndefined();
    });

    it("lets the panels overrule what the readings prove", () => {
        const shown = [0.2, 0.2, 0.2, 0.2, 1];
        const empty = [0.2, 0.2, 0.2, 0.2, 0.2];
        const bounds = (panelRows?: number) => {
            const ledger = new LootBrightnessLedger();
            ledger.push(0, shown, 1);
            ledger.push(1, shown, 1);
            ledger.push(2, empty, 0);
            // Scenery as bright as text, which the detector takes for two rows.
            ledger.push(3, [0.2, 0.2, 0.2, 1, 1], 2, panelRows);
            ledger.push(4, [0.2, 0.2, 0.2, 1, 1], 2, panelRows);
            return ledger.arrivalBounds(3);
        };
        expect(bounds()).toEqual({ low: 2, high: 2 });
        expect(bounds(1)).toEqual({ low: 1, high: 1 });
        expect(bounds(0)).toEqual({ low: 0, high: 0 });
    });
});
