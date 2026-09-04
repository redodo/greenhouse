// Real data for the commit-view peek harness (harness-lsp-commit-peek.tsx),
// written out by screenshot-lsp-commit-peek.sh as the .data.js that page loads.
//
// Nothing here is invented. It builds a throwaway git repo whose branch has two
// commits (one that adds a `renderCount` property, and a later one that puts
// another class above it, which is what moves the first commit's lines) and then
// asks the real code the review runs on:
//
//   * orchestrator/src/git.ts's `commitDiff`, for the first commit's own diff,
//     numbered as that commit numbers it (what a commit-by-commit view renders);
//   * `lineMap`, for where those lines are at head (what this change added);
//   * the real `LspManager` over a real `typescript-language-server`, host-side
//     (the GREENHOUSE_LSP_HOST escape hatch the engine already documents for
//     trusted code), asked for definition and references at *both* positions:
//     the line the click used to send, and the line it sends now.
//
// So the harness's two cases differ in one thing only, the translation, and each
// one's sheet is filled by what a language server really answered for the
// position that case asks about.
//
// Usage: node scripts/lsp-commit-peek-seed.mjs > scripts/harness-lsp-commit-peek.data.js
// (the harness page loads that file before the bundle, as `window.__COMMIT_PEEK__`)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commitDiff, lineMap, segmentAt } from '../../orchestrator/src/git.ts';
import { LspManager } from '../../orchestrator/src/lsp.ts';

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return (r.stdout || '').trim();
};

const FILE = 'src/counter.ts';

// The file as the commit under review left it. `renderCount` is the property
// that commit adds, and the identifier the capture clicks.
const AT_COMMIT = `export type CounterOptions = { label: string };

export class Counter {
  renderCount = 0;

  constructor(private options: CounterOptions) {}

  bump(): number {
    this.renderCount += 1;
    return this.renderCount;
  }
}
`;

// The same file at head, with a class added above the one under review. Nothing
// about `Counter` changed; it just sits eleven lines further down, and the line
// number the click used to send now belongs to `padded`, a real property of the
// new class with a definition and references of its own. That is the whole
// defect: the sheet was titled with the word under the pointer and filled with
// whatever the server had to say about somebody else's line.
const AT_HEAD = `export type CounterOptions = { label: string };

export class Label {
  padded = '';

  constructor(private options: CounterOptions) {}

  format(): string {
    this.padded = this.options.label.trim().padStart(8, ' ');
    return this.padded;
  }
}

export class Counter {
  renderCount = 0;

  constructor(private options: CounterOptions) {}

  bump(): number {
    this.renderCount += 1;
    return this.renderCount;
  }
}
`;

const BASE = `export const version = 1;\n`;
const TSCONFIG = `{
  "compilerOptions": { "target": "ES2022", "module": "ES2022", "moduleResolution": "bundler", "strict": true },
  "include": ["src"]
}
`;

function write(dir, rel, text) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-commit-peek-'));
git(dir, ['init', '-q', '-b', 'main']);
git(dir, ['config', 'user.name', 'Ada Lovelace']);
git(dir, ['config', 'user.email', 'ada@host.local']);
write(dir, 'tsconfig.json', TSCONFIG);
write(dir, FILE, BASE);
git(dir, ['add', '-A']);
git(dir, ['commit', '-qm', 'start counting']);

write(dir, FILE, AT_COMMIT);
git(dir, ['add', '-A']);
git(dir, ['commit', '-qm', 'count the renders']);
const reviewed = git(dir, ['rev-parse', 'HEAD']);

write(dir, FILE, AT_HEAD);
git(dir, ['add', '-A']);
git(dir, ['commit', '-qm', 'label them too']);
const head = git(dir, ['rev-parse', 'HEAD']);

// What the review renders for the older commit, and where its lines are at head.
const diff = commitDiff(dir, reviewed);
const map = lineMap(dir, FILE, reviewed, head);

// The click: `renderCount`, on the line the reviewed commit added it.
const clickedLine = diff.files[0].hunks
  .flatMap((h) => h.lines)
  .find((l) => l.text.includes('renderCount ='))?.newNo;
if (!clickedLine) throw new Error('the diff does not show the line to click');
const column = AT_COMMIT.split('\n')[clickedLine - 1].indexOf('renderCount');
const seg = segmentAt(map.segments, clickedLine);
if (!seg) throw new Error('the clicked line has no counterpart at head');
const treeLine = clickedLine + seg.delta;
if (treeLine === clickedLine) throw new Error('the two positions must differ or there is nothing to show');

// A language server over the head tree, which is the tree a review's peek
// resolves against. Host-side rather than in a container: this is our own
// throwaway repo, and a capture script should not need podman.
// Its phase events go nowhere: they drive a spinner in the sheet, and this is
// asking the questions rather than showing them being asked.
const manager = new LspManager({ emit: () => {} }, { lspHost: true });
const source = {
  key: 'commit-peek-seed',
  hostDir: dir,
  containerName: 'unused',
  cacheVol: 'unused',
  servers: {
    typescript: {
      command: ['typescript-language-server', '--stdio'],
      extensions: ['.ts', '.tsx'],
      preopenFiles: { extensions: ['.ts', '.tsx'], skipIfProjectFile: ['tsconfig.json'] },
    },
  },
};

async function ask(line) {
  const out = {};
  for (const kind of ['definition', 'references']) {
    const r = await manager.query(source, { file: FILE, line: line - 1, character: column, kind });
    if (r.status !== 'ok') throw new Error(`${kind} at line ${line}: ${JSON.stringify(r)}`);
    out[kind] = r;
  }
  return out;
}

try {
  const recorded = {
    // Keyed by the 1-based line each case's click asks about.
    [clickedLine]: await ask(clickedLine),
    [treeLine]: await ask(treeLine),
  };
  process.stdout.write(
    'window.__COMMIT_PEEK__ = ' +
      JSON.stringify(
        {
          file: FILE,
          commits: [
            { sha: reviewed, subject: 'count the renders' },
            { sha: head, subject: 'label them too' },
          ],
          diff,
          map,
          word: 'renderCount',
          clickedLine,
          treeLine,
          column,
          commitLines: AT_COMMIT.split('\n'),
          headLines: AT_HEAD.split('\n'),
          recorded,
        },
        null,
        2,
      ) +
      ';\n',
  );
} finally {
  await manager.closeAll();
  fs.rmSync(dir, { recursive: true, force: true });
}
