// CAL-139 Block 2: a flight's places, shortened; CAL-140 Block 1: the route,
// for the eye and the ear. Pure: CAL-141 reads it from the service worker.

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

/** A flight's route, for the eye and for the ear. */
export type Route = { text: string; spoken: string };

/** docs/wiki/design/kind-templates.md, "Short place and route"; voice.md,
 *  "Route". A side is absent when its short form is "". `null` when neither
 *  place gives a short form. */
export function routeOf(
  from: string | null | undefined,
  to: string | null | undefined,
): Route | null {
  const f = shortPlace(from ?? "");
  const t = shortPlace(to ?? "");
  if (f !== "" && t !== "") {
    return { text: `${f} → ${t}`, spoken: `from ${f} to ${t}` };
  }
  if (f !== "") return { text: `From ${f}`, spoken: `from ${f}` };
  if (t !== "") return { text: `To ${t}`, spoken: `to ${t}` };
  return null;
}
