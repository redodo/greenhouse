// The window-geometry file: what the app restores a window to on the next
// launch. Pinned here because two writers share one file (the main window on
// close, a secondary window on every resize), so a merge that drops the other's
// keys silently loses geometry a human set, and because a file written by an
// older build has to keep working. Pure: no Electron.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openWindowState } from './window-state';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-window-state-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
// A path in the temp dir, holding `contents` if given and absent if not.
function stateFile(contents?: unknown): string {
  const file = path.join(dir, `state-${n++}`, 'window-state.json');
  if (contents !== undefined) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
  }
  return file;
}

const read = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf-8'));

describe('window state', () => {
  it('has nothing to restore on a first launch', () => {
    const store = openWindowState(stateFile());
    expect(store.mainWindow()).toBeNull();
    expect(store.size('other')).toBeNull();
    expect(store.size('request-form')).toBeNull();
  });

  it('reads a file written before secondary sizes existed', () => {
    const store = openWindowState(
      stateFile({ x: 20, y: 40, width: 1200, height: 800, isMaximized: true, isMinimized: false }),
    );
    expect(store.mainWindow()).toEqual({
      x: 20,
      y: 40,
      width: 1200,
      height: 800,
      isMaximized: true,
      isMinimized: false,
    });
  });

  it('keeps a negative position, which a display left of the primary one has', () => {
    const store = openWindowState(stateFile({ x: -1800, y: -200, width: 1100, height: 780 }));
    expect(store.mainWindow()).toMatchObject({ x: -1800, y: -200 });
  });

  it('falls back to defaults for a corrupt or half-written file', () => {
    for (const contents of ['{"width": 1100', 'null', '[]', '{"width": "wide", "height": 780}']) {
      const file = stateFile(contents);
      const store = openWindowState(file);
      expect(store.mainWindow()).toBeNull();
      expect(store.size('other')).toBeNull();
      // ...and what it writes over the top is a state file, not more of the same.
      store.rememberSize('other', { width: 900, height: 700 });
      store.persist();
      expect(openWindowState(file).size('other')).toEqual({ width: 900, height: 700 });
    }
  });

  it('ignores a remembered size that is not one', () => {
    const store = openWindowState(
      stateFile({ sizes: { other: { width: 0, height: 700 }, config: 7 } }),
    );
    expect(store.size('other')).toBeNull();
    expect(store.size('config')).toBeNull();
  });

  it('remembers a size per kind, and reports whether it changed', () => {
    const file = stateFile();
    const store = openWindowState(file);
    expect(store.rememberSize('other', { width: 1000, height: 700 })).toBe(true);
    expect(store.rememberSize('other', { width: 1000, height: 700 })).toBe(false);
    expect(store.rememberSize('config', { width: 700, height: 560 })).toBe(true);
    expect(store.size('other')).toEqual({ width: 1000, height: 700 });
    expect(store.size('config')).toEqual({ width: 700, height: 560 });
    expect(store.size('request-form')).toBeNull();

    store.persist();
    expect(openWindowState(file).size('other')).toEqual({ width: 1000, height: 700 });
  });

  it('writes each kind and the main window into one file without dropping the others', () => {
    const file = stateFile({
      width: 1100,
      height: 780,
      sizes: { config: { width: 700, height: 560 } },
    });
    const store = openWindowState(file);
    store.rememberSize('request-form', { width: 800, height: 900 });
    store.rememberMainWindow({
      x: 5,
      y: 6,
      width: 1300,
      height: 900,
      isMaximized: false,
      isMinimized: false,
    });
    store.persist();

    expect(read(file)).toEqual({
      x: 5,
      y: 6,
      width: 1300,
      height: 900,
      isMaximized: false,
      isMinimized: false,
      sizes: { config: { width: 700, height: 560 }, 'request-form': { width: 800, height: 900 } },
    });
  });

  it('does not throw when the file cannot be written', () => {
    const store = openWindowState(path.join(dir, 'blocked', 'nested', 'state.json'));
    fs.writeFileSync(path.join(dir, 'blocked'), 'not a directory');
    store.rememberSize('other', { width: 900, height: 700 });
    expect(() => store.persist()).not.toThrow();
  });
});
