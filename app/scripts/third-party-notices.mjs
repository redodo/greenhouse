// Writes THIRD-PARTY-NOTICES.txt for a release artifact:
//
//   node scripts/third-party-notices.mjs <out-file> [orchestrator-dir]
//
// MIT, ISC, BSD, Apache-2.0 and OFL all require their copyright and license
// text to travel with a binary, and the bundler strips the comments that held
// them, so release.sh runs this and ships the result under resources/. Electron
// and Chromium need nothing from here: release.sh copies their notice files
// from Electron's own distribution into the same directory.
//
// Two sources reach an artifact:
//
// - The production dependency closure of the app (compiled into the renderer
//   bundle) and of the orchestrator (staged with its node_modules). It is
//   walked from each package.json's `dependencies` rather than read off the
//   bundle, which over-approximates by the few dependencies a bundle tree-shakes
//   away and never misses one. `orchestrator-dir` defaults to the workspace
//   package; release.sh passes its stage, so the walk reads exactly what ships.
// - Excalidraw's fonts, which the `excalidrawAssets` plugin in
//   electron.vite.config.ts copies out of the package. The package carries
//   neither their licenses nor its own, so those texts live beside this script,
//   and EXCALIDRAW_FONTS states each family's copyright. A family the build
//   stages without an entry there stops the script: a new upstream face is a
//   new license to read, not one to assume.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const HERE = dirname(new URL(import.meta.url).pathname);
const APP = resolve(HERE, '..');
const TEXTS = join(HERE, 'third-party-notices');
const STAGED_FONTS = join(APP, 'src/renderer/public/excalidraw-assets/fonts');

const [out, orchestratorArg] = process.argv.slice(2);
if (!out) {
  console.error('usage: node scripts/third-party-notices.mjs <out-file> [orchestrator-dir]');
  process.exit(2);
}
const ORCHESTRATOR = resolve(orchestratorArg ?? join(APP, '../orchestrator'));

// License texts for packages that ship none of their own, from their source
// repositories. A key ending in `/*` covers a whole scope published from one
// monorepo. A package with neither a file nor an entry here stops the script,
// because a declared "MIT" is not the copyright line MIT requires.
const SUPPLIED_LICENSES = {
  '@excalidraw/excalidraw': 'excalidraw-LICENSE',
  '@radix-ui/*': 'radix-ui-LICENSE',
  overlayscrollbars: 'overlayscrollbars-LICENSE',
  'react-remove-scroll-bar': 'react-remove-scroll-bar-LICENSE',
};
// Third-party work copied into Greenhouse's own source rather than installed,
// which no dependency walk can find. A source comment beside each copy names
// its origin and license; this list has to be kept in step with them.
const COPIED_INTO_SOURCE = [
  {
    name: 'Heroicons',
    use: "the activity icons in the renderer's icons.tsx, from the solid set",
    source: 'https://github.com/tailwindlabs/heroicons',
    license: 'heroicons-LICENSE',
  },
  {
    // CC0 asks for no notice; listed so every copied-in work is accounted for.
    name: '"Camera shutter.mp3" by areniporgen',
    use: 'the Shutter sound, vendor/freesound-shutter/shutter.mp3',
    source: 'https://freesound.org/s/693545/',
    license: 'CC0-1.0.txt',
  },
];

const suppliedLicense = (name) =>
  SUPPLIED_LICENSES[name] ?? (name.startsWith('@') ? SUPPLIED_LICENSES[`${name.split('/')[0]}/*`] : undefined);

// Read off each repository's LICENSE where it has one (Cascadia, Virgil), and
// off the font's own name table otherwise. Excalifont's file says only "All
// rights reserved"; Excalidraw publishes it under OFL-1.1 at
// plus.excalidraw.com/excalifont. Liberation is not here because the build
// skips it (see SKIP_FAMILIES in electron.vite.config.ts).
const EXCALIDRAW_FONTS = {
  Assistant: {
    name: 'Assistant',
    copyright:
      "Copyright 2020 The Assistant Project Authors (https://github.com/hafontia/Assistant). Copyright 2010 The Source Sans Pro Authors (https://github.com/adobe-fonts/source-sans-pro), with Reserved Font Name 'Source'.",
    license: 'OFL-1.1.txt',
  },
  Cascadia: {
    name: 'Cascadia Code',
    copyright: 'Copyright (c) 2019 - Present, Microsoft Corporation, with Reserved Font Name Cascadia Code.',
    license: 'OFL-1.1.txt',
  },
  ComicShanns: { name: 'Comic Shanns', copyright: null, license: 'comic-shanns-LICENSE' },
  Excalifont: { name: 'Excalifont', copyright: 'Copyright (c) 2024 by Excalidraw.', license: 'OFL-1.1.txt' },
  Lilita: {
    name: 'Lilita One',
    copyright: 'Copyright (c) 2011 Juan Montoreano (juan@remolacha.biz), with Reserved Font Names "Lilita One".',
    license: 'OFL-1.1.txt',
  },
  Nunito: {
    name: 'Nunito',
    copyright: 'Copyright 2014 The Nunito Project Authors (https://github.com/googlefonts/nunito).',
    license: 'OFL-1.1.txt',
  },
  Virgil: {
    name: 'Virgil',
    copyright: 'Copyright (c) 2021 - Present, Ellinor Rapp, with Reserved Font Name Virgil.',
    license: 'OFL-1.1.txt',
  },
};

// Node's own lookup: every ancestor's node_modules, nearest first, skipping
// directories that are themselves named node_modules. It works on both
// layouts that reach this script: the workspace's isolated one, where a
// package's real path sits in node_modules/.bun/<name>@<version>/node_modules
// beside the links to its dependencies, and the stage's hoisted one.
function findPackage(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    if (basename(dir) !== 'node_modules') {
      const candidate = join(dir, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    }
    if (dirname(dir) === dir) return null;
  }
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const packages = new Map(); // real directory -> package.json
function walk(name, fromDir, optional) {
  const dir = findPackage(name, fromDir);
  if (!dir) {
    if (optional) return;
    throw new Error(`${name} is not installed under ${fromDir} — run bun install first`);
  }
  if (packages.has(dir)) return;
  const pkg = readJson(join(dir, 'package.json'));
  packages.set(dir, pkg);
  for (const dep of Object.keys(pkg.dependencies ?? {})) walk(dep, dir, false);
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) walk(dep, dir, true);
  // A peer is installed by whoever depends on this package, so it is normally
  // reached on its own; walking it here only catches one the roots never name.
  for (const dep of Object.keys(pkg.peerDependencies ?? {})) walk(dep, dir, true);
}
for (const root of [APP, ORCHESTRATOR]) {
  for (const dep of Object.keys(readJson(join(root, 'package.json')).dependencies ?? {})) walk(dep, root, false);
}

// `licenses` is npm's legacy array form, which a few old packages still use.
const declared = (pkg) =>
  pkg.license ?? pkg.licenses?.map((l) => l.type).join(' OR ') ?? 'no license stated';

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([-._].*)?$/i;
const RULE = '='.repeat(78);
const sections = [];
const missing = [];

// The isolated linker can hold one version in several directories, one per
// set of resolved peers, and the notice is the same for each.
const unique = new Map();
for (const [dir, pkg] of packages) {
  const key = `${pkg.name}@${pkg.version}`;
  if (!unique.has(key)) unique.set(key, [dir, pkg]);
}
const sorted = [...unique.values()].sort(([, a], [, b]) =>
  a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
);
for (const [dir, pkg] of sorted) {
  const files = readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort();
  let texts = files.map((f) => readFileSync(join(dir, f), 'utf8').trim());
  if (texts.length === 0 && suppliedLicense(pkg.name)) {
    texts = [readFileSync(join(TEXTS, suppliedLicense(pkg.name)), 'utf8').trim()];
  }
  if (texts.length === 0) {
    missing.push(`${pkg.name}@${pkg.version} (${declared(pkg)})`);
    continue;
  }
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  sections.push(
    [`${pkg.name} ${pkg.version}`, `License: ${declared(pkg)}`, ...(repo ? [`Source: ${repo}`] : []), '', ...texts].join(
      '\n',
    ),
  );
}

for (const copy of COPIED_INTO_SOURCE) {
  sections.push(
    [
      `${copy.name} (copied into Greenhouse's source: ${copy.use})`,
      `Source: ${copy.source}`,
      '',
      readFileSync(join(TEXTS, copy.license), 'utf8').trim(),
    ].join('\n'),
  );
}

if (!existsSync(STAGED_FONTS)) {
  throw new Error(`${STAGED_FONTS} does not exist — run bun run build first`);
}
for (const family of readdirSync(STAGED_FONTS).sort()) {
  const font = EXCALIDRAW_FONTS[family];
  if (!font) {
    throw new Error(
      `the build stages Excalidraw's ${family} font, which has no entry in EXCALIDRAW_FONTS — ` +
        `find its license and add one, or skip the family in electron.vite.config.ts`,
    );
  }
  const text = readFileSync(join(TEXTS, font.license), 'utf8').trim();
  sections.push(
    [
      `${font.name} (font, distributed with @excalidraw/excalidraw)`,
      '',
      ...(font.copyright ? [font.copyright, ''] : []),
      text,
    ].join('\n'),
  );
}

const header = [
  'Third-party software notices for Greenhouse',
  '',
  'Greenhouse includes the software and fonts listed below. Each is distributed',
  'under its own license, reproduced with it. The notices for Electron and',
  'Chromium are in LICENSE.electron.txt and LICENSES.chromium.html beside this file.',
].join('\n');

if (missing.length) {
  throw new Error(
    `no license text for ${missing.join(', ')} — copy it from the package's source repository ` +
      `into scripts/third-party-notices/ and name it in SUPPLIED_LICENSES`,
  );
}

writeFileSync(out, [header, ...sections].join(`\n\n${RULE}\n\n`) + '\n');
console.log(
  `${out}: ${sorted.length} packages, ${COPIED_INTO_SOURCE.length} copied into source, ` +
    `${sections.length - sorted.length - COPIED_INTO_SOURCE.length} font families`,
);
