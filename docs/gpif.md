# Guitar Pro 7/8 files, as Tabweft reads them

Arobas does not publish the format. This is what Tabweft relies on, learned from real files and
from [alphaTab](https://github.com/CoderLine/alphaTab)'s `GpifParser` and
[TuxGuitar](https://github.com/helge17/tuxguitar) (see the README's Credits). `src/gp/gpif.ts`
implements it.

## Container

A `.gp` file is a zip archive (stored or deflate entries). The score is `Content/score.gpif`, UTF-8
XML. Other entries (`BinaryStylesheet`, `LayoutConfiguration`, `PartConfiguration`,
`Preferences.json`, `VERSION`, sometimes audio) are layout and playback settings Tabweft ignores.

Guitar Pro 6 (`.gpx`) files use Arobas's own container, either `BCFZ` (compressed) or `BCFS`
(uncompressed). A `BCFS` image is a 4-byte header followed by 0x1000-byte sectors; sector 0 is
unused. A sector whose first int32 is 2 is a file entry: a null-terminated name at entry offset 4,
the file size (int32) at 0x8C, and from 0x94 a list of int32 sector indexes ended by 0. The file's
bytes are those sectors concatenated and cut to the file size. `BCFZ` is the 4-byte header, an
int32 expected length, then a bit stream (bits read most significant first within each byte). A 1
flag is a back-reference: a 4-bit word size, then an offset and size of that many bits each, read
least significant bit first, copying that many bytes back from the end of the output (byte by byte,
so an overlapping copy works). A 0 flag is a literal run: a 2-bit reversed size, then that many
bytes. The result is the BCFS image, whose `score.gpif` is the same UTF-8 GPIF XML. Guitar Pro 3-5
files are a different binary format, described in [gp5.md](gp5.md).

## Score layout

The root is `<GPIF>`. Parts refer to each other by id:

```text
MasterBars/MasterBar   one per bar: <Time>4/4</Time>, <Bars> = one bar id per staff of every track
Bars/Bar id            <Voices> = four voice ids, -1 for an unused voice; <SimileMark> optional
Voices/Voice id        <Beats> = beat ids in order
Beats/Beat id          <Rhythm ref>, <Notes> = note ids (none: a rest), <Dynamic>, <GraceNotes>
Notes/Note id          <Properties> (Fret, String, Midi, ...), <Tie>, <Accent>, <AntiAccent>, <LetRing>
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
- A beat's written rhythm is `<Rhythm>`: `<NoteValue>` (Whole through 256th, so 1 to 256),
  `<AugmentationDot count>` and `<PrimaryTuplet num den>`. Tabweft keeps those for the tab view.

## Tracks

- `<InstrumentSet><Type>` names the instrument (`electricGuitar`, `steelGuitar`, `electricBass`,
  `drumKit`, ...). `<Sounds><Sound><MIDI><Program>` is the General MIDI program.
- `<Staves><Staff><Properties>` holds `Tuning` (`<Pitches>`, MIDI numbers, lowest string first) and
  `CapoFret`. GP6-style files put these properties on the track itself.
- A drum kit's articulations are `<InstrumentSet><Elements><Element><Articulations><Articulation>`;
  a drum note's `<InstrumentArticulation>` indexes that flat list, and the articulation's
  `<OutputMidiNumber>` is the General MIDI drum. The note's own `Midi` property is not the drum.

## Guitar Pro 6 differences

GP6 writes the same `score.gpif` layout with these differences, all read by `src/gp/gpif.ts`:

- A track has `<GeneralMidi>` with `<Program>` and `<PrimaryChannel>` instead of `<Sounds>` and
  `<MidiConnection>`. The reader takes the channel from either, and a track is drums when its
  instrument type is a drum kit, its channel is 9, its `GeneralMidi` table is `Percussion`, or its
  `<Instrument ref>` names a drum kit (`d-kit`).
- `Tuning` and `CapoFret` are properties of the track rather than each staff.
- A GP6 drum track has no `<InstrumentSet>`/`<Elements>`. Its notes name an `Element` and a
  `Variation` instead of an articulation index. The table in `gpif.ts` maps those to General MIDI
  drums. Its element names and variations follow alphaTab's GP6 mapping; where GP6 has no separate
  General MIDI drum the element's main hit is used. A note's own `Midi` property is the fallback.

## Notes

- Pitch: `String` (0 is the lowest string, an index into the tuning) and `Fret`, counted from the
  capo, so the pitch is tuning + capo + fret. Checked against the `Midi` property on 556 notes in
  alphaTab's test files with no capo: all agree. Without string and fret, `Midi` (sounding MIDI),
  then `ConcertPitch` (`Step`, `Accidental`, `Octave`, where GPIF's octave is one above scientific
  pitch: Octave 3 F is MIDI 41).
- `<Tie origin destination>`: a destination note continues the previous note of the same pitch.
- Bends: `Bended`, then `BendOriginValue`, `BendMiddleValue`, `BendDestinationValue` (each
  `<Float>`, in hundredths of a whole tone: 100 is two semitones) and matching `...Offset` values.
  The reader keeps every point: the origin at `BendOriginOffset` (default 0), the middle value at
  `BendMiddleOffset1` and `BendMiddleOffset2` when present (a plateau between them, or at 50% when
  the middle value has no offset), and the destination at `BendDestinationOffset` (default 100).
  Offsets are percentages of the note, so a point is at offset / 100 through the note and its value
  is value / 50 semitones from the fretted pitch. The model sorts the points and extends the curve
  to the note's start and end with the nearest point's value.
- `Slide` `<Flags>`: 1 shift slide, 2 legato slide, 4 slide out down, 8 slide out up, 16 and 32
  slide in from below and above, 64 and 128 pick slides.
- `PalmMuted`, `Muted` (dead note), `HopoOrigin` (hammer-on or pull-off), each with `<Enable/>`.
- `<Accent>` flags: 1 staccato, 4 heavy accent, 8 accent, 16 tenuto. `<AntiAccent>Normal` is a ghost
  note.
- A beat's `<Dynamic>` is `PPP` to `FFF`; `<GraceNotes>` marks a grace beat, which takes no time of
  its own in the bar. Its text is `OnBeat` (played on the beat, taking time from the main note) or
  `BeforeBeat` (played just before it, taking time from the note before).
- `<LetRing />` as a child of a note means the note keeps sounding until its string is played again.
  It is a note element, not a property.
- A grace note's transition to its main note is on that grace note itself, in the usual note
  properties: `HopoOrigin` for a hammer-on or pull-off, or `Slide` flag 2 for a legato slide. GPIF
  has no separate transition field, and a bend transition on a grace note is not used.
