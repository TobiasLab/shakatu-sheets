import { normalLootColumn } from "./displayCapture";
import type { LootDetectionProfile, LootRoiFrame } from "./liveLoot";
import { chroma, luminance } from "./lootPixels";
import { lootPanelRows } from "./lootRowPanel";

// Opacity thresholds, from 132,000 frames of Korean recordings at 16 FPS. A fully shown row reads about 0.99. Its
// first fading frame reads 0.67 to 0.90, and each later frame up to 0.30 less, so it fades out of sight only from
// below 0.85. A slot without a row reads under 0.4 there in all but one frame in a thousand. Over bright, speckled
// scenery, such as the stone floors of Magaia, it reads anything up to a fully shown row.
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
/** How far apart rows that fade alike may read. Rows that start fading in the same frame arrived together and do. */
const TOGETHER_FADE_SPREAD = 0.1;
/**
 * How many frames running the bottom row may hold its reading before the ledger no longer trusts a reading below fully
 * shown. A fading row falls every frame, bar a repeated frame, so a row that holds below fully shown is one the ledger
 * misreads. Frames in which the row still read as fully shown count too.
 */
const HELD_FRAMES = 4;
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

/**
 * A measured frame. Rows sit at the bottom of the list: fully shown ones first, then fading ones above them. Bright,
 * speckled scenery reads like text, and the row detector, which wants the text to stand out from the lines above and
 * below it, takes it for a row far less often than a reading does. So a slot holds a row only where the detector
 * found one.
 */
type Stack = {
    /** What each slot reads, bottom slot first: a row's opacity where there is a row, and the scenery elsewhere. */
    readings: number[];
    /** Bottom rows the row detector found. */
    detected: number;
    /** Fully shown rows at the bottom, all found by the detector. Only these can be new. */
    bright: number;
    /** Rows the detector found from the bottom up to the first that is neither fully shown nor fading. */
    rows: number;
};

/**
 * Whether a slot above `slot` reads clearly more than it does. Rows fade in the order they arrived, so a row reads no
 * more than the row below it, bar the spread of rows that fade alike. The higher reading is therefore scenery, and
 * scenery that bright can be all that `slot` reads.
 */
function outshone(stack: Stack, slot: number) {
    return stack.readings.some((above, index) => index > slot && above - stack.readings[slot] > TOGETHER_FADE_SPREAD);
}

/**
 * How "`arrived` rows arrived" fits `current`. Every row of `previous` moves up that many slots, or out of the list,
 * and stays fully shown, starts to fade or keeps fading, and the new rows below it are fully shown.
 *
 * It is contradicted when a row did what no row does: a fully shown row vanished, a fading row brightened or faded too
 * fast, or a row that both the ledger and the row detector see came from nowhere. It is unexplained when something is
 * left that could be scenery or a row the ledger misreads. It is unmeasured when a row would be in a slot that cannot
 * be measured. Otherwise it explains the frame.
 *
 * In every recording the detector finds a row for as long as it is fully shown, but it often loses the row as it
 * starts to fade and may find it again later. So a slot without a detected row that reads fully shown is scenery, a
 * row that was fully shown may be on its first fading frame there, where scenery may add to what it reads, and a
 * fading row there is out of sight. A row the detector newly finds came from nowhere only if it also reads more than
 * the slot it would have moved up from. Scenery only adds to what a slot reads, so a reading that fell too far
 * contradicts whatever the detector found.
 *
 * An arrival shows somewhere unless the list is full: a reading rises, or the detector finds a row it did not find a
 * frame earlier. So a slot where neither happened holds nothing that arrived, whatever it is. A full list hides an
 * arrival behind rows that all read alike, and there a row that should be fading and holds its reading is
 * unexplained: the frame may be a repeat, or the text luminance too high and the row fully shown.
 */
function arrivalFit(previous: Stack, current: Stack, arrived: number) {
    const full = current.detected >= current.readings.length;
    let unexplained = false;
    let accounted = arrived;
    let dimmestStart = Number.POSITIVE_INFINITY;
    let brightestStart = 0;
    for (let row = 0; row < previous.rows && row + arrived < current.readings.length; row++) {
        const slot = row + arrived;
        const before = previous.readings[row];
        const after = current.readings[slot];
        if (Number.isNaN(after)) return "unmeasured";
        if (before >= BRIGHT) {
            // The detector finds a row for as long as it is fully shown, so a slot without one that reads so is scenery.
            if (after < FRESH_FADE || (after >= BRIGHT && slot >= current.detected)) return "contradicted";
            if (after < BRIGHT && slot < current.detected) {
                dimmestStart = Math.min(dimmestStart, after);
                brightestStart = Math.max(brightestStart, after);
            }
        } else if (before - after > MAXIMUM_FADE_STEP) {
            return "contradicted";
        } else if (slot < current.detected) {
            if (after - before >= MINIMUM_FADE_STEP) {
                // A fading row does not brighten, unless it is scenery that the slot reads.
                if (!outshone(current, slot)) return "contradicted";
                unexplained = true;
            } else if (full && before - after < MINIMUM_FADE_STEP) {
                unexplained = true;
            }
        }
        accounted = slot + 1;
    }
    // Rows that start fading together arrived together, and fade alike. Only readings of detected rows are compared:
    // scenery may be all that another slot reads.
    if (brightestStart - dimmestStart > TOGETHER_FADE_SPREAD) return "contradicted";
    for (let slot = accounted; slot < current.detected; slot++) {
        const before = previous.readings[slot];
        const after = current.readings[slot];
        // Nothing shows what a slot held that could not be measured a frame earlier.
        if (!Number.isNaN(before)) {
            // A row arrives fully shown. On an empty list, what reads as no row at all is scenery or a faded row's
            // trace.
            if (previous.detected === 0 && after < FADING) continue;
            const read = slot < current.rows;
            const rose = after - before >= MINIMUM_FADE_STEP;
            // A row here was `arrived` slots lower a frame earlier, where the detector may not have found it.
            const brightened = after - previous.readings[slot - arrived] >= MINIMUM_FADE_STEP;
            if (read && rose && brightened && !outshone(current, slot)) return "contradicted";
            if (!full && !rose && (read || slot < previous.detected)) continue;
        }
        unexplained = true;
    }
    return unexplained ? "unexplained" : "explained";
}

/**
 * Whether the detector finds a row in `current` where `previous` already read a fully shown one and it found none.
 * `arrivalFit` took that slot for scenery in `previous`, so what `previous` proved does not stand.
 */
function foundLate(previous: Stack, current: Stack) {
    for (let slot = previous.detected; slot < current.detected; slot++) {
        if (previous.readings[slot] >= BRIGHT) return true;
    }
    return false;
}

/**
 * The fewest and most arrivals that `current` proves, or undefined when it proves nothing. Only a frame that some
 * number of arrivals explains completely proves anything: at most the largest such number, and at least the smallest
 * number that is not contradicted. They differ when the frames cannot tell them apart. A row that may be in a slot
 * that cannot be measured leaves nothing proven.
 */
function arrivalRange(previous: Stack, current: Stack) {
    let low: number | undefined;
    let high: number | undefined;
    for (let arrived = 0; arrived <= current.bright; arrived++) {
        const fit = arrivalFit(previous, current, arrived);
        if (fit === "unmeasured") return undefined;
        if (fit !== "contradicted") low ??= arrived;
        if (fit === "explained") high = arrived;
    }
    return high === undefined ? undefined : { low: low ?? 0, high };
}

/**
 * Counts loot arrivals from row brightness alone and compares them with the tracker's count.
 *
 * A new row appears fully opaque at the bottom and pushes every row up a slot, and rows fade in the order they
 * arrived. Between two frames the ledger therefore tries each number of arrivals and keeps the ones that put every
 * row in the right slot with a brightness it could have. No text is compared and no lifetime is assumed, so identical
 * drops and stretched lifetimes do not matter.
 *
 * Bright, speckled scenery reads like text, so a row is only where the row detector finds one. What a frame proves is
 * kept only if the next frame can be explained too, and only as far as the rows that arrived are still fully shown
 * then: scenery that was taken for a row rarely behaves like one for two frames. It is also dropped when the detector
 * finds a row a frame late where a slot already read fully shown, because the frame was then judged without that row.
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
 * fading rows that never fade, and an arrival among them can pass for no arrival. So a frame proves something only
 * while the ledger demonstrably reads rows: it read a fully shown row in two frames running, and since then no bottom
 * row below fully shown had held its reading for `HELD_FRAMES` frames, as only a fully shown row holds.
 *
 * Apart from the readings, rows that the detector finds on a list that was empty are held to the panel the game draws
 * behind every row: no more of them can have arrived than `lootPanelRows` allows in that frame and the next. That
 * needs no text luminance, so it also holds before one is learned and where the scenery is as bright as the text.
 * Where the readings prove an arrival that the panels refuse, the panels decide what the tracker counts and the
 * difference is reported as a missed drop.
 */
export class LootBrightnessLedger {
    private previous: Stack | undefined;
    /** Slot a fully shown row would have faded into if the last frame had one arrival instead of none. */
    private displacedSlot: number | undefined;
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
    /** Whether the ledger demonstrably reads rows with that text luminance. */
    private readsRows = false;
    /** How many frames running the bottom row has held its reading. */
    private held = 0;
    /** The last frame without a row: the row detector found none, or none that has a panel. */
    private emptyFrame: number | undefined;
    /** By frame, how many rows the panels behind loot rows allow, where that is fewer than the detector found. */
    private readonly panelRows = new Map<number, number>();

    /**
     * Takes the frame the tracker is about to see as number `frame`. `detectedRows` is how many bottom rows the row
     * detector found in it.
     */
    pushFrame(frame: number, image: LootRoiFrame, profile: LootDetectionProfile, detectedRows: number) {
        // Rows on a list that was empty are the top of the list, where the panel behind a row ends in a visible edge.
        // So are those of the frame after, which shows whether that frame's verdict holds.
        const topOfList = this.emptyFrame === frame - 1 || this.panelRows.has(frame - 1);
        const panelRows = detectedRows > 0 && topOfList ? lootPanelRows(image, profile, detectedRows) : undefined;
        // Scenery that the detector takes for rows is no text to learn from.
        const sample = detectedRows > 0 && panelRows !== 0 ? lootTextLuminanceSample(image, profile) : undefined;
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
            this.readsRows = false;
        }
        const opacities = textLuminance === undefined ? undefined : lootRowOpacities(image, profile, textLuminance);
        this.push(frame, opacities, detectedRows, panelRows);
    }

    /** The luminance of fully shown loot text in this capture: the commonest sample, once enough frames agree. */
    get textLuminance() {
        let commonest = 0;
        for (let value = 1; value < this.textSampleCounts.length; value++) {
            if (this.textSampleCounts[value] > this.textSampleCounts[commonest]) commonest = value;
        }
        return this.textSampleCounts[commonest] >= TEXT_LUMINANCE_FRAMES ? commonest : undefined;
    }

    /**
     * `pushFrame` for opacities from `lootRowOpacities`, or none for a frame that could not be measured. `panelRows`
     * is how many of the detected rows `lootPanelRows` allows, for rows on a list that was empty a frame or two ago.
     */
    push(frame: number, opacities: readonly number[] | undefined, detectedRows: number, panelRows = detectedRows) {
        // What the panels refused a frame ago stands only if they allow no more rows now: one frame in which
        // something hides a panel edge must not cost a drop.
        if (panelRows > (this.panelRows.get(frame - 1) ?? panelRows)) this.panelRows.delete(frame - 1);
        const onEmptyList = this.emptyFrame === frame - 1;
        if (onEmptyList && panelRows < detectedRows) this.panelRows.set(frame, panelRows);
        // A list of nothing but scenery is as empty as one the detector finds no rows in.
        if (detectedRows === 0 || (onEmptyList && panelRows === 0)) this.emptyFrame = frame;
        const current = opacities && this.stack(opacities, detectedRows);
        // The last measured frame is kept across unmeasured ones, so arrivals during them count here.
        const previous = this.previous;
        let proven: { low: number; high: number } | undefined;
        let late = false;
        if (current && previous) {
            if (this.readsRowsIn(previous, current)) proven = arrivalRange(previous, current);
            late = foundLate(previous, current);
        }
        // What the frame before proved stands only if this frame can be explained too, and the detector found every
        // fully shown row in time. A row that arrived is still fully shown a frame later.
        const before = this.arrivals.get(frame - 1);
        if (before && (!proven || late)) this.arrivals.set(frame - 1, { low: 0, high: Number.POSITIVE_INFINITY });
        else if (before && current) {
            before.low = Math.min(before.low, current.bright);
            // A row pushed up just as it started fading can escape detection, but cannot fade away in two frames.
            // If nothing else moved it, the next frame must still show at least its second fading step.
            if (
                proven?.high === 0 &&
                this.displacedSlot !== undefined &&
                current.readings[this.displacedSlot] < FRESH_FADE - MAXIMUM_FADE_STEP
            )
                before.high = 0;
        }
        this.displacedSlot = undefined;
        if (
            previous &&
            current &&
            !this.unmeasured &&
            proven?.low === 0 &&
            proven.high === 1 &&
            previous.bright === current.detected &&
            current.detected < current.readings.length
        ) {
            this.displacedSlot = current.detected;
        }
        if (current) {
            const range = proven ?? { low: 0, high: Number.POSITIVE_INFINITY };
            // A row can arrive and fade out between measured frames.
            if (this.unmeasured) range.high = Number.POSITIVE_INFINITY;
            this.arrivals.set(frame, range);
            this.previous = current;
        }
        this.unmeasured = !current;
        while (this.settled <= frame - SETTLE_DELAY_FRAMES) this.settle(this.settled++);
    }

    /**
     * Whether the ledger demonstrably reads rows in `current`: it read a fully shown row in two frames running, and
     * since then no bottom row below fully shown had held its reading for `HELD_FRAMES` frames.
     */
    private readsRowsIn(previous: Stack, current: Stack) {
        const holds = current.rows > 0 && Math.abs(current.readings[0] - previous.readings[0]) < MINIMUM_FADE_STEP;
        this.held = holds ? this.held + 1 : 0;
        if (current.bright > 0 && previous.bright > 0) this.readsRows = true;
        else if (this.held >= HELD_FRAMES) this.readsRows = false;
        return this.readsRows;
    }

    /** Records that the tracker counted a new drop that first appeared in `frame`. */
    counted(frame: number) {
        // A count dated before the frames still open is compared with the oldest of them rather than lost.
        const open = Math.max(frame, this.settled);
        this.counts.set(open, (this.counts.get(open) ?? 0) + 1);
    }

    /**
     * The fewest and most rows that can have arrived in `frame`, once it was pushed and until it settles. Undefined for
     * a frame that could not be measured, unless its rows lack a panel.
     */
    arrivalBounds(frame: number) {
        const range = this.arrivals.get(frame);
        const panel = this.panelRows.get(frame);
        if (panel === undefined) return range && { ...range };
        return {
            low: Math.min(range?.low ?? 0, panel),
            high: Math.min(range?.high ?? Number.POSITIVE_INFINITY, panel),
        };
    }

    takeEvents() {
        return this.events.splice(0);
    }

    private stack(opacities: readonly number[], detectedRows: number): Stack | undefined {
        const readings = [...opacities].reverse();
        if (readings.slice(0, detectedRows).some(Number.isNaN)) return undefined;
        let bright = 0;
        while (bright < detectedRows && readings[bright] >= BRIGHT) bright++;
        let rows = bright;
        while (rows < detectedRows && readings[rows] >= FADING) rows++;
        return { readings, detected: detectedRows, bright, rows };
    }

    private settle(frame: number) {
        const counted = this.carried + (this.counts.get(frame) ?? 0);
        const range = this.arrivals.get(frame);
        this.panelRows.delete(frame);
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
