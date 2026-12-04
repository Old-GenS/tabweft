// A small XML reader for Guitar Pro's score.gpif. It builds a plain element tree with no DOM, so
// the importer runs in Vitest and in Node as well as in the browser. It handles what GPIF uses:
// elements, attributes, text, CDATA, comments, the XML declaration and the five named entities
// plus numeric ones. It does not validate and ignores doctypes and processing instructions.

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** The element's own text and CDATA, concatenated, not trimmed. */
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** Parses an XML document and returns its root element. Throws on unbalanced tags. */
export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      stack[stack.length - 1].text += decode(source.slice(i));
      break;
    }
    if (lt > i) stack[stack.length - 1].text += decode(source.slice(i, lt));
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('unterminated CDATA');
      stack[stack.length - 1].text += source.slice(lt + 9, end);
      i = end + 3;
    } else if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('unterminated comment');
      i = end + 3;
    } else if (source[lt + 1] === '?' || source[lt + 1] === '!') {
      const end = source.indexOf('>', lt);
      if (end === -1) throw new Error('unterminated declaration');
      i = end + 1;
    } else if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt);
      if (end === -1) throw new Error('unterminated end tag');
      const name = source.slice(lt + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new Error(`mismatched </${name}>`);
      i = end + 1;
    } else {
      // A start tag ends at the first '>' outside a quoted attribute value.
      let j = lt + 1;
      let quote = '';
      while (j < n) {
        const c = source[j];
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          break;
        }
        j += 1;
      }
      if (j >= n) throw new Error('unterminated start tag');
      const selfClosing = source[j - 1] === '/';
      const inner = source.slice(lt + 1, selfClosing ? j - 1 : j);
      const space = inner.search(/\s/);
      const name = space === -1 ? inner : inner.slice(0, space);
      const attrs: Record<string, string> = {};
      if (space !== -1) {
        for (const m of inner.slice(space).matchAll(ATTR)) attrs[m[1]] = decode(m[3] ?? m[4] ?? '');
      }
      const element: XmlElement = { name, attrs, children: [], text: '' };
      stack[stack.length - 1].children.push(element);
      if (!selfClosing) stack.push(element);
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw new Error(`unclosed <${stack[stack.length - 1].name}>`);
  const top = root.children[0];
  if (!top) throw new Error('no root element');
  return top;
}

/** The first child element with this name, or undefined. */
export function child(el: XmlElement | undefined, name: string): XmlElement | undefined {
  return el?.children.find((c) => c.name === name);
}

/** Every child element with this name. */
export function children(el: XmlElement | undefined, name: string): XmlElement[] {
  return el ? el.children.filter((c) => c.name === name) : [];
}

/** The trimmed text of a path of child elements, e.g. text(score, 'Title'). */
export function text(el: XmlElement | undefined, ...path: string[]): string {
  let cur = el;
  for (const name of path) cur = child(cur, name);
  return cur ? cur.text.trim() : '';
}

/** Splits a space-separated id list such as `<Beats>0 1 2</Beats>`. */
export function ids(el: XmlElement | undefined): string[] {
  const t = el ? el.text.trim() : '';
  return t ? t.split(/\s+/) : [];
}
