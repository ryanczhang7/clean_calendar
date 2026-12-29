import type { Proposal } from "../../shared/captureSchema";
import type { EventFormValue } from "../domain/eventForm";

// What the owner saved, beside what was proposed (CAL-153 Contract, Block 4).
// A field the owner did not change is the proposal's own value, verbatim, or
// null when the review showed it blank although the proposal had a value; a
// changed one is written the way the capture function writes that field. So a
// correction is any key whose value differs from the proposal's.

/** One proposal's fields as the owner saved them: the proposal's six keys, no others. */
export type SavedFields = Proposal;

/** `capture_jobs.saved`: one entry per proposal of the capture, in the proposals' order. */
export type SavedRecord = (SavedFields | null)[];

/** A kind's name as capture compares it: trimmed, lower-case. */
export const normalKindName = (name: string): string =>
  name.trim().toLowerCase();

/** One side of the event as the form holds it. */
type Side = { date: string; time: string };

const startOf = (v: EventFormValue): Side => ({
  date: v.startDate,
  time: v.startTime,
});
const endOf = (v: EventFormValue): Side => ({
  date: v.endDate,
  time: v.endTime,
});

/** The time counts only while the event is timed: all day hides it. */
const sameSide = (a: Side, b: Side, allDay: boolean): boolean =>
  a.date === b.date && (allDay || a.time === b.time);

/** A side as the capture function writes one: a date, or a wall time with no zone. */
function written({ date, time }: Side, allDay: boolean): string | null {
  if (date === "") return null;
  return allDay ? date : `${date}T${time}:00`;
}

const isBlank = (text: string | null): boolean =>
  text === null || text.trim() === "";

/**
 * What an unchanged field records. A reply can list a field as missing and give
 * it a value all the same: the owner saw a blank, and the event has none.
 */
const unchanged = (shown: string, proposed: string | null): string | null =>
  isBlank(shown) && !isBlank(proposed) ? null : proposed;

export function savedFields(input: {
  /** The proposal this review was opened on, exactly as the function returned it. */
  proposal: Proposal;
  /** The form value the review first showed for it, before the owner touched anything. */
  shown: EventFormValue;
  /** The form value when Save was pressed, BEFORE an empty end is filled in. */
  saved: EventFormValue;
  /** The `name` of the live kind the event is saved with, as stored. */
  kindName: string;
}): SavedFields {
  const { proposal, shown, saved, kindName } = input;
  const { allDay } = saved;
  const side = (of: (v: EventFormValue) => Side, proposed: string | null) =>
    allDay === shown.allDay && sameSide(of(saved), of(shown), allDay)
      ? proposed
      : written(of(saved), allDay);
  const sameLocation = saved.location === shown.location;
  const typedLocation = saved.location.trim() === "" ? null : saved.location;
  const sameKind =
    proposal.kindName !== null &&
    normalKindName(proposal.kindName) === normalKindName(kindName);
  return {
    title: saved.title === shown.title ? proposal.title : saved.title,
    startsAt: side(startOf, proposal.startsAt),
    endsAt: side(endOf, unchanged(shown.endDate, proposal.endsAt)),
    allDay,
    location: sameLocation
      ? unchanged(shown.location, proposal.location)
      : typedLocation,
    kindName: sameKind ? proposal.kindName : kindName,
  };
}

/** Index `i` is the entry saved for proposal `i`, or null when it was not saved. */
export function savedRecord(
  count: number,
  saved: ReadonlyMap<number, SavedFields>,
): SavedRecord {
  return Array.from({ length: count }, (_, i) => saved.get(i) ?? null);
}
