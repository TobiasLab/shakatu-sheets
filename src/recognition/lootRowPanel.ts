import { normalLootColumn } from "./displayCapture";
import type { LootDetectionProfile, LootRoiFrame } from "./liveLoot";
import { luminance } from "./lootPixels";

// The game draws every loot row on a translucent panel as tall as the row spacing: grey for most items, orange for
// some. Under a panel the scenery keeps about 40% of its contrast and takes on the panel's colour, and the panels of
// rows above one another touch. So the upper edge of the topmost row's panel is a line the scenery does not continue
// across. Limits from the 2,272 drops that arrived on an empty list in six recordings at 16 FPS: Korean at 80% and
// Strong Sword at 100%, over grass, pebbles and the stone floors of Magaia.

/** Pixel rows left out on each side of a line, so that an edge within three rows of it lies between the strips. */
const EDGE_GAP = 3;
/**
 * How far from where the profile puts a panel edge the edge is looked for as well. The capture region is placed by
 * hand, and the row detector still finds rows that sit this far off.
 */
const EDGE_SLACK = 4;
/** Pixel rows compared on each side of the edge. */
const EDGE_ROWS = 3;
/**
 * The most a colour channel changes across a line the scenery continues over. A panel edge changes one by 23 or more
 * in 99 of 100 drops, and by less than 16 in 5 of them, where the scenery is about as grey as the panel.
 */
const SCENERY_STEP = 15;
/**
 * The least of its texture the scenery keeps across such a line. Under a panel edge it keeps 0.41, and 0.6 or more in
 * 39 of the drops. Every drop that kept 0.6 or more changed colour by 32 or more, and every drop that changed colour
 * by 20 or less kept 0.47 or less.
 */
const SCENERY_TEXTURE = 0.7;
/** The least texture, in luminance steps between neighbouring pixels, that shows whether a panel flattened it. */
const MINIMUM_TEXTURE = 1.5;

/** The mean colour of pixel rows `top` to `top + rows`, and the mean luminance step between horizontal neighbours. */
function strip(frame: LootRoiFrame, left: number, right: number, top: number, rows: number) {
    let red = 0;
    let green = 0;
    let blue = 0;
    let texture = 0;
    for (let y = top; y < top + rows; y++) {
        let neighbour = 0;
        for (let x = left; x < right; x++) {
            const offset = (y * frame.width + x) * 4;
            const light = luminance(frame.pixels, offset);
            red += frame.pixels[offset];
            green += frame.pixels[offset + 1];
            blue += frame.pixels[offset + 2];
            if (x > left) texture += Math.abs(light - neighbour);
            neighbour = light;
        }
    }
    const pixels = rows * (right - left);
    return {
        red: red / pixels,
        green: green / pixels,
        blue: blue / pixels,
        texture: texture / (rows * (right - left - 1)),
    };
}

/**
 * Whether the scenery visibly continues across pixel row `edge`: no change of colour and no loss of texture. False
 * where that cannot be told: the line is too near the frame's border, or the scenery above it is too even.
 */
function continuesAcross(frame: LootRoiFrame, profile: LootDetectionProfile, edge: number) {
    const scale = profile.pixelScale ?? 1;
    const gap = Math.round(EDGE_GAP * scale);
    const rows = Math.round(EDGE_ROWS * scale);
    if (edge - gap - rows < 0 || edge + gap + rows > frame.height) return false;
    // The part of the panel left of where it thins out, without the item icon.
    const left = normalLootColumn(frame.width, 0.26);
    const right = normalLootColumn(frame.width, 0.666);
    const above = strip(frame, left, right, edge - gap - rows, rows);
    const below = strip(frame, left, right, edge + gap, rows);
    if (above.texture < MINIMUM_TEXTURE) return false;
    const step = Math.max(
        Math.abs(below.red - above.red),
        Math.abs(below.green - above.green),
        Math.abs(below.blue - above.blue),
    );
    return step <= SCENERY_STEP && below.texture >= above.texture * SCENERY_TEXTURE;
}

/** Whether the scenery continues wherever the panel of row `row` could end, 0 being the bottom row. */
function sceneryContinues(frame: LootRoiFrame, profile: LootDetectionProfile, row: number) {
    const edge = Math.ceil(profile.bottomCenter - row * profile.spacing - profile.spacing / 2);
    const slack = Math.round(EDGE_SLACK * (profile.pixelScale ?? 1));
    return [edge - slack, edge, edge + slack].every((line) => continuesAcross(frame, profile, line));
}

/**
 * How many of the `detectedRows` bottom rows the row detector found can be loot rows, in a list that was empty: as
 * many as lie under the highest panel edge. The scenery continuing over every line a panel could end at leaves none,
 * however much like text it looks. The line above the detected rows counts too, in case the detector missed a row
 * there. Where that line lies outside the frame, as above four rows and above a full list, all of them can be.
 */
export function lootPanelRows(frame: LootRoiFrame, profile: LootDetectionProfile, detectedRows: number) {
    for (let rows = detectedRows + 1; rows > 0; rows--) {
        if (!sceneryContinues(frame, profile, rows - 1)) return Math.min(rows, detectedRows);
    }
    return 0;
}
