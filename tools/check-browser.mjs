// Browser check: starts a Vite server on a free port, opens the page in headless Chromium (muted),
// loads the example (or a Guitar Pro file given as an argument), plays it, changes the speed,
// mutes a track and sets a loop, and fails on any page error or when no sound is produced.
// It reuses Toneweft's DevTools helper, which ships in the toneweft package.
//   npm run check:browser
//   npm run check:browser -- path/to/song.gp
//   SHOTS=tmp/shots npm run check:browser     (also saves desktop and phone screenshots)
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { openEdge, sleep } from '../node_modules/toneweft/tools/browser/cdp.mjs';

const file = process.argv[2] ? resolve(process.argv[2]) : null;
const shots = process.env.SHOTS;
const root = resolve(import.meta.dirname, '..');
const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
const page = await openEdge();
const problems = [];
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) problems.push(message);
};

try {
  page.onEvent((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') problems.push(`page error: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') problems.push(`console error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  });
  await page.viewport(1100, 900);
  await page.goto(url, 2500);
  const ev = page.ev;

  if (file) {
    const { result: doc } = await page.send('DOM.getDocument');
    const { result: input } = await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#file' });
    await page.send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [file] });
  } else {
    await ev(`document.getElementById('demo').click()`);
  }
  await sleep(1500);
  const error = await ev(`document.getElementById('error').hidden ? '' : document.getElementById('error').textContent`);
  check(!error, `file opens${error ? `: ${error}` : ''}`);
  const tracks = await ev(`document.querySelectorAll('#tracks li').length`);
  check(tracks > 0, `track list shows ${tracks} tracks`);
  check(await ev(`!document.getElementById('player').hidden`), 'player is shown');
  const tab = await ev(`(() => {
    const empty = document.getElementById('tab-empty');
    return { rows: document.querySelectorAll('#tab-view svg').length, empty: !empty.hidden };
  })()`);
  check(tab.rows > 0 || tab.empty, `tab view shows ${tab.rows} row(s)`);

  await ev(`document.getElementById('play').click()`);
  await sleep(2500);
  const state = await ev(`(() => { const e = window.tabweft.engine; return { playing: e.playing, position: e.position, level: Math.max(...e.levels()) }; })()`);
  check(state.playing, 'plays after Play');
  check(state.position > 1, `position moves (${state.position.toFixed(2)} s)`);
  check(state.level > 0.001, `makes sound (level ${state.level.toFixed(4)})`);
  const cursorA = await ev(`document.querySelector('.tab-cursor-line')?.getAttribute('x1') ?? ''`);
  await sleep(500);
  const cursorB = await ev(`document.querySelector('.tab-cursor-line')?.getAttribute('x1') ?? ''`);
  check(cursorA !== '' && cursorB !== '' && cursorA !== cursorB, `tab cursor moves (${cursorA} -> ${cursorB})`);

  const seeked = await ev(`(() => {
    const conv = window.tabweft.conversion;
    const song = window.tabweft.song;
    const engine = window.tabweft.engine;
    const position = engine.position;
    let current = 0;
    for (let i = 0; i < song.bars.length; i += 1) {
      if (window.tabweft.tickToSeconds(song, song.bars[i].startTick) <= position) current = i;
    }
    const written = 3;
    let found = -1;
    for (let i = current + 1; i < conv.barSource.length; i += 1) {
      if (conv.barSource[i] === written + 1) { found = i; break; }
    }
    if (found < 0) {
      for (let i = 0; i < conv.barSource.length; i += 1) {
        if (conv.barSource[i] === written + 1) { found = i; break; }
      }
    }
    const expected = found < 0 ? null : window.tabweft.tickToSeconds(song, song.bars[found].startTick);
    const el = document.querySelector('[data-bar="' + written + '"]');
    if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return { clicked: !!el, expected, actual: engine.position };
  })()`);
  check(
    seeked.clicked && seeked.expected !== null && Math.abs(seeked.actual - seeked.expected) < 0.1,
    `clicking a tab bar seeks (${seeked.actual.toFixed(2)} s, expected ${seeked.expected?.toFixed(2)})`,
  );
  if (shots) await page.screenshot(`${shots}/desktop.png`);

  await ev(`(() => { const s = document.getElementById('speed'); s.value = '50'; s.dispatchEvent(new Event('change')); })()`);
  await sleep(800);
  const slow = await ev(`({ playing: window.tabweft.engine.playing, tempo: window.tabweft.song.meta.tempo })`);
  check(slow.playing, 'keeps playing after a speed change');

  await ev(`document.querySelector('#tracks input').click()`);
  await sleep(800);
  const mutedVol = await ev(`window.tabweft.conversion.text.split('\\n').find((l) => l.startsWith('track '))`);
  check(/vol=0(\s|$)/.test(mutedVol), 'unticking a track writes it at vol=0');
  check(await ev(`window.tabweft.engine.playing`), 'keeps playing after muting a track');

  await ev(`(() => {
    document.getElementById('loop-from').value = '2';
    document.getElementById('loop-to').value = '3';
    const on = document.getElementById('loop-on'); on.checked = true; on.dispatchEvent(new Event('change'));
  })()`);
  await sleep(300);
  const loop = await ev(`window.tabweft.engine.loop && [window.tabweft.engine.loop.fromBar, window.tabweft.engine.loop.toBar]`);
  check(loop && loop[0] === 2 && loop[1] === 3, `loop set to bars ${loop}`);

  await ev(`document.getElementById('play').click()`);
  await sleep(300);
  check(!(await ev(`window.tabweft.engine.playing`)), 'pauses after Pause');

  if (shots) {
    await page.viewport(390, 844, 2);
    await sleep(400);
    await page.screenshot(`${shots}/phone.png`);
    const overflow = await ev(`document.documentElement.scrollWidth > window.innerWidth`);
    check(!overflow, 'no sideways scroll at phone width');
  }
} finally {
  await page.close();
  await server.close();
}

for (const p of problems.filter((p) => p.startsWith('page') || p.startsWith('console'))) console.log(`FAIL ${p}`);
console.log(problems.length ? `\n${problems.length} problem(s)` : '\nbrowser check passed');
process.exitCode = problems.length ? 1 : 0;
