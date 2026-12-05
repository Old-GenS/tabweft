// Writes public/demo.gp, public/demo.gp5 and public/demo.gpx: a short original riff as a Guitar
// Pro 7 file, a Guitar Pro 5 file and a Guitar Pro 6 file, all built from scratch here. demo.gp is
// the page's example file; all three are the tests' fixtures, and the tests check that they read
// to the same notes. The riff exercises what the importer handles: three tracks (guitar, bass,
// drums), palm mutes, a grace note with a hammer, a let-ring arpeggio, bends on a single note and a
// chord, a legato slide, a tie, a chord, triplets, a repeat with two alternate endings, a tempo
// change and two sections.
//   node tools/make-demo.ts [out folder]
import { writeFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';

type Fret = [string: number, fret: number];
interface BeatSpec {
  notes: Fret[];
  value: 'Whole' | 'Half' | 'Quarter' | 'Eighth' | '16th';
  triplet?: boolean;
  dynamic?: string;
  palmMute?: boolean;
  /** Bend points as [position in the note, value]; 100 is a whole tone. */
  bend?: [pos: number, value: number][];
  /** Per-note bend points, in the same order as `notes`; null leaves that note unbent. */
  bends?: ([pos: number, value: number][] | null)[];
  slide?: boolean;
  tieOrigin?: boolean;
  tieDestination?: boolean;
  /** A grace note just before this beat, joined to it with a hammer. */
  grace?: { value: 'Eighth' | '16th'; string: number; fret: number; hammer?: boolean };
  /** The notes keep sounding until their strings are played again. */
  letRing?: boolean;
  drums?: number[]; // articulation indexes, for the drum track
}

const b = (value: BeatSpec['value'], notes: Fret[] = [], extra: Partial<BeatSpec> = {}): BeatSpec => ({ value, notes, ...extra });
const pm = { palmMute: true };

// Guitar in standard tuning (string 0 is the low E), bars 1-8 in written order.
const guitar: BeatSpec[][] = [
  [b('Eighth', [[0, 0]], pm), b('Eighth', [[0, 0]], { ...pm, grace: { value: '16th', string: 0, fret: 2, hammer: true } }), b('Eighth', [[0, 3]]), b('Eighth', [[1, 0]]), b('Quarter', [[1, 2]]), b('Eighth', [[1, 0]]), b('Eighth', [[0, 3]])],
  [b('Eighth', [[1, 3]], pm), b('Eighth', [[1, 3]], pm), b('Eighth', [[2, 2]]), b('Eighth', [[2, 0]]), b('Quarter', [[3, 2]], { bend: [[0, 0], [0.3, 100], [1, 100]] }), b('Quarter', [[2, 2]])],
  [b('Quarter', [[3, 0]]), b('Quarter', [[3, 2]], { slide: true }), b('Quarter', [[3, 4]]), b('Eighth', [[2, 5]]), b('Eighth', [[2, 2]])],
  [b('Half', [[2, 0]], { tieOrigin: true }), b('Quarter', [[2, 0]], { tieDestination: true }), b('Quarter')],
  [b('Half', [[2, 0], [3, 2], [4, 3], [5, 2]], { dynamic: 'F' }),
    b('Eighth', [[3, 2]], { letRing: true }), b('Eighth', [[4, 3]], { letRing: true }), b('Eighth', [[5, 2]], { letRing: true })],
  [b('Half', [[1, 2]], { tieOrigin: true, bend: [[0, 0], [0.3, 100], [1, 100]] }), b('Quarter', [[1, 2]], { tieDestination: true }), b('Quarter', [[1, 2]], { bend: [[0, 0], [0.3, 100], [0.7, 0], [1, 0]] })],
  [b('Eighth', [[4, 0]], { triplet: true }), b('Eighth', [[4, 3]], { triplet: true }), b('Eighth', [[4, 5]], { triplet: true }),
    b('Eighth', [[5, 3]], { triplet: true }), b('Eighth', [[5, 5]], { triplet: true }), b('Eighth', [[5, 3]], { triplet: true }), b('Half', [[5, 0]])],
  [b('Quarter', [[5, 0]]), b('Quarter', [[4, 3]]), b('Quarter', [[4, 0]]), b('Quarter', [[3, 2]])],
  [b('Half', [[2, 2], [3, 2]], { bends: [[[0, 0], [0.3, 100], [1, 100]], null] }), b('Half')],
  [b('Whole', [[0, 0], [1, 2], [2, 2], [3, 0], [4, 0], [5, 0]], { dynamic: 'MP' })],
];

// Bass (E A D G), roots in quarters.
const root = (s: number, f: number): BeatSpec[] => Array.from({ length: 4 }, () => b('Quarter', [[s, f]]));
const bass: BeatSpec[][] = [root(0, 0), root(1, 3), root(0, 3), root(2, 0), root(2, 0), root(0, 0), root(1, 3), root(1, 0), root(0, 3), [b('Whole', [[0, 0]])]];

// Drums: articulation 0 kick, 1 snare, 2 closed hi-hat, 3 crash.
const groove = (): BeatSpec[] => Array.from({ length: 8 }, (_, i) =>
  b('Eighth', [], { drums: [2, ...(i === 0 || i === 4 ? [0] : []), ...(i === 2 || i === 6 ? [1] : [])] }));
const drums: BeatSpec[][] = [groove(), groove(), groove(), groove(), groove(), groove(), groove(), groove(), groove(), [b('Whole', [], { drums: [0, 3] })]];

const ARTICULATIONS = [['Kick (hit)', 36], ['Snare (hit)', 38], ['Hi-Hat (closed)', 42], ['Crash (hit)', 49]] as const;
// The GP6 Element/Variation pairs for the same four drum hits, in articulation order.
const GP6_DRUM_ARTICULATIONS = [[0, 0], [1, 0], [10, 0], [13, 0]] as const;

// ---------------------------------------------------------------------------------- GPIF writer
const rhythms: string[] = [];
const rhythmIds = new Map<string, number>();
const beatsXml: string[] = [];
const notesXml: string[] = [];
const voicesXml: string[] = [];
const barsXml: string[] = [];
let gp6Notes = false;

function rhythm(value: string, triplet: boolean): number {
  const key = `${value}${triplet ? 't' : ''}`;
  if (!rhythmIds.has(key)) {
    rhythmIds.set(key, rhythms.length);
    rhythms.push(`<Rhythm id="${rhythms.length}"><NoteValue>${value}</NoteValue>${triplet ? '<PrimaryTuplet num="3" den="2" />' : ''}</Rhythm>`);
  }
  return rhythmIds.get(key)!;
}

function bar(beats: BeatSpec[], tuning: number[] | null): number {
  const beatIds = beats.flatMap((spec) => {
    const noteIds: number[] = [];
    let graceId: number | null = null;
    if (spec.grace) {
      const g = spec.grace;
      const props = [
        `<Property name="Fret"><Fret>${g.fret}</Fret></Property>`,
        `<Property name="String"><String>${g.string}</String></Property>`,
        `<Property name="Midi"><Number>${(tuning?.[g.string] ?? 0) + g.fret}</Number></Property>`,
      ];
      if (g.hammer) props.push('<Property name="HopoOrigin"><Enable /></Property>');
      const noteId = notesXml.length;
      notesXml.push(`<Note id="${noteId}"><InstrumentArticulation>0</InstrumentArticulation><Properties>${props.join('')}</Properties></Note>`);
      graceId = beatsXml.length;
      beatsXml.push(`<Beat id="${graceId}"><GraceNotes>BeforeBeat</GraceNotes><Dynamic>MF</Dynamic><Rhythm ref="${rhythm(g.value, false)}" /><Notes>${noteId}</Notes></Beat>`);
    }
    if (spec.drums) {
      for (const art of spec.drums) {
        noteIds.push(notesXml.length);
        if (gp6Notes) {
          const [element, variation] = GP6_DRUM_ARTICULATIONS[art];
          notesXml.push(`<Note id="${notesXml.length}"><Properties><Property name="Element"><Element>${element}</Element></Property><Property name="Variation"><Variation>${variation}</Variation></Property></Properties></Note>`);
        } else {
          notesXml.push(`<Note id="${notesXml.length}"><InstrumentArticulation>${art}</InstrumentArticulation><Properties /></Note>`);
        }
      }
    }
    spec.notes.forEach(([string, fret], noteIndex) => {
      const bendPoints = spec.bends ? spec.bends[noteIndex] : spec.bend;
      const props = [
        `<Property name="Fret"><Fret>${fret}</Fret></Property>`,
        `<Property name="String"><String>${string}</String></Property>`,
        `<Property name="Midi"><Number>${(tuning?.[string] ?? 0) + fret}</Number></Property>`,
      ];
      if (spec.palmMute) props.push('<Property name="PalmMuted"><Enable /></Property>');
      if (spec.slide) props.push('<Property name="Slide"><Flags>2</Flags></Property>');
      if (bendPoints) {
        // GPIF holds up to three values. A trailing plateau becomes the destination's offset, so
        // "full bend by 30%, then held" is origin 0 and destination 100 at offset 30 with no middle.
        let points = [...bendPoints].sort((a, b) => a[0] - b[0]);
        const last = points[points.length - 1][1];
        while (points.length > 1 && points[points.length - 2][1] === last) points.pop();
        const [origin, destination] = [points[0], points[points.length - 1]];
        const middles = points.slice(1, -1);
        props.push('<Property name="Bended"><Enable /></Property>');
        props.push(`<Property name="BendOriginValue"><Float>${origin[1]}</Float></Property>`);
        props.push(`<Property name="BendOriginOffset"><Float>${Math.round(origin[0] * 100)}</Float></Property>`);
        if (middles.length) {
          props.push(`<Property name="BendMiddleValue"><Float>${middles[0][1]}</Float></Property>`);
          props.push(`<Property name="BendMiddleOffset1"><Float>${Math.round(middles[0][0] * 100)}</Float></Property>`);
          if (middles.length > 1) {
            props.push(`<Property name="BendMiddleOffset2"><Float>${Math.round(middles[1][0] * 100)}</Float></Property>`);
          }
        }
        props.push(`<Property name="BendDestinationValue"><Float>${destination[1]}</Float></Property>`);
        props.push(`<Property name="BendDestinationOffset"><Float>${Math.round(destination[0] * 100)}</Float></Property>`);
      }
      const tie = spec.tieOrigin || spec.tieDestination
        ? `<Tie origin="${spec.tieOrigin ? 'true' : 'false'}" destination="${spec.tieDestination ? 'true' : 'false'}" />`
        : '';
      noteIds.push(notesXml.length);
      const ring = spec.letRing ? '<LetRing />' : '';
      notesXml.push(`<Note id="${notesXml.length}">${tie}${ring}<InstrumentArticulation>0</InstrumentArticulation><Properties>${props.join('')}</Properties></Note>`);
    });
    const id = beatsXml.length;
    beatsXml.push(`<Beat id="${id}"><Dynamic>${spec.dynamic ?? 'MF'}</Dynamic><Rhythm ref="${rhythm(spec.value, spec.triplet ?? false)}" />${noteIds.length ? `<Notes>${noteIds.join(' ')}</Notes>` : ''}</Beat>`);
    return graceId === null ? [id] : [graceId, id];
  });
  const voice = voicesXml.length;
  voicesXml.push(`<Voice id="${voice}"><Beats>${beatIds.join(' ')}</Beats></Voice>`);
  const id = barsXml.length;
  barsXml.push(`<Bar id="${id}"><Clef>G2</Clef><Voices>${voice} -1 -1 -1</Voices></Bar>`);
  return id;
}

const GUITAR_TUNING = [40, 45, 50, 55, 59, 64];
const BASS_TUNING = [28, 33, 38, 43];
const parts = [
  { bars: guitar, tuning: GUITAR_TUNING },
  { bars: bass, tuning: BASS_TUNING },
  { bars: drums, tuning: null },
];

const staff = (tuning: number[]) => `<Staves><Staff><Properties><Property name="CapoFret"><Fret>0</Fret></Property><Property name="Tuning"><Pitches>${tuning.join(' ')}</Pitches></Property></Properties></Staff></Staves>`;
const tempo = (barIndex: number, bpm: number) => `<Automation><Type>Tempo</Type><Linear>false</Linear><Bar>${barIndex}</Bar><Position>0</Position><Visible>true</Visible><Value>${bpm} 2</Value></Automation>`;

const gp7Tracks = [
  `<Track id="0"><Name><![CDATA[Clean Guitar]]></Name><InstrumentSet><Name>Electric Guitar</Name><Type>electricGuitar</Type></InstrumentSet>${staff(GUITAR_TUNING)}<Sounds><Sound><MIDI><LSB>0</LSB><MSB>0</MSB><Program>27</Program></MIDI></Sound></Sounds><MidiConnection><PrimaryChannel>0</PrimaryChannel></MidiConnection></Track>`,
  `<Track id="1"><Name><![CDATA[Bass]]></Name><InstrumentSet><Name>Electric Bass</Name><Type>electricBass</Type></InstrumentSet>${staff(BASS_TUNING)}<Sounds><Sound><MIDI><LSB>0</LSB><MSB>0</MSB><Program>33</Program></MIDI></Sound></Sounds><MidiConnection><PrimaryChannel>2</PrimaryChannel></MidiConnection></Track>`,
  `<Track id="2"><Name><![CDATA[Drums]]></Name><InstrumentSet><Name>Drums</Name><Type>drumKit</Type><Elements><Element><Name>Kit</Name><Type>kit</Type><Articulations>${ARTICULATIONS.map(([name, midi]) => `<Articulation><Name>${name}</Name><OutputMidiNumber>${midi}</OutputMidiNumber></Articulation>`).join('')}</Articulations></Element></Elements></InstrumentSet><MidiConnection><PrimaryChannel>9</PrimaryChannel></MidiConnection></Track>`,
].join('\n');

// GP6 keeps tuning and capo in the track's own Properties and names the MIDI program in
// GeneralMidi. A drum kit is just a track on channel 9 with no InstrumentSet.
const gp6Properties = (tuning: number[]) => `<Properties><Property name="Tuning"><Pitches>${tuning.join(' ')}</Pitches></Property><Property name="CapoFret"><Fret>0</Fret></Property></Properties>`;
const gp6Tracks = [
  `<Track id="0"><Name><![CDATA[Clean Guitar]]></Name><Instrument ref="s-gtr6" /><GeneralMidi table="Instrument"><Program>27</Program><Port>0</Port><PrimaryChannel>0</PrimaryChannel></GeneralMidi>${gp6Properties(GUITAR_TUNING)}</Track>`,
  `<Track id="1"><Name><![CDATA[Bass]]></Name><Instrument ref="a-bass4" /><GeneralMidi table="Instrument"><Program>33</Program><Port>0</Port><PrimaryChannel>2</PrimaryChannel></GeneralMidi>${gp6Properties(BASS_TUNING)}</Track>`,
  `<Track id="2"><Name><![CDATA[Drums]]></Name><GeneralMidi table="Percussion"><Port>0</Port><PrimaryChannel>9</PrimaryChannel></GeneralMidi></Track>`,
].join('\n');

function buildScore(gp6: boolean): string {
  gp6Notes = gp6;
  rhythms.length = 0;
  rhythmIds.clear();
  beatsXml.length = 0;
  notesXml.length = 0;
  voicesXml.length = 0;
  barsXml.length = 0;
  const masterBars = guitar.map((_, m) => {
    const ids = parts.map((p) => bar(p.bars[m], p.tuning));
    const extra: string[] = [];
    if (m === 0) extra.push('<Section><Letter>A</Letter><Text>Riff</Text></Section><Repeat start="true" end="false" count="0" />');
    if (m === 3) extra.push('<Repeat start="false" end="true" count="2" /><AlternateEndings>1</AlternateEndings>');
    if (m === 4) extra.push('<AlternateEndings>2</AlternateEndings>');
    if (m === 7) extra.push('<Section><Letter>B</Letter><Text>Outro</Text></Section>');
    return `<MasterBar><Key><AccidentalCount>1</AccidentalCount><Mode>Minor</Mode></Key><Time>4/4</Time>${extra.join('')}<Bars>${ids.join(' ')}</Bars></MasterBar>`;
  });
  const tracks = gp6 ? gp6Tracks : gp7Tracks;
  return `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
<GPVersion>${gp6 ? 6 : 7}</GPVersion>
<Score><Title><![CDATA[Tabweft Demo]]></Title><Artist><![CDATA[Tabweft]]></Artist></Score>
<MasterTrack><Tracks>0 1 2</Tracks><Automations>${tempo(0, 100)}${tempo(7, 88)}</Automations></MasterTrack>
<Tracks>
${tracks}
</Tracks>
<MasterBars>${masterBars.join('\n')}</MasterBars>
<Bars>${barsXml.join('\n')}</Bars>
<Voices>${voicesXml.join('\n')}</Voices>
<Beats>${beatsXml.join('\n')}</Beats>
<Notes>${notesXml.join('\n')}</Notes>
<Rhythms>${rhythms.join('\n')}</Rhythms>
</GPIF>
`;
}

const gpif = buildScore(false);
const gp6Gpif = buildScore(true);

// ------------------------------------------------------------------------------------ zip writer
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files: [string, Uint8Array][]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name);
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const centralSize = centrals.reduce((s, x) => s + x.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

// ------------------------------------------------------------------------------------ GP5 writer
// Guitar Pro 5.10, laid out as docs/gp5.md describes; only what the riff needs is written, and
// every other field gets its empty value.
class Out {
  parts: number[] = [];
  u8(...v: number[]) { for (const x of v) this.parts.push(x & 0xff); return this; }
  i16(v: number) { return this.u8(v, v >> 8); }
  i32(v: number) { return this.u8(v, v >> 8, v >> 16, v >> 24); }
  zeros(n: number) { return this.u8(...new Array(n).fill(0)); }
  /** An int32 field size, a length byte, then the text. */
  str(text: string) { const b = Buffer.from(text, 'latin1'); this.i32(b.length + 1).u8(b.length); return this.u8(...b); }
  /** A length byte and a fixed-size field. */
  fixed(text: string, size: number) { const b = Buffer.from(text, 'latin1'); this.u8(b.length).u8(...b); return this.zeros(size - b.length); }
}

const DURATION: Record<BeatSpec['value'], number> = { Whole: -2, Half: -1, Quarter: 0, Eighth: 1, '16th': 2 };
const VELOCITY: Record<string, number> = { PPP: 1, PP: 2, P: 3, MP: 4, MF: 5, F: 6, FF: 7, FFF: 8 };

function gp5(): Uint8Array {
  const o = new Out();
  o.fixed('FICHIER GUITAR PRO v5.10', 30);
  for (const text of ['Tabweft Demo', '', 'Tabweft', '', '', '', '', '', '']) o.str(text);
  o.i32(0); // notice lines
  o.i32(0); // lyrics track
  for (let i = 0; i < 5; i += 1) o.i32(0).i32(0);
  o.zeros(19); // RSE master settings
  o.zeros(28).i16(0); // page setup
  for (let i = 0; i < 11; i += 1) o.str(''); // header/footer templates, tempo name
  o.i32(100).u8(0); // tempo, hide tempo
  o.u8(1).zeros(3).u8(0); // key (one sharp), octave
  const programs = new Map([[0, 27], [2, 33], [9, 0]]);
  for (let c = 0; c < 64; c += 1) o.i32(programs.get(c) ?? 0).u8(13, 8, 0, 0, 0, 0, 0, 0);
  for (let i = 0; i < 19; i += 1) o.i16(-1); // directions
  o.zeros(4);
  o.i32(guitar.length).i32(parts.length);

  guitar.forEach((_, m) => {
    let flags = 0;
    if (m === 0) flags |= 0x01 | 0x02 | 0x04 | 0x40;
    if (m === 3) flags |= 0x08 | 0x10;
    if (m === 4) flags |= 0x10;
    if (m === 0 || m === 7) flags |= 0x20;
    o.u8(flags);
    if (m === 0) o.u8(4, 4);
    if (m === 3) o.u8(2); // plays in all
    if (m === 0) o.str('A Riff').zeros(4);
    if (m === 7) o.str('B Outro').zeros(4);
    if (m === 0) o.u8(1, 1); // E minor
    if (m === 0) o.zeros(4); // beam grouping
    o.u8(m === 3 ? 1 : m === 4 ? 2 : 0); // alternate endings
    o.u8(0, 0); // triplet feel, blank
  });

  const channels = [1, 3, 10];
  parts.forEach((part, t) => {
    const tuning = part.tuning ?? [0, 0, 0, 0, 0, 0];
    o.u8(part.tuning ? 0 : 0x01);
    o.fixed(['Clean Guitar', 'Bass', 'Drums'][t], 40);
    o.i32(tuning.length);
    for (let i = 0; i < 7; i += 1) o.i32([...tuning].reverse()[i] ?? 0);
    o.i32(1).i32(channels[t]).i32(channels[t]).i32(24).i32(0).zeros(4); // port, channels, frets, capo, colour
    o.zeros(5 + 24 + 16 + 4); // staff and RSE settings
    o.str('').str('');
  });

  guitar.forEach((_, m) => {
    parts.forEach((part, t) => {
      o.u8(0);
      const beats = part.bars[m];
      o.i32(beats.length);
      beats.forEach((spec, i) => {
        const tempo = t === 0 && m === 7 && i === 0;
        const rest = spec.notes.length === 0 && !spec.drums;
        o.u8((spec.triplet ? 0x20 : 0) | (tempo ? 0x10 : 0) | (rest ? 0x40 : 0));
        if (rest) o.u8(0x02);
        o.u8(DURATION[spec.value]);
        if (spec.triplet) o.i32(3);
        if (tempo) {
          o.u8(0xff).zeros(16).u8(0xff, 0xff, 0xff, 0xff, 0xff, 0xff).str('').i32(88);
          o.u8(0, 0, 0, 0xff).str('').str(''); // tempo transition, hide, apply-to flags, wah
        }
        // Notes by string from the top; drum hits each take a string of their own.
        const notes: { top: number; fret: number; bend: [pos: number, value: number][] | null }[] = spec.drums
          ? spec.drums.map((art, k) => ({ top: k, fret: ARTICULATIONS[art][1], bend: null }))
          : spec.notes.map(([string, fret], noteIndex) => ({
            top: part.tuning!.length - 1 - string,
            fret,
            bend: spec.bends ? spec.bends[noteIndex] ?? null : spec.bend ?? null,
          }));
        notes.sort((a, b) => a.top - b.top);
        o.u8(notes.reduce((mask, { top }) => mask | (1 << (6 - top)), 0));
        for (const { fret, bend } of notes) {
          const grace = spec.grace;
          const effects = bend || spec.slide || spec.palmMute || grace || spec.letRing;
          o.u8(0x20 | 0x10 | (effects ? 0x08 : 0));
          o.u8(spec.tieDestination ? 2 : 1).u8(VELOCITY[spec.dynamic ?? 'MF']).u8(fret).u8(0);
          if (effects) {
            o.u8(
              (bend ? 0x01 : 0) | (spec.letRing ? 0x08 : 0) | (grace ? 0x10 : 0),
              (spec.palmMute ? 0x02 : 0) | (spec.slide ? 0x08 : 0),
            );
            if (bend) {
              o.u8(1).i32(bend[0][1]).i32(bend.length);
              for (const [pos, value] of bend) o.i32(Math.round(pos * 60)).i32(value).u8(0);
            }
            if (grace) {
              // Before the beat, joined to the main note with a hammer (transition 3).
              o.u8(grace.fret, VELOCITY.MF, grace.hammer ? 3 : 1, DURATION[grace.value], 0);
            }
            if (spec.slide) o.u8(2);
          }
        }
        o.i16(0);
      });
      o.i32(1).u8(0x40, 0x00, 0, 0).i16(0); // second voice: one empty beat
    });
  });
  return new Uint8Array(o.parts);
}

// ------------------------------------------------------------------------------------ GPX writer
// A BCFS image has a 4-byte header, an empty sector 0, a file entry in sector 1, then the file's
// data sectors. A BCFZ file compresses that image; this writer uses literal runs only, so the
// result is a valid but uncompressed encoding.
const SECTOR = 0x1000;

function bcfs(name: string, data: Uint8Array): Uint8Array {
  const sectors = Math.max(1, Math.ceil(data.length / SECTOR));
  const image = new Uint8Array(4 + (2 + sectors) * SECTOR);
  image.set(Buffer.from('BCFS', 'latin1'), 0);
  image.fill(0xff, 4, 4 + SECTOR); // sector 0 is unused
  const entry = 4 + SECTOR;
  const view = new DataView(image.buffer);
  view.setInt32(entry, 2, true);
  image.set(Buffer.from(name, 'latin1'), entry + 4); // the name is zero terminated
  view.setInt32(entry + 0x8c, data.length, true);
  for (let s = 0; s < sectors; s += 1) {
    view.setInt32(entry + 0x94 + s * 4, 2 + s, true);
    image.set(data.subarray(s * SECTOR, Math.min(data.length, (s + 1) * SECTOR)), 4 + (2 + s) * SECTOR);
  }
  view.setInt32(entry + 0x94 + sectors * 4, 0, true);
  return image;
}

class BitOut {
  parts: number[] = [];
  byte = 0;
  bit = 0;
  writeBit(value: number) {
    this.byte = (this.byte << 1) | (value & 1);
    this.bit += 1;
    if (this.bit === 8) {
      this.parts.push(this.byte);
      this.byte = 0;
      this.bit = 0;
    }
  }
  writeBits(value: number, count: number) {
    for (let i = count - 1; i >= 0; i -= 1) this.writeBit((value >> i) & 1);
  }
  writeBitsReversed(value: number, count: number) {
    for (let i = 0; i < count; i += 1) this.writeBit((value >> i) & 1);
  }
  finish(): Uint8Array {
    if (this.bit) this.parts.push((this.byte << (8 - this.bit)) & 0xff);
    return new Uint8Array(this.parts);
  }
}

function bcfz(image: Uint8Array): Uint8Array {
  const header = Buffer.alloc(8);
  header.write('BCFZ', 0, 'latin1');
  header.writeInt32LE(image.length, 4);
  const bits = new BitOut();
  for (let i = 0; i < image.length; i += 3) {
    const size = Math.min(3, image.length - i);
    bits.writeBit(0);
    bits.writeBitsReversed(size, 2);
    for (let k = 0; k < size; k += 1) bits.writeBits(image[i + k], 8);
  }
  return new Uint8Array(Buffer.concat([header, Buffer.from(bits.finish())]));
}

const outDir = process.argv[2] ?? 'public';
writeFileSync(`${outDir}/demo.gp`, zip([['VERSION', Buffer.from('7.0')], ['Content/score.gpif', Buffer.from(gpif)]]));
writeFileSync(`${outDir}/demo.gp5`, gp5());
writeFileSync(`${outDir}/demo.gpx`, bcfz(bcfs('score.gpif', Buffer.from(gp6Gpif))));
console.log(`wrote ${outDir}/demo.gp, ${outDir}/demo.gp5 and ${outDir}/demo.gpx`);
