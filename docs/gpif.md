# Guitar Pro 7/8 files, as Tabweft reads them

Arobas does not publish the format. This is what Tabweft relies on, learned from real files and
from [alphaTab](https://github.com/CoderLine/alphaTab)'s `GpifParser` and
[TuxGuitar](https://github.com/helge17/tuxguitar) (see the README's Credits). `src/gp/gpif.ts`
implements it.

## Container

A `.gp` file is a zip archive (stored or deflate entries). The score is `Content/score.gpif`, UTF-8
XML. Other entries (`BinaryStylesheet`, `LayoutConfiguration`, `PartConfiguration`,
`Preferences.json`, `VERSION`, sometimes audio) are layout and playback settings Tabweft ignores.

Guitar Pro 6 (`.gpx`) files start with `BCFZ` or `BCFS`: the same GPIF score inside Arobas's own
compressed container. Tabweft recognises them and does not read them yet. Guitar Pro 3-5 files are
a different binary format, described in [gp5.md](gp5.md).

## Score layout

The root is `<GPIF>`. Parts refer to each other by id:

```text
MasterBars/MasterBar   one per bar: <Time>4/4</Time>, <Bars> = one bar id per staff of every track
Bars/Bar id            <Voices> = four voice ids, -1 for an unused voice; <SimileMark> optional
Voices/Voice id        <Beats> = beat ids in order
Beats/Beat id          <Rhythm ref>, <Notes> = note ids (none: a rest), <Dynamic>, <GraceNotes>
Notes/Note id          <Properties> (Fret, String, Midi, ...), <Tie>, <Accent>, <AntiAccent>
Rhythms/Rhythm id      <NoteValue>, <AugmentationDot count>, <PrimaryTuplet num den>
```

- `<MasterTrack><Tracks>` lists the track ids in order; a master bar's `<Bars>` walks the tracks in
  that order, one id per staff (`<Track><Staves><Staff>`), `-1` for none.
- `<MasterTrack><Anacrusis/>` marks the first bar as a pickup.
- Tempo is a `<MasterTrack><Automations><Automation>` with `<Type>Tempo</Type>`, `<Bar>` (0-based
  master bar), `<Position>` (0 to 1 in the bar), `<Linear>` and `<Value>` `"<bpm> <unit>"`, where
  unit 1 is an eighth, 2 a quarter, 3 a dotted quarter, 4 a half and 5 a dotted half.
- A master bar's `<Repeat start end count>` opens or closes a repeat (`count` is the total number
  of plays), `<AlternateEndings>` lists the endings it belongs to (`1 2`), `<Section>` has
  `<Letter>` and `<Text>`, and `<Key>` has `<AccidentalCount>` and `<Mode>`.
- `<SimileMark>` on a bar: `Simple` repeats the previous bar; `FirstOfDouble`/`SecondOfDouble`
  repeat the bar two back.

## Tracks

- `<InstrumentSet><Type>` names the instrument (`electricGuitar`, `steelGuitar`, `electricBass`,
  `drumKit`, ...). `<Sounds><Sound><MIDI><Program>` is the General MIDI program.
- `<Staves><Staff><Properties>` holds `Tuning` (`<Pitches>`, MIDI numbers, lowest string first) and
  `CapoFret`. GP6-style files put these properties on the track itself.
- A drum kit's articulations are `<InstrumentSet><Elements><Element><Articulations><Articulation>`;
  a drum note's `<InstrumentArticulation>` indexes that flat list, and the articulation's
  `<OutputMidiNumber>` is the General MIDI drum. The note's own `Midi` property is not the drum.

## Notes

- Pitch: `String` (0 is the lowest string, an index into the tuning) and `Fret`, counted from the
  capo, so the pitch is tuning + capo + fret. Checked against the `Midi` property on 556 notes in
  alphaTab's test files with no capo: all agree. Without string and fret, `Midi` (sounding MIDI),
  then `ConcertPitch` (`Step`, `Accidental`, `Octave`, where GPIF's octave is one above scientific
  pitch: Octave 3 F is MIDI 41).
- `<Tie origin destination>`: a destination note continues the previous note of the same pitch.
- Bends: `Bended`, then `BendOriginValue`, `BendMiddleValue`, `BendDestinationValue` (each
  `<Float>`, in hundredths of a whole tone: 100 is two semitones) and matching `...Offset` values.
- `Slide` `<Flags>`: 1 shift slide, 2 legato slide, 4 slide out down, 8 slide out up, 16 and 32
  slide in from below and above, 64 and 128 pick slides.
- `PalmMuted`, `Muted` (dead note), `HopoOrigin` (hammer-on or pull-off), each with `<Enable/>`.
- `<Accent>` flags: 1 staccato, 4 heavy accent, 8 accent, 16 tenuto. `<AntiAccent>Normal` is a ghost
  note.
- A beat's `<Dynamic>` is `PPP` to `FFF`; `<GraceNotes>` (`OnBeat`, `BeforeBeat`) marks a grace
  beat, which takes no time of its own in the bar.
