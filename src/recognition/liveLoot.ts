import { normalLootColumn } from "./displayCapture";
import { type LootRowAppearance, lootRowAppearances } from "./lootArrival";
import { LootBrightnessLedger, type LootLedgerEvent } from "./lootBrightnessLedger";
import type { LootSampleFps } from "./lootCaptureTiming";
import type { LootFont } from "./lootFont";
import { chroma, isGlyphPixel, luminance } from "./lootPixels";
import { type LootQuantityGlyphs, locateLootQuantity, lootQuantityDistance } from "./lootQuantity";
import { analyzeLootReadings } from "./lootReadings";
import { LootRowTracker, selectLootOcrObservations } from "./lootRowTracker";

export type LootRoiFrame = {
    width: number;
    height: number;
    pixels: Uint8ClampedArray;
    sample?: { captureToken: number; collectionPath: string; batchId: number };
    captureBatch?: { captureToken: number; batchId: number };
};

export type LootDetectionProfile = {
    width: number;
    height: number;
    maxRows: number;
    bottomCenter: number;
    spacing: number;
    rowThreshold: number;
    pixelScale?: 1 | 1.25;
};

export type LootFingerprint = {
    full: Uint8Array;
    quantity: Uint8Array;
    textGap?: number;
    ocrExtent?: number;
    digits?: LootQuantityGlyphs;
};

export type LootRowObservation<TFingerprint = LootFingerprint> = {
    slot: number;
    centerY: number;
    score: number;
    quality?: number;
    fingerprint: TFingerprint;
};

export type LootDetectedRows<TFingerprint = LootFingerprint> = {
    count: number;
    appearances?: LootRowAppearance[];
    weakBottom?: boolean;
    strength: number;
    fingerprint?: TFingerprint;
    fingerprints: TFingerprint[];
    observations: LootRowObservation<TFingerprint>[];
};

export type LootTrack<TFingerprint = LootFingerprint> = {
    id: string;
    firstFrame: number;
    baseline: boolean;
    observations: Array<LootRowObservation<TFingerprint> & { frame: number }>;
};

type LootRecognitionResult = {
    eventId: string;
    firstFrame: number;
    selectedFrames: number[];
    itemName: string | null;
    quantity: number | null;
};

type LiveLootEventResultBase = LootRecognitionResult & {
    capture?: LootReviewCapture;
    quantitySuggestion?: LootQuantitySuggestion;
    learnedQuantity?: boolean;
    status: "recognized" | "ignored" | "withheld" | "failed";
    reason:
        | null
        | "insufficient-observations"
        | "item-not-recognized"
        | "quantity-not-recognized"
        | "consensus-withheld"
        | "ocr-failure";
};

export type LiveLootEventResult =
    | (LiveLootEventResultBase & {
          status: "recognized";
          reason: null;
          itemName: string;
          quantity: number;
      })
    | (LiveLootEventResultBase & {
          status: "ignored";
          reason: null;
          itemName: string;
          quantity: null;
      })
    | (LiveLootEventResultBase & {
          status: "withheld";
          reason:
              | "insufficient-observations"
              | "item-not-recognized"
              | "quantity-not-recognized"
              | "consensus-withheld";
          itemName: null;
          quantity: null;
      })
    | (LiveLootEventResultBase & {
          status: "failed";
          reason: "ocr-failure";
          itemName: null;
          quantity: null;
      });

export type LiveLootOverflowSummary = {
    eventId: null;
    firstFrame: number;
    selectedFrames: [];
    itemName: null;
    quantity: null;
    status: "dropped";
    reason: "backpressure-summary" | "result-overflow-summary" | "mixed-overflow-summary";
    count: number;
    backpressureCount: number;
    resultOverflowCount: number;
    firstEventId: string;
    lastEventId: string;
    lastFrame: number;
};

export type LiveLootRecognitionResult = LiveLootEventResult | LiveLootOverflowSummary;

export type LootOcrPass = {
    threshold: 130 | 150 | 170;
    scale: 2 | 4;
    region: "line" | "quantity";
    text: string;
};

export type LiveLootOcrFrame = {
    eventId?: string;
    frame: number;
    roi: LootRoiFrame;
    observation: LootRowObservation<LootFingerprint>;
    bounds?: LootOcrBounds;
    textColor?: "white" | "gold";
    diagnostics?: { passes: LootOcrPass[] };
};

export type LootQuantitySuggestion = { quantity: number | null; itemName: string | null; automatic: boolean };
export type LootReviewCapture = LootRoiFrame & {
    bounds?: LootOcrBounds;
    quantityBounds?: LootOcrBounds;
    itemBounds?: LootOcrBounds;
    originalText?: string;
    sourceFrame?: LootFrameEvidence;
    ocrFrames?: LootFrameEvidence[];
};

export type LootFrameEvidence = {
    frame: number;
    captureToken: number | null;
    batchId: number | null;
    roiWidth: number;
    roiHeight: number;
    quantityBounds: LootOcrBounds | null;
    itemBounds?: LootOcrBounds | null;
    readings: string[];
    passes: LootOcrPass[];
};

function frameEvidence(frame: LiveLootOcrFrame, readings: readonly string[] = []): LootFrameEvidence {
    const batch = frame.roi.captureBatch ?? frame.roi.sample;
    return {
        frame: frame.frame,
        captureToken: batch?.captureToken ?? null,
        batchId: batch?.batchId ?? null,
        roiWidth: frame.roi.width,
        roiHeight: frame.roi.height,
        quantityBounds: frame.observation.fingerprint.digits
            ? { ...frame.observation.fingerprint.digits.bounds }
            : null,
        ...(frame.observation.fingerprint.digits?.itemBounds
            ? { itemBounds: { ...frame.observation.fingerprint.digits.itemBounds } }
            : {}),
        readings: readings.slice(0, 3).map((text) => text.slice(0, 512)),
        passes: (frame.diagnostics?.passes ?? [])
            .slice(0, 9)
            .map((pass) => ({ ...pass, text: pass.text.slice(0, 512) })),
    };
}

/** Copy only the item row; never retain the full capture buffer for review. */
export function copyLootReviewCapture(frame: LiveLootOcrFrame): LootReviewCapture {
    const { roi, observation } = frame;
    const top = Math.max(0, Math.floor(frame.bounds?.top ?? observation.centerY - 24));
    const bottom = Math.min(roi.height, Math.ceil(frame.bounds?.bottom ?? observation.centerY + 24));
    const height = Math.max(1, bottom - top);
    const digits = observation.fingerprint.digits?.bounds;
    const item = observation.fingerprint.digits?.itemBounds;
    return {
        width: roi.width,
        height,
        sourceFrame: frameEvidence(frame),
        quantityBounds:
            digits && digits.top >= top && digits.bottom <= bottom
                ? { ...digits, top: digits.top - top, bottom: digits.bottom - top }
                : undefined,
        ...(item && item.top >= top && item.bottom <= bottom
            ? { itemBounds: { ...item, top: item.top - top, bottom: item.bottom - top } }
            : {}),
        pixels: roi.pixels.slice(top * roi.width * 4, (top + height) * roi.width * 4),
        bounds: {
            left: frame.bounds?.left ?? normalLootColumn(roi.width, 0.25),
            right: frame.bounds?.right ?? roi.width,
            top: frame.bounds ? 0 : Math.max(0, observation.centerY - 12 - top),
            bottom: frame.bounds ? height : Math.min(height, observation.centerY + 12 - top),
        },
    };
}

export type LootOcrBounds = { left: number; right: number; top: number; bottom: number };

export type LiveLootOcrReader = (
    frames: readonly LiveLootOcrFrame[],
    signal: AbortSignal,
) => Promise<readonly (readonly string[])[]>;

export const NORMAL_LOOT_OCR_SELECTION = { windowFrames: 6, maximumFrameCount: 5 } as const;

/**
 * How many selected frames may settle a normal drop on their own: when all their readings agree, the remaining frames go
 * unread. Checked on Korean recordings, where a third frame never changed such a result; Strong Sword is unreplayed.
 */
export const NORMAL_LOOT_OCR_AGREEMENT_FRAMES = 2;

export type LootOcrSelectionOptions = {
    windowFrames?: number;
    frameStep?: number;
    maximumFrameCount?: number;
    frameCount?: number;
    delayFrames?: number;
};

export type LiveLootFrameAnalyzer = (frame: LootRoiFrame) => LootDetectedRows<LootFingerprint>;

export type LiveLootCoordinatorOptions = {
    font?: LootFont;
    sampleFps?: LootSampleFps;
    profile: LootDetectionProfile;
    dictionary: readonly string[];
    /** Items whose drops are reported as ignored instead of withheld; see `analyzeLootReadings`. */
    ignoredItems?: readonly string[];
    readText: LiveLootOcrReader;
    suggestQuantity?: (
        frames: readonly LiveLootOcrFrame[],
        readings: readonly (readonly string[])[],
    ) => LootQuantitySuggestion | undefined;
    /** Must complete synchronously. Returned thenables are treated as callback errors and are not awaited. */
    onResult: (result: LiveLootRecognitionResult) => void;
    /**
     * Audits the tracker against a brightness-only arrival count and reports lasting differences. It never changes
     * results, and anything it throws is ignored. Only the default analyzer at 16 FPS is audited.
     */
    onLedgerEvent?: (event: LootLedgerEvent) => void;
    /**
     * Keeps the tracker's count of new rows within what row brightness proves: it counts rows the tracker missed, such
     * as identical drops that scrolled the list, and drops rows it counted without an arrival, such as fading rows
     * counted again. Like the audit, it needs the default analyzer at 16 FPS.
     */
    correctArrivals?: boolean;
    /**
     * Reads this many of the selected frames first and leaves the rest unread when every reading names the same item
     * and quantity, saving OCR passes. A later frame can then no longer veto that result.
     */
    ocrAgreementFrames?: number;
    maxPendingOcrJobs?: number;
    maxPendingResults?: number;
    retainedFrameCount?: number;
    analyzeFrame?: LiveLootFrameAnalyzer;
    ocrSelection?: Omit<LootOcrSelectionOptions, "frameStep">;
    ocrBounds?: LootOcrBounds;
    ocrTextColor?: "white" | "gold";
    eventIdPrefix?: string;
    /** Clock for `oldestOcrJobWaitMs`, in milliseconds. */
    now?: () => number;
};

export type FingerprintDistance<TFingerprint> = (
    left: TFingerprint | undefined,
    right: TFingerprint | undefined,
) => number;

function validateProfile(profile: LootDetectionProfile) {
    if (
        ![profile.width, profile.height, profile.maxRows, profile.bottomCenter, profile.spacing].every(
            (value) => Number.isInteger(value) && value > 0,
        ) ||
        !Number.isFinite(profile.rowThreshold) ||
        profile.rowThreshold < 0 ||
        (profile.pixelScale !== undefined && profile.pixelScale !== 1 && profile.pixelScale !== 1.25)
    ) {
        throw new Error("Loot detection profile values are invalid.");
    }
    const topCenter = profile.bottomCenter - (profile.maxRows - 1) * profile.spacing;
    const margin = Math.round(9 * (profile.pixelScale ?? 1));
    if (topCenter < margin || profile.bottomCenter > profile.height - margin - 1) {
        throw new Error("Loot detection row geometry exceeds the ROI bounds.");
    }
}

function rowScore(frame: LootRoiFrame, centerY: number, rowThreshold: number, scale: number) {
    const { width, pixels } = frame;
    const stride = width * 4;
    const halfBand = Math.round(6 * scale);
    const edge = Math.round(2 * scale);
    let score = 0;
    let textScore = 0;
    let outlined = 0;
    let bright = 0;
    let surrounding = 0;
    let surroundingRows = 0;
    const left = normalLootColumn(width, 0.22);
    const right = normalLootColumn(width, 0.96);
    const textLeft = normalLootColumn(width, 0.27);
    const textRight = normalLootColumn(width, 0.58);
    for (let y = centerY - halfBand; y <= centerY + halfBand; y += 1) {
        for (let x = left; x < right; x += 1) {
            const offset = y * stride + x * 4;
            if (!isGlyphPixel(pixels, width, offset, false, scale)) continue;
            score += 1;
            if (x < textLeft || x >= textRight || !isGlyphPixel(pixels, width, offset, true, scale)) continue;
            textScore += 1;
            // The dark outline touches the lettering. Speckled stone can pass the wider glyph test.
            const darkest = Math.min(
                luminance(pixels, offset - 4),
                luminance(pixels, offset + 4),
                luminance(pixels, offset - stride),
                luminance(pixels, offset + stride),
            );
            const light = luminance(pixels, offset);
            if (light - darkest >= 100) outlined += 1;
            if (light >= 180) bright += 1;
        }
    }
    for (const delta of [-9, -8, 8, 9]) {
        const y = centerY + Math.round(delta * scale);
        if (y < edge || y >= frame.height - edge) continue;
        surroundingRows += 1;
        for (let x = textLeft; x < textRight; x += 1) {
            if (isGlyphPixel(pixels, width, y * stride + x * 4, true, scale)) surrounding += 1;
        }
    }
    // Compare the start of the text with its margins, away from the icon and exposed scenery.
    const hasText =
        textScore >= Math.max(1, rowThreshold / 4) &&
        textScore * surroundingRows >= surrounding * (2 * halfBand + 1) * 1.5;
    return { score: hasText ? score : 0, surrounding, outlined, bright };
}

function rowFingerprint(frame: LootRoiFrame, centerY: number, scale: number, font: LootFont): LootFingerprint {
    const halfBand = Math.round(6 * scale);
    const left = normalLootColumn(frame.width, 0.27);
    const right = normalLootColumn(frame.width, 0.96);
    const quantityLeft = normalLootColumn(frame.width, 0.58);

    function project(startX: number, maximumChroma = 25) {
        const projection = new Uint8Array(right - startX);
        for (let x = startX; x < right; x += 1) {
            let brightPixels = 0;
            for (let y = centerY - halfBand; y <= centerY + halfBand; y += 1) {
                const offset = (y * frame.width + x) * 4;
                if (
                    luminance(frame.pixels, offset) >= 150 &&
                    chroma(frame.pixels, offset) <= maximumChroma &&
                    isGlyphPixel(frame.pixels, frame.width, offset, false, scale)
                )
                    brightPixels += 1;
            }
            projection[x - startX] = brightPixels;
        }
        return projection;
    }

    const full = project(left);
    return {
        full,
        quantity: full.slice(quantityLeft - left),
        textGap: Math.round(8 * scale),
        ...(font === "strong-sword" ? { ocrExtent: lootTextExtent(project(left, 55), Math.round(8 * scale)) } : {}),
        digits: locateLootQuantity(frame, centerY, full, scale, font),
    };
}

export function analyzeLootRoiFrame(
    frame: LootRoiFrame,
    profile: LootDetectionProfile,
    font: LootFont = "korean",
    recentInterference = false,
    sampleFps: LootSampleFps = 16,
): LootDetectedRows<LootFingerprint> & { interference: boolean } {
    validateProfile(profile);
    if (frame.width !== profile.width || frame.height !== profile.height) {
        throw new Error(`Loot ROI must be ${profile.width}x${profile.height} pixels.`);
    }
    if (frame.pixels.length !== frame.width * frame.height * 4) {
        throw new Error("Loot ROI pixels must be tightly packed RGBA data.");
    }

    const scale = profile.pixelScale ?? 1;
    const bands = Array.from({ length: profile.maxRows }, (_, slot) =>
        rowScore(
            frame,
            profile.bottomCenter - (profile.maxRows - slot - 1) * profile.spacing,
            profile.rowThreshold,
            scale,
        ),
    );
    // Project the four blank lines per slot onto the text bands. Two rows' worth of glyphs
    // outside the text is evidence that the background itself can pass the detector.
    const marginPixels = bands.reduce((sum, band) => sum + band.surrounding, 0);
    const bandHeight = 2 * Math.round(6 * scale) + 1;
    const projectedNoise = (marginPixels * bandHeight) / 4;
    const interference = projectedNoise >= 2 * profile.rowThreshold;
    const minimumOutline = (profile.rowThreshold * 3) / 8;
    const bottom = bands[profile.maxRows - 1];
    const scores = bands.map(({ score, outlined, bright }, slot) => {
        if (interference || recentInterference) return outlined >= minimumOutline ? score : 0;
        // At 8 FPS the old top row may fade below this cutoff before it confirms the scroll.
        if (slot === profile.maxRows - 1 || (sampleFps === 8 && projectedNoise < minimumOutline)) return score;
        // Allow older rows to fade as long as the lettering still stands out from the margins.
        return Math.max(outlined, bright) >= Math.min(minimumOutline, projectedNoise) ? score : 0;
    });
    let count = 0;
    for (let slot = profile.maxRows - 1; slot >= 0 && scores[slot] >= profile.rowThreshold; slot -= 1) count += 1;
    const fingerprints = Array.from({ length: count }, (_, index) =>
        rowFingerprint(frame, profile.bottomCenter - (count - index - 1) * profile.spacing, scale, font),
    );
    const observations: LootRowObservation<LootFingerprint>[] = [];
    for (let slot = profile.maxRows - count; slot < profile.maxRows; slot += 1) {
        observations.push({
            slot,
            centerY: profile.bottomCenter - (profile.maxRows - slot - 1) * profile.spacing,
            score: scores[slot],
            quality:
                fingerprints[slot - (profile.maxRows - count)].full.reduce((sum, value) => sum + value, 0) /
                scores[slot],
            fingerprint: fingerprints[slot - (profile.maxRows - count)],
        });
    }

    return {
        interference,
        weakBottom: Math.max(bottom.outlined, bottom.bright) < minimumOutline,
        appearances: count > 0 ? lootRowAppearances(frame, profile) : undefined,
        count,
        strength: scores.slice(profile.maxRows - count).reduce((total, score) => total + score, 0),
        fingerprint: fingerprints[count - 1],
        fingerprints,
        observations,
    };
}

function lootTextExtent(projection: Uint8Array, textGap = 8) {
    let seenGlyph = false;
    let gap = 0;
    for (let index = 0; index < projection.length; index += 1) {
        if (projection[index] > 0) {
            seenGlyph = true;
            gap = 0;
        } else if (seenGlyph && ++gap >= textGap) {
            return index + 1;
        }
    }
    return projection.length;
}

export function lootFingerprintDistance(left: LootFingerprint | undefined, right: LootFingerprint | undefined) {
    if (!left || !right) return 0;

    // Use either row's trailing whitespace to exclude scenery. Include the gap itself so an extra quantity digit
    // still changes identity (for example x 9 versus x 90).
    const extent = Math.min(lootTextExtent(left.full, left.textGap), lootTextExtent(right.full, right.textGap));
    function cosineDistance(leftProjection: Uint8Array, rightProjection: Uint8Array, length: number) {
        if (leftProjection.length !== rightProjection.length) return 1;
        let dot = 0;
        let leftLength = 0;
        let rightLength = 0;
        for (let index = 0; index < length; index += 1) {
            dot += leftProjection[index] * rightProjection[index];
            leftLength += leftProjection[index] ** 2;
            rightLength += rightProjection[index] ** 2;
        }
        if (leftLength === 0 || rightLength === 0) return leftLength === rightLength ? 0 : 1;
        return 1 - dot / Math.sqrt(leftLength * rightLength);
    }

    return Math.max(
        cosineDistance(left.full, right.full, extent),
        cosineDistance(left.quantity, right.quantity, Math.max(0, extent - (left.full.length - left.quantity.length))),
    );
}

function lootQuantityIdentityDistance(left: LootFingerprint | undefined, right: LootFingerprint | undefined) {
    if (!left?.digits || !right?.digits) return 0;
    // Fading erases strokes across the whole row. Only compare digit shapes while the name has stable ink.
    const nameExtent = Math.min(left.full.length - left.quantity.length, right.full.length - right.quantity.length);
    const leftInk = left.full.subarray(0, nameExtent).reduce((sum, value) => sum + value, 0);
    const rightInk = right.full.subarray(0, nameExtent).reduce((sum, value) => sum + value, 0);
    if (Math.min(leftInk, rightInk) < Math.max(leftInk, rightInk) * 0.9) return 0;
    return lootQuantityDistance(left.digits, right.digits);
}

export function lootRowIdentityDistance(left: LootFingerprint | undefined, right: LootFingerprint | undefined) {
    const projectionDistance = lootFingerprintDistance(left, right);
    // Do not let a small, noisy digit crop displace a near-identical whole-row match.
    return projectionDistance <= 0.01
        ? projectionDistance
        : Math.max(projectionDistance, lootQuantityIdentityDistance(left, right));
}

const defaultRetainedFrameCount = 4;
const defaultMaxPendingResults = 16;

type LootResultMetadata = {
    eventId: string;
    firstFrame: number;
    selectedFrames: number[];
};

type LootOcrDelivery = LootResultMetadata & {
    activeFrames?: LiveLootOcrFrame[];
    kind: "ocr";
    frames: LiveLootOcrFrame[];
    generation: number;
    counted: boolean;
    queuedAt: number;
};

type LootResultDelivery = {
    kind: "result";
    result: LiveLootEventResult;
    generation: number;
};

type LootSummaryDelivery = {
    kind: "summary";
    result: LiveLootOverflowSummary;
    generation: number;
};

type LootDelivery = LootOcrDelivery | LootResultDelivery | LootSummaryDelivery;

export class LiveLootCoordinator {
    private readonly tracker: LootRowTracker<LootFingerprint>;
    private readonly ledger: LootBrightnessLedger | undefined;
    private readonly frames = new Map<number, LootRoiFrame>();
    private readonly candidates = new Set<LootTrack<LootFingerprint>>();
    private readonly deliveries: LootDelivery[] = [];
    private readonly abortController = new AbortController();
    private readonly analyzeFrame: LiveLootFrameAnalyzer;
    private readonly ocrSelection: LootOcrSelectionOptions;
    private readonly ocrFrameCount: number;
    private pendingSummary: LootSummaryDelivery | undefined;
    private activeOcrDelivery: LootOcrDelivery | undefined;
    private state: "active" | "finishing" | "finished" | "stopped" = "active";
    private nextFrame = 0;
    private pendingOcrJobs = 0;
    private pendingResultEntries = 0;
    private draining = false;
    private deliveringCallback = false;
    private generation = 0;
    private finishPromise: Promise<void> | undefined;
    private finishResolve: (() => void) | undefined;
    private finishReject: ((reason?: unknown) => void) | undefined;
    private finishSettled = false;
    private callbackFailed = false;
    private callbackError: unknown;
    private finishFailed = false;
    private finishError: unknown;

    constructor(private readonly options: LiveLootCoordinatorOptions) {
        validateProfile(options.profile);
        const maxPendingOcrJobs = options.maxPendingOcrJobs ?? 2;
        const maxPendingResults = options.maxPendingResults ?? defaultMaxPendingResults;
        const sampleFps = options.sampleFps ?? 8;
        if (sampleFps !== 8 && sampleFps !== 16) throw new Error("Loot sampling must be 8 or 16 FPS.");
        const frameStep = sampleFps / 8;
        const windowFrames = options.ocrSelection?.windowFrames ?? options.ocrSelection?.frameCount ?? 3;
        const observationWindow = (windowFrames - 1) * frameStep + 1;
        const retainedFrameCount =
            options.retainedFrameCount ?? Math.max(defaultRetainedFrameCount * frameStep, observationWindow + 1);
        const ocrFrameCount = options.ocrSelection?.frameCount ?? 3;
        const maximumFrameCount = options.ocrSelection?.maximumFrameCount ?? ocrFrameCount;
        if (
            !Number.isInteger(maximumFrameCount) ||
            maximumFrameCount < ocrFrameCount ||
            maximumFrameCount > Math.min(windowFrames, 5)
        ) {
            throw new Error(
                "Maximum selected OCR frames must cover the minimum and fit within the window (at most five).",
            );
        }
        const delayFrames = (options.ocrSelection?.delayFrames ?? 1) * frameStep;
        if (!Number.isInteger(maxPendingOcrJobs) || maxPendingOcrJobs < 1) {
            throw new Error("Maximum pending loot OCR jobs must be a positive integer.");
        }
        if (!Number.isInteger(retainedFrameCount) || retainedFrameCount < defaultRetainedFrameCount) {
            throw new Error(`Retained loot frame count must be at least ${defaultRetainedFrameCount}.`);
        }
        if (!Number.isInteger(maxPendingResults) || maxPendingResults < 1) {
            throw new Error("Maximum pending loot results must be a positive integer.");
        }
        if (
            options.ocrAgreementFrames !== undefined &&
            (!Number.isInteger(options.ocrAgreementFrames) || options.ocrAgreementFrames < 2)
        ) {
            throw new Error("Loot OCR agreement must cover at least two frames.");
        }
        if (!Number.isInteger(ocrFrameCount) || ocrFrameCount < 2) {
            throw new Error("Loot OCR frame count must be an integer of at least two for temporal consensus.");
        }
        if (!Number.isInteger(delayFrames) || delayFrames < 0) {
            throw new Error("Loot OCR frame delay must be a non-negative integer.");
        }
        if (!Number.isInteger(windowFrames) || windowFrames < ocrFrameCount || windowFrames > 6) {
            throw new Error("Loot OCR selection window must cover its frame count and contain at most six frames.");
        }
        if (retainedFrameCount < observationWindow + 1) {
            throw new Error("Retained loot frame count must cover selected OCR frames and birth confirmation.");
        }
        const bounds = options.ocrBounds;
        if (
            bounds &&
            (!Number.isInteger(bounds.left) ||
                !Number.isInteger(bounds.right) ||
                !Number.isInteger(bounds.top) ||
                !Number.isInteger(bounds.bottom) ||
                bounds.left < 0 ||
                bounds.left >= bounds.right ||
                bounds.right > options.profile.width ||
                bounds.top < 0 ||
                bounds.top >= bounds.bottom ||
                bounds.bottom > options.profile.height)
        ) {
            throw new Error("Loot OCR bounds must be valid source pixel coordinates.");
        }
        this.maxPendingOcrJobs = maxPendingOcrJobs;
        this.maxPendingResults = maxPendingResults;
        this.now = options.now ?? (() => performance.now());
        this.maximumRetainedFrames = retainedFrameCount;
        let interferenceFrames = 0;
        this.analyzeFrame =
            options.analyzeFrame ??
            ((frame) => {
                const rows = analyzeLootRoiFrame(
                    frame,
                    options.profile,
                    options.font,
                    interferenceFrames > 0,
                    sampleFps,
                );
                if (rows.interference) interferenceFrames = 5 * 60 * sampleFps;
                else if (interferenceFrames > 0) interferenceFrames -= 1;
                return rows;
            });
        this.ocrSelection = {
            frameCount: ocrFrameCount,
            frameStep,
            delayFrames,
            windowFrames,
            maximumFrameCount,
        };
        this.ocrFrameCount = ocrFrameCount;
        this.dictionary = options.dictionary;
        this.ignoredItems = options.ignoredItems ?? [];
        // The ledger's fade steps are calibrated for the default analyzer's rows at 16 FPS.
        const ledger =
            (options.onLedgerEvent || options.correctArrivals) && options.analyzeFrame === undefined && sampleFps === 16
                ? new LootBrightnessLedger()
                : undefined;
        this.ledger = ledger;
        this.tracker = new LootRowTracker(options.profile.rowThreshold, lootFingerprintDistance, {
            retainHistory: false,
            identityDistance: lootRowIdentityDistance,
            maxObservationsPerTrack: observationWindow,
            emptyFrameLimit: sampleFps === 16 ? 4 : 2,
            eventIdPrefix: options.eventIdPrefix,
            // The tracker settles each frame after the ledger has seen the next one.
            arrivalBounds: ledger && options.correctArrivals ? (frame) => ledger.arrivalBounds(frame) : undefined,
        });
    }

    private readonly maxPendingOcrJobs: number;
    private readonly now: () => number;
    private readonly maxPendingResults: number;
    private readonly maximumRetainedFrames: number;
    private dictionary: readonly string[];
    private ignoredItems: readonly string[];

    /** Applies to drops whose OCR has not started yet. */
    setItemLists(dictionary: readonly string[], ignoredItems: readonly string[]) {
        this.dictionary = dictionary;
        this.ignoredItems = ignoredItems;
    }

    get retainedFrameCount() {
        return this.frames.size;
    }

    get retainedTrackCount() {
        return this.tracker.tracks.length;
    }

    get retainedObservationCount() {
        return this.tracker.tracks.reduce((count, track) => count + track.observations.length, 0);
    }

    get pendingCandidateCount() {
        return this.candidates.size;
    }

    get pendingOcrJobCount() {
        return this.pendingOcrJobs;
    }

    /** How long the oldest outstanding OCR job has waited since it was queued, in ms; 0 when none is outstanding. */
    get oldestOcrJobWaitMs() {
        let oldest = Number.POSITIVE_INFINITY;
        if (this.activeOcrDelivery?.counted) oldest = this.activeOcrDelivery.queuedAt;
        for (const delivery of this.deliveries) {
            if (delivery.kind === "ocr" && delivery.counted) oldest = Math.min(oldest, delivery.queuedAt);
        }
        return Number.isFinite(oldest) ? Math.max(0, this.now() - oldest) : 0;
    }

    get queuedDeliveryCount() {
        return this.deliveries.length;
    }

    get queuedSummaryCount() {
        return this.deliveries.reduce((count, delivery) => count + (delivery.kind === "summary" ? 1 : 0), 0);
    }

    private resultMetadata(track: LootTrack<LootFingerprint>, selectedFrames: number[]): LootResultMetadata {
        return {
            eventId: track.id,
            firstFrame: track.firstFrame,
            selectedFrames,
        };
    }

    private emptyResult(metadata: LootResultMetadata) {
        return {
            eventId: metadata.eventId,
            firstFrame: metadata.firstFrame,
            selectedFrames: metadata.selectedFrames,
            itemName: null as null,
            quantity: null as null,
        };
    }

    private updateSummaryReason(summary: LiveLootOverflowSummary) {
        summary.reason =
            summary.backpressureCount > 0 && summary.resultOverflowCount > 0
                ? "mixed-overflow-summary"
                : summary.backpressureCount > 0
                  ? "backpressure-summary"
                  : "result-overflow-summary";
    }

    private summarize(metadata: LootResultMetadata, overflow: "backpressure" | "result") {
        if (this.pendingSummary) {
            const summary = this.pendingSummary.result;
            summary.count += 1;
            summary.lastEventId = metadata.eventId;
            summary.lastFrame = metadata.firstFrame;
            if (overflow === "backpressure") summary.backpressureCount += 1;
            else summary.resultOverflowCount += 1;
            this.updateSummaryReason(summary);
            return;
        }

        const result: LiveLootOverflowSummary = {
            eventId: null,
            firstFrame: metadata.firstFrame,
            selectedFrames: [],
            itemName: null,
            quantity: null,
            status: "dropped",
            reason: overflow === "backpressure" ? "backpressure-summary" : "result-overflow-summary",
            count: 1,
            backpressureCount: overflow === "backpressure" ? 1 : 0,
            resultOverflowCount: overflow === "result" ? 1 : 0,
            firstEventId: metadata.eventId,
            lastEventId: metadata.eventId,
            lastFrame: metadata.firstFrame,
        };
        const delivery: LootSummaryDelivery = { kind: "summary", result, generation: this.generation };
        this.pendingSummary = delivery;
        this.deliveries.push(delivery);
    }

    private queueResult(result: LiveLootEventResult) {
        const metadata = {
            eventId: result.eventId,
            firstFrame: result.firstFrame,
            selectedFrames: result.selectedFrames,
        };
        if (this.pendingResultEntries + (this.deliveringCallback ? 1 : 0) >= this.maxPendingResults) {
            this.summarize(metadata, "result");
            return;
        }
        this.pendingSummary = undefined;
        this.pendingResultEntries += 1;
        this.deliveries.push({ kind: "result", result, generation: this.generation });
    }

    private settleCandidate(track: LootTrack<LootFingerprint>, flush = false) {
        const latest = track.observations[track.observations.length - 1]?.frame ?? track.firstFrame;
        const firstEligible = track.observations.find(
            ({ frame }) => frame >= track.firstFrame + (this.ocrSelection.delayFrames ?? 1),
        );
        const expiring =
            firstEligible !== undefined && firstEligible.frame <= this.nextFrame - this.maximumRetainedFrames;
        if (
            !flush &&
            !expiring &&
            latest <
                track.firstFrame +
                    (this.ocrSelection.delayFrames ?? 1) +
                    ((this.ocrSelection.windowFrames ?? 3) - 1) * (this.ocrSelection.frameStep ?? 1)
        )
            return false;
        const selected = selectLootOcrObservations(
            { ...track, observations: track.observations.filter(({ frame }) => this.frames.has(frame)) },
            this.options.profile.rowThreshold,
            this.ocrSelection,
            lootFingerprintDistance,
        );
        if (selected.length < this.ocrFrameCount) return false;

        const metadata = this.resultMetadata(
            track,
            selected.map(({ frame }) => frame),
        );
        if (this.pendingOcrJobs >= this.maxPendingOcrJobs) {
            this.summarize(metadata, "backpressure");
        } else {
            const padding = Math.round(12 * (this.options.profile.pixelScale ?? 1));
            const normalRight = Math.min(
                normalLootColumn(this.options.profile.width, 0.96),
                ...selected
                    .slice(0, this.ocrFrameCount)
                    .map(
                        (observation) =>
                            normalLootColumn(this.options.profile.width, 0.27) +
                            (observation.fingerprint.ocrExtent ??
                                lootTextExtent(observation.fingerprint.full, observation.fingerprint.textGap)),
                    ),
            );
            const frames = selected.map((observation) => {
                const roi = this.frames.get(observation.frame);
                if (!roi) throw new Error(`Selected loot frame ${observation.frame} is no longer retained.`);
                return {
                    eventId: track.id,
                    frame: observation.frame,
                    roi,
                    observation,
                    bounds:
                        this.options.ocrBounds ??
                        (this.options.analyzeFrame === undefined
                            ? {
                                  left: normalLootColumn(roi.width, 0.25),
                                  right: normalRight,
                                  top: Math.max(0, observation.centerY - padding),
                                  bottom: Math.min(roi.height, observation.centerY + padding),
                              }
                            : undefined),
                    textColor: this.options.ocrTextColor,
                };
            });
            this.pendingSummary = undefined;
            this.pendingOcrJobs += 1;
            this.deliveries.push({
                kind: "ocr",
                ...metadata,
                frames,
                generation: this.generation,
                counted: true,
                queuedAt: this.now(),
            });
        }
        this.candidates.delete(track);
        this.tracker.releaseTrack(track);
        return true;
    }

    private captureTrack(track: LootTrack<LootFingerprint>) {
        const observation = [...track.observations].reverse().find(({ frame }) => this.frames.has(frame));
        const roi = observation && this.frames.get(observation.frame);
        return observation && roi
            ? copyLootReviewCapture({ frame: observation.frame, roi, observation, bounds: this.options.ocrBounds })
            : undefined;
    }

    private processTrackerChanges() {
        for (const track of this.tracker.takeEndedTracks()) {
            if (this.candidates.has(track)) this.settleCandidate(track, true);
            if (this.candidates.delete(track)) {
                const metadata = this.resultMetadata(track, []);
                this.queueResult({
                    ...this.emptyResult(metadata),
                    status: "withheld",
                    reason: "insufficient-observations",
                    capture: this.captureTrack(track),
                });
            }
            this.tracker.releaseTrack(track);
        }
        for (const track of this.tracker.takeNewTracks()) {
            if (track.baseline) {
                this.tracker.releaseTrack(track);
            } else {
                this.candidates.add(track);
                this.ledger?.counted(track.firstFrame);
            }
        }
        for (const track of this.candidates) {
            this.settleCandidate(track);
        }
    }

    private recordCallbackError(error: unknown) {
        if (!this.callbackFailed) {
            this.callbackFailed = true;
            this.callbackError = error;
        }
    }

    private deliver(result: LiveLootRecognitionResult, generation: number) {
        if (this.state === "stopped" || generation !== this.generation) return;
        this.deliveringCallback = true;
        try {
            const returned = this.options.onResult(result) as unknown;
            if (
                returned !== null &&
                (typeof returned === "object" || typeof returned === "function") &&
                typeof (returned as { then?: unknown }).then === "function"
            ) {
                this.recordCallbackError(new Error("Live loot result callbacks must be synchronous."));
                void Promise.resolve(returned).catch(() => undefined);
            }
        } catch (error) {
            this.recordCallbackError(error);
        } finally {
            this.deliveringCallback = false;
            this.maybeSettleFinish();
        }
    }

    private releaseOcrDelivery(delivery: LootOcrDelivery) {
        if (delivery.activeFrames) delivery.activeFrames.length = 0;
        delivery.activeFrames = undefined;
        delivery.frames.length = 0;
        if (!delivery.counted) return;
        delivery.counted = false;
        this.pendingOcrJobs -= 1;
    }

    /** Whether a delivery's result would still be delivered: capture neither stopped nor restarted since it queued. */
    private isCurrent(delivery: LootOcrDelivery) {
        return this.state !== "stopped" && delivery.generation === this.generation;
    }

    /**
     * Reads one stage of a drop's OCR frames. Stopping empties the array the active read was given, so the reader lets
     * go of its frames; a later stage empties the earlier one's array the same way.
     */
    private async readOcrStage(
        delivery: LootOcrDelivery,
        frames: LiveLootOcrFrame[],
        readingsByFrame: Map<number, readonly string[]>,
    ) {
        if (delivery.activeFrames) delivery.activeFrames.length = 0;
        delivery.activeFrames = frames;
        delivery.selectedFrames.push(...frames.map(({ frame }) => frame));
        for (const frame of frames) frame.diagnostics ??= { passes: [] };
        const readings = await this.options.readText(frames, this.abortController.signal);
        frames.forEach((frame, index) => {
            readingsByFrame.set(frame.frame, readings[index] ?? []);
        });
        if (readings.length !== frames.length) {
            throw new Error("Loot OCR readings must match the selected frame count.");
        }
        return readings;
    }

    private async drainDeliveries() {
        if (this.draining) return;
        this.draining = true;
        try {
            while (this.deliveries.length > 0 && this.state !== "stopped") {
                const delivery = this.deliveries.shift();
                if (!delivery) break;
                if (delivery.kind !== "ocr") {
                    if (delivery.kind === "summary" && this.pendingSummary === delivery) {
                        this.pendingSummary = undefined;
                    } else if (delivery.kind === "result") {
                        this.pendingResultEntries -= 1;
                    }
                    this.deliver(delivery.result, delivery.generation);
                    continue;
                }

                let result: LiveLootEventResult | undefined;
                let originalText = "";
                const readingsByFrame = new Map<number, readonly string[]>();
                this.activeOcrDelivery = delivery;
                try {
                    const primaryFrames = delivery.frames.slice(0, this.ocrFrameCount);
                    delivery.selectedFrames = [];
                    // With agreement on, the first frames settle a drop alone when every one of their readings agrees.
                    const leadingFrames = primaryFrames.slice(
                        0,
                        this.options.ocrAgreementFrames ?? primaryFrames.length,
                    );
                    // Lists changed while this drop waited take effect only for later drops.
                    const { dictionary, ignoredItems } = this;
                    let rawReadings = await this.readOcrStage(delivery, leadingFrames, readingsByFrame);
                    originalText = rawReadings[0]?.join("\n").slice(0, 3200) ?? "";
                    let analysis = analyzeLootReadings(rawReadings, dictionary, ignoredItems);
                    // An ignored item is settled as soon as two frames name it, so its remaining frames go unread.
                    if (
                        rawReadings.length < primaryFrames.length &&
                        !analysis.unanimous &&
                        analysis.ignored === null &&
                        this.isCurrent(delivery)
                    ) {
                        const remainingFrames = primaryFrames.slice(rawReadings.length);
                        rawReadings = [
                            ...rawReadings,
                            ...(await this.readOcrStage(delivery, remainingFrames, readingsByFrame)),
                        ];
                        analysis = analyzeLootReadings(rawReadings, dictionary, ignoredItems);
                    }
                    if (
                        !analysis.consensus &&
                        analysis.ignored === null &&
                        !analysis.conflicting &&
                        this.isCurrent(delivery) &&
                        delivery.frames.length > rawReadings.length
                    ) {
                        const additionalFrames = delivery.frames.slice(rawReadings.length);
                        rawReadings = [
                            ...rawReadings,
                            ...(await this.readOcrStage(delivery, additionalFrames, readingsByFrame)),
                        ];
                        analysis = analyzeLootReadings(rawReadings, dictionary, ignoredItems);
                    }
                    if (delivery.generation === this.generation) {
                        const metadata = this.emptyResult(delivery);
                        result = analysis.consensus
                            ? {
                                  ...metadata,
                                  status: "recognized",
                                  reason: null,
                                  itemName: analysis.consensus.item,
                                  quantity: analysis.consensus.quantity,
                              }
                            : analysis.ignored !== null
                              ? { ...metadata, status: "ignored", reason: null, itemName: analysis.ignored }
                              : {
                                    ...metadata,
                                    status: "withheld",
                                    reason: analysis.reason,
                                };
                        if (result.status === "withheld" && this.options.suggestQuantity) {
                            let suggestion = this.options.suggestQuantity(
                                delivery.frames.slice(0, rawReadings.length),
                                rawReadings,
                            );
                            if (analysis.conflicting && suggestion?.automatic) {
                                suggestion = { ...suggestion, automatic: false };
                            }
                            result.quantitySuggestion = suggestion;
                            if (suggestion?.automatic && suggestion.itemName && suggestion.quantity !== null) {
                                result = {
                                    ...result,
                                    status: "recognized",
                                    reason: null,
                                    itemName: suggestion.itemName,
                                    quantity: suggestion.quantity,
                                    learnedQuantity: true,
                                };
                            }
                        }
                    }
                } catch {
                    result = {
                        ...this.emptyResult(delivery),
                        status: "failed",
                        reason: "ocr-failure",
                    };
                } finally {
                    if ((result?.status === "withheld" || result?.status === "failed") && delivery.frames[0]) {
                        result.capture = copyLootReviewCapture(delivery.frames[0]);
                        result.capture.originalText = originalText;
                        result.capture.sourceFrame = frameEvidence(
                            delivery.frames[0],
                            readingsByFrame.get(delivery.frames[0].frame),
                        );
                        result.capture.ocrFrames = delivery.frames
                            .filter((frame) => delivery.selectedFrames.includes(frame.frame))
                            .slice(0, 5)
                            .map((frame) => frameEvidence(frame, readingsByFrame.get(frame.frame)));
                    }
                    this.releaseOcrDelivery(delivery);
                    if (this.activeOcrDelivery === delivery) this.activeOcrDelivery = undefined;
                }
                if (result) this.deliver(result, delivery.generation);
            }
        } finally {
            this.draining = false;
            this.maybeSettleFinish();
        }
    }

    private startDraining() {
        void this.drainDeliveries();
    }

    private createFinishPromise() {
        this.finishPromise = new Promise<void>((resolve, reject) => {
            this.finishResolve = resolve;
            this.finishReject = reject;
        });
        return this.finishPromise;
    }

    private maybeSettleFinish() {
        if (!this.finishPromise || this.finishSettled) return;
        if (this.deliveringCallback) return;
        if (this.state !== "stopped" && (this.state !== "finishing" || this.draining || this.deliveries.length > 0)) {
            return;
        }
        if (this.state === "finishing") this.state = "finished";
        this.finishSettled = true;
        if (this.finishFailed) this.finishReject?.(this.finishError);
        else if (this.callbackFailed) this.finishReject?.(this.callbackError);
        else this.finishResolve?.();
    }

    private finishCandidates() {
        for (const track of this.candidates) {
            if (this.settleCandidate(track, true)) continue;
            const metadata = this.resultMetadata(track, []);
            this.queueResult({
                ...this.emptyResult(metadata),
                status: "withheld",
                reason: "insufficient-observations",
                capture: this.captureTrack(track),
            });
            this.candidates.delete(track);
            this.tracker.releaseTrack(track);
        }
    }

    /**
     * Takes ownership of `frame` and its pixel buffer without copying. The caller must not mutate or reuse either
     * after this call. Ownership is released after the frame leaves the rolling store and any selected OCR job settles.
     */
    pushFrame(frame: LootRoiFrame) {
        if (this.state !== "active")
            throw new Error("Cannot push loot frames after the coordinator is stopped or finished.");
        const rows = this.analyzeFrame(frame);
        const frameNumber = this.nextFrame;
        this.ledger?.pushFrame(frameNumber, frame, this.options.profile, rows.count);
        this.nextFrame += 1;
        this.frames.set(frameNumber, frame);
        while (this.frames.size > this.maximumRetainedFrames) {
            const oldest = this.frames.keys().next().value;
            if (oldest === undefined) break;
            this.frames.delete(oldest);
        }
        this.tracker.push(rows);
        this.processTrackerChanges();
        for (const event of this.ledger?.takeEvents() ?? []) {
            try {
                this.options.onLedgerEvent?.(event);
            } catch {
                // An audit must not fail the capture it watches.
            }
        }
        this.startDraining();
    }

    finish(): Promise<void> {
        if (this.finishPromise) return this.finishPromise;
        const finishPromise = this.createFinishPromise();
        if (this.state === "stopped") {
            this.maybeSettleFinish();
            return finishPromise;
        }
        this.state = "finishing";
        try {
            this.tracker.finish();
            this.processTrackerChanges();
            this.finishCandidates();
        } catch (error) {
            this.finishFailed = true;
            this.finishError = error;
        }
        this.candidates.clear();
        this.tracker.clear();
        this.frames.clear();
        this.startDraining();
        this.maybeSettleFinish();
        return finishPromise;
    }

    stop() {
        if (this.state === "stopped" || this.state === "finished") return;
        this.state = "stopped";
        this.generation += 1;
        this.abortController.abort();
        if (this.activeOcrDelivery) {
            this.releaseOcrDelivery(this.activeOcrDelivery);
            this.activeOcrDelivery = undefined;
        }
        for (const delivery of this.deliveries) {
            if (delivery.kind === "ocr") {
                this.releaseOcrDelivery(delivery);
            } else if (delivery.kind === "result") {
                this.pendingResultEntries -= 1;
            }
        }
        this.deliveries.length = 0;
        this.pendingSummary = undefined;
        this.frames.clear();
        this.candidates.clear();
        this.tracker.clear();
        this.maybeSettleFinish();
    }
}
