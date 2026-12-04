## Goal

Tabweft (TypeScript, Vite, no framework, no runtime dependency besides Toneweft) plays Guitar Pro
files. Add a tab view to the page: the chosen fretted track drawn as tablature (string lines with
fret numbers, bar lines, bar numbers, sections, repeats), with a cursor that follows playback and
the view scrolling to keep it in sight. Clicking a bar seeks there. To draw frets, the score model
gains each note's string and fret, filled by all three readers.

Read `AGENTS.md`, `README.md`, `src/gp/model.ts`, `src/gp/gpif.ts`, `src/gp/gp5.ts`,
`src/main.ts`, `index.html` and `src/ui/style.css` first. AGENTS.md's rules apply.

## Files to touch

- `src/gp/model.ts`: add `string` and `fret` to `GpNote`
- `src/gp/gpif.ts`: fill them (GP6, GP7, GP8)
- `src/gp/gp5.ts`: fill them (GP3, GP4, GP5), including grace notes
- `src/ui/tabLayout.ts` (new): pure layout, no DOM
- `src/ui/tab.ts` (new): renders a layout into the page as inline SVG and moves the cursor
- `src/main.ts`: wires the tab view into the page
- `index.html`: the tab section markup
- `src/ui/style.css`: tab styles
- `tests/importer.test.ts`: string/fret tests
- `tests/tab.test.ts` (new): layout tests
- `tools/check-browser.mjs`: tab checks
- `README.md`: "What it does" lists the tab view; remove "there is no tab view yet"; "How it works"
  mentions `src/ui/tabLayout.ts` and `src/ui/tab.ts`

## Steps

1. Run `npm ci`.
2. Model (`src/gp/model.ts`), on `GpNote`:
   - `string: number | null`: the string, 0 the lowest, an index into the staff's `tuning`; null
     for drums and notes without a string.
   - `fret: number | null`: the fret as written, counted from the capo (so pitch = tuning[string]
     + capo + fret); null when `string` is null.
   Update the comment at the top of model.ts if needed. Fix every place that builds a `GpNote`
   (readers, tests, tools) so typecheck passes.
3. `src/gp/gpif.ts`: set `string`/`fret` from the note's `String` and `Fret` properties when the
   staff has a tuning and the string index is inside it; otherwise null. Drums: null.
4. `src/gp/gp5.ts`: the reader indexes strings from the top (`s`, 0 the highest). Set
   `string = strings - 1 - s` and `fret` = the fret used for the pitch (after taking a tied
   note's fret from the note it continues; 0 for a dead note whose stored fret was negative).
   Grace notes: same, from the grace fret. Drums: null.
5. `src/ui/tabLayout.ts` (pure: no DOM, no Toneweft engine), exporting:
   - `tabStaves(score): { track: number; staff: number; label: string }[]`: every staff with a
     non-null tuning, in track order. Label: the track name, plus ` (staff N)` when the track has
     more than one staff.
   - `layoutTab(score, track, staff, width): TabLayout`, with all positions in CSS pixels:
     - Geometry constants: string spacing 12, a left margin of 28 for the string names, bar
       padding 10 on each side, minimum bar width 90. Each bar's natural width is
       `max(90, 20 + 22 * n)`, where n is the number of distinct beat positions in the bar over
       all voices (grace beats not counted). Rows (systems) take bars left to right while they
       fit in `width`; a bar wider than a whole row gets a row of its own. Every row except the
       last is stretched so its bars fill the width, in proportion to their natural widths. Each
       row has room above the top string for the labels (bar number, section, time signature,
       ending, bend text) and below the bottom string for "PM"; row height = labels (28) + (strings
       - 1) * 12 + 18.
     - A note's x is the bar's x + padding + (beat start tick / bar length ticks) * (bar width - 2
       * padding), where the bar length is `3840 * num / den` from the master bar. A grace beat
       sits 9 px left of the beat it precedes, drawn small.
     - String y: the highest string on top (string index tuning.length - 1), the lowest at the
       bottom.
     - Per note glyph: text = the fret; a tie destination is `(fret)`; a dead note is `x`; a ghost
       note is `(fret)`; `small: true` for grace notes. Technique marks: a hammer-on/pull-off
       origin adds `h` after the number when the next note on that string in the same voice is
       higher, `p` when it is lower; a legato or shift slide (`slide & 3`) adds `/` after the
       number when the next note on that string is higher, `\` when lower; a bend writes a label
       above the top string at the note's x: the destination in semitones as `½` (1), `full`
       (2), `1½` (3), `2` (4), otherwise `${semis / 2}`. A beat with any palm-muted note writes
       `PM` below the bottom string.
     - Bar labels: the written bar number (1-based) at the bar's top left; the section name above
       the bar where `masterBars[m].section` is set; the time signature `num/den` when it differs
       from the previous bar (and on bar 1); alternate endings as `1.`, `2.` or `1.2.` from the
       bit mask. Bar lines: plain; repeat start `|:`, repeat end `:|`, plus `×N` above the end
       when `repeatCount > 2`.
     - String names at the start of every row: the pitch-class letter of each open string
       (C C# D D# E F F# G G# A A# B).
     - Simile bars: the readers already copy the repeated bar's beats; draw them as notes.
     - `TabLayout` holds `width`, `height`, `rows` (each with `y`, `height`, and its bars), and per
       bar: master-bar index, `x`, `width`, row index, beat x positions (by start tick), note
       glyphs (`x`, `y`, `text`, `small`), labels (`x`, `y`, `text`, `kind`), bar-line kinds. Shape
       the types as needed, but keep everything a renderer and the cursor need in the layout.
   - `cursorAt(layout, master, fraction): { row: number; x: number; top: number; bottom: number }
     | null`: the cursor for written bar index `master` at `fraction` (0 to 1) through it. x is
     interpolated between the beat positions around that point (not linearly over the bar), so
     the cursor sits on each beat as it plays. Null when the bar is not in the layout.
6. `src/ui/tab.ts` (DOM): `renderTab(container, layout)` replaces the container's content with one
   inline `<svg>` per row (width 100%, viewBox in layout pixels, `role="img"`, an `aria-label`
   like `Tab, bars 1 to 4`), text in a monospace font. A fret number sits on a small rectangle
   in `var(--surface)` so the string line doesn't run through it. Colours come from CSS
   variables: strings and bar lines in `var(--line)`, frets in `var(--text)`, labels in
   `var(--muted)`, cursor and current-bar highlight in `var(--accent)`. Each bar gets a
   transparent hit rectangle with `data-bar` (written bar index) for clicks. Also export
   `TabCursor`, a class that draws one vertical line plus a light highlight rectangle on the
   current bar (in the row's SVG), with `move(layout, master, fraction)` and `hide()`. It changes
   attributes on existing elements only; no re-render per frame.
7. `index.html` + `src/ui/style.css`: inside `#player`, after the controls and before the track
   list, add:
   `<section class="tab-panel" aria-label="Tab"><div class="tab-head"><label>Tab <select id="tab-track"></select></label></div><div class="tab-view" id="tab-view"></div><p class="tab-empty" id="tab-empty" hidden>No fretted track to show as tab.</p></section>`.
   `.tab-view`: `max-height: 360px; overflow-y: auto; overflow-x: hidden;` plus border, radius
   and background matching the existing panels. No sideways page scroll at 390 px width.
8. `src/main.ts`:
   - On open (and only then), fill `#tab-track` from `tabStaves(score)`, select the first, and
     show `#tab-empty` instead of the view when there are none.
   - Lay out and render with the view's `clientWidth` on open, on track change, and on resize
     (a `ResizeObserver` on `#tab-view`, debounced with `requestAnimationFrame`). Muting, speed
     and style changes do not re-render: the model doesn't change.
   - In the existing `tick()`: from the song tick (`secondsToTick(song, position())`), take
     `barAt(song, tick)` → song bar number, start tick and ticks. The written bar is
     `conversion.barSource[number - 1] - 1`, and the fraction is
     `(tick - startTick) / ticks`, clamped to 0..1. Move the cursor. When the cursor's row
     changes, scroll `#tab-view` (its own `scrollTop` only, never the page) so that row is fully
     visible, with the row's top about 1/3 down when it has to move. Skip the scroll while the
     user has scrolled the view in the last 3 seconds (track a `scroll` event that the code
     didn't cause).
   - Clicking a bar (`data-bar` = written index w): seek to the first song bar after the current
     one whose `barSource` entry is `w + 1`; if none, the first such bar from the start. Seek to
     that bar's start (`tickToSeconds(song, song.bars[k].startTick)`), through the engine when it
     exists, otherwise `pendingPosition`. Keep playing if playing.
   - Add `tabLayout` to the `window.tabweft` debug object (a getter for the current layout).
9. Tests:
   - `tests/importer.test.ts`: (a) in demo.gp, guitar bar 1 beat 1 note has `string: 0, fret: 0`
     and the bass's first note `string: 0, fret: 0`; drum notes have `string: null, fret: null`;
     (b) for the guitar and bass tracks, the `[string, fret]` lists over all bars are deep-equal
     between demo.gp, demo.gp5 and demo.gpx; (c) the tied note in guitar bar 4 has string 2,
     fret 0 in demo.gp5 (taken from the note it continues).
   - `tests/tab.test.ts`: on demo.gp at width 700: `tabStaves` lists `Clean Guitar` and `Bass` but
     not `Drums`; every row's bars fit within 700 px; bar 1's first glyph is `0` on the lowest
     string line; the chord in bar 5 has four glyphs at the same x; bar 4's tie destination reads
     `(0)`; bar 2 has a `full` bend label; bar 1 has a `PM` label, and a `|:` bar line; bar 4 has
     `:|` and the ending label `1.`; `cursorAt(layout, 0, 0)` is at bar 1's first beat x and
     `cursorAt(layout, 0, 0.999)` is right of bar 1's last beat x but inside the bar; at width
     320 there are more rows than at 700.
10. `tools/check-browser.mjs`: after the file opens, check that `#tab-view svg` exists (or
    `#tab-empty` is shown when the score has no fretted track). After playing for 2.5 s, check
    the cursor line has moved from its start (read its `x1` attribute twice, 500 ms apart, while
    playing). Click the `data-bar` rectangle of written bar 3 and check that
    `window.tabweft.engine.position` jumped to that bar's start (±0.1 s). With `SHOTS`, the
    screenshots then include the tab. Keep all existing checks.
11. README.md as listed above. Docs describe only what the code does.
12. Run the Acceptance commands and write the report.

## Acceptance

- `npm test` exits 0, including the new tests in `tests/tab.test.ts` and `tests/importer.test.ts`.
- `npm run typecheck` exits 0.
- `npm run build` exits 0.
- `npm run check:gp -- public/demo.gp` exits 0; same for `public/demo.gp5` and `public/demo.gpx`.
- `npm run check:browser` prints `browser check passed`.
- `npm run check:browser -- public/demo.gp5` prints `browser check passed`.
- `SHOTS=/tmp/shots npm run check:browser` prints `browser check passed`, including `ok   no
  sideways scroll at phone width`, and writes `/tmp/shots/desktop.png` and `/tmp/shots/phone.png`.
  Look at both screenshots and describe the tab in the report (readable fret numbers, cursor
  visible, no overlap of labels).
- `git diff --exit-code public/` exits 0 (the demo files are unchanged).

## Parallel work

None — do it sequentially.

## Constraints

- Do not commit, push, or switch branches.
- A step may touch a file outside **Files to touch** when it has to, but list every such file in
  the report under "outside the plan", one line each saying why.
- No new dependencies in `package.json` (runtime or dev). No canvas or SVG library; hand-written
  DOM and SVG only.
- `src/gp/`, `src/convert/` and `src/ui/tabLayout.ts` stay free of the DOM and audio.
- Do not change `src/convert/` or anything under `node_modules/`. Converted song text must not
  change: the existing tests that compare demo.gp, demo.gp5 and demo.gpx song text must pass
  unchanged.
- No per-frame re-render or layout: `tick()` only moves the cursor and, on a row change,
  scrolls.
- Code style: TypeScript that Node runs with type stripping (no parameter properties, no enums,
  no namespaces), `.ts` import extensions, LF, UTF-8, 2-space indents. Wrap prose at 100 columns.
- The only checks to run are the Acceptance commands; don't write or run extra end-to-end tests,
  and don't run a script against a server or service the plan doesn't set up for it. If something
  outside Acceptance fails, note it in the report and finish.

## Out of scope

- Standard notation, rhythm stems or beams, a drum grid, lyrics.
- Editing, printing or exporting the tab.
- Playing notes differently, converter changes, Toneweft changes.
- Following muted tracks or showing several tracks at once.

## If blocked

If a step cannot be done as written (an API missing, a layout rule that cannot hold), do the
nearest thing that meets the Goal, and write in the report exactly what differs and why. If the
browser check cannot run in this machine, say so in the report with its output and finish the
rest.
