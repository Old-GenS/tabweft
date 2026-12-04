import { readFileSync } from 'node:fs';
import { INSTRUMENTS, parseSong } from 'toneweft';
import { describe, expect, it } from 'vitest';
import { convert } from '../src/convert/toSong.ts';
import { DURATIONS, spell } from '../src/convert/durations.ts';
import { drumName, patchFor } from '../src/convert/instruments.ts';
import { playOrder } from '../src/convert/repeats.ts';
import type { GpMasterBar } from '../src/gp/model.ts';
import { child, parseXml, text } from '../src/gp/xml.ts';
import { detectFormat, gp5Version, readGp5, readGuitarPro } from '../src/index.ts';

const demo = new Uint8Array(readFileSync(new URL('../public/demo.gp', import.meta.url)));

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
    expect(drumName(36)).toBe('k');
    expect(drumName(38)).toBe('s');
    expect(drumName(42)).toBe('h');
    expect(drumName(72)).toBeNull();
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
    expect(result.barSource).toEqual([1, 2, 3, 4, 1, 2, 3, 5, 6, 7, 8]);
    expect(result.sections.get(1)).toBe('A Riff');
    expect(result.sections.get(9)).toBe('B Outro');
    expect(result.text).toContain('@bar 9 tempo=88');
  });

  it('writes ties, bends, slides, palm mutes, triplets and drums', async () => {
    const { text: song } = convert(await readGuitarPro(demo));
    expect(song).toContain('D3/2~ D3/4');
    expect(song).toContain('A3/8^ B3/8');
    expect(song).toContain('A3/4^ B3/4');
    expect(song).toContain("E2/8'");
    expect(song).toContain('B3/8t');
    expect(song).toContain('[k h]/8');
  });

  it('scales the tempo and mutes tracks', async () => {
    const result = convert(await readGuitarPro(demo), { speed: 0.5, muted: new Set(['drums']) });
    expect(result.text).toContain('tempo: 50');
    expect(result.text).toContain('@bar 9 tempo=44');
    expect(result.text).toMatch(/track drums role=drums inst=bank:studio-kit vol=0\n/);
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
