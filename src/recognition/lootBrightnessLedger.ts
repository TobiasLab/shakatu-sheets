import { normalLootColumn } from "./displayCapture";
import type { LootDetectionProfile, LootRoiFrame } from "./liveLoot";
import { chroma, luminance } from "./lootPixels";

// Opacity thresholds, from 132,000 frames of Korean recordings at 16 FPS. A fully shown row reads about 0.99. Its
// first fading frame reads 0.67 to 0.90, and each later frame up to 0.30 less, so it fades out of sight only from
// below 0.85. A slot without a row reads under 0.4 in all but one frame in a thousand.
const BRIGHT = 0.93;
const FADING = 0.5;
/** The least a row reads on its first fading frame. Dimmer entries next to the fully shown rows are scenery. */
const FRESH_FADE = 0.6;
/**
 * The least and most a fading row loses in a frame. In the recordings it loses 0.05 to 0.30, and reads up to 0.03
 * brighter or dimmer through noise when the frame is a repeat.
 */
const MINIMUM_FADE_STEP = 0.03;
const MAXIMUM_FADE_STEP = 0.35;
/** How far apart rows that start fading in the same frame may read. Only rows that arrived together do that. */
const TOGETHER_FADE_SPREAD = 0.1;
/**
 * How long a difference must last to be reported, in case the two counters date the same drop a few frames apart. In
 * the recordings they never did: every drop both saw has the same frame in both.
 */
const PERSISTENCE_FRAMES = 12;
/**
 * The tracker confirms a drop with the following frame, and the ledger sees each frame before the tracker does. The
 * tracker's count for a frame is therefore known once the ledger is two frames further.
 */
const SETTLE_DELAY_FRAMES = 2;
/** How many frames must agree on the text luminance before it is used: two seconds of rows at 16 FPS. */
const TEXT_LUMINANCE_FRAMES = 32;
/** How many frames with a row the text luminance is learned from: the latest minute of them at 16 FPS. */
const TEXT_LUMINANCE_WINDOW = 1024;

/** Calls `column` with the brightest unsaturated pixel and the background of each column of one row slot. */
function scanSlot(
    frame: LootRoiFrame,
    profile: LootDetectionProfile,
    slot: number,
    column: (peak: number, background: number) => void,
) {
    // The start of the item name, which every row has.
    const left = normalLootColumn(frame.width, 0.27);
    const right = normalLootColumn(frame.width, 0.55);
    const halfBand = Math.round(6 * (profile.pixelScale ?? 1));
    const band = new Uint8Array(2 * halfBand + 1);
    const center = profile.bottomCenter - (profile.maxRows - slot - 1) * profile.spacing;
    for (let x = left; x < right; x++) {
        let peak = 0;
        for (let y = center - halfBand; y <= center + halfBand; y++) {
            const offset = (y * frame.width + x) * 4;
            const value = luminance(frame.pixels, offset);
            band[y - center + halfBand] = value;
            // The chroma limit `isGlyphPixel` puts on loot text; brighter saturated pixels are scenery.
            if (value > peak && chroma(frame.pixels, offset) <= 55) peak = value;
        }
        band.sort();
        // Text covers the smaller part of a column, so the lower quartile is background.
        column(peak, band[band.length >> 2]);
    }
}

/**
 * How opaque each row slot's text is, top slot first: about 1 while a row is fully shown and falling as it fades.
 * Each column compares its brightest unsaturated pixel with the column's own background, so how bright the scenery
 * behind a row is does not change the reading. Scenery with contrast of its own can still raise a slot. NaN means too
 * little of the slot had a background dark enough to measure against. `textLuminance` is what a fully shown row
 * reads in `lootTextLuminanceSample`.
 */
export function lootRowOpacities(frame: LootRoiFrame, profile: LootDetectionProfile, textLuminance: number) {
    return Array.from({ length: profile.maxRows }, (_, slot) => {
        const opacities: number[] = [];
        let columns = 0;
        scanSlot(frame, profile, slot, (peak, background) => {
            columns += 1;
            // A background this close to the text's own luminance leaves the ratio meaningless.
            if (textLuminance - background < 40) return;
            opacities.push(Math.max(0, peak - background) / (textLuminance - background));
        });
        if (opacities.length < columns * 0.6) return Number.NaN;
        opacities.sort((a, b) => a - b);
        // Columns between glyph strokes read 0, so the slot is as opaque as its strongest third of columns.
        return opacities[Math.floor(opacities.length * 0.7)];
    });
}

/**
 * The luminance the bottom slot's strongest third of columns reach, or undefined when that is no brighter than their
 * background, as text would be. While the newest row is fully shown this is the text luminance of the capture. The
 * game draws loot text in one white, but thin strokes do not reach it, so the value depends on font and UI scale: 228
 * for the Korean font at 80% and 238 for Strong Sword at 100% in the recordings.
 */
export function lootTextLuminanceSample(frame: LootRoiFrame, profile: LootDetectionProfile) {
    const columns: { peak: number; background: number }[] = [];
    scanSlot(frame, profile, profile.maxRows - 1, (peak, background) => columns.push({ peak, background }));
    columns.sort((a, b) => a.peak - b.peak);
    const { peak, background } = columns[Math.floor(columns.length * 0.7)];
    return peak - background < 40 ? undefined : peak;
}

/** A drop one counter saw and the other did not, reported once the difference has lasted. */
export type LootLedgerEvent = {
    /** `missed`: brightness shows an arrival the tracker did not count. `phantom`: the tracker counted one without it. */
    kind: "missed" | "phantom";
    /** The frame the difference appeared in. */
    frame: number;
    count: number;
};

/** A measured frame. Rows sit at the bottom of the list: fully shown ones first, then fading ones above them. */
type Stack = {
    /** Opacity of each slot, bottom slot first. */
    opacities: number[];
    /** Fully shown rows at the bottom, each also found by the row detector. Only these can be new. */
    bright: number;
    /** Rows from the bottom up to the first slot that is neither fully shown nor fading, found by the detector or not. */
    rows: number;
    /** Bottom rows the row detector found. */
    detected: number;
};

/**
 * How "`arrived` rows arrived" fits `current`. Every row of `previous` moves up that many slots, or out of the list,
 * and stays fully shown, starts to fade or keeps fading, and the new rows below it are fully shown.
 *
 * It is contradicted when a row did what no row does: a fully shown row vanished, a fading row brightened or faded too
 * fast, or a row that both the ledger and the row detector see came from nowhere. It is unexplained when something is
 * left that could be scenery or a row the ledger misreads. Otherwise it explains the frame.
 *
 * An arrival shows somewhere unless the list is full: a reading rises, or the detector finds a row it did not find a
 * frame earlier. So a slot where neither happened holds nothing that arrived, whatever it is. A full list hides an
 * arrival behind rows that all read alike, and there a row that should be fading and holds its reading is
 * unexplained: the frame may be a repeat, or the text luminance too high and the row fully shown.
 */
function arrivalFit(previous: Stack, current: Stack, arrived: number): "explained" | "unexplained" | "contradicted" {
    const extent = Math.max(current.rows, current.detected);
    const full = extent >= current.opacities.length;
    let unexplained = false;
    let accounted = arrived;
    let dimmestStart = Number.POSITIVE_INFINITY;
    let brightestStart = 0;
    for (let row = 0; row < previous.rows && row + arrived < current.opacities.length; row++) {
        const before = previous.opacities[row];
        const after = current.opacities[row + arrived];
        if (before >= BRIGHT) {
            if (after < FRESH_FADE) return "contradicted";
            if (after < BRIGHT) {
                dimmestStart = Math.min(dimmestStart, after);
                brightestStart = Math.max(brightestStart, after);
            }
        } else if (after < FADING) {
            // Out of sight, which a row that was barely fading cannot reach in one frame.
            if (before - FADING > MAXIMUM_FADE_STEP) return "contradicted";
        } else if (after - before >= MINIMUM_FADE_STEP || before - after > MAXIMUM_FADE_STEP) {
            return "contradicted";
        } else if (full && before - after < MINIMUM_FADE_STEP) {
            unexplained = true;
        }
        accounted = row + arrived + 1;
    }
    // Rows that start fading together arrived together, and fade alike.
    if (brightestStart - dimmestStart > TOGETHER_FADE_SPREAD) return "contradicted";
    for (let slot = accounted; slot < extent; slot++) {
        const read = slot < current.rows;
        const rose = current.opacities[slot] - previous.opacities[slot] >= MINIMUM_FADE_STEP;
        if (read && rose && slot < current.detected) return "contradicted";
        if (!full && !rose && (read || slot < previous.detected)) continue;
        unexplained = true;
    }
    return unexplained ? "unexplained" : "explained";
}

/**
 * The fewest and most arrivals that `current` proves. Only a frame that some number of arrivals explains completely
 * proves anything: at most the largest such number, and at least the smallest number that is not contradicted. They
 * differ when the frames cannot tell them apart.
 */
function arrivalRange(previous: Stack, current: Stack) {
    let low: number | undefined;
    let high: number | undefined;
    for (let arrived = 0; arrived <= current.bright; arrived++) {
        const fit = arrivalFit(previous, current, arrived);
        if (fit !== "contradicted") low ??= arrived;
        if (fit === "explained") high = arrived;
    }
    return high === undefined ? { low: 0, high: Number.POSITIVE_INFINITY } : { low: low ?? 0, high };
}

/**
 * Counts loot arrivals from row brightness alone and compares them with the tracker's count.
 *
 * A new row appears fully opaque at the bottom and pushes every row up a slot, and rows fade in the order they
 * arrived. Between two frames the ledger therefore tries each number of arrivals and keeps the ones that put every
 * row in the right slot with a brightness it could have. No text is compared and no lifetime is assumed, so identical
 * drops and stretched lifetimes do not matter.
 *
 * Where several numbers of arrivals explain a frame, any of them agrees with the tracker; for example, while every
 * slot holds a fully shown row an arrival changes nothing. Where none explains it completely, the frame proves
 * nothing and any count agrees: the ledger leaves the tracker alone rather than act on a frame it may misread.
 * Across frames it could not measure, the ledger only checks that the tracker counted at least the arrivals it saw. A
 * difference in the last second before capture ends is not reported.
 *
 * The ledger learns the text luminance from the capture. A row is fully shown for most of its time on screen and then
 * reads one value, so the commonest recent reading of the newest row is that value. Until two seconds' worth of
 * frames agree on it, no frame is measured. A value that is too high for the capture makes fully shown rows read as
 * fading rows that never fade. No such row can be new, so nothing explains a frame in which one arrives.
 */
export class LootBrightnessLedger {
    private previous: Stack | undefined;
    /** Whether the frame before the next one could not be measured. True at the start, when there is none. */
    private unmeasured = true;
    private settled = 0;
    /** Tracker counts from frames that could not be measured, held for the next frame that can. */
    private carried = 0;
    private readonly arrivals = new Map<number, { low: number; high: number }>();
    private readonly counts = new Map<number, number>();
    /** Rows one counter has and the other lacks, oldest first. They are all of one kind. */
    private readonly open: { kind: LootLedgerEvent["kind"]; frame: number }[] = [];
    private readonly events: LootLedgerEvent[] = [];
    /** The latest `lootTextLuminanceSample` values of frames in which the detector found a row. */
    private readonly textSamples = new Uint8Array(TEXT_LUMINANCE_WINDOW);
    private textSamplesTaken = 0;
    /** How many of those samples have each value. */
    private readonly textSampleCounts = new Uint16Array(256);
    /** The text luminance the last frame was measured with. */
    private measuredWith: number | undefined;

    /**
     * Takes the frame the tracker is about to see as number `frame`. `detectedRows` is how many bottom rows the row
     * detector found in it.
     */
    pushFrame(frame: number, image: LootRoiFrame, profile: LootDetectionProfile, detectedRows: number) {
        const sample = detectedRows > 0 ? lootTextLuminanceSample(image, profile) : undefined;
        if (sample !== undefined) {
            const index = this.textSamplesTaken % TEXT_LUMINANCE_WINDOW;
            if (this.textSamplesTaken >= TEXT_LUMINANCE_WINDOW) this.textSampleCounts[this.textSamples[index]] -= 1;
            this.textSamples[index] = sample;
            this.textSampleCounts[sample] += 1;
            this.textSamplesTaken += 1;
        }
        const textLuminance = this.textLuminance;
        if (textLuminance !== this.measuredWith) {
            // Opacities read with another text luminance cannot be compared with these.
            this.previous = undefined;
            this.measuredWith = textLuminance;
        }
        const opacities = textLuminance === undefined ? undefined : lootRowOpacities(image, profile, textLuminance);
        this.push(frame, opacities, detectedRows);
    }

    /** The luminance of fully shown loot text in this capture: the commonest sample, once enough frames agree. */
    get textLuminance() {
        let commonest = 0;
        for (let value = 1; value < this.textSampleCounts.length; value++) {
            if (this.textSampleCounts[value] > this.textSampleCounts[commonest]) commonest = value;
        }
        return this.textSampleCounts[commonest] >= TEXT_LUMINANCE_FRAMES ? commonest : undefined;
    }

    /** `pushFrame` for opacities from `lootRowOpacities`, or none for a frame that could not be measured. */
    push(frame: number, opacities: readonly number[] | undefined, detectedRows: number) {
        const current = opacities && this.stack(opacities, detectedRows);
        if (current) {
            // The last measured frame is kept across unmeasured ones, so arrivals during them count here.
            const range = this.previous
                ? arrivalRange(this.previous, current)
                : { low: 0, high: Number.POSITIVE_INFINITY };
            // A row can arrive and fade out between measured frames.
            if (this.unmeasured) range.high = Number.POSITIVE_INFINITY;
            this.arrivals.set(frame, range);
            this.previous = current;
        }
        this.unmeasured = !current;
        while (this.settled <= frame - SETTLE_DELAY_FRAMES) this.settle(this.settled++);
    }

    /** Records that the tracker counted a new drop that first appeared in `frame`. */
    counted(frame: number) {
        // A count dated before the frames still open is compared with the oldest of them rather than lost.
        const open = Math.max(frame, this.settled);
        this.counts.set(open, (this.counts.get(open) ?? 0) + 1);
    }

    /**
     * The fewest and most rows that can have arrived in `frame`, once it was pushed and until it settles. Undefined for
     * a frame that could not be measured.
     */
    arrivalBounds(frame: number) {
        const range = this.arrivals.get(frame);
        return range && { ...range };
    }

    takeEvents() {
        return this.events.splice(0);
    }

    private stack(opacities: readonly number[], detectedRows: number): Stack | undefined {
        // Slots above the rows are compared too: rows fade out of sight there.
        if (opacities.some(Number.isNaN)) return undefined;
        const bottomFirst = [...opacities].reverse();
        let bright = 0;
        // Scenery can be as contrasty as text, so a fully shown row must also be one the row detector found.
        while (bright < detectedRows && bottomFirst[bright] >= BRIGHT) bright++;
        let rows = bright;
        // A row the detector lost for a frame is still a row, and not new when the detector finds it again.
        while (rows < bottomFirst.length && bottomFirst[rows] >= FADING) rows++;
        return { opacities: bottomFirst, bright, rows, detected: detectedRows };
    }

    private settle(frame: number) {
        const counted = this.carried + (this.counts.get(frame) ?? 0);
        const range = this.arrivals.get(frame);
        this.counts.delete(frame);
        this.carried = range === undefined ? counted : 0;
        if (range !== undefined) {
            this.arrivals.delete(frame);
            // Any count within the arrivals the frames allow agrees.
            const difference = Math.min(Math.max(counted, range.low), range.high) - counted;
            const kind = difference > 0 ? "missed" : "phantom";
            for (let rows = Math.abs(difference); rows > 0; rows--) {
                // A drop the counters date differently is one difference of each kind; the later cancels the earlier.
                if (this.open.length > 0 && this.open[this.open.length - 1].kind !== kind) this.open.pop();
                else this.open.push({ kind, frame });
            }
        }
        for (let oldest = this.open[0]; oldest && frame - oldest.frame >= PERSISTENCE_FRAMES; oldest = this.open[0]) {
            this.open.shift();
            const last = this.events[this.events.length - 1];
            if (last?.kind === oldest.kind && last.frame === oldest.frame) last.count += 1;
            else this.events.push({ ...oldest, count: 1 });
        }
    }
}
