// CAL-143 Contract, Block 1 (AC-3; kind-templates.md "What is written into
// Notes on save"). Pure: the captured details, written under the typed notes
// as plain text. Nothing reads them back.

/** One line: split at line breaks, each part trimmed, empty parts dropped, joined with "; ". */
export function oneLine(text: string): string {
  return text
    .split(/[\r\n\u2028\u2029]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("; ");
}

/**
 * The notes to save: what was typed, then one "Label: value" line per detail
 * with a value, in the order given. With no such line the notes are returned
 * exactly as given.
 */
export function notesWithDetails(
  notes: string,
  details: readonly { label: string; value: string }[],
): string {
  const lines = details.flatMap(({ label, value }) => {
    const text = oneLine(value);
    return text === "" ? [] : [`${label}: ${text}`];
  });
  if (lines.length === 0) return notes;
  const typed = notes.trimEnd();
  const block = lines.join("\n");
  return typed === "" ? block : `${typed}\n\n${block}`;
}
