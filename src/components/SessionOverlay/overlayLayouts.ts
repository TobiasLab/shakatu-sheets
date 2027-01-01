const layoutWidths = { pace: 360, strip: 428, drops: 364 };
export const iconColumns = [5, 6, 7, 8] as const;
export type OverlayLayout = keyof typeof layoutWidths;
export type OverlayOptions = {
    spot: boolean;
    timer: boolean;
    rate: boolean;
    net: boolean;
    trash: boolean;
    reviews: boolean;
    loot: "off" | "icons" | "rows";
    iconsPerRow?: (typeof iconColumns)[number];
    hiddenItems: string[];
};
export type OverlayLayouts = { active: OverlayLayout } & Record<OverlayLayout, OverlayOptions>;

export const defaultLayouts: OverlayLayouts = {
    active: "pace",
    pace: {
        spot: true,
        timer: true,
        rate: true,
        net: true,
        trash: true,
        reviews: true,
        loot: "icons",
        hiddenItems: [],
    },
    strip: {
        spot: false,
        timer: true,
        rate: true,
        net: true,
        trash: false,
        reviews: false,
        loot: "off",
        hiddenItems: [],
    },
    drops: {
        spot: true,
        timer: true,
        rate: true,
        net: true,
        trash: false,
        reviews: true,
        loot: "rows",
        hiddenItems: [],
    },
};

export function hasOverlayContent(options: OverlayOptions) {
    return options.timer || options.rate || options.net || options.trash || options.loot !== "off";
}

const tile = 48;
const gap = 6;
const inset = 13;

export function overlayWidth(layout: OverlayLayout, { loot, iconsPerRow }: OverlayOptions) {
    if (loot !== "icons" || iconsPerRow === undefined) return layoutWidths[layout];
    return Math.max(320, 2 * inset + iconsPerRow * tile + (iconsPerRow - 1) * gap);
}

export function iconGrid(width: number, height: number, items: number) {
    const columns = Math.max(1, Math.floor((width + gap) / (tile + gap)));
    const rows = Math.max(1, Math.ceil(items / columns), Math.floor((height + gap) / (tile + gap)));
    return { columns, empty: rows * columns - items };
}
