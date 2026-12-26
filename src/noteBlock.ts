import type { DayEntry } from "./agenda";

export const BLOCK_START = "<!-- denote-calendar:external-events:start -->";
export const BLOCK_END = "<!-- denote-calendar:external-events:end -->";

/**
 * Replaces the managed block of a note, or appends one after a blank line.
 * Everything outside the two markers stays byte for byte.
 */
export function upsertBlock(content: string, lines: readonly string[]): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const block = [BLOCK_START, ...lines, BLOCK_END].join(eol);
  const start = content.indexOf(BLOCK_START);
  if (start < 0) {
    const gap = content === "" || content.endsWith(eol + eol) ? "" : content.endsWith(eol) ? eol : eol + eol;
    return content + gap + block + eol;
  }
  const end = content.indexOf(BLOCK_END, start + BLOCK_START.length);
  if (end < 0) {
    throw new Error(
      `The note has the marker ${BLOCK_START} without ${BLOCK_END} after it. Add the end marker or remove the start marker, then run this command again.`,
    );
  }
  return content.slice(0, start) + block + content.slice(end + BLOCK_END.length);
}

/**
 * Keeps feed text from becoming Markdown: no links, images, HTML, tags, or
 * emphasis. Escaping both "<" and "!" also keeps a block marker out of it.
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/`/g, "'").replace(/[\\*_[\]<!#~$]/g, "\\$&");
}

export function noteLines(entries: readonly DayEntry[], date: string): string[] {
  if (entries.length === 0) return [`No external events on ${date}.`];
  return entries.map(({ allDay, time, title, location }) =>
    `- ${allDay ? "All day:" : time} ${escapeMarkdown(title)}${location ? ` (${escapeMarkdown(location)})` : ""}`,
  );
}
