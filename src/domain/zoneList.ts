// The time zone list and its search (CAL-122). Pure: the instant and the
// device zone are parameters, the locale is always "en-US", and nothing here
// reads the host's zone.
import { offsetMinutes } from "../../shared/zone";

export type ZoneEntry = {
  zone: string;
  city: string;
  genericName: string | null;
  offsetMinutes: number; // positive east of UTC
  offset: string; // "GMT-8", "GMT+5:30", "GMT"
  label: string;
  aliases: readonly string[];
};
export type ZoneMatch = { entry: ZoneEntry; alias: string | null };

// The design's seed, in its order, plus Kolkata (owner decision 1).
export const ZONE_ALIASES: readonly (readonly [alias: string, zone: string])[] =
  [
    ["San Francisco", "America/Los_Angeles"],
    ["Seattle", "America/Los_Angeles"],
    ["Las Vegas", "America/Los_Angeles"],
    ["San Diego", "America/Los_Angeles"],
    ["Dallas", "America/Chicago"],
    ["Houston", "America/Chicago"],
    ["Austin", "America/Chicago"],
    ["Boston", "America/New_York"],
    ["Washington", "America/New_York"],
    ["Miami", "America/New_York"],
    ["Atlanta", "America/New_York"],
    ["Salt Lake City", "America/Denver"],
    ["Montreal", "America/Toronto"],
    ["Ottawa", "America/Toronto"],
    ["Mumbai", "Asia/Kolkata"],
    ["Delhi", "Asia/Kolkata"],
    ["Bangalore", "Asia/Kolkata"],
    ["Kolkata", "Asia/Kolkata"],
    ["Beijing", "Asia/Shanghai"],
    ["Osaka", "Asia/Tokyo"],
    ["Kyoto", "Asia/Tokyo"],
    ["Munich", "Europe/Berlin"],
    ["Frankfurt", "Europe/Berlin"],
    ["Milan", "Europe/Rome"],
    ["Venice", "Europe/Rome"],
    ["Barcelona", "Europe/Madrid"],
    ["Geneva", "Europe/Zurich"],
    ["Edinburgh", "Europe/London"],
    ["Manchester", "Europe/London"],
  ];

// Runtimes disagree on which spelling of this one zone they list.
const ALTERNATE = new Map([
  ["Asia/Kolkata", "Asia/Calcutta"],
  ["Asia/Calcutta", "Asia/Kolkata"],
]);

const DOT = " · ";
const OFFSET_STRING = /^(GMT|UTC)([+\-−]\d|$)/;

export function zoneCity(zone: string): string {
  return (zone.split("/").pop() ?? zone).replaceAll("_", " ");
}

// Built from the number, never from Intl's shortOffset (which gives "GMT+0").
// Whole minutes first, truncated toward zero; -0 is "GMT" too.
export function formatOffset(minutes: number): string {
  const w = Math.trunc(minutes);
  return w === 0 ? "GMT" : `GMT${offsetTail(w)}`;
}

// "-8", "+5:30": formatOffset without its "GMT". Takes whole minutes.
function offsetTail(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const h = Math.floor(Math.abs(minutes) / 60);
  const m = Math.abs(minutes) % 60;
  return m === 0 ? `${sign}${h}` : `${sign}${h}:${pad(m)}`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function genericName(zone: string, at: Date): string | null {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longGeneric",
  })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  return name === undefined || name === "" || OFFSET_STRING.test(name)
    ? null
    : name;
}

// Lets the RangeError of shared/zone.ts through for an unknown zone or an
// invalid Date.
export function zoneEntry(zone: string, at: Date): ZoneEntry {
  const minutes = offsetMinutes(at, zone);
  const city = zoneCity(zone);
  const name = genericName(zone, at);
  const offset = formatOffset(minutes);
  return {
    zone,
    city,
    genericName: name,
    offsetMinutes: minutes,
    offset,
    label:
      name === null
        ? `${city}${DOT}${offset}`
        : `${city}${DOT}${name}${DOT}${offset}`,
    aliases: ZONE_ALIASES.filter(
      ([, z]) => z === zone || ALTERNATE.get(z) === zone,
    ).map(([a]) => a),
  };
}

export function zoneLabel(zone: string, at: Date): string {
  return zoneEntry(zone, at).label;
}

export function aliasZone(
  alias: string,
  ids: readonly string[],
): string | null {
  const target = ZONE_ALIASES.find(([a]) => a === alias)?.[1];
  if (target === undefined) return null;
  if (ids.includes(target)) return target;
  const alt = ALTERNATE.get(target);
  return alt !== undefined && ids.includes(alt) ? alt : null;
}

function fold(s: string): string {
  // First: U+2212 MINUS SIGN, as pasted from "UTC−08:00", is the ASCII sign.
  return s
    .replaceAll("−", "-")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[_/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// The fold for the text haystacks (city, id, generic name, aliases) and the
// query's copy for them: a hyphen is a space here, but the sign for offsets.
function foldText(s: string): string {
  return fold(s.replaceAll("-", " "));
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Offset, then folded city by code unit, then id.
function compareEntries(a: ZoneEntry, b: ZoneEntry): number {
  return (
    a.offsetMinutes - b.offsetMinutes ||
    cmp(fold(a.city), fold(b.city)) ||
    cmp(a.zone, b.zone)
  );
}

export function listZones(
  at: Date,
  ids: readonly string[] = Intl.supportedValuesOf("timeZone"),
): ZoneEntry[] {
  const all =
    ids.includes("UTC") || ids.includes("Etc/UTC") ? ids : [...ids, "Etc/UTC"];
  return all.map((id) => zoneEntry(id, at)).sort(compareEntries);
}

function offsetSpellings(minutes: number): string[] {
  const w = Math.trunc(minutes);
  const t = w === 0 ? "+0" : offsetTail(w);
  const sign = w < 0 ? "-" : "+";
  const abs = Math.abs(w);
  const padded = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  const spellings = [
    `gmt${t}`,
    `utc${t}`,
    padded,
    `gmt${padded}`,
    `utc${padded}`,
  ];
  if (w === 0) spellings.push("gmt", "utc");
  return spellings;
}

const NONE = 4; // worse than every rank

function wordStart(hay: string, q: string): boolean {
  return hay.startsWith(q) || hay.includes(` ${q}`);
}

// 2 at a word start, 3 anywhere else, NONE when absent. An empty text query
// matches no text haystack.
function wordRank(hay: string, q: string): number {
  if (q === "" || !hay.includes(q)) return NONE;
  return wordStart(hay, q) ? 2 : 3;
}

// q is the base fold (for the offset spellings), qt its text copy (for the
// text haystacks).
function match(
  entry: ZoneEntry,
  q: string,
  qt: string,
): { rank: number; alias: string | null } {
  const city = foldText(entry.city);
  let rank = qt !== "" && city.startsWith(qt) ? 1 : wordRank(city, qt);
  if (entry.genericName !== null)
    rank = Math.min(rank, wordRank(foldText(entry.genericName), qt));
  if (
    (qt !== "" && foldText(entry.zone).includes(qt)) ||
    offsetSpellings(entry.offsetMinutes).some((s) => s.includes(q))
  )
    rank = Math.min(rank, 3);

  let aliasRank = NONE;
  let alias: string | null = null;
  for (const a of entry.aliases) {
    const r = wordRank(foldText(a), qt);
    if (r < aliasRank) {
      aliasRank = r;
      alias = a;
    }
  }
  return aliasRank < rank ? { rank: aliasRank, alias } : { rank, alias: null };
}

export function searchZones(
  entries: readonly ZoneEntry[],
  query: string,
  deviceZone: string | null,
): ZoneMatch[] {
  const q = fold(query);
  const qt = foldText(query);
  const found: { entry: ZoneEntry; alias: string | null; rank: number }[] = [];
  for (const entry of entries) {
    const m = q === "" ? { rank: 1, alias: null } : match(entry, q, qt);
    if (m.rank < NONE) found.push({ entry, ...m });
  }
  const device = (e: ZoneEntry) => (e.zone === deviceZone ? 0 : 1);
  return found
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        device(a.entry) - device(b.entry) ||
        compareEntries(a.entry, b.entry),
    )
    .map(({ entry, alias }) => ({ entry, alias }));
}
