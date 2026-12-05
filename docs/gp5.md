# Guitar Pro 3, 4 and 5 files, as Tabweft reads them

Arobas does not publish the format. This is what Tabweft relies on. It was learned from real files
and from open-source readers: [alphaTab](https://github.com/CoderLine/alphaTab)'s
`Gp3To5Importer`, [PyGuitarPro](https://github.com/Perlence/PyGuitarPro) and
[TuxGuitar](https://github.com/helge17/tuxguitar) (see the README's Credits). It was checked by
reading all of alphaTab's GP3, GP4 and GP5 test files to their last byte. `src/gp/gp5.ts`
implements it. Guitar Pro 7/8 files are described in [gpif.md](gpif.md).

## Basics

- The file is one stream of little-endian values: `byte`, `sbyte` (signed), `short` (int16) and
  `int` (int32). There is no container and no compression.
- Text is Windows-1252, in three kinds of string:
  - a fixed field: a length byte, then a field of fixed size whose first `length` bytes are the text
    (the version is a 30-byte field, a track name a 40-byte field);
  - an int string: an `int` length, then the text;
  - an int-byte string: an `int` holding the text length + 1, a length byte, then the text. Most
    strings are of this kind.
- The first field is the version, e.g. `FICHIER GUITAR PRO v5.10`, which Tabweft turns into a
  number (300, 400, 406, 500, 510). Each version adds fields to the one before. In the outline
  below, `[4+]` means version 4.00 and later, `[5+]` 5.00 and later, `[5.1]` 5.10 and later,
  and `[3-4]` only before 5.00.

## Layout

```text
version                   fixed string, 30 bytes
title, subtitle, artist, album, words, [5+] music, copyright, tab by, instructions   int-byte strings
notice                    int line count, then int-byte strings
[3-4] triplet feel        byte (the whole song)
[4+]  lyrics              int track, then 5 x (int start bar, int string)
[5.1] RSE master          19 bytes
[5+]  page setup          28 bytes, short flags, 10 int-byte strings (header/footer templates)
[5+]  tempo name          int-byte string
tempo                     int, quarter notes per minute
[5.1] hide tempo          byte
key                       [3-4] int; [5+] sbyte + 3 bytes (sharps positive, flats negative)
[4+]  octave              byte
MIDI channels             64 x (int program, 6 bytes volume/balance/chorus/reverb/phaser/tremolo, 2 blank)
[5+]  directions          19 shorts (coda, segno, fine, jumps: a bar number or -1), 4 bytes
bar count, track count    ints
master bars               one per bar
tracks                    one per track
bars                      for each master bar, for each track: one bar
```

### Master bar

`[5+]` A blank byte comes before every master bar but the first. Then a flags byte, and the fields
whose flag is set, in this order:

```text
0x01 numerator            byte   (otherwise the previous bar's)
0x02 denominator          byte
0x04 repeat start         -
0x08 repeat close         byte: [5+] the total number of plays; [3-4] the number of repeats
0x10 [3-4] ending         byte: the ending's number
0x20 marker               int-byte string + 4 bytes colour; Tabweft uses it as the section name
0x40 key change           sbyte accidentals, byte 1 for minor (otherwise the previous bar's)
[5+] if 0x01 or 0x02      4 bytes beam grouping
[5+] endings              byte: a bit per alternate ending; present even when 0x10 is clear
[5+] triplet feel         byte
```

A GP3/GP4 ending number `n` covers ending `n` and every lower ending that no earlier bar of the
same repeat has taken: bars marked 1, 2, 4 in turn get endings 1, 2, and 3+4.

### Track

`[5+]` One blank byte comes before the first track.

```text
flags                     byte: 0x01 drum track
name                      fixed string, 40 bytes
strings                   int count, then 7 ints of open-string MIDI pitches, highest string first
port, channel, effect channel   ints, 1-based; port and channel pick the MIDI channel for the program
frets, capo               ints
colour                    4 bytes
[5+]  settings            5 bytes, 24 bytes of clef and unknown fields, 16 bytes RSE instrument
[5.1] RSE                 4 bytes equalizer, 2 int-byte strings (effect, category)
```

A track is drums when flag 0x01 is set or its channel is 10. A drum note's fret is its General
MIDI drum number. Version 5.00 has no RSE equalizer bytes on the track (seen in the one 5.00 file
checked, which reads to its last byte that way).

### Bar, voice and beat

`[5+]` Each bar starts with a blank byte and holds two voices; GP3 and GP4 bars hold one. A voice
is an `int` beat count, then the beats. A beat:

```text
flags                     byte
0x40 status               byte: 0 an empty placeholder beat, 2 a rest
duration                  sbyte: -2 whole, -1 half, 0 quarter ... 4 sixty-fourth; flag 0x01 dots it
0x20 tuplet               int: the number of notes (3 means 3 in the time of 2, 5-7 in 4, 9-13 in 8)
                            Tabweft keeps the duration, dot and tuplet as the beat's written rhythm.
0x02 chord diagram        [5+] 107 bytes; [3-4] a format byte, then 106 (GP4) or 124 (GP3) bytes,
                          or for format 0: int-byte name, int first fret, and 6 ([4.06] 7) int frets
                          when the first fret is above 0
0x04 text                 int-byte string
0x08 beat effects         see below
0x10 mix table change     see below; Tabweft keeps its tempo
string flags              byte: bit 6 the highest string down to bit 0 the seventh; a note follows
                          for each bit set, highest string first
[5+] flags 2              short; 0x800 adds a byte
```

Empty placeholder beats are how GP5 fills an unused second voice. Tabweft leaves out a voice that
has only placeholders. Bars may hold less (or more) than their time signature, and the converter
fills the gap.

Beat effects are a flags byte and `[4+]` a second flags byte. 0x20 adds an sbyte for tap, slap or
pop (GP3: also an int tremolo-bar value). Flags 2 0x04 adds a tremolo bar laid out like a bend.
0x40 adds 2 bytes of stroke speeds. Flags 2 0x02 adds an sbyte pick stroke.

A mix table change: sbyte instrument, `[5+]` 16 bytes RSE, 6 sbytes (volume, balance, chorus,
reverb, phaser, tremolo; -1 means no change), `[5+]` an int-byte tempo name, an int tempo (-1 means
no change), then a transition byte for each value that changes and for the tempo, `[5.1]` a hide
tempo byte after the tempo's, `[4+]` a byte of apply-to-all-tracks flags, `[5+]` an sbyte wah, and
`[5.1]` two int-byte strings. A tempo change is placed at the beat's position in the bar, and the
same change on several tracks is kept once.

### Note

```text
flags                     byte: 0x02 heavy accent, 0x40 accent, 0x04 ghost note
0x20 type                 byte: 1 normal, 2 tied, 3 dead
0x01 [3-4] own duration   2 bytes
0x10 dynamic              sbyte: 1 ppp ... 8 fff; without it the note is forte
0x20 fret                 sbyte; a negative fret is a dead note
0x80 fingering            2 bytes
[5+] 0x01 duration %      8-byte float
[5+] flags 2              byte
0x08 note effects         see below
```

Pitch is the open string + capo + fret, as in GP7. A tied note continues the previous note on the
same string in the same voice: Tabweft takes that note's fret and marks it as the tie's origin.
A note with no fret (flag 0x20 clear) is not played.

Note effects are a flags byte and `[4+]` a second flags byte, then:

```text
0x01 bend                 byte type, int value, int point count, then per point: int position
                          (0-60), int value (hundredths of a whole tone, as in GPIF), byte vibrato
0x10 grace note           sbyte fret, sbyte dynamic, sbyte transition (1 slide, 3 hammer),
                          byte duration, [5+] byte flags (0x01 dead, 0x02 on the beat)
f2 0x04 tremolo picking   byte
f2 0x08 slide             sbyte: [5+] the same bits as GPIF's slide flags (1 shift, 2 legato,
                          4 out down, 8 out up, 16 in from below, 32 in from above);
                          [4] 1 shift, 2 legato, 3 out down, 4 out up, -1 in from below, -2 in from above
f2 0x10 harmonic          byte type; [5+] type 2 (artificial) adds 3 bytes, type 3 (tapped) 1
f2 0x20 trill             2 bytes
0x02 hammer-on/pull-off, 0x08 let ring, f2 0x01 staccato, f2 0x02 palm mute, f2 0x40 vibrato
```

GP3 has no second flags byte. There, 0x04 is a shift slide.

## End of file

The last bar ends the file. Most GP3 files and some GP4 files checked have 4 more zero bytes after
it, which Tabweft ignores.

## What Tabweft keeps

Tabweft turns a grace note into a grace beat next to its beat. GP5's grace flags byte says whether
it plays on the beat (0x02) or before it; GP3 and GP4 have no such flag and their graces play before
the beat, as the GPIF reader does for `BeforeBeat`. The transition byte joins a single grace note to
its main note with a hammer (3) or legato slide (1). A bend keeps every point: its position is
position / 60 through the note and its value is value / 50 semitones from the fretted pitch. Points
are sorted and the curve is extended to the note's start and end with the nearest point's value.
Grace notes have no bend. Note effects flag 0x08 is let ring: the note keeps sounding until its
string is played again.
