## Goal

Tabweft (TypeScript, Vite, no runtime dependency besides Toneweft) converts Guitar Pro tracks to
Toneweft bank instruments and lets guitar and bass tracks switch sound from a per-track Sound menu.
Three changes:

1. **Octave bug.** `patchOctave()` in `src/convert/toSong.ts` only reads a plucked-string patch's
   `string.octave`. Oscillator patches whose main oscillators sit an octave down (`clean-electric`:
   oscillators at octave -1, -1, -2) therefore play an octave below the music, and
   `clean-electric` is the default for GM programs 26-27 and every guitar without a program. Use
   the octave of the patch's loudest oscillator when it has no string model.
2. **Guitar sounds.** Add Toneweft's `power-chords` to the guitar menu, and map GM program 30
   (distortion guitar) to `guitar-wall` instead of `crunch-guitar` (29, overdriven, stays crunch).
3. **A Sound menu on every track.** Every pitched track can pick any pitched bank instrument, and
   every drum track any kit. Guitar and bass tracks keep their short list first; everything is
   grouped by Toneweft family so the menu stays readable.

Read `AGENTS.md`, `README.md`, `src/convert/instruments.ts`, `src/convert/toSong.ts` (`patchOctave`,
the lane loop that picks `patch`, `TrackInfo`, `defaultVolume`), `src/main.ts` (`renderTracks`,
`restoreTrack`, `saveTrack`, `patches`), `src/ui/style.css` (`.tracks`), `tools/check-browser.mjs`,
`tools/check-balance.mjs` and the tests. In `node_modules/toneweft/`: the `FAMILIES`, `KITS`,
`INSTRUMENTS` and `PATCH_LOUDNESS` exports (`src/index.ts`, `src/audio/instruments.ts`). AGENTS.md's
rules apply.

## Files to touch

- `src/convert/instruments.ts`: guitar list, GM mapping, grouped sound choices
- `src/convert/toSong.ts`: `patchOctave`, `TrackInfo` sound groups, patch validation
- `src/main.ts`: build every track's menu with `<optgroup>`s; drop the instrument text for tracks
  that now have a menu
- `src/ui/style.css`: only if the menu needs it
- `tools/check-browser.mjs`: only if a check assumes some tracks have no menu
- `tests/importer.test.ts` and a new `tests/instruments.test.ts`
- `README.md` (track list / sounds description)

## Steps

1. Run `npm ci`.
2. `patchOctave(patch)`: a synth patch with a `string` model returns `string.octave ?? 0` (as now);
   otherwise the `octave` of its oscillator with the highest `level` (the first on a tie), or 0
   with no oscillators; non-synth patches (kits, samples) return 0. Update its doc comment.
3. `src/convert/instruments.ts`:
   - `GUITAR_SOUNDS`: insert `power-chords` after `guitar-wall`.
   - `patchFor`: GM program 30 -> `guitar-wall`; 29 stays `crunch-guitar`.
   - Replace `soundChoicesFor(track): string[]` with
     `soundGroupsFor(track): { label: string; ids: string[] }[]` and keep a helper
     `soundChoicesFor(track)` that returns the flattened, de-duplicated ids (the converter's
     validation and `main.ts`'s restore use it). Groups:
     - drum track: one group `Kits` with every id of `FAMILIES.kits`, in Toneweft's order;
     - guitar track: `Guitars` (`GUITAR_SOUNDS`), then the family groups below;
     - bass track: `Basses` (`BASS_SOUNDS`), then the family groups below;
     - any other pitched track: the family groups below, with the group that holds the track's
       automatic patch first.
     Family groups, each the ids of one Toneweft family in its order, minus ids already shown in an
     earlier group: `Leads` (`FAMILIES.leads`), `Keys & plucks` (`keys`), `Pads & strings` (`pads`),
     `Basses` (`basses`; for a bass track this is merged into the first group rather than repeated,
     i.e. its leftover ids go in a group labelled `More basses`). Only ids present in `INSTRUMENTS`.
     A track's automatic patch must appear in its groups; if it is in none, add it to the first
     group.
4. `src/convert/toSong.ts`: validate `options.patches` against the flattened choices (as now with
   `sounds`); `TrackInfo` keeps `sounds: string[]` (flattened) and gains
   `soundGroups: { label: string; ids: string[] }[]`. A chosen kit on a drum track is written as
   `inst=bank:<kit>`. Default volumes keep coming from `PATCH_LOUDNESS` for whatever patch is
   chosen. Nothing else in the conversion changes.
5. `src/main.ts`: every track row gets a Sound `select` built from `soundGroups` with one
   `<optgroup label>` per group, the current patch selected; the instrument text span is no longer
   shown (all rows have a menu now; keep the grid columns from `src/ui/style.css` working at desktop
   and phone widths). Saving and restoring a track's sound keeps working for every track, using
   the flattened `sounds`.
6. Tests:
   - `tests/instruments.test.ts`: `patchOctave` (export it from `toSong.ts` or move it to
     `instruments.ts`, your choice) gives -1 for `clean-electric`, `clean-guitar`, `string-bass`,
     0 for `guitar-wall`, `saw-lead`, `studio-kit`, 1 for `glockenspiel`; `patchFor` maps program
     30 to `guitar-wall` and 29 to `crunch-guitar`; `GUITAR_SOUNDS` includes `power-chords`;
     `soundGroupsFor` gives a drum track the 8 kits, a guitar `Guitars` first, a bass `Basses`
     first, a piano track its family first, no id twice across a track's groups, and every group id
     in `INSTRUMENTS`.
   - Converter cases on hand-built scores: a GM-27 guitar note E3 (52) is written an octave higher
     than before (`E4` in the song text, sounding E3) and a `crunch-guitar` track is unchanged; a
     piano track converts with `options.patches` set to `warm-pad`; a drum track with `rock-kit`
     writes `inst=bank:rock-kit`; an id not in a track's choices is ignored.
   - Update existing expectations that change.
7. Run the Acceptance commands and write the report.

## Acceptance

- `npm test` exits 0.
- `npm run typecheck` exits 0.
- `npm run build` exits 0.
- `npm run check:gp -- public/demo.gp` exits 0; same for `public/demo.gp5` and `public/demo.gpx`.
- With alphaTab's test files cloned outside the repo (`git clone --depth 1 --filter=blob:none
  --sparse https://github.com/CoderLine/alphaTab.git /tmp/alphatab && cd /tmp/alphatab && git
  sparse-checkout set packages/alphatab/test-data/guitarpro5 packages/alphatab/test-data/guitarpro7`):
  `npm run check:gp -- <dir>` exits 0 for both directories.
- `npm run check:balance -- public/demo.gp` runs to the end; include its output, and the output for
  `/tmp/alphatab/packages/alphatab/test-data/guitarpro7/serenade.gp`. If a flag appears that was not
  there before this change, report it (do not retune role targets in this run).
- `npm run check:browser` prints `browser check passed`, and so does
  `npm run check:browser -- /tmp/alphatab/packages/alphatab/test-data/guitarpro7/serenade.gp`.
- `git status --porcelain` shows no third-party Guitar Pro file and nothing from `/tmp`.

## Parallel work

None — do it sequentially.

## Constraints

- Do not commit, push, or switch branches.
- A step may touch a file outside **Files to touch** when it has to, but list every such file in
  the report under "outside the plan", one line each saying why.
- No new dependencies. Do not change anything under `node_modules/`.
- `src/gp/` and `src/convert/` stay free of the DOM and audio.
- Converted song text must parse with Toneweft's `parseSong()`; never build a `Song` by hand.
- Track ids must not depend on the chosen sound (they already come from the lane name; keep it so).
- Code style: TypeScript that Node runs with type stripping (no parameter properties, no enums,
  no namespaces), `.ts` import extensions, LF, UTF-8, 2-space indents, prose at 100 columns.
- The only checks to run are the Acceptance commands; don't write or run extra end-to-end tests,
  and don't run a script against a server or service the plan doesn't set up for it. If something
  outside Acceptance fails, note it in the report and finish.

## Out of scope

- Changing any Toneweft patch, renaming sounds, new sounds.
- Role-target or loudness retuning (report flags only).
- Tab view changes.

## If blocked

If a family group comes out empty for some track, leave it out. If the octave change pushes notes
of some file outside a role's range, the existing folding handles it; report the file if
`check:gp` warns more than before.
