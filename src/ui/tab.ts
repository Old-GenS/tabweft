// Draws a tab layout into the page as inline SVG, and moves a cursor over it without re-rendering.
// The layout itself is pure; this module is the only part of the tab view that touches the DOM.

import {
  cursorAt, TAB_LEFT_MARGIN, TAB_STRING_SPACING,
  type TabLayout, type TabLabel, type TabRow,
} from './tabLayout.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  name: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

function line(
  parent: SVGElement,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  className: string,
): void {
  parent.append(svgEl('line', { x1, y1, x2, y2, class: className }));
}

function circle(parent: SVGElement, cx: number, cy: number): void {
  parent.append(svgEl('circle', { cx, cy, r: 1.4, class: 'tab-repeat-dot' }));
}

function repeatLine(
  parent: SVGElement,
  x: number,
  side: 'start' | 'end',
  top: number,
  bottom: number,
): void {
  if (side === 'start') {
    line(parent, x + 4, top, x + 4, bottom, 'tab-barline');
    circle(parent, x + 9, top + (bottom - top) / 3);
    circle(parent, x + 9, top + ((bottom - top) * 2) / 3);
  } else {
    line(parent, x - 4, top, x - 4, bottom, 'tab-barline');
    circle(parent, x - 9, top + (bottom - top) / 3);
    circle(parent, x - 9, top + ((bottom - top) * 2) / 3);
  }
}

function addText(parent: SVGElement, label: TabLabel, className = 'tab-label'): void {
  const text = svgEl('text', {
    x: label.x,
    y: label.y,
    class: `${className} ${className}-${label.kind}`,
    'text-anchor': label.anchor,
    'font-size': 12,
    'font-family': 'monospace',
  });
  text.textContent = label.text;
  parent.append(text);
}

function drawRow(layout: TabLayout, row: TabRow, index: number): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: `0 ${row.y} ${layout.width} ${row.height}`,
    width: '100%',
    class: 'tab-row',
    role: 'img',
    preserveAspectRatio: 'xMidYMid meet',
  });
  const masters = row.bars.map((bar) => bar.master + 1);
  const first = Math.min(...masters);
  const last = Math.max(...masters);
  svg.setAttribute(
    'aria-label',
    first === last ? `Tab, bar ${first}` : `Tab, bars ${first} to ${last}`,
  );
  svg.dataset.row = String(index);

  // The current-bar highlight sits behind the strings; the cursor line sits above the notes.
  svg.append(svgEl('rect', {
    x: 0, y: row.y, width: 0, height: row.height,
    class: 'tab-cursor-bar', visibility: 'hidden',
  }));

  for (let i = 0; i < row.names.length; i += 1) {
    const y = row.top + i * TAB_STRING_SPACING;
    line(svg, TAB_LEFT_MARGIN, y, layout.width, y, 'tab-string');
  }
  for (const name of row.names) addText(svg, name, 'tab-string-name');

  for (const bar of row.bars) {
    line(svg, bar.x, row.top - 4, bar.x, row.bottom + 4, 'tab-barline');
    line(svg, bar.x + bar.width, row.top - 4, bar.x + bar.width, row.bottom + 4, 'tab-barline');
    if (bar.line.start === '|:') repeatLine(svg, bar.x, 'start', row.top - 4, row.bottom + 4);
    if (bar.line.end === ':|') {
      repeatLine(svg, bar.x + bar.width, 'end', row.top - 4, row.bottom + 4);
    }
  }

  for (const bar of row.bars) {
    for (const glyph of bar.glyphs) {
      const fontSize = glyph.small ? 11 : 14;
      const boxWidth = Math.max(10, glyph.text.length * (glyph.small ? 6.8 : 8.6) + 4);
      const boxHeight = glyph.small ? 12 : 15;
      svg.append(svgEl('rect', {
        x: glyph.x - boxWidth / 2,
        y: glyph.y - boxHeight / 2,
        width: boxWidth,
        height: boxHeight,
        rx: 2,
        class: 'tab-fret-bg',
      }));
      const text = svgEl('text', {
        x: glyph.x,
        y: glyph.y + (glyph.small ? 4 : 5),
        class: 'tab-fret',
        'text-anchor': 'middle',
        'font-size': fontSize,
        'font-family': 'monospace',
      });
      text.textContent = glyph.text;
      svg.append(text);
    }
    for (const label of bar.labels) addText(svg, label);
  }

  svg.append(svgEl('line', {
    x1: 0, y1: row.top, x2: 0, y2: row.bottom,
    class: 'tab-cursor-line', visibility: 'hidden',
  }));

  for (const bar of row.bars) {
    svg.append(svgEl('rect', {
      x: bar.x,
      y: row.y,
      width: bar.width,
      height: row.height,
      fill: 'transparent',
      class: 'tab-hit',
      'data-bar': bar.master,
    }));
  }
  return svg;
}

/** Replaces the container's content with one inline SVG per layout row. */
export function renderTab(container: HTMLElement, layout: TabLayout): void {
  container.replaceChildren(...layout.rows.map((row, index) => drawRow(layout, row, index)));
}

/** Moves one cursor line and bar highlight over the rendered SVG rows. */
export class TabCursor {
  private container: HTMLElement;
  private shown: { row: number; line: SVGLineElement; rect: SVGRectElement } | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  move(layout: TabLayout, master: number, fraction: number): void {
    const at = cursorAt(layout, master, fraction);
    const row = at ? layout.rows[at.row] : undefined;
    const bar = row?.bars.find((candidate) => candidate.master === master);
    const svg = this.container.querySelectorAll<SVGSVGElement>('svg.tab-row')[at?.row ?? -1];
    const line = svg?.querySelector<SVGLineElement>('.tab-cursor-line');
    const rect = svg?.querySelector<SVGRectElement>('.tab-cursor-bar');
    if (!at || !row || !bar || !line || !rect) {
      this.hide();
      return;
    }
    if (this.shown && this.shown.row !== at.row) {
      this.shown.line.setAttribute('visibility', 'hidden');
      this.shown.rect.setAttribute('visibility', 'hidden');
    }
    line.setAttribute('x1', String(at.x));
    line.setAttribute('x2', String(at.x));
    line.setAttribute('y1', String(at.top - 4));
    line.setAttribute('y2', String(at.bottom + 4));
    line.setAttribute('visibility', 'visible');
    rect.setAttribute('x', String(bar.x));
    rect.setAttribute('y', String(row.y));
    rect.setAttribute('width', String(bar.width));
    rect.setAttribute('height', String(row.height));
    rect.setAttribute('visibility', 'visible');
    this.shown = { row: at.row, line, rect };
  }

  hide(): void {
    if (!this.shown) return;
    this.shown.line.setAttribute('visibility', 'hidden');
    this.shown.rect.setAttribute('visibility', 'hidden');
    this.shown = null;
  }
}
