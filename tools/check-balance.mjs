// Balance check: converts a Guitar Pro file with the player's default options, writes the song
// text to a temporary folder outside the repo, and runs `toneweft check` on it in the studio
// style. Its output is printed as it runs and its exit code is passed through. That code is only
// non-zero on a parse error, so read the output for the levels.
//   npm run check:balance -- path/to/song.gp
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { convert } from '../src/convert/toSong.ts';
import { readGuitarPro } from '../src/index.ts';

const arg = process.argv[2];
if (!arg) {
  console.error('usage: npm run check:balance -- <file>');
  process.exit(1);
}

const file = resolve(arg);
const score = await readGuitarPro(new Uint8Array(readFileSync(file)));
const result = convert(score, { fileName: file });
const folder = mkdtempSync(join(tmpdir(), 'tabweft-balance-'));
const song = join(folder, 'converted.song');
writeFileSync(song, result.text);

try {
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const run = spawnSync(npx, ['toneweft', 'check', song, '--style', 'studio'], { stdio: 'inherit' });
  if (run.error) console.error(run.error.message);
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
