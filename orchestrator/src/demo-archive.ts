import fs from 'node:fs';
import zlib from 'node:zlib';

// A **live demo archive** (design/live-preview.md): the tar the agent attaches
// with `![Inbox](demo:/tmp/inbox.tar.gz)`, holding its own Containerfile and
// everything that Containerfile copies in. Greenhouse builds it on demand and
// serves it on one port, so a demo outlives the container that produced it.
//
// **Why tar rather than zip**, which is the whole reason this module is 60 lines
// and not a dependency: `podman build -f Containerfile -` takes a tarball on
// stdin *as the build context*, so the archive is handed to the builder whole and
// never extracted by us. That deletes the part of the format that is dangerous
// (an entry named `../../etc/x` cannot be written anywhere, because we write
// nothing) and the part that is bulky (no central directory, no deflate
// implementation). Gzip is optional and detected by magic bytes rather than by
// filename, since the builder sniffs the compression itself.
//
// What is left for us to read is exactly two things, both of which want one
// entry out of the archive rather than all of it:
//
//   Containerfile   checked at build time, so a bundle with no FROM fails with
//                   our sentence rather than the builder's
//   poster.<ext>    lifted into the attachments store at signal time, so the
//                   card has something to show before the first build and after
//                   a failed one
//
// A tar is a flat sequence of 512-byte headers each followed by its file's bytes
// padded to 512, which is why reading it needs no library: `name` at offset 0,
// the octal `size` at 124, the entry type at 156 and the `ustar` magic at 257.
const BLOCK = 512;
const GZIP_MAGIC = [0x1f, 0x8b];

// Where the tar header keeps each field. Named rather than inlined because the
// three offsets read below are otherwise indistinguishable from typos.
const NAME_OFF = 0;
const NAME_LEN = 100;
const SIZE_OFF = 124;
const SIZE_LEN = 12;
const TYPE_OFF = 156;
const MAGIC_OFF = 257;

export const DEMO_CONTAINERFILE = 'Containerfile';

// The poster the card shows before anything has been built, at a set path in the
// archive root. A set path rather than a field naming one: the appeal of the
// format is that the archive is the unit, so there is nothing to keep in step
// with it. Ordered, so an archive carrying two answers the same way twice.
export const DEMO_POSTER_NAMES = [
  'poster.png',
  'poster.jpg',
  'poster.jpeg',
  'poster.webp',
  'poster.gif',
  'poster.svg',
];

/** Is this buffer gzip-compressed? Read from the bytes, never from the name. */
export function isGzip(buf: Buffer): boolean {
  return buf.length > 2 && buf[0] === GZIP_MAGIC[0] && buf[1] === GZIP_MAGIC[1];
}

/**
 * Every regular file in a tar, as `name -> Buffer`.
 *
 * Only regular files at their stated size are returned: a directory, a symlink,
 * a hard link and the `pax_global_header` a modern `tar` writes are all skipped,
 * because nothing here wants any of them and skipping is safer than
 * interpreting. Leading `./` is stripped so an archive made with `tar czf x .`
 * and one made by naming the files read the same, which is the difference
 * between finding the Containerfile and not.
 *
 * Entries are keyed by their name as written, so an entry naming `../x` simply
 * never matches a lookup here. Nothing is written to disk by this module at all
 * (the builder receives the archive whole), so there is no path to traverse.
 */
export function tarFiles(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (let off = 0; off + BLOCK <= buf.length; ) {
    // The `ustar` magic is what tells a real header from the two zero blocks
    // that end an archive (and from any padding after them).
    if (buf.toString('ascii', off + MAGIC_OFF, off + MAGIC_OFF + 5) !== 'ustar') {
      off += BLOCK;
      continue;
    }
    const name = buf.toString('utf8', off + NAME_OFF, off + NAME_OFF + NAME_LEN).replace(/\0.*$/s, '');
    const octal = buf.toString('ascii', off + SIZE_OFF, off + SIZE_OFF + SIZE_LEN).replace(/\0.*$/s, '').trim();
    const size = parseInt(octal || '0', 8);
    const type = String.fromCharCode(buf[off + TYPE_OFF]);
    const body = off + BLOCK;
    if (!Number.isFinite(size) || size < 0 || body + size > buf.length) break; // truncated or nonsense
    if ((type === '0' || type === '\0') && name) {
      files.set(name.replace(/^\.\//, ''), buf.subarray(body, body + size));
    }
    off = body + Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}

/**
 * Read a demo archive off disk into `name -> Buffer`, or throw a sentence naming
 * what is wrong with it. Both callers (the copy-out at signal time and the build
 * at launch time) want the same two entries out of it, so both come through here.
 */
export function readDemoArchive(file: string): Map<string, Buffer> {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    throw new Error(`could not read the demo archive at ${file}`);
  }
  if (isGzip(buf)) {
    try {
      buf = zlib.gunzipSync(buf);
    } catch {
      throw new Error('the demo archive is gzipped but could not be decompressed');
    }
  }
  const files = tarFiles(buf);
  if (!files.size) {
    throw new Error(
      'the demo archive holds no files; it has to be a tar (gzipped or not), e.g. ' +
        '`tar czf /tmp/demo.tar.gz Containerfile index.html`',
    );
  }
  return files;
}

/** The poster in an archive, if it carries one: `{ name, data }` or null. */
export function findPoster(files: Map<string, Buffer>): { name: string; data: Buffer } | null {
  for (const name of DEMO_POSTER_NAMES) {
    const data = files.get(name);
    if (data && data.length) return { name, data };
  }
  return null;
}
