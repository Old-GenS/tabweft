## Goal

Tabweft (TypeScript, Vite, no runtime dependency besides Toneweft) converts Guitar Pro files to
Toneweft song text and shows them as tab. Add three things:

1. **Overfull bars play in full.** A bar whose notes add up to more than its time signature (common
   in old community GP3/GP4 tabs; alphaTab's `notes.gp` has 35 beats, about ten bars' worth, in
   one 4/4 bar) is cut today: the converter keeps what fits and warns `... more notes than fit; the
   extra ones are cut.` Instead, play every note by splitting the bar into extra played bars of the
   same time signature, and show it in the tab as one written bar that wraps onto as many rows as
   it needs.
2. **Grace notes play.** They are read (`GpBeat.grace`) and drawn small in the tab, but the
   converter skips them (`N grace notes are not played.`). Play them as short notes before (or on)
   their main beat.
3. **Let ring plays.** Guitar Pro's let-ring effect (a note keeps sounding until its string is
   played again) is not read. Read it and play it with Toneweft's new ring mark (`C4/8=/2`: takes
   an eighth, sounds a half note; see `node_modules/toneweft/docs/song-format.md` after step 1),
   and mark it in the tab.

Read `AGENTS.md`, `README.md`, `docs/gpif.md`, `docs/gp5.md`, `src/gp/model.ts`, `src/gp/gpif.ts`,
`src/gp/gp5.ts`, `src/convert/toSong.ts`, `src/convert/durations.ts`, `src/convert/repeats.ts`,
`src/ui/tabLayout.ts`, `src/ui/tab.ts`, `src/main.ts` (how `barSource` drives the cursor, seeking
and the bar readout), `tools/make-demo.ts`, `tools/check-browser.mjs` and the tests. For the file
layout of grace notes and let ring, read alphaTab's GP3-5 and GPIF importers (MPL-2.0: read, don't
copy) and PyGuitarPro. AGENTS.md's rules apply.

## Files to touch

- `package.json`, `package-lock.json`: the Toneweft pin
- `src/gp/model.ts`, `src/gp/gpif.ts`, `src/gp/gp5.ts`: grace timing and transition, let ring
- `src/convert/toSong.ts`: overfull bars, grace notes, let ring; `Conversion.barSpan`
- `src/main.ts`: cursor fraction across a split written bar
- `src/ui/tabLayout.ts`, `src/ui/tab.ts`: wrap wide bars across rows, overfull and let-ring marks
- `tools/make-demo.ts` and `public/demo.gp`, `public/demo.gp5`, `public/demo.gpx` (regenerated with
  `node tools/make-demo.ts`)
- `tests/importer.test.ts`, `tests/tab.test.ts`, `tests/bends.test.ts` (hand-built beats need new
  fields), new `tests/overfull.test.ts`
- `docs/gpif.md`, `docs/gp5.md` (what was learned), `README.md` ("What carries over"; grace notes
  and let ring now play), the comment at the top of `src/convert/toSong.ts`

## Steps

1. Change the `toneweft` dependency in `package.json` to
   `github:Old-GenS/toneweft#8751bf00643215169c213e0aa41c80490a5b4a26`, `npm install` so the lockfile pins it, then
   `npm ci`. Confirm `node_modules/toneweft/docs/song-format.md` documents the ring mark (`=`).
2. Model (`src/gp/model.ts`), filled by every reader:
   - `GpBeat.graceOnBeat: boolean`: for a grace beat, true when it is played on the beat (taking
     time from its main note), false when before the beat (taking time from the note before);
     false for non-grace beats.
   - `GpNote.letRing: boolean`.
   - A grace note's transition to its main note goes into the grace note's existing fields: hammer
     -> `hammer: true`; slide -> `slide` with the legato-slide bit (2); bend transition -> nothing.
   - `gpif.ts`: `<GraceNotes>` text `OnBeat` / `BeforeBeat`; let ring from the note (find the
     element or property in real files and alphaTab's reader). `gp5.ts`: GP5 grace flags byte
     (on-beat bit; confirm from alphaTab/PyGuitarPro) and transition byte (1 slide, 3 hammer);
     GP3/GP4 graces are before the beat; let ring from note effects flag 0x08. Record each finding in
     `docs/gpif.md` / `docs/gp5.md`.
3. Overfull bars (`src/convert/toSong.ts`):
   - For each played bar (after `playOrder`), its needed length is the longest non-grace voice sum
     over all lanes, snapped to the grid. When it exceeds the bar's length by at least `MIN_TICKS`,
     the bar plays as `parts = ceil(needed / length)` consecutive played bars of the same time
     signature. Expand the played-bar list before events are built, so every per-played-bar output
     follows it: bar lengths, the pickup (a pickup bar is never split), `@bar` tempo, time and
     section directives (a section or tempo change stays on the first part), and `barSource` (each
     part maps to the same written bar).
   - Add `Conversion.barSpan: { part: number; parts: number }[]`, one per played bar (part 0-based;
     `{ part: 0, parts: 1 }` for ordinary bars).
   - Events of an overfull bar go into the part their start falls in, with starts made relative to
     that part. A pitched note crossing a part boundary is split: the first piece ends at the
     boundary with `tieNext`, the next part starts with a tie-destination event of the same pitches
     (the bend stays on the first piece only; a let-ring ring is computed on the first piece). A
     drum hit crossing a boundary is cut at the boundary and the next part starts with a rest. The
     last part is padded with a rest as any short bar is.
   - Replace the "cut" warning with `N bar(s) longer than the time signature play as extra bars.`
     (`1 bar is longer than its time signature and plays as 10 bars.` for a single bar).
4. Grace notes (`src/convert/toSong.ts`), pitched and drum tracks alike:
   - Length `g` = the grace beat's written ticks (`3840 / rhythm.value`) clamped to 40..120, snapped
     to the grid, and at most half of the note it borrows from (skip the grace, counting it in the
     warning, if that leaves less than 40 ticks).
   - Before the beat (`graceOnBeat` false): if the previous event in the same lane and played bar
     is at least `g + MIN_TICKS` long, shorten it by `g` and put the grace at `main.start - g`;
     otherwise (first beat of a bar, a too-short previous event) play it on the beat.
   - On the beat: the grace starts at the main note's start and the main note starts `g` later and
     is `g` shorter.
   - Several grace beats before one main beat play in order, each `g` long, taking time the same
     way.
   - A single-note grace with a hammer or legato-slide transition to a single main note joins it
     with `^` (no re-attack); otherwise both are attacked. A grace before a tie destination is
     skipped (counted).
   - Velocity: the grace beat's dynamic, 10 lower than its main note's.
   - Keep the `N grace notes are not played.` warning only for skipped ones.
5. Let ring (`src/convert/toSong.ts`): for an event whose notes include any `letRing` note (and that
   is not staccato or a drum hit), its sounding length is from its start to the start of the next
   event in the same lane that plays a note on any of the let-ring notes' strings (use
   `GpNote.string`; with no string, the next event with the same pitch), capped at 3840 ticks
   (a whole note) and at the end of the song, and never shorter than its written length. Write it
   as a Toneweft ring on the event's last token: `=<largest single duration from DURATIONS that is
   at most the ring length measured from that token's start>`, only when that is longer than the
   token's own length. Ties and bends keep working.
6. `src/main.ts`: where the cursor fraction is computed from the played bar (around
   `tabCursor.move(tabLayout, master, fraction)`), use `barSpan` so the fraction runs across the
   whole written bar: `(part + fractionInPart) / parts`. Seeking to a written bar goes to its part 0
   (as today's "first played bar with that source"). The bar readout may stay as is.
7. Tab view (`src/ui/tabLayout.ts`, `src/ui/tab.ts`):
   - Wrap any bar wider than the row's content width (overfull or just dense) onto as many rows as
     needed, cutting between slots so each piece fits; this replaces the shrink-then-clip rule for a
     single wide bar. Each piece is a `TabBar` with the same `master`, its own `x`/`width`, the
     ticks it covers (`fromTick`, `toTick`), and `piece`/`pieces`. Only the first piece gets the bar
     number, section, time signature, ending and repeat-start; only the last gets the repeat end and
     `×N`. A piece's left/right edge between pieces is drawn as a dashed bar line. `cursorAt` finds
     the piece whose tick range holds the target; clicking any piece seeks to the bar (as today).
   - A written bar whose notes exceed its time signature gets a small `overfull` label (kind
     `'overfull'`, muted) right-aligned at the first piece's end, at `top - 9`.
   - Let ring: like PM, a `let ring` label (kind `'letring'`) at the first let-ring note of each run
     in a bar, on the PM line (moved right of a PM label at the same x if both are present).
8. `tools/make-demo.ts`: add a before-the-beat grace note with a hammer into a riff note, and a
   short let-ring arpeggio (three notes on three strings), in the GP7, GPX and GP5 writers so all
   three mean the same. Run `node tools/make-demo.ts`. All three demo files must still convert to
   identical song text.
9. Tests:
   - `tests/overfull.test.ts` (hand-built scores): a 4/4 bar with 12 quarter notes plays as 3
     played bars with `barSource` `[1,1,1]` and `barSpan` parts 0..2 of 3, all 12 notes present,
     and the new warning; a half note crossing a part boundary becomes `~`-tied pieces; a tempo
     change and section on an overfull bar stay on its first part; a following ordinary bar is
     numbered after the parts; a pickup bar is not split; the converted text parses with
     `parseSong()`.
   - Grace cases (hand-built): before-the-beat grace shortens the previous note and lands just
     before the main beat; first-in-bar grace plays on the beat; on-beat grace delays the main note;
     a hammer grace joins with `^`; two graces before one note; a grace on a drum track.
   - Let-ring cases: a three-string let-ring arpeggio writes rings that last until each string is
     played again (or the cap); a let-ring note followed by the same string shortly after gets no
     ring; palm-muted let-ring plays staccato without a ring; every converted text parses.
   - Readers: the demo's grace beat (`grace: true`, `graceOnBeat: false`, hammer) and let-ring notes
     read the same from all three demo files.
   - Tab: a bar wider than the row wraps into pieces that each fit and whose ticks cover the bar;
     only the first piece has the bar number; `cursorAt` lands in the right piece; the overfull
     label appears for an overfull bar; the `let ring` label appears.
   - Update existing expectations that change.
10. Docs as listed. Run the Acceptance commands and write the report.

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
- `npm run check:gp -- /tmp/alphatab/packages/alphatab/test-data/guitarpro7/notes.gp` reports 10
  or more bars and no "cut" warning; put its output in the report.
- `npm run check:gp -- /tmp/alphatab/packages/alphatab/test-data/guitarpro7/grace.gp --write
  /tmp/grace-out` reports no grace-note warning (or only skipped ones, explained); put a bar of
  its song text in the report. Do the same for any alphaTab GP5 or GP7 file with let ring you find
  (name it).
- `npm run check:balance -- public/demo.gp` runs to the end; include its output.
- `npm run check:browser` prints `browser check passed`, and so does
  `npm run check:browser -- /tmp/alphatab/packages/alphatab/test-data/guitarpro7/notes.gp`.
- `git status --porcelain` shows no third-party Guitar Pro file and nothing from `/tmp`.

## Parallel work

None — do it sequentially.

## Constraints

- Do not commit, push, or switch branches.
- A step may touch a file outside **Files to touch** when it has to, but list every such file in
  the report under "outside the plan", one line each saying why.
- No new dependencies besides the pin change. Do not change anything under `node_modules/`.
- `src/gp/`, `src/convert/` and `src/ui/tabLayout.ts` stay free of the DOM and audio.
- Converted song text must parse with Toneweft's `parseSong()`; never build a `Song` by hand.
- Files without overfull bars, grace notes or let ring must convert to the same song text as
  before apart from the pin (check with the demo before step 8: `--write` before and after steps
  2-7 and `cmp`; report the result).
- Code style: TypeScript that Node runs with type stripping (no parameter properties, no enums,
  no namespaces), `.ts` import extensions, LF, UTF-8, 2-space indents, prose at 100 columns.
- The only checks to run are the Acceptance commands and the `cmp` above; don't write or run extra
  end-to-end tests, and don't run a script against a server or service the plan doesn't set up for
  it. If something outside Acceptance fails, note it in the report and finish.

## Out of scope

- Underfull bars (already padded with rests), vibrato, harmonics, tremolo picking, whammy bar.
- Standard notation, new UI controls.
- Any change to Toneweft.

## If blocked

If a reader detail (grace on-beat bit, let-ring location) cannot be confirmed from real files and
alphaTab/PyGuitarPro, implement the most likely reading, say so in the report and in the docs, and
continue. If splitting overfull bars breaks repeat or alternate-ending handling in a file, keep the
old cut-and-warn behaviour for that bar only and report the file.
