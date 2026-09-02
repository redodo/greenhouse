// The emoji picker behind Project settings → Icon: emoji-picker-react's own,
// with a search over every emoji's names, the standard categories and the
// skin-tone variants.
//
// It is a module of its own so `project-icon.tsx` can reach it through
// `React.lazy`. The package is ~650 KB of component plus emoji data, the picker
// is opened deliberately rather than on the way to anywhere else, and every
// window this app opens parses the renderer bundle at startup
// (design/request-open-cost.md), so it belongs in a chunk that is read the first
// time somebody opens the grid. Keeping the package's enums in here rather than
// in the field is what makes that split real: importing `EmojiStyle` or `Theme`
// as a value from the field would pull the whole package back into the main
// chunk.
//
// Two of the package's options matter to us:
//
// `EmojiStyle.NATIVE` draws each glyph in the system emoji font. The other
// styles fetch a picture per emoji from a CDN, which the renderer's
// `img-src 'self' data: attachment:` policy declines, and an install has better
// reasons to reach the network than drawing its own settings.
//
// The theme follows the app's own `data-mode` rather than the package's `AUTO`,
// which reads `prefers-color-scheme` and would light the picker up inside a dark
// window whose mode the human set by hand (drawing.tsx reads the same
// attribute). The palette and the proportions on top of that are the app's,
// mapped onto the package's `--epr-*` variables in styles.css's
// `.emoji-dropdown`.
//
// Skin tones are the one control left out: the package draws that picker as an
// unlabelled coloured chip in the search row, and a project's mark is a single
// glyph rather than a person being described. Turning it back on is this prop.
import React from 'react';
import EmojiPicker, { EmojiStyle, Theme, type EmojiClickData } from 'emoji-picker-react';

// Tall enough for a few rows of results under the search box, and short enough
// that the dropdown fits under its button in a settings modal. Kept in step with
// project-icon.tsx's DROPDOWN, which places the panel from these numbers before
// this chunk has even landed.
const PICKER_HEIGHT = 392;

export default function ProjectEmojiPicker({
  onPick,
}: {
  onPick: (emoji: string) => void;
}): React.ReactElement {
  return (
    <EmojiPicker
      onEmojiClick={(picked: EmojiClickData) => onPick(picked.emoji)}
      emojiStyle={EmojiStyle.NATIVE}
      theme={document.documentElement.dataset.mode === 'light' ? Theme.LIGHT : Theme.DARK}
      // The preview bar states the hovered emoji's name under a caption about
      // moods, which is the picker talking about itself; the search already
      // names what it finds.
      previewConfig={{ showPreview: false }}
      skinTonesDisabled
      autoFocusSearch
      width="100%"
      height={PICKER_HEIGHT}
    />
  );
}
