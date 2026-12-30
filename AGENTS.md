# AGENTS.md

Tabweft opens Guitar Pro files in the browser and plays them through Toneweft. It uses TypeScript,
Vite and Web Audio (through Toneweft), with no framework and no runtime dependency besides
Toneweft. Pushing to `main` deploys to GitHub Pages, and a failing test blocks the deploy.
`CLAUDE.md` only imports this file.

Commands: `npm run dev`, `npm test`, `npm run typecheck`, `npm run build`,
`npm run check:gp -- <folder|file>`, `npm run check:browser [-- file.gp]`.

## Read before changing

- What it does and how the pieces fit: [README.md](README.md)
- The Guitar Pro 7/8 file layout as Tabweft reads it: [docs/gpif.md](docs/gpif.md)
- The Guitar Pro 3-5 file layout as Tabweft reads it: [docs/gp5.md](docs/gp5.md)
- The song format it writes: Toneweft's `docs/song-format.md` (in `node_modules/toneweft/docs/`)

## Rules

- Code is grouped by layer: `src/gp/` reads files into the model in `src/gp/model.ts`,
  `src/convert/` turns the model into Toneweft song text, and `src/main.ts` plus `src/ui/` is the
  page. Everything in `src/gp/` and `src/convert/` stays free of the DOM and audio, so Vitest and
  the Node tools can run it.
- No runtime dependencies besides Toneweft. Read formats with our own code and the platform
  (`DecompressionStream`, `TextDecoder`), not a library.
- Toneweft comes from npm at an exact version in `package.json`. Don't change Toneweft from this
  repo; an engine feature Tabweft needs (a guitar technique, a sound) goes into Toneweft as a
  general feature, is published, and is picked up by moving to that version.
- Note names, durations, drum numbers, patch octaves and loudness are Toneweft's functions: look there
  before writing one here. `npm test` runs `toneweft copies`, which fails on pasted code.
- Default track volumes come from Toneweft's `PATCH_LOUDNESS` table. After moving to a new Toneweft
  version, run `npm run check:balance -- public/demo.gp`, read its output (it only
  fails on a parse error), and fix anything it lists in the role targets in `src/convert/toSong.ts`.
  Last run: Toneweft 0.12.0, demo.gp, nothing to fix.
- The converter writes Toneweft song text and the page plays only what `parseSong()` accepts. Never
  build a Toneweft `Song` object by hand.
- Every reader (GP7/8, GP6, GP3-5) fills the same model; the converter should not need to
  know which format a score came from.
- The Guitar Pro format is not published. When reading something new, learn the layout from real
  files and open-source readers (alphaTab, TuxGuitar, PyGuitarPro), write our own code, and note
  what was learned in `docs/gpif.md` (GP6/7/8) or `docs/gp5.md` (GP3-5). alphaTab is MPL-2.0:
  read it, don't copy it.
- Don't commit other people's Guitar Pro files, including open-source projects' test files. Test
  against them locally with `npm run check:gp`. The committed example and fixtures,
  `public/demo.gp`, `public/demo.gp5` and `public/demo.gpx`, are built from scratch by
  `tools/make-demo.ts`; change that script, not the files.
- Files a user opens stay in their browser. Nothing is uploaded or stored.
- Before committing: `npm test`, `npm run typecheck`, `npm run build`, and for page or converter
  changes `npm run check:browser`. Unit tests can't hear the result: for converter changes, also
  open the example or a real file in `npm run dev` and listen.
- Start your own dev or preview server on a free port and stop it when your check is done.
  `check:browser` starts and stops its own.
- Docs describe only what the code does now. When a change makes a doc statement false, fix the
  doc in the same change.
- Files use LF line endings, UTF-8, and 2-space indents.
