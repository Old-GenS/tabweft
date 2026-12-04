## Goal

Tabweft (TypeScript, Vite, no runtime dependency besides Toneweft) converts Guitar Pro files to
Toneweft song text. Its bends are approximated today: whole semitones only, a slow rise written as
a staircase of fast 0.1 s steps, and bends on chords dropped with a warning. Toneweft commit
`1273089` added three song-format features (see `node_modules/toneweft/docs/song-format.md`, "Ties
and bends", after step 1):

- cents on a bend target and its tie continuations: `G4/8^ G4+50c/4`, `B4/8^ C5-25c/4` (1..99);
- `^^`, a bend whose glide lasts the whole written duration of the next token (arriving at its end):
  `G4/16^^ A4/4~ A4/4`;
- chord-to-chord bends of the same written size, voices paired lowest to lowest by sorted pitch, the
  target sorted but not deduplicated: `[G4 B4]/8^ [A4 B4]/4`, `[A4 B4]/8^ [B4 B4]/4`.

Move Tabweft's Toneweft pin to that commit and write bends with these features so that a bend's
curve plays as the file draws it: linear glides between the bend points at their times, exact to
the cent, on single notes and on chords.

Read `AGENTS.md`, `README.md`, `docs/gpif.md`, `docs/gp5.md`, `src/gp/model.ts` (`GpNote.bend`),
`src/convert/bends.ts`, `src/convert/toSong.ts`, `src/convert/durations.ts`, `tools/make-demo.ts`,
`tests/bends.test.ts`, `tests/importer.test.ts`, `tests/tab.test.ts`, and after step 1
`node_modules/toneweft/docs/song-format.md` and the bend parsing in
`node_modules/toneweft/src/music/song.ts`. AGENTS.md's rules apply.

## Files to touch

- `package.json`, `package-lock.json`: the pin
- `src/convert/bends.ts`: replace `bendSteps` with `bendSpans`
- `src/convert/toSong.ts`: write bend chains for single notes and chords, cents spelling
- `tools/make-demo.ts`: add a chord bend; `public/demo.gp`, `public/demo.gp5`, `public/demo.gpx`
  regenerated with `node tools/make-demo.ts`
- `tests/bends.test.ts` (rewrite for `bendSpans` and the converter cases), `tests/importer.test.ts`,
  `tests/tab.test.ts` (expectations that change)
- `README.md` ("What carries over" bend sentence), `docs/gpif.md` and `docs/gp5.md` only where they
  describe how bends are played

## Steps

1. Change the `toneweft` dependency in `package.json` to
   `github:Old-GenS/toneweft#12730898fb5e17ed4806b011746f630deb19d34e`, then `npm install` so
   `package-lock.json` pins it, then `npm ci`. Confirm `node_modules/toneweft/docs/song-format.md`
   mentions `^^`.
2. `src/convert/bends.ts`, pure, replacing `bendSteps` and its 0.1 s staircase:

   ```ts
   export interface BendSpan {
     /** Length in ticks, a multiple of GRID and at least MIN_TICKS. */
     ticks: number;
     /** Semitones from each voice's fretted pitch at the END of the span, rounded to 0.01. */
     semis: number[];
     /** True when the span glides (^^) from the previous values to `semis`; false when it holds. */
     glide: boolean;
   }
   export function bendSpans(voices: (GpBendPoint[] | null)[], durationTicks: number): {
     start: number[];      // each voice's value at the note start, rounded to 0.01
     spans: BendSpan[];    // lengths add up to durationTicks
   }
   ```

   - A voice's curve is linear between its points (pos 0..1 of `durationTicks`); a `null` voice is
     0 throughout.
   - Boundaries: 0, `durationTicks`, and every voice's point position times `durationTicks`, snapped
     to `GRID` (20), clamped, sorted, unique. Between two boundaries the span ends at the curves'
     values at the later boundary; it glides when any voice's value differs between its two ends.
   - Consecutive holds with equal values merge into one span. Consecutive glides stay separate
     (each is one straight line).
   - The first token of a chain is the origin note itself, which `^^` cannot glide into, so if the
     first span glides, take `MIN_TICKS` from its start as a leading hold at `start` (the glide then
     starts `MIN_TICKS` later; if that leaves the glide shorter than `MIN_TICKS`, the whole first
     span becomes a hold at `start` of `MIN_TICKS` followed by an instant step: a span with
     `glide: false` whose `semis` differ from the previous values, written with `^`).
   - Any other span shorter than `MIN_TICKS` joins the next span (or the previous one if it is
     last); a short glide joined into a hold becomes an instant step at the hold's start.
   - Result for a note with no bend on any voice: `start` all 0 and one hold span of the whole
     duration.
3. `src/convert/toSong.ts`:
   - Events keep each note's model bend per pitch (in the same order as the event's sorted
     `pitches`). Remove the single-note-only rule and the "bends on chords are not played" warning.
     If two notes of a chord fold or collapse to the same pitch, keep the first note's bend for that
     pitch and drop the others' bends silently.
   - Every pitched (non-drum) note event becomes a chain written from `bendSpans`: the origin token
     at `base + start`, then one group of tokens per span at `base[i] + semis[i]`. Joins: `~` into a
     span whose values equal the previous ones, `^^` into a glide span, `^` into an instant step.
     A span that `spell()` writes as several tokens: for a hold, tie them with `~`; for a glide,
     write each token as its own `^^` piece ending at the linearly interpolated value at that
     token's end (so the whole glide stays one straight line).
   - Pitch spelling with cents: for a value `x`, `n = Math.round(x)`, `c = Math.round((x - n) *
     100)`; write `midiName(n)` and, when `c !== 0`, `+c c`/`-c c` (e.g. `A4-50c`). Cents are legal
     only on bend targets and their tie continuations, so the origin token (and any value written
     right after a plain `~` from an unbent token) is always rounded to a whole semitone. A chord
     token lists every voice, sorted, without deduplicating, whenever the event has any bend; plain
     chords keep today's spelling.
   - Ties through bends keep working as now for single notes and now also for chords: a tie
     destination with no bend holds the values its origin ended on (its tokens are tie continuations
     with the same cents); one with its own bend starts from its own `start`, joined with `^` when
     that differs from the held values and `~` when equal; no re-attack.
   - Range folding: if any value of a bent note would fall outside the role's range, drop that
     note's bend as today.
   - Staccato, slides (`glideNext`), velocities and everything else keep working as now.
4. `tools/make-demo.ts`: add a double stop where one note bends a whole tone over 30% of a half
   note and holds while the other string rings (a bar with room, or one extra bar before the
   outro keeping the repeat structure), in the GP7, GPX and GP5 writers so all three mean the same.
   Run `node tools/make-demo.ts`.
5. Tests:
   - `tests/bends.test.ts`: `bendSpans` cases: fast full bend (0 -> 2 by 10% of a half note, held)
     gives a leading hold of `MIN_TICKS`, one glide to 2 and a hold; a slow full bend over a whole
     note gives one glide, not steps; GP7-style (0,0),(0.5,1),(1,2) gives two glide spans whose
     values lie on the same line as (0,0),(1,2); bend and release (0,0),(0.3,2),(0.7,0),(1,0); pre-bend
     and release starts at 2; a quarter-tone curl keeps 0.5; two voices where only one bends;
     short-span merging; no bend gives one hold.
   - Converter cases on hand-built scores (as the file does now): a single slow bend writes `^^`;
     a quarter-tone bend writes a `+50c` target; a held bend over a tie writes `~` continuations
     with no unbent token between; a chord with one bent note writes chord tokens of the same size,
     joined with `^^`, and no warning; a unison bend writes `[B4 B4]`; every converted song parses
     with `parseSong()`.
   - Update `tests/importer.test.ts` and `tests/tab.test.ts` expectations that change. Keep the
     demo.gp / demo.gp5 / demo.gpx equality tests.
6. Docs as listed: say bends play as linear glides between their points, exact to the cent, on
   single notes and chords. Run the Acceptance commands and write the report.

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
  `npm run check:gp -- <dir>` exits 0 for each of the five directories (18, 23, 49, 36 and 50
  files).
- Convert `/tmp/alphatab/packages/alphatab/test-data/guitarpro5/bends.gp5` and
  `/tmp/alphatab/packages/alphatab/test-data/guitarpro7/bends.gp` with
  `npm run check:gp -- <file> --write /tmp/bends-out` and put a few bars of each with bends in the
  report.
- `npm run check:balance -- public/demo.gp` runs to the end; include its output.
- `npm run check:browser` prints `browser check passed`.
- `grep -c '"toneweft"' package.json` prints 1 and `grep -c 1273089 package-lock.json` prints a
  number above 0.
- `git status --porcelain` shows no third-party Guitar Pro file and nothing from `/tmp`.

## Parallel work

None — do it sequentially.

## Constraints

- Do not commit, push, or switch branches.
- A step may touch a file outside **Files to touch** when it has to, but list every such file in
  the report under "outside the plan", one line each saying why.
- No new dependencies besides the pin change. Do not change anything under `node_modules/`.
- `src/gp/`, `src/convert/` stay free of the DOM and audio.
- Converted song text must parse with Toneweft's `parseSong()`; never build a `Song` by hand.
- Code style: TypeScript that Node runs with type stripping (no parameter properties, no enums,
  no namespaces), `.ts` import extensions, LF, UTF-8, 2-space indents, prose at 100 columns.
- The only checks to run are the Acceptance commands; don't write or run extra end-to-end tests,
  and don't run a script against a server or service the plan doesn't set up for it. If something
  outside Acceptance fails, note it in the report and finish.

## Out of scope

- Whammy bar, vibrato, grace notes, let-ring.
- UI changes (the tab's bend labels stay as they are).
- Any change to Toneweft.

## If blocked

If Toneweft's parser rejects a chain shape this plan needs, use the nearest shape it accepts that
keeps the curve's timing and avoids a re-attack, and write in the report exactly which shape failed
with the parser's error text. If a span rule above makes a test case impossible, keep the rule
closest to the intent (the curve's shape and timing as drawn, no re-attack, no snap-back) and
explain the change in the report.
