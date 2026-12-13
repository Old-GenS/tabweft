// Browser check: starts a Vite server on a free port, opens the page in headless Chromium (muted),
// loads the example (or a Guitar Pro file given as an argument), plays it, and checks the master
// and track volumes, live mute, Sound menus, the wide tab panel, speed, loops and dropping a file
// outside the drop zone. It fails on any
// page error or when no sound is produced.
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
  await page.viewport(1400, 900);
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

  const songBars = await ev(`window.tabweft.song.bars.length`);
  const songSeconds = await ev(`(() => {
    const song = window.tabweft.song;
    return window.tabweft.tickToSeconds(song, song.totalTicks);
  })()`);
  // Short files would end before the later checks; loop them so playback continues throughout.
  if (songSeconds < 12) {
    await ev(`(() => {
      document.getElementById('loop-from').value = '1';
      document.getElementById('loop-to').value = '${songBars}';
      const on = document.getElementById('loop-on');
      on.checked = true;
      on.dispatchEvent(new Event('change'));
    })()`);
  }
  const playWait = Math.min(2500, Math.max(200, Math.round(songSeconds * 700)));
  await ev(`document.getElementById('play').click()`);
  await sleep(playWait);
  const state = await ev(`(() => { const e = window.tabweft.engine; return { playing: e.playing, position: e.position, level: Math.max(...e.levels()) }; })()`);
  check(state.playing, 'plays after Play');
  check(
    state.position > Math.min(1, songSeconds * 0.5),
    `position moves (${state.position.toFixed(2)} s)`,
  );
  check(state.level > 0.001, `makes sound (level ${state.level.toFixed(4)})`);
  const cursorA = await ev(`document.querySelector('.tab-cursor-line')?.getAttribute('x1') ?? ''`);
  await sleep(500);
  const cursorB = await ev(`document.querySelector('.tab-cursor-line')?.getAttribute('x1') ?? ''`);
  check(cursorA !== '' && cursorB !== '' && cursorA !== cursorB, `tab cursor moves (${cursorA} -> ${cursorB})`);

  const panel = await ev(`(() => ({
    width: document.querySelector('.tab-panel').getBoundingClientRect().width,
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  }))()`);
  check(panel.width > 900, `tab panel is ${Math.round(panel.width)} px wide at 1400 px`);
  check(!panel.overflow, 'no sideways scroll at 1400 px');

  const master = await ev(`(() => {
    const slider = document.getElementById('master');
    slider.value = '30';
    slider.dispatchEvent(new Event('input'));
    return { volume: window.tabweft.engine.volume, playing: window.tabweft.engine.playing };
  })()`);
  check(Math.abs(master.volume - 0.3) < 1e-9, `master slider sets engine volume ${master.volume}`);
  check(master.playing, 'keeps playing after a master volume change');

  const trackVolume = await ev(`(() => {
    const engine = window.tabweft.engine;
    const before = engine.song;
    const id = window.tabweft.conversion.tracks[0].id;
    const slider = document.querySelector('#tracks li input[type="range"]');
    slider.value = '40';
    slider.dispatchEvent(new Event('input'));
    return { volume: engine.getLayerVolume(id), same: engine.song === before, playing: engine.playing };
  })()`);
  check(Math.abs(trackVolume.volume - 0.4) < 1e-9, `track slider sets layer volume ${trackVolume.volume}`);
  check(trackVolume.same, 'track volume changes without reloading the song');
  check(trackVolume.playing, 'keeps playing after a track volume change');

  const seeked = await ev(`(() => {
    const conv = window.tabweft.conversion;
    const song = window.tabweft.song;
    const engine = window.tabweft.engine;
    const lastBar = Math.max(...conv.barSource) - 1;
    if (lastBar === 0) return { skipped: true };
    const position = engine.position;
    let current = 0;
    for (let i = 0; i < song.bars.length; i += 1) {
      if (window.tabweft.tickToSeconds(song, song.bars[i].startTick) <= position) current = i;
    }
    const written = Math.min(3, lastBar);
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
  if (seeked.skipped) {
    console.log('skip clicking a tab bar seeks (one bar)');
  } else {
    check(
      seeked.clicked && seeked.expected !== null && Math.abs(seeked.actual - seeked.expected) < 0.1,
      `clicking a tab bar seeks (${seeked.actual.toFixed(2)} s, expected ${seeked.expected?.toFixed(2)})`,
    );
  }
  if (shots) await page.screenshot(`${shots}/desktop.png`);

  await ev(`(() => { const s = document.getElementById('speed'); s.value = '50'; s.dispatchEvent(new Event('change')); })()`);
  await sleep(800);
  const slow = await ev(`({ playing: window.tabweft.engine.playing, tempo: window.tabweft.song.meta.tempo })`);
  check(slow.playing, 'keeps playing after a speed change');

  const mute = await ev(`(() => {
    const engine = window.tabweft.engine;
    const before = engine.song;
    const id = window.tabweft.conversion.tracks[0].id;
    document.querySelector('#tracks input[type="checkbox"]').click();
    return { volume: engine.getLayerVolume(id), same: engine.song === before, playing: engine.playing };
  })()`);
  check(mute.volume === 0, `unticking a track sets its layer volume ${mute.volume}`);
  check(mute.same, 'muting does not reload the song');
  check(mute.playing, 'keeps playing after muting a track');

  const sound = await ev(`(() => {
    const engine = window.tabweft.engine;
    const before = engine.song;
    const select = document.querySelector('#tracks select');
    if (!select) return null;
    const li = select.closest('li');
    const index = [...document.querySelectorAll('#tracks li')].indexOf(li);
    const option = [...select.options].find((candidate) => candidate.value !== select.value);
    if (!option) return null;
    select.value = option.value;
    select.dispatchEvent(new Event('change'));
    return { changed: option.value, index, same: engine.song === before };
  })()`);
  if (!sound) {
    console.log('skip Sound menu (no guitar or bass track)');
  } else {
    await sleep(800);
    const soundState = await ev(`(() => {
      const track = window.tabweft.conversion.tracks[${sound.index}];
      const line = window.tabweft.conversion.text.split('\\n')
        .find((l) => l.startsWith('track ' + track.id + ' '));
      return {
        patch: track.patch,
        line,
        same: window.tabweft.engine.song === window.tabweft.song,
        playing: window.tabweft.engine.playing,
      };
    })()`);
    check(soundState.patch === sound.changed, `Sound menu picks ${sound.changed}`);
    check(
      new RegExp(`inst=bank:${sound.changed}(\\s|$)`).test(soundState.line ?? ''),
      'converted guitar line has the chosen sound',
    );
    check(!sound.same, 'a sound change reloads the song');
    check(soundState.playing, 'keeps playing after a sound change');
  }

  const loopFrom = songBars >= 3 ? 2 : 1;
  const loopTo = songBars >= 3 ? 3 : songBars;
  await ev(`(() => {
    document.getElementById('loop-from').value = '${loopFrom}';
    document.getElementById('loop-to').value = '${loopTo}';
    const on = document.getElementById('loop-on'); on.checked = true; on.dispatchEvent(new Event('change'));
  })()`);
  await sleep(300);
  const loop = await ev(`window.tabweft.engine.loop && [window.tabweft.engine.loop.fromBar, window.tabweft.engine.loop.toBar]`);
  check(loop && loop[0] === loopFrom && loop[1] === loopTo, `loop set to bars ${loop}`);

  await ev(`document.getElementById('play').click()`);
  await sleep(300);
  check(!(await ev(`window.tabweft.engine.playing`)), 'pauses after Pause');

  await page.viewport(390, 844, 2);
  await sleep(400);
  if (shots) await page.screenshot(`${shots}/phone.png`);
  const overflow = await ev(`document.documentElement.scrollWidth > window.innerWidth`);
  check(!overflow, 'no sideways scroll at phone width');

  // A file dropped outside the drop zone must open in the page; an uncancelled drop makes the
  // browser open the file itself (Firefox downloads it).
  const drop = await ev(`(async () => {
    const bytes = await (await fetch('demo.gp5')).arrayBuffer();
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'dropped.gp5'));
    const target = document.getElementById('player');
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    target.dispatchEvent(over);
    const dropped = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    target.dispatchEvent(dropped);
    return over.defaultPrevented && dropped.defaultPrevented;
  })()`);
  await sleep(800);
  const opened = await ev(`window.tabweft.fileName`);
  check(drop && opened === 'dropped.gp5', `file dropped on the player opens (${opened})`);
} finally {
  await page.close();
  await server.close();
}

for (const p of problems.filter((p) => p.startsWith('page') || p.startsWith('console'))) console.log(`FAIL ${p}`);
console.log(problems.length ? `\n${problems.length} problem(s)` : '\nbrowser check passed');
process.exitCode = problems.length ? 1 : 0;
