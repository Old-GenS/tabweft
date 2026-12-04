// Measures every Toneweft bank instrument the converter can pick, so the converter can set each
// track's default `vol=` from a loudness table instead of one level for all sounds. It renders one
// short phrase per instrument offline in headless Chromium, through the real engine, and measures
// the K-weighted output with the same BS.1770-4 gated loudness the balance check uses.
//   npm run measure:levels        (rewrites src/convert/levels.ts)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { INSTRUMENTS } from 'toneweft';
import { openEdge } from '../node_modules/toneweft/tools/browser/cdp.mjs';
import { gatedLoudness } from '../node_modules/toneweft/tools/browser/gated-loudness.mjs';
import { BASS_SOUNDS, GUITAR_SOUNDS, patchFor } from '../src/convert/instruments.ts';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const commit = /#([0-9a-f]{7,40})/.exec(pkg.dependencies.toneweft)?.[1] ?? 'unknown';

// Every id patchFor can return: one fake track per General MIDI program, the type fallbacks, and a
// drum track, plus every id the Sound menus offer and the studio kit.
const fake = (program, type = '', drums = false) => ({ name: '', type, program, drums, staves: [] });
const ids = new Set();
for (let program = 0; program < 128; program += 1) ids.add(patchFor(fake(program)));
for (const type of ['bass', 'nylon', 'steel', 'acoustic', 'guitar', 'banjo', 'ukulele', 'mandolin', 'piano', 'other', '']) {
  ids.add(patchFor(fake(null, type)));
}
ids.add(patchFor(fake(0, 'drumKit', true)));
for (const id of [...GUITAR_SOUNDS, ...BASS_SOUNDS, 'studio-kit']) ids.add(id);

// The role the converter gives a track with this sound, and the register a real part sits in. A
// plucked string that sounds an octave below the written note is fed an octave up, as the
// converter does, so every instrument is measured at the same sounding pitch.
function phrase(id) {
  const role = id === 'studio-kit' ? 'drums' : BASS_SOUNDS.includes(id) ? 'bass' : 'lead';
  const bars = role === 'drums'
    ? '| [k h]/8 h/8 h/8 h/8 [s h]/8 h/8 h/8 h/8 |'
    : '';
  if (role === 'drums') {
    return [
      'title: Levels',
      'composer: Tabweft',
      'year: 2026',
      'source: original',
      'category: originals',
      'style: studio',
      'key: C major',
      'tempo: 100',
      'time: 4/4',
      '',
      'track probe role=drums inst=bank:studio-kit vol=1',
      ...Array(4).fill(bars),
      '',
    ].join('\n');
  }
  let root = role === 'bass' ? 36 : 60;
  if (INSTRUMENTS[id]?.string?.octave === -1) root += 12;
  const notes = [0, 4, 7, 12, 0, 4, 7, 12].map((step) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][(root + step) % 12]}${Math.floor((root + step) / 12) - 1}/8`);
  const bar = `| v=88 ${notes.join(' ')} |`;
  return [
    'title: Levels',
    'composer: Tabweft',
    'year: 2026',
    'source: original',
    'category: originals',
    'style: studio',
    'key: C major',
    'tempo: 100',
    'time: 4/4',
    '',
    `track probe role=${role} inst=bank:${id} vol=1`,
    ...Array(4).fill(bar),
    '',
  ].join('\n');
}

const probes = [...ids].sort().map((id) => ({ id, text: phrase(id) }));

const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
const base = new URL(url).pathname;
const page = await openEdge();
let out = {};
try {
  await page.goto(url, 2500);
  out = await page.ev(`(async () => {
    const { parseSong } = await import(${JSON.stringify(base + 'node_modules/toneweft/src/music/song.ts')});
    const { buildTimeline } = await import(${JSON.stringify(base + 'node_modules/toneweft/src/music/timing.ts')});
    const { Engine } = await import(${JSON.stringify(base + 'node_modules/toneweft/src/audio/engine.ts')});
    const results = {};
    const errors = {};
    ${gatedLoudness.toString()}
    for (const probe of ${JSON.stringify(probes)}) {
      try {
        const parsed = parseSong(probe.text);
        if (!parsed.ok) { errors[probe.id] = parsed.errors.slice(0, 3).join('; '); continue; }
        const song = parsed.song;
        const rate = 48000;
        const duration = buildTimeline(song).duration + 1;
        const ctx = new OfflineAudioContext(2, Math.ceil(duration * rate), rate);
        const silent = ctx.createGain();
        silent.gain.value = 0;
        silent.connect(ctx.destination);
        const panners = [];
        const original = BaseAudioContext.prototype.createStereoPanner;
        BaseAudioContext.prototype.createStereoPanner = function () {
          const panner = original.call(this);
          panners.push(panner);
          return panner;
        };
        const engine = new Engine(ctx, { destination: silent, meters: false });
        engine.load(song);
        BaseAudioContext.prototype.createStereoPanner = original;
        const pan = panners[panners.length - 1];
        if (!pan) { errors[probe.id] = 'no track channel'; continue; }
        // The same K-weighting the balance check applies to each track tap: +4 dB above 1.7 kHz and
        // a gentle high-pass below 40 Hz.
        const shelf = ctx.createBiquadFilter();
        shelf.type = 'highshelf';
        shelf.frequency.value = 1681.97;
        shelf.gain.value = 4;
        const highpass = ctx.createBiquadFilter();
        highpass.type = 'highpass';
        highpass.frequency.value = 38.13;
        highpass.Q.value = 0.5;
        pan.connect(shelf);
        shelf.connect(highpass);
        highpass.connect(ctx.destination);
        engine.bookOffline(ctx);
        const buffer = await ctx.startRendering();
        const data = buffer.getChannelData(0);
        const loudness = gatedLoudness(data, 0, data.length, rate);
        results[probe.id] = Math.round(loudness * 10) / 10;
      } catch (error) {
        errors[probe.id] = String(error && error.stack || error);
      }
    }
    return { results, errors };
  })()`);
} finally {
  await page.close();
  await server.close();
}

const errors = out.errors ?? {};
if (Object.keys(errors).length > 0) {
  console.error('level measurement failed for:');
  for (const [id, error] of Object.entries(errors)) console.error(`  ${id}: ${error}`);
  process.exit(1);
}
const table = out.results;
for (const id of Object.keys(table)) console.log(`${id.padEnd(20)} ${table[id].toFixed(1)} LUFS`);
writeFileSync(join(root, 'src/convert/levels.ts'), [
  '// Generated by `npm run measure:levels`; do not edit.',
  '//',
  '// BS.1770-4 gated loudness (LUFS) at `vol=1` for every Toneweft bank instrument the converter',
  '// can pick, measured in headless Chromium at 48 kHz from Toneweft',
  `// ${commit}. Each is a four-bar 4/4 phrase at tempo 100: eighth`,
  '// notes over root, third, fifth and octave at velocity 88, or a kick/snare/hi-hat eighth-note',
  '// groove for the drum kit, through the `studio` style with the balance check\'s K-weighting.',
  '// `vol=` is a linear gain, so a track at `vol=g` measures `PATCH_LOUDNESS[id] + 20*log10(g)`.',
  'export const PATCH_LOUDNESS: Record<string, number> = {',
  ...Object.keys(table).sort().map((id) => `  '${id}': ${table[id].toFixed(1)},`),
  '};',
  '',
].join('\n'));
console.log(`\nwrote src/convert/levels.ts (${Object.keys(table).length} instruments)`);
