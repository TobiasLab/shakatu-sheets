import { describe, expect, it } from "vitest";
import {
    analyzeLootRoiFrame,
    LiveLootCoordinator,
    type LiveLootOcrFrame,
    type LiveLootRecognitionResult,
    type LootDetectedRows,
    type LootDetectionProfile,
    type LootRoiFrame,
    lootFingerprintDistance,
} from "./liveLoot";
import type { LootLedgerEvent } from "./lootBrightnessLedger";
import { analyzeLootReadings, parseLootItem, parseLootQuantity } from "./lootReadings";
import { LootRowTracker, rowBirthCount, selectLootOcrObservations, trackLootRows } from "./lootRowTracker";

const distance = (left: number | undefined, right: number | undefined) => Math.abs((left ?? 0) - (right ?? 0));

function row(fingerprints: number[], scores = fingerprints.map(() => 300)): LootDetectedRows<number> {
    return {
        count: fingerprints.length,
        strength: scores.reduce((total, score) => total + score, 0),
        fingerprint: fingerprints[fingerprints.length - 1],
        fingerprints,
        observations: fingerprints.map((fingerprint, index) => ({
            slot: 5 - fingerprints.length + index,
            centerY: 200 - (fingerprints.length - index - 1) * 40,
            score: scores[index],
            fingerprint,
        })),
    };
}

const streamingProfile: LootDetectionProfile = {
    width: 100,
    height: 100,
    maxRows: 2,
    bottomCenter: 70,
    spacing: 30,
    rowThreshold: 5,
};

function packedFrame(rowCount: number): LootRoiFrame {
    const pixels = new Uint8ClampedArray(streamingProfile.width * streamingProfile.height * 4);
    for (let offset = 3; offset < pixels.length; offset += 4) pixels[offset] = 255;
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
        const centerY = streamingProfile.bottomCenter - rowIndex * streamingProfile.spacing;
        for (let x = 28; x < 94; x += 4) {
            const offset = (centerY * streamingProfile.width + x) * 4;
            pixels.fill(255, offset, offset + 4);
        }
    }
    return { width: streamingProfile.width, height: streamingProfile.height, pixels };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

const acceptedReadings = [["Black Stone x 2"], ["Black Stone x2"], ["Black Stone x 2"]] as const;

function pushRowSequence(coordinator: LiveLootCoordinator, counts: number[]) {
    const frames = counts.map(packedFrame);
    for (const frame of frames) coordinator.pushFrame(frame);
    return frames;
}

describe("live loot ROI analysis", () => {
    const profile: LootDetectionProfile = {
        width: 100,
        height: 100,
        maxRows: 2,
        bottomCenter: 70,
        spacing: 30,
        rowThreshold: 5,
    };

    function frameWithBottomGlyphs() {
        const pixels = new Uint8ClampedArray(profile.width * profile.height * 4);
        for (let offset = 3; offset < pixels.length; offset += 4) pixels[offset] = 255;
        for (let x = 28; x < 94; x += 4) {
            const offset = (profile.bottomCenter * profile.width + x) * 4;
            pixels.fill(255, offset, offset + 4);
        }
        return { width: profile.width, height: profile.height, pixels };
    }

    it("detects a contiguous bottom row from packed RGBA pixels", () => {
        const detected = analyzeLootRoiFrame(frameWithBottomGlyphs(), profile);

        expect(detected.count).toBe(1);
        expect(detected.observations).toHaveLength(1);
        expect(detected.observations[0]).toMatchObject({ slot: 1, centerY: 70 });
        expect(detected.observations[0].score).toBe(17);
        expect([...detected.observations[0].fingerprint.full].filter(Boolean)).toHaveLength(17);
        expect([...detected.observations[0].fingerprint.quantity].filter(Boolean)).toHaveLength(9);
    });

    it("rejects mismatched dimensions and malformed pixel buffers", () => {
        const frame = frameWithBottomGlyphs();
        expect(() => analyzeLootRoiFrame({ ...frame, width: 99 }, profile)).toThrow("100x100");
        expect(() => analyzeLootRoiFrame({ ...frame, pixels: frame.pixels.subarray(4) }, profile)).toThrow(
            "tightly packed",
        );
    });

    it("accepts detector geometry at the exact pixel-neighborhood boundaries", () => {
        const boundaryProfile = { ...profile, bottomCenter: 90, spacing: 81 };
        const pixels = new Uint8ClampedArray(profile.width * profile.height * 4);

        expect(() =>
            analyzeLootRoiFrame({ width: profile.width, height: profile.height, pixels }, boundaryProfile),
        ).not.toThrow();
    });
});

describe("live loot event tracking", () => {
    it("withholds a birth until its lookahead frame arrives", () => {
        const tracker = new LootRowTracker(100, distance);

        tracker.push(row([1]));
        expect(tracker.tracks).toMatchObject([{ firstFrame: 0, baseline: true }]);

        tracker.push(row([1, 2]));
        expect(tracker.tracks.filter(({ baseline }) => !baseline)).toEqual([]);

        tracker.push(row([1, 2]));
        expect(tracker.tracks.filter(({ baseline }) => !baseline).map(({ firstFrame }) => firstFrame)).toEqual([1]);
    });

    it("finishes the terminal frame without inventing an unconfirmed birth", () => {
        const tracker = new LootRowTracker(100, distance);
        tracker.push(row([]));
        tracker.push(row([1]));

        const tracks = tracker.finish();

        expect(tracks.filter(({ baseline }) => !baseline)).toEqual([]);
        expect(tracks).toMatchObject([{ firstFrame: 1, baseline: true, observations: [{ frame: 1 }] }]);
    });

    it("preserves baselines and detects multiple births in display order", () => {
        const tracks = trackLootRows([row([1]), row([1, 2, 3]), row([1, 2, 3]), row([1, 2, 3])], 100, distance);

        expect(tracks.map(({ firstFrame, baseline }) => ({ firstFrame, baseline }))).toEqual([
            { firstFrame: 0, baseline: true },
            { firstFrame: 1, baseline: false },
            { firstFrame: 1, baseline: false },
        ]);
    });

    it("keeps births within the arrivals another source proves", () => {
        const births = (frames: LootDetectedRows<number>[], bounds?: Record<number, { low: number; high: number }>) => {
            const tracker = new LootRowTracker(100, distance, { arrivalBounds: bounds && ((frame) => bounds[frame]) });
            for (const rows of frames) tracker.push(rows);
            return tracker
                .finish()
                .filter(({ baseline }) => !baseline)
                .map(({ firstFrame, observations }) => [firstFrame, observations[0].slot]);
        };
        // An identical row scrolls the stack in frame 2, which the fingerprints alone cannot show.
        const scrolled = [row([1, 1]), row([1, 1]), row([1, 1]), row([1, 1])];
        expect(births(scrolled)).toEqual([]);
        expect(births(scrolled, { 2: { low: 1, high: 1 } })).toEqual([[2, 4]]);
        // Never more new rows than the frame shows.
        expect(births(scrolled, { 2: { low: 3, high: 3 } })).toEqual([
            [2, 3],
            [2, 4],
        ]);
        // A row the fingerprints take for new, but that brightness shows had arrived before.
        const grown = [row([1]), row([1, 2]), row([1, 2]), row([1, 2])];
        expect(births(grown)).toEqual([[1, 4]]);
        expect(births(grown, { 1: { low: 0, high: 0 } })).toEqual([]);
        expect(births(grown, { 1: { low: 0, high: Number.POSITIVE_INFINITY } })).toEqual([[1, 4]]);
    });

    it("preserves event identity through one empty detector frame", () => {
        const tracks = trackLootRows([row([]), row([1]), row([1]), row([]), row([1]), row([1])], 100, distance);
        const events = tracks.filter(({ baseline }) => !baseline);

        expect(events).toHaveLength(1);
        expect(events[0].observations.map(({ frame }) => frame)).toEqual([1, 2, 4, 5]);
    });

    it("selects three consecutive strong observations after the entrance frame", () => {
        const track = {
            id: "detected-0001",
            firstFrame: 4,
            baseline: false,
            observations: [
                { frame: 4, slot: 4, centerY: 200, score: 300, fingerprint: 1 },
                { frame: 5, slot: 4, centerY: 200, score: 90, fingerprint: 1 },
                { frame: 6, slot: 4, centerY: 200, score: 200, fingerprint: 1 },
                { frame: 7, slot: 4, centerY: 200, score: 210, fingerprint: 1 },
                { frame: 8, slot: 4, centerY: 200, score: 220, fingerprint: 1 },
            ],
        };

        expect(selectLootOcrObservations(track, 100).map(({ frame }) => frame)).toEqual([6, 7, 8]);
    });

    it("retains complete observation history in the batch API", () => {
        const tracks = trackLootRows([row([]), row([1]), row([1]), row([1]), row([1]), row([1])], 100, distance);

        expect(tracks.filter(({ baseline }) => !baseline)[0].observations.map(({ frame }) => frame)).toEqual([
            1, 2, 3, 4, 5,
        ]);
    });
});

describe("live loot reading consensus", () => {
    it("selects consecutive identical drops as distinct events", () => {
        const rows = [row([]), row([1]), row([1]), row([1, 1]), row([1, 1]), row([1, 1]), row([1, 1])];
        const events = trackLootRows(rows, 100, distance)
            .filter(({ baseline }) => !baseline)
            .map((track) => ({
                eventId: track.id,
                firstFrame: track.firstFrame,
                selectedFrames: selectLootOcrObservations(track, 100, undefined, distance).map(({ frame }) => frame),
            }));

        expect(events).toEqual([
            { eventId: "detected-0001", firstFrame: 1, selectedFrames: [2, 3, 4] },
            { eventId: "detected-0002", firstFrame: 3, selectedFrames: [4, 5, 6] },
        ]);
        expect(
            analyzeLootReadings(
                [["Black Stone x 2", "noise"], ["Black Stone x2"], ["Black Stone x 2"]],
                ["Black Stone"],
            ).consensus,
        ).toMatchObject({ item: "Black Stone", quantity: 2 });
    });

    it("marks a consensus unanimous only when every reading names its item and quantity", () => {
        const dictionary = ["Black Stone", "Ancient Spirit Dust"];
        const unanimous = (readings: string[][]) => analyzeLootReadings(readings, dictionary).unanimous;
        expect(unanimous([["Black Stone x 2", "Black Stone x2"], ["Black Stone x 2"]])).toBe(true);
        expect(unanimous([["Black Stone x 2"], ["Black Stone x 3"]])).toBe(false);
        expect(unanimous([["Black Stone x 2"], ["Ancient Spirit Dust x 2"]])).toBe(false);
        expect(unanimous([["Black Stone x 2", "Black Stone"], ["Black Stone x 2"]])).toBe(false);
        expect(unanimous([["Black Stone x 2"], []])).toBe(false);
        expect(unanimous([["Black Stone x 2"], ["Black Stone x 2"], ["Black Stone x 3"]])).toBe(false);
        expect(unanimous([])).toBe(false);
    });

    it("withholds conflicting readings rather than combining item and quantity", () => {
        // The consensus cases below read the three frames that this row sequence selects for its one new event.
        const [track] = trackLootRows([row([]), row([1]), row([1]), row([1]), row([1])], 100, distance).filter(
            ({ baseline }) => !baseline,
        );
        expect(selectLootOcrObservations(track, 100, undefined, distance).map(({ frame }) => frame)).toEqual([2, 3, 4]);
        const { consensus } = analyzeLootReadings(
            [["Black Stone x 1"], ["Black Stone x 2"], ["Ancient Spirit Dust x 1"]],
            ["Black Stone", "Ancient Spirit Dust"],
        );

        expect(consensus).toBeNull();
    });

    it.each(["Branch of Abundance x 4", "Ancient Spirit Dust x 1"])(
        "withholds a temporal majority contradicted consistently by one frame: %s",
        (conflict) => {
            const { consensus } = analyzeLootReadings(
                [
                    [conflict, conflict, "noise"],
                    ["Branch of Abundance x 6", "Branch of Abundance x &", "noise"],
                    ["Branch of Abundance x 6", "Branch of Abundance x 6", "Branch of Abundance x 6"],
                ],
                ["Branch of Abundance", "Ancient Spirit Dust"],
            );
            expect(consensus).toBeNull();
        },
    );

    it("retains temporal support when a third frame is unreadable or has one conflicting pass", () => {
        for (const thirdFrame of [
            ["noise", "noise", "noise"],
            ["Branch of Abundance x 5", "noise", "noise"],
        ]) {
            const { consensus } = analyzeLootReadings(
                [
                    ["Branch of Abundance x 6", "Branch of Abundance x &", "Branch of Abundance x 6"],
                    thirdFrame,
                    ["Branch of Abundance x 6", "Branch of Abundance x B", "Branch of Abundance x"],
                ],
                ["Branch of Abundance"],
            );
            expect(consensus).toMatchObject({ item: "Branch of Abundance", quantity: 6 });
        }
    });

    it("declines a clear reading of an item this spot cannot drop", () => {
        const dictionary = ["Deboreka Ring", "Black Stone"];
        expect(parseLootItem("Deboreka Earring x 1", dictionary)).toBeNull();
        expect(parseLootItem("Deboreka Ring x 1", dictionary)).toBe("Deboreka Ring");
        expect(parseLootItem("Deb0reka Rlng x 1", dictionary)).toBe("Deboreka Ring");
    });

    it("recognizes joined quantity markers only with a close, unambiguous item match", () => {
        const dictionary = ["Twilight of the End - Earring", "Black Stone", "Ancient Phoenix"];
        expect(parseLootItem("Twilight of the End = Earringsx 1", dictionary)).toBe("Twilight of the End - Earring");
        expect(parseLootItem("Twilight of the End = Earringx 1", dictionary)).toBe("Twilight of the End - Earring");
        expect(parseLootItem("Black Stonex2", dictionary)).toBe("Black Stone");
        expect(parseLootItem("Black Stone Box 1", dictionary)).toBeNull();
        expect(parseLootItem("Ancient Phoenix 1", dictionary)).toBeNull();
        expect(parseLootItem("Ancient Phoenixx 1", dictionary)).toBe("Ancient Phoenix");
        expect(parseLootItem("Twilight of the End - Earring 1", dictionary)).toBeNull();
        expect(parseLootItem("Black Stonex 1.5", dictionary)).toBeNull();
        expect(parseLootItem("Black Stonex 1 extra", dictionary)).toBeNull();
        expect(parseLootItem("Black Stonex 1", ["Black Stona", "Black Stoni"])).toBeNull();
    });

    it("recovers the observed rare-banner readings through temporal consensus", () => {
        const { consensus } = analyzeLootReadings(
            [
                [
                    "*Imiilight. of the End — Earrings 1",
                    "_ Twilight of the End = Earringsx 1",
                    "Twilight of the End = Earring. 1",
                ],
                [
                    "Twilight of the End — Earring 1",
                    "Twilight of the End = Earringsx 1",
                    "Twilight of the End = Earring. x 1",
                ],
                [
                    "Twilight of the End = Earringx 1",
                    "Twilight of the End = Earring:x 1",
                    "Twilight of the End = Earringx 1",
                ],
            ],
            ["Twilight of the End - Earring"],
        );
        expect(consensus).toMatchObject({ item: "Twilight of the End - Earring", quantity: 1 });
    });

    it("recovers a terminal quote without choosing between conflicting quantities", () => {
        const consensus = (readings: string[][]) => analyzeLootReadings(readings, ["Branch of Abundance"]).consensus;
        expect(
            consensus([
                ["‘Branch of Abundance x10 :", "Branch of Abundance x 10", "Branch of Abundance x 110"],
                ["Branch of A bundance x10 Lo", "Branch of Abundance x 10", "Branch of Abundance x 10"],
                ["Branch ol} bundahee £10. 1", "Branch of Abundance x 10 ”", "Branch of Abundance x 110"],
            ]),
        ).toMatchObject({ item: "Branch of Abundance", quantity: 10 });
        expect(
            consensus(
                Array.from({ length: 3 }, () => [
                    "Branch of Abundance x 10- - i",
                    "Branch of Abundance x 100",
                    "Branch of Abundance x 10",
                ]),
            ),
        ).toBeNull();
    });

    it("withholds a false x110 when cropped x10 readings include terminal dashes", () => {
        const { consensus } = analyzeLootReadings(
            [
                ["Branch, of Abundance x 10", "Branch of Abundance x 10", "Branch of Abundance x 110"],
                ["Branch of Abundance x 10", "Branch of Abundance x10", "Branch of Abundance x 110"],
                [": Branch of Abundance x10 -", "Branch of Abundance x10 -", "Branch of Abundance x 110"],
            ],
            ["Branch of Abundance"],
        );
        expect(consensus).toBeNull();
    });

    it("parses OCR spacing and common single-one glyph substitutions", () => {
        expect(parseLootItem("Black Stone x2", ["Black Stone"])).toBe("Black Stone");
        expect(parseLootQuantity("Black Stone x I")).toBe(1);
        expect(parseLootQuantity("Black Stone x0")).toBeNull();
        expect(parseLootQuantity("Black Stone x999999999999999999999999999999999")).toBeNull();
    });
});

describe("live loot streaming coordination", () => {
    it("transfers frame ownership and waits for lookahead before selecting the exact three frames", async () => {
        const results: LiveLootRecognitionResult[] = [];
        const calls: Array<readonly LiveLootOcrFrame[]> = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async (frames) => {
                calls.push(frames);
                return acceptedReadings;
            },
            onResult: (result) => {
                results.push(result);
            },
        });
        const frames = pushRowSequence(coordinator, [0, 1, 1, 1, 1]);

        expect(calls).toHaveLength(0);
        frames.push(packedFrame(1));
        coordinator.pushFrame(frames[5]);

        expect(calls).toHaveLength(1);
        expect(calls[0].map(({ frame }) => frame)).toEqual([2, 3, 4]);
        expect(calls[0].map(({ roi }) => roi)).toEqual([frames[2], frames[3], frames[4]]);
        expect(calls[0][0].roi).toBe(frames[2]);
        expect(calls[0][1].roi).toBe(frames[3]);
        expect(calls[0][2].roi).toBe(frames[4]);
        expect(calls[0][0].roi.pixels).toBe(frames[2].pixels);

        coordinator.pushFrame(packedFrame(1));
        await coordinator.finish();
        expect(calls).toHaveLength(1);
        expect(results).toEqual([
            {
                eventId: "detected-0001",
                firstFrame: 1,
                selectedFrames: [2, 3, 4],
                itemName: "Black Stone",
                quantity: 2,
                status: "recognized",
                reason: null,
            },
        ]);
    });

    it("settles a drop from two unanimous frames and leaves the third unread", async () => {
        const results: LiveLootRecognitionResult[] = [];
        const calls: number[][] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            ocrAgreementFrames: 2,
            readText: async (frames) => {
                calls.push(frames.map(({ frame }) => frame));
                return frames.map(() => ["Black Stone x 2", "Black Stone x2", "Black Stone x 2"]);
            },
            onResult: (result) => results.push(result),
        });

        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
        await coordinator.finish();

        expect(calls).toEqual([[2, 3]]);
        expect(results).toEqual([
            expect.objectContaining({
                selectedFrames: [2, 3],
                status: "recognized",
                itemName: "Black Stone",
                quantity: 2,
            }),
        ]);
    });

    it("reads the remaining frames when the first two are not unanimous, so a later frame can still veto", async () => {
        const results: LiveLootRecognitionResult[] = [];
        const calls: number[][] = [];
        const readings: Record<number, string[]> = {
            2: ["Black Stone x 2", "Black Stone x 2", "Black Stone x 2"],
            3: ["Black Stone x 2", "Black Stone x 2", "noise"],
            4: ["Black Stone x 3", "Black Stone x 3", "Black Stone x 3"],
        };
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            ocrAgreementFrames: 2,
            readText: async (frames) => {
                calls.push(frames.map(({ frame }) => frame));
                return frames.map(({ frame }) => readings[frame]);
            },
            onResult: (result) => results.push(result),
        });

        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
        await coordinator.finish();

        expect(calls).toEqual([[2, 3], [4]]);
        expect(results).toEqual([
            expect.objectContaining({ selectedFrames: [2, 3, 4], status: "withheld", reason: "consensus-withheld" }),
        ]);
    });

    it("settles an ignored item from two frames and leaves its other frames unread", async () => {
        const results: LiveLootRecognitionResult[] = [];
        const calls: number[][] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            ignoredItems: ["Shakatu Merchants Trade Token"],
            ocrAgreementFrames: 2,
            readText: async (frames) => {
                calls.push(frames.map(({ frame }) => frame));
                return frames.map(() => ["Shakatu Merchants Trade Token", "Shakatu Merchants Trade Tokem", "noise"]);
            },
            onResult: (result) => results.push(result),
        });

        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
        await coordinator.finish();

        expect(calls).toEqual([[2, 3]]);
        expect(results).toEqual([
            {
                eventId: "detected-0001",
                firstFrame: 1,
                selectedFrames: [2, 3],
                itemName: "Shakatu Merchants Trade Token",
                quantity: null,
                status: "ignored",
                reason: null,
            },
        ]);
    });

    it("applies changed item lists to later drops", async () => {
        const results: LiveLootRecognitionResult[] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            ocrAgreementFrames: 2,
            readText: async (frames) => frames.map(() => ["Event Box x 1", "Event Box x 1", "Event Box x 1"]),
            onResult: (result) => results.push(result),
        });

        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
        while (coordinator.pendingOcrJobCount > 0) await new Promise((resolve) => setTimeout(resolve, 1));
        coordinator.setItemLists(["Black Stone", "Event Box"], []);
        pushRowSequence(coordinator, [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
        while (coordinator.pendingOcrJobCount > 0) await new Promise((resolve) => setTimeout(resolve, 1));
        coordinator.setItemLists(["Black Stone"], ["Event Box"]);
        pushRowSequence(coordinator, [1, 1, 1, 1, 1, 1]);
        await coordinator.finish();

        expect(results.map(({ status, itemName }) => [status, itemName])).toEqual([
            ["withheld", null],
            ["recognized", "Event Box"],
            ["ignored", "Event Box"],
        ]);
    });

    it("rejects agreement over fewer than two frames", () => {
        expect(
            () =>
                new LiveLootCoordinator({
                    profile: streamingProfile,
                    dictionary: ["Black Stone"],
                    ocrAgreementFrames: 1,
                    readText: async () => [],
                    onResult: () => undefined,
                }),
        ).toThrow(/at least two frames/);
    });

    it("requires a strict majority when more than three OCR frames are selected", async () => {
        const results: LiveLootRecognitionResult[] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            retainedFrameCount: 5,
            ocrSelection: { frameCount: 4 },
            readText: async () => [
                ["Black Stone x 2"],
                ["Black Stone x 2"],
                ["Ancient Spirit Dust x 1"],
                ["Branch of Abundance x 1"],
            ],
            onResult: (result) => results.push(result),
        });

        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1, 1]);
        await coordinator.finish();

        expect(results).toEqual([expect.objectContaining({ status: "withheld", reason: "consensus-withheld" })]);
    });

    it("runs OCR sequentially and preserves recognized event order", async () => {
        const first = deferred<readonly (readonly string[])[]>();
        const second = deferred<readonly (readonly string[])[]>();
        const secondReadStarted = deferred<void>();
        const reads: Array<readonly LiveLootOcrFrame[]> = [];
        const results: LiveLootRecognitionResult[] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 2,
            readText: (frames) => {
                reads.push(frames);
                if (reads.length === 2) secondReadStarted.resolve();
                return reads.length === 1 ? first.promise : second.promise;
            },
            onResult: (result) => {
                results.push(result);
            },
        });
        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);

        expect(reads).toHaveLength(1);
        expect(coordinator.pendingOcrJobCount).toBe(2);
        const finishing = coordinator.finish();
        first.resolve(acceptedReadings);
        await secondReadStarted.promise;
        expect(reads).toHaveLength(2);
        expect(coordinator.pendingOcrJobCount).toBe(1);
        expect(results.map(({ eventId }) => eventId)).toEqual(["detected-0001"]);

        second.resolve(acceptedReadings);
        await finishing;
        expect(coordinator.pendingOcrJobCount).toBe(0);
        expect(results.map(({ eventId }) => eventId)).toEqual(["detected-0001", "detected-0002"]);
        expect(results.map(({ status }) => status)).toEqual(["recognized", "recognized"]);
    });

    it("reports how long the oldest outstanding OCR job has waited", async () => {
        const first = deferred<readonly (readonly string[])[]>();
        const second = deferred<readonly (readonly string[])[]>();
        const secondReadStarted = deferred<void>();
        let time = 1_000;
        let reads = 0;
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 2,
            now: () => time,
            readText: () => {
                reads += 1;
                if (reads === 2) secondReadStarted.resolve();
                return reads === 1 ? first.promise : second.promise;
            },
            onResult: () => undefined,
        });
        expect(coordinator.oldestOcrJobWaitMs).toBe(0);
        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);
        time += 2_500;

        expect(coordinator.pendingOcrJobCount).toBe(2);
        expect(coordinator.oldestOcrJobWaitMs).toBe(2_500);
        const finishing = coordinator.finish();
        first.resolve(acceptedReadings);
        await secondReadStarted.promise;
        expect(coordinator.oldestOcrJobWaitMs).toBe(2_500);
        second.resolve(acceptedReadings);
        await finishing;
        expect(coordinator.oldestOcrJobWaitMs).toBe(0);
    });

    it("retains a simultaneous five-row burst when the pending OCR capacity is eight", async () => {
        const pending = deferred<readonly (readonly string[])[]>();
        const results: LiveLootRecognitionResult[] = [];
        const burstProfile: LootDetectionProfile = {
            width: 100,
            height: 240,
            maxRows: 5,
            bottomCenter: 200,
            spacing: 40,
            rowThreshold: 5,
        };
        const burstFrame = (count: number): LootRoiFrame => {
            const pixels = new Uint8ClampedArray(burstProfile.width * burstProfile.height * 4);
            pixels[0] = count;
            return { width: burstProfile.width, height: burstProfile.height, pixels };
        };
        const coordinator = new LiveLootCoordinator({
            profile: burstProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 8,
            readText: () => pending.promise,
            onResult: (result) => results.push(result),
            analyzeFrame: (frame) => {
                const count = frame.pixels[0];
                const observations = Array.from({ length: count }, (_, slot) => {
                    const projection = new Uint8Array(5);
                    projection[slot] = 1;
                    return {
                        slot,
                        centerY: burstProfile.bottomCenter - (burstProfile.maxRows - slot - 1) * burstProfile.spacing,
                        score: 10,
                        fingerprint: { full: projection, quantity: projection },
                    };
                });
                const fingerprints = observations.map(({ fingerprint }) => fingerprint);
                return {
                    count,
                    strength: count * 10,
                    fingerprint: fingerprints[fingerprints.length - 1],
                    fingerprints,
                    observations,
                };
            },
        });

        for (const count of [0, 5, 5, 5, 5, 5]) coordinator.pushFrame(burstFrame(count));

        expect(coordinator.pendingOcrJobCount).toBe(5);
        const finishing = coordinator.finish();
        pending.resolve(acceptedReadings);
        await finishing;

        expect(results).toHaveLength(5);
        expect(results.every(({ status }) => status === "recognized")).toBe(true);
    });

    it("drops over-capacity OCR events without withholding later result deliveries", async () => {
        const pending = deferred<readonly (readonly string[])[]>();
        const reads: Array<readonly LiveLootOcrFrame[]> = [];
        const results: LiveLootRecognitionResult[] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 1,
            readText: (frames) => {
                reads.push(frames);
                return pending.promise;
            },
            onResult: (result) => {
                results.push(result);
            },
        });
        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);
        pushRowSequence(coordinator, [0, 0, 0, 1, 1]);

        expect(reads).toHaveLength(1);
        expect(results).toEqual([]);

        const finishing = coordinator.finish();
        pending.resolve(acceptedReadings);
        await finishing;
        expect(reads).toHaveLength(1);
        expect(results).toEqual([
            {
                eventId: "detected-0001",
                firstFrame: 1,
                selectedFrames: [2, 3, 4],
                itemName: "Black Stone",
                quantity: 2,
                status: "recognized",
                reason: null,
            },
            {
                eventId: null,
                firstFrame: 1,
                selectedFrames: [],
                itemName: null,
                quantity: null,
                status: "dropped",
                reason: "backpressure-summary",
                count: 1,
                backpressureCount: 1,
                resultOverflowCount: 0,
                firstEventId: "detected-0002",
                lastEventId: "detected-0002",
                lastFrame: 1,
            },
            {
                eventId: "detected-0003",
                firstFrame: 9,
                selectedFrames: [],
                itemName: null,
                quantity: null,
                status: "withheld",
                reason: "insufficient-observations",
                capture: expect.objectContaining({ pixels: expect.any(Uint8ClampedArray) }),
            },
        ]);
    });

    it("admits new OCR work after capacity reopens behind an overflow summary", async () => {
        const reads = [
            deferred<readonly (readonly string[])[]>(),
            deferred<readonly (readonly string[])[]>(),
            deferred<readonly (readonly string[])[]>(),
        ];
        const secondReadStarted = deferred<void>();
        const thirdReadStarted = deferred<void>();
        const results: LiveLootRecognitionResult[] = [];
        let readCount = 0;
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 2,
            readText: () => {
                const index = readCount;
                readCount += 1;
                if (readCount === 2) secondReadStarted.resolve();
                if (readCount === 3) thirdReadStarted.resolve();
                return reads[index].promise;
            },
            onResult: (result) => results.push(result),
        });

        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);
        pushRowSequence(coordinator, [0, 0, 0, 1, 1, 1, 1, 1]);
        expect(coordinator.pendingOcrJobCount).toBe(2);
        expect(coordinator.queuedSummaryCount).toBe(1);

        reads[0].resolve(acceptedReadings);
        await secondReadStarted.promise;
        expect(coordinator.pendingOcrJobCount).toBe(1);
        pushRowSequence(coordinator, [0, 0, 0, 1, 1, 1, 1, 1]);
        expect(coordinator.pendingOcrJobCount).toBe(2);
        expect(coordinator.queuedSummaryCount).toBe(1);

        const finishing = coordinator.finish();
        reads[1].resolve(acceptedReadings);
        await thirdReadStarted.promise;
        reads[2].resolve(acceptedReadings);
        await finishing;

        expect(results.map(({ status }) => status)).toEqual(["recognized", "recognized", "dropped", "recognized"]);
        expect(results.map(({ eventId }) => eventId)).toEqual([
            "detected-0001",
            "detected-0002",
            null,
            "detected-0004",
        ]);
    });

    it("reports OCR rejection and consensus withholding explicitly", async () => {
        const failed: LiveLootRecognitionResult[] = [];
        const failingCoordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => {
                throw new Error("OCR unavailable");
            },
            onResult: (result) => {
                failed.push(result);
            },
        });
        pushRowSequence(failingCoordinator, [0, 1, 1, 1, 1, 1]);
        await failingCoordinator.finish();
        expect(failed[0]).toMatchObject({
            status: "failed",
            reason: "ocr-failure",
            capture: { pixels: expect.any(Uint8ClampedArray) },
        });

        const withheld: LiveLootRecognitionResult[] = [];
        const withholdingCoordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone", "Ancient Spirit Dust"],
            readText: async () => [["Black Stone x 1"], ["Black Stone x 2"], ["Ancient Spirit Dust x 1"]],
            onResult: (result) => {
                withheld.push(result);
            },
        });
        pushRowSequence(withholdingCoordinator, [0, 1, 1, 1, 1, 1]);
        await withholdingCoordinator.finish();
        expect(withheld[0]).toMatchObject({
            status: "withheld",
            reason: "consensus-withheld",
            capture: { pixels: expect.any(Uint8ClampedArray) },
        });
    });

    it("distinguishes item-profile and quantity OCR withholding", async () => {
        for (const [readings, reason] of [
            [["Branch of Abundance x 4"], "item-not-recognized"],
            [["Black Stone"], "quantity-not-recognized"],
        ] as const) {
            const results: LiveLootRecognitionResult[] = [];
            const coordinator = new LiveLootCoordinator({
                profile: streamingProfile,
                dictionary: ["Black Stone"],
                readText: async () => [readings, readings, readings],
                onResult: (result) => results.push(result),
            });
            pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
            await coordinator.finish();
            expect(results[0]).toMatchObject({ status: "withheld", reason });
        }
    });

    it("aborts active OCR, clears queued jobs, and promptly settles finish on an idempotent stop", async () => {
        const pending = deferred<readonly (readonly string[])[]>();
        const results: LiveLootRecognitionResult[] = [];
        let readCount = 0;
        let signal: AbortSignal | undefined;
        let activeFrames: readonly LiveLootOcrFrame[] | undefined;
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 2,
            readText: (frames, readerSignal) => {
                readCount += 1;
                signal = readerSignal;
                activeFrames = frames;
                return pending.promise;
            },
            onResult: (result) => {
                results.push(result);
            },
        });
        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);
        expect(signal?.aborted).toBe(false);

        const firstFinish = coordinator.finish();
        coordinator.stop();
        coordinator.stop();
        await firstFinish;
        expect(signal?.aborted).toBe(true);
        expect(activeFrames).toHaveLength(0);
        expect(readCount).toBe(1);
        expect(coordinator.retainedFrameCount).toBe(0);
        expect(coordinator.retainedTrackCount).toBe(0);
        expect(coordinator.pendingCandidateCount).toBe(0);
        expect(coordinator.pendingOcrJobCount).toBe(0);
        expect(() => coordinator.pushFrame(packedFrame(1))).toThrow("stopped or finished");
        expect(coordinator.finish()).toBe(firstFinish);

        pending.resolve(acceptedReadings);
        await Promise.resolve();
        await Promise.resolve();
        expect(results).toEqual([]);
    });

    it("does not turn a throwing recognized-result callback into an OCR failure", async () => {
        const statuses: string[] = [];
        const callbackError = new Error("recognized callback failed");
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => acceptedReadings,
            onResult: (result) => {
                statuses.push(result.status);
                throw callbackError;
            },
        });
        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);

        await expect(coordinator.finish()).rejects.toBe(callbackError);
        expect(statuses).toEqual(["recognized"]);
    });

    it("reports a callback error when the callback stops capture reentrantly", async () => {
        const pending = deferred<readonly (readonly string[])[]>();
        const callbackError = new Error("stopping callback failed");
        let coordinator: LiveLootCoordinator;
        coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: () => pending.promise,
            onResult: () => {
                coordinator.stop();
                throw callbackError;
            },
        });
        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
        const finishing = coordinator.finish();

        pending.resolve(acceptedReadings);

        await expect(finishing).rejects.toBe(callbackError);
    });

    it("continues draining when a failure-result callback throws", async () => {
        const statuses: string[] = [];
        const callbackError = new Error("failure callback failed");
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => {
                throw new Error("OCR failed");
            },
            onResult: (result) => {
                statuses.push(result.status);
                throw callbackError;
            },
        });
        pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);

        await expect(coordinator.finish()).rejects.toBe(callbackError);
        expect(statuses).toEqual(["failed"]);
    });

    it("rejects a thenable-returning callback without awaiting it or blocking later results", async () => {
        const statuses: string[] = [];
        const callbackCompletion = deferred<void>();
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => acceptedReadings,
            onResult: (result) => {
                statuses.push(result.status);
                if (statuses.length === 1) return callbackCompletion.promise;
            },
        });
        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);

        await expect(coordinator.finish()).rejects.toThrow("Live loot result callbacks must be synchronous.");
        expect(statuses).toEqual(["recognized", "recognized"]);
        callbackCompletion.reject(new Error("late callback rejection"));
        await Promise.resolve();
        await Promise.resolve();
    });

    it("publishes a stable finish promise before a callback can finish reentrantly", async () => {
        let callbackFinish: Promise<void> | undefined;
        let coordinator: LiveLootCoordinator;
        coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => acceptedReadings,
            onResult: () => {
                callbackFinish = coordinator.finish();
            },
        });
        pushRowSequence(coordinator, [0, 1, 1]);

        const finish = coordinator.finish();
        expect(callbackFinish).toBe(finish);
        await finish;
    });

    it("reports a callback that returns finish as misuse without deadlocking", async () => {
        const callbackStarted = deferred<void>();
        const delivered: Array<string | null> = [];
        let callbackFinish: Promise<void> | undefined;
        let coordinator: LiveLootCoordinator;
        coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 2,
            readText: async () => acceptedReadings,
            onResult: (result) => {
                delivered.push(result.eventId);
                if (delivered.length !== 1) return;
                callbackFinish = coordinator.finish();
                callbackStarted.resolve();
                return callbackFinish;
            },
        });
        pushRowSequence(coordinator, [0, 2, 2, 2, 2, 2]);

        await callbackStarted.promise;
        expect(callbackFinish).toBeDefined();
        expect(coordinator.finish()).toBe(callbackFinish);
        await expect(callbackFinish).rejects.toThrow("Live loot result callbacks must be synchronous.");
        expect(delivered).toEqual(["detected-0001", "detected-0002"]);
    });

    it("finalizes an ended insufficient track without waiting for finish", () => {
        const results: LiveLootRecognitionResult[] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => acceptedReadings,
            onResult: (result) => {
                results.push(result);
            },
        });
        pushRowSequence(coordinator, [0, 1, 1, 0, 0, 0]);

        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
            eventId: "detected-0001",
            status: "withheld",
            reason: "insufficient-observations",
        });
    });

    it("settles insufficient terminal observations and makes finish idempotent", async () => {
        const results: LiveLootRecognitionResult[] = [];
        let readCount = 0;
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async () => {
                readCount += 1;
                return acceptedReadings;
            },
            onResult: (result) => {
                results.push(result);
            },
        });
        pushRowSequence(coordinator, [0, 1, 1]);

        const firstFinish = coordinator.finish();
        expect(coordinator.finish()).toBe(firstFinish);
        await firstFinish;
        coordinator.stop();
        coordinator.stop();

        expect(readCount).toBe(0);
        expect(results).toEqual([
            {
                eventId: "detected-0001",
                firstFrame: 1,
                selectedFrames: [],
                itemName: null,
                quantity: null,
                status: "withheld",
                reason: "insufficient-observations",
                capture: expect.objectContaining({ pixels: expect.any(Uint8ClampedArray) }),
            },
        ]);
        expect(() => coordinator.pushFrame(packedFrame(1))).toThrow("stopped or finished");
    });

    it("keeps only the configured bounded rolling frame window", async () => {
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: [],
            retainedFrameCount: 5,
            readText: async () => [],
            onResult: () => undefined,
        });
        for (let index = 0; index < 20; index += 1) {
            coordinator.pushFrame(packedFrame(0));
            expect(coordinator.retainedFrameCount).toBeLessThanOrEqual(5);
        }
        expect(coordinator.retainedFrameCount).toBe(5);

        await coordinator.finish();
        expect(coordinator.retainedFrameCount).toBe(0);

        expect(
            () =>
                new LiveLootCoordinator({
                    profile: streamingProfile,
                    dictionary: [],
                    maxPendingResults: 0,
                    readText: async () => [],
                    onResult: () => undefined,
                }),
        ).toThrow("positive integer");
        expect(
            () =>
                new LiveLootCoordinator({
                    profile: streamingProfile,
                    dictionary: [],
                    ocrSelection: { frameCount: 1 },
                    readText: async () => [],
                    onResult: () => undefined,
                }),
        ).toThrow("at least two");
        expect(
            () =>
                new LiveLootCoordinator({
                    profile: streamingProfile,
                    dictionary: [],
                    retainedFrameCount: 4,
                    ocrSelection: { frameCount: 4 },
                    readText: async () => [],
                    onResult: () => undefined,
                }),
        ).toThrow("birth confirmation");
        expect(
            () =>
                new LiveLootCoordinator({
                    profile: streamingProfile,
                    dictionary: [],
                    ocrBounds: { left: 0, right: streamingProfile.width + 1, top: 0, bottom: 1 },
                    readText: async () => [],
                    onResult: () => undefined,
                }),
        ).toThrow("OCR bounds");
    });

    it("bounds track and observation retention across repeated long-stream events", async () => {
        const firstRead = deferred<readonly (readonly string[])[]>();
        let readCount = 0;
        const results: LiveLootRecognitionResult[] = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 1,
            maxPendingResults: 2,
            readText: () => {
                readCount += 1;
                return firstRead.promise;
            },
            onResult: (result) => {
                results.push(result);
            },
        });
        coordinator.pushFrame(packedFrame(0));
        for (let cycle = 0; cycle < 25; cycle += 1) {
            for (const count of [1, 1, 1, 1, 1, 0, 0, 0]) {
                coordinator.pushFrame(packedFrame(count));
                expect(coordinator.retainedFrameCount).toBeLessThanOrEqual(4);
                expect(coordinator.retainedTrackCount).toBeLessThanOrEqual(streamingProfile.maxRows);
                expect(coordinator.retainedObservationCount).toBeLessThanOrEqual(streamingProfile.maxRows * 3);
                expect(coordinator.pendingCandidateCount).toBeLessThanOrEqual(streamingProfile.maxRows);
                expect(coordinator.queuedDeliveryCount).toBeLessThanOrEqual(1 + 2 + 1);
                expect(coordinator.queuedSummaryCount).toBeLessThanOrEqual(1);
            }
        }
        expect(readCount).toBe(1);

        const finishing = coordinator.finish();
        firstRead.resolve(acceptedReadings);
        await finishing;
        expect(coordinator.retainedTrackCount).toBe(0);
        expect(coordinator.retainedObservationCount).toBe(0);
        expect(coordinator.pendingCandidateCount).toBe(0);
        expect(results.map(({ status }) => status)).toEqual(["recognized", "dropped"]);
        expect(results[1]).toMatchObject({
            reason: "backpressure-summary",
            count: 24,
            backpressureCount: 24,
            resultOverflowCount: 0,
            firstEventId: "detected-0002",
            lastEventId: "detected-0025",
        });
        expect(results[1]).not.toHaveProperty("frames");
        expect(results[1]).not.toHaveProperty("roi");
    });

    it("bounds ordinary outcomes behind OCR and starts a later summary during summary delivery", async () => {
        const firstRead = deferred<readonly (readonly string[])[]>();
        const laterSummaryDelivered = deferred<void>();
        const results: LiveLootRecognitionResult[] = [];
        let readCount = 0;
        let expandedFirstSummary = false;
        let maximumQueued = 0;
        let coordinator: LiveLootCoordinator;

        function pushInsufficientEvents(count: number) {
            for (let cycle = 0; cycle < count; cycle += 1) {
                for (const rowCount of [1, 1, 0, 0, 0]) {
                    coordinator.pushFrame(packedFrame(rowCount));
                    maximumQueued = Math.max(maximumQueued, coordinator.queuedDeliveryCount);
                    expect(coordinator.queuedSummaryCount).toBeLessThanOrEqual(1);
                }
            }
        }

        coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            maxPendingOcrJobs: 1,
            maxPendingResults: 1,
            readText: () => {
                readCount += 1;
                return firstRead.promise;
            },
            onResult: (result) => {
                results.push(result);
                if (result.reason === "result-overflow-summary" && !expandedFirstSummary) {
                    expandedFirstSummary = true;
                    pushInsufficientEvents(3);
                } else if (result.reason === "result-overflow-summary") {
                    laterSummaryDelivered.resolve();
                }
            },
        });
        coordinator.pushFrame(packedFrame(0));
        for (const rowCount of [1, 1, 1, 1, 1, 0, 0, 0]) coordinator.pushFrame(packedFrame(rowCount));
        pushInsufficientEvents(3);
        expect(results).toEqual([]);
        expect(readCount).toBe(1);
        expect(maximumQueued).toBeLessThanOrEqual(1 + 1 + 1);

        firstRead.resolve(acceptedReadings);
        await laterSummaryDelivered.promise;
        await coordinator.finish();
        expect(results).toHaveLength(4);
        expect(results[0]).toMatchObject({
            eventId: "detected-0001",
            status: "recognized",
        });
        expect(results[1]).toMatchObject({
            eventId: "detected-0002",
            reason: "insufficient-observations",
        });
        expect(results[2]).toMatchObject({
            eventId: null,
            reason: "result-overflow-summary",
            count: 2,
            backpressureCount: 0,
            resultOverflowCount: 2,
            firstEventId: "detected-0003",
            lastEventId: "detected-0004",
        });
        expect(results[2]).not.toHaveProperty("frames");
        expect(results[2]).not.toHaveProperty("roi");
        expect(results[3]).toMatchObject({
            eventId: null,
            reason: "result-overflow-summary",
            count: 3,
            backpressureCount: 0,
            resultOverflowCount: 3,
            firstEventId: "detected-0005",
            lastEventId: "detected-0007",
        });
    });
});

describe("notification evidence regressions", () => {
    it("rejects bright neutral texture spread above and below the text baseline", () => {
        const frame = packedFrame(0);
        for (let y = 60; y <= 80; y += 2) {
            for (let x = 28; x < 94; x += 4) frame.pixels.fill(255, (y * 100 + x) * 4, (y * 100 + x) * 4 + 4);
        }
        expect(analyzeLootRoiFrame(frame, streamingProfile).count).toBe(0);
    });

    it("rejects warm scenery even when its edges fall on the text baseline", () => {
        const frame = packedFrame(1);
        for (let x = 28; x < 94; x += 4) frame.pixels.set([180, 160, 130, 255], (70 * 100 + x) * 4);
        expect(analyzeLootRoiFrame(frame, streamingProfile).count).toBe(0);
    });

    it("requires lettering in one of the first two frames of a lone drop", () => {
        const frame = packedFrame(1);
        for (let i = 0; i < frame.pixels.length; i += 4) {
            frame.pixels.fill(frame.pixels[i] === 0 ? 100 : 160, i, i + 3);
        }
        const empty = analyzeLootRoiFrame(packedFrame(0), streamingProfile);
        const faint = analyzeLootRoiFrame(frame, streamingProfile);
        const clear = analyzeLootRoiFrame(packedFrame(1), streamingProfile);
        expect(faint).toMatchObject({ interference: false, count: 1 });
        expect(rowBirthCount(empty, faint, faint, streamingProfile.rowThreshold, lootFingerprintDistance)).toBe(0);
        expect(rowBirthCount(empty, clear, faint, streamingProfile.rowThreshold, lootFingerprintDistance)).toBe(1);
        expect(rowBirthCount(empty, faint, clear, streamingProfile.rowThreshold, lootFingerprintDistance)).toBe(1);
    });

    it("keeps a faint upper row over a clear margin and rejects it when only texture remains", () => {
        const frame = packedFrame(2);
        for (let i = 0; i < 50 * frame.width * 4; i += 4) {
            frame.pixels.fill(frame.pixels[i] === 0 ? 100 : 160, i, i + 3);
        }
        expect(analyzeLootRoiFrame(frame, streamingProfile).count).toBe(2);
        frame.pixels.set([255, 255, 255, 255], (32 * frame.width + 28) * 4);
        expect(analyzeLootRoiFrame(frame, streamingProfile)).toMatchObject({ interference: false, count: 1 });
        // A fading top row has twice as long to dim between samples at 8 FPS.
        const quiet = { ...streamingProfile, rowThreshold: 12 };
        expect(analyzeLootRoiFrame(frame, quiet, "korean", false, 8).count).toBe(2);
        expect(analyzeLootRoiFrame(frame, quiet, "korean", false, 16).count).toBe(1);
        expect(analyzeLootRoiFrame(frame, streamingProfile, "korean", false, 8).count).toBe(1);
        for (const x of [28, 32]) frame.pixels.set([255, 255, 255, 255], (40 * frame.width + x) * 4);
        expect(analyzeLootRoiFrame(frame, streamingProfile).count).toBe(2);
    });

    it.each([8, 16] as const)("checks outlines for five minutes after interference at %i FPS", async (sampleFps) => {
        const frame = packedFrame(1);
        for (let i = 0; i < frame.pixels.length; i += 4) {
            if (frame.pixels[i] === 0) frame.pixels.fill(180, i, i + 3);
        }
        const lowContrast = () => ({ ...frame, pixels: frame.pixels.slice() });
        const noise = packedFrame(0);
        for (let x = 28; x < 56; x += 4) noise.pixels.set([255, 255, 255, 255], (32 * noise.width + x) * 4);
        expect(analyzeLootRoiFrame(noise, streamingProfile).interference).toBe(true);
        expect(analyzeLootRoiFrame(frame, streamingProfile).count).toBe(1);

        const arrivals: number[] = [];
        const coordinator = new LiveLootCoordinator({
            sampleFps,
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async (frames) => frames.map(() => ["Black Stone x 2"]),
            onResult: (result) => arrivals.push(result.firstFrame),
        });
        coordinator.pushFrame(noise);
        for (let i = 0; i < 8; i++) coordinator.pushFrame(lowContrast());
        for (let i = 0; i < 8; i++) coordinator.pushFrame(packedFrame(1));

        // The same faint line spans the expiry. Only frames after the hold can start a new track.
        const hold = 5 * 60 * sampleFps;
        for (let i = 17; i <= hold - 8; i++) coordinator.pushFrame(packedFrame(0));
        for (let i = 0; i < 16; i++) coordinator.pushFrame(lowContrast());
        await coordinator.finish();
        expect(arrivals).toEqual([9, hold + 1]);
    });

    it("ignores scenery beyond text whitespace without ignoring another quantity digit", () => {
        const full = new Uint8Array(80);
        full.fill(3, 0, 25);
        full.set([6, 2, 4], 27);
        const base = { full, quantity: full.slice(20) };
        const scenery = full.slice();
        scenery.fill(10, 45);
        expect(lootFingerprintDistance(base, { full: scenery, quantity: scenery.slice(20) })).toBeCloseTo(0);
        const extraDigit = full.slice();
        extraDigit.set([10, 4, 3, 10, 6], 32);
        expect(lootFingerprintDistance(base, { full: extraDigit, quantity: extraDigit.slice(20) })).toBeGreaterThan(
            0.1,
        );
    });

    it("waits for visually consistent OCR frames within the same event", () => {
        const track = {
            id: "camera-motion",
            firstFrame: 0,
            baseline: false,
            observations: [0, 0.05, 0.3, 0.31, 0.32].map((fingerprint, frame) => ({
                frame,
                slot: 4,
                centerY: 204,
                score: 300,
                fingerprint,
            })),
        };
        expect(
            selectLootOcrObservations(track, 100, undefined, distance).map((observation) => observation.frame),
        ).toEqual([2, 3, 4]);
    });

    it("requires a changed row to remain different from its predecessor", () => {
        expect(rowBirthCount(row([0]), row([0.15]), row([0.02]), 100, distance)).toBe(0);
        expect(rowBirthCount(row([0]), row([0.15]), row([0.16]), 100, distance)).toBe(1);
    });

    it("retains a readable new drop when older rows expire in the same frame", () => {
        const previous = row([1, 2, 3]);
        const current = row([3, 4], [200, 110]);
        expect(rowBirthCount(previous, current, current, 100, distance)).toBe(1);
    });

    it("allows a strongly different shorter item while the existing stack loses brightness", () => {
        const previous = row([1, 2, 3], [600, 600, 600]);
        const current = row([2.2, 3, 4], [300, 300, 250]);
        const next = row([3, 4, 3], [300, 250, 300]);
        expect(rowBirthCount(previous, current, next, 100, distance)).toBe(1);
    });

    it("confirms a short replacement below twice the row threshold", () => {
        const previous = row([0], [717]);
        const current = row([0.44], [346]);
        expect(rowBirthCount(previous, current, current, 196, distance)).toBe(1);
        expect(rowBirthCount(previous, current, previous, 196, distance)).toBe(0);
        const weakChange = row([0.15], [346]);
        expect(rowBirthCount(previous, weakChange, weakChange, 196, distance)).toBe(0);
    });

    it("keeps identities through a confirmed stack shift while the top row fades", () => {
        const previous = row([1, 2, 3, 4], [972, 673, 519, 705]);
        const current = row([2, 3, 4, 5], [649, 502, 609, 632]);
        expect(rowBirthCount(previous, current, current, 196, distance)).toBe(1);
        const stationaryFade = row([1, 2, 3, 4], [649, 502, 609, 632]);
        expect(rowBirthCount(previous, stationaryFade, stationaryFade, 196, distance)).toBe(0);
        const tracks = trackLootRows([previous, current, current], 196, distance);
        expect(tracks.filter((track) => !track.baseline)).toHaveLength(1);
        expect(tracks[2].observations.map(({ slot }) => slot)).toEqual([3, 2, 2]);
    });

    it("requires a lone new row to keep its name or its fingerprint for a second frame", () => {
        const name = { contrast: new Uint16Array([100, 0]), visibility: 183 };
        const other = { contrast: new Uint16Array([0, 100]), visibility: 192 };
        const first = { ...row([1]), appearances: [name] };
        const changed = { ...row([1.3]), appearances: [other] };
        expect(rowBirthCount(row([]), first, changed, 100, distance)).toBe(0);
        expect(rowBirthCount(row([]), first, { ...changed, appearances: [name] }, 100, distance)).toBe(1);
        expect(rowBirthCount(row([]), first, { ...first, appearances: [other] }, 100, distance)).toBe(1);
        expect(rowBirthCount(row([]), first, row([1, 1.3]), 100, distance)).toBe(1);
    });

    it("does not count brighter scenery behind repeated rows as another copy", () => {
        const previous = row([1, 1, 1], [555, 758, 802]);
        const ornament = row([1.3, 1.01, 1], [834, 886, 796]);
        const fading = row([1, 1], [647, 703]);
        expect(rowBirthCount(previous, ornament, fading, 196, distance)).toBe(0);

        const full = row([1, 1, 1, 1, 1]);
        const brighter = row([1, 1, 1, 1, 1], [748, 827, 776, 927, 1014]);
        expect(rowBirthCount(full, brighter, brighter, 196, distance)).toBe(0);
        const trim = row([1, 1, 1, 1.024, 1.031], [748, 827, 776, 927, 1014]);
        expect(rowBirthCount(full, trim, trim, 196, distance)).toBe(0);
        const newItem = row([1, 1, 1, 1, 2], [748, 827, 776, 927, 1014]);
        expect(rowBirthCount(full, newItem, newItem, 196, distance)).toBe(1);
    });

    it("keeps different items in their slots when only the scenery brightens", () => {
        const previous = row([1, 1, 2, 1], [580, 580, 600, 588]);
        const flash = row([1.009, 1.004, 2.003, 1.004], [921, 862, 921, 953]);
        expect(rowBirthCount(previous, flash, previous, 196, distance)).toBe(0);
        expect(rowBirthCount(previous, flash, flash, 196, distance)).toBe(0);

        const shifted = row([1, 2, 1, 1], [921, 862, 921, 953]);
        expect(rowBirthCount(previous, shifted, shifted, 196, distance)).toBe(1);
    });

    it("does not count a confirmed shift again when the stationary stack brightens", () => {
        const previous = row([0, 1, 2], [443, 751, 1077]);
        const shifted = row([1, 2, 1], [711, 759, 594]);
        const brighter = row([1, 2, 1], [1027, 881, 687]);
        const tracks = trackLootRows([previous, shifted, brighter, brighter], 196, distance);
        expect(tracks.filter((track) => !track.baseline).map((track) => track.firstFrame)).toEqual([1]);
        const newItem = row([2, 1, 3], [1027, 881, 687]);
        const distinct = trackLootRows([previous, shifted, newItem, newItem], 196, distance);
        expect(distinct.filter((track) => !track.baseline).map((track) => track.firstFrame)).toEqual([1, 2]);
        const growing = row([0, 1, 2, 1], [443, 751, 1077, 594]);
        const identicalAddition = row([0, 1, 2, 1, 1], [443, 751, 1077, 594, 594]);
        const additions = trackLootRows([previous, growing, identicalAddition, identicalAddition], 196, distance);
        expect(additions.filter((track) => !track.baseline).map((track) => track.firstFrame)).toEqual([1, 2]);
    });

    it.each([
        [56, 65],
        [64, 73],
        [92, 96],
    ])("bounds OCR after glyph %i while retaining the trailing gap and long names", async (lastGlyph, right) => {
        const bounds: Array<LiveLootOcrFrame["bounds"]> = [];
        const coordinator = new LiveLootCoordinator({
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async (frames) => {
                bounds.push(...frames.map((frame) => frame.bounds));
                return acceptedReadings;
            },
            onResult: () => undefined,
        });
        coordinator.pushFrame(packedFrame(0));
        for (let index = 0; index < 5; index += 1) {
            const frame = packedFrame(0);
            for (let x = 28; x <= lastGlyph; x += 4) {
                frame.pixels.fill(255, (70 * 100 + x) * 4, (70 * 100 + x) * 4 + 4);
            }
            // Scenery beyond the whitespace must not enlarge the text crop.
            frame.pixels.fill(255, (70 * 100 + 76) * 4, (70 * 100 + 76) * 4 + 4);
            coordinator.pushFrame(frame);
        }
        await coordinator.finish();
        expect(bounds).toEqual(Array.from({ length: 3 }, () => ({ left: 25, right, top: 58, bottom: 82 })));
    });

    it.each([
        [undefined, 45],
        ["korean", 45],
        ["strong-sword", 81],
    ] as const)("keeps tinted Strong Sword glyphs inside the OCR crop with font %s", async (font, right) => {
        const bounds: Array<LiveLootOcrFrame["bounds"]> = [];
        const coordinator = new LiveLootCoordinator({
            font,
            profile: streamingProfile,
            dictionary: ["WON Origin Shard"],
            readText: async (frames) => {
                bounds.push(...frames.map((frame) => frame.bounds));
                return frames.map(() => ["WON Origin Shard x 1"]);
            },
            onResult: () => undefined,
        });
        coordinator.pushFrame(packedFrame(0));
        for (let index = 0; index < 5; index++) {
            const frame = packedFrame(0);
            for (let x = 28; x <= 72; x += 4) {
                const color = x >= 40 && x <= 60 ? [230, 210, 185, 255] : [255, 255, 255, 255];
                frame.pixels.set(color, (70 * 100 + x) * 4);
            }
            // Bright scenery after the line's trailing whitespace must still be excluded.
            frame.pixels.set([255, 255, 255, 255], (70 * 100 + 92) * 4);
            const { ocrExtent, ...fingerprint } = analyzeLootRoiFrame(frame, streamingProfile, font).fingerprints[0];
            expect(fingerprint).toEqual(analyzeLootRoiFrame(frame, streamingProfile).fingerprints[0]);
            expect(ocrExtent).toBe(font === "strong-sword" ? 54 : undefined);
            coordinator.pushFrame(frame);
        }
        await coordinator.finish();
        expect(bounds).toEqual(Array.from({ length: 3 }, () => ({ left: 25, right, top: 58, bottom: 82 })));
    });

    it("accepts trailing OCR punctuation but rejects ambiguous quantities and trailing words", () => {
        expect(parseLootQuantity("Embers of Ynix - Armor x1 .")).toBe(1);
        expect(parseLootQuantity("Branch of Abundance x10 -")).toBe(10);
        expect(parseLootItem("Branch of Abundance x10 -", ["Branch of Abundance"])).toBe("Branch of Abundance");
        expect(parseLootQuantity("Branch of Abundance x 10 ”")).toBe(10);
        expect(parseLootItem("Branch of Abundance x 10 ”", ["Branch of Abundance"])).toBe("Branch of Abundance");
        expect(parseLootItem("Embers of Ynix = Armor x1 .", ["Embers of Ynix - Armor"])).toBe("Embers of Ynix - Armor");
        for (const suffix of ["1.5", "1,000", "1 extra", "-1", "1 2", "1 - 2", "1 - extra"]) {
            expect(parseLootQuantity(`Black Stone x ${suffix}`)).toBeNull();
        }
    });
});

it("keeps original evidence and chooses clearer additional observations from a bounded window", () => {
    const observations = [1, 4, 3, 5, 2, 6].map((quality, frame) => ({
        frame,
        slot: 0,
        centerY: 70,
        score: 300,
        quality,
        fingerprint: 1,
    }));
    const track = { id: "test", firstFrame: 0, baseline: false, observations };
    expect(
        selectLootOcrObservations(track, 100, { delayFrames: 0, windowFrames: 6, maximumFrameCount: 5 }, distance).map(
            ({ frame }) => frame,
        ),
    ).toEqual([0, 1, 2, 3, 5]);
});

it("flushes short tracks at finish and keeps the extended selection window bounded", async () => {
    const calls: number[][] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 5 },
        readText: async (frames) => {
            calls.push(frames.map(({ frame }) => frame));
            return acceptedReadings;
        },
        onResult: () => {},
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1]);
    expect(calls).toEqual([]);
    await coordinator.finish();
    expect(calls).toEqual([[2, 3, 4]]);
    expect(coordinator.retainedFrameCount).toBe(0);
});

it("keeps a clean three-frame run when a later observation is occluded", () => {
    const track = {
        id: "test",
        firstFrame: 0,
        baseline: false,
        observations: [1, 1, 1, 2, 2].map((fingerprint, frame) => ({
            frame,
            slot: 0,
            centerY: 70,
            score: 300,
            fingerprint,
        })),
    };
    expect(
        selectLootOcrObservations(track, 100, { delayFrames: 0, windowFrames: 5 }, distance).map(({ frame }) => frame),
    ).toEqual([0, 1, 2]);
});

it.each([false, true])("reads additional frames only for unresolved events (unresolved: %s)", async (unresolved) => {
    const calls: number[][] = [];
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: async (frames) => {
            calls.push(frames.map(({ frame }) => frame));
            return calls.length === 1 && unresolved
                ? [["Black Stone x 2"], ["noise"], ["noise"]]
                : frames.map(() => ["Black Stone x 2"]);
        },
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(coordinator.retainedFrameCount).toBeLessThanOrEqual(7);
    await coordinator.finish();
    expect(calls).toEqual(
        unresolved
            ? [
                  [2, 3, 4],
                  [5, 6],
              ]
            : [[2, 3, 4]],
    );
    expect(results).toEqual([
        expect.objectContaining({
            status: "recognized",
            quantity: 2,
            selectedFrames: unresolved ? [2, 3, 4, 5, 6] : [2, 3, 4],
        }),
    ]);
});

it("keeps conflicting OCR evidence withheld without reading supplementary frames", async () => {
    let calls = 0;
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: async (frames) =>
            ++calls === 1
                ? [["Black Stone x 2"], ["Black Stone x 3"], ["Black Stone x 3"]]
                : frames.map(() => ["Black Stone x 3"]),
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1, 1, 1, 1]);
    await coordinator.finish();
    // Two confidently different primary readings veto consensus, so agreeing later frames could not change it.
    expect(calls).toBe(1);
    expect(results).toEqual([
        expect.objectContaining({ status: "withheld", reason: "consensus-withheld", quantity: null }),
    ]);
});

it("does not replace the first usable run with a longer different row", () => {
    const track = {
        id: "test",
        firstFrame: 0,
        baseline: false,
        observations: [1, 1, 1, 2, 2, 2, 2].map((fingerprint, frame) => ({
            frame,
            slot: 0,
            centerY: 70,
            score: 300,
            fingerprint,
        })),
    };
    expect(
        selectLootOcrObservations(track, 100, { delayFrames: 0, windowFrames: 6, maximumFrameCount: 5 }, distance).map(
            ({ frame }) => frame,
        ),
    ).toEqual([0, 1, 2]);
});

it("reads a short event before its original frames leave the rolling buffer", async () => {
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: async (frames) => frames.map(() => ["Black Stone x 2"]),
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
    await coordinator.finish();
    expect(results).toEqual([
        expect.objectContaining({ status: "recognized", quantity: 2, selectedFrames: [2, 3, 4] }),
    ]);
});

it("releases supplementary frames and suppresses late results when stopped during the second OCR call", async () => {
    const pending = deferred<readonly (readonly string[])[]>();
    const started = deferred<void>();
    const results: LiveLootRecognitionResult[] = [];
    const calls: Array<readonly LiveLootOcrFrame[]> = [];
    let signal: AbortSignal | undefined;
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: (frames, readerSignal) => {
            calls.push(frames);
            if (calls.length === 1) return Promise.resolve([["Black Stone x 2"], ["noise"], ["noise"]]);
            signal = readerSignal;
            started.resolve();
            return pending.promise;
        },
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1, 1, 1, 1]);
    const finish = coordinator.finish();
    await started.promise;
    expect(calls.map((frames) => frames.length)).toEqual([0, 2]);
    coordinator.stop();
    await finish;
    expect(signal?.aborted).toBe(true);
    expect(calls.map((frames) => frames.length)).toEqual([0, 0]);
    expect(coordinator.retainedFrameCount).toBe(0);
    expect(coordinator.pendingOcrJobCount).toBe(0);
    pending.resolve([["Black Stone x 2"], ["Black Stone x 2"]]);
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([]);
});

it("releases the unread frames and suppresses late results when stopped after a split agreement read", async () => {
    const pending = deferred<readonly (readonly string[])[]>();
    const started = deferred<void>();
    const results: LiveLootRecognitionResult[] = [];
    const calls: Array<readonly LiveLootOcrFrame[]> = [];
    let signal: AbortSignal | undefined;
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrAgreementFrames: 2,
        readText: (frames, readerSignal) => {
            calls.push(frames);
            if (calls.length === 1) return Promise.resolve([["Black Stone x 2"], ["noise"]]);
            signal = readerSignal;
            started.resolve();
            return pending.promise;
        },
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
    const finish = coordinator.finish();
    await started.promise;
    // The first read's frames are let go as the second read starts.
    expect(calls.map((frames) => frames.length)).toEqual([0, 1]);
    coordinator.stop();
    await finish;
    expect(signal?.aborted).toBe(true);
    expect(calls.map((frames) => frames.length)).toEqual([0, 0]);
    expect(coordinator.retainedFrameCount).toBe(0);
    expect(coordinator.pendingOcrJobCount).toBe(0);
    pending.resolve([["Black Stone x 2"]]);
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([]);
});

it("does not read the remaining frames when stopped during the agreement read", async () => {
    const pending = deferred<readonly (readonly string[])[]>();
    const started = deferred<void>();
    const calls: number[][] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrAgreementFrames: 2,
        readText: (frames) => {
            calls.push(frames.map(({ frame }) => frame));
            started.resolve();
            return pending.promise;
        },
        onResult: () => undefined,
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1]);
    const finish = coordinator.finish();
    await started.promise;
    coordinator.stop();
    // A reader that resolves after the abort instead of rejecting.
    pending.resolve([]);
    await finish;
    await Promise.resolve();
    expect(calls).toEqual([[2, 3]]);
    expect(coordinator.retainedFrameCount).toBe(0);
});

describe("brightness ledger", () => {
    /**
     * Rows of the given text gray levels, bottom row first; 0 is no row. Dense enough for the ledger to read. A
     * narrower row has other text to the tracker and the same brightness to the ledger.
     */
    function shaded(levels: number[], right = 94) {
        const frame = packedFrame(0);
        levels.forEach((level, rowIndex) => {
            const centerY = streamingProfile.bottomCenter - rowIndex * streamingProfile.spacing;
            for (let x = 28; x < right && level > 0; x += 2) {
                const offset = (centerY * streamingProfile.width + x) * 4;
                frame.pixels.fill(level, offset, offset + 3);
            }
        });
        return frame;
    }

    const repeat = <T>(count: number, item: () => T) => Array.from({ length: count }, item);

    function onGray(levels: number[]) {
        const frame = shaded(levels);
        for (let i = 0; i < frame.pixels.length; i += 4) {
            if (frame.pixels[i] === 0) frame.pixels.fill(100, i, i + 3);
        }
        return frame;
    }

    /**
     * One drop shown for `frames` frames and then counted again: its text changes, which is a new row to the tracker,
     * while brightness shows the same fully shown row. 32 frames of rows teach the ledger the text luminance.
     */
    const countedAgain = (frames: number) => [
        packedFrame(0),
        ...repeat(frames, () => shaded([228])),
        ...repeat(3, () => shaded([228], 60)),
        shaded([171], 60),
        ...repeat(20, () => packedFrame(0)),
    ];

    async function run(frames: LootRoiFrame[], options: Partial<ConstructorParameters<typeof LiveLootCoordinator>[0]>) {
        const events: LootLedgerEvent[] = [];
        const firstFrames: number[] = [];
        const coordinator = new LiveLootCoordinator({
            sampleFps: 16,
            profile: streamingProfile,
            dictionary: ["Black Stone"],
            readText: async (read) => read.map(() => ["Black Stone x 2"]),
            onResult: (result) => firstFrames.push(result.firstFrame),
            onLedgerEvent: (event) => events.push(event),
            ...options,
        });
        for (const frame of frames) coordinator.pushFrame(frame);
        await coordinator.finish();
        return { events, firstFrames };
    }

    it.each([8, 16] as const)("recovers a lone row after two weak frames at %i FPS", async (sampleFps) => {
        const start = [packedFrame(0), onGray([160]), onGray([160])];
        const options = { sampleFps, correctArrivals: true };
        const clear = [...start, ...repeat(12, () => onGray([228]))];
        expect((await run(clear, options)).firstFrames).toEqual([2]);
        const weak = [...start, ...repeat(12, () => onGray([160])), packedFrame(0)];
        expect((await run(weak, options)).firstFrames).toEqual([]);
    });

    it.each([8, 16] as const)("keeps two drops when a fading upper row reappears at %i FPS", async (sampleFps) => {
        const speckled = onGray([228, 175]);
        speckled.pixels.set([230, 230, 230, 255], (32 * speckled.width + 28) * 4);
        const frames = [
            packedFrame(0),
            ...repeat(8, () => onGray([228])),
            ...repeat(7, () => onGray([228, 228])),
            speckled,
            onGray([228, 162]),
            onGray([228, 150]),
            ...repeat(10, () => onGray([228])),
        ];
        expect((await run(frames, { sampleFps, correctArrivals: true })).firstFrames).toEqual([1, 9]);
    });

    it("stays silent about a drop both the tracker and the ledger counted", async () => {
        const frames = [
            ...countedAgain(40).slice(0, 41),
            ...repeat(20, () => packedFrame(0)),
            ...repeat(20, () => shaded([228])),
        ];
        expect(await run(frames, {})).toEqual({ events: [], firstFrames: [1, 61] });
    });

    it("reports a lasting difference without changing recognition results", async () => {
        const audited = await run(countedAgain(40), {});
        expect(audited).toEqual({ events: [{ kind: "phantom", frame: 41, count: 1 }], firstFrames: [1, 41] });
        expect((await run(countedAgain(40), { onLedgerEvent: undefined })).firstFrames).toEqual([1, 41]);
    });

    it("drops a row counted without an arrival in row brightness", async () => {
        expect(await run(countedAgain(40), { correctArrivals: true })).toEqual({ events: [], firstFrames: [1] });
    });

    it("leaves the tracker's count alone until it has learned the text luminance", async () => {
        expect(await run(countedAgain(20), { correctArrivals: true })).toEqual({ events: [], firstFrames: [1, 21] });
    });

    it("drops what the detector finds on an empty list when it does not read like a row", async () => {
        // `packedFrame`'s row is too thin to read as text, like the carved floor the row detector took for a row.
        const frames = [
            ...countedAgain(40).slice(0, 41),
            ...repeat(20, () => packedFrame(0)),
            ...repeat(20, () => packedFrame(1)),
        ];
        expect((await run(frames, {})).firstFrames).toEqual([1, 61]);
        expect(await run(frames, { correctArrivals: true })).toEqual({ events: [], firstFrames: [1] });
    });

    it("leaves the tracker's count alone when rows are dimmer than the text luminance it learned", async () => {
        // Something brighter than the text taught the ledger too high a value. Real rows then never read as fully
        // shown, which must not count as proof that none of them arrived.
        const frames = [
            packedFrame(0),
            ...repeat(40, () => shaded([255])),
            ...repeat(20, () => packedFrame(0)),
            ...repeat(12, () => shaded([228])),
            ...repeat(12, () => shaded([228, 228])),
            ...repeat(20, () => packedFrame(0)),
        ];
        expect(await run(frames, { correctArrivals: true })).toEqual({ events: [], firstFrames: [1, 61, 73] });
    });

    it("audits only the default analyzer at 16 FPS", async () => {
        expect((await run(countedAgain(40), { sampleFps: 8 })).events).toEqual([]);
        const analyzeFrame = (frame: LootRoiFrame) => analyzeLootRoiFrame(frame, streamingProfile);
        expect((await run(countedAgain(40), { analyzeFrame })).events).toEqual([]);
    });

    it.each([228, 200])(
        "counts a drop the tracker missed when row brightness proves it arrived (text %i)",
        async (text) => {
            // An identical row arrives in frame 46 just as the one above it starts to fade, which text cannot show. The
            // ledger reads the rows against the text luminance it learned from this capture.
            const levels = [
                ...repeat(4, () => [1, 0]),
                ...repeat(40, () => [1, 1]),
                [1, 0.746],
                [1, 0.601],
                [1, 0.746],
                [1, 0.601],
                [1, 0.5],
                ...repeat(20, () => [1, 0.263]),
            ];
            const frames = () => levels.map((row) => shaded(row.map((opacity) => Math.round(opacity * text))));
            expect(await run(frames(), {})).toEqual({
                events: [{ kind: "missed", frame: 46, count: 1 }],
                firstFrames: [4],
            });
            expect(await run(frames(), { correctArrivals: true })).toEqual({ events: [], firstFrames: [4, 46] });
            // Builds that cannot record ROI samples recover drops without the audit.
            expect((await run(frames(), { correctArrivals: true, onLedgerEvent: undefined })).firstFrames).toEqual([
                4, 46,
            ]);
        },
    );

    it("ignores an audit callback that throws", async () => {
        const failing = await run(countedAgain(40), {
            onLedgerEvent: () => {
                throw new Error("audit failed");
            },
        });
        expect(failing.firstFrames).toEqual([1, 41]);
    });
});

it.each([false, true])("preserves OCR timing and read limits at 16 FPS (unresolved: %s)", async (unresolved) => {
    const calls: number[][] = [];
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        sampleFps: 16,
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: async (frames) => {
            calls.push(frames.map(({ frame }) => frame));
            return calls.length === 1 && unresolved
                ? [["Black Stone x 2"], ["noise"], ["noise"]]
                : frames.map(() => ["Black Stone x 2"]);
        },
        onResult: (result) => results.push(result),
    });
    coordinator.pushFrame(packedFrame(0));
    for (let index = 0; index < 12; index++) coordinator.pushFrame(packedFrame(1));
    expect(calls).toEqual([]);
    coordinator.pushFrame(packedFrame(1));
    coordinator.pushFrame(packedFrame(1));
    expect(coordinator.retainedFrameCount).toBe(12);
    await coordinator.finish();
    expect(calls).toEqual(
        unresolved
            ? [
                  [3, 5, 7],
                  [9, 11],
              ]
            : [[3, 5, 7]],
    );
    expect(results).toEqual([expect.objectContaining({ status: "recognized", quantity: 2 })]);
});

it.each([false, true])("uses learned recovery only for unresolved results (accepted OCR: %s)", async (accepted) => {
    let calls = 0;
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: async (frames) => frames.map(() => [accepted ? "Black Stone x 8" : "Black Stone x &"]),
        suggestQuantity: (frames, readings) => {
            calls++;
            expect(frames).toHaveLength(5);
            expect(readings).toHaveLength(5);
            return { quantity: 6, itemName: "Black Stone", automatic: true };
        },
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 1, 1, 1, 1]);
    await coordinator.finish();
    expect(calls).toBe(accepted ? 0 : 1);
    expect(results).toEqual([expect.objectContaining({ status: "recognized", quantity: accepted ? 8 : 6 })]);
    expect(results[0]).not.toHaveProperty("capture");
    if (!accepted) expect(results[0]).toHaveProperty("learnedQuantity", true);
});

it("keeps conflicting readings for review even when learning suggests automatic recovery", async () => {
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone", "Caphras Stone"],
        readText: async () => [["Black Stone x 6"], ["Caphras Stonex6"], ["Black Stone x 6"]],
        suggestQuantity: () => ({ quantity: 6, itemName: "Black Stone", automatic: true }),
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 0, 0]);
    await coordinator.finish();
    expect(results).toMatchObject([
        {
            status: "withheld",
            reason: "consensus-withheld",
            capture: { originalText: "Black Stone x 6" },
            quantitySuggestion: { quantity: 6, itemName: "Black Stone", automatic: false },
        },
    ]);
});

it("retains the original capture and readings when learned recovery needs confirmation", async () => {
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        readText: async (frames) => frames.map(() => ["Black Stone x &"]),
        suggestQuantity: () => ({ quantity: 6, itemName: "Black Stone", automatic: false }),
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 0, 0]);
    await coordinator.finish();
    expect(results).toEqual([
        expect.objectContaining({
            status: "withheld",
            quantity: null,
            capture: expect.objectContaining({ originalText: "Black Stone x &" }),
            quantitySuggestion: { quantity: 6, itemName: "Black Stone", automatic: false },
        }),
    ]);
});

it("keeps the crop and every selected frame's readings and raw passes together across supplementary OCR", async () => {
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        ocrSelection: { windowFrames: 6, maximumFrameCount: 5 },
        readText: async (frames) =>
            frames.map((frame) => {
                frame.diagnostics?.passes.push({
                    threshold: 150,
                    scale: 2,
                    region: "line",
                    text: `frame ${frame.frame}: Black Stone x &`,
                });
                return [`Black Stone x ? (${frame.frame})`];
            }),
        onResult: (result) => results.push(result),
    });
    const frames = [0, 1, 1, 1, 1, 1, 1, 1, 1].map(packedFrame);
    frames.forEach((frame, index) => {
        coordinator.pushFrame({ ...frame, captureBatch: { captureToken: 123, batchId: 100 + index } });
    });
    await coordinator.finish();
    const result = results[0];
    if (result.status === "dropped") throw Error("Expected an event");
    expect(result.capture?.ocrFrames).toHaveLength(5);
    expect(result.capture?.sourceFrame).toEqual(result.capture?.ocrFrames?.[0]);
    expect(result.capture?.sourceFrame).toMatchObject({
        frame: 2,
        captureToken: 123,
        batchId: 102,
        readings: ["Black Stone x ? (2)"],
        passes: [{ threshold: 150, scale: 2, region: "line", text: "frame 2: Black Stone x &" }],
    });
    expect(result.capture?.ocrFrames?.map((frame) => frame.frame)).toEqual(result.selectedFrames);
    expect(result.capture?.ocrFrames?.[4].readings).toEqual([`Black Stone x ? (${result.selectedFrames[4]})`]);
    expect(coordinator.retainedFrameCount).toBe(0);
});

it("preserves completed raw passes on OCR failure without inventing consensus readings", async () => {
    const results: LiveLootRecognitionResult[] = [];
    const coordinator = new LiveLootCoordinator({
        profile: streamingProfile,
        dictionary: ["Black Stone"],
        readText: async (frames) => {
            frames[0].diagnostics?.passes.push({ threshold: 130, scale: 2, region: "line", text: "Black Stone x 9" });
            throw Error("OCR stopped midway");
        },
        onResult: (result) => results.push(result),
    });
    pushRowSequence(coordinator, [0, 1, 1, 1, 1, 0, 0]);
    await coordinator.finish();
    expect(results[0]).toMatchObject({
        status: "failed",
        capture: { sourceFrame: { readings: [], passes: [{ text: "Black Stone x 9" }] } },
    });
});

it("checks intervening 16 FPS observations before selecting spaced OCR evidence", () => {
    const track = {
        id: "test",
        firstFrame: 0,
        baseline: false,
        observations: [1, 2, 1, 2, 1].map((fingerprint, frame) => ({
            frame,
            slot: 0,
            centerY: 70,
            score: 300,
            fingerprint,
        })),
    };
    expect(selectLootOcrObservations(track, 100, { delayFrames: 0, frameStep: 2 }, distance)).toEqual([]);
});

it.each([2, 3, 4])("retains an identical row through short 16 FPS gaps (%i empty samples)", (emptyCount) => {
    const tracker = new LootRowTracker(100, distance, { emptyFrameLimit: 4 });
    for (const rows of [row([1]), ...Array.from({ length: emptyCount }, () => row([])), row([1]), row([1])]) {
        tracker.push(rows);
    }
    expect(tracker.finish().filter(({ baseline }) => !baseline)).toHaveLength(emptyCount < 4 ? 0 : 1);
});

it.each([
    [2, 1],
    [4, 1],
    [4, 3],
] as const)(
    "counts only the new bottom row when the stack shifts during a short gap (limit %i, %i empty samples)",
    (emptyFrameLimit, emptyCount) => {
        const tracker = new LootRowTracker(100, distance, { emptyFrameLimit });
        const sequence = [
            row([1, 2, 3]),
            row([1, 2, 3]),
            ...Array.from({ length: emptyCount }, () => row([])),
            row([2, 3, 4]),
            row([2, 3, 4]),
            row([2, 3, 4]),
        ];
        for (const rows of sequence) tracker.push(rows);
        const births = tracker.finish().filter(({ baseline }) => !baseline);
        expect(births.map((track) => track.observations[track.observations.length - 1]?.fingerprint)).toEqual([4]);
    },
);

it.each([2, 4] as const)("counts every row when a short gap replaces the whole stack (limit %i)", (emptyFrameLimit) => {
    const tracker = new LootRowTracker(100, distance, { emptyFrameLimit });
    for (const rows of [row([1, 2, 3]), row([1, 2, 3]), row([]), row([4, 5, 6]), row([4, 5, 6]), row([4, 5, 6])]) {
        tracker.push(rows);
    }
    const births = tracker.finish().filter(({ baseline }) => !baseline);
    expect(births.map((track) => track.observations[track.observations.length - 1]?.fingerprint)).toEqual([4, 5, 6]);
});

it("rejects gradual changes between the spaced OCR frames at 16 FPS", () => {
    const track = {
        id: "drifting",
        firstFrame: 0,
        baseline: false,
        observations: [1, 1.06, 1.12, 1.18, 1.24].map((fingerprint, frame) => ({
            frame,
            slot: 0,
            centerY: 70,
            score: 300,
            fingerprint,
        })),
    };
    expect(selectLootOcrObservations(track, 100, { delayFrames: 0, frameStep: 2 }, distance)).toEqual([]);
});
