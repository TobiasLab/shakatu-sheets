# Live loot recognition

This is the current capture and recognition reference, not an implementation plan. Product flows are described in
[product behavior](../design/README.md); replay commands are in the [benchmark guide](../development/live-loot-benchmark.md).

## Capture and profiles

Linux uses the user-authorized XDG ScreenCast portal and PipeWire. Windows uses Windows Graphics Capture with the system
picker and GPU-cropped ROI readback. Browser development uses `getDisplayMedia`. Capture samples at up to 16 FPS;
backpressure, frame retention, and OCR queues are bounded. Source-token checks reject stale control commands.

Protocol V4 transports bounded previews and native-resolution normal, rare, or search crops over binary IPC. Each batch
travels as one message holding its frames back to back and is acknowledged once, after consumption. Hiding setup
suppresses repeated previews while recognition continues; a new source or changed dimensions still produces a metadata
preview. Navigation and minimization do not stop recognition.

Native sources send no frames while the screen is static or the game is minimized. After the first frame this is not an
error: the UI reports the source as waiting. On Windows, whose window source pauses only while minimized, the first frame
after a gap of over two seconds restarts recognition so rows still on screen count as already seen. Linux captures the
whole monitor and receives frames only when it changes, so the first frame after a pause may show a new drop and
recognition continues. Linux ends capture when the portal removes the stream (sharing stopped from the desktop or the
monitor disconnected), skips empty or corrupted PipeWire buffers, and closes each capture's own portal connection when
it ends, which ends the screen-share session and its indicator.

Recognition and automatic placement support 1920×1080, 2560×1440, and 3440×1440 at 80% or 100% BDO UI scale. BDO draws
loot at the same native pixel size for a given UI scale, so all three sources share the recognition settings calibrated
at 3440×1440. 1920×1080 is supported but not yet verified on gameplay recordings. Placement is manual by default, with
optional automatic adjustment for each area. For manual placement, center the bottom guide on the lowest item name.
In the 80% Magaia recordings the rows are 40 pixels apart and the guides are 39 pixels apart. Aligning the top
guide instead can put the bottom of the crop three pixels too high, where lettering overlaps the margin check.
Changing scale requires placement confirmation again. BDO UI scale is separate from OS scaling.

| Native capture geometry | 80% | 100% |
| --- | --- | --- |
| Normal crop | 272×180 | 341×226 |
| Rare crop | 340×72 | 425×90 |
| Search area | 800×600 | 800×600 |

Saved placements migrate from the earlier larger capture envelopes; replay accepts historical crops. OCR reads native
pixels, without frame resampling. SQLite retains normalized placement, source dimensions, UI scale, and font preference.
See [Windows capture](../development/windows.md#capture-and-coordinates) for placement and source lifecycle details.

## Tracking and OCR

The active spot's known item names constrain OCR. Rows present when capture begins establish a baseline and are not
counted as arrivals. Event IDs track appearances, including repeated identical drops; text-only deduplication would lose
legitimate loot. Faint glyph movement and confirmed stack displacement provide arrival evidence as older rows fade.
Digit shapes refine ambiguous row assignments but do not independently establish a new drop.

The normal row detector compares bright, neutral pixels at the start of the item name with two lines
above it and two below. Speckled stone can pass that test, even above real drops where the panel check cannot
help. The detector also counts text-like pixels in those margins across the list. If the same density in
the text bands would reach two row thresholds, the coordinator requires evidence of the dark outline around
the letters. A name pixel counts toward the outline when it is at least 100 luminance levels brighter than a
direct horizontal or vertical neighbour. A row needs three eighths of the profile's row threshold in these
pixels, or 74 at 80% UI scale and 115 at 100%. The wider glyph test still measures the row and its margins.

The outline check stays active for five minutes after the last such frame. At Magaia the camera can turn
away from bright stone for several minutes, then return to a pattern that fits a text line and has clear
margins. The hold also keeps the detector from switching criteria as a stack fades. Always requiring the
outline cut off some real rows too early over grass. The check runs at both sampling rates, starts over
with each coordinator and uses no item or spot information.

Before that signal, the detector also counts bright name pixels (luminance at least 180). It takes the larger
of the bright and outlined counts, so a bright but low-contrast name can still qualify. For upper rows the
minimum follows the estimated number of text-like pixels in the margins projected onto the band height,
capped at the normal outline requirement. Clear margins let faint rows keep their place. A lone row starting
an empty list must reach the full minimum in at least one of two consecutive frames if it stays alone.
When both frames are weak, the tracker keeps the list empty and tries again on the next pair. A later
clear frame can confirm the drop. A row that stays weak throughout can still be missed. Existing rows
continue to supply tracking evidence as they fade. At 8 FPS an older row has twice as long to fade before
it confirms a scroll. At that rate the detector skips the upper-row check while the projected noise is
below the full minimum. Without this allowance, one sampling offset loses the drop at batch 9900.

When a single row appears on an empty list and stays alone for a second frame, matching row counts can also mean
two unrelated patches of scenery. The tracker checks the pattern of contrast across the start of the item name.
If that pattern changes by more than the usual 0.1 continuity distance, the row fingerprint must match instead.
A stable name can still confirm a row when scenery interferes with the quantity. A second arrival that grows the list still
confirms the first without this comparison.

A single item can also split in two when the floor moves behind the quantity. If the name stays in place
for three frames and the bottom does not brighten by 10%, the tracker checks the apparent displacement.
A patch above the name that looks unlike the previous row, reaches at least 85% of its brightness and then
falls below 25% one frame later disappears too fast to be that row. The tracker keeps the original drop.

New drops appear at full brightness, and a row stays bright for about one second before it fades. Fading text can
change a row's projection enough to look like a replacement, so a birth that keeps the row count needs a brightened
bottom row or the old bottom row moved up; otherwise a dimming bottom row or a stack about to shrink is treated as a
fade. Conversely, a short detector gap normally keeps a row's identity, but a bottom row that was fading before the gap
and returns brighter is a new identical drop. A refreshed bottom row without a detector gap is not yet counted.

Identical drops scroll the stack without changing any text, so brightness also decides scrolls. When an older row
reappearing above rows that stayed in place matches the text better than a scroll, it is rejected if any of those rows
got brighter, because rows only fade. When the row count stays flat or shrinks, a fading row just above a fresh bottom
row that turns fully bright and stays so means the old bottom row moved up, which is one arrival. Both bottom
slots must contain detected rows after the move. Bright scenery above a lone row can mimic the same change.
A full stack of identical bright rows that scrolls remains invisible.

An older row can lose its outline while still visible. If the stack shrinks without an arrival, the tracker
keeps the newest rows when their text stays in place and each lost row has dimmed by more than 15% or by
at least 26 luminance levels (10% of the full range). A lost row already below 85% of the previous bottom
row's brightness only needs to dim further. This prevents small differences between identical rows from
ending a new drop before enough frames are available for OCR.

When the margins clear, an older row can pass the detector again while still fading. The tracker checks
the slot directly above the previous list, including the contrast it measured while the row was hidden.
One extra row there does not imply a scroll if it was already dim, its name still matches, the lower
names stay in place without brightening and the bottom fingerprint stays within 0.05. A changed bottom
or a brighter upper row can still indicate a real arrival. Displacement and the brightness ledger
can independently establish a scroll.

The number of bright pixels across the list can rise sharply as the camera pans over stone or snow.
When the row count stays the same, that rise alone cannot establish a scroll if two or more rows all match
their own previous positions within a fingerprint distance of 0.05. The same protection applies when both
bottom rows in both frames match the previous bottom row within 0.05, even if a fading row higher up no
longer matches. A change in row count, a shift of the stack, displacement of fading text and arrivals
established by the brightness ledger still count. A full stack can hide a genuine identical arrival if
the change in bright pixel count was the only clue.

Normal OCR selects three stable observations spaced 125 ms apart after the entrance delay. Up to two supplementary
frames are read only for unresolved results. Consensus considers all readings and retains the veto on confidently
conflicting item/quantity pairs. There is no single-frame acceptance. OCR reads the first two frames and stops when
every one of their readings names the same item and quantity; otherwise it reads the third and consensus proceeds as
before. This saves a third of Tesseract passes, and across 8,924 drops in four Korean recordings it changed no result.
Strong Sword uses the same rule. The original comparison covered only the Korean font. A third
frame that confidently reads a different pair can no longer veto two unanimous frames, so a track that switches rows
after its second frame is counted instead of withheld; this never happened in those recordings. The case the veto was
added for (×4 in the first frame, ×6 in the next two) still reaches the third frame because the first two disagree.
Normal and rare jobs share one local Tesseract worker, with at most sixteen outstanding normal jobs and two rare jobs,
including active work. Before each pass the worker rests three times as long as the previous pass took (at most 300 ms),
so a burst of drops runs at quarter speed instead of holding one core at full boost for seconds, which spun up fans. A
lone drop is not delayed, because a rest that elapsed while idle is skipped. Rests wake every 50 ms and end at once
while a rare job is outstanding, the oldest normal job has waited 3 seconds, twelve normal jobs are outstanding, or
capture is finishing. The wait limit keeps results within a few seconds of the drop: without it, a grind with many drops
kept the quarter-speed worker three-quarters busy and results fell tens of seconds behind. A rest slice that oversleeps
by half a second means the WebView throttles timers (a hidden window), and pacing pauses for 30 seconds, doubling up to
5 minutes while it stays throttled, rather than stretching every rest. Finishing a session, Stop capture (for up to 10
seconds) and closing the app (for up to 3 seconds) read queued drops at full speed before capture stops, because pacing
can hold several seconds of them.

## Item lists

Settings → Items holds two user lists, saved together in SQLite. **Items at every grind spot** (name and unit price)
join every spot's drops at full vendor value: they are recognized, offered in the manual add and correction pickers, and
accepted by the session like spot drops. A spot drop wins over a general item of the same normalized name, because two
dictionary names that read alike would tie and neither would be recognized. General items have no icon or Garmoth key,
so the ledger shows a swatch and Garmoth uploads list them as not sent. Entries keep their name and unit price, so
history, exports and the overlay need nothing else.

**Ignored items** leave the recognition dictionary even when the spot drops them, and a drop whose readings name one is
reported as `ignored`: it never reaches the session or Needs attention. Some items never show a readable quantity, so
ignoring cannot rely on the `x N` suffix. Every reading belongs to its closest name among the ignored items, the
dictionary and every grind spot's loot, compared with and without anything that looks like a quantity suffix. A drop is
ignored only when:

- no reading parses as a dictionary item,
- no reading of any frame is within 0.35 normalized edit distance of a real item and at least as close to it as to any
  ignored item, and
- at least two frames have a reading within 0.2 of the same ignored item, and no frame names a different ignored item.

So a real item is swallowed only if every reading of it in every frame read so far looks more like an ignored name than
like any real one. An item in no list whose name differs from an ignored one by a short word (`… Token` and `… Coin`)
can be taken for it; adding that item to the general list protects it. `parseLootItem` also treats ignored names as
known items, so an ignored item is never read as a similar dictionary item. Normal loot decides after the first two
frames when both name the ignored item, so a drop that would otherwise read all five frames reads two. Edited lists
apply to drops whose OCR has not started, without restarting capture. Needs attention offers **Ignore item**, prefilled
with the item text read most often; it adds the name and dismisses every pending capture whose saved readings the same
rule ignores.

Rows that end before spaced evidence exists stay withheld for review. Reading them from adjacent 16 FPS frames recovered
real drops when the whole stack faded quickly, but on Korean gameplay it also counted already-recognized rows twice: the
tracker can give a row a new identity while the stack fades, and that short remainder was then read. Revisit the
fallback only after the tracker stops splitting fading rows.

The `loot_font` setting accepts `korean` (default) or `strong-sword`. Each capture freezes the font at startup, including
later review retries; changes apply to the next capture. Old sample records without font metadata default to Korean.

White-text preprocessing preserves grayscale antialiasing and uses bilinear enlargement. Korean starts with three 2×
line passes. Unresolved or conflicting quantities can trigger three 4× line passes. Unanimous enlarged readings can
resolve a conflict only with a positive safe integer already present in the original readings. If needed, unanimous
localized-digit readings must corroborate a quantity in both original and enlarged lines. Other weak-suffix repairs
corroborate existing line evidence; they do not invent missing quantities. The limit is nine passes per frame.

Strong Sword starts at 4×, retains tinted glyph edges in its OCR crop, and uses font-specific quantity-gap geometry.
When all line quantities are unreadable but retain a textual `x` marker, three unanimous localized-digit passes can
recover a quantity. Existing parsed quantities are not replaced, and temporal consensus still applies. The limit is
six passes per frame. Gold rare text retains its separate preprocessing for both fonts.

Rare recognition uses the gold shell and entrance border, waits for readable text, and suppresses startup baselines.
Its calibration is provisional. The rare crop must fit the longest name, so each gold pass ends at the first blank gap
as wide as the text line is tall; otherwise bright scenery after the quantity reads as junk that fails the quantity
parser. Unresolved banners read up to two supplementary frames, as normal loot does. Detection needs the banner within
about 3 px vertically of the calibrated position, and larger offsets either clip the text or miss the banner, so the
placement preview matters more than for the loot stack.

Normal and rare recognized events enter the ledger; failed insertion retries after one, two, and four seconds, then
remains manually retryable while retained in the bounded feed. Review OCR suggests a correction that must be confirmed.
Dismissal cancels insertion retries without deleting ledger loot. Finishing drains OCR and stops capture before
resolving the user's choice about remaining captures.

Opt-in [self-improvement](quantity-learning.md) can suggest learned item names and quantities after normal OCR fails.
Separately enabled automatic recovery requires multi-frame agreement, eligible learned matches, and no conflicting
OCR evidence. Accepted OCR is never overridden, and automatic recoveries never train the reader.

## Brightness ledger

Normal loot at 16 FPS has a second arrival count, the brightness ledger, that reads no text. A new row appears
fully opaque at the bottom and pushes every row up a slot, and rows fade in the order they arrived. Between two frames
the ledger tries each number of arrivals against every row: a fully shown row stays so or starts to fade, a fading row
fades on or out of sight at a plausible rate, detected rows that start fading in the same frame read alike, because
only rows that arrived together do that, and the new rows are fully shown rows that the row detector found.

Row opacity compares each column's brightest unsaturated pixel with that column's own background, so how bright the
scenery behind a row is does not change its reading. Scenery with contrast of its own can still raise a slot, and a
slot whose background is nearly as bright as the text cannot be measured. No lifetime is assumed: rows usually last 16
frames at 16 FPS, but about 20 in busy bursts.

Scenery can also read like text. Over dark scenery an empty slot reads under 0.4, but the pale, speckled stone floors
of Magaia read anything up to a fully shown row, in any slot. The row detector wants a slot's text to stand out from
the lines above and below it, which a row on its panel does and scenery mostly does not. So the ledger takes a slot
for a row only where the row detector finds one. The detector finds a row for as long as it is fully shown: in 238,000 recorded
frames it never missed one. It often loses a row as the row starts to fade, and may find it again later. So a slot
without a detected row that reads fully shown is scenery, a row that was fully shown a frame earlier may be on its
first fading frame there, and a fading row that the detector finds again is not a new one.

The ledger learns what fully shown text reads from the capture. The game draws loot text in one white, but thin strokes
do not reach it, so the reading depends on font and UI scale: 228 for the Korean font at 80% and 238 for Strong Sword
at 100% in the recordings. A row is fully shown for most of its time on screen, so the commonest reading of the newest
row over the latest minute of rows is that value; about nine in ten row frames read exactly it. The ledger measures
nothing until 32 frames agree, about two seconds of visible rows, and starts over when the value changes.

The ledger only acts on what a frame proves, because a frame it misreads must not cost a drop. A number of arrivals is
contradicted when a row did what no row does: a fully shown row vanished, a fading row brightened or faded too fast, or
a row that both the ledger and the row detector see came from nowhere. It is unexplained when something is left that
could be scenery or a row the ledger misreads. A frame proves something only when some number of arrivals explains it
completely: at most the largest such number arrived, and at least the smallest number that is not contradicted. An
arrival shows somewhere unless the list is full, as a reading that rises or a row the detector newly finds, so a slot
where neither happened holds nothing that arrived, however it is read. A full list can hide an arrival behind rows that
read alike, so there a row that should be fading and holds its reading leaves the frame unexplained.

Five more rules keep scenery from passing for proof:

- A reading that rose proves nothing where a slot above reads more. Rows fade in the order they arrived, so a row
  reads no more than the row below it, give or take the 0.1 by which rows that fade alike differ. The higher reading is
  scenery, and scenery that bright may be all the lower slot reads.
- What the detector finds on an empty list is no arriving row when the ledger reads no row there, below 0.5. In the
  recordings all 8 such detections were carved or speckled scenery or the last trace of a faded row. A detection that
  reads between that and fully shown proves nothing by itself, because it may be a row the ledger misreads; the 10 in
  the recordings were scenery or another window's text. Every row that did arrive on an empty list read as fully shown.
- A row that may be in a slot that cannot be measured leaves the frame unproven, and so does a row the detector finds
  in a slot that could not be measured a frame earlier.
- What a frame proves is kept only if the next frame can be explained too, and only as far as the rows that arrived
  are still fully shown then. Scenery that was taken for a row rarely behaves like one for two frames. A capture's last
  frame has no next frame and is taken as it is.
- What a frame proves is dropped when the detector finds a row a frame later in a slot that already read fully shown
  without one. The frame was then judged with that slot taken for scenery.

A further check resolves one ambiguity between zero and one arrival. If the detector now finds as many rows as
were fully shown one frame earlier, an arrival would push the oldest fully shown row just above the detected list.
When that slot is in the frame, the row could have just started fading there. If the following frame proves no
further arrival, the row would still be there with opacity at least 0.25 (minimum initial fade 0.60 minus maximum
step 0.35). A lower reading rules out the proposed arrival. The check skips gaps in measurement and full lists.
It assumes consecutive observations of the fade, so a capture stall spanning several fade steps can violate it.

The learned value can still be wrong: something brighter than the text that repeats, such as saturated white, could
outnumber the text for a while. Fully shown rows then read as fading rows that never fade, and an arrival among them
can pass for no arrival. So a frame proves something only while the ledger demonstrably reads rows. It must have read
a fully shown row in two frames running with the current value, and since then no bottom row below fully shown may
have held its reading for four frames, the ones in which it still read as fully shown included: a fading row falls
every frame, so a row that holds below fully shown is fully shown, and the ledger misreads it. Until two frames with a
fully shown row follow, the ledger goes quiet instead of removing drops. Replayed with the value forced 5% to 25% too high, a Korean recording and the Magaia recording give exactly the
tracker's own results: no drop is lost, only the corrections. Forced 3% too high or 5% too low, the Korean recording
gives the same results as with the learned value. With the fixed value this replaced, the same recording replayed 5%
darker kept 1 of 961 drops, because every count was corrected to none. With every reading of the six recordings scaled
down by 5% to 40%, as a value that much too high would read them, no frame allows fewer arrivals than the unscaled
readings prove.

The tracker's count of new rows in a frame stays within what the ledger proves. Where brightness proves more arrivals
than the tracker counted, the extra bottom rows become new drops, such as identical drops that scrolled the list. Where
it proves fewer, the tracker counts only that many, so a fading row is not counted again or captured as a fragment. The
tracker settles each frame one frame later, after the ledger has seen it, so this adds no delay. Otherwise the
tracker's count stands: where several numbers of arrivals explain a frame, such as while every slot holds a fully shown
row, where none does, in frames it cannot measure, and until it has learned the text luminance and read fully shown
rows with it. In the first frame after ones it could not measure, the ledger only makes sure that at least the
arrivals it saw across them are counted.

Builds that can record ROI samples also log where the counts still differ. A difference that lasts 12 frames becomes a
`missed-drop` (brightness shows an arrival the tracker did not count) or a `phantom-drop` (the tracker counted a drop
without one), dated by the frame it appeared in. A difference in the last second before capture ends is not reported.

On four Korean recordings at 3440×1440 and 80% UI scale (3.3 hours, 8,922 counted drops) the ledger found 27
drops the tracker missed, mostly identical drops that scrolled the list, and 24 rows the tracker counted without an
arrival, which the app showed as "Capture too brief" or silently counted twice. All were confirmed in the frames, and
it found nothing else. With corrections, all 27 are counted with the right item and quantity and all 24 are gone. A
real drop that was first captured as a fragment and then counted again is now read once, at its arrival. 16 of the 28
entries left to check are gone, and three drops the tracker had misread next to these are read correctly.
On the hour with a known in-game total, 0.2.1 recognized 20,096 Branch of Abundance and left one ×10 drop
for review. Keeping the newest row when older text fades now brings the recognized total to 20,106,
matching the reported in-game count without a manual correction.

On the six-minute Strong Sword recording at 2560×1440 and 100% UI scale the ledger removed two "Capture too
brief" fragments, leaving 137 normal results in 0.2.1. Two further flashes over snow shifted stationary rows.
At batches 14264 and 14265, Shining Starlit Jade Powder ×24 and ×7 now read correctly. The extra ×7 readings
at 14268 and 16524 are gone. This leaves 135 normal results, 128 recognized and seven for review. All other
items, quantities and selected frames are unchanged. The ledger's recovery of missed Strong Sword drops and
its behavior at 80% remain unverified.

### Magaia replay

The 45-minute Korean recording at Magaia (3440×1440, 80% UI scale) has 42,916 paired frames. Release 0.2.1
produced 2,109 normal results, including 11 "Capture too brief" entries. The initial scenery fixes brought this
to 2,098 results and two such entries. Both remaining entries came from real rows affected by a moving background.
The review image used the last available observation, by which time the text could be almost gone.

Checking the individual arrivals against the frames revealed another problem. Seven times, the number of bright
pixels rose as the camera moved but the bottom two rows still showed the same helmets. The tracker counted a copy
and OCR correctly read the item on screen. These duplicates never appeared in the correction menu.

With the repeated-row and fade checks, the replay gives 2,089 normal results. It recognizes 2,041, ignores 47
and leaves one conflicting quantity at batch 18587 for review. There are no "Capture too brief" entries.
The outline check preserves every arrival and selected frame in this recording. Internal event IDs change
when fewer background rows enter the tracker, and the two seven-helmet drops at 21439 and 21441 finish
in the opposite order. Both are counted once.

The four other Korean recordings have one change to what is counted compared with 0.2.1. Over grass,
five Branch of Abundance ×10 rows arrive at batches 12967, 12968, 12973, 12980 and 12981. As the older
rows fade, keeping the newest track lets OCR read the fifth drop, formerly marked "Capture too brief".
In a different recording the ×4 and ×6 drops at 40924 and 40925 finish in arrival order. The other
items, quantities, review decisions and selected frames agree with 0.2.1. Internal event numbers can
change as the tracker discards scenery. All rare results are unchanged.

The frames show the following changes from the initial scenery fixes.

- Batches 18574, 18853, 19921, 21445 and 22569 each added seven extra helmets. Batches 43489 and 50371 each
  added four. Removing those copies reduces recognized helmets from 12,192 to 12,149. At 18574 the two rows
  arrived at 18562 and 18564 and faded in order. Both are still counted.
- At 18602 an ornament behind the fading top row created a fragment. The original three arrivals remain.
- At 21401 a row was split when the floor moved at 21407. It is now counted once at 21401 for seven helmets.
  At 21441 two OCR frames now agree without a third. The item and quantity stay the same.

An alignment experiment shifted the profile vertically by up to two pixels over the first 4,200 frames. With the
scan two pixels higher, batches 19719 and 19720 showed only floor but passed as one new row. Their name contrast
distance was 0.115 and their fingerprint distance was 0.302. The continuity check rejects this pair. Across the
five alignments the tracker produced no "Capture too brief" entries, down from two or three per alignment.
At the two-pixel offsets one or two duplicate arrivals still passed. This experiment used detection and frame
selection only. It does not measure live performance or establish the player's inventory total.

### Second Magaia replay

The 31-minute recording at the same settings has 29,734 paired frames at 16 FPS with no dropped batches.
The live log contains 13 normal "Capture too brief" entries. Replaying from the start of the recording
at `5a7484b` produced one additional brief entry at 8311 alongside a correctly counted helmet. The frame
shows one row. All other normal arrivals, selected frames, items and quantities agreed with the log.

With the outline and tracking changes, full OCR recognizes 1,532 normal drops, ignores 25 and leaves none
for review. The rare result is unchanged. Frame review of the differences found the following.

- At 21890, 37443 and 37450 the entire list was empty. At 27732 the existing stack was fading.
- Six brief entries at 9900, 11104, 15295, 15391, 21533 and 32641 were real drops. Five further drops
  at 9903, 13185, 22221, 27222 and 36167 were missing entirely. Each added four helmets.
- At 11130, 23889 and 32654 a brief entry and a later reading belonged to one drop. Each now counts once
  on arrival. Another drop starts at 8081, one frame after the floor first triggered the old detector.
- The rows at 18783, 21849, 28644 and 30324 were already counted. Removing those duplicates and adding
  the eleven recovered drops changes the helmet total from 7,080 to 7,108. The reading at 21845 now
  needs two frames instead of three and still gives four helmets.
- The shard at 13774 stays in the list when four helmets arrive at 13777. A flash at 13783 previously
  shifted the tracks, counting the same JIN Origin Shard twice. The replay now counts the shard once
  and retains the four helmets. The recording contains five recognized shards instead of six. The
  helmet total stays at 7,108.
- The two four-helmet drops at 24396 and 24398 now finish in arrival order. Both keep their OCR frames.

The reviewed intervals in `scripts/fixtures/loot-roi-cases.json` cover both empty scenery and real drops
over moving scenery. Running the cases independently with `--cold-cases` also checks the start of capture.
Without prior history, the merged ledger fix still produced empty-list alerts at 21890, 37443 and 37450,
split the seven helmets at 21401 in the first recording and lost helmet readings during fades.

The 20 independent intervals cover 46 labeled drops across Magaia, Strong Sword and Aphrodon Temple.
At 16 FPS all 46 match with no extras. The fade check keeps the ×4 helmet drop at 21999 instead of
producing a brief entry there and counting a replacement at 22004. At 8 FPS, offset 1 no longer adds
a brief entry at 19203 or an extra ×4 at 35445. Offset 0 no longer reports the empty stairs at 21890.
The two offsets still miss four and two labeled arrivals respectively, including 35436 at offset 0.
These targeted checks do not establish overall accuracy or inventory totals.

### Row panels

The row detector and the readings both look for text, and speckled stone can pass for text with either. The game draws
a translucent panel behind every row. It is as tall as the row spacing, grey for most items and orange for some,
such as Black Stone. Under the grey panel a pixel is `0.40 × scenery + 63` in luminance in
every recording, Korean at 80% and Strong Sword at 100% alike, so the scenery keeps 40% of its contrast and moves
toward the panel's colour. The panels of rows above one another touch. The top of the list therefore ends in a
horizontal edge that the scenery does not continue across, and nothing else in the list does.

`lootPanelRows` looks for that edge. Across a line it compares a strip of three pixel rows above with one below,
three rows away from the line on each side, over the part of the panel left of where it thins out. The scenery
continues across the line when no colour channel's mean changes by more than 15 and the lower strip keeps at least
0.7 of the upper strip's texture, the mean luminance step between horizontal neighbours. It names no panel colour and
no brightness, so a game setting that changes either does not change the test. Scenery too even to show whether a
panel flattened it is not judged. Because the capture region is placed by hand, the edge is also looked for four
pixel rows above and below where the profile puts it, all scaled with the UI.

The ledger applies this only to rows the detector finds on a list that was empty a frame earlier: the detector found
no row in it, or none that had a panel. Only then are the new rows the top of the list; in a list with older rows,
panels touch and fading rows have fainter panels of their own. No more rows can have arrived than lie under the
highest panel edge, and none where the scenery continues across every line. The line above the detected rows counts
as well, because the detector often loses a row as it starts to fade and such a row can still be above the new ones.
Where that line is outside the frame, above four rows and above a full list, every detected row is allowed. What the
panels refuse stands only if the next frame, judged the same way, allows no more rows, so that one frame in which
something hides a panel edge does not cost a drop; a capture's last frame is taken as it is. This needs no text
luminance, so it also holds before one is learned, where the floor is as bright as the text and while the readings
prove nothing. Where the readings prove an arrival that the panels refuse, the panels decide what the tracker counts,
because floor as bright as text is what fools the readings, and the difference is logged as a `missed-drop`. No frame
of the six recordings has that conflict.

Of the 2,272 drops that arrive on an empty list in the six recordings, the rule refuses none. That holds with the
strips two to four rows from the line, a colour limit of 10 to 20 and a texture limit of 0.7 to 0.75: every drop that
kept 0.6 or more of the texture changed colour by 32 or more, and every drop that changed colour by 20 or less kept
0.47 or less. It also holds with the edge looked for up to six pixel rows from where it is, and with every frame
darkened to 60%, its contrast halved, or its gamma changed to 0.6 or 1.6, as a display or game setting might. A Korean
hour replayed with the picture moved 2 to 10 pixel rows up or down gives the same results with the rule as without:
the row detector stops finding rows before the rule stops finding their panels. Once the detector found three rows
where one drop had arrived under pebbles, and the rule allows the one.

The original panel evaluation found 26 false detections on an empty list. The rule refused 14. The other 12
were a real row seen too briefly, the top edge of another window twice, eight changes in scenery across a line
such as the edge of a shadow, and one refusal taken back by the next frame. With the readings working, the
panel check alone changed no result in the six recordings. With text luminance forced 12% too high to silence
the readings, it removed both "Capture too brief" entries caused by plain floor at Magaia and the two rows found
in pebbles above a drop in a Korean recording.

A frame whose rows the rule refuses altogether is also kept out of the text luminance the ledger learns, so that
standing on a floor that passes for a row does not teach it the floor's brightness.

These stay open:

- A drop that arrives on an empty list is refused when the scenery continues, in its first two frames, across every
  line the rule looks at. That takes a row without a visible panel edge: two or more rows above it that the detector
  lost while their panels are still more than about 0.7 opaque, or rows arriving together of which the detector
  misses the top two or more. Neither is in the recordings. A row seen in a single frame has no second frame to take
  a refusal back.
- Scenery that changes across a line by itself, such as the edge of a shadow, passes for a panel edge, and so does
  the edge of another window. Four rows of scenery are never refused in the cropped frames.
- Scenery that the detector takes for rows above real ones, in a list that already has rows, is left to the readings.
- Only grey and orange panels are in the recordings.

Two reviews tried the rules on cases the recordings do not contain. These stay open, each needing a coincidence that
no recording shows:

- A new row that reads clearly dimmer than the row before it, arriving in a frame where the detector loses the row it
  pushes up, passes for the old row starting to fade, and the drop is not counted.
- A slot without a detected row that reads fully shown is taken for scenery. A row that starts to fade in the very
  frame another arrives, is lost by the detector and reads fully shown because of scenery behind it rules that arrival
  out. So would a fully shown row the detector missed for two frames running; it never missed one for a single frame.
- A real row that read below 0.5 on an empty list would be dropped as scenery.
- Scenery that raises a fading row's reading by 0.03 or more, with nothing brighter above it, reads as an arrival when
  the rows below fit one. A fading row whose reading scenery raised can also seem to fall too fast a frame later, which
  rules out an arrival in that frame.
- A drop the tracker dates in a frame that could not be measured is counted again in the next frame, where the ledger
  demands the arrivals it saw across the gap. One frame in the recordings could not be measured.

Closing the first two was tried, by treating a reading that rose in a slot without a detected row as a possible row
and by no longer trusting the detector over a fully shown reading. That gives up two to four of the 19 confirmed
Magaia corrections, so the rules stay as they are.

## Diagnostics and pixel lifetime

Pixels remain transient unless the user enables self-improvement or debug ROI collection. Learning saves only small
text crops from successful manual corrections, with confirmed labels and bounded audit metadata, in its separate local
database. Full frames are never saved by learning. Debug Linux and Windows builds can save paired normal/rare PNGs under
ignored `dev-samples/live-loot/`. The switch is under Settings → Capture → Developer and is saved in the SQLite
`settings` table, so it stays on across restarts. Once enabled, collection records while the session timer runs, so a
run covers the same stretch as the tracked loot; each pause ends the run and resuming starts a new one. While capture
runs, a strip in the capture card shows the recording state, elapsed time, size, and dropped pairs, and copies the run
folder path. There is no time limit, and a
run takes roughly 10 GB per hour at 3440×1440. A source/selection change or capture end also ends the run; a new one
starts once capture and both confirmed areas are applied again while the timer runs. A run that ends for another reason,
such as a write failure, is not restarted until the timer is paused and resumed. A bounded encoder reports dropped pairs without
blocking capture.
Release builds do not expose this collector. Capture never reads game memory, hooks the game, or uploads frames.

Each run has a `manifest.json` and version-2 `ocr-issues.jsonl` records for recognized, ignored, withheld, failed, and
dropped results; an ignored record names the ignored item and has no quantity. Records include final readings,
selected frame/row/crop metadata, font, and raw OCR passes. A recognized result is not proof of ledger insertion.
Native `batchId` maps to the PNG filename; recognition `frame` is a separate index. Null file references can mean pending or dropped image writes. Metadata is bounded, diagnostic writes have at most
32 frontend requests outstanding, and logs are capped at 64 MiB per run.

[Brightness ledger](#brightness-ledger) disagreements are logged as `audit` records with reason `missed-drop` or
`phantom-drop`, the frame where the difference appeared, and the number of rows in `count`. They are leads to check in
the frames, not results. Other records cannot reveal arrivals never detected.

## Validation limits

Reviewed recordings provide regression coverage, not complete session recall or inventory truth. Rapid replacements
can be missed between samples; an unchanged full stack cannot prove how many identical arrivals occurred. Confident
OCR mistakes remain possible despite consensus. Keep independent held-out recordings separate from development cases.

Evidence includes 3440×1440 normal loot at both scales, 45 minutes of it over the pale stone floors of Magaia, Strong
Sword recordings at 80%, and six minutes of Strong Sword normal loot at 2560×1440 and 100%. Native 1920×1080 gameplay,
longer 2560×1440 and 100% Strong Sword sessions, 100% rare-banner calibration, and native Windows gameplay need further
validation.
Synthetic geometry tests, cross-compilation, and offline replay do not establish live throughput or gameplay impact.
Use the [performance protocol](../development/performance.md) for those measurements.
