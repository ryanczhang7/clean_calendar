import {
  addDays,
  differenceInCalendarDays,
  format,
  startOfDay,
} from "date-fns";
import { eventFieldsFor } from "../../shared/kindTemplates";
import { isDated } from "../../shared/recurrence";
import { instantToWall, isZone, wallToInstant } from "../../shared/zone";
import type {
  Event,
  EventDetails,
  EventPatch,
  Kind,
  NewEvent,
  Recurrence,
} from "../data/rows";
import { utcDay } from "./moveEvent";

// The event sheet's form model (CAL-012, Contract Block 1). Pure, apart from
// the two localStorage helpers at the end. Form dates are `yyyy-MM-dd` and
// times `HH:mm`, wall time in the value's zones (the device's clock when it
// has none). An all-day event is stored by its dates, `endDate` inclusive,
// at the UTC midnights `[D 00:00Z, D+n 00:00Z)` (CAL-121 Block 0).

export type EventFormValue = {
  title: string;
  kindId: string | null;
  allDay: boolean;
  /** yyyy-MM-dd */
  startDate: string;
  /** HH:mm; ignored while allDay */
  startTime: string;
  /** yyyy-MM-dd; inclusive while allDay */
  endDate: string;
  endTime: string;
  location: string;
  notes: string;
  /** CAL-024: "none" = Does not repeat. */
  repeat: RepeatFreq;
  /** Meaningful only while repeat !== "none". */
  repeatEnds: "never" | "on";
  /** yyyy-MM-dd; meaningful only while repeatEnds === "on". */
  repeatUntil: string;
  /** CAL-121. IANA id: the clock `startDate`/`startTime` are wall time on.
   *  `null` or absent: the device's clock, exactly as before CAL-121. */
  startTz?: string | null;
  /** The same for `endDate`/`endTime`. */
  endTz?: string | null;
  /** CAL-139. A flight's departure place (`details.from`). Absent reads as "". */
  from?: string;
};

export type RepeatFreq = "none" | "daily" | "weekly" | "monthly" | "yearly";

export type FormErrors = { title?: string; end?: string; repeatUntil?: string };

export const TITLE_ERROR = "Give the event a title.";
export const END_ERROR = "End must be after start.";
export const REPEAT_UNTIL_ERROR = "The series must end after it starts.";
export const TITLE_MAX = 120;
export const LAST_KIND_KEY = "cc.lastKind";

const DATE = "yyyy-MM-dd";
const TIME = "HH:mm";

/** The last kind used on this device; null when absent or storage throws. */
export function readLastKind(): string | null {
  try {
    return localStorage.getItem(LAST_KIND_KEY);
  } catch {
    return null;
  }
}

/** Remembers the kind; a storage that throws is swallowed (onboarding.ts). */
export function storeLastKind(id: string): void {
  try {
    localStorage.setItem(LAST_KIND_KEY, id);
  } catch {
    // Not remembered; the next sheet defaults to the first live kind.
  }
}

/** `last` when it names a live kind, else the first live kind, else null. */
export function defaultKindId(
  live: Kind[],
  last: string | null,
): string | null {
  if (last !== null && live.some((k) => k.id === last)) return last;
  return live[0]?.id ?? null;
}

/** Local midnight of a `yyyy-MM-dd`, or at `HH:mm` when given. Invalid input → an invalid Date. */
function local(date: string, time = "00:00"): Date {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (d === null || t === null) return new Date(Number.NaN);
  return new Date(
    Number(d[1]),
    Number(d[2]) - 1,
    Number(d[3]),
    Number(t[1]),
    Number(t[2]),
  );
}

const valid = (d: Date) => !Number.isNaN(d.getTime());

/** The runtime's zone when `isZone` accepts it, else null; read per call
 *  (the rule of `deviceZone()` in src/sync/cacheUpgrade.ts). */
export function deviceZone(): string | null {
  const zone: unknown = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isZone(zone) ? zone : null;
}

/** A usable zone, or null: absent, null and an unknown id all give null. */
const zoneOrNull = (zone: string | null | undefined): string | null =>
  isZone(zone) ? zone : null;

/** UTC midnight of a `yyyy-MM-dd` (+ `days`): an all-day event's stored
 *  instant (CAL-121 Block 0). Anything but exactly `yyyy-MM-dd` → an invalid
 *  Date; the arithmetic is `utcDay`'s. */
function utcMidnight(date: string, days = 0): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return new Date(Number.NaN);
  return new Date(utcDay(date, days));
}

/** `yyyy-MM-dd` `HH:mm` as wall time in `zone`, or on the device's clock when
 *  the zone is not usable. Invalid input → an invalid Date, never a throw. */
function wallAt(date: string, time: string, zone: string | null | undefined) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (d === null || t === null || !isZone(zone)) return local(date, time);
  return wallToInstant(
    {
      year: Number(d[1]),
      month: Number(d[2]),
      day: Number(d[3]),
      hour: Number(t[1]),
      minute: Number(t[2]),
      second: 0,
      ms: 0,
    },
    zone,
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The date and time `instant` reads in `zone`, or on the device's clock. */
export function shownAt(instant: Date, zone: string | null): [string, string] {
  if (zone === null) return [format(instant, DATE), format(instant, TIME)];
  const w = instantToWall(instant, zone);
  return [
    `${String(w.year).padStart(4, "0")}-${pad(w.month)}-${pad(w.day)}`,
    `${pad(w.hour)}:${pad(w.minute)}`,
  ];
}

/** The device's local midnights of an all-day value's dates: v1's stored
 *  instants, still what an occurrence and an undated row are compared by. */
function localDays(value: EventFormValue): { startsAt: Date; endsAt: Date } {
  return {
    startsAt: local(value.startDate),
    endsAt: startOfDay(addDays(local(value.endDate), 1)),
  };
}

type RepeatPart = Pick<EventFormValue, "repeat" | "repeatEnds" | "repeatUntil">;

const NO_REPEAT: RepeatPart = {
  repeat: "none",
  repeatEnds: "never",
  repeatUntil: "",
};

/** A new event's value: all-day → the two dates equal, times "09:00"/"10:00"; timed → start and end as given. */
export function newEventValue(
  start: Date,
  end: Date,
  allDay: boolean,
  kindId: string | null,
): EventFormValue {
  const zone = deviceZone();
  const base = {
    title: "",
    kindId,
    allDay,
    location: "",
    notes: "",
    ...NO_REPEAT,
    startTz: zone,
    endTz: zone,
    from: "",
  };
  if (allDay) {
    const day = format(start, DATE);
    return {
      ...base,
      startDate: day,
      startTime: "09:00",
      endDate: day,
      endTime: "10:00",
    };
  }
  return {
    ...base,
    startDate: format(start, DATE),
    startTime: format(start, TIME),
    endDate: format(end, DATE),
    endTime: format(end, TIME),
  };
}

/** An existing event's value; an all-day event's endDate is the inclusive
 *  last day. CAL-121 Block 3: a timed event is shown in its own zones, a
 *  dated all-day event by its dates (its instants are not read). */
export function valueFromEvent(event: Event): EventFormValue {
  const startTz = zoneOrNull(event.startTz);
  const endTz = zoneOrNull(event.endTz);
  let start: [string, string];
  let end: [string, string];
  if (isDated(event)) {
    start = [event.startDate, "00:00"];
    end = [event.endDate, "00:00"];
  } else if (event.allDay) {
    start = shownAt(event.startsAt, null);
    end = [format(addDays(event.endsAt, -1), DATE), format(event.endsAt, TIME)];
  } else {
    start = shownAt(event.startsAt, startTz);
    end = shownAt(event.endsAt, endTz);
  }
  return {
    title: event.title,
    kindId: event.kindId,
    allDay: event.allDay,
    startDate: start[0],
    startTime: start[1],
    endDate: end[0],
    endTime: end[1],
    location: event.location ?? "",
    notes: event.notes ?? "",
    ...repeatOf(event.recurrence),
    startTz,
    endTz,
    from: fromOf(event.details),
  };
}

/** CAL-139 Block 1. The stored From: `details.from` when it is a string, else "". */
export function fromOf(details: EventDetails | null | undefined): string {
  const from = details?.from;
  return typeof from === "string" ? from : "";
}

/** CAL-139 Block 1. True when the kind's booking type adds the From field;
 *  decided by the template, never the kind's name. `undefined` is false. */
export function hasFromField(
  kind: Pick<Kind, "template"> | undefined,
): boolean {
  return eventFieldsFor(kind?.template).includes("from");
}

/** CAL-139 Block 4. Notes after "Add to notes": "From: <from>" after one
 *  blank line, unless the notes' last line is already that line. */
export function addFromToNotes(notes: string, from: string): string {
  const line = `From: ${from.trim()}`;
  const base = notes.trimEnd();
  if (base === "") return line;
  if (base.split("\n").at(-1) === line) return notes;
  return `${base}\n\n${line}`;
}

function repeatOf(recurrence: Recurrence | null): RepeatPart {
  if (recurrence === null) return { ...NO_REPEAT };
  return {
    repeat: recurrence.freq,
    repeatEnds: recurrence.until === null ? "never" : "on",
    repeatUntil: recurrence.until ?? "",
  };
}

/** The helper under the Repeat select (AC-1); null while it does not repeat. The weekday is the start date's, device zone. */
export function repeatHelper(value: EventFormValue): string | null {
  const start = local(value.startDate);
  switch (value.repeat) {
    case "none":
      return null;
    case "daily":
      return "Every day";
    case "weekly":
      return `Every ${format(start, "EEEE")}`;
    case "monthly":
      // Interim (CAL-130 Block 4); CAL-132 replaces this helper.
      return "Every month";
    case "yearly":
      return `Every year on ${format(start, "d MMMM")}`;
  }
}

/**
 * Start moved: when the old end was after the old start, the end moves by the
 * same delta (duration kept); otherwise only the start changes. All-day works
 * on the dates alone, where equal dates count as "after" (one day).
 */
export function moveStart(
  value: EventFormValue,
  startDate: string,
  startTime: string,
): EventFormValue {
  const moved = { ...value, startDate, startTime };
  if (value.allDay) {
    const oldStart = local(value.startDate);
    const oldEnd = local(value.endDate);
    const newStart = local(startDate);
    if (!valid(oldStart) || !valid(oldEnd) || !valid(newStart)) return moved;
    if (oldEnd.getTime() < oldStart.getTime()) return moved;
    const days = differenceInCalendarDays(newStart, oldStart);
    return { ...moved, endDate: format(addDays(oldEnd, days), DATE) };
  }
  // CAL-123 Block 1: instants in the value's own zones, as toInstants reads
  // them; the end is written back as wall time in the end zone.
  const oldStart = wallAt(value.startDate, value.startTime, value.startTz);
  const oldEnd = wallAt(value.endDate, value.endTime, value.endTz);
  const newStart = wallAt(startDate, startTime, value.startTz);
  if (!valid(oldStart) || !valid(oldEnd) || !valid(newStart)) return moved;
  if (oldEnd.getTime() <= oldStart.getTime()) return moved;
  const newEnd = new Date(
    newStart.getTime() + (oldEnd.getTime() - oldStart.getTime()),
  );
  const [endDate, endTime] = shownAt(newEnd, zoneOrNull(value.endTz));
  return { ...moved, endDate, endTime };
}

/** CAL-123 Block 1: `startTz` becomes `zone`; with `same`, `endTz` too. No
 *  date, time or other field changes (the wall time is kept). */
export function setStartZone(
  value: EventFormValue,
  zone: string,
  same: boolean,
): EventFormValue {
  return same
    ? { ...value, startTz: zone, endTz: zone }
    : { ...value, startTz: zone };
}

/** CAL-123 Block 1: `endTz` becomes `zone`. Nothing else changes. */
export function setEndZone(
  value: EventFormValue,
  zone: string,
): EventFormValue {
  return { ...value, endTz: zone };
}

/** All-day toggled: times are kept in the value (hidden by the form), dates untouched. */
export function setAllDay(
  value: EventFormValue,
  allDay: boolean,
): EventFormValue {
  return { ...value, allDay };
}

export function validate(value: EventFormValue): FormErrors {
  const errors: FormErrors = {};
  if (value.title.trim() === "") errors.title = TITLE_ERROR;
  // All-day instants are startDate 00:00 and endDate + 1 day, so this is endDate >= startDate; a cleared date is NaN and refused.
  const { startsAt, endsAt } = toInstants(value);
  if (!(endsAt.getTime() > startsAt.getTime())) errors.end = END_ERROR;
  // Ends on the start date itself is a series of one, and valid.
  if (
    value.repeat !== "none" &&
    value.repeatEnds === "on" &&
    (value.repeatUntil === "" || value.repeatUntil < value.startDate)
  )
    errors.repeatUntil = REPEAT_UNTIL_ERROR;
  return errors;
}

/** The stored instants (CAL-121 Block 4): all-day → the UTC midnights of
 *  startDate and of the day after endDate, the device's zone not read;
 *  timed → each side's wall time in its zone, the device's clock when none. */
export function toInstants(value: EventFormValue): {
  startsAt: Date;
  endsAt: Date;
} {
  if (value.allDay) {
    const startsAt = utcMidnight(value.startDate); // CAL-121 utc midnight
    const endsAt = utcMidnight(value.endDate, 1); // CAL-121 utc midnight
    return { startsAt, endsAt };
  }
  return {
    startsAt: wallAt(value.startDate, value.startTime, value.startTz),
    endsAt: wallAt(value.endDate, value.endTime, value.endTz),
  };
}

const blankToNull = (text: string) => (text.trim() === "" ? null : text);

/** The stored recurrence (CAL-024 Block 1). The zone is the value's start
 *  zone when it has one (CAL-121), else read at call time: the device's. */
function recurrenceOf(value: EventFormValue): Recurrence | null {
  if (value.repeat === "none") return null;
  return {
    freq: value.repeat,
    until: value.repeatEnds === "on" ? value.repeatUntil : null,
    tz:
      typeof value.startTz === "string"
        ? value.startTz
        : Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

/** Field by field; both null is equal. */
function sameRecurrence(a: Recurrence | null, b: Recurrence | null): boolean {
  if (a === null || b === null) return a === b;
  return a.freq === b.freq && a.until === b.until && a.tz === b.tz;
}

/** Requires a validated value and a kindId; blank location/notes → null; origin "manual", recurrence from Repeat, captureJobId null. */
export function toNewEvent(value: EventFormValue, kindId: string): NewEvent {
  const { startsAt, endsAt } = toInstants(value);
  const made: NewEvent = {
    title: value.title,
    kindId,
    startsAt,
    endsAt,
    allDay: value.allDay,
    location: blankToNull(value.location),
    notes: blankToNull(value.notes),
    origin: "manual",
    recurrence: recurrenceOf(value),
    captureJobId: null,
  };
  // CAL-121 Block 4: a null zone is ABSENT, so the server's trigger fills it.
  if (typeof value.startTz === "string") made.startTz = value.startTz;
  if (typeof value.endTz === "string") made.endTz = value.endTz;
  if (value.allDay) {
    made.startDate = value.startDate;
    made.endDate = value.endDate;
  }
  // CAL-139 Block 1: a blank From adds no `details` key at all.
  const from = fromValue(value);
  if (from !== "") made.details = { from };
  return made;
}

/** CAL-139 Block 1: the value's From as it would be stored, "" when blank. */
function fromValue(value: EventFormValue): string {
  const from = value.from ?? "";
  return from.trim() === "" ? "" : from;
}

/** CAL-139 Block 1: the whole `details` to store, or undefined when the From
 *  would not change. Every other key of the original is kept; a cleared From
 *  removes the key (never `null`: on an override that means "as the series"). */
function detailsPatch(
  original: Event,
  value: EventFormValue,
): EventDetails | undefined {
  const next = fromValue(value);
  if (next === fromOf(original.details)) return undefined; // CAL-139 AC-7
  const { from: _stored, ...rest } = original.details ?? {};
  return next === "" ? rest : { ...rest, from: next };
}

/** Both of the original's dates kept by the value (CAL-121 Block 5, A.1). */
const sameDates = (original: Event, value: EventFormValue) =>
  original.startDate === value.startDate && original.endDate === value.endDate;

/** CAL-123 Block 1: `startTz` (and `endTz`) when the value's is a string the
 *  original does not have; a null or absent value zone never makes a key. */
function zoneKeys(original: Event, value: EventFormValue): EventPatch {
  const keys: EventPatch = {};
  if (typeof value.startTz === "string" && value.startTz !== original.startTz)
    keys.startTz = value.startTz;
  if (typeof value.endTz === "string" && value.endTz !== original.endTz)
    keys.endTz = value.endTz;
  return keys;
}

/** Only the fields whose stored value would differ from `original`; {} when
 *  nothing changed. CAL-121 Block 5: a dated all-day row is compared by its
 *  dates and written by them; an occurrence never names a date. */
export function patchOf(original: Event, value: EventFormValue): EventPatch {
  const patch: EventPatch = {};
  const location = blankToNull(value.location);
  const notes = blankToNull(value.notes);
  if (value.title !== original.title) patch.title = value.title;
  if (value.kindId !== null && value.kindId !== original.kindId)
    patch.kindId = value.kindId;
  const occurrence = original.occurrenceDate !== undefined;
  const dated = isDated(original);
  if (value.allDay && !occurrence && (dated || !original.allDay)) {
    // A.1 and A.2: written by the dates, all four keys or none.
    const kept = dated && sameDates(original, value); // CAL-121 A.1
    if (!kept) {
      Object.assign(patch, toInstants(value));
      patch.startDate = value.startDate;
      patch.endDate = value.endDate;
    }
  } else if (!value.allDay && !occurrence && original.allDay) {
    // A.4: an all-day row made timed; dates belong to all-day rows.
    Object.assign(patch, toInstants(value));
    if (dated) {
      patch.startDate = null;
      patch.endDate = null;
    }
  } else {
    // A.3, A.5 and B: each instant named when it differs, by getTime; an
    // all-day value on the device's midnights, as v1 stored it.
    const { startsAt, endsAt } = value.allDay
      ? localDays(value)
      : toInstants(value);
    if (startsAt.getTime() !== original.startsAt.getTime())
      patch.startsAt = startsAt;
    if (endsAt.getTime() !== original.endsAt.getTime()) patch.endsAt = endsAt;
  }
  if (value.allDay !== original.allDay) patch.allDay = value.allDay;
  // CAL-123 Block 1: a changed zone is saved, whatever allDay says; never for
  // an occurrence (Block 6 locks the control; this is the second lock).
  if (!occurrence) Object.assign(patch, zoneKeys(original, value)); // CAL-123 zone keys
  if (location !== original.location) patch.location = location;
  if (notes !== original.notes) patch.notes = notes;
  const recurrence = recurrenceOf(value);
  if (!sameRecurrence(recurrence, original.recurrence))
    patch.recurrence = recurrence;
  // CAL-139: From may change on one occurrence too (AC-6).
  const details = detailsPatch(original, value);
  if (details !== undefined) patch.details = details;
  return patch;
}
