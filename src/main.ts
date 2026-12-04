// The player page: open a Guitar Pro file, convert it to a Toneweft song and play it. Muting a
// track or changing the speed converts the file again and reloads the song where it was.

import { barAt, buildTimeline, Engine, parseSong, secondsToTick, STYLE_DEFS, STYLES, tickToSeconds, type Song, type StyleId } from 'toneweft';
import { convert, readGuitarPro, type Conversion, type GpScore } from './index.ts';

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
    updatePlayButton();
  } catch (e) {
    showError((e as Error).message);
  }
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
    if (engine && !engine.playing && playButton.textContent === 'Pause') updatePlayButton();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// Exposed for the browser check and for debugging in the console.
Object.assign(window, { tabweft: { get engine() { return engine; }, get song() { return song; }, get conversion() { return conversion; }, tickToSeconds } });
