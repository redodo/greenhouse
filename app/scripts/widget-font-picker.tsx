// The playable font setting: one self-contained page, built by
// scripts/build-widget-font-picker.sh and attached to a review with the
// a `widget:` Markdown attachment, where it is framed inside the conversation at about
// 828x420.
//
// It mounts the REAL control (FontField.tsx) under the app's real stylesheet,
// both inlined into the bundle by the build script, so the thing being played
// with is the production component rather than a lookalike of it. The two fields
// drive `--font-sans` and `--font-mono` on this page exactly as main.tsx drives
// them per window, and the specimen underneath is set in them.
//
// The one part that stands in for something: a widget frame is a sandboxed
// origin, where Chromium withholds `queryLocalFonts()` (the Local Font Access
// API is delegated to same-origin documents). So when the frame has it, the list
// is the real enumeration; when it doesn't, this stubs the same call with the
// families it can *detect* on the machine by measurement, out of the candidate
// list below. Either way the names in the list are fonts this computer really
// has, and every one of them renders in its own face.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import FontField from '../src/renderer/src/FontField';
import {
  listLocalFamilies,
  localFontsSupported,
  quoteFamily,
  resolveMainFont,
  resolveMonoFont,
} from '../src/renderer/src/fonts';

// Families worth asking about, since detection can only answer "is this one
// here?" one name at a time. Coding faces first (the setting this request is
// really about), then the interface faces the three desktop platforms ship, then
// a few serifs so the main-font list has some range to it.
//
// IBM Plex Sans/Mono stay off this list although the page carries both: the row
// at the top of every list is already them, and detection would otherwise find
// this page's own copy and offer them a second time.
const CANDIDATES = [
  // monospace: the ones people install
  'JetBrains Mono', 'JetBrainsMono Nerd Font', 'JetBrainsMono NF', 'Fira Code',
  'FiraCode Nerd Font', 'FiraMono Nerd Font', 'Fira Mono', 'Cascadia Code', 'Cascadia Mono',
  'CaskaydiaCove Nerd Font', 'CaskaydiaMono Nerd Font', 'Source Code Pro', 'SauceCodePro Nerd Font',
  'BlexMono Nerd Font', 'Hack', 'Hack Nerd Font', 'Iosevka', 'Iosevka Term',
  'Iosevka Nerd Font', 'Berkeley Mono', 'MonoLisa', 'Operator Mono', 'Dank Mono', 'Victor Mono',
  'Recursive Mono Casual Static', 'Comic Mono', 'Anonymous Pro', 'Inconsolata', 'Roboto Mono',
  'Ubuntu Mono', 'UbuntuMono Nerd Font', 'Ubuntu Sans Mono', 'Space Mono', 'Geist Mono',
  'Commit Mono', 'Maple Mono', 'Intel One Mono', '0xProto', 'Monaspace Neon', 'Monaspace Argon',
  'Monaspace Xenon', 'Monaspace Radon', 'Monaspace Krypton', 'MesloLGS NF', 'MesloLGS Nerd Font',
  'Meslo LG S', 'Terminess Nerd Font', 'Terminus', 'Envy Code R', 'Input Mono', 'PragmataPro Mono',
  'Go Mono', 'Departure Mono', 'Server Mono', 'Zed Mono', 'Zed Plex Mono',
  // monospace: the ones that come with the machine
  'SF Mono', 'SFMono-Regular', 'Menlo', 'Monaco', 'Andale Mono', 'PT Mono', 'Courier New',
  'Consolas', 'Lucida Console', 'Lucida Sans Typewriter', 'Cascadia Code PL', 'DejaVu Sans Mono',
  'Liberation Mono', 'Nimbus Mono PS', 'FreeMono', 'Noto Sans Mono', 'Droid Sans Mono',
  'Luxi Mono', 'Courier 10 Pitch', 'Unifont', 'WenQuanYi Zen Hei Mono',
  // sans: installed
  'Inter', 'Inter Tight', 'Inter Display', 'Roboto', 'Open Sans', 'Lato',
  'Montserrat', 'Source Sans 3', 'Source Sans Pro', 'Nunito', 'Nunito Sans', 'Work Sans', 'Rubik',
  'Poppins', 'Manrope', 'Figtree', 'Public Sans', 'DM Sans', 'Geist', 'Fira Sans', 'PT Sans',
  'Karla', 'Mulish', 'Outfit', 'Plus Jakarta Sans',
  // sans: shipped with the machine
  'SF Pro Text', 'SF Pro Display', 'Helvetica Neue', 'Helvetica', 'Arial', 'Arial Narrow',
  'Avenir', 'Avenir Next', 'Gill Sans', 'Optima', 'Futura', 'Segoe UI', 'Segoe UI Variable Text',
  'Calibri', 'Candara', 'Corbel', 'Tahoma', 'Trebuchet MS', 'Verdana', 'Ubuntu', 'Ubuntu Sans',
  'Cantarell', 'DejaVu Sans', 'Liberation Sans', 'FreeSans', 'Noto Sans', 'Nimbus Sans',
  'IPAGothic', 'WenQuanYi Zen Hei',
  // serif, so the main-font list has some range
  'Georgia', 'Times New Roman', 'Palatino', 'Palatino Linotype', 'Baskerville', 'Garamond',
  'EB Garamond', 'Merriweather', 'Source Serif 4', 'Noto Serif', 'IBM Plex Serif', 'Charter',
  'Bitstream Charter', 'Iowan Old Style', 'Literata', 'Lora', 'PT Serif', 'Liberation Serif',
  'DejaVu Serif', 'FreeSerif', 'New York',
];

// A string wide enough that a substituted face moves it measurably, mixing the
// widest glyph with the narrowest so both a wide and a narrow face separate from
// the generic they are measured against.
const PROBE = 'wwwwwwwwwwmmmmiiiill0O1';
const BASES = ['monospace', 'serif', 'sans-serif'];

// Which of CANDIDATES this machine actually has. Asking for `"<family>", serif`
// and comparing against plain `serif` is the long-standing way to tell: the width
// only moves if the first name resolved to something, since an absent family
// falls straight through to the generic behind it.
function detectInstalled(): string[] {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return [];
  const baseline = BASES.map((b) => {
    ctx.font = `72px ${b}`;
    return ctx.measureText(PROBE).width;
  });
  return CANDIDATES.filter((family) =>
    BASES.some((base, i) => {
      ctx.font = `72px ${quoteFamily(family)}, ${base}`;
      return Math.abs(ctx.measureText(PROBE).width - baseline[i]) > 0.5;
    }),
  );
}

// Rows the widget brings with it, so there is always something to pick even on a
// frame where neither the API nor detection turns anything up. The first four are
// backed by @font-face rules over the woff2 already inlined in this page (see
// build-widget-font-picker.sh), so they really do render in their own face and
// really do pass the monospace filter. `Demo Missing` is backed by nothing on
// purpose: picking it shows what a font-family list does when its first name is
// absent, which is the behaviour the fallback chain exists for.
const DEMO_FAMILIES = ['Demo Mono', 'Demo Mono Heavy', 'Demo Sans', 'Demo Sans Heavy', 'Demo Missing'];

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.mode = params.get('theme') === 'light' ? 'light' : 'dark';
document.documentElement.dataset.theme = 'blue';

const asFontData = (family: string) => ({
  family,
  fullName: family,
  postscriptName: family.replace(/\s/g, ''),
  style: 'Regular',
});

// Where the list comes from, in the order worth trying. A widget frame is a
// sandboxed origin, and Chromium delegates the Local Font Access API to
// same-origin documents, so `queryLocalFonts` here is present-but-empty about as
// often as it is absent: take the enumeration when it yields something, and
// measure for the candidates otherwise.
//
// `?detect=1` skips straight to measurement even where the API works, which is
// how the capture scripts show what a review frame shows rather than what an
// Electron page holding the permission shows.
// Start the real enumeration HERE, before the stub below replaces the global it
// reads. `listLocalFamilies` looks `window.queryLocalFonts` up when it is called,
// so calling it any later would route the app's own function into this page's
// stub, which waits on the very promise it would be running inside.
const enumerated: Promise<string[]> =
  localFontsSupported() && params.get('detect') !== '1' ?
    listLocalFamilies().catch(() => [])
  : Promise.resolve([]);

const source = (async (): Promise<{ kind: 'api' | 'detected'; families: string[] }> => {
  // Ask for the demo faces up front. A webfont is loaded when layout asks for it,
  // and canvas measurement resolves what is already loaded, so
  // `isMonospaceFamily` would otherwise measure a demo family against the
  // fallback, drop it from the monospace list, and leave the row that would have
  // loaded it unrendered.
  await Promise.all(DEMO_FAMILIES.map((f) => document.fonts.load(`16px ${quoteFamily(f)}`)));
  const api = await enumerated;
  return api.length ? { kind: 'api', families: api } : (
      { kind: 'detected', families: detectInstalled() }
    );
})();

// The same call the app makes, answered from whichever of those two worked, with
// the demo rows appended. FontData's other three fields are what the API
// promises; `listLocalFamilies` reads `family` and leaves the rest.
window.queryLocalFonts = async () => {
  const { families } = await source;
  return [...families, ...DEMO_FAMILIES].map(asFontData);
};

const SNIPPET = `export function resolveMonoFont(stack?: string): string {
  // 0 => O, 1 != l, i vs I: a specimen worth reading
  return stack?.trim() ? stack : DEFAULT_MONO;
}`;

function Widget(): React.ReactElement {
  const [main, setMain] = useState('');
  const [mono, setMono] = useState('');
  const [from, setFrom] = useState<{ kind: 'api' | 'detected'; families: string[] } | null>(null);

  useEffect(() => {
    let live = true;
    source.then((s) => live && setFrom(s));
    return () => {
      live = false;
    };
  }, []);

  // main.tsx's applyMainFont/applyMonoFont, which every window runs for itself.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--font-sans', resolveMainFont(main));
    root.style.setProperty('--font-mono', resolveMonoFont(mono));
  }, [main, mono]);

  return (
    <div className="w-page">
      <div className="w-fields">
        <div className="w-field">
          <label className="field-label">Main font</label>
          <FontField value={main} onChange={setMain} mono={false} label="Main font" />
        </div>
        <div className="w-field">
          <label className="field-label">Monospace font</label>
          <FontField value={mono} onChange={setMono} mono label="Monospace font" />
        </div>
      </div>
      <p className="w-specimen">
        Interface text takes the main font. Code, diffs, paths and the agent&apos;s output take
        the monospace one. What each setting stores is the font-family list under them.
      </p>
      <pre className="w-code">{SNIPPET}</pre>
      <dl className="w-stored">
        <dt>mainFont</dt>
        <dd>{JSON.stringify(main)}</dd>
        <dt>monoFont</dt>
        <dd>{JSON.stringify(mono)}</dd>
      </dl>
      <p className="hint w-note">
        {from === null ?
          'Reading this machine’s fonts…'
        : from.kind === 'api' ?
          `${from.families.length} fonts read off this machine with queryLocalFonts(), the same call
           the app makes, plus ${DEMO_FAMILIES.length} rows named "Demo" that this page carries so
           there is always something to click.`
        : `A sandboxed widget frame keeps queryLocalFonts() empty, so these are the
           ${from.families.length} fonts measurement found on this machine out of
           ${CANDIDATES.length} asked about, plus ${DEMO_FAMILIES.length} rows named "Demo" that
           this page carries. The app enumerates every installed font instead.`}
      </p>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Widget />);
