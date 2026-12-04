// The player page: open a Guitar Pro file, convert it to a Toneweft song and play it. Muting a
// track or changing the speed converts the file again and reloads the song where it was.

import { barAt, buildTimeline, Engine, parseSong, secondsToTick, STYLE_DEFS, STYLES, tickToSeconds, type Song, type StyleId } from 'toneweft';
import { convert, readGuitarPro, type Conversion, type GpScore } from './index.ts';
import { cursorAt, layoutTab, tabStaves, type TabLayout, type TabStaff } from './ui/tabLayout.ts';
import { renderTab, TabCursor } from './ui/tab.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const drop = $<HTMLLabelElement>('drop');
const fileInput = $<HTMLInputElement>('file');
const errorBox = $<HTMLParagraphElement>('error');
const player = $<HTMLElement>('player');
const playButton = $<HTMLButtonElement>('play');
const seek = $<HTMLInputElement>('seek');
const styleSelect = $<HTMLSelectElement>('style');
const speedInput = $<HTMLInputElement>('speed');
const loopFrom = $<HTMLInputElement>('loop-from');
const loopTo = $<HTMLInputElement>('loop-to');
const loopOn = $<HTMLInputElement>('loop-on');
const tabTrackSelect = $<HTMLSelectElement>('tab-track');
const tabView = $<HTMLDivElement>('tab-view');
const tabEmpty = $<HTMLParagraphElement>('tab-empty');

let score: GpScore | null = null;
let fileName = '';
let conversion: Conversion | null = null;
let song: Song | null = null;
let duration = 0;
let ctx: AudioContext | null = null;
let engine: Engine | null = null;
let style: StyleId = 'studio';
let speed = 1;
let pendingPosition = 0;
let dragging = false;
const muted = new Set<string>();
let tabChoices: TabStaff[] = [];
let tabTrack = 0;
let tabStaff = 0;
let tabLayout: TabLayout | null = null;
let tabCursor: TabCursor | null = null;
let tabRenderFrame = 0;
let tabCursorRow = -1;
let tabUserScrollAt = 0;
let tabSuppressScroll = false;

for (const id of STYLES) styleSelect.add(new Option(STYLE_DEFS[id].name, id, id === style, id === style));

function showError(message: string): void {
  errorBox.textContent = message;
  errorBox.hidden = message === '';
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function position(): number {
  return engine ? engine.position : pendingPosition;
}

/** Converts the score with the current settings and loads it, keeping the playing position. */
function rebuild(keepFrom: { seconds: number; speed: number } | null): void {
  if (!score) return;
  conversion = convert(score, { style, speed, muted, fileName });
  const parsed = parseSong(conversion.text);
  if (!parsed.ok) {
    showError(`The converted song did not parse: ${parsed.errors.slice(0, 3).join('; ')}`);
    return;
  }
  song = parsed.song;
  duration = buildTimeline(song).duration;
  // All tempos scale together, so a position scales by the speed ratio.
  const seconds = keepFrom ? Math.min(duration, (keepFrom.seconds * keepFrom.speed) / speed) : 0;
  if (engine) {
    const wasPlaying = engine.playing;
    engine.load(song);
    engine.setStyle(style);
    applyLoop();
    engine.seek(seconds);
    if (wasPlaying) engine.play();
  } else {
    pendingPosition = seconds;
  }
  $('text').textContent = conversion.text;
  const warnings = $('warnings');
  warnings.replaceChildren(...conversion.warnings.map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  const bars = conversion.barSource.length;
  loopFrom.max = loopTo.max = String(bars);
  if (Number(loopTo.value) > bars || !keepFrom) loopTo.value = String(Math.min(bars, 8));
  if (Number(loopFrom.value) > bars || !keepFrom) loopFrom.value = '1';
}

function renderTracks(): void {
  if (!conversion) return;
  const list = $('tracks');
  list.replaceChildren(...conversion.tracks.map((t) => {
    const li = document.createElement('li');
    const label = document.createElement('label');
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !muted.has(t.id) });
    box.addEventListener('change', () => {
      if (box.checked) muted.delete(t.id);
      else muted.add(t.id);
      rebuild({ seconds: position(), speed });
    });
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: t.name });
    label.append(box, name);
    const meta = Object.assign(document.createElement('span'), { className: 'meta', textContent: `${t.patch.replace(/-/g, ' ')} · ${t.role}` });
    li.append(label, meta);
    return li;
  }));
}

async function openFile(file: File | { name: string; bytes: Uint8Array }): Promise<void> {
  showError('');
  try {
    const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes;
    const read = await readGuitarPro(bytes);
    engine?.pause();
    score = read;
    fileName = file.name;
    muted.clear();
    speed = 1;
    speedInput.value = '100';
    $('speed-out').textContent = '100%';
    loopOn.checked = false;
    rebuild(null);
    if (!song) return;
    $('title').textContent = song.meta.title;
    $('artist').textContent = song.meta.composer === 'Unknown' ? '' : song.meta.composer;
    renderTracks();
    player.hidden = false;
    setupTab();
    updatePlayButton();
  } catch (e) {
    showError((e as Error).message);
  }
}

function scheduleTabRender(): void {
  if (tabRenderFrame) return;
  tabRenderFrame = requestAnimationFrame(() => {
    tabRenderFrame = 0;
    renderTabView();
  });
}

function renderTabView(): void {
  if (!score || tabChoices.length === 0 || tabView.hidden) return;
  const width = tabView.clientWidth;
  if (width <= 0) return;
  tabLayout = layoutTab(score, tabTrack, tabStaff, width);
  renderTab(tabView, tabLayout);
  tabCursor = new TabCursor(tabView);
  tabCursorRow = -1;
}

/** Fills the track picker on open; an empty score needs no tab view. */
function setupTab(): void {
  tabChoices = score ? tabStaves(score) : [];
  tabTrackSelect.replaceChildren(...tabChoices.map((choice, i) => new Option(choice.label, String(i))));
  tabTrackSelect.disabled = tabChoices.length === 0;
  tabEmpty.hidden = tabChoices.length > 0;
  tabView.hidden = tabChoices.length === 0;
  tabLayout = null;
  tabCursor = null;
  tabCursorRow = -1;
  if (tabChoices.length === 0) {
    tabView.replaceChildren();
    return;
  }
  tabTrackSelect.value = '0';
  tabTrack = tabChoices[0].track;
  tabStaff = tabChoices[0].staff;
  scheduleTabRender();
}

function scrollTabRow(rowIndex: number): void {
  const row = tabLayout?.rows[rowIndex];
  if (!row) return;
  const viewHeight = tabView.clientHeight;
  const top = row.y;
  const bottom = row.y + row.height;
  if (top >= tabView.scrollTop && bottom <= tabView.scrollTop + viewHeight) return;
  let target = top - viewHeight / 3;
  if (bottom > target + viewHeight) target = bottom - viewHeight;
  target = Math.max(0, target);
  if (Math.abs(tabView.scrollTop - target) < 1) return;
  tabSuppressScroll = true;
  tabView.scrollTop = target;
}

function updateTabCursor(): void {
  if (!song || !conversion || !tabLayout || !tabCursor) return;
  const tick = Math.min(song.totalTicks, Math.max(0, secondsToTick(song, position())));
  const bar = barAt(song, tick);
  const written = conversion.barSource[bar.number - 1];
  if (written === undefined) return;
  const master = written - 1;
  const fraction = bar.ticks > 0 ? Math.min(1, Math.max(0, (tick - bar.startTick) / bar.ticks)) : 0;
  tabCursor.move(tabLayout, master, fraction);
  const at = cursorAt(tabLayout, master, fraction);
  if (!at || at.row === tabCursorRow) return;
  tabCursorRow = at.row;
  if (performance.now() - tabUserScrollAt > 3000) scrollTabRow(at.row);
}

function ensureEngine(): Engine {
  if (!engine || !ctx) {
    ctx = new AudioContext();
    engine = new Engine(ctx);
    engine.onEnded = updatePlayButton;
    if (song) {
      engine.load(song);
      engine.setStyle(style);
      applyLoop();
      engine.seek(pendingPosition);
    }
  }
  return engine;
}

function applyLoop(): void {
  if (!engine || !song) return;
  if (!loopOn.checked) {
    engine.setLoop(null);
    return;
  }
  const bars = song.bars.length;
  const from = Math.min(bars, Math.max(1, Math.round(Number(loopFrom.value) || 1)));
  const to = Math.min(bars, Math.max(from, Math.round(Number(loopTo.value) || from)));
  loopFrom.value = String(from);
  loopTo.value = String(to);
  engine.setLoop({ fromBar: from, toBar: to });
}

function updatePlayButton(): void {
  const playing = engine?.playing ?? false;
  playButton.textContent = playing ? 'Pause' : 'Play';
  playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
}

playButton.addEventListener('click', async () => {
  if (!song) return;
  const e = ensureEngine();
  if (e.playing) e.pause();
  else {
    await ctx!.resume();
    // Starting inside a loop is expected; starting after its end jumps to its start.
    if (e.loop && (e.position < e.loop.start || e.position >= e.loop.end)) e.seek(e.loop.start);
    e.play();
  }
  updatePlayButton();
});

$('stop').addEventListener('click', () => {
  if (engine) {
    engine.pause();
    engine.seek(engine.loop ? engine.loop.start : 0);
  } else {
    pendingPosition = 0;
  }
  updatePlayButton();
});

seek.addEventListener('input', () => {
  dragging = true;
});
seek.addEventListener('change', () => {
  dragging = false;
  const seconds = (Number(seek.value) / 1000) * duration;
  if (engine) engine.seek(seconds);
  else pendingPosition = seconds;
});

styleSelect.addEventListener('change', () => {
  style = styleSelect.value as StyleId;
  engine?.setStyle(style);
});

speedInput.addEventListener('input', () => {
  $('speed-out').textContent = `${speedInput.value}%`;
});
speedInput.addEventListener('change', () => {
  $('speed-out').textContent = `${speedInput.value}%`;
  const old = speed;
  speed = Number(speedInput.value) / 100;
  rebuild({ seconds: position(), speed: old });
});

for (const el of [loopFrom, loopTo, loopOn]) el.addEventListener('change', () => {
  if (song && loopOn.checked) ensureEngine();
  applyLoop();
});

tabTrackSelect.addEventListener('change', () => {
  const choice = tabChoices[Number(tabTrackSelect.value)];
  if (!choice) return;
  tabTrack = choice.track;
  tabStaff = choice.staff;
  tabCursorRow = -1;
  scheduleTabRender();
});

tabView.addEventListener('scroll', () => {
  if (tabSuppressScroll) {
    tabSuppressScroll = false;
    return;
  }
  tabUserScrollAt = performance.now();
});

tabView.addEventListener('click', (event) => {
  const target = (event.target as Element | null)?.closest('[data-bar]');
  if (!target || !song || !conversion) return;
  const written = Number(target.getAttribute('data-bar'));
  if (!Number.isFinite(written)) return;
  const tick = Math.min(song.totalTicks - 1, Math.max(0, secondsToTick(song, position())));
  const current = barAt(song, tick).number;
  let found = -1;
  for (let i = current; i < conversion.barSource.length; i += 1) {
    if (conversion.barSource[i] === written + 1) {
      found = i;
      break;
    }
  }
  if (found < 0) {
    for (let i = 0; i < conversion.barSource.length; i += 1) {
      if (conversion.barSource[i] === written + 1) {
        found = i;
        break;
      }
    }
  }
  if (found < 0) return;
  const seconds = tickToSeconds(song, song.bars[found].startTick);
  if (engine) engine.seek(seconds);
  else pendingPosition = seconds;
});

const tabResize = new ResizeObserver(() => {
  const width = tabView.clientWidth;
  if (tabLayout && Math.abs(tabLayout.width - width) < 0.5) return;
  scheduleTabRender();
});
tabResize.observe(tabView);

$('download').addEventListener('click', () => {
  if (!score) return;
  const text = convert(score, { style, speed, muted, fileName }).text;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = `${fileName.replace(/\.[^.]+$/, '') || 'song'}.song`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('demo').addEventListener('click', async () => {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}demo.gp`);
    if (!response.ok) throw new Error(`could not load the example (${response.status})`);
    await openFile({ name: 'demo.gp', bytes: new Uint8Array(await response.arrayBuffer()) });
  } catch (e) {
    showError((e as Error).message);
  }
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void openFile(file);
  fileInput.value = '';
});
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const file = e.dataTransfer?.files[0];
  if (file) void openFile(file);
});

function tick(): void {
  if (song && conversion) {
    const now = position();
    if (!dragging) seek.value = String(duration > 0 ? Math.round((now / duration) * 1000) : 0);
    const bar = barAt(song, Math.min(song.totalTicks - 1, secondsToTick(song, now))).number;
    const source = conversion.barSource[bar - 1];
    const bars = conversion.barSource.length;
    $('bar').textContent = `Bar ${bar} of ${bars}${source !== bar ? ` (Guitar Pro bar ${source})` : ''}`;
    let section = '';
    for (const [start, name] of conversion.sections) if (start <= bar) section = name;
    $('section').textContent = section;
    $('time').textContent = `${formatTime(now)} / ${formatTime(duration)}`;
    updateTabCursor();
    if (engine && !engine.playing && playButton.textContent === 'Pause') updatePlayButton();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// Exposed for the browser check and for debugging in the console.
Object.assign(window, {
  tabweft: {
    get engine() { return engine; },
    get song() { return song; },
    get conversion() { return conversion; },
    get tabLayout() { return tabLayout; },
    tickToSeconds,
  },
});
