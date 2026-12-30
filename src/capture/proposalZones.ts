import type { Zones } from "../../shared/captureSchema";
import { isZone } from "../../shared/zone";
import { LOW_CONFIDENCE } from "./confirmSummary";

// CAL-158 Contract, Block 1 (time-zones.md "On the review (confirm) screen").
// Pure: the zones the review's form opens with, and which of them the owner
// should check. `zones.missing` is not read: a side with a usable zone is
// found, whatever that list says (PO decision 3).

export type ZoneMark = "low" | "assumed";

export type ReviewZones = {
  /** The zones the form opens with. */
  startTz: string | null;
  endTz: string | null;
  /** The side's zone came from the reply (its own, or the other side's). */
  startFromReply: boolean;
  endFromReply: boolean;
  startMark: ZoneMark | null;
  endMark: ZoneMark | null;
  /** A timed proposal for which the reply gave at least one usable zone. */
  found: boolean;
};

/** A zone the reply gave for one side, usable in this browser. */
type Captured = { zone: string; low: boolean };

/** Every part starts with a capital and the id has a lower-case letter. The
 *  database compares ids exactly, so one that fails this is likely refused. */
const isWrittenProperly = (id: string) =>
  id !== id.toUpperCase() && id.split("/").every((part) => /^[A-Z]/.test(part));

/** Null when the reply has no zone for the side, or one this browser does not
 *  know. The runtime's name is taken when it corrects only letter case, or
 *  when the id is not written properly (asia/kolkata to Asia/Calcutta); its
 *  other renames (Asia/Kolkata to Asia/Calcutta) are not. */
function captured(
  zone: string | null | undefined,
  confidence: number | undefined,
): Captured | null {
  if (!isZone(zone)) return null;
  const { timeZone } = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
  }).resolvedOptions();
  const sameWord = timeZone.toLowerCase() === zone.toLowerCase();
  return {
    zone: sameWord || !isWrittenProperly(zone) ? timeZone : zone,
    low: confidence !== undefined && confidence < LOW_CONFIDENCE,
  };
}

export function reviewZones(input: {
  zones: Zones | undefined;
  allDay: boolean;
  /** `hasFromField` of the live kind the PROPOSAL names. */
  flight: boolean;
  device: string | null;
}): ReviewZones {
  const { zones, allDay, flight, device } = input;
  // An all-day event is the device's, as a typed one is (PO decision 1).
  if (allDay)
    return {
      startTz: device,
      endTz: device,
      startFromReply: false,
      endFromReply: false,
      startMark: null,
      endMark: null,
      found: false,
    };

  const ownStart = captured(zones?.startTz, zones?.confidence.startTz);
  const ownEnd = captured(zones?.endTz, zones?.confidence.endTz);
  // One zone is both ends', except on a flight, which has two places.
  const start = ownStart ?? (flight ? null : ownEnd);
  const end = ownEnd ?? (flight ? null : ownStart);

  // The same zone twice is one thing to check: low on either side is both's.
  const sharedLow =
    start !== null &&
    end !== null &&
    start.zone === end.zone &&
    (start.low || end.low);
  const deviceMark = flight && device !== null ? "assumed" : null;
  const markOf = (side: Captured | null): ZoneMark | null => {
    if (side === null) return deviceMark;
    return side.low || sharedLow ? "low" : null;
  };
  const zoneOf = (side: Captured | null) => side?.zone ?? device;

  return {
    startTz: zoneOf(start),
    endTz: zoneOf(end),
    startFromReply: start !== null,
    endFromReply: end !== null,
    startMark: markOf(start),
    endMark: markOf(end),
    found: start !== null || end !== null,
  };
}

/** The name for the summary's "Check ..." list, or null when no side is marked. */
export function zoneCheckName(
  review: ReviewZones,
  flight: boolean,
): string | null {
  const { startMark, endMark } = review;
  if (startMark === null && endMark === null) return null;
  if (!flight || (startMark !== null && endMark !== null))
    return "the time zone";
  return startMark === null
    ? "the arrival time zone"
    : "the departure time zone";
}
