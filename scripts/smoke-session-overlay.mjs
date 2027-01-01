// Run with Chromium listening on port 9222: node scripts/smoke-session-overlay.mjs
// Tests the real React components with synthetic session data and mocked native window events.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";

const harness = `import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { useSessionOverlay } from "./hooks/useSessionOverlay";
import { usePersistedSession } from "./hooks/usePersistedSession";
import { usePersistedSetting } from "./hooks/usePersistedSetting";
import { loadLootFont, saveLootFont } from "./api/lootFont";
import { useSelfImprovement } from "./hooks/useSelfImprovement";
import { useMarketPrices } from "./hooks/useMarketPrices";
import { getGrindSpot, getGrindSpotDrops } from "./data/grindSpots";
import { SettingsView } from "./views/Settings/Settings";
import { defaultLayouts } from "./components/SessionOverlay/overlayLayouts";
import { loadOverlayLayouts, saveOverlayLayouts, loadOverlayOpacity, requestOverlayTimer, saveOverlayOpacity } from "./api/sessionOverlay";
import { SessionOverlay } from "./components/SessionOverlay/SessionOverlay";
import { createEntry } from "./domain/session";
import { emptyItemLists } from "./domain/itemLists";
import "@fontsource-variable/inter/wght.css";
import "./index.css";

document.documentElement.dataset.window = "session-overlay";
function Harness() {
    const [theme, setTheme] = useState("dark");
    const [settingsVisible, setSettingsVisible] = useState(true);
    const [pendingReviews, setPendingReviews] = useState(0);
    const layouts = usePersistedSetting(defaultLayouts, loadOverlayLayouts, saveOverlayLayouts, "overlay layouts", true);
    window.layout = { layout: layouts.value.active, options: layouts.value[layouts.value.active] };
    const opacity = usePersistedSetting(100, loadOverlayOpacity, saveOverlayOpacity, "opacity");
    const lootFont = usePersistedSetting("korean", loadLootFont, saveLootFont, "in-game font", true);
    const themeSetting = { value: theme, update: setTheme, loaded: true, saving: false, error: "", failedTo: null, retry: () => {}, flush: async () => {} };
    const selfImprovement = useSelfImprovement();
    const persisted = usePersistedSession(async () => { await Promise.all([layouts.flush(), opacity.flush()]); }, () => {});
    const spot = getGrindSpot(persisted.session.grindSpotId);
    const market = useMarketPrices(persisted.databaseLoaded, persisted.session.region, spot.id);
    const marketController = {
        session: persisted.session, spot, market, drops: getGrindSpotDrops(spot.id),
        databaseLoaded: persisted.databaseLoaded, editingDisabled: false, spotEditable: false,
        changeRegion: region => persisted.dispatch({ type: "set-region", region }), changeGrindSpot: () => {},
    };
    const overlay = useSessionOverlay({
        session: persisted.session, theme, ...window.layout, opacity: opacity.value,
        timerEnabled: persisted.databaseLoaded && !persisted.closing, pendingReviews,
    }, persisted.requestOverlayTimer);
    window.currentSession = persisted.session;
    window.overlayLootNames = [spot.trash, ...spot.drops].map(drop => drop.name);
    window.databaseLoaded = persisted.databaseLoaded;
    window.requestTimer = requestOverlayTimer;
    window.updateSession = (count, status = "running") => persisted.dispatch({
        type: "hydrate",
        session: {
            ...persisted.session,
            status,
            elapsedMs: status === "idle" ? 0 : 3600000,
            startedAt: status === "running" ? Date.now() : null,
            entries: Array.from({ length: count }, (_, i) => createEntry("Item " + i, i + 1, 100000, "vendor")),
        },
    });
    window.drawOverlay = (count, { layout = "pace", iconsPerRow = 7, hide = 0, repeat = false, theme = "dark", status = "paused" } = {}) => {
        const entries = Array.from({ length: count }, (_, i) =>
            createEntry(window.overlayLootNames[i] ?? "Drop " + i, i + 1, i ? 0 : 1375538970, "vendor")
        );
        if (repeat) entries.push(createEntry(entries[0].name, 2, 0, "vendor"));
        window.__event("session-overlay-state", {
            layout, theme, timerEnabled: true, opacity: 100, pendingReviews: count ? 4 : 0,
            options: { ...defaultLayouts[layout], iconsPerRow, hiddenItems: entries.slice(0, hide).map(item => item.name) },
            session: { ...window.currentSession, entries, elapsedMs: count ? 5413000 : 0, status, startedAt: null }
        });
    };
    window.updateTheme = setTheme;
    window.setPendingReviews = setPendingReviews;
    window.showSettings = setSettingsVisible;
    window.openOverlay = overlay.openOverlay;
    return <><p id="publisher-error">{overlay.error}</p>
        {settingsVisible && <SettingsView layerShell={overlay.layerShell} overlayLayouts={layouts} pendingReviews={pendingReviews} itemLists={{ ...themeSetting, value: emptyItemLists }} selfImprovement={selfImprovement} marketController={marketController} lootFont={lootFont} theme={themeSetting} spotPreferences={{ value: { favorites: [], recent: [] }, loaded: true, saving: false, error: "", failedTo: null, update: async () => {}, retry: () => {}, flush: async () => {} }} onOpenCapture={() => {}} overlayOpacity={opacity} />}
        <SessionOverlay /></>;
}
ReactDOM.createRoot(document.getElementById("root")).render(<React.StrictMode><Harness /></React.StrictMode>);
`;

function installTauriMock() {
    window.isTauri = true;
    window.__shown = false;
    window.__calls = [];
    window.__formats = 0;
    window.__itemFormats = 0;
    window.__savedOpacity = 65;
    const NativeFormat = Intl.NumberFormat;
    Intl.NumberFormat = function CountingNumberFormat(...args) {
        const formatter = new NativeFormat(...args);
        const format = formatter.format;
        Object.defineProperty(formatter, "format", {
            value: (...values) => {
                window.__formats++;
                if (args[0] === "de-DE" || args[1]?.maximumFractionDigits === 0) window.__itemFormats++;
                return format(...values);
            },
        });
        return formatter;
    };
    const callbacks = new Map();
    const listeners = new Map();
    let next = 0;
    window.__event = (event, payload) => {
        if (window.__dropTimer && event === "session-overlay-timer-request") return;
        for (const [id, args] of listeners) {
            if (args.event === event) callbacks.get(args.handler)?.({ event, id, payload: structuredClone(payload) });
        }
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener(_event, id) {
            listeners.delete(id);
        },
    };
    window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "session-overlay" }, currentWebview: { label: "session-overlay" } },
        transformCallback(fn) {
            callbacks.set(++next, fn);
            return next;
        },
        unregisterCallback(id) {
            callbacks.delete(id);
        },
        async invoke(command, args = {}) {
            window.__calls.push({ command, args });
            switch (command) {
                case "load_active_session":
                    return null;
                case "save_session":
                    window.__savedSession = structuredClone(args.session);
                    return;
                case "load_market_prices":
                case "load_consumable_presets":
                    return [];
                case "load_garmoth_settings":
                    return { apiKeyConfigured: false, characterIds: [], characters: [], selectedCharacterId: null };
                case "quantity_learning":
                    return { enabled: false, autoAllow: false, examples: [], unreadable: [] };
                case "load_loot_font":
                    return window.__savedLootFont ?? "korean";
                case "save_loot_font":
                    if (window.__failLootFont) throw Error("Synthetic font save failure");
                    window.__savedLootFont = args.font;
                    return;
                case "session_overlay_uses_layer_shell":
                    return window.__layerShell ?? false;
                case "session_overlay_supports_opacity":
                    return window.__supportsOpacity ?? true;
                case "adjust_session_overlay":
                    if (window.__failPlacement) throw Error("Synthetic placement failure");
                    return;
                case "load_overlay_layouts":
                    return window.__savedLayouts ?? null;
                case "save_overlay_layouts":
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    if (window.__failLayouts) throw Error("Synthetic layout save failure");
                    window.__savedLayouts = structuredClone(args.layouts);
                    return;
                case "load_overlay_opacity":
                    return window.__savedOpacity;
                case "save_overlay_opacity":
                    await new Promise((resolve) => setTimeout(resolve, 50));
                    if (window.__failOpacity) throw Error("Synthetic opacity save failure");
                    window.__savedOpacity = args.opacity;
                    return;
                case "plugin:window|destroy":
                    window.__destroyed = true;
                    return;
                case "plugin:window|get_all_windows":
                    return ["main", "session-overlay"];
                case "plugin:window|is_visible":
                    return window.__shown;
                case "plugin:window|is_minimized":
                    return false;
                case "plugin:window|show":
                    if (window.__failShow) throw Error("Synthetic show failure");
                    window.__shown = true;
                    return;
                case "plugin:window|hide":
                    window.__shown = false;
                    return;
                case "plugin:window|set_focus":
                case "plugin:window|start_dragging":
                    return;
                case "plugin:event|listen":
                    listeners.set(args.handler, args);
                    return args.handler;
                case "plugin:event|unlisten":
                    listeners.delete(args.eventId);
                    return;
                case "plugin:event|emit":
                case "plugin:event|emit_to":
                    // A delayed first snapshot exposes assumptions about the empty overlay being ready.
                    if (args.event === "session-overlay-state" && !window.__receivedSnapshot) {
                        await new Promise((resolve) => setTimeout(resolve, 150));
                        window.__receivedSnapshot = true;
                    }
                    window.__event(args.event, args.payload);
                    return;
                default:
                    throw Error(`Unexpected ${command}`);
            }
        },
    };
}

const page = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
});
const browserErrors = [];
let id = 0;
const pending = new Map();
ws.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === "Runtime.exceptionThrown") browserErrors.push(m.params);
    if (m.id) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.error ? p.reject(m.error) : p.resolve(m.result);
    }
});
const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
        pending.set(++id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
    });
const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(expression) {
    for (let i = 0; i < 100; i++) {
        if (await evaluate(expression)) return;
        await sleep(50);
    }
    throw Error(`Timeout: ${expression} ${await evaluate("document.body.innerText")}`);
}
async function viewport(width, height) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
}
async function press(key, code) {
    for (const type of ["keyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
    }
}
const fits = 'window.__calls.filter(c=>c.command==="adjust_session_overlay" && c.args.action==="fit")';

async function checkOverlayGrid() {
    const autoFit = async (count) => {
        await evaluate(`window.__calls=[];window.drawOverlay(${count},{iconsPerRow:6})`);
        await until(`${fits}.length>0`);
        const { dx, dy } = await evaluate(`${fits}.at(-1).args`);
        assert.equal(dx, 344);
        await viewport(dx, dy);
        assert.equal(await evaluate(`${fits}.length`), 1, "A single fit accounts for changes in real drops");
        return dy;
    };
    const one = await autoFit(0);
    assert.equal(await evaluate('document.querySelectorAll("main [data-slot]").length'), 6);
    assert.equal(await autoFit(7), one + 54);
    assert.equal(await autoFit(13), one + 108);
    assert.equal(await autoFit(30), one + 109, "The automatic grid height stops at 180px");
    assert.equal(await autoFit(1), one, "Removing items lets the grid shrink again");
    await viewport(343, one);
    await evaluate("window.__calls=[];window.drawOverlay(7,{iconsPerRow:6})");
    await until('document.querySelectorAll("main ul li[aria-label]").length===7');
    assert.equal(await evaluate(`${fits}.length`), 0, "A one-pixel manual resize takes priority");

    await viewport(344, 264);
    await evaluate("window.__calls=[];window.drawOverlay(0,{iconsPerRow:6})");
    await until('document.querySelectorAll("main [data-slot]").length===12');
    assert(
        await evaluate(`(() => {
        const list=document.querySelector("main ul");
        return list.tabIndex<0 && list.ariaHidden==="true" && document.querySelector("main header").innerText.includes("No drops yet")
            && [...list.children].every(el=>el.ariaHidden==="true" && el.tabIndex<0 && !el.title && !el.children.length
                && getComputedStyle(el).pointerEvents==="none");
    })()`),
    );
    assert.deepEqual(
        await evaluate(`[...document.querySelectorAll("main strong [aria-hidden]")].map(el=>el.textContent)`),
        ["—", "0"],
    );
    await evaluate("window.drawOverlay(8,{iconsPerRow:6})");
    await until('document.querySelectorAll("main [data-slot]").length===4');
    const tree = await send("Accessibility.getFullAXTree");
    assert.equal(
        tree.nodes.filter((node) => node.role?.value === "listitem").length,
        8,
        "Only real drops reach the accessible list",
    );
    assert.equal(await evaluate(`${fits}.length`), 0);
    assert.deepEqual(
        await evaluate(`[...document.querySelectorAll("main strong")].map(el=>[
        el.querySelector("[aria-hidden]").textContent, el.title, el.querySelector(".sr-only").textContent===el.title])`),
        [
            ["914.82M", "Net silver per hour: 914,823,627", true],
            ["1.38B", "Session net silver: 1,375,538,970", true],
        ],
    );
    await evaluate(
        'window.firstDrop=document.querySelector("main ul li");window.drawOverlay(8,{iconsPerRow:6,repeat:true})',
    );
    await until('window.firstDrop===document.querySelector("main ul li") && window.firstDrop.title.endsWith(": 3")');
    assert.equal(await evaluate('document.querySelectorAll("main ul li[aria-label]").length'), 8);
    await evaluate("window.drawOverlay(8,{hide:8})");
    await until('document.querySelector("main header").innerText.includes("All drops hidden")');

    const geometry = () =>
        evaluate(`(() => {
        const panel=document.querySelector("main"), list=panel.querySelector("ul");
        const rects=[...list.children].map(el=>el.getBoundingClientRect());
        const first=rects.filter(r=>r.top===rects[0].top);
        const gap=(innerWidth-26-48*first.length)/(first.length-1);
        return {
            columns:first.length, slots:rects.length, empty:list.querySelectorAll("[data-slot]").length,
            scroll:list.scrollHeight>list.clientHeight,
            edges:[first[0].left,innerWidth-first.at(-1).right],
            uniform:first.every((r,i)=>i===0 || Math.abs(r.left-first[i-1].right-gap)<0.1),
            fits:getComputedStyle(panel).borderRadius==="6px" && panel.scrollWidth===panel.clientWidth &&
                list.scrollWidth===list.clientWidth && rects.every(r=>r.height===48 && r.width===48)
        };
    })()`);
    await evaluate('window.drawOverlay(8,{theme:"light"})');
    await until('document.querySelectorAll("main ul li[aria-label]").length===8');
    for (const width of [320, 343, 344, 345, 377, 397, 398, 399, 451, 452, 453, 479]) {
        await viewport(width, 376);
        const grid = await geometry();
        assert(grid.fits && grid.uniform && !grid.scroll, `Grid at ${width}px: ${JSON.stringify(grid)}`);
        assert.deepEqual(grid.edges, [13, 13], `Both edges at ${width}px`);
        assert.equal(grid.columns, Math.floor((width - 20) / 54));
        if (width === 398) {
            assert.equal(grid.slots, 28);
            assert.equal(grid.empty, 20);
        }
    }
    await viewport(398, 376);
    await evaluate("window.__calls=[];window.drawOverlay(28)");
    await until('document.querySelectorAll("main ul li[aria-label]").length===28');
    assert.equal((await geometry()).scroll, false);
    await evaluate("window.drawOverlay(29)");
    await until('document.querySelectorAll("main ul li[aria-label]").length===29');
    const full = await geometry();
    assert(full.scroll && full.fits && full.columns === 7);
    assert.deepEqual(full.edges, [13, 13]);
    await evaluate('document.querySelector("main ul").style.scrollbarWidth="auto"');
    await viewport(398, 376);
    assert.deepEqual((await geometry()).edges, [13, 13], "A wide classic scrollbar uses the edge space");
    await evaluate('document.querySelector("main ul").style.scrollbarWidth=""');
    await viewport(398, 376);
    if (process.env.OVERLAY_LAYER_SHELL) {
        assert(
            await evaluate(`(() => {
            const handle=document.createRange();
            handle.selectNodeContents(document.querySelector('main [aria-label="Resize overlay"]'));
            const badge=document.querySelector("main li:nth-child(28)").lastElementChild.getBoundingClientRect();
            return badge.right<=handle.getBoundingClientRect().left;
        })()`),
            "The grip stays clear of the lower-right quantity",
        );
    }
    assert.equal(await evaluate(`${fits}.length`), 0);
    await evaluate('document.querySelector("main ul").focus()');
    await press("End", 35);
    await until('document.querySelector("main ul").scrollTop>0');

    await viewport(364, 315);
    await evaluate('window.drawOverlay(8,{layout:"drops",theme:"light"})');
    const header = 'document.querySelector("main ul").previousElementSibling';
    await until(`${header}.firstElementChild.textContent==="Item · 8"`);
    const positions = () => evaluate(`[...${header}.children].slice(1).map(el=>el.getBoundingClientRect().right)`);
    const positionsWithCount = await positions();
    await evaluate('window.drawOverlay(8,{layout:"drops",hide:1})');
    await until(`${header}.firstElementChild.textContent==="Item · 7"`);
    await evaluate('window.drawOverlay(8,{layout:"drops",hide:2})');
    await until(`${header}.firstElementChild.textContent==="Item"`);
    assert.deepEqual(await positions(), positionsWithCount, "Showing the count leaves both numeric columns in place");
    console.info("Automatic height, manual grid, item counts, and keyboard scrolling passed");
}
const server = await createServer({
    configFile: false,
    optimizeDeps: { include: ["@tauri-apps/api/dpi"] },
    root: process.env.SESSION_PERF_ROOT ?? fileURLToPath(new URL("..", import.meta.url)),
    plugins: [
        {
            name: "overlay-smoke",
            enforce: "pre",
            transform(_code, id) {
                if (id.endsWith("/src/main.tsx")) return harness;
            },
        },
        react(),
    ],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
});
try {
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", {
        source: `window.__layerShell = ${Boolean(process.env.OVERLAY_LAYER_SHELL)}; window.__supportsOpacity = ${!process.env.OVERLAY_OPAQUE}; (${installTauriMock.toString()})();`,
    });
    await server.listen();
    await send("Page.navigate", { url: server.resolvedUrls.local[0] });
    await send("Page.bringToFront");
    await until('window.databaseLoaded && document.querySelector("#overlay-opacity")?.value === "65"');
    await sleep(200);
    const sends = () =>
        evaluate(
            'window.__calls.filter(c=>c.args.event === "session-overlay-state" && c.command === "plugin:event|emit_to").length',
        );
    for (const count of [0, 30, 300]) {
        await evaluate(`window.__calls=[];window.updateSession(${count})`);
        await sleep(100);
        const hiddenMessages = await sends();
        if (!process.env.BASELINE) assert.equal(hiddenMessages, 0);
        await evaluate("window.openOverlay()");
        await until(
            `document.querySelector('main time') && document.querySelectorAll('main ul > li[aria-label]').length === ${count}`,
        );
        await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))");
        await evaluate("window.__formats=0;window.__itemFormats=0;window.__calls=[]");
        const start = await evaluate('document.querySelector("main time").textContent');
        await sleep(2200);
        const formattingCalls = await evaluate("window.__formats");
        assert.notEqual(await evaluate('document.querySelector("main time").textContent'), start);
        if (!process.env.BASELINE) {
            assert.equal(await evaluate("window.__itemFormats"), 0, "Timer ticks must not reformat item quantities");
            assert.equal(await evaluate(`${fits}.length`), 0, "Timer ticks must not refit decorative slots");
        }
        const timerMessages = await sends();
        assert.equal(timerMessages, 0, "Timer ticks must not publish session snapshots");
        console.info(JSON.stringify({ count, hiddenMessages, formattingCalls, timerMessages }));
        await evaluate('document.querySelector("[aria-label=\\"Hide session overlay\\"]").click()');
        await sleep(100);
        if (!process.env.BASELINE) {
            const stopped = await evaluate('document.querySelector("main time").textContent');
            await sleep(1100);
            assert.equal(await evaluate('document.querySelector("main time").textContent'), stopped);
        }
    }
    if (!process.env.BASELINE) {
        await evaluate('window.updateTheme("light");window.updateSession(2,"paused")');
        await sleep(100);
        await evaluate("window.openOverlay()");
        await until(
            `document.documentElement.dataset.theme === "light" && document.querySelectorAll("main ul > li[aria-label]").length === 2 && document.querySelector('main button[aria-label="Resume timer"]') !== null`,
        );
        await evaluate('window.updateSession(1,"finished")');
        await until(
            'document.querySelectorAll("main ul > li[aria-label]").length === 1 && !document.querySelector("main button[aria-label$=timer]")',
        );
        await evaluate('window.updateSession(0,"idle")');
        await until('document.body.innerText.includes("No drops yet")');
        // Exercise the event emitted by the native close handler, then catch up on reopen.
        await evaluate('window.__shown=false;window.__event("session-overlay-visibility-changed")');
        await sleep(100);
        await evaluate("window.__calls=[];window.updateSession(30)");
        await sleep(100);
        assert.equal(await sends(), 0);
        await evaluate("window.openOverlay()");
        await until('document.querySelectorAll("main ul > li[aria-label]").length === 30');
        assert.equal(await evaluate('document.querySelector("#publisher-error").textContent'), "");
        await evaluate(
            'window.__shown=false;window.__event("session-overlay-visibility-changed");window.__failShow=true',
        );
        await sleep(100);
        await evaluate("window.openOverlay()");
        await until('document.querySelector("#publisher-error").textContent.includes("Synthetic show failure")');
        await evaluate("window.__failShow=false;window.openOverlay()");
        await until('document.querySelector("#publisher-error").textContent === ""');
        console.info("Overlay lifecycle smoke passed");
        const pending = `document.querySelector('main header [title$="attention"]')`;
        assert.equal(await evaluate(`${pending} === null`), true, "No review count while nothing is pending");
        await evaluate("window.setPendingReviews(3)");
        await until(
            `${pending}?.title === "3 review entries need attention" && ${pending}.querySelector('[aria-hidden]').textContent === "3"`,
        );
        await evaluate("window.setPendingReviews(1)");
        await until(`${pending}?.title === "1 review entry needs attention"`);
        await evaluate("window.setPendingReviews(0)");
        await until(`${pending} === null`);
        console.info("Overlay pending review count passed");
        await evaluate("window.__calls=[];window.openOverlay()");
        await sleep(100);
        const focused = await evaluate('window.__calls.some(c => c.command === "plugin:window|set_focus")');
        assert.equal(focused, !process.env.OVERLAY_LAYER_SHELL, "Layer overlays must not request focus on opening");
        const choose = async (label) => {
            await evaluate(
                `[...document.querySelectorAll("#appearance button")].find(el=>el.textContent==='${label}').click()`,
            );
            await sleep(55);
        };
        const toggle = async (label) => {
            await evaluate(
                `[...document.querySelectorAll("#appearance label")].find(el=>el.textContent==='${label}').querySelector("input").click()`,
            );
            await sleep(55);
        };
        await choose("Strip");
        await until(
            'window.__savedLayouts?.active==="strip" && document.querySelector("main").dataset.layout==="strip"',
        );
        assert(await evaluate('!document.querySelector("main ul") && !!document.querySelector("main time")'));
        await until(
            'window.__calls.some(c=>c.command==="adjust_session_overlay" && c.args.action==="fit" && c.args.dx===428 && c.args.dy<90)',
        );
        await viewport(1440, 900);
        const previewInset = await evaluate(`(() => {
            const header = document.querySelector('#appearance [data-layout="strip"] header');
            return header.getBoundingClientRect().right - header.lastElementChild.getBoundingClientRect().right;
        })()`);
        // Only the overlay occupies the native window. The resize grip is fixed to that viewport.
        await evaluate('window.showSettings(false);document.querySelector("#publisher-error").hidden=true');
        await until('!document.querySelector("#appearance")');
        for (const width of [320, 428]) {
            await viewport(width, 64);
            for (const status of ["running", "paused", "finished"]) {
                await evaluate(`window.drawOverlay(8,{layout:"strip",status:"${status}",theme:"light"})`);
                await until(`document.querySelector('main [data-status="${status}"]') !== null`);
                const strip = await evaluate(`(() => {
                const panel = document.querySelector("main");
                const close = panel.querySelector('[aria-label="Hide session overlay"]').getBoundingClientRect();
                const resize = panel.querySelector('[aria-label="Resize overlay"]')?.getBoundingClientRect();
                return {
                    fits: panel.scrollHeight === panel.clientHeight && panel.scrollWidth === panel.clientWidth &&
                        panel.querySelector("time").getBoundingClientRect().bottom <= innerHeight,
                    separate: resize && (close.right <= resize.left || close.bottom <= resize.top),
                    inset: panel.querySelector("header").getBoundingClientRect().right - close.right,
                };
            })()`);
                assert(strip.fits, `The ${width}px Strip keeps the timer in view without scrolling`);
                if (width === 428)
                    assert.equal(strip.inset, previewInset, "The preview reserves the same space after Close");
                if (process.env.OVERLAY_LAYER_SHELL) {
                    assert(strip.separate, `The ${width}px Strip has separate resize and close targets`);
                }
            }
        }
        await send("Emulation.clearDeviceMetricsOverride");
        await evaluate('window.showSettings(true);document.querySelector("#publisher-error").hidden=false');
        await until('!!document.querySelector("#appearance")');
        await toggle("Timer & controls");
        await until('!document.querySelector("main time") && !document.querySelector("#appearance time")');
        await toggle("Session net");
        assert(
            await evaluate(
                `[...document.querySelectorAll("#appearance label")].find(el=>el.textContent==="Silver / hour").querySelector("input").disabled`,
            ),
            "Cannot hide the last readout",
        );
        await toggle("Session net");
        await choose("Drops");
        await until(
            'document.querySelector("main").innerText.includes("Per hour") && !!document.querySelector("main time")',
        );
        assert(
            await evaluate(`(() => {
                const list = document.querySelector("main ul");
                const right = el => el.getBoundingClientRect().right;
                return right(list.previousElementSibling.lastElementChild) === right(list.querySelector("li").lastElementChild);
            })()`),
            "The hourly column stays aligned with its heading when drops scroll",
        );
        const net = 'document.querySelectorAll("main strong")[1].title';
        const before = await evaluate(net);
        await choose("Choose items");
        await until('document.activeElement.textContent==="Done"');
        await toggle("Item 0");
        await until(
            'window.__savedLayouts.drops.hiddenItems.includes("Item 0") && document.querySelectorAll("main ul li[aria-label]").length===29 && document.querySelectorAll("#appearance ul li[aria-label]").length===29',
        );
        assert.equal(await evaluate(net), before, "Hidden drops still contribute to session net");
        await choose("Done");
        await until('document.activeElement.textContent==="Choose items"');
        await choose("Choose items");
        await until('document.activeElement.textContent==="Done"');
        await press("Escape", 27);
        await until('document.activeElement.textContent==="Choose items"');
        await choose("Strip");
        assert(await evaluate('!document.querySelector("main time")'), "Each layout keeps its own options");
        await choose("Pace");
        await until(
            'document.querySelectorAll("main ul li[aria-label]").length===30 && !!document.querySelector("main time")',
        );
        await choose("Off");
        await until('!document.querySelector("main ul")');
        await choose("Icons");
        await until('!!document.querySelector("main ul li")');
        const selector = 'document.querySelector("#session-overlay select")';
        const preview = 'document.querySelector("#session-overlay [data-layout]")';
        const editor = 'document.getElementById("session-overlay")';
        await evaluate('window.updateSession(0,"idle")');
        await until(`${editor}.innerText.includes("Sample preview")`);
        await choose("Choose items");
        await until(`${editor}.innerText.includes("sample drops")`);
        await choose("Done");
        await evaluate('window.updateSession(8,"paused")');
        await until(`${preview}.querySelectorAll("li[aria-label]").length === 8`);
        await choose("Choose items");
        await toggle("Item 0");
        await toggle("Item 1");
        await until(`${editor}.innerText.includes("Pace items") && ${editor}.innerText.includes("6 of 8 collected")`);
        const selected = `${editor}.innerText.match(/\\d+ of \\d+ selected · All spots/)?.[0]`;
        const catalog = await evaluate(selected);
        assert(catalog);
        await evaluate(`${editor}.querySelector('input[type="search"]').focus()`);
        await send("Input.insertText", { text: "ITEM 0" });
        await until(`${editor}.querySelectorAll('[role="switch"]').length === 1`);
        assert.equal(await evaluate(selected), catalog);
        await send("Input.insertText", { text: "xyz" });
        await until(`${editor}.innerText.includes("No matching items")`);
        await press("Escape", 27);
        await until('document.activeElement.textContent==="Choose items"');
        await choose("Choose items");
        await toggle("Item 0");
        await toggle("Item 1");
        await choose("Done");
        await viewport(960, 680);
        assert.equal(await evaluate(`${selector}.value`), "auto");
        await evaluate(`${selector}.focus()`);
        for (const [columns, width] of [
            [5, 320],
            [6, 344],
            [7, 398],
            [8, 452],
        ]) {
            await evaluate("window.__calls=[]");
            await press("ArrowDown", 40);
            await until(`${selector}.value==="${columns}" && ${preview}.offsetWidth===${width} &&
                ${preview}.querySelectorAll("li").length===${Math.ceil(8 / columns) * columns} &&
                ${fits}.some(c=>c.args.dx===${width})`);
            assert(await evaluate(`document.activeElement===${selector}`), "Changing width keeps keyboard focus");
        }
        for (const width of [1440, 1280, 960, 900, 640]) {
            await viewport(width, 680);
            assert(await evaluate(`${preview}.offsetWidth===452 && ${editor}.scrollWidth===${editor}.clientWidth`));
        }
        await viewport(1100, 734);
        await choose("Rows");
        assert(await evaluate(`!${selector} && ${preview}.offsetWidth===360`));
        await choose("Off");
        assert(await evaluate(`!${selector} && ${preview}.offsetWidth===360`));
        await choose("Icons");
        await until(`${selector}.value==="8"`);
        await choose("Drops");
        await choose("Icons");
        assert.equal(await evaluate(`${selector}.value`), "auto");
        await choose("Pace");
        await until(`${selector}.value==="8"`);
        const setColumns = async (columns) =>
            evaluate(`(() => {
            const select=${selector};
            select.value="${columns}";
            select.dispatchEvent(new Event("change",{bubbles:true}));
        })()`);
        await setColumns(6);
        await setColumns(5);
        await setColumns(7);
        await until("window.__savedLayouts.pace.iconsPerRow===7");
        await evaluate("window.showSettings(false)");
        await viewport(398, 376);
        await evaluate("window.__calls=[];document.querySelector('[aria-label=\"Hide session overlay\"]').click()");
        await until("!window.__shown");
        await evaluate("window.updateSession(20)");
        await evaluate("window.openOverlay()");
        await until('document.querySelectorAll("main ul li[aria-label]").length===20');
        assert.equal(await evaluate(`${fits}.length`), 0, "A manual size survives reopening with new drops");
        await viewport(1100, 734);
        await evaluate("window.showSettings(true)");
        await until(`${selector}?.value==="7"`);
        await evaluate("window.__failLayouts=true");
        await setColumns("auto");
        await until('document.body.innerText.includes("Synthetic layout save failure")');
        assert.equal(await evaluate("window.__savedLayouts.pace.iconsPerRow"), 7);
        await evaluate("window.__failLayouts=false");
        await choose("Retry save");
        await until("window.__savedLayouts.pace.iconsPerRow===undefined");
        await evaluate("window.updateSession(30)");
        await until(`${preview}.querySelectorAll("li[aria-label]").length===30`);
        console.info("Overlay layout, filtering, preview and retry passed");
        // Resize with large/negative earnings and a scrolling loot list: values must retain their unit and position.
        await evaluate('window.showSettings(false);document.querySelector("#publisher-error").style.display="none"');
        await until('!document.querySelector("#overlay-opacity")');
        await checkOverlayGrid();
        await evaluate("window.drawOverlay(8)");
        await viewport(360, 208);
        assert(
            await evaluate(`parseFloat(getComputedStyle(document.querySelector("main strong")).fontSize) >= 27`),
            "Pace keeps the full-size rate at the native 208px height",
        );
        await evaluate(`window.__calls=[];window.__event("session-overlay-state", {...window.layout, layout:"drops",
            session:{...window.currentSession,status:"paused",elapsedMs:3600000,startedAt:null,
                entries:[{...window.currentSession.entries[0],name:window.overlayLootNames[0],quantity:1234567,unitPrice:0}]},
            theme:"dark",timerEnabled:true,opacity:100,pendingReviews:0})`);
        await until(`${fits}.length>0`);
        const fit = await evaluate(`${fits}.at(-1).args`);
        const resize = (height) => viewport(fit.dx, height);
        await resize(fit.dy);
        await sleep(100);
        assert(
            await evaluate(`(() => {
            const item=document.querySelector("main ul li");
            return item.offsetWidth===48 && item.lastElementChild.textContent==="1.23M"
                && item.title.includes("1,234,567") && item.getAttribute("aria-label")===item.title;
        })()`),
            "Long badges keep the tile size and expose the exact count",
        );
        // Force a metric reflow without another snapshot or a change in the number of items.
        await evaluate('window.__calls=[];document.querySelector("main section").style.flexDirection="column"');
        await until(`${fits}.some(c=>c.args.dy>${fit.dy})`);
        const taller = await evaluate(`${fits}.at(-1).args.dy`);
        await resize(taller);
        await sleep(100);
        await resize(taller + 40);
        await evaluate('window.__calls=[];document.querySelector("main section").style.flexDirection=""');
        await sleep(150);
        assert.equal(await evaluate(`${fits}.length`), 0, "A manual size survives later reflows");
        await send("Emulation.clearDeviceMetricsOverride");
        for (const width of [480, 380, 360, 320]) {
            await viewport(width, 180);
            let previousLeft = null;
            for (const [amount, expected] of [
                [300990000, "300.99M"],
                [999999999, "1B"],
                [-300990000, "−300.99M"],
                [9007199254740991, "9007.2T"],
            ]) {
                for (const theme of ["dark", "light"]) {
                    await evaluate(`window.__event("session-overlay-state", {...window.layout,
                        session: {...window.currentSession, status:"paused", elapsedMs:3600000, startedAt:null,
                            entries:Array.from({length:30},(_,i)=>({id:String(i),name:window.overlayLootNames[i] ?? "Loot "+i,quantity:1,
                                unitPrice:i===0?Math.abs(${amount}):0,valuation:${amount}<0?"expense":"vendor",
                                saleMultiplier:1,source:"manual",createdAt:1})).map((entry,i)=>i?{...entry,valuation:"vendor"}:entry)},
                        theme:"${theme}",timerEnabled:true,opacity:100,pendingReviews:${amount === 999999999 ? 128 : 0}
                    })`);
                    await until(
                        `[...document.querySelectorAll('[aria-label="Session earnings"] strong:first-of-type [aria-hidden]')].find(el=>getComputedStyle(el).display!=="none")?.textContent.trim() === '${expected}'`,
                    );
                    const geometry = await evaluate(`(() => {
                        const main=document.querySelector('main').getBoundingClientRect();
                        const header=document.querySelector('main header').getBoundingClientRect();
                        const loot=document.querySelector('[aria-label="Dropped items"]');
                        const stats=[...document.querySelectorAll('[aria-label="Session earnings"] strong')];
                        const area=loot.parentElement.getBoundingClientRect();
                        return {headerHeight:header.height, lootTop:area.top-main.top,
                            lootHeight:area.height, scrolls:loot.scrollHeight>loot.clientHeight,
                            left:stats.map(el=>el.getBoundingClientRect().left),
                            fits:stats.every(el=>{
                                const value=[...el.querySelectorAll('[aria-hidden]')].find(s=>getComputedStyle(s).display!=='none');
                                const r=value.getBoundingClientRect(), label=el.previousElementSibling.getBoundingClientRect();
                                return (r.top>=label.bottom-1 || r.left>=label.right+3) && r.left>=main.left && r.right<=main.right-8 && r.height<=34;
                            }),
                            controls:[...document.querySelectorAll('main header button,main header > span,main time')].every(el=>{
                                const r=el.getBoundingClientRect();return r.left>=main.left && r.right<=main.right && r.top>=main.top && r.bottom<=loot.getBoundingClientRect().top;
                            })};
                    })()`);
                    assert(
                        geometry.fits && geometry.controls,
                        `Stats and controls fit at ${width}px: ${JSON.stringify(geometry)}`,
                    );
                    assert(
                        geometry.headerHeight <= 40 &&
                            geometry.lootTop + geometry.lootHeight <= 180 &&
                            geometry.lootHeight >= 71,
                        JSON.stringify(geometry),
                    );
                    assert(
                        await evaluate(`(() => {
                        const tile=document.querySelector("main ul li"), icon=tile.querySelector("img");
                        const r=tile.getBoundingClientRect(), q=tile.lastElementChild.getBoundingClientRect();
                        return r.width===48 && r.height===48 && icon?.width===46 && r.bottom-q.bottom===2 && r.right-q.right===3;
                    })()`),
                        "Quantities sit in the lower right of full-size icon tiles",
                    );
                    assert(geometry.scrolls, "Loot scrolls independently in a short window");
                    if (previousLeft)
                        assert.deepEqual(geometry.left, previousLeft, "Earnings stay anchored as values change");
                    previousLeft = geometry.left;
                    if (process.env.UI_SMOKE_OUTPUT && amount === 300990000 && [320, 480].includes(width)) {
                        await mkdir(process.env.UI_SMOKE_OUTPUT, { recursive: true });
                        const { data } = await send("Page.captureScreenshot", { format: "png" });
                        await writeFile(
                            `${process.env.UI_SMOKE_OUTPUT}/overlay-${width}-${theme}.png`,
                            Buffer.from(data, "base64"),
                        );
                    }
                }
            }
        }
        console.info("Overlay resize, precision, anchored metrics, and loot space passed in all themes");
        await evaluate("window.showSettings(true)");
        await until('!!document.querySelector("#overlay-opacity")');
        await evaluate(
            'window.__event("session-overlay-state",{...window.layout,session:window.currentSession,theme:"light",timerEnabled:true,opacity:65,pendingReviews:0})',
        );
        await until(`!!document.querySelector('[aria-label="Pause timer"]')`);
        if (process.env.OVERLAY_LAYER_SHELL) {
            await evaluate("window.showSettings(false)");
            await sleep(100);
            await until(`document.querySelector('[aria-label="Resize overlay"]') !== null`);
            await evaluate(`document.querySelector('main header button').scrollIntoView({block: "center"})`);
            await sleep(100);
            const rect = await evaluate(
                `(() => { const r = document.querySelector('main header button').getBoundingClientRect(); return {x: r.x + 15, y: r.y + 10}; })()`,
            );
            await evaluate("window.__calls=[]");
            await send("Input.dispatchMouseEvent", {
                type: "mousePressed",
                ...rect,
                button: "left",
                buttons: 1,
                clickCount: 1,
            });
            await until('document.querySelector("main [role=status]")?.textContent.includes("Moving")');
            await press("ArrowRight", 39);
            await send("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                x: rect.x + 80,
                y: rect.y + 40,
                button: "left",
                buttons: 1,
            });
            const adjustments = () =>
                evaluate('window.__calls.filter(c => c.command === "adjust_session_overlay").map(c => c.args)');
            const beginMove = { action: "beginMove", dx: 0, dy: 0 };
            assert.deepEqual(await adjustments(), [beginMove], "Start native dragging immediately and ignore arrows");
            await send("Input.dispatchMouseEvent", {
                type: "mouseReleased",
                x: rect.x + 80,
                y: rect.y + 40,
                button: "left",
                buttons: 0,
                clickCount: 1,
            });
            assert.deepEqual(await adjustments(), [beginMove, { action: "finish", dx: 80, dy: 40 }]);
            await evaluate("window.__calls=[]");
            await send("Input.dispatchMouseEvent", {
                type: "mousePressed",
                ...rect,
                button: "left",
                buttons: 1,
                clickCount: 1,
            });
            await until('document.querySelector("main [role=status]")?.textContent.includes("Moving")');
            await evaluate(
                `document.querySelector('main header button').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));`,
            );
            await send("Input.dispatchMouseEvent", {
                type: "mouseReleased",
                x: rect.x + 80,
                y: rect.y + 40,
                button: "left",
                buttons: 0,
                clickCount: 1,
            });
            assert.deepEqual(await adjustments(), [beginMove, { action: "cancel", dx: 0, dy: 0 }]);
            await evaluate("window.__calls=[]");
            const grip = await evaluate(`(() => {
                const r = document.querySelector('[aria-label="Resize overlay"]').getBoundingClientRect();
                return {x: r.x + 12, y: r.y + 12};
            })()`);
            await send("Input.dispatchMouseEvent", {
                type: "mousePressed",
                ...grip,
                button: "left",
                buttons: 1,
                clickCount: 1,
            });
            const beginResize = { action: "beginResize", dx: 0, dy: 0 };
            assert.deepEqual(await adjustments(), [beginResize]);
            await send("Input.dispatchMouseEvent", {
                type: "mouseReleased",
                x: grip.x - 34,
                y: grip.y - 20,
                button: "left",
                buttons: 0,
                clickCount: 1,
            });
            assert.deepEqual(await adjustments(), [beginResize, { action: "finish", dx: -34, dy: -20 }]);
            await evaluate(
                `document.querySelector('[aria-label="Resize overlay"]').dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));`,
            );
            await until(
                'window.__calls.some(c => c.command === "adjust_session_overlay" && c.args.action === "resize" && c.args.dx === 16)',
            );
            await evaluate(
                `document.querySelector("main header button").dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", shiftKey: true, bubbles: true}));`,
            );
            assert.deepEqual((await adjustments()).at(-1), { action: "move", dx: 0, dy: -64 });
            await evaluate(`document.querySelector('[aria-label="Move overlay to next display"]').click()`);
            await until(
                'window.__calls.some(c => c.command === "adjust_session_overlay" && c.args.action === "nextMonitor")',
            );
            await evaluate(
                `window.__failPlacement=true;document.querySelector('[aria-label="Move overlay to next display"]').click()`,
            );
            await until(
                'document.querySelector("main [role=alert]")?.textContent.includes("Synthetic placement failure")',
            );
            await evaluate("window.__failPlacement=false");
            await evaluate("window.showSettings(true)");
            await until('document.querySelector("#overlay-opacity")?.value === "65"');
            console.info("Wayland placement controls smoke passed");
        }

        assert.equal(await evaluate('document.querySelector("main input[type=range]")'), null);
        assert.equal(await evaluate('document.querySelector("main").style.opacity'), "0.65");
        assert.equal(await evaluate("getComputedStyle(document.body).backgroundColor"), "rgba(0, 0, 0, 0)");
        async function setOpacity(value) {
            await evaluate(`(() => {
                const input = document.querySelector('#overlay-opacity');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
        }
        await setOpacity(25);
        // An opaque overlay (Linux) receives full opacity whatever the saved setting.
        await until(`document.querySelector("main").style.opacity === "${process.env.OVERLAY_OPAQUE ? "1" : "0.25"}"`);
        await setOpacity(80);
        await setOpacity(55);
        await evaluate("window.showSettings(false)");
        await until("window.__savedOpacity === 55");
        await evaluate("window.showSettings(true)");
        await until('document.querySelector("#overlay-opacity")?.value === "55"');
        await evaluate("window.__failOpacity=true");
        await setOpacity(70);
        await until('document.body.innerText.includes("Synthetic opacity save failure")');
        await evaluate(
            `window.__failOpacity=false; [...document.querySelectorAll('button')].find(b=>b.textContent==='Retry save').click()`,
        );
        await until(
            'window.__savedOpacity === 70 && !document.body.innerText.includes("Synthetic opacity save failure")',
        );
        console.info("Settings opacity preview, ordered saves, and retry passed");

        async function clickTimer(label) {
            await evaluate(
                `[...document.querySelectorAll('main button')].find(b=>b.getAttribute('aria-label')==='${label}').click()`,
            );
        }
        await viewport(320, 250);
        await evaluate("window.__dropTimer=true");
        await clickTimer("Pause timer");
        await until('document.body.innerText.includes("did not respond")');
        assert(
            await evaluate(`(() => {
            const button = document.querySelector('[aria-label="Pause timer"]');
            return !button.disabled && button.getBoundingClientRect().right <= document.querySelector('main').getBoundingClientRect().right;
        })()`),
            "A timer error must leave the control enabled and inside the narrow overlay",
        );
        await evaluate("window.__dropTimer=false");
        await viewport(1000, 800);
        await clickTimer("Pause timer");
        await until(
            'window.__savedSession.status === "paused" && !!document.querySelector(\'[aria-label="Resume timer"]:not(:disabled)\')',
        );
        const pausedTime = await evaluate('document.querySelector("main time").textContent');
        await sleep(1200);
        assert.equal(await evaluate('document.querySelector("main time").textContent'), pausedTime);
        await clickTimer("Resume timer");
        await until(
            'window.__savedSession.status === "running" && !!document.querySelector(\'[aria-label="Pause timer"]:not(:disabled)\')',
        );
        await sleep(1200);
        assert.notEqual(await evaluate('document.querySelector("main time").textContent'), pausedTime);
        assert.match(
            await evaluate(`window.requestTimer('stale-session', 'pause').then(()=>'',String)`),
            /session has changed/,
        );
        assert.equal(await evaluate("window.currentSession.status"), "running");
        await evaluate('window.updateSession(0,"finished")');
        await until('!document.querySelector("main button[aria-label$=timer]")');
        assert.equal(
            await evaluate(`document.querySelectorAll('main button').length`),
            process.env.OVERLAY_LAYER_SHELL ? 4 : 2,
        );
        assert.match(
            await evaluate(`window.requestTimer(window.currentSession.id, 'resume').then(()=>'',String)`),
            /timer state has changed/,
        );
        await evaluate('window.updateSession(0,"idle")');
        await until("!!document.querySelector('[aria-label=\"Start timer\"]:not(:disabled)')");
        await clickTimer("Start timer");
        await until(
            'window.__savedSession.status === "running" && !!document.querySelector(\'[aria-label="Pause timer"]:not(:disabled)\')',
        );
        await setOpacity(85);
        await setColumns(7);
        await evaluate('window.__event("tauri://close-requested", {})');
        assert.match(
            await evaluate(`window.requestTimer(window.currentSession.id, 'pause').then(()=>'',String)`),
            /not available/,
        );
        await until("window.__destroyed");
        assert.equal(await evaluate("window.__savedOpacity"), 85);
        assert.equal(await evaluate("window.__savedLayouts.pace.iconsPerRow"), 7);
        const saved = await evaluate("window.__savedLayouts");
        await send("Page.addScriptToEvaluateOnNewDocument", {
            source: `window.__savedLayouts=${JSON.stringify(saved)}`,
        });
        await send("Page.navigate", { url: `${server.resolvedUrls.local[0]}?reopened` });
        await until(
            `location.search==="?reopened" && window.databaseLoaded && ${selector}?.value==="7" && ${preview}?.offsetWidth===398`,
        );
        console.info("Overlay timer actions, stale requests, save-before-close, and restart passed");
    }
    assert.deepEqual(browserErrors, []);
} finally {
    ws.close();
    await Promise.allSettled([fetch(`http://127.0.0.1:9222/json/close/${page.id}`), server.close()]);
}
