# Design language

Rules for how Shakatu Sheets looks and behaves on screen. Follow them for every UI change. The [product
reference](README.md) describes what each screen does; this file describes how it is presented.

## The idea

The main window usually sits on a second monitor while the user grinds, and is read from arm's length in a glance.
The main window and [session overlay](#the-session-overlay) share a visual hierarchy. Numbers carry the screen,
labels are small and quiet, and the game’s identity comes from item icons and spot names. The desk has room for
editing and analysis. The overlay keeps the selected readouts visible over the game and leaves configuration in Settings.

Four principles decide most questions:

1. **Glance first.** On the desk, the most important value must be readable in under a second from across a desk.
   Editing and configuration are secondary layers the user opens on purpose.
2. **Structure through alignment, not boxes.** Group with spacing, alignment, and 1px hairlines. A bordered panel is
   allowed only when it marks one distinct object (a capture strip, a selected session's receipt, a dialog). Never nest
   a box inside a box.
3. **One accent.** Gold marks value (silver per hour) and the primary action. Everything else is graphite neutrals. Status
   colors appear only for status.
4. **Say less.** Short sentence-case labels, no helper paragraphs explaining how a screen works, no methodological prose.
   If a control needs a paragraph to be understood, redesign the control.

## What not to do

These are the failure modes of earlier redesigns. Treat any of them as a bug.

- Generic dashboard styling: cards everywhere, KPI tiles with icons, gradients, drop shadows on panels, big rounded
  corners, colored badges on every row.
- Reskinning. A new palette over the same layout is not a redesign; structure and hierarchy come first, color last.
- Boxes inside boxes, or a heading plus border plus background for every section.
- Values as form fields. Numbers read as plain typeset text until the user edits them.
- More than one accent color, or the accent used for decoration.
- Designing from image mockups. Judge changes in the rendered app at real window sizes.
- Fantasy or game-UI imitation: parchment, gold frames, serif display type, textured backgrounds.

## Foundations

Use the theme tokens in `src/index.css` for component colors. Fixed contrast colors are reserved for capture guides
drawn over video and the white-on-dark quantity badges drawn over item artwork.

### Type

- **Typeface:** Inter Variable, bundled locally (`@fontsource-variable/inter`). Never rely on system fonts; Linux falls
  back to DejaVu Sans.
- **Figures:** `font-variant-numeric: tabular-nums` for numbers that update live or align in columns (timers, rates,
  table columns, quantities). The `time`, `data`, and `.numeric` selectors already apply it.
- **Scale:**

| Use | Size | Weight |
| --- | --- | --- |
| Desk readout metrics (`--text-metric`) | 30–40px | 550, −0.03em |
| History overview figures | 32px | 550 |
| Receipt and dialog figures | 24–28px | 550 |
| Spot heading on the desk | 22px | 600 |
| Page title (`h1`) | 20px | 600 |
| Section title (`h2`), dialog title | 14–16px | 600 |
| Body, controls, table cells (`--text-control`) | 13px | 400–500 |
| Labels, captions, secondary lines | 12px | 500 |
| Smallest labels (`--text-label`) | 11px | 500 |

Labels sit above or before their value in `--muted`; values are `--text-strong`. Never uppercase labels or add letter
spacing to them.

### Color

Two themes, dark (default) and light, share the same token names. Every new token needs a value in both.

| Token | Role |
| --- | --- |
| `--canvas` | Page background |
| `--sidebar` | Top bar, overlay, dialog footers |
| `--surface` | Bordered objects: capture strip, receipt, tiles, dialogs |
| `--surface-raised` | Selected rows, pressed segments, popovers |
| `--hover` | Hover background |
| `--tile-background` | Behind item icons |
| `--line`, `--line-strong`, `--row-line` | Borders, stronger borders, table row dividers |
| `--text-strong`, `--text`, `--text-soft`, `--muted` | Values, body, secondary, labels |
| `--gold` | Silver/hour, primary action, focus, selection edges |
| `--success`, `--warning`, `--danger`, `--negative` | Running or tracking, needs attention or paused, errors, expenses |

- Every text token must reach 4.5:1 contrast on `--canvas`, `--surface`, `--surface-raised`, and `--hover` in both
  themes. Check new values with a contrast calculation, not by eye.
- Status colors always come with a word or a count; color is never the only signal.
- Tints use `color-mix(in srgb, <token> N%, transparent)`: about 9–10% for note backgrounds, 14–18% for pills.

### Space, size, and shape

- Spacing steps are 4, 8, 12, 16, 20, 24, 28, 32px. Sections on a page are separated by 24–32px; related items by 8–12px.
- Controls are 32px tall (`--control-height`); compact controls inside segmented groups or rows are 26–28px.
- Radii: 4px controls (`--control-radius`), 6px panels (`--panel-radius`), 8px dialogs (`--dialog-radius`), fully
  rounded pills only for counts and status chips.
- Borders are 1px. Selection is shown with `--surface-raised` plus a 2px inset edge (`box-shadow: inset 2px 0 var(--gold)`),
  never with a thick border.
- In the main window, item icons sit in a `--tile-background` square with a 1px `--line-strong` border. Use 44px in
  inventory tiles and 28–32px in lists and tables. The overlay preview follows the pop-out’s own sizing.

### Motion

- Transitions use `--motion-fast` (120ms) and `--ease-out`. Dialogs fade in over `--motion-dialog`.
- Motion only communicates change in response to the user (a chevron rotating). No decorative animation, and nothing
  that runs continuously or on every drop while the user plays: WebKitGTK repaints the whole window on the CPU for
  each animation frame.
- Respect `prefers-reduced-motion`; the motion tokens drop to zero.

## Layout

- **Shell:** a 44px top bar (`AppShell`) with the app mark, the Grind desk / History / Settings tabs, and a status area:
  pending-review pill, capture status, the running session away from the desk, and save state. There is no sidebar.
  The top bar is also the window title bar: the main window has no system decorations, the bar's empty space drags the
  window, and 44px minimize, maximize/restore, and close buttons sit flush right. Close turns `--danger` on hover. The
  page itself never scrolls; the workspace scrolls beneath the bar so its scrollbar stays out of the title bar. To keep
  the bar from overlapping, hide the mark and spot name at 1160px, shorten the review pill to its count at 925px,
  hide save state at 900px and hide capture status at 760px. Between 901px and 1040px the save state takes the
  capture label’s place while saving. Storage errors remain visible in a banner below the bar.
- **Workspace:** content maxes out at 1440px with 32px side padding (16px below 900px). Pages must not scroll
  horizontally at any width down to 640px; wide tables scroll inside their own region.
- **Grind desk, top to bottom:** spot heading, readout row (silver/hour, net, session trend, time with timer
  controls), capture strip, drops. The readout, strip, and first row of drops must fit a 1440×900 window, and the layout
  must stay usable at half of a 1920px screen. Below 1280px, stack the actions under the time. Below 900px,
  put the trend beneath the two silver figures. Omit that row when there is no trend. Starting at 1400px, allow
  up to 510px for the desk plot, with elapsed endpoints below it and trash per hour below the gold rate.
- **History:** title with the Sessions / Analytics switch, filter bar, overview figures, comparison table, then the
  session list beside one receipt panel, or the analytics readouts, session dot chart, cumulative net line, per-spot
  spread table (a box
  plot per row on a shared scale, with a Total / Base switch in its title), day-by-day month calendars (five gold
  steps, Time / Net switch), quarter-hour pacing bars, item table,
  market price table (a price line per row on a shared time axis), rare drop table
  (with a tick strip per item, drawn like the comparison bars), and rare drop log.
  Give the receipt's trend its own row when the figures leave less than 292px for the chart. Start comparisons
  collapsed above five spots. Keep filter scope and a route back to filters in view when scrolling.
- **Settings** has a sticky section index beside open sections. Each section has a label column up to 200px wide.
  Most forms use up to 570px of the remaining space. The consumable preset table and overlay editor can use the
  full form column. The table spans the section when space beside the index is tight (about 1000–1110px).
  The overlay editor spans the section at window widths of 1240px or less. Mark the current section with
  `aria-current="location"` and a gold edge. At 1000px and below, use a horizontal index with a gold underline.
- **Capture setup:** inside the strip only image frames are bordered (the live preview and the two crop previews);
  the controls sit directly on the strip. The strip's buttons stay beside its title and wrap below it only when they
  do not fit.

## Components

Reuse these before creating anything new. Class names refer to global classes in `src/index.css` or the named component.

- **Buttons:** `.button` (neutral), `.button.primary-button` (one per view or dialog, for the main action), `.button.subtle`
  (text-like, secondary and row actions). Destructive actions are subtle buttons that turn `--danger` on hover and
  always confirm. A button is primary only while its action is still the next step: once done, it becomes neutral
  (replacing a saved key, uploading a session again) or gives way to a status line (confirmed capture areas). Never
  use a disabled button as a status label, and never show a disabled action without its reason: say why in a short
  lock note instead ("Grind spot locked for this session", "Locked after upload"). Read-only tables omit their row
  actions.
- **Segmented control:** `.segmented` fieldset with `aria-pressed` buttons, for switching between two to four closely
  related views or values (Inventory/Ledger, Loot/Expense, EU/NA). Not for navigation between pages.
- **Readout metric:** label above value, no box. Use gold for the primary rate, `--negative` for losses and
  `--muted` for unavailable rates. See `SessionSummary.tsx`.
- **Inventory tile:** icon, quantity, value after tax, name, rate. Give each item one bordered tile in a
  grid with a minimum tile width of 232px. Keep five columns at 1280px. Truncate names on one line with the full name
  on hover. Right-align the hourly quantity and keep After tax beside the Inventory/Ledger switch.
- **Tables:** open tables with an 11px `--muted` header, `--row-line` dividers, no zebra striping, numbers right-aligned.
  Row actions (remove, delete) appear on hover or focus. A header's text ends where its column's values end, also in
  editable columns, whose values sit inside an input's padding.
- **Editable values:** inputs in tables look like plain text until hovered or focused (the ledger and the consumable
  preset table). Group prices between edits and show the exact digits while editing.
- **Action placement:** an action sits beside what it acts on (Read again next to the saved capture, Add to session
  after the fields). Do not push it to the far edge of a wide pane.
- **Dialogs:** native `<dialog>` with the `Surface` class and `DialogHeader` (title, "Close Esc"). Widths: 900px for
  workspaces (entry, upload), 720px for browsers (spots), 540–560px for choices and confirmations. The body scrolls; the
  header and footer stay put. A dialog whose height changes while it is open (entry, screenshot import) is anchored
  12% from the top instead of centered, so its controls never move under the pointer.
- **Feedback:** `Feedback` renders a tinted note with a 2px tone edge (neutral, success, error). `EmptyState` is a dashed
  region with one line of guidance and at most one action.
- **Disclosures:** native `<details>`; the global `summary` style draws the chevron. Use them for rarely needed detail
  (diagnostics, privacy notes, value breakdown).
- **Status:** 6px status dots (`StatusDot`) next to a word; counts in warning pills (`Needs attention`, the top-bar pill,
  the overlay header).
- **Tags:** small outlined pills for qualifiers such as region variants (`[Dehkia 2]` renders as a "Dehkia 2" tag).

## Numbers and copy

- Silver uses `formatSilver`: compact (`895.39M`, `1.45B`) in readouts, tiles, and summaries; full grouped digits
  (`2,410,000`) where the exact value matters (unit prices, editing). Rates end in `/h`.
- A number that changes every second keeps a fixed number of decimals so its width never changes between ticks:
  silver per hour beside a running timer uses `formatSilverRate` (`893.70M`, not `893.7M`), and quantity per hour
  in the ledger always shows two decimals. Use the same compact silver rounding on the desk and overlay.
- The primary metric's missing value is a muted `—`, never gold.
- Durations use `formatDuration` (`01:37:13`). Relative dates use `formatRelativeDay` ("yesterday", "3 days ago").
- Expenses and negative values use a true minus (`−`) and `--negative`.
- Labels are sentence case with no trailing colon ("Net silver / hour", "Session time"). Buttons are verbs ("Add to ledger",
  "Start timer"). Status text is short and present tense ("Tracking loot", "Capture off").
- Do not explain calculations or workflows in the interface; keep that in `documentation/`.

## Charts

Follow the dataviz rules: one series per chart (a segmented switch in the title position may swap which series), a 2px line in the accent over a 10% wash, an end dot with a surface ring,
solid hairline reference lines (never dashed), no legend for a single series, and a readout that works with pointer
and keyboard alike. A chart title names the series; the one extra number shown next to it must be meaningful on its
own (for example, "Last 30 min 527.55M/h"). The end dot's ring matches the background behind the chart: `--canvas` by
default, or whatever the container sets as `--trend-ring` (the History receipt uses `--surface`). Event markers stand in
a strip above the plot, reserved only when there are markers, with a hairline stem down to the point they explain;
the active marker turns its stem to the accent and its value to strong text.

## Accessibility

- Every interactive element is reachable and operable by keyboard, with the global 2px gold focus ring. The ring
  follows the input device: a pointer press hides it, including on focus that code moves afterwards, until Tab, an
  arrow key, Home/End, or Page Up/Down moves focus again. Keys that only move the caret keep it hidden, and text
  fields keep their gold border on focus.
- Visual labels match accessible names; icon-only buttons have an `aria-label`.
- Leave room for the focus ring at scroll boundaries. Keep focused fields clear of sticky dialog and ledger headers.
- Live values that change without user action are announced sparingly (status regions), never every second.
- Contrast rules above apply to both themes.

## The session overlay

See [layout defaults and screenshots](README.md#session-overlay). Use the same panel in the pop-out and its
Settings preview. Both inherit the app’s typeface, tabular figures, theme and status colors. The following sizes
apply only to the overlay and its preview.

### Readouts and drops

- Use 11px secondary labels. Give silver per hour the gold accent. In Pace, scale the rate from 22–30px and the
  timer from 16–21px with the panel width. Strip and Drops use a 20px rate and 16px timer.
- Use the shared 6px panel radius in the preview and the pop-out. Check the actual desktop behind all four
  corners and keep the grip clear of the lower-right badge.
- Keep icon tiles at 48×48px with a 46px image. Place the bold 11px quantity on a dark badge over the lower right
  of the image. Abbreviate counts from 100,000 upward. Keep the exact count in the tooltip and accessible name.
- Use 24px icons in Rows and in the item chooser. In Rows, truncate long names with an ellipsis and right-align
  quantities and hourly rates. When Rows overflows, add the filtered count beside Item. Both Icons and Rows use
  the first two letters of the name if artwork is missing.
- Show up to one decimal for item and trash rates below 10 and whole numbers from 10 upward. Shorten silver amounts
  to at most two decimal places and keep the full amount in the tooltip and accessible name.

### Optional content and empty states

Keep the drag handle and close button available in every layout. Hide a readout and its label together so the
remaining readouts can use the space. The timer and its controls share one switch. In Strip, the optional grind
spot sits above the readouts.

| Condition | Presentation |
| --- | --- |
| Waiting for the first session snapshot | Keep the header and show “Waiting for the current session…” |
| No elapsed time | Show `—` for hourly rates. A measured zero displays as `0`. |
| Timer enabled | Use a green dot while running, “Paused” while paused and no timer button after finishing. |
| Review count enabled | Show a warning pill only when at least one capture needs attention. |
| Drops set to Off | Omit the list, column headings and empty message. |
| Icons or Rows with no drops | Show “No drops yet”. Expenses do not count as drops. |
| Every collected item filtered out | Show “All drops hidden”. Keep the enabled session metrics unchanged. |

### Sizing and reflow

The minimum window size is 320×64 logical pixels. Fit the height to the content up to 480px. During automatic
sizing, allow up to 180px for icons or 190px for rows, then scroll the list independently. Refit when readouts
wrap or the visible item count changes. A manual resize takes priority until the layout or its options change.
Hiding and reopening the window preserves placement and manual size within the same app run.

Icons start with one complete row. Use the actual available height to draw all complete rows after resizing.
Empty backgrounds have no pointer or keyboard targets, accessible names, tooltips or badges. Keep overflow
keyboard-scrollable. Measure 13px from each outer edge to the nearest tile, including the border. Use the edge
space for the scrollbar. Distribute spare width between tiles, starting with a 6px minimum gap. Seven icons
occupy 398px including both edges. See [the width choices](README.md#customization).

At panel widths of 340px or less, tighten gaps and numeric columns while keeping icon tiles full size.
Keep the default Strip usable at 320×64. In its compact layout, place the timer button above the time and
the optional display button under the drag handle. Keep the resize grip clear of Close. In Rows, reserve
the same scrollbar gutter for the headings and list.
In Pace windows up to 196px tall with secondary metrics and visible icons, reduce vertical spacing and use a
22px rate. In Settings, stack the preview above the switches when the editor itself is 696px wide or narrower.

## Reviewing a UI change

Before calling a UI change done:

1. Render it in the running app at 1440×900, at about 900px wide, and at 640px wide, in both themes.
   For overlay changes, also check each preset at its starting width and at 320px. Try a long item name, a six-digit
   quantity, an empty list and a manually resized window.
2. Check it against [What not to do](#what-not-to-do): no nested boxes, no second accent, no explanatory prose.
3. Confirm that the most important value on the screen is the most prominent thing on it.
4. Check keyboard access and focus order; confirm nothing scrolls horizontally.
5. Run the normal verification commands in the [development guide](../development/README.md), and the
   [browser smoke scripts](../development/README.md#performance-and-ui-verification) when controls or labels moved.
