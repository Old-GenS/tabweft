// Writes public/demo.gp and public/demo.gp5: a short original riff as a Guitar Pro 7 file and as
// a Guitar Pro 5 file, both built from scratch here. demo.gp is the page's example file; both are
// the tests' fixtures, and the tests check that the two read to the same notes. The riff exercises
// what the importer handles: three tracks (guitar, bass, drums), palm mutes, a bend, a legato
// slide, a tie, a chord, triplets, a repeat with two alternate endings, a tempo change and two
// sections.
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
  bend?: number; // destination, in GPIF units (100 = a whole tone)
  slide?: boolean;
  tieOrigin?: boolean;
  tieDestination?: boolean;
  drums?: number[]; // articulation indexes, for the drum track
}

const b = (value: BeatSpec['value'], notes: Fret[] = [], extra: Partial<BeatSpec> = {}): BeatSpec => ({ value, notes, ...extra });
const pm = { palmMute: true };

// Guitar in standard tuning (string 0 is the low E), bars 1-8 in written order.
const guitar: BeatSpec[][] = [
  [b('Eighth', [[0, 0]], pm), b('Eighth', [[0, 0]], pm), b('Eighth', [[0, 3]]), b('Eighth', [[1, 0]]), b('Quarter', [[1, 2]]), b('Eighth', [[1, 0]]), b('Eighth', [[0, 3]])],
  [b('Eighth', [[1, 3]], pm), b('Eighth', [[1, 3]], pm), b('Eighth', [[2, 2]]), b('Eighth', [[2, 0]]), b('Quarter', [[3, 2]], { bend: 100 }), b('Quarter', [[2, 2]])],
  [b('Quarter', [[3, 0]]), b('Quarter', [[3, 2]], { slide: true }), b('Quarter', [[3, 4]]), b('Eighth', [[2, 5]]), b('Eighth', [[2, 2]])],
  [b('Half', [[2, 0]], { tieOrigin: true }), b('Quarter', [[2, 0]], { tieDestination: true }), b('Quarter')],
  [b('Half', [[2, 0], [3, 2], [4, 3], [5, 2]], { dynamic: 'F' }), b('Half')],
  [b('Eighth', [[4, 0]], { triplet: true }), b('Eighth', [[4, 3]], { triplet: true }), b('Eighth', [[4, 5]], { triplet: true }),
    b('Eighth', [[5, 3]], { triplet: true }), b('Eighth', [[5, 5]], { triplet: true }), b('Eighth', [[5, 3]], { triplet: true }), b('Half', [[5, 0]])],
  [b('Quarter', [[5, 0]]), b('Quarter', [[4, 3]]), b('Quarter', [[4, 0]]), b('Quarter', [[3, 2]])],
  [b('Whole', [[0, 0], [1, 2], [2, 2], [3, 0], [4, 0], [5, 0]], { dynamic: 'MP' })],
];

// Bass (E A D G), roots in quarters.
const root = (s: number, f: number): BeatSpec[] => Array.from({ length: 4 }, () => b('Quarter', [[s, f]]));
const bass: BeatSpec[][] = [root(0, 0), root(1, 3), root(0, 3), root(2, 0), root(2, 0), root(0, 0), root(1, 0), [b('Whole', [[0, 0]])]];

// Drums: articulation 0 kick, 1 snare, 2 closed hi-hat, 3 crash.
const groove = (): BeatSpec[] => Array.from({ length: 8 }, (_, i) =>
  b('Eighth', [], { drums: [2, ...(i === 0 || i === 4 ? [0] : []), ...(i === 2 || i === 6 ? [1] : [])] }));
const drums: BeatSpec[][] = [groove(), groove(), groove(), groove(), groove(), groove(), groove(), [b('Whole', [], { drums: [0, 3] })]];

const ARTICULATIONS = [['Kick (hit)', 36], ['Snare (hit)', 38], ['Hi-Hat (closed)', 42], ['Crash (hit)', 49]] as const;

// ---------------------------------------------------------------------------------- GPIF writer
const rhythms: string[] = [];
const rhythmIds = new Map<string, number>();
const beatsXml: string[] = [];
const notesXml: string[] = [];
const voicesXml: string[] = [];
const barsXml: string[] = [];

function rhythm(value: string, triplet: boolean): number {
  const key = `${value}${triplet ? 't' : ''}`;
  if (!rhythmIds.has(key)) {
    rhythmIds.set(key, rhythms.length);
    rhythms.push(`<Rhythm id="${rhythms.length}"><NoteValue>${value}</NoteValue>${triplet ? '<PrimaryTuplet num="3" den="2" />' : ''}</Rhythm>`);
  }
  return rhythmIds.get(key)!;
}

function bar(beats: BeatSpec[], tuning: number[] | null): number {
  const beatIds = beats.map((spec) => {
    const noteIds: number[] = [];
    if (spec.drums) {
      for (const art of spec.drums) {
        noteIds.push(notesXml.length);
        notesXml.push(`<Note id="${notesXml.length}"><InstrumentArticulation>${art}</InstrumentArticulation><Properties /></Note>`);
      }
    }
    for (const [string, fret] of spec.notes) {
      const props = [
        `<Property name="Fret"><Fret>${fret}</Fret></Property>`,
        `<Property name="String"><String>${string}</String></Property>`,
        `<Property name="Midi"><Number>${(tuning?.[string] ?? 0) + fret}</Number></Property>`,
      ];
      if (spec.palmMute) props.push('<Property name="PalmMuted"><Enable /></Property>');
      if (spec.slide) props.push('<Property name="Slide"><Flags>2</Flags></Property>');
      if (spec.bend) {
        props.push('<Property name="Bended"><Enable /></Property>');
        props.push('<Property name="BendOriginValue"><Float>0</Float></Property>');
        props.push(`<Property name="BendDestinationValue"><Float>${spec.bend}</Float></Property>`);
      }
      const tie = spec.tieOrigin || spec.tieDestination
        ? `<Tie origin="${spec.tieOrigin ? 'true' : 'false'}" destination="${spec.tieDestination ? 'true' : 'false'}" />`
        : '';
      noteIds.push(notesXml.length);
      notesXml.push(`<Note id="${notesXml.length}">${tie}<InstrumentArticulation>0</InstrumentArticulation><Properties>${props.join('')}</Properties></Note>`);
    }
    const id = beatsXml.length;
    beatsXml.push(`<Beat id="${id}"><Dynamic>${spec.dynamic ?? 'MF'}</Dynamic><Rhythm ref="${rhythm(spec.value, spec.triplet ?? false)}" />${noteIds.length ? `<Notes>${noteIds.join(' ')}</Notes>` : ''}</Beat>`);
    return id;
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
const masterBars = guitar.map((_, m) => {
  const ids = parts.map((p) => bar(p.bars[m], p.tuning));
  const extra: string[] = [];
  if (m === 0) extra.push('<Section><Letter>A</Letter><Text>Riff</Text></Section><Repeat start="true" end="false" count="0" />');
  if (m === 3) extra.push('<Repeat start="false" end="true" count="2" /><AlternateEndings>1</AlternateEndings>');
  if (m === 4) extra.push('<AlternateEndings>2</AlternateEndings>');
  if (m === 5) extra.push('<Section><Letter>B</Letter><Text>Outro</Text></Section>');
  return `<MasterBar><Key><AccidentalCount>1</AccidentalCount><Mode>Minor</Mode></Key><Time>4/4</Time>${extra.join('')}<Bars>${ids.join(' ')}</Bars></MasterBar>`;
});

const staff = (tuning: number[]) => `<Staves><Staff><Properties><Property name="CapoFret"><Fret>0</Fret></Property><Property name="Tuning"><Pitches>${tuning.join(' ')}</Pitches></Property></Properties></Staff></Staves>`;
const tempo = (barIndex: number, bpm: number) => `<Automation><Type>Tempo</Type><Linear>false</Linear><Bar>${barIndex}</Bar><Position>0</Position><Visible>true</Visible><Value>${bpm} 2</Value></Automation>`;

const gpif = `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
<GPVersion>7</GPVersion>
<Score><Title><![CDATA[Tabweft Demo]]></Title><Artist><![CDATA[Tabweft]]></Artist></Score>
<MasterTrack><Tracks>0 1 2</Tracks><Automations>${tempo(0, 100)}${tempo(5, 88)}</Automations></MasterTrack>
<Tracks>
<Track id="0"><Name><![CDATA[Clean Guitar]]></Name><InstrumentSet><Name>Electric Guitar</Name><Type>electricGuitar</Type></InstrumentSet>${staff(GUITAR_TUNING)}<Sounds><Sound><MIDI><LSB>0</LSB><MSB>0</MSB><Program>27</Program></MIDI></Sound></Sounds><MidiConnection><PrimaryChannel>0</PrimaryChannel></MidiConnection></Track>
<Track id="1"><Name><![CDATA[Bass]]></Name><InstrumentSet><Name>Electric Bass</Name><Type>electricBass</Type></InstrumentSet>${staff(BASS_TUNING)}<Sounds><Sound><MIDI><LSB>0</LSB><MSB>0</MSB><Program>33</Program></MIDI></Sound></Sounds><MidiConnection><PrimaryChannel>2</PrimaryChannel></MidiConnection></Track>
<Track id="2"><Name><![CDATA[Drums]]></Name><InstrumentSet><Name>Drums</Name><Type>drumKit</Type><Elements><Element><Name>Kit</Name><Type>kit</Type><Articulations>${ARTICULATIONS.map(([name, midi]) => `<Articulation><Name>${name}</Name><OutputMidiNumber>${midi}</OutputMidiNumber></Articulation>`).join('')}</Articulations></Element></Elements></InstrumentSet><MidiConnection><PrimaryChannel>9</PrimaryChannel></MidiConnection></Track>
</Tracks>
<MasterBars>${masterBars.join('\n')}</MasterBars>
<Bars>${barsXml.join('\n')}</Bars>
<Voices>${voicesXml.join('\n')}</Voices>
<Beats>${beatsXml.join('\n')}</Beats>
<Notes>${notesXml.join('\n')}</Notes>
<Rhythms>${rhythms.join('\n')}</Rhythms>
</GPIF>
`;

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
    if (m === 0 || m === 5) flags |= 0x20;
    o.u8(flags);
    if (m === 0) o.u8(4, 4);
    if (m === 3) o.u8(2); // plays in all
    if (m === 0) o.str('A Riff').zeros(4);
    if (m === 5) o.str('B Outro').zeros(4);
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
        const tempo = t === 0 && m === 5 && i === 0;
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
        const notes: [top: number, fret: number][] = spec.drums
          ? spec.drums.map((art, k) => [k, ARTICULATIONS[art][1]])
          : spec.notes.map(([string, fret]) => [part.tuning!.length - 1 - string, fret]);
        notes.sort((a, b) => a[0] - b[0]);
        o.u8(notes.reduce((mask, [top]) => mask | (1 << (6 - top)), 0));
        for (const [, fret] of notes) {
          const effects = spec.bend || spec.slide || spec.palmMute;
          o.u8(0x20 | 0x10 | (effects ? 0x08 : 0));
          o.u8(spec.tieDestination ? 2 : 1).u8(VELOCITY[spec.dynamic ?? 'MF']).u8(fret).u8(0);
          if (effects) {
            o.u8(spec.bend ? 0x01 : 0, (spec.palmMute ? 0x02 : 0) | (spec.slide ? 0x08 : 0));
            if (spec.bend) o.u8(1).i32(spec.bend).i32(2).i32(0).i32(0).u8(0).i32(60).i32(spec.bend).u8(0);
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

const outDir = process.argv[2] ?? 'public';
writeFileSync(`${outDir}/demo.gp`, zip([['VERSION', Buffer.from('7.0')], ['Content/score.gpif', Buffer.from(gpif)]]));
writeFileSync(`${outDir}/demo.gp5`, gp5());
console.log(`wrote ${outDir}/demo.gp and ${outDir}/demo.gp5`);
