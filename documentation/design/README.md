# Product behavior

This reference describes existing behavior. The visual rules every UI change follows are in the
[design language](design-language.md).

## Interface

Dark is the default theme and light is the alternative; a saved preference for the retired moss theme falls back to
dark.

- **Shell.** A 44px top bar holds the Grind desk, History, and Settings tabs, capture status, and save state. Away from
  the desk, the session readout returns to the desk and identifies a paused timer. A warning pill opens Needs
  attention and counts review entries, including one per missed batch. The overlay can show the same count.
  The bar repeats active capture status when its strip scrolls out of view. Drag empty space to move the window
  or double-click to toggle maximize. Minimize, maximize and close sit at its right end.
- **Grind desk.** The grind spot is the heading, with variant prefixes such as `[Dehkia 2]` shown as tags. The readouts
  show net silver/hour, session net, the trend and session time. The heading groups the spot, region, spot browser
  and price source with a link to Market. Timer controls move below the clock as space narrows. Value breakdown
  and Enter hours open one at a time. Clicking or moving focus outside closes the panel. Escape also returns
  focus to its trigger. Pausing emphasizes Resume timer. Entering hours labels the edited time until tracking resumes.
  At 1400px and wider, the desk gives the trend up to 510px, adds elapsed labels and shows trash per hour below
  the rate. A Net / Silver/h switch heads the trend and is remembered across the desk
  and History. Net plots persisted net samples against elapsed time with a hairline chord for the average pace.
  Silver/h plots the session average up to each moment (net so far over time so far), so its end always matches the
  desk's and overlay's silver/hour, with a flat hairline at the current average. The first 15 minutes, or half of a
  shorter session, do not set its scale: one early drop would otherwise flatten the rest of the line, so the line runs
  along the edge there while the readout keeps the exact value. The average and the last 30 minutes' rate hold net at
  its latest sample, because samples are stored only when net changes, so a drop after a quiet stretch counts when it
  was recorded. Both views show the last 30 minutes' rate once available and a readout that follows the pointer or
  the arrow keys.
  Spike markers stand above the plot for the spot's rare drops: item icon and a stem to the step it caused. Every drop
  whose single item is worth at least 100M after tax gets a marker. A marker closer than 8% of the session's duration
  to the one before it would overlap it, so it stands one level (8 px) higher and is drawn over it, up to three levels,
  so later drops are on top; drops from the same save are ordered by name, and same-name entries share one marker. The
  plot reserves the room for the highest level whenever it has a marker, so stacking never moves it. These values are
  the `SPIKE_*` constants in `src/domain/trend.ts`. When the pointer is over an icon, or the readout reaches a marker,
  that marker is drawn over its neighbours with its compact value just below the icon, and the readout snaps to the
  drop and names the item and time, shortening a long name so the time stays visible. Other markers show no value. The
  plot's accessible label lists the marked drops with their values.
- **Capture.** Loot capture is a one-line status strip. Setup expands it into a connected stepper, the live preview with
  both crop previews beneath, and a narrow control column (area switch, UI scale, position pad, layout import,
  confirmation, diagnostics). Selecting a source or reopening setup scrolls it into view once. New frames and
  adjustments preserve the scroll position. Needs attention sits inside the strip. Ignore item focuses the name field.
  Escape cancels that edit and returns to Ignore item.
- **Drops.** Drops default to an inventory of item tiles (quantity, value after market tax, name, quantity/hour)
  aggregated by item. A tile flashes briefly when its quantity rises or a new item appears. The Ledger groups
  editable digits between edits. Market rows lead with their recorded after-tax contribution and show gross below.
  Vendor items and expenses have a single signed value. Quantity corrections keep drops added while typing.
  Remove opens an inline confirmation with the quantity and change in net. Keep item has initial focus. Escape
  cancels. A merged drop requires another review before removal.
- **Dialogs.** Add loot or expense switches between a dense loot catalog with a price column and an expense form, and
  previews the entry's value before adding. Reopening focuses loot search or the expense name. Selecting Expense
  again preserves the current draft. Browse all spots is one dense list with variants grouped beside their base
  spot, arrow-key navigation, and the player's recorded silver/hour, session count, and last session per spot in the
  current region. In earnings order, one divider separates unplayed spots from recorded spots, including untimed ones.
- **History.** Filter by region, grind spot and completion date range, including 7/30-day shortcuts. A compact
  summary in Analytics links back to the filters when they scroll out of view. Comparisons start open for up to five spots.
  The comparison summary shows the highest timed rate, including a loss, and its timed session count.
  A deliberate expansion or collapse lasts across tabs and filters for this visit. The session list sits beside a
  read-only receipt. Selecting a different session returns the receipt to the top. Its trend uses the desk's switch and
  moves below the figures when space is tight. Sessions without recorded net samples show no trend.
- **Settings.** A sticky section index sits beside open sections. Each section has a label column and a form column.
  The index marks the current section and moves keyboard focus to each destination. Appearance includes the
  [session overlay](#session-overlay) editor and preview. Capture explains when a font change takes effect.
  Items holds the ignored items and the items added at every grind spot (name and unit price).

## Session overlay

Choose **Pop out session** on the Grind desk. Closing the pop-out hides it while the session continues.
The examples below show the same synthetic session on Wayland with layer-shell, where the monitor button moves
the overlay to the next display and the lower-right grip resizes it.

### Layout defaults

All three layouts start with **Silver / hour**, **Session net** and **Timer & controls** enabled.
Starting widths are in logical pixels. See the [overlay design rules](design-language.md#the-session-overlay)
for resizing and empty states.

**Pace** (360px) is the initial layout. It adds the grind spot, review count, trash per hour and drop icons.
The large gold figure makes it easy to check earnings at a glance.

<img src="../screenshots/overlay.png" width="360" alt="Pace with silver per hour beside the timer, secondary metrics below and six drop icons with lower-right counts">

**Strip** (428px) keeps the three shared readouts in one row. Drops are off. At 320×64 the timer button sits
beside the time label, leaving all three values visible.

<img src="../screenshots/overlay-strip.png" width="428" alt="Strip with silver per hour, net silver and the running timer in one row">

**Drops** (364px) adds the grind spot, review count and a list of items. Each row shows the quantity collected
and the hourly rate for that item. **Trash / hour** is off by default.

<img src="../screenshots/overlay-drops.png" width="364" alt="Drops with earnings and time above six item rows, each with a quantity and hourly rate">

### Customization

In **Settings → Appearance → Session overlay**, select a layout to activate it. Changes appear immediately in the
preview and in an open pop-out. The app remembers the active layout and each layout’s switches, drop view and hidden
items across restarts. **Sample preview** uses example drops when the session is idle with no time or entries.
**Live preview** uses the current session. The preview is read-only.

**Icons per row** appears when **Icons** is selected. Each layout remembers its own choice even while Off or Rows
is selected. Auto uses the layout’s starting width.

| Icons per row | Window width | Space between tiles |
| --- | ---: | ---: |
| 5 | 320px | 13.5px |
| 6 | 344px | 6px |
| 7 | 398px | 6px |
| 8 | 452px | 6px |

The outer edges always measure 13px, including the border. A new grid starts with one row. A manual resize fills
every complete row with slots, including unused positions. Hiding and reopening retains that size for the current
run. Changing layout or display options restores automatic sizing. A full grid scrolls internally. In Rows, the
Item heading shows the filtered item count when the list overflows.

<img src="../screenshots/overlay-settings.png" width="760" alt="Light theme editor with Pace selected, six switches, Off, Icons and Rows choices, and a live preview">

Choose **Icons** or **Rows** to enable **Choose items**. Search narrows the rows without changing the count
selected for the layout. A separate count covers collected drops. Done and Escape return focus to Choose items.
All items start visible. Hiding a name affects that layout across grind spots. Recognition, the Grind desk, earnings and trash per hour still include the hidden items.
The chooser keeps at least one item selected. Use **Off** to hide the entire list. At least one metric or the
drop list must remain visible.

<details>
<summary>Example with two items hidden</summary>

Black Stone and Abyssal Essence are hidden. Four of the six collected items remain visible and session net stays
at 1.45B. The selection count covers all items in the chooser, including those that have yet to drop.

<img src="../screenshots/overlay-items.png" width="760" alt="Visible drops with Black Stone and Abyssal Essence switched off, 26 of 28 items selected and four icons in the preview">

</details>

## Sessions and prices

Users select a grind spot and region, optionally fetch market prices, and track time with the timer or manually entered
hours. Spot selection locks once the session has time or entries. Loot and expenses remain editable until finishing.
Favorites and recent spots are saved in SQLite settings; if they cannot be loaded, the spot browser shows the error with
Retry and keeps them unchanged until they load. Ledger filters only affect the displayed rows.

Market, vendor, and expense values remain distinct. Market requests are explicit, prices are editable, and missing
prices are not guessed. If the selected region has no saved prices, the other region's saved snapshot is identified as
a fallback. Market shows the source, time, coverage, missing items and items that require manual pricing. Manual
entry keeps typed or cleared prices through refresh. Entries retain their recorded prices when market snapshots change.

If the session cannot be read at startup, **Try again** reopens the existing database. Technical details remain
available. A failed save after loading leaves the work visible with **Retry save**. Only a confirmed finish shows
the receipt, region, loot and expense counts, **View history** and **New session**. Inventory and Ledger remain
available for inspection. If the user deletes the displayed receipt in History, the desk and overlay return to a
fresh session at the same spot and region. Deleting another record leaves the desk unchanged.

Net silver/hour uses elapsed session time, excluding pauses. Manual hours override tracked time when supplied.
Rates without elapsed time display an unavailable value. Timer ticks and local filters do not mutate saved snapshots.

## Recognition and capture review

Screenshot import accepts cropped English Marni loot tracker images at 80%, 100%, or 120% BDO UI scale. Processing is
local. Import is available for an empty idle session. An existing draft or result remains accessible if that
changes. Counts and confirmation stay visible while the rows scroll. Ignored rows and missing or invalid quantities
are skipped. Valid low-confidence amounts count toward the import with a warning. Unknown items and missing prices
block confirmation and are named. Correct or ignore these rows before importing. Confirmation requires a positive
duration and at least one included item. Screenshots and draft thumbnails are never persisted.

Live capture is explicit and can run before or while the timer is paused. Navigation and minimization preserve
recognition; previews run only when setup is visible. Recognized events enter the ledger. Unresolved captures support
manual correction, OCR suggestions that require confirmation, and dismissal without changing existing ledger entries.
Fields that need checking are marked beside the crop. A missed batch without a crop opens a separate clean
manual entry form. Adding one item leaves the batch available for further entries or dismissal.
Finishing pauses the timer before draining pending OCR. **Review entries** returns to the queue. Users can also
keep the session open or finish without the excluded entries. The pop-out cannot resume the timer during review.
Review images are discarded on dismissal, session completion or app close. Opted-in learning examples remain in
their separate local database.

See [live loot architecture](../architecture/live-loot.md) for capture profiles, OCR policy, diagnostics, and limits.

## Self-learning

Settings → Self-improvement offers **Learn from my corrections** and **Add matching drops automatically**.
Both start off. With learning enabled, successful manual corrections in Needs attention teach normal-loot item
names and whole quantities separately.
Learning Black Stone ×6 can help recognize Black Stone ×9, but learning a quantity of 16 does not teach every number
containing 6. Rare banners, dismissals, failed insertions, and automatic results do not teach the reader.

Learned suggestions prefill untouched item and quantity fields and tag them Suggested. Users check the capture and
confirm with **Add to session**; prefilling alone never inserts loot. Drafts survive switching between captures, and
later suggestions never replace manual edits. Suggested items must belong to the current session's item dictionary.

**Add matching drops automatically** enables recovery when ordinary OCR leaves a drop unresolved. Each label
shows how many examples remain to reach four. Recovery also requires agreement across at least three frames
and no conflicting item or quantity evidence. Accepted OCR is never overridden and
uncertain captures remain available for manual review. Eligibility checks do not guarantee real-game accuracy.

**Saved examples** lets users inspect confirmed labels, small text images, and recognition details, and delete
individual examples. **Reset self-improvement** clears the library and turns both settings off. Disabling learning
retains saved examples. Examples stay on the user's device in a separate database and survive session deletion; full
capture frames are not saved by learning. A failed example save does not undo the added loot and can be retried or
discarded from the capture strip or Settings. A successful save is announced to screen readers without leaving a message
in the strip.

See [self-improvement architecture](../architecture/quantity-learning.md) for matching rules, storage, and validation limits.

## History and comparisons

History filters completed sessions by recorded region, completion date, and grind spot, with 20 records per page.
Date bounds use local calendar days and include both endpoints. Empty fields show From date and Through date until
focused so an open date range is clear even in webviews that display today as the default. Totals cover every matching session.
Spot comparisons use the selected region/date range independently of the spot filter. Distinct spot IDs remain separate.

Recorded net is revenue quantity × unit price × sale multiplier minus expenses. Duration-weighted net/hour uses only
positive-duration sessions: their net × 3,600,000 ÷ their total elapsed milliseconds. Zero-duration sessions still count
in recorded net and session count. Negative earnings remain valid. Rates sort descending, unavailable rates last, with
spot ID breaking ties. Prices are recorded valuations, not confirmed sales; EU and NA remain separate.

A Sessions / Analytics switch beside the History title swaps the session list and receipt for analytics over the same
filters; the overview and comparisons stay above both. Analytics split net/hour into base (everything except rare
drops, after consumables) and rare drops, so the two add up to the overview's net/hour, and show rare drops' share of
loot value and consumables per hour (loot minus net over the timed sessions, rounded to whole silver, in the expense color with a true minus,
with their share of loot beneath). With one spot and one region selected and at least one looted item that has an
imported market price, a further readout shows net per hour at the region's saved prices. Only matching market loot
is repriced after tax, using the last import in stored order. Vendor items, unmatched prices and expenses retain
their recorded values. The readout gives the date or date range of the matching prices and the change from the
recorded rate. Items per hour shows **Recorded / h** and **Repriced / h** on the same basis. Market prices,
after the item table, lists the spot's market items with at least one import in that region, highest latest price
first: a price line per item on a time axis all rows share (each row scaled to its own prices, its latest import
marked), the latest price, the change since the first import, the number of imports, and when it was last
imported. Rare items are those whose average after-tax unit value across the filtered sessions with tracked time is at
least 100M, the trend's spike threshold. A dot chart plots each timed session's net/hour at its completion time against a hairline at
the pooled average, with the same pointer and arrow-key readout as the trend. The plot labels completion dates
and the observed rate range, collapsing identical endpoints. Recorded net over time adds up the filtered sessions
in completion order, including zero-duration sessions. The line marks the latest point over a 10% wash. The
readout names each session's running total, spot and completion time. Net / hour per session shows the spread
of timed rates for each spot on a shared scale. Each box spans the middle half of the rates, with a tick at the
median and whiskers at the lowest and highest sessions. The same values and session count appear beside the plot.
Quartiles interpolate between the
sorted rates (QUARTILE.INC); spots with the higher median come first, and fewer than five timed sessions get a "Few
sessions" tag. A Total / Base switch in its title leaves rare drops out of each session's rate; the choice survives
reloads and filter changes for the visit. Analytics write negative values with a true minus. Items per hour, Market prices, Rare drops and Rare drop log are disclosures (native `<details>`)
under their headings, open by default; History remembers which are closed across reloads and filter changes while it
stays open. Day by day comes next: a month calendar for each month from the first to the last
session in local time (the last 12 months at most, noted under the legend when earlier months are left out), every day
showing its date and shaded in five steps of gold (with a matching Less–More legend) by tracked time or, with its
Time / Net switch, by net. Fixed steps let each carry a day-number colour that keeps 4.5:1 contrast in both themes.
Sessions store no start once paused, so each is placed from its completion minus its tracked time up to its completion,
earning steadily, and split at local midnight; sessions without tracked time, with typed-in hours (see the database
documentation) or over 24 hours count whole on the day they were completed. The caption names the busiest (or best)
day; the pointer or arrow keys (a day left or right, a week up or down) show a day's tracked time, net and net per
hour, the first arrow press starting at that day. The switch survives reloads like Total / Base. With a spot
selected, Net / hour through a session follows: one bar per
quarter hour into a session (at most 40 px wide, standing on the zero line) for the net per hour earned in that
quarter hour, averaged over the sessions that lasted through it, against a hairline at the average of every measured
quarter hour. Bars backed by fewer than three sessions are faded. The axis labels every hour up to 12 hours and
every other hour beyond that. The pointer or arrow keys show each quarter hour's rate, span and session count.
A rare drop lands in the quarter hour it dropped in, so
single bars can spike. Anything entered before the timer started is the starting point, not part of the first quarter
hour. Sessions whose hours were typed in are left out (see the database documentation). With a spot selected, an item table
shows each item's quantity per hour pooled over all timed sessions (including those without the item), the lowest and
highest per-session rate (0 when some session had none), how many timed sessions it dropped in, its silver per hour,
and its share of loot value. Below it, Rare drops places every rare drop along the spot's tracked time: sessions in
completion order, each drop at its recorded time into its session, or at the session's end when none was recorded
(loot entered before the timer started, or sessions from before migration 7). Per rare item a row shows a tick for each
drop along the tracked time, the drop count (a "Few drops" tag below five), the average gap (tracked time ÷ drops),
the tracked time since the last drop ("≥" when that drop has no time), and the chance of a gap at least that long
at the item's own rate, e^(−since ÷ average gap) ("≤" beside a "≥", since a longer gap is less likely). The rare drop log lists every rare drop, newest first, with its
session's completion time, its time into the session, and the tracked time since the item's previous drop ("≈" when
either drop has no time). When no sessions match, Analytics show History's empty state with Clear filters; when
sessions match but none has tracked time, one line says so. Analytics load only while the
Analytics view is shown (their code loads with the first read rather than at startup), separately from the session page: switching views keeps the page, and a failed read shows its
own error and retry while the overview and comparisons stay.

Reopening returns a finished session to a paused state and cannot replace an active session with progress. It leaves
completed history until finished again, when the new completion timestamp controls date membership. Uploaded or
ambiguous-upload sessions cannot be reopened; their receipt shows a lock note in place of the Reopen button. Permanent
deletion requires confirmation.

## Consumable presets and uploads

Presets store explicit session quantities and prices by region. They never scale silently with duration. Saving a preset
leaves the current session unchanged. The editor retains separate drafts when switching region or preset. Revert
changes restores one saved preset. First application is immediate. When tagged expenses exist, review the change
to net before replacing them. Ordinary expenses and loot stay intact.

Garmoth upload review shows the stored session and lets users draft consumable expenses. Cancel discards the draft;
confirmation saves expenses and uploads. Saved expenses remain if HTTP fails. Successful uploads can add missing
consumables but cannot replace existing ones. A repeat upload requires confirmation and creates another remote session.
Unknown outcomes block retries. The destination character and region, omitted drops and any local expense save
stay beside Upload. Items outside the destination spot's export table stay in local entries and contribute to the
uploaded totals. Apply or cancel a pending preset replacement before uploading.

Settings shows the configured character and provides separate actions to change it, manage Gear Planner IDs and
replace the key. A failed settings read offers Retry settings and withholds key entry until the stored state is known.

The review puts the preset list and drop buffs first and keeps the read-only ledger in a closed disclosure, so a short
preset list and the buffs fit a 1440×900 window without scrolling; the upload options sit in the footer. Drop buffs
follow Garmoth's form: a loot scroll level (None, Lv. 1, Lv. 2), one menu for each other tiered buff, and a grid of the
remaining grind buffs. The review shows the resulting drop amount and drop rate, with capped buffs limited to 300% and
uncapped buffs added on top, and preselects the buffs submitted with the previous upload. Global contribution defaults
off. The Agris option is optional, remains available across failed attempts, and resets when review is reopened. The
detailed persistence and upload contracts live in [architecture](../architecture/README.md#consumable-presets).
