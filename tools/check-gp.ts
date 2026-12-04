// Converts every Guitar Pro file in a folder (or one file) and parses the result with Toneweft,
// to check the importer against real files. Prints one line per file: bars, tracks, warnings, and
// any Toneweft parse errors. Exits nonzero when a file fails to convert or parse.
//   npm run check:gp -- <folder or file> [--write <out folder>]
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseSong } from 'toneweft';
import { convert, readGuitarPro } from '../src/index.ts';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
const writeAt = args.indexOf('--write');
const outDir = writeAt >= 0 ? args[writeAt + 1] : null;
if (!target) {
  console.log('usage: npm run check:gp -- <folder or file> [--write <out folder>]');
  process.exit(1);
}
const files = statSync(target).isDirectory()
  ? readdirSync(target).filter((f) => /\.(gp|gpx|gp[345])$/i.test(f)).sort().map((f) => join(target, f))
  : [target];
if (outDir) mkdirSync(outDir, { recursive: true });

let failed = 0;
for (const file of files) {
  const name = basename(file);
  try {
    const score = await readGuitarPro(new Uint8Array(readFileSync(file)));
    const result = convert(score, { fileName: name });
    const parsed = parseSong(result.text);
    if (outDir) writeFileSync(join(outDir, name.replace(/\.[^.]+$/, '.song')), result.text);
    if (!parsed.ok) {
      failed += 1;
      console.log(`${name.padEnd(40)} PARSE ERRORS: ${parsed.errors.slice(0, 3).join(' | ')}`);
      continue;
    }
    const notes = result.tracks.reduce((s, t) => s + t.notes, 0);
    const warn = result.warnings.length ? `  (${result.warnings.join(' ')})` : '';
    console.log(`${name.padEnd(40)} ok  ${String(result.barSource.length).padStart(4)} bars  ${result.tracks.length} tracks  ${notes} notes${warn}`);
  } catch (e) {
    const message = (e as Error).message;
    // A score with nothing to play is not an importer failure.
    if (/no notes to play/.test(message)) {
      console.log(`${name.padEnd(40)} skip ${message}`);
      continue;
    }
    failed += 1;
    console.log(`${name.padEnd(40)} FAILED: ${message}`);
  }
}
console.log(`\n${files.length - failed} of ${files.length} files converted and parsed`);
process.exitCode = failed ? 1 : 0;
