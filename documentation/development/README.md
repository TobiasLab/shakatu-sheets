# Development

Use Node from `.node-version` and Rust from `rust-toolchain.toml`. For native Windows prerequisites, installer commands,
and outstanding validation, see [Windows support](windows.md). Install locked dependencies and run the desktop application:

Linux builds also require GTK Layer Shell 0.6 or later (`libgtk-layer-shell-dev` on Debian/Ubuntu,
`gtk-layer-shell-devel` on Fedora, or `gtk-layer-shell` on Arch). The library must be available at runtime too.
The overlay also needs the Wayland client headers, `wayland-scanner` and the `wayland-protocols` XML files at build
time. Install `libwayland-dev wayland-protocols` on Debian/Ubuntu, `wayland-devel wayland-protocols-devel` on Fedora,
or `wayland wayland-protocols` on Arch. The build generates relative-pointer bindings in Cargo's output directory.
Linux builds require the PipeWire development headers (`libpipewire-0.3-dev` on Debian/Ubuntu or `pipewire-devel` on
Fedora) and Clang for the Rust PipeWire bindings' generated FFI. The executable links both libraries, so the deb and rpm
packages in `tauri.conf.json` declare them as runtime dependencies.

The offline live-loot video benchmark additionally requires FFmpeg. Benchmark videos and generated frames must not be
committed. Development builds can write normal and rare ROI samples, recorded while the session timer runs, under the
ignored `dev-samples/live-loot/` directory. Each run also records recognized, withheld, failed, and dropped OCR events,
and brightness ledger audits, in `ocr-issues.jsonl`. Version 2 records include native frame IDs, exact row/crop bounds, final item quantities, and individual
preprocessing passes when available; see the [capture documentation](../architecture/live-loot.md#diagnostics-and-pixel-lifetime).

```sh
npm ci
npm run tauri dev
```

For an optimized executable without creating an installer, run this from the repository root:

```sh
npm run tauri -- build --no-bundle -- --locked
```

The executable is `src-tauri/target/release/shakatu-sheets.exe` on Windows and
`src-tauri/target/release/shakatu-sheets` on Linux. Use `npm run tauri dev` when collecting debug ROI samples, and turn them
on under Settings → Capture → Developer.

To produce a Windows `.exe` on Linux, use the [cross-compilation setup and command](windows.md#cross-compiling-an-executable-on-linux).

Run normal verification:

```sh
npm run check
npm test
npm run build
cd src-tauri
cargo fmt --check
cargo test
cargo clippy --all-targets --all-features -- -D warnings
```

The [CI workflow](../../.github/workflows/ci.yml) runs the same checks on every pull request and push to `main`: the
frontend checks on Ubuntu, and rustfmt, Clippy, and the Rust tests on both Ubuntu and Windows. It does not run the
browser smoke suites, the desktop smoke, or the recognition benchmarks, which need a browser, a graphical session, or
private recordings.

Build an AppImage on Arch-derived Linux distributions with:

```sh
npm run bundle:linux -- --bundles appimage
```

The application disables WebKitGTK's DMA-BUF renderer on Linux Wayland to avoid NVIDIA protocol errors. Live monitor
capture uses the XDG ScreenCast portal and PipeWire directly on Linux. Windows is not affected.


## Branch workflow

Use `main` as the only long-lived branch. The former `dev` integration branch is retired; all new feature and fix pull
requests target `main` directly.

Before starting work, fetch the latest `main` and create a focused branch:

```sh
git fetch origin
git switch -c feat/short-description origin/main
```

Use `fix/short-description` for bug fixes. Keep each branch focused on one change and its documentation and tests.
Run the relevant verification before opening a pull request into `main`. Pull requests are rebase-merged after the
checks pass. See [`CONTRIBUTING.md`](../../CONTRIBUTING.md) for commit conventions and guidelines.

After merging, preserve any unrelated local changes, return to `main`, and update it:

```sh
git switch main
git pull --ff-only
```

The normal flow is `main` → feature branch → PR into `main`, with no intermediate integration or promotion branch.

## Releases

The [release workflow](../../.github/workflows/release.yml) builds the deb, rpm, and AppImage packages on Ubuntu 24.04
and the per-user NSIS installer on Windows. Ubuntu 22.04's PipeWire 0.3.48 is too old for the `pipewire` crate, so the
Linux packages require glibc 2.39 or newer (Ubuntu 24.04, Debian 13, or a current Fedora or Arch). To publish a
release:

1. In a pull request, set the new version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`,
   and refresh the lockfiles (`npm install --package-lock-only`, and `cargo update --workspace` in `src-tauri`).
2. After it merges, tag the merge commit on `main` and push the tag:

   ```sh
   git switch main
   git pull --ff-only
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. The workflow checks that the tag matches the version in `tauri.conf.json`, builds every package, and attaches them
   to a **draft** release. Review the assets and notes on GitHub, then publish the draft.

Windows packages are not code-signed, so SmartScreen warns on first launch. Pull requests that change the release
workflow, and manual runs from the Actions tab, build the same packages as workflow artifacts without a release.


## Performance and UI verification

See [the game-impact protocol](performance.md). Enable native aggregate capture
measurements by launching the release app with `SHAKATU_CAPTURE_DIAGNOSTICS=1`. Native metrics are emitted at most once
every five seconds. For frontend analysis/OCR timing, open capture setup and expand Advanced diagnostics. Close the
panel for normal resource measurements. The debug ROI collector remains opt-in and absent from release builds.

A browser smoke test uses synthetic Tauri responses and does not access the user's database or accounts:

```sh
npm run dev
# In a separate terminal; use your installed Chromium executable.
chromium --headless --remote-debugging-port=9222 --user-data-dir=/tmp/shakatu-ui-browser about:blank
# In another terminal (Node 22+ for the built-in WebSocket client):
node scripts/smoke-loot-ui.mjs
node scripts/smoke-loot-learning.mjs
node scripts/smoke-loot-review.mjs
```

The learning and review smokes start their own Vite servers and need only the Chromium instance. The learning smoke uses synthetic crops and a persistence adapter to check opt-in, suggestions, corrections, failure
retries, automatic matching controls, deletion, and reset. For synthetic matching overhead, run
`npx vite-node --script scripts/benchmark-loot-learning.mjs`; see [self-improvement](../architecture/quantity-learning.md)
for acceptance rules and storage compatibility. The review smoke renders the real loot review and finish dialog with
synthetic captures and checks keyboard selection, corrections, missed-batch entry, draft isolation, OCR retries,
dismissal, focus return and 1280/640/320px layouts in both themes. It saves screenshots only when `UI_SMOKE_OUTPUT`
is set.

The UI smoke test opens and closes its own tab and uses real browser pointer and keyboard events. It checks
navigation, minimization, preview and finish behavior, the title bar, capture, timer persistence, dialog focus,
Escape dismissal, manual loot and expense entry, submission feedback, shared field labels, startup recovery,
failed saves and retries, local key feedback, preset drafts and replacement, and simulated uploads. History checks include empty states, filters, dates, stale responses,
analytics figures, chart readouts, cumulative net, the calendar (in UTC), per-spot spread, quarter-hour pacing,
market prices, consumables and rare drop gaps. Both themes and 960/700/640px layouts are covered. Blank-price and
Escape regressions verify that rejected/cancelled edits preserve persisted values. Screenshots include capture setup and
compact entry, history, and settings views. Screenshots go to the OS temporary directory under `shakatu-ui`; set `UI_SMOKE_OUTPUT` to
choose another directory. `UI_SMOKE_URL` overrides the default Vite URL. `UI_SCREENSHOT_ONLY=1` skips the assertions and
saves only the idle desk screenshot. The browser fixture does not validate the real
PipeWire portal, Windows capture, the installed webview, Garmoth, or the game's FPS.

Set `UI_SMOKE_BACKEND=linux` (default) or `windows` (the synthetic Windows capability path) and
`UI_SMOKE_SOURCE=1920x1080` or `2560x1440` to also verify synthetic manual startup, explicit normal relocation, rare
search/cancellation/confirmation, and the transition to exact ROI capture at 80% BDO UI scale. Set `UI_SMOKE_SCALE=100`
to exercise 100% native search requests, normal/rare crop sizes, and automatic placement. In PowerShell, set variables
with `$env:UI_SMOKE_BACKEND = 'windows'`. These are synthetic browser fixtures, not native Linux, Windows, or gameplay
validation. Run matrix cases sequentially in one browser: concurrent tabs change document visibility and correctly
suppress previews in the background case.

Set `UI_SMOKE_SOAK_SECONDS=30` when running `npm run test:ui` to exercise sustained synthetic frame delivery at the current
16 FPS trial rate. Automatic-placement fixtures supply 12 normal and six rare search frames to cover its rate-aware evaluation
cadence. This is
separate from the real-game 30-minute resource/recognition acceptance run.


For detection changes, replay developer ROI samples with `npm run benchmark:loot:roi -- /path/to/dev-samples/live-loot --ocr`. Add `--validation` for the reserved split. To score a corpus that has a reviewed fixture,
pass `--annotations scripts/fixtures/<fixture>.json` so the sample directory can remain untouched. See the [ROI replay documentation](live-loot-benchmark.md#roi-sample-replay)
for scoring limits and optional JSON reports. Captured PNGs stay outside tracked source.

The ROI replay supports `--sample-step 2 --sample-offset 0|1` for offline sampling sensitivity checks. Reports retain native
batch IDs and distinguish recorded from replayed frame counts. This does not change gameplay capture settings. See the
[benchmark guide](live-loot-benchmark.md#regression-fixtures) for reviewed fixtures and reproduction commands.

`npm run benchmark:marni -- /path/to/dataset` (or `MARNI_BENCHMARK_DIR=/path/to/dataset npm run benchmark:marni`)
replays Marni screenshot imports through the real import UI in headless Chromium. It starts its own Vite server on port
1422 and a browser on debugging port 9342; set `CHROMIUM` to the browser executable if it is not `/usr/bin/chromium`
(Linux) or Microsoft Edge's default path (Windows). The dataset directory holds the screenshots and a `manifest.json`
array of `{ "file", "spot", "duration", "quantities" }` objects: the grind-spot ID, the `HH:MM:SS` duration, and the
expected slot quantities as strings in slot order. It prints metadata and quantity accuracy, each mismatch, and
screenshots missing from the manifest. Keep datasets outside the repository.

## Grind spot catalog

The bundled catalog includes 97 land grind spots, including Dehkia variants. The additional 91 profiles were imported
from Garmoth's public `https://api.garmoth.com/api/external/grind-tracker` endpoint on September 11, 2026.
To refresh the imported profiles, run from the repository root:

```sh
npx vite-node scripts/sync-grind-spots.mjs
```

An optional saved metadata JSON path makes an import reproducible. The script selects land grind spots
(`spot_type >= 100`), excludes `(OLD)` and `(TBD)` entries, and preserves the original six curated profiles and IDs.
Imported profiles use stable `garmoth-<id>` IDs. It regenerates the catalog and backend upload mappings together,
and downloads missing icons using the API's image paths. Review generated changes before committing.

Taxable drops use market pricing; enhanced items require manual prices because market lookup supports base items only.
Other drops use Garmoth's supplied fixed valuation, which may represent conversion value rather than an NPC sale price.
Repeated drop keys are deduplicated; identically named treasure pieces are distinguished with their API keys.
Four event entries without artwork use the existing artifact icon. Catalog and icons work offline without an API key.

Garmoth did not list the December 17, 2026 patch yet, so some imported spots carry it by hand. A refresh overwrites
these edits, so restore them until Garmoth's metadata includes the patch:

- Aresion Temple, Scales of Judgment, and Event Horizon drop Condensed Twilight Echo III instead of the Twilight of the
  End accessories, and Aresion and Scales lose the highest-tier loot.
- Aetherion, Nymphamare, Orbita, and Tenebraum Castle and the Dark Energy Floodlands gain Crystallized Despair and
  Essence of Dawn.
- Honglim Base gains Essence of Dawn.
- Gyfin Rhasia Underground gains Void Tainted Whispers, and its junk loot becomes Bronze Fragment of Deep Delusion.
- Orzekea gains Kabua's and Dehkia's Fragments and Artifacts and Ah'krad.
- Jade Starlight Forest gains Essence of Dawn and the Stalwart Fortitude, Dogged Patience, and Unyielding Spirit
  crystals. Its junk loot becomes Shining Starlit Jade Powder, and the Dreadwinter Guardian no longer appears.

The Echo is bound and has no market price of its own; its `marketItemId` is Twilight of the End - Earring, one of the
accessories it opens into. Opening one shows that accessory as loot, which those spots no longer track; at Aphrodon
Temple, which still drops the Earring, an Earring from an Echo opened during capture is counted again.

Items whose keys Garmoth's metadata lacks, such as the Echoes and the two new junk items, are marked `garmothUnlisted`,
which keeps them out of the upload mapping. A refresh clears the mark on imported spots; remove it from `twilightEcho`
once Garmoth lists the Echoes.

Loot that no spot drops any more goes in `retiredDrops` in `src/data/grindSpots.ts`, which keeps its icon and today's
price in older sessions and keeps recognition from reading it as a similar current drop. Prices are fetched only for
loot some spot drops, so the `marketItemId` of a retired market item must name such an item.

Garmoth's grind buffs for uploads are refreshed separately, so a problem in the spot data does not block them:

```sh
node scripts/sync-grind-buffs.mjs
```

It writes Garmoth's enabled grind buffs to `src/data/garmothBuffs.json` in Garmoth's display order, with their drop
rate, cap flag, and drop amount, and downloads their icons to `public/buffs/`. Buffs without an icon path use
`grind-buffs/<id>.png`; icons missing from Garmoth's asset host fall back to an empty tile. Tier groups are curated by
ID in the script, which fails if a grouped buff disappears.

The shared `src/data/supplementalDrops.json` catalog adds items that drop at any spot, such as Laila's Petal, Pure
Forest Breath, and event drops, to every spot's manual entry, recognition dictionary, screenshot import, icons, and
market-price lookup. Add future shared items to this file using the same drop schema, and remove event items when
their event ends, because every extra name is another possible near match for recognition. The sync script refreshes
these curated records by their `garmothKey`. Garmoth's metadata omits most event items, so a record whose key Garmoth
does not list is kept as written; use the game's `<item id>_<sub id>` key and a bundled icon, falling back to
`/items/artifact.png`. A market item's ID must be listed on the Central Market, because a price fetch fails when Arsha
does not return every requested item. Value a box at its contents when opening it shows no loot notification, as with
Box of 100 Cron Stones; a box whose contents appear as separate loot would be valued at 0 so they are counted once.
Existing spot entries take precedence and are not duplicated.
The backend upload manifest remains limited to each spot's own table. Items outside that table (including custom
loot) are omitted from Garmoth's item list without blocking the upload. The review lists omitted items; local entries
and full session totals are retained, including in the total and hourly income sent to Garmoth.

### Desktop and overlay UI review

The installed desktop smoke needs a graphical session, `tauri-driver`, and the platform webview driver. A built binary
alone is insufficient. Set `DESKTOP_SMOKE_BINARY` to the executable and run `npm run test:desktop`. The test
uses an isolated profile, connects to the Tauri proxy on port 4444 and leaves 4445 for the native driver. Its
persistence check allows the real one-minute autosave interval before verifying SQLite.

`node scripts/smoke-session-overlay.mjs` runs the actual overlay and Settings components with synthetic native events.
It checks visibility, timer controls, snapshot publication, opacity, layout changes, fitting, preview, item filtering
and save retries. It counts real items separately from empty slots and checks both 13px outer edges, width
thresholds and scrolling. Item assertions exclude the Settings preview. The harness prints snapshot and
formatting counts for 0, 30 and 300 items. Check native dragging, scaling and always-on-top behavior separately.
`BASELINE=1` skips the performance and later behavior assertions, and `SESSION_PERF_ROOT=/path/to/checkout` serves
another checkout's sources, so an older build can be measured with the same harness.

Check the pop-out against a contrasting desktop on X11, ordinary Wayland, layer-shell and Windows. All four
corners should reveal the desktop after resizing, changing display scale and reopening. Check each layout and
hover each control for redraw errors. In Pace verify 12 empty slots at 344×264. At 398×376 verify 28 slots,
then add a 29th distinct item. Check keyboard scrolling and both 13px edges with classic scrollbars enabled.

#### Native Wayland session overlay

A standard utility window does not stay above BDO on KDE/XWayland, so supported native Wayland sessions use GTK Layer
Shell's `Overlay` layer. The backend is selected from GTK/protocol capabilities, not desktop
name strings. X11/XWayland and unsupported compositors retain a standard utility window.

Test with the native Wayland backend:

```sh
GDK_BACKEND=wayland npm run tauri dev
```

Use the development build or unbundled executable for this test. Some AppImage GTK launch hooks force X11; verify
native Wayland operation before testing packaged builds. Linux builds require the GTK Layer Shell development package
listed above, and distribution packages must include its runtime library.

Open the pop-out, focus BDO in borderless fullscreen, Alt-Tab away/back, and minimize the main app. Check that the overlay
remains visible without taking keyboard focus when opened. On Hyprland, move the header by one pixel and pause
without releasing the button. The moving hint should stay visible and the same press should continue to move the
overlay. Repeat with the resize grip. Drag slowly and quickly, then reverse direction at a screen edge. With relative
pointer support, the overlay should follow the cursor during the drag and stay put on release. Without relative motion
it moves on release. Resize from the bottom right and check that the top left stays fixed, including at output edges.
Check both handles with arrows and Shift, Escape during a drag, and keyboard focus after release or cancellation.
On Sway 1.9 a margin change can move keyboard focus away, so refocus the handle before testing another arrow key.
Test the display button and drag along an exposed edge next to a shorter monitor. Reverse direction and check that
the overlay follows the pointer back without a pause once the pointer returns to the grabbed spot. If Hyprland
animates the overlay behind the pointer, try the [overlay layer rule](../../README.md#hyprland-overlay-dragging).

Switch between Pace, Strip and Drops in Settings → Appearance. Check that the window fits each layout, including
near a display edge. Resize manually, add loot and check that the chosen size holds. Hide an item and check that
earnings remain unchanged. Restart and check that each layout retains its settings.
Hover each header button and check that the whole overlay stays drawn
(the transparent overlay failed this on WebKitGTK 2.54 with NVIDIA). Check different monitor scales, hiding/reopening,
timer controls, that Settings shows no opacity control on Linux, and capture regions (the visible overlay must not obscure loot being recognized). Verify compositor shortcuts remain
usable. Behavior over the game differs between compositors, so note which one you tested.

`OVERLAY_LAYER_SHELL=1 node scripts/smoke-session-overlay.mjs` exercises the layer placement UI, focus policy, and command
failures with synthetic native APIs; omit the variable to test the standard window path. `OVERLAY_OPAQUE=1` reports
that the overlay cannot fade, as on Linux, and checks that an opacity change still reaches the overlay as full opacity.
Native compositor testing is separate from this browser smoke.

The layer-shell placement, resizing, output switching, and output-scale clamping have been verified natively on
headless Sway with GTK Layer Shell 0.8.2; BDO itself cannot run there.

Implementation references: [GTK Layer Shell](https://wmww.github.io/gtk-layer-shell/),
[supported desktops](https://github.com/wmww/gtk-layer-shell#supported-desktops), and
[AppImage GTK backend issue](https://github.com/tauri-apps/tauri/issues/15781).
