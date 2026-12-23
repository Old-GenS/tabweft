import { readFileSync } from 'node:fs';
import { INSTRUMENTS, parseSong } from 'toneweft';
import { describe, expect, it } from 'vitest';
import { convert } from '../src/convert/toSong.ts';
import { spell } from '../src/convert/durations.ts';
import {
  BASS_SOUNDS, GUITAR_SOUNDS, patchFor, soundChoicesFor, soundGroupsFor,
} from '../src/convert/instruments.ts';
import { drumForMidi, DURATIONS, FAMILIES, PATCH_LOUDNESS } from 'toneweft';
import { playOrder } from '../src/convert/repeats.ts';
import type { GpMasterBar, GpScore } from '../src/gp/model.ts';
import { child, parseXml, text } from '../src/gp/xml.ts';
import { detectFormat, gp5Version, readGp5, readGuitarPro, readGpxFiles } from '../src/index.ts';

const demo = new Uint8Array(readFileSync(new URL('../public/demo.gp', import.meta.url)));
const demoGpx = new Uint8Array(readFileSync(new URL('../public/demo.gpx', import.meta.url)));
const demoGp5 = new Uint8Array(readFileSync(new URL('../public/demo.gp5', import.meta.url)));

describe('xml', () => {
  it('reads elements, attributes, CDATA, entities and self-closing tags', () => {
    const root = parseXml('<?xml version="1.0"?><A x="1 &amp; 2"><B><![CDATA[<raw>]]></B><!-- note --><C/><D>a &lt; b &#65;</D></A>');
    expect(root.attrs.x).toBe('1 & 2');
    expect(text(root, 'B')).toBe('<raw>');
    expect(child(root, 'C')).toBeDefined();
    expect(text(root, 'D')).toBe('a < b A');
  });

  it('throws on mismatched tags', () => {
    expect(() => parseXml('<A><B></A>')).toThrow(/mismatched/);
  });
});

describe('durations', () => {
  it('spells single durations with one token', () => {
    expect(spell(960)).toEqual(['/4']);
    expect(spell(1440)).toEqual(['/4.']);
    expect(spell(320)).toEqual(['/8t']);
  });

  it('spells any multiple of 20 from 40 up, adding up exactly', () => {
    for (let t = 40; t <= 7680; t += 20) {
      const total = spell(t).reduce((sum, tok) => sum + [...DURATIONS].find(([, s]) => s === tok)![0], 0);
      expect(total).toBe(t);
    }
  });
});

describe('repeats', () => {
  const bar = (extra: Partial<GpMasterBar> = {}): GpMasterBar => ({
    num: 4, den: 4, repeatStart: false, repeatCount: 0, alternateEndings: 0, section: '', accidentals: 0, minor: false, ...extra,
  });

  it('plays a repeated section twice', () => {
    expect(playOrder([bar({ repeatStart: true }), bar({ repeatCount: 2 }), bar()])).toEqual([0, 1, 0, 1, 2]);
  });

  it('takes each alternate ending on its own pass', () => {
    const bars = [bar({ repeatStart: true }), bar({ alternateEndings: 1, repeatCount: 2 }), bar({ alternateEndings: 2 }), bar()];
    expect(playOrder(bars)).toEqual([0, 1, 0, 2, 3]);
  });

  it('repeats from the start when no bar opens the repeat', () => {
    expect(playOrder([bar(), bar({ repeatCount: 3 })])).toEqual([0, 1, 0, 1, 0, 1]);
  });
});

describe('instruments', () => {
  it('maps programs and types to bank instruments that exist', () => {
    for (let program = 0; program < 128; program += 1) {
      const id = patchFor({ name: '', type: '', program, drums: false, staves: [] });
      expect(INSTRUMENTS[id], `program ${program} -> ${id}`).toBeDefined();
    }
    expect(INSTRUMENTS[patchFor({ name: '', type: 'drumKit', program: 0, drums: true, staves: [] })]).toBeDefined();
  });

  it('maps General MIDI drums', () => {
    expect(drumForMidi(36)).toBe('k');
    expect(drumForMidi(38)).toBe('s');
    expect(drumForMidi(42)).toBe('h');
    expect(drumForMidi(72)).toBeNull();
  });
});

describe('demo.gp', () => {
  it('is detected as a Guitar Pro 7 file', () => {
    expect(detectFormat(demo)).toBe('gp7');
    expect(detectFormat(new TextEncoder().encode('\x18FICHIER GUITAR PRO v5.00'))).toBe('gp3-5');
  });

  it('converts to a song Toneweft parses', async () => {
    const result = convert(await readGuitarPro(demo), { fileName: 'demo.gp' });
    const parsed = parseSong(result.text);
    expect(parsed.ok ? [] : parsed.errors).toEqual([]);
    expect(result.tracks.map((t) => [t.id, t.role, t.patch])).toEqual([
      ['clean-guitar', 'chords', 'clean-electric'],
      ['bass', 'bass', 'round-bass'],
      ['drums', 'drums', 'studio-kit'],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('unrolls the repeat and its endings', async () => {
    const result = convert(await readGuitarPro(demo));
    expect(result.barSource).toEqual([1, 2, 3, 4, 1, 2, 3, 5, 6, 7, 8, 9, 10]);
    expect(result.sections.get(1)).toBe('A Riff');
    expect(result.sections.get(11)).toBe('B Outro');
    expect(result.text).toContain('@bar 11 tempo=88');
  });

  it('writes ties, bends, slides, palm mutes, triplets and drums', async () => {
    const { text: song } = convert(await readGuitarPro(demo));
    expect(song).toContain('D4/2~ D4/4');
    expect(song).toContain('A4/64t^^ B4/16~ B4/4t~ B4/64t');
    expect(song).toContain('A4/4^ B4/4');
    expect(song).toContain('B3/64t^^ C#4-22c/8^^ C#4/64~ C#4/2t~ C#4/64~ C#4/4');
    expect(song).toContain('B3/64t^^ C#4/16^^ B3+20c/16.^^ B3/64t~ B3/16~ B3/64t');
    expect(song).toContain('[E4 A4]/64t^^ [F#4-22c A4]/8^^ [F#4 A4]/64~ [F#4 A4]/2t~ [F#4 A4]/64');
    expect(song).toContain("E3/8'");
    expect(song).toContain('B4/8t');
    expect(song).toContain('[k h]/8');
  });

  it('scales the tempo and mutes tracks', async () => {
    const result = convert(await readGuitarPro(demo), { speed: 0.5, muted: new Set(['drums']) });
    expect(result.text).toContain('tempo: 50');
    expect(result.text).toContain('@bar 11 tempo=44');
    expect(result.text).toMatch(/track drums role=drums layer=drums inst=bank:studio-kit vol=0\n/);
  });

  it('puts every track on its own layer', async () => {
    const result = convert(await readGuitarPro(demo));
    const lines = result.text.split('\n').filter((line) => line.startsWith('track '));
    expect(lines).toHaveLength(result.tracks.length);
    for (const line of lines) {
      const id = /^track (\S+)/.exec(line)?.[1];
      expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(line).toContain(` layer=${id} `);
    }
  });

  it('swaps a guitar sound and keeps the track id', async () => {
    const result = convert(await readGuitarPro(demo), {
      patches: new Map([['clean-guitar', 'crunch-guitar']]),
    });
    const guitar = result.tracks.find((track) => track.id === 'clean-guitar');
    expect(guitar?.patch).toBe('crunch-guitar');
    expect(result.text).toContain(
      'track clean-guitar role=chords layer=clean-guitar inst=bank:crunch-guitar',
    );
  });

  it('ignores a sound that is not in a track\'s list', async () => {
    const result = convert(await readGuitarPro(demo), {
      patches: new Map([['clean-guitar', 'no-such-sound']]),
    });
    expect(result.tracks.find((track) => track.id === 'clean-guitar')?.patch)
      .toBe('clean-electric');
  });

  it('scales the written volume by the volumes option', async () => {
    const score = await readGuitarPro(demo);
    const full = convert(score);
    const guitar = full.tracks.find((track) => track.id === 'clean-guitar')!;
    const half = convert(score, { volumes: new Map([['clean-guitar', 0.5]]) });
    const line = half.text.split('\n').find((text) => text.startsWith('track clean-guitar '))!;
    const written = Number(/vol=([0-9.]+)/.exec(line)?.[1]);
    expect(written).toBe(Math.round(guitar.defaultVol * 0.5 * 100) / 100);
  });
});

describe('written rhythm', () => {
  const rhythms = (score: GpScore) => score.tracks.flatMap((track) =>
    track.staves.flatMap((staff) => staff.bars.flatMap((bar) =>
      bar.voices.flatMap((voice) => voice.map((beat) => beat.rhythm)))));

  it('reads note values, dots and tuplets from demo.gp', async () => {
    const score = await readGuitarPro(demo);
    const guitar = rhythms(score);
    expect(guitar.some((rhythm) => rhythm.value === 4)).toBe(true);
    expect(guitar.some((rhythm) =>
      rhythm.tuplet?.num === 3 && rhythm.tuplet.den === 2)).toBe(true);
  });

  it('gives GP7, GP5 and GPX the same rhythms', async () => {
    const [gp7, gp5, gp6] = await Promise.all([
      readGuitarPro(demo), readGuitarPro(demoGp5), readGuitarPro(demoGpx),
    ]);
    expect(rhythms(gp5)).toEqual(rhythms(gp7));
    expect(rhythms(gp6)).toEqual(rhythms(gp7));
  });
});

describe('sounds', () => {
  it('offers a short list first and every family to guitar, bass and drums', async () => {
    const score = await readGuitarPro(demo);
    expect(soundGroupsFor(score.tracks[0])[0]).toEqual({ label: 'Guitars', ids: GUITAR_SOUNDS });
    expect(soundGroupsFor(score.tracks[1])[0]).toEqual({ label: 'Basses', ids: BASS_SOUNDS });
    expect(soundGroupsFor(score.tracks[2])[0].label).toBe('Kits');
    expect(soundChoicesFor(score.tracks[0])).toContain('warm-pad');
    expect(soundChoicesFor(score.tracks[1])).toContain('warm-pad');
    expect(soundChoicesFor(score.tracks[2])).toHaveLength(Object.keys(FAMILIES.kits).length);
  });

  it('has a loudness for every sound the converter can pick', () => {
    const ids = new Set([...GUITAR_SOUNDS, ...BASS_SOUNDS, 'studio-kit']);
    for (let program = 0; program < 128; program += 1) {
      ids.add(patchFor({ name: '', type: '', program, drums: false, staves: [] }));
    }
    for (const type of ['bass', 'nylon', 'steel', 'acoustic', 'guitar', 'banjo', 'ukulele', 'mandolin', 'piano', 'other', '']) {
      ids.add(patchFor({ name: '', type, program: null, drums: false, staves: [] }));
    }
    for (const id of ids) {
      expect(typeof PATCH_LOUDNESS[id], `${id} has a measured loudness`).toBe('number');
    }
  });

  it('matches every guitar sound to the same loudness', async () => {
    const score = await readGuitarPro(demo);
    const levels = GUITAR_SOUNDS.map((sound) => {
      const result = convert(score, { patches: new Map([['clean-guitar', sound]]) });
      const track = result.tracks.find((candidate) => candidate.id === 'clean-guitar')!;
      const clamped = track.defaultVol === 0.05 || track.defaultVol === 4;
      return {
        sound,
        clamped,
        level: PATCH_LOUDNESS[track.patch] + 20 * Math.log10(track.defaultVol),
      };
    });
    for (let i = 0; i < levels.length; i += 1) {
      for (let j = i + 1; j < levels.length; j += 1) {
        if (levels[i].clamped || levels[j].clamped) continue;
        expect(Math.abs(levels[i].level - levels[j].level), `${levels[i].sound} vs ${levels[j].sound}`)
          .toBeLessThanOrEqual(0.5);
      }
    }
  });
});

describe('Guitar Pro 3-5', () => {
  const demo5 = new Uint8Array(readFileSync(new URL('../public/demo.gp5', import.meta.url)));
  const header = (version: string) => {
    const bytes = new Uint8Array(31);
    const text = `FICHIER GUITAR PRO v${version}`;
    bytes[0] = text.length;
    bytes.set(new TextEncoder().encode(text), 1);
    return bytes;
  };

  it('reads the version from the header', () => {
    expect(gp5Version(header('3.00'))).toBe(300);
    expect(gp5Version(header('4.06'))).toBe(406);
    expect(gp5Version(header('5.10'))).toBe(510);
    expect(gp5Version(demo)).toBeNull();
    expect(detectFormat(demo5)).toBe('gp3-5');
  });

  it('reads demo.gp5 to the same song as demo.gp', async () => {
    const options = { fileName: 'demo' };
    const fromGp5 = convert(await readGuitarPro(demo5), options);
    const fromGp7 = convert(await readGuitarPro(demo), options);
    expect(fromGp5.text).toBe(fromGp7.text);
    expect(fromGp5.warnings).toEqual([]);
  });

  it('reads the score details GP5 stores its own way', async () => {
    const score = await readGuitarPro(demo5);
    // Tunings are stored highest string first; the model keeps the lowest first.
    expect(score.tracks[0].staves[0].tuning).toEqual([40, 45, 50, 55, 59, 64]);
    expect(score.tracks[2].drums).toBe(true);
    expect(score.masterBars[3]).toMatchObject({ repeatCount: 2, alternateEndings: 1 });
    expect(score.masterBars[0]).toMatchObject({ repeatStart: true, section: 'A Riff', accidentals: 1, minor: true });
    // The tie's second note takes its fret from the note it continues, and marks that note.
    const bar4 = score.tracks[0].staves[0].bars[3].voices[0];
    expect(bar4[0].notes[0]).toMatchObject({ midi: 50, tieOrigin: true });
    expect(bar4[1].notes[0]).toMatchObject({ midi: 50, tieDestination: true });
  });

  it('throws a readable error on a cut-off file', () => {
    expect(() => readGp5(demo5.subarray(0, 600))).toThrow(/ends early/);
  });
});

describe('Guitar Pro 6', () => {
  // A minimal BCFS image: sector 1 holds one file entry for a four-byte file ("x") whose bytes
  // are the entry's own first four bytes, sector 1 itself.
  const image = (): Uint8Array => {
    const bytes = new Uint8Array(4 + 2 * 0x1000);
    bytes.set(new TextEncoder().encode('BCFS'));
    const entry = 4 + 0x1000;
    const view = new DataView(bytes.buffer);
    view.setInt32(entry, 2, true);
    bytes.set(new TextEncoder().encode('x'), entry + 4);
    view.setInt32(entry + 0x8c, 4, true);
    view.setInt32(entry + 0x94, 1, true);
    view.setInt32(entry + 0x98, 0, true);
    return bytes;
  };

  // Writes the image as literal runs up to `split`, then one back-reference of the remaining
  // zeros. Offset 1 with a size longer than the offset exercises an overlapping copy.
  const bcfz = (source: Uint8Array, split: number): Uint8Array => {
    const parts: number[] = [];
    let byte = 0;
    let bit = 0;
    const writeBit = (value: number) => {
      byte = (byte << 1) | (value & 1);
      bit += 1;
      if (bit === 8) {
        parts.push(byte);
        byte = 0;
        bit = 0;
      }
    };
    const writeBits = (value: number, count: number) => {
      for (let i = count - 1; i >= 0; i -= 1) writeBit((value >> i) & 1);
    };
    const writeReversed = (value: number, count: number) => {
      for (let i = 0; i < count; i += 1) writeBit((value >> i) & 1);
    };
    for (let i = 0; i < split;) {
      const size = Math.min(3, split - i);
      writeBit(0);
      writeReversed(size, 2);
      for (let k = 0; k < size; k += 1) writeBits(source[i + k], 8);
      i += size;
    }
    const size = source.length - split;
    writeBit(1);
    writeBits(12, 4);
    writeReversed(1, 12);
    writeReversed(size, 12);
    if (bit) parts.push((byte << (8 - bit)) & 0xff);
    const header = new Uint8Array(8);
    header.set(new TextEncoder().encode('BCFZ'));
    new DataView(header.buffer).setInt32(4, source.length, true);
    return new Uint8Array([...header, ...parts]);
  };

  it('is detected as a Guitar Pro 6 file', () => {
    expect(detectFormat(demoGpx)).toBe('gp6');
  });

  it('reads score.gpif from the container', () => {
    const files = readGpxFiles(demoGpx);
    expect(files.has('score.gpif')).toBe(true);
    expect(new TextDecoder().decode(files.get('score.gpif')).startsWith('<?xml')).toBe(true);
  });

  it('reads demo.gpx to the same song as demo.gp', async () => {
    const options = { fileName: 'demo' };
    const fromGp6 = convert(await readGuitarPro(demoGpx), options);
    const fromGp7 = convert(await readGuitarPro(demo), options);
    expect(fromGp6.text).toBe(fromGp7.text);
    expect(fromGp6.warnings).toEqual([]);
  });

  it('decompresses a back-reference in a hand-built BCFZ stream', () => {
    const source = image();
    const files = readGpxFiles(bcfz(source, 0x10a0));
    expect(files.get('x')).toEqual(new Uint8Array([2, 0, 0, 0]));
  });

  it('throws a readable error on a cut-off file', () => {
    const cut = demoGpx.subarray(0, Math.floor(demoGpx.length / 2));
    expect(() => readGpxFiles(cut)).toThrow(/Guitar Pro 6/);
  });
});

describe('grace notes and let ring', () => {
  const read = async (name: string) =>
    readGuitarPro(new Uint8Array(readFileSync(new URL(`../public/${name}`, import.meta.url))));
  const graces = (score: GpScore) => score.tracks[0].staves[0].bars[0].voices[0]
    .filter((beat) => beat.grace)
    .map((beat) => ({
      grace: beat.grace,
      graceOnBeat: beat.graceOnBeat,
      notes: beat.notes.map((note) => ({
        midi: note.midi, string: note.string, fret: note.fret, hammer: note.hammer, slide: note.slide,
      })),
    }));
  const rings = (score: GpScore) => score.tracks[0].staves[0].bars
    .flatMap((bar) => bar.voices)
    .flatMap((voice) => voice)
    .flatMap((beat) => beat.notes)
    .filter((note) => note.letRing)
    .map((note) => [note.midi, note.string, note.fret]);

  it('reads the demo grace beat the same from all three files', async () => {
    const scores = await Promise.all(['demo.gp', 'demo.gp5', 'demo.gpx'].map(read));
    const expected = [{
      grace: true,
      graceOnBeat: false,
      notes: [{ midi: 42, string: 0, fret: 2, hammer: true, slide: 0 }],
    }];
    for (const score of scores) expect(graces(score)).toEqual(expected);
  });

  it('reads the demo let-ring arpeggio the same from all three files', async () => {
    const scores = await Promise.all(['demo.gp', 'demo.gp5', 'demo.gpx'].map(read));
    const expected = [[57, 3, 2], [62, 4, 3], [66, 5, 2]];
    for (const score of scores) expect(rings(score)).toEqual(expected);
  });
});

describe('tab strings and frets', () => {
  const read = async (name: string) =>
    readGuitarPro(new Uint8Array(readFileSync(new URL(`../public/${name}`, import.meta.url))));
  const stringFrets = (score: GpScore, track: number) =>
    score.tracks[track].staves
      .flatMap((staff) => staff.bars)
      .flatMap((bar) => bar.voices)
      .flatMap((voice) => voice)
      .flatMap((beat) => beat.notes)
      .map((note) => [note.string, note.fret]);

  it('fills strings and frets in demo.gp, and leaves drums without either', async () => {
    const score = await read('demo.gp');
    expect(score.tracks[0].staves[0].bars[0].voices[0][0].notes[0])
      .toMatchObject({ string: 0, fret: 0 });
    expect(score.tracks[1].staves[0].bars[0].voices[0][0].notes[0])
      .toMatchObject({ string: 0, fret: 0 });
    const drums = stringFrets(score, 2);
    expect(drums.length).toBeGreaterThan(0);
    for (const pair of drums) expect(pair).toEqual([null, null]);
  });

  it('reads the same [string, fret] lists from all three formats', async () => {
    const scores = await Promise.all(['demo.gp', 'demo.gp5', 'demo.gpx'].map(read));
    for (const track of [0, 1]) {
      const lists = scores.map((score) => stringFrets(score, track));
      expect(lists[1]).toEqual(lists[0]);
      expect(lists[2]).toEqual(lists[0]);
    }
  });

  it("takes a tied note's fret from the note it continues in demo.gp5", async () => {
    const score = await read('demo.gp5');
    const bar = score.tracks[0].staves[0].bars[3].voices[0];
    expect(bar[0].notes[0]).toMatchObject({ tieOrigin: true, string: 2, fret: 0 });
    expect(bar[1].notes[0]).toMatchObject({ tieDestination: true, string: 2, fret: 0 });
  });
});
