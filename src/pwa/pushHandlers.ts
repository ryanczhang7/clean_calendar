// CAL-028 Contract Block 5: the service worker's push and notificationclick
// handlers as plain functions. Two imports, shared/zone (Intl only, itself
// import-free; CAL-125 Block 6) and src/domain/route (import-free string
// rules; CAL-141 Block 0): the worker never pulls the cache schema, the
// zone alias table or date-fns. Typed structurally so this compiles under both
// the DOM lib (tsconfig.json, where the tests run) and the WebWorker lib
// (tsconfig.sw.json). The device formats: time and day are in its own zone;
// a foreign event zone is restated beside it, and an all-day push opens on
// its own date.

import { isZone, offsetMinutes } from "../../shared/zone";
import { routeOf } from "../domain/route";

export type ReminderPayload = {
  eventId: string;
  title: string;
  startsAt: string;
  allDay: boolean;
  location: string | null;
  /** Kept only when the push carried a non-empty string. */
  startTz?: string;
  /** Kept only when the push carried a `YYYY-MM-DD` string. */
  startDate?: string;
  /** Kept when the push carried ANY string, "" included: its presence says "a flight". */
  from?: string;
};

/** The push event's JSON, or null when absent or not JSON. */
export function pushData(
  data: { json(): unknown } | null | undefined,
): unknown {
  if (data === null || data === undefined) return null;
  try {
    return data.json();
  } catch {
    return null;
  }
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";

export function parseReminderPayload(data: unknown): ReminderPayload | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const d = data as Record<string, unknown>;
  const { eventId, title, startsAt, allDay } = d;
  const location = d.location === undefined ? null : d.location;
  if (!nonEmpty(eventId) || !nonEmpty(title)) return null;
  if (typeof startsAt !== "string" || Number.isNaN(Date.parse(startsAt))) {
    return null;
  }
  if (typeof allDay !== "boolean") return null;
  if (location !== null && typeof location !== "string") return null;
  const p: ReminderPayload = { eventId, title, startsAt, allDay, location };
  // A bad startTz or startDate drops that key only; the reminder still shows.
  if (nonEmpty(d.startTz)) p.startTz = d.startTz;
  if (
    typeof d.startDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(d.startDate)
  ) {
    p.startDate = d.startDate;
  }
  // CAL-141 Block 4: any string, "" included, verbatim; anything else drops the key.
  if (typeof d.from === "string") p.from = d.from;
  return p;
}

const hhmm = (instant: Date, timeZone: string | undefined): string =>
  new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(instant);

/** time-zones.md, "Zone label": the last segment, `_` as a space. */
const zoneCity = (zone: string): string =>
  (zone.split("/").pop() ?? zone).replaceAll("_", " ");

export function reminderBody(p: ReminderPayload, timeZone?: string): string {
  if (p.allDay) return "All day";
  const at = new Date(p.startsAt);
  const device = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  let time = hhmm(at, timeZone);
  const tz = p.startTz;
  // Foreign by offset at startsAt, never by id (design, "foreign").
  if (
    tz !== undefined &&
    isZone(tz) &&
    isZone(device) &&
    offsetMinutes(at, tz) !== offsetMinutes(at, device)
  ) {
    time = `${time} (${hhmm(at, tz)} ${zoneCity(tz)} time)`;
  }
  // A flight (CAL-141): the route, To being the location; never To printed raw.
  if (p.from !== undefined) {
    const route = routeOf(p.from, p.location);
    return route === null ? time : `${time} · ${route.text}`;
  }
  return nonEmpty(p.location) ? `${time} · ${p.location}` : time;
}

export function reminderUrl(p: ReminderPayload, timeZone?: string): string {
  const url = (day: string) =>
    `/day/${day}?event=${encodeURIComponent(p.eventId)}`;
  // An all-day push opens on its own date; neither startsAt nor a zone is read.
  if (p.allDay && p.startDate !== undefined) return url(p.startDate);
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).formatToParts(new Date(p.startsAt));
  const part = (type: string) => parts.find((x) => x.type === type)?.value;
  return url(`${part("year")}-${part("month")}-${part("day")}`);
}

export type NotificationTarget = {
  showNotification(
    title: string,
    options: { body: string; data: { url: string }; tag: string },
  ): Promise<void>;
};

export async function showReminder(
  target: NotificationTarget,
  data: unknown,
): Promise<void> {
  const p = parseReminderPayload(data);
  if (p === null) return;
  await target.showNotification(p.title, {
    body: reminderBody(p),
    data: { url: reminderUrl(p) },
    tag: p.eventId,
  });
}

export type WindowClientLike = {
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
};
export type ClientsLike = {
  matchAll(options: {
    type: "window";
    includeUncontrolled: true;
  }): Promise<readonly WindowClientLike[]>;
  openWindow(url: string): Promise<unknown>;
};

export async function openReminder(
  clients: ClientsLike,
  url: string,
): Promise<void> {
  const windows = await clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const first = windows[0];
  if (first !== undefined) {
    await first.focus();
    await first.navigate(url);
  } else {
    await clients.openWindow(url);
  }
}
