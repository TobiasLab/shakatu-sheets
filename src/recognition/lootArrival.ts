import { normalLootColumn } from "./displayCapture";
import type { LootDetectedRows, LootDetectionProfile, LootRoiFrame } from "./liveLoot";
import { chroma, luminance } from "./lootPixels";

export type LootRowAppearance = { contrast: Uint16Array; visibility: number };

/** Keep faint glyph edges for arrival evidence; these rows are not eligible for OCR by themselves. */
export function lootRowAppearances(frame: LootRoiFrame, profile: LootDetectionProfile): LootRowAppearance[] {
    const scale = profile.pixelScale ?? 1;
    const left = normalLootColumn(frame.width, 0.27);
    const right = normalLootColumn(frame.width, 0.55);
    const halfBand = Math.round(6 * scale);
    const step = Math.round(2 * scale) * 4;
    return Array.from({ length: profile.maxRows }, (_, slot) => {
        const center = profile.bottomCenter - (profile.maxRows - slot - 1) * profile.spacing;
        const contrast = new Uint16Array(right - left);
        const peaks = new Uint8Array(right - left);
        for (let x = left; x < right; x++) {
            for (let y = center - halfBand; y <= center + halfBand; y++) {
                const offset = (y * frame.width + x) * 4;
                if (chroma(frame.pixels, offset) > 55) continue;
                const value = luminance(frame.pixels, offset);
                const background = Math.min(
                    luminance(frame.pixels, offset - step),
                    luminance(frame.pixels, offset + step),
                    luminance(frame.pixels, offset - frame.width * step),
                    luminance(frame.pixels, offset + frame.width * step),
                );
                contrast[x - left] += Math.max(0, value - background - 12);
                peaks[x - left] = Math.max(peaks[x - left], value);
            }
        }
        peaks.sort();
        return { contrast, visibility: peaks[Math.floor(peaks.length * 0.7)] };
    });
}

function appearanceDistance(left: LootRowAppearance, right: LootRowAppearance) {
    let product = 0;
    let leftSquared = 0;
    let rightSquared = 0;
    for (let index = 0; index < left.contrast.length; index++) {
        const a = left.contrast[index];
        const b = right.contrast[index];
        product += a * b;
        leftSquared += a * a;
        rightSquared += b * b;
    }
    return leftSquared && rightSquared ? 1 - product / Math.sqrt(leftSquared * rightSquared) : 1;
}

/** When a single row appears and stays alone, the start of its name should stay in place. */
export function loneLootRowChanged<T>(current: LootDetectedRows<T>, next: LootDetectedRows<T>, limit: number) {
    if (current.count !== 1 || next.count !== 1 || !current.appearances || !next.appearances) return false;
    const bottom = current.appearances.length - 1;
    return appearanceDistance(current.appearances[bottom], next.appearances[bottom]) > limit;
}

/** Require displaced, fading old text and persistent fresh bottom rows, not brightness alone. */
export function fadingLootArrivals<T>(
    previous: LootDetectedRows<T>,
    current: LootDetectedRows<T>,
    next: LootDetectedRows<T> | undefined,
): number {
    const before = previous.appearances;
    const now = current.appearances;
    const after = next?.appearances;
    if (!before || !now || !after || !previous.count || !current.count || !next?.count) return 0;
    const size = before.length;
    let first = size - previous.count;
    const fresh = Math.max(...before.slice(first).map((row) => row.visibility));
    if (!fresh) return 0;
    // A row can remain visible after falling below the normal detector threshold. Include it in displacement.
    while (
        first > 0 &&
        before[first - 1].visibility >= fresh * 0.25 &&
        appearanceDistance(before[first - 1], before[first]) <= 0.02
    )
        first--;
    for (let shift = 1; shift <= Math.min(size - 1, current.count); shift++) {
        let displaced = false;
        let compatible = true;
        for (let source = first; source < size; source++) {
            const target = source - shift;
            if (target < 0) continue;
            const old = before[source];
            const moved = now[target];
            const difference = appearanceDistance(old, moved);
            if (moved.visibility < fresh * 0.25 || (difference > 0.02 && moved.visibility < old.visibility * 0.75)) {
                if (old.visibility >= fresh * 0.85) {
                    compatible = false;
                    break;
                }
                continue;
            }
            if (moved.visibility > old.visibility * 1.1 || difference > 0.02) {
                compatible = false;
                break;
            }
            if (moved.visibility <= fresh * 0.9 && appearanceDistance(before[target], moved) >= 0.08) displaced = true;
        }
        // Prefer the smallest displacement supported by the pixels when identical rows permit several alignments.
        if (compatible && displaced && persistentBottom(shift)) return shift;
    }
    // A faint copy above a refreshed bottom row also establishes a single replacement when row count stays flat.
    const bottom = size - 1;
    if (
        current.count === previous.count &&
        size > 1 &&
        now[bottom].visibility - before[bottom].visibility >= 30 &&
        before[bottom].visibility < now[bottom].visibility * 0.86 &&
        now[bottom - 1].visibility < before[bottom].visibility * 0.85 &&
        now[bottom - 1].visibility >= fresh * 0.25 &&
        now[bottom - 1].visibility <= before[bottom - 1].visibility + 6 &&
        appearanceDistance(before[bottom], now[bottom - 1]) <= 0.02 &&
        persistentBottom(1)
    )
        return 1;
    return 0;

    function persistentBottom(count: number) {
        if (!now || !after || !next || next.count < count) return false;
        const added = now.slice(size - count);
        if (added.some((row) => row.visibility < fresh * 0.9)) return false;
        for (let offset = size - next.count; offset <= size - count; offset++) {
            if (
                added.every(
                    (row, index) =>
                        after[offset + index].visibility >= row.visibility * 0.9 &&
                        appearanceDistance(row, after[offset + index]) <= 0.02,
                )
            )
                return true;
        }
        return false;
    }
}

/**
 * New drops appear at full brightness. Without a new row, fading text can change a row's projection enough to look
 * like a replacement. A birth that keeps the row count needs a brightened bottom row, or the old bottom row moved up
 * `births` slots, which either keeps its brightness or brightens the slot it moves into. Without that evidence, a
 * dimmer bottom row or a stack that shrinks next is a fade, not an arrival.
 */
export function fadeWithoutArrival<T>(
    previous: LootDetectedRows<T>,
    current: LootDetectedRows<T>,
    next: LootDetectedRows<T> | undefined,
    births: number,
) {
    const before = previous.appearances;
    const now = current.appearances;
    if (!before || !now || current.count > previous.count) return false;
    const bottom = before.length - 1;
    const old = before[bottom].visibility;
    const moved = now[bottom - births];
    if (now[bottom].visibility >= old * 1.1) return false;
    // If a bright lone row moved up, it could not vanish one frame later while the same name stays below.
    if (
        moved &&
        previous.count === 1 &&
        current.count === 1 &&
        next?.count === 1 &&
        next.appearances &&
        moved.visibility >= old * 0.85 &&
        next.appearances[bottom - 1].visibility < old * 0.25 &&
        appearanceDistance(before[bottom], moved) > 0.02 &&
        appearanceDistance(before[bottom], now[bottom]) <= 0.02 &&
        appearanceDistance(now[bottom], next.appearances[bottom]) <= 0.02
    )
        return true;
    if (
        moved &&
        ((moved.visibility >= old * 0.85 && moved.visibility <= old * 1.1) ||
            moved.visibility > before[bottom - births].visibility * 1.1)
    )
        return false;
    return now[bottom].visibility < old * 0.9 || (next !== undefined && next.count < current.count);
}

/** A fading row cannot return at full brightness after a short detector gap, so a brighter bottom row is a new drop. */
export function lootRowRefreshed<T>(before: LootDetectedRows<T>, after: LootDetectedRows<T>) {
    const old = before.appearances?.[before.appearances.length - 1]?.visibility;
    const now = after.appearances?.[after.appearances.length - 1]?.visibility;
    return old !== undefined && now !== undefined && old < now * 0.9;
}

/**
 * Whether a slot the previous rows occupied got brighter. Rows only fade, so a brighter slot means the stack moved and
 * the new row is not an older one reappearing above rows that stayed in place.
 */
export function stationaryRowsBrightened<T>(previous: LootDetectedRows<T>, current: LootDetectedRows<T>) {
    const before = previous.appearances;
    const now = current.appearances;
    if (!before || !now) return false;
    for (let slot = before.length - previous.count; slot < before.length; slot += 1) {
        if (now[slot].visibility >= before[slot].visibility * 1.1) return true;
    }
    return false;
}

/**
 * An identical drop can scroll the stack while the top row fades out, so neither the row count nor the text changes.
 * The fading row just above the bottom then turns fully bright and stays so, because the old bottom row moved into it,
 * and the new bottom row is at least as bright as the one it replaced. A faded stack has no fully bright row to compare
 * with, so the bottom row must not have dimmed.
 */
export function identicalRowScrolled<T>(
    previous: LootDetectedRows<T>,
    current: LootDetectedRows<T>,
    next: LootDetectedRows<T> | undefined,
) {
    const before = previous.appearances;
    const now = current.appearances;
    const after = next?.appearances;
    if (!before || !now || !after || current.count < 2 || current.count > previous.count || before.length < 2)
        return false;
    const bottom = before.length - 1;
    const full = Math.max(...before.map((row) => row.visibility), ...now.map((row) => row.visibility));
    const old = before[bottom - 1].visibility;
    const moved = now[bottom - 1].visibility;
    return (
        now[bottom].visibility >= full * 0.9 &&
        now[bottom].visibility >= before[bottom].visibility * 0.95 &&
        old >= full * 0.55 &&
        old < full * 0.9 &&
        moved >= full * 0.9 &&
        moved >= old * 1.15 &&
        after[bottom - 1].visibility >= old * 1.1
    );
}

function rowsStayedInPlace(before: LootRowAppearance[], now: LootRowAppearance[], first: number) {
    for (let slot = first; slot < before.length; slot++) {
        if (now[slot].visibility > before[slot].visibility * 1.1 || appearanceDistance(before[slot], now[slot]) > 0.02)
            return false;
    }
    return true;
}

/** When only the top fades away, the surviving bottom rows keep their event identities. */
export function lootRowsFaded<T>(previous: LootDetectedRows<T>, current: LootDetectedRows<T>) {
    const before = previous.appearances;
    const now = current.appearances;
    if (!before || !now || !current.count || current.count >= previous.count) return false;
    const first = before.length - previous.count;
    const retained = before.length - current.count;
    return (
        before.slice(first, retained).every((row, index) => {
            const visibility = now[first + index].visibility;
            const alreadyFading = row.visibility < before[before.length - 1].visibility * 0.85;
            return (
                visibility < row.visibility * 0.85 ||
                row.visibility - visibility >= 26 ||
                (alreadyFading && visibility < row.visibility)
            );
        }) && rowsStayedInPlace(before, now, retained)
    );
}

/** A dim upper row can pass the detector again as the scenery changes underneath it. */
export function fadingRowReappeared<T>(previous: LootDetectedRows<T>, current: LootDetectedRows<T>) {
    const before = previous.appearances;
    const now = current.appearances;
    if (!before || !now || !previous.count || current.count !== previous.count + 1) return false;
    const top = now.length - current.count;
    return (
        before[top].visibility < before[before.length - 1].visibility * 0.85 &&
        now[top].visibility <= before[top].visibility * 1.1 &&
        appearanceDistance(before[top], now[top]) <= 0.1 &&
        rowsStayedInPlace(before, now, top + 1)
    );
}
