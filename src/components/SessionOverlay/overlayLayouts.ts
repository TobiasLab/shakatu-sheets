export const layoutWidths = { pace: 360, strip: 428, drops: 364 };
export type OverlayLayout = keyof typeof layoutWidths;
export type OverlayOptions = {
    spot: boolean;
    timer: boolean;
    rate: boolean;
    net: boolean;
    trash: boolean;
    reviews: boolean;
    loot: "off" | "icons" | "rows";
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
