// attachment-store.ts is main-process code, but imports no `electron` — so it
// runs here (see vitest.config.ts). GREENHOUSE_ATTACHMENTS_DIR is read at module
// load, hence the temp dir set up before the dynamic import below.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

let store: typeof import('./attachment-store');
let dir: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-attach-'));
  process.env.GREENHOUSE_ATTACHMENTS_DIR = dir;
  store = await import('./attachment-store');
});

const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('attachmentFile', () => {
  it('resolves a <uuid>.<ext> name into the store', () => {
    expect(store.attachmentFile(`attachment://img/${uuid}.png`)).toBe(path.join(dir, `${uuid}.png`));
  });

  it('refuses anything that could point outside it', () => {
    for (const url of [
      'attachment://img/../../etc/passwd',
      'attachment://img/nested/dir/file.png',
      'attachment://img/not a uuid.png',
      'attachment://img/noextension',
      'not a url at all',
    ]) {
      expect(store.attachmentFile(url), url).toBeNull();
    }
  });

  it('honours a narrowed extension allow-list', () => {
    const docs = /^[a-f0-9-]+\.(md|markdown|excalidraw)$/i;
    expect(store.attachmentFile(`attachment://doc/${uuid}.md`, docs)).not.toBeNull();
    expect(store.attachmentFile(`attachment://img/${uuid}.png`, docs)).toBeNull();
  });
});

describe('imageBytes', () => {
  it('decodes an inline data: URI, mapping the subtype to a file extension', async () => {
    const bytes = Buffer.from([1, 2, 3, 4]);
    const png = await store.imageBytes(`data:image/png;base64,${bytes.toString('base64')}`);
    expect(png).toEqual({ data: bytes, ext: 'png' });
    expect((await store.imageBytes(`data:image/jpeg;base64,${bytes.toString('base64')}`))?.ext).toBe('jpg');
    expect((await store.imageBytes(`data:image/svg+xml;base64,${bytes.toString('base64')}`))?.ext).toBe('svg');
  });

  it('reads an attachment back off disk', async () => {
    const bytes = Buffer.from('a real png would go here');
    fs.writeFileSync(path.join(dir, `${uuid}.png`), bytes);
    expect(await store.imageBytes(`attachment://img/${uuid}.png`)).toEqual({ data: bytes, ext: 'png' });
  });

  it('yields null for a missing attachment, a traversal attempt and any other scheme', async () => {
    expect(await store.imageBytes(`attachment://img/${uuid.replace('a', 'f')}.png`)).toBeNull();
    expect(await store.imageBytes('attachment://img/../../etc/passwd')).toBeNull();
    expect(await store.imageBytes('https://example.com/x.png')).toBeNull();
    expect(await store.imageBytes('data:text/plain;base64,aGk=')).toBeNull();
  });
});
