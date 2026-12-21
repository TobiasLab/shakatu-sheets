import { createHash } from "node:crypto";
import { appendFile, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
    LiveLootCoordinator,
    NORMAL_LOOT_OCR_AGREEMENT_FRAMES,
    NORMAL_LOOT_OCR_SELECTION,
} from "../src/recognition/liveLoot.ts";
import { preprocessLootOcrFrame, readLootOcrFrame } from "../src/recognition/liveLootOcr.ts";
import { findLiveLootProfile, findRareLootGeometry } from "../src/recognition/liveLootProfiles.ts";
import { isLootFont } from "../src/recognition/lootFont.ts";
import { normalizeItem } from "../src/recognition/lootReadings.ts";
import {
    RARE_LOOT_OCR_SELECTION,
    RareLootFrameAnalyzer,
    rareLootDetectionProfile,
} from "../src/recognition/rareLoot.ts";
import { createLearningReplay, learningFrame } from "./loot-learning-replay.mjs";
import { decodeRoiFrames, minuteFolders } from "./loot-roi-decoder.mjs";

const args = process.argv.slice(2);
const root = args.shift();
const { values } = parseArgs({
    args,
    options: {
        validation: { type: "boolean" },
        "cold-cases": { type: "boolean" },
        ocr: { type: "boolean" },
        output: { type: "string" },
        annotations: { type: "string" },
        trace: { type: "string" },
        learning: { type: "string" },
        ledger: { type: "string" },
        ignore: { type: "string", multiple: true },
        "sample-step": { type: "string", default: "1" },
        "sample-offset": { type: "string", default: "0" },
    },
});
const split = values.validation ? "validation" : "development";
const useOcr = values.ocr ?? false;
const output = values.output;
const sampleStep = Number(values["sample-step"]);
const sampleOffset = Number(values["sample-offset"]);
if (![1, 2].includes(sampleStep) || !Number.isInteger(sampleOffset) || sampleOffset < 0 || sampleOffset >= sampleStep)
    throw new Error("Sampling requires --sample-step 1 or 2 and an offset smaller than the step.");
if (!root)
    throw new Error(
        "Usage: npm run benchmark:loot:roi -- <live-loot directory> [--validation] [--ocr] [--cold-cases] [--annotations labels.json] [--output report.json] [--trace readings.jsonl] [--learning learning.json] [--ledger ledger.json] [--ignore item-name]... [--sample-step 1|2] [--sample-offset 0|1]",
    );
if (values.learning && !useOcr) throw new Error("--learning needs --ocr: recognized readings are its labels.");
const reportPaths = [values.output, values.trace, values.learning, values.ledger].filter(Boolean);
for (const path of reportPaths) {
    const fromRoot = relative(resolve(root), resolve(path));
    if (!isAbsolute(fromRoot) && fromRoot.split(sep)[0] !== "..")
        throw new Error("Write analysis outside the source corpus.");
}
if (new Set(reportPaths.map((path) => resolve(path))).size !== reportPaths.length)
    throw new Error("Report, trace, learning and ledger paths must differ.");
if (values.trace) await writeFile(values.trace, "", { flag: "wx" });
const annotations = JSON.parse(await readFile(values.annotations ?? join(root, "annotations.json"), "utf8"));
const cases = JSON.parse(await readFile(new URL("./fixtures/loot-roi-cases.json", import.meta.url), "utf8"));
if (annotations.version !== 1 || !Array.isArray(annotations.runs) || !annotations.itemDictionary?.length)
    throw new Error("Unsupported ROI annotations.");
// As in the app, an ignored item leaves the recognition dictionary.
const ignoredItems = values.ignore ?? [];
const ignoredKeys = new Set(ignoredItems.map(normalizeItem));
const dictionary = annotations.itemDictionary.filter((name) => !ignoredKeys.has(normalizeItem(name)));

async function batchIds(directory) {
    const paths = [];
    for (const minute of await minuteFolders(directory)) {
        for (const name of (await readdir(join(directory, minute)))
            .filter((name) => /^frame-\d+\.png$/.test(name))
            .sort())
            paths.push(join(minute, name));
    }
    const ids = paths.map((path) => Number(/frame-(\d+)\.png$/.exec(path)[1]));
    if (!ids.length || ids.some((id, index) => !Number.isSafeInteger(id) || (index > 0 && id !== ids[index - 1] + 1)))
        throw new Error(`${directory}: missing or unordered batches; cannot replay as consecutive observations.`);
    return ids;
}

function compare(expected, results, ocr) {
    const remaining = [...results];
    let matched = 0;
    let correct = 0;
    for (const event of expected) {
        const index = remaining.findIndex(
            (result) =>
                result.firstBatchId >= event.firstBatchId &&
                result.firstBatchId <= (event.lastBatchId ?? event.firstBatchId + 1),
        );
        if (index < 0) continue;
        matched += 1;
        const [result] = remaining.splice(index, 1);
        if (result.status === "recognized" && result.itemName === event.item && result.quantity === event.quantity)
            correct += 1;
    }
    return {
        expected: expected.length,
        matched,
        missed: expected.length - matched,
        extra: remaining.length,
        ...(ocr ? { correct } : {}),
    };
}

let worker;
const report = {
    split,
    ocr: useOcr,
    note: "Accuracy replay waits for OCR; it does not measure real-time throughput. Unreviewed runs have diagnostic counts only.",
    runs: [],
};
const ledgerReport = {
    note: "Brightness ledger audit of normal loot: drops one counter saw and the other did not. Check the frames before trusting an entry.",
    runs: [],
};
const learningReport = {
    note: "Observation only: capture results are unchanged. Recognized OCR labels each event, as if a user confirmed every drop.",
    runs: [],
};
let failed = false;
try {
    if (useOcr) {
        const { createWorker, OEM, PSM } = await import("tesseract.js");
        worker = await createWorker("eng", OEM.LSTM_ONLY, {
            langPath: fileURLToPath(new URL("../public/ocr", import.meta.url)),
            cacheMethod: "none",
            gzip: true,
        });
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
    }
    for (const run of annotations.runs.filter((run) => run.split === split)) {
        if (!/^run-\d+-\d+-\d+$/.test(run.id)) throw new Error("Invalid run directory.");
        const directory = join(root, run.id);
        const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
        const font = run.font ?? manifest.font ?? "korean";
        if (!isLootFont(font)) throw new Error(`${run.id}: invalid font.`);
        const artifact = findLiveLootProfile(
            manifest.sourceDimensions?.width,
            manifest.sourceDimensions?.height,
            manifest.uiScalePercent,
            [362, 453].includes(manifest.normalCrop?.pixels?.width),
        );
        const rareGeometry = findRareLootGeometry(
            manifest.sourceDimensions?.width,
            manifest.sourceDimensions?.height,
            manifest.uiScalePercent,
            [400, 500].includes(manifest.rareCrop?.pixels?.width),
        );
        if (
            rareGeometry === null ||
            artifact === null ||
            manifest.version !== 1 ||
            manifest.sourceDimensions?.width !== artifact.capture.sourceWidth ||
            manifest.sourceDimensions?.height !== artifact.capture.sourceHeight ||
            manifest.uiScalePercent !== artifact.capture.uiScalePercent ||
            ![8, 16].includes(manifest.targetFps)
        )
            throw new Error(`${run.id}: unsupported capture profile.`);
        const normalIds = await batchIds(join(directory, "normal"));
        const rareIds = await batchIds(join(directory, "rare"));
        if (normalIds.length !== rareIds.length || normalIds.some((id, index) => id !== rareIds[index]))
            throw new Error(`${run.id}: normal/rare batches do not match.`);
        const normalCases = [...cases.filter((test) => test.run === run.id), ...(run.normalCases ?? [])];
        const replays = values["cold-cases"]
            ? normalCases.map((coldCase) => ({ kind: "normal", coldCase }))
            : [{ kind: "normal" }, { kind: "rare" }];
        const sampleFps = manifest.targetFps === 16 && sampleStep === 1 ? 16 : 8;
        for (const { kind, coldCase } of replays) {
            // Start each case with a fresh coordinator. Allow time to establish the prior stack and finish OCR.
            if (coldCase && (coldCase.firstBatchId < normalIds[0] || coldCase.lastBatchId > normalIds.at(-1)))
                throw new Error(`${coldCase.id}: case falls outside the recording.`);
            const padding = 2 * manifest.targetFps;
            const range = coldCase && {
                firstBatchId: coldCase.firstBatchId - padding,
                lastBatchId: coldCase.lastBatchId + padding,
            };
            const start = range ? Math.max(0, range.firstBatchId - normalIds[0]) : 0;
            const sourceIds = range ? normalIds.slice(start, range.lastBatchId - normalIds[0] + 1) : normalIds;
            const replayIds = sourceIds.filter((_, index) => (start + index) % sampleStep === sampleOffset);
            if (!replayIds.length) throw new Error(`${run.id}: no frames at the selected sampling offset.`);
            const runInfo = { run: run.id, ...(coldCase && { coldCase: coldCase.id }) };
            const profile = kind === "normal" ? artifact.profile : rareLootDetectionProfile(rareGeometry);
            const crop = manifest[`${kind}Crop`]?.pixels;
            if (crop?.width !== profile.width || crop?.height !== profile.height)
                throw new Error(`${run.id}: unsupported ${kind} geometry.`);
            const analyzer = new RareLootFrameAnalyzer(rareGeometry, sampleFps);
            const learning =
                values.learning && kind === "normal"
                    ? createLearningReplay(
                          {
                              font,
                              uiScalePercent: manifest.uiScalePercent,
                              sourceWidth: manifest.sourceDimensions.width,
                              sourceHeight: manifest.sourceDimensions.height,
                          },
                          annotations.itemDictionary,
                      )
                    : undefined;
            const learningFrames = new Map();
            const results = [];
            const ledgerEvents = [];
            let ocrJobs = 0;
            let ocrCalls = 0;
            let ocrPasses = 0;
            let lastOcrEventId;
            const coordinator = new LiveLootCoordinator({
                font,
                sampleFps,
                correctArrivals: true,
                // Learning scores automatic recovery on recognized drops, which needs every selected frame read.
                ocrAgreementFrames:
                    kind === "normal" && !values.learning ? NORMAL_LOOT_OCR_AGREEMENT_FRAMES : undefined,
                ocrSelection: NORMAL_LOOT_OCR_SELECTION,
                profile,
                dictionary,
                ignoredItems,
                ...(kind === "rare"
                    ? {
                          analyzeFrame: (frame) => analyzer.pushFrame(frame),
                          ocrSelection: RARE_LOOT_OCR_SELECTION,
                          ocrBounds: rareGeometry.ocrBounds,
                          ocrTextColor: "gold",
                      }
                    : {}),
                maxPendingOcrJobs: 8,
                readText: async (frames) => {
                    ocrCalls += 1;
                    if (frames[0]?.eventId !== lastOcrEventId) ocrJobs += 1;
                    lastOcrEventId = frames[0]?.eventId;
                    const readings = [];
                    for (const frame of frames) {
                        // The app records OCR passes, and automatic recovery checks them for conflicts.
                        if (values.trace || learning) frame.diagnostics = { passes: [] };
                        if (!worker) {
                            readings.push([]);
                            continue;
                        }
                        const texts = await readLootOcrFrame(
                            frame.textColor,
                            async (threshold, scale, region) => {
                                await worker.setParameters({
                                    tessedit_pageseg_mode: region === "quantity" ? "8" : "7",
                                    tessedit_char_whitelist: region === "quantity" ? "0123456789" : "",
                                });
                                const image = preprocessLootOcrFrame(
                                    frame.roi,
                                    frame.observation.centerY,
                                    threshold,
                                    region === "quantity" ? frame.observation.fingerprint.digits?.bounds : frame.bounds,
                                    frame.textColor,
                                    scale,
                                );
                                const grayscale = Buffer.alloc(image.width * image.height);
                                for (let i = 0; i < grayscale.length; i += 1) grayscale[i] = image.pixels[i * 4];
                                const pgm = Buffer.concat([
                                    Buffer.from(`P5\n${image.width} ${image.height}\n255\n`),
                                    grayscale,
                                ]);
                                ocrPasses += 1;
                                const text = (await worker.recognize(pgm)).data.text.trim();
                                frame.diagnostics?.passes.push({ threshold, scale, region, text });
                                return text;
                            },
                            frame.textColor !== "gold" && !!frame.observation.fingerprint.digits,
                            font,
                        );
                        readings.push(texts);
                        if (learning && frame.eventId) {
                            const observed = learningFrames.get(frame.eventId) ?? [];
                            observed.push(learningFrame(frame, texts));
                            learningFrames.set(frame.eventId, observed);
                        }
                    }
                    if (values.trace)
                        await appendFile(
                            values.trace,
                            `${JSON.stringify({
                                ...runInfo,
                                kind,
                                eventId: frames[0]?.eventId,
                                frames: frames.map((frame, index) => ({
                                    batchId: replayIds[frame.frame],
                                    centerY: frame.observation.centerY,
                                    bounds: frame.bounds,
                                    readings: readings[index],
                                    passes: frame.diagnostics?.passes,
                                })),
                            })}\n`,
                        );
                    return readings;
                },
                ...(values.ledger
                    ? {
                          onLedgerEvent: (event) =>
                              ledgerEvents.push({
                                  kind: event.kind,
                                  batchId: replayIds[event.frame],
                                  count: event.count,
                              }),
                      }
                    : {}),
                onResult: (result) => {
                    results.push({
                        ...result,
                        firstBatchId: replayIds[result.firstFrame],
                        selectedBatchIds: result.selectedFrames.map((frame) => replayIds[frame]),
                    });
                    if (learning) {
                        learning.event(result, learningFrames.get(result.eventId) ?? [], replayIds[result.firstFrame]);
                        learningFrames.delete(result.eventId);
                    }
                },
            });
            try {
                let sourceIndex = start;
                for await (const frame of decodeRoiFrames(
                    join(directory, kind),
                    profile.width,
                    profile.height,
                    sourceIds.length,
                    range,
                )) {
                    if (sourceIndex++ % sampleStep !== sampleOffset) continue;
                    coordinator.pushFrame(frame);
                    while (coordinator.pendingOcrJobCount > 0) await delay(1);
                }
                await coordinator.finish();
            } finally {
                coordinator.stop();
            }
            const expectedDigest =
                !coldCase && useOcr && sampleStep === 1 ? run.expectedResultsSha256?.[kind] : undefined;
            const matchesBaseline =
                expectedDigest === undefined
                    ? undefined
                    : createHash("sha256").update(JSON.stringify(results)).digest("hex") === expectedDigest;
            if (matchesBaseline === false) failed = true;
            const summary = {
                ...(matchesBaseline === undefined ? {} : { matchesBaseline }),
                ...runInfo,
                font,
                kind,
                frames: replayIds.length,
                sourceFrames: sourceIds.length,
                sampleStep,
                sampleOffset,
                candidates: results.length,
                ocrJobs,
                ocrCalls,
                ...(useOcr ? { ocrPasses } : {}),
                insufficient: results.filter((result) => result.reason === "insufficient-observations").length,
                ...(useOcr
                    ? {
                          recognized: results.filter((result) => result.status === "recognized").length,
                          ignored: results.filter((result) => result.status === "ignored").length,
                      }
                    : {}),
                reviewed: !coldCase && run[`${kind}Reviewed`] === true,
            };
            if (summary.reviewed) summary.comparison = compare(run[`${kind}Events`], results, useOcr);
            const reviewedCases =
                kind === "normal"
                    ? (coldCase ? [coldCase] : normalCases).map((test) => ({
                          id: test.id,
                          ...compare(
                              test.events,
                              results.filter(
                                  (result) =>
                                      result.firstBatchId >= test.firstBatchId &&
                                      result.firstBatchId <= test.lastBatchId,
                              ),
                              useOcr,
                          ),
                      }))
                    : [];
            for (const comparison of [...reviewedCases, ...(summary.comparison ? [summary.comparison] : [])]) {
                if (comparison.missed || comparison.extra || (useOcr && comparison.correct !== comparison.expected))
                    failed = true;
            }
            console.log(JSON.stringify({ ...summary, reviewedCases }));
            if (learning) {
                const learned = { ...runInfo, font, ...learning.report() };
                if (learned.automatic.wrong) failed = true;
                console.log(JSON.stringify({ learning: { ...learned, unresolved: learned.unresolved.length } }));
                learningReport.runs.push(learned);
            }
            if (values.ledger && kind === "normal") {
                const count = (wanted) =>
                    ledgerEvents.reduce((total, event) => total + (event.kind === wanted ? event.count : 0), 0);
                // The coordinator only audits 16 FPS input, so an 8 FPS replay has nothing to report.
                const audit = { ...runInfo, font, audited: sampleFps === 16, results: results.length };
                console.log(
                    JSON.stringify({ ledger: { ...audit, missed: count("missed"), phantom: count("phantom") } }),
                );
                ledgerReport.runs.push({ ...audit, events: ledgerEvents });
            }
            report.runs.push({ ...summary, reviewedCases, results });
        }
    }
    if (!report.runs.length)
        throw new Error(
            values["cold-cases"] ? `No reviewed normal loot cases in the ${split} split.` : `No ${split} runs.`,
        );
    if (output) await writeFile(resolve(output), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    if (values.learning)
        await writeFile(resolve(values.learning), `${JSON.stringify(learningReport, null, 2)}\n`, { flag: "wx" });
    if (values.ledger)
        await writeFile(resolve(values.ledger), `${JSON.stringify(ledgerReport, null, 2)}\n`, { flag: "wx" });
} finally {
    await worker?.terminate();
}
process.exitCode = failed ? 1 : 0;
