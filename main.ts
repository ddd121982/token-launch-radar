// Token Launch Radar — the entrypoint (Node 22, standard library only).
//
// It takes the sealed snapshot from /input/snapshot.json (or --input <file|dir>), prices
// every pre-token protocol with the model in lib/model.ts, writes the ranked board to
// /output/board.json, writes the dashboard's dataset beside the page as /output/data.js,
// copies this repository's dashboard/ and screenshots/ into /output, and writes
// /output/dossier.json with buildDossier from the vendored make.fun library.
//
// The run is deterministic: the same snapshot bytes always yield the same output bytes.
// Nothing here reads the clock, and nothing here rolls dice.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleRadar, checkBoard, readSnapshot, renderDataModule } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const root = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the others refuse. */
const DOSSIER_TEXT_CAP = 65_536;
const SHOT_LIMITS = { max: 4, max_bytes: 524_288 };
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** The value after `--name <value>` or `--name=<value>`, or `fallback` when absent. */
function flag(name: string, fallback: string): string {
  const argv = process.argv;
  const spot = argv.indexOf(`--${name}`);
  if (spot >= 0 && spot + 1 < argv.length) return argv[spot + 1]!;
  const glued = argv.find((a) => a.startsWith(`--${name}=`));
  return glued === undefined ? fallback : glued.slice(name.length + 3);
}

const inputGiven = flag('input', '/input');
const snapshotPath = inputGiven.endsWith('.json') ? inputGiven : join(inputGiven, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  process.stderr.write(
    `token radar: no snapshot at ${snapshotPath}: pass --input <snapshot.json|directory> or mount the sealed /input\n`,
  );
  process.exit(2);
}
const dest = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = readSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = assembleRadar(snapshot);
const problem = checkBoard(board, snapshot);
if (problem !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${problem}\n`);
  process.exit(1);
}

mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(dest, 'data.js'), renderDataModule(radar));

/** Copy a directory's regular files into `to`, leaving out names that start with a dot. */
function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const taken: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const source = join(from, name);
    if (!statSync(source).isFile()) continue;
    copyFileSync(source, join(to, name));
    taken.push(name);
  }
  return taken;
}

const dashboardFiles = copyDir(join(root, 'dashboard'), join(dest, 'dashboard'));
const shotFiles = copyDir(join(root, 'screenshots'), join(dest, 'screenshots'));
if (shotFiles.length < 3) {
  process.stderr.write(
    `token radar: screenshots/ holds ${shotFiles.length} image${shotFiles.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`,
  );
  process.exit(1);
}
for (const name of shotFiles) {
  if (!SHOT_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier goes last: the scorer rebuilds it from this /output and compares the bytes.
writeFileSync(
  join(dest, 'dossier.json'),
  buildDossier(dest, { text_max_bytes: DOSSIER_TEXT_CAP, screenshots: SHOT_LIMITS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `token radar: wrote ${join(dest, 'board.json')}, ${join(dest, 'data.js')}, ${join(dest, 'dashboard')} (${dashboardFiles.length} files), ${join(dest, 'screenshots')} (${shotFiles.length} images) and ${join(dest, 'dossier.json')}\n`,
);
