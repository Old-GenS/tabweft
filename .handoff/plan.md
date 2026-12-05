## Goal

Tabweft (TypeScript, Vite, no runtime dependency besides Toneweft) shows a playing Guitar Pro score
as SVG tablature (`src/ui/tabLayout.ts` lays it out, pure; `src/ui/tab.ts` draws it). Fix three
things in the tab view:

1. **Bend visuals.** Today a bend is only a text label (`full`, `pre full`, `full rel`) at
   `top - 9`, where it collides with the bar number (`6full`) and is not attached to its note.
   Draw bends the way printed tab does: a curved arrow from the fret number rising above the
   staff, a dashed line while the bend is held, a curved arrow back down for a release, a straight
   vertical arrow for a pre-bend, and the amount (`¼`, `½`, `full`, `1½`, `2`, ...) written above
   each arrow tip, in its own band where nothing else is drawn.
2. **No overlapping notes.** Beats are placed linearly in time, so short notes after long ones
   bunch up and their fret numbers overlap; the first note of a bar can also sit on the repeat-start
   dots. Space beats by duration with a minimum gap that accounts for the widest fret text at each
   position, so no two fret glyphs (or a glyph and a repeat sign) ever overlap at any width.
3. **Rhythm on tab.** Under the strings, show each beat's rhythm as Guitar Pro does: stems (short
   for half notes, none for whole notes), beams for eighths and shorter grouped by beat, flags on
   unbeamed short notes, augmentation dots, rests, and tuplet brackets with their number.

Read `AGENTS.md`, `README.md`, `docs/gpif.md`, `docs/gp5.md`, `src/gp/model.ts`, `src/gp/gpif.ts`
(`readBeat`, `NOTE_VALUES`), `src/gp/gp5.ts` (`readBeat`, `DURATION_TICKS`, `TUPLET_DEN`),
`src/ui/tabLayout.ts`, `src/ui/tab.ts`, `src/ui/style.css` (the `.tab-*` rules), `src/main.ts`
(how the tab is laid out and re-laid out on resize), `tools/make-demo.ts`, `tools/check-browser.mjs`
and `tests/tab.test.ts`, `tests/importer.test.ts`. AGENTS.md's rules apply.

## Files to touch

- `src/gp/model.ts`: `GpBeat.rhythm`
- `src/gp/gpif.ts`, `src/gp/gp5.ts`: fill it (GP6 goes through `gpif.ts`)
- `src/ui/tabLayout.ts`: spacing, bend shapes, rhythm layout, vertical bands
- `src/ui/tab.ts`: draw bends and rhythm
- `src/ui/style.css`: classes for the new marks
- `tests/tab.test.ts`, `tests/importer.test.ts`: new and updated cases
- `docs/gpif.md`, `docs/gp5.md`: one line each on the rhythm fields read; `README.md` if it
  describes the tab view

## Steps

1. Run `npm ci`.
2. Model: add to `GpBeat`

   ```ts
   /** The written rhythm: note value (1 whole, 2 half, 4 quarter ... 128), dots, and tuplet. */
   rhythm: { value: number; dots: number; tuplet: { num: number; den: number } | null };
   ```

   `gpif.ts`: value from `NoteValue` (Whole 1, Half 2, Quarter 4, Eighth 8, 16th 16, 32nd 32, 64th
   64, 128th 128, 256th 256; unknown -> 4), `dots` from `AugmentationDot count`, `tuplet` from
   `PrimaryTuplet num/den` (null when absent or 1:1). `gp5.ts`: value from the duration byte (-2 ->
   1, -1 -> 2, 0 -> 4, 1 -> 8, 2 -> 16, 3 -> 32, 4 -> 64), dots 1 when flag 0x01, tuplet
   `{ num: n, den: TUPLET_DEN[n] }` when flag 0x20 and the table has `n`. Grace beats get the
   rhythm they are read with (or `{ value: 8, dots: 0, tuplet: null }` if they have none). `ticks`
   is unchanged. Any other place that builds a `GpBeat` (tests, fixtures) gets a rhythm.
3. Vertical bands (`tabLayout.ts`), measured from the row's `top` (highest string) and `bottom`
   (lowest string); raise `TAB_LABEL_ROOM` and `TAB_BOTTOM_ROOM` so all of it fits inside the row:
   - section label: `top - 46`
   - bend amount labels: `top - 30` (text baseline); bend arrow tips: `top - 24`
   - bar number, time signature, alternate ending, `×N`: `top - 9` (as now)
   - strings, fret numbers
   - rhythm: stems from `bottom + 9` down to `bottom + 31` (half notes to `bottom + 20`), beams at
     the stem ends, rests centred on `bottom + 20`, tuplet bracket and number at `bottom + 40`
   - `PM` labels: `bottom + 54` (moved down from `bottom + 18`)
4. Spacing (`tabLayout.ts`): replace the linear `tick -> x` placement inside a bar.
   - Positions are the distinct start ticks of non-grace beats over all voices (as now). Each
     position gets a slot whose natural width is
     `max(widestGlyph + 8, 18 + 10 * log2(max(1, gap / 120)))`, where `gap` is the ticks to the next
     position (or to the bar end), and `widestGlyph` is the widest fret text drawn there, measured
     with the same width rule `tab.ts` uses for the glyph box (`text.length * 8.6 + 4`, small glyphs
     `* 6.8`, at least 10). A position with grace notes before it adds 12 to the slot before it.
   - The bar's natural width is the slot widths plus `TAB_BAR_PADDING` on each side, plus 10 extra
     on the left after a repeat start and on the right before a repeat end, and at least
     `TAB_MIN_BAR_WIDTH`. When a row is stretched, every slot and padding scales by the same factor.
     A bar wider than the whole content width sits alone in its row at natural width or scaled down
     no further than to the content width (overlap is then allowed only in that case).
   - A note's x is the start of its slot plus half the glyph room (so glyphs are centred in their
     slot's leading part); grace notes sit 9 px left of their main note, as now. `TabBar.beats`
     keeps `{ tick, x }` for every position, so `cursorAt` (which interpolates by tick between
     beats) keeps working; keep its behaviour.
5. Bends (`tabLayout.ts` pure data, `tab.ts` drawing). For each note with a bend, build a shape
   from its points (pos 0..1 through the note, semis):
   - Horizontal extent: from the glyph's right edge + 2 to that x plus
     `clamp(distance to the next position in the same voice (or the bar end) - 8, 14, 60)`;
     pos maps linearly into it.
   - Vertical: semis 0 is at the glyph's top (`y - 8`); the bend's peak |semis| is at the arrow
     tip line `top - 24`; values in between are linear.
   - Segments between consecutive points: rising -> a quadratic curve (control point at the
     segment's end x, start y) ending in an up arrowhead; flat at a non-zero value -> a dashed
     horizontal line; falling -> a quadratic curve ending in a down arrowhead; flat at 0 -> nothing.
     Merge consecutive rising (or falling) segments into one curve with one arrowhead (so GP7's
     middle point does not add a second arrow).
   - Pre-bend (first value not 0): a straight vertical arrow from the glyph top to the value's y at
     the note's x, then the rest of the curve from there.
   - Labels (`kind: 'bend'`, anchor middle, `y: top - 30`): at the tip of every rising curve and
     the pre-bend arrow, the value reached as text: 0.5 semis -> `¼`, 1 -> `½`, 2 -> `full`, 3 ->
     `1½`, 4 -> `2`, otherwise the whole tones with `½`/`¼` fractions (e.g. 5 -> `2½`, 1.5 -> `¾`).
     A release that ends above 0 gets a label with the value it ends at; one that ends at 0 gets
     none. When two bent notes of one beat would put the same text at the same x, keep one.
   - `tab.ts` draws the bend shapes before the fret glyphs (so a glyph's background rect hides the
     line where it passes behind another number) and the labels with the other labels.
   - Remove the old `pre`/`rel` text labels.
6. Rhythm (`tabLayout.ts` pure data, `tab.ts` drawing), from the first voice of the bar that has
   any beat (other voices get no rhythm marks; document this in a comment). For each non-grace beat
   at its note x (or, for a rest, its position's x):
   - Notes: value 1 -> no stem; value 2 -> short stem; 4 and shorter -> full stem. Dots: a small
     circle per dot 5 px right of the stem end (4 px further for the second).
   - Beams: consecutive non-rest beats of value 8 or shorter beam together while they stay inside
     one beat group: groups of 1440 ticks from the bar start in compound meters (`den` 8 and `num` a
     multiple of 3 above 3), 960 ticks otherwise; a tuplet group (below) also stays in one beam
     group. The primary beam joins the stem ends; each extra beam (16th: 2, 32nd: 3, 64th: 4,
     128th: 5) sits 5 px closer to the strings, spanning neighbours that also have it, and a beat
     that has more beams than both neighbours gets a 7 px stub towards its beam group's centre.
   - A short note with no beam partner gets flags: one short diagonal per beam level at the stem
     end.
   - Rests: one glyph per rest beat by value, drawn as simple SVG paths or rects (whole: a block
     hanging under a short line, half: a block sitting on it, quarter: a zigzag, eighth and shorter:
     a slanted stem with one dot-flag per beam level), plus dots as for notes. Rests break beams.
   - Tuplets: consecutive beats with the same `{num, den}` form a group until the sum of their
     `ticks` reaches `den` times the plain (untupleted, undotted) ticks of the group's first beat's
     value; draw the number `num` centred under the group at `bottom + 40`, with a bracket (a line
     with 3 px end ticks) when the group's beats are not all beamed together.
   - Layout data shape is up to you, but it must be plain data on `TabBar` (e.g. `rhythm: { stems,
     beams, flags, dots, rests, tuplets }`) so tests can check it in Node.
7. `style.css`: classes for bend curves, dashed holds, arrowheads, stems, beams (filled), flags,
   dots, rests and tuplet marks, using the existing `--text` / `--muted` colours so light and dark
   themes both work. Stems and beams in `--text`, tuplet number and bend labels in `--muted` or
   `--text` as reads best.
8. Tests:
   - `tests/importer.test.ts`: the demo's beats carry rhythms (a triplet beat has `tuplet: { num: 3,
     den: 2 }`, a quarter has value 4); the GP7, GP5 and GPX demo files give the same rhythms.
   - `tests/tab.test.ts` (update the bend label expectations: bar 6 now gives labels `full` and
     `full` and bend shapes with a rising curve, a fall with a down arrow): on the demo at widths
     700 and 320, and on a hand-built dense score (a bar with a whole-note-length rest-free beat
     followed in the next bar by 32nd notes with two-digit frets such as `12h`, a chord with `(10)`
     and grace notes), no two glyph boxes in the same bar overlap horizontally when they are on the
     same string or less than 15 px apart vertically; the first glyph after a repeat start is right
     of the repeat dots; every row stays inside the width; bend labels never share a y with bar
     numbers; rhythm: a bar of four quarters has four full stems and no beams, a bar of eighths in
     4/4 has beams in pairs (or fours if you group per half — keep to the 960 rule), a triplet
     group has one tuplet mark `3`, a rest beat produces a rest and breaks the beam, 6/8 eighths
     beam in threes.
9. Docs as listed. Run the Acceptance commands and write the report.

## Acceptance

- `npm test` exits 0.
- `npm run typecheck` exits 0.
- `npm run build` exits 0.
- `npm run check:gp -- public/demo.gp` exits 0; same for `public/demo.gp5` and `public/demo.gpx`.
- With alphaTab's test files cloned outside the repo
  (`git clone --depth 1 --filter=blob:none --sparse https://github.com/CoderLine/alphaTab.git
  /tmp/alphatab && cd /tmp/alphatab && git sparse-checkout set packages/alphatab/test-data/guitarpro3
  packages/alphatab/test-data/guitarpro4 packages/alphatab/test-data/guitarpro5
  packages/alphatab/test-data/guitarpro6 packages/alphatab/test-data/guitarpro7`):
  `npm run check:gp -- <dir>` exits 0 for each of the five directories.
- `SHOTS=/tmp/shots npm run check:browser` prints `browser check passed` and writes
  `/tmp/shots/desktop.png` and `/tmp/shots/phone.png`.
- `git status --porcelain` shows no third-party Guitar Pro file and nothing from `/tmp`.

## Parallel work

None — do it sequentially.

## Constraints

- Do not commit, push, or switch branches.
- A step may touch a file outside **Files to touch** when it has to, but list every such file in
  the report under "outside the plan", one line each saying why.
- No new dependencies. Do not change anything under `node_modules/`.
- `src/gp/`, `src/convert/` and `src/ui/tabLayout.ts` stay free of the DOM and audio.
- The converter's output must not change: `npm run check:gp -- public/demo.gp --write
  /tmp/song-before` before your changes and `--write /tmp/song-after` after must give identical
  song files (compare them with `cmp`; report the result). The demo files are not regenerated.
- Code style: TypeScript that Node runs with type stripping (no parameter properties, no enums,
  no namespaces), `.ts` import extensions, LF, UTF-8, 2-space indents, prose at 100 columns.
- The only checks to run are the Acceptance commands and the `cmp` above; don't write or run extra
  end-to-end tests, and don't run a script against a server or service the plan doesn't set up for
  it. If something outside Acceptance fails, note it in the report and finish.

## Out of scope

- Standard notation staff, rhythm marks for the second voice, slashes, let-ring or vibrato marks.
- Converter or playback changes.
- Changing the tab view's colours, fonts or panel size beyond what the new marks need.

## If blocked

If a spacing rule above cannot keep glyphs apart in the dense test score, keep the intent (no
overlap at any width except a single bar wider than the whole row) and explain the rule you used in
the report. If the rhythm band makes rows too tall for the panel at 1400x900 (fewer than two rows
visible), shrink the band gaps, not the fret font, and say so.
