# Tabweft

Open a Guitar Pro file in the browser and play it. Tabweft reads the file, converts it to a
[Toneweft](https://github.com/Old-GenS/toneweft) song (Toneweft's plain-text score format) and plays
it through Toneweft's synthesized instruments. It has no runtime dependencies besides Toneweft and
no audio assets, and files never leave your device.

Live: https://old-gens.github.io/tabweft/

## What it does

- Opens Guitar Pro 7 and 8 files (`.gp`) and Guitar Pro 3, 4, 5 and 6 files (`.gp3`, `.gp4`,
  `.gp5`, `.gpx`) by file picker or drag and drop, plus a built-in example.
- Plays every track, with a track list to mute parts, a style picker (Toneweft's nine styles), a
  speed control from 25% to 150%, a seek bar showing the bar and section, and a bar loop.
- Draws the chosen fretted track as tablature: string lines and fret numbers, bar numbers, sections,
  time signatures, repeats and endings, with a cursor that follows playback and scrolls to keep it
  in view. Click a bar to seek there.
- Shows the converted Toneweft song text and saves it as a `.song` file.

### What carries over

Notes and chords from string and fret (with tuning and capo), rests, dotted notes, any tuplet,
ties, dynamics and accents (as velocity), palm mutes and dead notes (as staccato), bends and
legato or shift slides (as glides), repeats and alternate endings, simile marks, a pickup bar,
tempo and time-signature changes, multiple staves and voices (each its own track), and drums by
General MIDI number. Grace notes, vibrato, harmonics, let-ring, tremolo picking and lyrics are not
played; the page lists what was left out for each file.

The sound is Toneweft's synthesized instruments, not sampled guitars.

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
  20-tick grid and spelled as Toneweft durations, a bank instrument and role picked per track.
- `src/ui/tabLayout.ts` turns a staff's bars into rows of tablature in pure code (no DOM), and
  `src/ui/tab.ts` draws those rows as SVG and moves the playback cursor.
- `src/main.ts` is the page. Muting a track or changing the speed converts the file again and
  reloads the song at the same place.

The song text is the boundary between the importer and the engine, so any conversion can be read,
checked with Toneweft's own tools (`npx toneweft check`, `npx toneweft balance`) and saved.

## Commands

```bash
npm install
npm run dev                          # the page
npm test                             # unit tests
npm run typecheck
npm run build                        # typecheck + production build in dist/
npm run check:gp -- <folder|file>    # convert Guitar Pro files and parse the results with Toneweft
npm run check:gp -- <folder> --write tmp/out   # ... and save each conversion as a .song file
npm run check:browser                # headless browser check of the page with the example
npm run check:browser -- song.gp     # ... with your own file
node tools/make-demo.ts              # rebuild public/demo.gp, demo.gp5 and demo.gpx, the example and test fixtures
```

`check:browser` needs a Chromium-family browser (Edge, Chromium or Chrome; `BROWSER_PATH` picks
one). It runs muted and starts and stops its own server.

## Toneweft

Toneweft is installed from GitHub at a pinned commit, like the games that use it. To move to a
newer Toneweft, change the commit in `package.json`, run `npm install`, then `npm test`,
`npm run check:browser` and `npm run build`. Engine changes (a new guitar sound or technique) belong
in Toneweft as general features, not here.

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
[Vitest](https://vitest.dev/). The sound is [Toneweft](https://github.com/Old-GenS/toneweft).
What we learned about the formats is written up in [docs/gpif.md](docs/gpif.md) and
[docs/gp5.md](docs/gp5.md) for anyone doing the same.

## License

MIT. See [LICENSE](LICENSE).
