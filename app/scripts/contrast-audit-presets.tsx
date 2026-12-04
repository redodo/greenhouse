// Bundled into scripts/contrast-audit.html by scripts/check-contrast.sh: the
// theme is a palette two-tone.ts derives at run time, not a CSS block, so the
// audit page applies each preset the way the app does before it measures.
import { applyPalette } from '../src/renderer/src/two-tone';
import { THEME_PRESETS, presetFor } from '../src/renderer/src/themes';

declare global {
  interface Window {
    __presets: string[];
    __applyPreset: (key: string) => void;
  }
}

window.__presets = THEME_PRESETS.map((p) => p.key);
window.__applyPreset = (key) => applyPalette(presetFor(key).palette, key);
