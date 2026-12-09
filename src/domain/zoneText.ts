// The words of a zone field (CAL-165 Block 1): its short label, the "your
// time" helper and the real length. Pure: the device zone is a parameter and
// nothing here reads the runtime's zone.
import { instantToWall, isZone, offsetMinutes } from "../../shared/zone";
import type { Event } from "../data/rows";
import { type EventFormValue, toInstants } from "./eventForm";
import { formatOffset, zoneCity } from "./zoneList";

const DOT = " · ";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const MINUTE_MS = 60_000;

const pad = (n: number) => String(n).padStart(2, "0");
const valid = (d: Date) => !Number.isNaN(d.getTime());

/** "{City} · {Offset}": "Los Angeles · GMT-8". */
export function zoneShortLabel(zone: string, at: Date): string {
  return `${zoneCity(zone)}${DOT}${formatOffset(offsetMinutes(at, zone))}`;
}

/** The device-zone time of `instant`, or null when `zone` and `device` have
 *  equal offsets at `instant`. Offsets are compared, never ids. */
export function yourTime(
  instant: Date,
  zone: string,
  device: string,
): string | null {
  if (offsetMinutes(instant, zone) === offsetMinutes(instant, device))
    return null;
  const there = instantToWall(instant, zone);
  const here = instantToWall(instant, device);
  const time = `${pad(here.hour)}:${pad(here.minute)}`;
  const sameDate =
    here.year === there.year &&
    here.month === there.month &&
    here.day === there.day;
  if (sameDate) return `${time} your time`;
  const weekday = new Date(
    Date.UTC(here.year, here.month - 1, here.day),
  ).getUTCDay();
  return `${time} ${WEEKDAYS[weekday]} ${here.day} ${MONTHS[here.month - 1]} your time`;
}

/** "Lasts …" in whole minutes, rounded down; null under a minute. A day is
 *  24 hours of real time. */
export function lastsText(ms: number): string | null {
  const total = Math.floor(ms / MINUTE_MS);
  if (!(total >= 1)) return null;
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const minutes = total % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  if (hours > 0) parts.push(`${hours} h`);
  if (minutes > 0) parts.push(`${minutes} min`);
  return `Lasts ${parts.join(" ")}`;
}

/** The two row helpers of a form value: each side's "your time", and the
 *  real length on the end side when the two sides' offsets differ. */
export function rowHelpers(
  value: EventFormValue,
  device: string | null,
): { start: string | null; end: string | null } {
  if (value.allDay || device === null) return { start: null, end: null };
  const startZone = typeof value.startTz === "string" ? value.startTz : device;
  const endZone = typeof value.endTz === "string" ? value.endTz : device;
  const { startsAt, endsAt } = toInstants(value);

  const start = valid(startsAt) ? yourTime(startsAt, startZone, device) : null;

  const parts: string[] = [];
  if (valid(endsAt)) {
    const theirs = yourTime(endsAt, endZone, device);
    if (theirs !== null) parts.push(theirs);
  }
  if (
    valid(startsAt) &&
    valid(endsAt) &&
    endsAt.getTime() > startsAt.getTime() &&
    offsetMinutes(startsAt, startZone) !== offsetMinutes(endsAt, endZone)
  ) {
    const lasts = lastsText(endsAt.getTime() - startsAt.getTime());
    if (lasts !== null) parts.push(lasts);
  }
  return { start, end: parts.length === 0 ? null : parts.join(DOT) };
}

/** CAL-124 Block 1: "{HH:mm} {City} time" for a timed event whose start
 *  zone's offset at its start differs from the device's at that instant;
 *  otherwise null. Offsets are compared, never ids. */
export function foreignZoneTime(
  event: Pick<Event, "allDay" | "startsAt" | "startTz">,
  device: string | null,
): string | null {
  const zone = event.startTz;
  if (event.allDay || !isZone(zone) || device === null) return null;
  const at = event.startsAt;
  if (!valid(at)) return null;
  if (offsetMinutes(at, zone) === offsetMinutes(at, device)) return null;
  const there = instantToWall(at, zone);
  return `${pad(there.hour)}:${pad(there.minute)} ${zoneCity(zone)} time`;
}
