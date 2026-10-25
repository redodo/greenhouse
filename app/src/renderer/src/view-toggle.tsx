import React from 'react';

// The grouped "Table | Text" or "Preview | Text" buttons placed after a file's
// name, for a file the app can show either rendered (a CSV as a table,
// Markdown as formatted text) or as its plain text in the code view. Shared by
// the file sheet (FileSheet.tsx) and the Codebase tab (CodebaseFileView.tsx).
export default function ViewToggle({
  renderedLabel,
  rendered,
  onChange,
}: {
  renderedLabel: string;
  rendered: boolean;
  onChange: (rendered: boolean) => void;
}): React.ReactElement {
  return (
    <div className="toggle-group view-toggle" role="group" aria-label="View">
      <button type="button" className={rendered ? 'active' : ''} aria-pressed={rendered} onClick={() => onChange(true)}>
        {renderedLabel}
      </button>
      <button
        type="button"
        className={rendered ? '' : 'active'}
        aria-pressed={!rendered}
        onClick={() => onChange(false)}
      >
        Text
      </button>
    </div>
  );
}
