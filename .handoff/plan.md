## Goal

Tabweft (TypeScript, Vite, no runtime dependency besides Toneweft) shows Guitar Pro scores as SVG
tablature with rhythm marks under the strings (`src/ui/tabLayout.ts` lays it out, pure;
`src/ui/tab.ts` draws it). Fix three known limits:

1. **Rhythm for the second voice.** Today only the first voice of a bar gets rhythm marks
   (`layoutRhythm(rhythmVoice ...)` in `layoutBar`). Show the second voice's rhythm too, in a second
   rhythm band below the first, only in rows that need it.
2. **Bend labels on their tips.** `spreadBendLabels` (in `tabLayout.ts`) nudges a crowded bend
   amount label up to 10 px sideways, so it can sit off its arrow tip. Keep every label centred on
   its tip and avoid collisions with extra label lines instead.
3. **Browser check on any file.** `npm run check:browser -- some.gp` fails on small files for
   reasons that are not bugs: it clicks written bar 4 even when the file has fewer bars, sets the
   Sound menu to `crunch-guitar` even when that menu does not offer it (and looks up the track id
   `clean-guitar`), and loops bars 2 to 3 even when the song is shorter. Make those checks adapt to
   the file.

Read `AGENTS.md`, `README.md`, `src/gp/model.ts` (`GpBeat.rhythm`), `src/ui/tabLayout.ts`,
`src/ui/tab.ts`, `src/ui/style.css` (`.tab-*`), `src/main.ts` (tab layout, row scrolling around
`scrollTabRow`, track list), `tools/check-browser.mjs` and `tests/tab.test.ts`. AGENTS.md's rules
apply.

## Files to touch

- `src/ui/tabLayout.ts`: second rhythm band, per-row heights, bend label lines
- `src/ui/tab.ts`: draw the second band (if anything there assumes one band)
- `src/ui/style.css`: only if the second band needs a class
- `tools/check-browser.mjs`: adaptive seek, Sound menu and loop checks
- `tests/tab.test.ts`: new cases
- `README.md` only if it describes the rhythm marks' voice limit

## Steps

1. Run `npm ci`.
2. Second voice rhythm (`tabLayout.ts`):
   - In each bar, the rhythm voices are the first two voices that have any beat (voice order as
     read). The first gets the existing band (stems `bottom + 9` to `bottom + 31`, etc.). The second
     gets the same marks with every y moved down by `RHYTHM_BAND = 36`, using its own beat views (its
     notes' x positions come from the same slots, since positions are already shared by all voices).
     Rests of the second voice are drawn too.
   - A row has a second band when any bar in it has a second rhythm voice; such a row is
     `RHYTHM_BAND` taller, and its `PM` labels move down by the same amount. Rows without one keep
     today's height. Replace the single `rowHeight` with per-row heights and keep `TabRow.y` /
     `height` consistent (`main.ts` scrolling and `tab.ts` viewBoxes already read them per row).
   - `TabBar.rhythm` stays the first voice's marks (so existing tests keep passing) and a new
     `TabBar.rhythm2: TabRhythm | null` holds the second voice's; `tab.ts` draws both with the same
     function. Update the comment that says other voices get no marks.
3. Bend labels (`tabLayout.ts`): replace the sideways nudge. Every bend label keeps the x of its
   tip. In each row, go through the bend labels sorted by x; put each on the lowest of three lines
   (`top - 30`, `top - 42`, `top - 54`) where it does not touch (3 px gap, width
   `text.length * 7.4`) any label already on that line; if none is free, use the line whose last
   label ends furthest left. Raise `TAB_LABEL_ROOM` by 12 and move the section label up by 12 (to
   `top - 66`) so the third line fits; update the test that checks the section label's y.
4. `tools/check-browser.mjs`:
   - Seek: click the tab bar for written bar `min(3, last written bar index)` (0-based, as now);
     if the file has only one written bar, skip the seek check and print `skip clicking a tab bar
     seeks (one bar)`.
   - Sound menu: use the first `#tracks select` if there is one; pick the first option whose value
     differs from the current one; read the track id from the conversion track at the same index as
     that `li`; check that the conversion's track has the new patch and its `track <id> ` line has
     `inst=bank:<new>`. With no select at all, print `skip Sound menu (no guitar or bass track)`
     and skip the four sound checks.
   - Loop: use bars `2` to `3` when the song has at least 3 bars, `1` to `<bars>` otherwise (bars =
     the converted song's bar count), and check against what was set.
   - Keep every other check and the output format (`ok  ` / `FAIL` / new `skip` lines); skipped
     checks do not count as problems.
5. Tests (`tests/tab.test.ts`), on hand-built scores: a bar with two voices (voice 1 quarters,
   voice 2 a half and two quarters) gives `rhythm2` with 3 stems whose y is 36 below voice 1's;
   that row is 36 px taller than a one-voice row; a one-voice score has `rhythm2` null in every bar
   and the old row height; three bent notes close together put labels on different lines with
   every label's x equal to its tip x (the arrow's end x); keep all existing cases passing.
6. Run the Acceptance commands and write the report.

## Acceptance

- `npm test` exits 0.
- `npm run typecheck` exits 0.
- `npm run build` exits 0.
- `npm run check:browser` prints `browser check passed` (the demo: no `skip` lines expected).
- With alphaTab's test files cloned outside the repo (`git clone --depth 1 --filter=blob:none
  --sparse https://github.com/CoderLine/alphaTab.git /tmp/alphatab && cd /tmp/alphatab && git
  sparse-checkout set packages/alphatab/test-data/guitarpro7`):
  `npm run check:browser -- /tmp/alphatab/packages/alphatab/test-data/guitarpro7/tuplets.gp`,
  `.../bends-advanced.gp`, `.../serenade.gp` and `.../notes.gp` each print `browser check passed`.
- `npm run check:gp -- /tmp/alphatab/packages/alphatab/test-data/guitarpro7` exits 0.
- `git status --porcelain` shows no third-party Guitar Pro file and nothing from `/tmp`.

## Parallel work

None — do it sequentially.

## Constraints

- Do not commit, push, or switch branches.
- A step may touch a file outside **Files to touch** when it has to, but list every such file in
  the report under "outside the plan", one line each saying why.
- No new dependencies. Do not change anything under `node_modules/`.
- `src/gp/`, `src/convert/` and `src/ui/tabLayout.ts` stay free of the DOM and audio. No converter
  or reader changes.
- Code style: TypeScript that Node runs with type stripping (no parameter properties, no enums,
  no namespaces), `.ts` import extensions, LF, UTF-8, 2-space indents, prose at 100 columns.
- The only checks to run are the Acceptance commands; don't write or run extra end-to-end tests,
  and don't run a script against a server or service the plan doesn't set up for it. If something
  outside Acceptance fails, note it in the report and finish.

## Out of scope

- Rhythm for a third or later voice, stem direction changes, standard notation.
- Grace notes, let-ring, playback changes.
- Track list or other page layout.

## If blocked

If a real alphaTab file still fails a browser check for a reason that is a genuine Tabweft bug (not
a check that assumes the demo), don't fix it: report the file, the check and its output. If three
label lines are not enough in a test case, keep the "furthest left" fallback and say so.
