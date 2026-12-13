// The player page: open a Guitar Pro file, convert it to a Toneweft song and play it. Changing the
// speed, a track's sound or the file converts and reloads the song where it was; volume and mute
// changes are applied to the running engine without reloading.

import { barAt, buildTimeline, Engine, parseSong, secondsToTick, tickToSeconds, type Song } from 'toneweft';
import { convert, readGuitarPro, type Conversion, type GpScore } from './index.ts';
import { isBassTrack, isGuitarTrack, soundName } from './convert/instruments.ts';
import { cursorAt, layoutTab, tabStaves, type TabLayout, type TabStaff } from './ui/tabLayout.ts';
import { renderTab, TabCursor } from './ui/tab.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const drop = $<HTMLLabelElement>('drop');
const fileInput = $<HTMLInputElement>('file');
const errorBox = $<HTMLParagraphElement>('error');
const player = $<HTMLElement>('player');
const playButton = $<HTMLButtonElement>('play');
const seek = $<HTMLInputElement>('seek');
const masterInput = $<HTMLInputElement>('master');
const masterOut = $<HTMLOutputElement>('master-out');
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
let speed = 1;
let pendingPosition = 0;
let dragging = false;
let masterVolume = 70;
/** Track id -> the bank instrument chosen in its Sound menu. */
const patches = new Map<string, string>();
/** Track id -> its volume slider, 0 to 100. */
const trackVolumes = new Map<string, number>();
const muted = new Set<string>();
let tabChoices: TabStaff[] = [];
let tabTrack = 0;
let tabStaff = 0;
let tabLayout: TabLayout | null = null;
let tabCursor: TabCursor | null = null;
let tabRenderFrame = 0;
let tabCursorRow = -1;
let tabUserScrollAt = 0;
/** Scroll events before this time come from our own (smooth) scrolling, not the user. */
let tabOwnScrollUntil = 0;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be off or full; the page still works, it just forgets settings.
  }
}

const MASTER_KEY = 'tabweft:master';
const trackKey = (id: string) => `tabweft:track:${fileName}:${id}`;

function restoreMaster(): void {
  const raw = storageGet(MASTER_KEY);
  const stored = raw === null ? Number.NaN : Number(raw);
  masterVolume = Number.isFinite(stored) ? clamp(Math.round(stored), 0, 100) : 70;
  masterInput.value = String(masterVolume);
  masterOut.textContent = `${masterVolume}%`;
}

function trackVolume(id: string): number {
  return trackVolumes.get(id) ?? 100;
}

function saveTrack(id: string): void {
  storageSet(trackKey(id), JSON.stringify({
    volume: trackVolume(id),
    muted: muted.has(id),
    sound: patches.get(id) ?? null,
  }));
}

function restoreTrack(id: string, sounds: string[]): void {
  const raw = storageGet(trackKey(id));
  if (raw === null) return;
  try {
    const stored = JSON.parse(raw) as { volume?: unknown; muted?: unknown; sound?: unknown };
    if (typeof stored.volume === 'number' && Number.isFinite(stored.volume)) {
      trackVolumes.set(id, clamp(Math.round(stored.volume), 0, 100));
    }
    if (stored.muted === true) muted.add(id);
    if (typeof stored.sound === 'string' && sounds.includes(stored.sound)) {
      patches.set(id, stored.sound);
    }
  } catch {
    // A bad stored value is ignored; the track keeps its defaults.
  }
}

function volumeMap(): Map<string, number> {
  const map = new Map<string, number>();
  for (const id of trackVolumes.keys()) map.set(id, trackVolume(id) / 100);
  return map;
}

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
  conversion = convert(score, { speed, muted, fileName, patches, volumes: volumeMap() });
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
    applyLoop();
    engine.seek(seconds);
    applyVolume();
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

/** Applies the master volume and every track's live volume and mute to the running engine. */
function applyVolume(): void {
  if (!engine) return;
  engine.setVolume(masterVolume / 100);
  if (!conversion) return;
  for (const t of conversion.tracks) {
    engine.setLayerVolume(t.id, muted.has(t.id) ? 0 : trackVolume(t.id) / 100);
  }
}

function renderTracks(): void {
  if (!conversion) return;
  const list = $('tracks');
  list.replaceChildren(...conversion.tracks.map((t) => {
    const li = document.createElement('li');
    const label = document.createElement('label');
    const box = Object.assign(document.createElement('input'), {
      type: 'checkbox',
      checked: !muted.has(t.id),
    });
    box.setAttribute('aria-label', `${t.name} mute`);
    box.addEventListener('change', () => {
      if (box.checked) muted.delete(t.id);
      else muted.add(t.id);
      saveTrack(t.id);
      applyVolume();
    });
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: t.name });
    label.append(box, name);
    li.append(label);
    const select = document.createElement('select');
    select.className = 'sound';
    select.setAttribute('aria-label', `${t.name} sound`);
    const current = patches.get(t.id) ?? t.patch;
    for (const group of t.soundGroups) {
      const optgroup = document.createElement('optgroup');
      optgroup.label = group.label;
      for (const id of group.ids) {
        optgroup.append(new Option(soundName(id), id, id === current, id === current));
      }
      select.append(optgroup);
    }
    select.addEventListener('change', () => {
      patches.set(t.id, select.value);
      saveTrack(t.id);
      rebuild({ seconds: position(), speed });
      renderTracks();
    });
    li.append(select);
    const volume = Object.assign(document.createElement('input'), {
      type: 'range',
      min: '0',
      max: '100',
      step: '1',
      value: String(trackVolume(t.id)),
    });
    volume.setAttribute('aria-label', `${t.name} volume`);
    volume.addEventListener('input', () => {
      trackVolumes.set(t.id, Number(volume.value));
      saveTrack(t.id);
      applyVolume();
    });
    li.append(volume);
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
    patches.clear();
    trackVolumes.clear();
    // The stored track settings are keyed by track id, so read the ids from a first conversion.
    for (const t of convert(score, { fileName }).tracks) restoreTrack(t.id, t.sounds);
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
  // Open on the first real guitar: GP3-5 files keep vocals and other parts on guitar staves too.
  const start = Math.max(0, tabChoices.findIndex((choice) => {
    const track = score!.tracks[choice.track];
    return isGuitarTrack(track) && !isBassTrack(track);
  }));
  tabTrackSelect.value = String(start);
  tabTrack = tabChoices[start].track;
  tabStaff = tabChoices[start].staff;
  scheduleTabRender();
}

/**
 * Puts the row's top 8 px below the panel's top, so the rows after it fill the rest of the panel.
 * Only the tab view scrolls; the page itself does not move.
 */
/**
 * Turns the tab view like a page: it stays still while the current row is visible in the top two
 * thirds of the panel, and once the row reaches the lower third (or leaves the view, after a jump
 * back for a repeat) it scrolls so that row is at the top, leaving the coming rows below it.
 */
function scrollTabRow(rowIndex: number): void {
  const row = tabLayout?.rows[rowIndex];
  if (!row) return;
  const top = tabView.scrollTop;
  const view = tabView.clientHeight;
  const visible = row.y >= top - 1 && row.y + row.height <= top + view + 1;
  if (visible && row.y + row.height <= top + (view * 2) / 3) return;
  const max = Math.max(0, tabView.scrollHeight - view);
  const target = clamp(row.y - 8, 0, max);
  if (Math.abs(top - target) < 1) return;
  tabOwnScrollUntil = performance.now() + 900;
  tabView.scrollTo({ top: target, behavior: 'smooth' });
}

function updateTabCursor(): void {
  if (!song || !conversion || !tabLayout || !tabCursor) return;
  const tick = Math.min(song.totalTicks, Math.max(0, secondsToTick(song, position())));
  const bar = barAt(song, tick);
  const written = conversion.barSource[bar.number - 1];
  if (written === undefined) return;
  const master = written - 1;
  const span = conversion.barSpan[bar.number - 1] ?? { part: 0, parts: 1 };
  const inPart = bar.ticks > 0 ? Math.min(1, Math.max(0, (tick - bar.startTick) / bar.ticks)) : 0;
  // A written bar split into several played bars runs its cursor across the whole written bar.
  const fraction = (span.part + inPart) / Math.max(1, span.parts);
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
      applyLoop();
      engine.seek(pendingPosition);
      applyVolume();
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

restoreMaster();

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

masterInput.addEventListener('input', () => {
  masterVolume = clamp(Math.round(Number(masterInput.value)), 0, 100);
  masterOut.textContent = `${masterVolume}%`;
  storageSet(MASTER_KEY, String(masterVolume));
  engine?.setVolume(masterVolume / 100);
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
  if (performance.now() < tabOwnScrollUntil) return;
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
  // A click is a deliberate move, so the user-scroll pause no longer applies.
  const at = tabLayout ? cursorAt(tabLayout, written, 0) : null;
  if (at) {
    tabCursorRow = at.row;
    tabUserScrollAt = 0;
    scrollTabRow(at.row);
  }
});

const tabResize = new ResizeObserver(() => {
  const width = tabView.clientWidth;
  if (tabLayout && Math.abs(tabLayout.width - width) < 0.5) return;
  scheduleTabRender();
});
tabResize.observe(tabView);

$('download').addEventListener('click', () => {
  if (!score) return;
  const text = convert(score, { speed, muted, fileName, patches, volumes: volumeMap() }).text;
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
// Files dropped anywhere on the page open, not only on the drop zone: a drop the page doesn't
// cancel makes the browser open the file itself, and Firefox downloads a .gp file again.
const dragsFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;
window.addEventListener('dragover', (e) => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  drop.classList.add('over');
});
window.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) drop.classList.remove('over');
});
window.addEventListener('drop', (e) => {
  if (!dragsFiles(e)) return;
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
    get masterVolume() { return masterVolume; },
    get fileName() { return fileName; },
    tickToSeconds,
  },
});
