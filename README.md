# Tabweft

Open a Guitar Pro file in the browser and play it. Tabweft reads the file, converts it to a
[Toneweft](https://github.com/Old-GenS/toneweft) song (Toneweft's plain-text score format) and plays
it through Toneweft's synthesized instruments. It has no runtime dependencies besides Toneweft and
no audio assets, and files never leave your device.

Live: https://old-gens.github.io/tabweft/

## What it does

- Opens Guitar Pro 7 and 8 files (`.gp`) by file picker or drag and drop, plus a built-in example.
- Plays every track, with a track list to mute parts, a style picker (Toneweft's nine styles), a
  speed control from 25% to 150%, a seek bar showing the bar and section, and a bar loop.
- Shows the converted Toneweft song text and saves it as a `.song` file.

Guitar Pro 6 (`.gpx`) and Guitar Pro 3-5 (`.gp3`, `.gp4`, `.gp5`) files are recognised but not read
yet; the page says so and suggests saving the file as `.gp`.

### What carries over

Notes and chords from string and fret (with tuning and capo), rests, dotted notes, any tuplet,
ties, dynamics and accents (as velocity), palm mutes and dead notes (as staccato), bends and
legato or shift slides (as glides), repeats and alternate endings, simile marks, a pickup bar,
tempo and time-signature changes, multiple staves and voices (each its own track), and drums by
General MIDI number. Grace notes, vibrato, harmonics, let-ring, tremolo picking and lyrics are not
played; the page lists what was left out for each file.

The sound is Toneweft's synthesized instruments, not sampled guitars, and there is no tab view yet.

## How it works

```text
.gp file -> zip reader -> score.gpif (XML) -> GPIF reader -> score model -> converter -> Toneweft song text -> Toneweft engine
```

- `src/gp/` reads the file: a zip reader on the platform's `DecompressionStream`, a small XML
  reader, and the GPIF reader that fills a format-neutral model (`src/gp/model.ts`).
- `src/convert/` turns the model into Toneweft song text: repeats unrolled, positions snapped to a
  20-tick grid and spelled as Toneweft durations, a bank instrument and role picked per track.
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
node tools/make-demo.ts              # rebuild public/demo.gp, the example and test fixture
```

`check:browser` needs a Chromium-family browser (Edge, Chromium or Chrome; `BROWSER_PATH` picks
one). It runs muted and starts and stops its own server.

## Toneweft

Toneweft is installed from GitHub at a pinned commit, like the games that use it. To move to a
newer Toneweft, change the commit in `package.json`, run `npm install`, then `npm test`,
`npm run check:browser` and `npm run build`. Engine changes (a new guitar sound or technique) belong
in Toneweft as general features, not here.

## License

MIT. See [LICENSE](LICENSE).
