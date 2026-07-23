// Plain-text preview of a Markdown body: strip Markdown images (the common
// case is a screenshot) and collapse whitespace, truncating with an ellipsis.
// Shared by ReviewView's collapsed-thread bar and TaskSuggestion's card.
export function summarize(body: string, maxLen = 100): string {
  const text = body.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}
