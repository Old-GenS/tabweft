# Tabweft

Open a Guitar Pro file in the browser and play it. Tabweft reads the file, converts it to a
[Toneweft](https://github.com/Old-GenS/toneweft) song (Toneweft's plain-text score format) and plays
it through Toneweft's synthesized instruments. It has no runtime dependencies besides Toneweft and
no audio assets, and files never leave your device.

Live: https://old-gens.github.io/tabweft/

## What it does

- Opens Guitar Pro 7 and 8 files (`.gp`) and Guitar Pro 3, 4, 5 and 6 files (`.gp3`, `.gp4`,
  `.gp5`, `.gpx`) by file picker or drag and drop, plus a built-in example.
- Plays every track in Toneweft's `studio` style, with a master volume, a track list to mute parts,
  set each track's volume and pick any pitched bank instrument for it (guitar and bass tracks keep
  their short list first, then every sound is grouped by Toneweft family; drum tracks pick a kit),
  a speed control from 25% to 150%, a seek bar showing the bar and section, and a bar loop. Volume,
  mute and sound choices are remembered in the browser for each file.
- Draws the chosen fretted track as tablature, nearly the full window width and tall enough to show
  the coming bars: string lines and fret numbers, bends as arrows, grace notes, palm-mute and
  let-ring marks, note rhythms with stems, beams and tuplets, bar numbers, sections, time
  signatures, repeats and endings, with a cursor that follows playback and keeps the current row
  near the top. A bar too wide for its row wraps onto as many rows as it needs. Click a bar to seek
  there.
- Shows the converted Toneweft song text and saves it as a `.song` file.

### What carries over

Notes and chords from string and fret (with tuning and capo), rests, dotted notes, any tuplet,
ties, dynamics and accents (as velocity), palm mutes and dead notes (as staccato), bends as linear
glides between their points, exact to the cent, on single notes and chords, legato or shift slides
(as glides), grace notes (before or on the beat, with a hammer or slide joining them to the main
note), let-ring notes (they keep sounding until their string is played again, up to a whole note),
repeats and alternate endings, simile marks, a pickup bar, tempo and time-signature changes,
multiple staves and voices (each its own track), and drums by General MIDI number. A bar with more
notes than its time signature plays in full as extra bars of the same length. Vibrato, harmonics,
tremolo picking and lyrics are not played; the page lists what was left out for each file.

The sound is Toneweft's synthesized instruments, not sampled guitars. The guitars, basses and piano are
measured from free recordings and rebuilt from those numbers on the browser's audio thread (an
AudioWorklet, so the page needs HTTPS or localhost; on plain http they fall back to oscillators).

## How it works

```text
.gp file       -> zip reader --------> score.gpif (XML) -> GPIF reader -+
.gpx file      -> BCFZ/BCFS reader --> score.gpif (XML) -> GPIF reader -+
.gp3/.gp4/.gp5 -> GP3-5 binary reader ----------------------------------+-> score model -> converter -> Toneweft song text -> Toneweft engine
```

- `src/gp/` reads the file into a format-neutral model (`src/gp/model.ts`). Guitar Pro 7/8: a zip
  reader on the platform's `DecompressionStream`, a small XML reader and the GPIF reader
  ([docs/gpif.md](docs/gpif.md)). Guitar Pro 6: a BCFZ/BCFS reader for the same GPIF XML. Guitar
  Pro 3-5: a byte reader and the binary reader ([docs/gp5.md](docs/gp5.md)).
- `src/convert/` turns the model into Toneweft song text: repeats unrolled, positions snapped to a
  20-tick grid and spelled as Toneweft durations, a bank instrument and role picked per track, and
  each track on its own Toneweft layer so the page can fade it.
- Default track volumes come from Toneweft's `PATCH_LOUDNESS` table: every bank instrument's
  playing loudness, measured with BS.1770-4 gated loudness. The converter sets each track's `vol=`
  from it, so a part keeps its planned level whatever Sound is chosen.
- `src/ui/tabLayout.ts` turns a staff's bars into rows of tablature in pure code (no DOM), and
  `src/ui/tab.ts` draws those rows as SVG and moves the playback cursor.
- `src/main.ts` is the page. A change of speed or track sound converts the file again and reloads
  the song at the same place; volume and mute are applied to the running engine from its layers.

The song text is the boundary between the importer and the engine, so any conversion can be read,
checked with Toneweft's own tools (`npx toneweft check`, `npx toneweft balance`) and saved.

### How default volumes are chosen

A track's default `vol=` comes from the measured loudness of its bank instrument and its role. The
lead sits at a reference level, chords 2 dB under it, bass 7 dB under it, drums 1 dB under it, and
the other pitched roles 4 dB under it (the lead's reference is -27 LUFS at the track). Because
`vol=` is a linear gain, the value is `10^((target - measured) / 20)`. A quiet instrument that needs
more than 1 is written as `vol=1 vol.studio=<gain>` (Toneweft allows up to 4 there), so every sound
in a Sound menu reaches its target. The measured loudness is Toneweft's `PATCH_LOUDNESS` (made by
its `npm run patch-levels`, ported from Drumline Radio), and `npm run check:balance` runs Toneweft's
balance check on a converted file, so the defaults are checked with the same numbers Toneweft's
own tools report.

## Commands

```bash
npm install
npm run dev                          # the page
npm test                             # unit tests
npm run typecheck
npm run build                        # typecheck + production build in dist/
npm run check:gp -- <folder|file>    # convert Guitar Pro files and parse the results with Toneweft
npm run check:gp -- <folder> --write tmp/out   # ... and save each conversion as a .song file
npm run check:balance -- <file>      # convert a file and run Toneweft's balance check on it
npm run check:browser                # headless browser check of the page with the example
npm run check:browser -- song.gp     # ... with your own file
node tools/make-demo.ts              # rebuild public/demo.gp, demo.gp5 and demo.gpx, the example and test fixtures
```

`check:browser` needs a Chromium-family browser (Edge, Chromium or Chrome; `BROWSER_PATH` picks
one). It runs muted and starts and stops its own server.

## Toneweft

Toneweft is installed from npm at an exact version. To move to a newer Toneweft, run
`npm install --save-exact toneweft@<version>`, then `npm test`,
`npm run check:balance -- public/demo.gp`, `npm run check:browser` and `npm run build`. Engine
changes (a new guitar sound or technique) belong in Toneweft as general features, not here.

## Credits

Guitar Pro is a product of Arobas Music, which does not publish its file formats. Tabweft's readers
are our own code. We could write them thanks to these open-source projects, whose authors worked
out the formats and shared what they found:

- [alphaTab](https://github.com/CoderLine/alphaTab) (MPL-2.0), by Daniel Kuschny and contributors.
  Its GPIF parser and GP3-5 importer were the main reference for those readers, and its
  `GpxFileSystem` was the reference for the GP6 container (read, not copied). Its test files are
  what Tabweft is checked against locally: all of its GP3, GP4, GP5, GP6 and GP7 test scores
  convert and play. They are not part of this repository.
- [PyGuitarPro](https://github.com/Perlence/PyGuitarPro) (LGPL-3.0), whose reader for the GP3-5
  binary format was a second reference for how the versions differ.
- [TuxGuitar](https://github.com/helge17/tuxguitar) (LGPL-2.1), the open-source tablature editor,
  whose Guitar Pro importers were consulted for the GPIF layout.

Built with [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/) and
[Vitest](https://vitest.dev/). The sound is [Toneweft](https://github.com/Old-GenS/toneweft), and
the default track volumes are measured with Toneweft's own balance and gated-loudness tools.
What we learned about the formats is written up in [docs/gpif.md](docs/gpif.md) and
[docs/gp5.md](docs/gp5.md) for anyone doing the same.

## License

MIT. See [LICENSE](LICENSE).
