// CAL-139 Block 2: a flight's places, shortened. `route`, the spoken form and
// the calendar surfaces are CAL-140's, and join this file there.

/** The characters a shortened place keeps before "…" (U+2026). */
const SHORT_MAX = 16;

/** docs/wiki/design/kind-templates.md, "Short place and route": `short(place)`.
 *  The first standalone three-capital token (an airport code) when there is
 *  one; else the text before the first comma, trimmed, and cut to 16 code
 *  points (trailing whitespace removed) followed by "…" when longer. */
export function shortPlace(place: string): string {
  const code = /\b[A-Z]{3}\b/.exec(place);
  if (code !== null) return code[0];
  const head = Array.from(place.split(",")[0]?.trim() ?? "");
  if (head.length <= SHORT_MAX) return head.join("");
  return `${head.slice(0, SHORT_MAX).join("").trimEnd()}…`;
}
