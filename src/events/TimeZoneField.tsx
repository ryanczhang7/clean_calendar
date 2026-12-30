// The Time zone group of the event form (CAL-123 Contract, Block 4;
// time-zones.md "The Time zone group in the event form", "Locked"). A
// disclosure button and, while expanded, a region with the start zone, the
// "Same time zone" checkbox and, while that is off, the end zone. The device
// zone is read on every render, never cached.
import {
  type ChangeEvent,
  type ComponentProps,
  type JSX,
  useId,
  useState,
} from "react";
import { ASSUMED_ZONE_HELPER, LOW_HELPER } from "../capture/confirmSummary";
import type { ReviewZones, ZoneMark } from "../capture/proposalZones";
import {
  deviceZone,
  type EventFormValue,
  setEndZone,
  setStartZone,
  toInstants,
} from "../domain/eventForm";
import { zoneShortLabel } from "../domain/zoneText";
import formStyles from "./EventForm.module.css";
import { joinIds } from "./PlaceFields";
import styles from "./TimeZoneField.module.css";
import { ZoneCombobox } from "./ZoneCombobox";

const LOCKED_TEXT = "A repeating event keeps its time zone.";
const SAME_LABEL = "Same time zone for start and end";

/** `at` when it is a valid instant, else the current time (a cleared date). */
const orNow = (at: Date) => (Number.isNaN(at.getTime()) ? new Date() : at);

/** A side's zone: its own when it has one, else the device's. */
const sideZone = (zone: string | null | undefined, device: string | null) =>
  typeof zone === "string" ? zone : device;

/** One side's combobox and, on the review screen, its mark (CAL-158 Block 5):
 *  a warning, never an error. `mark` is undefined where nothing is reviewed,
 *  and the combobox then stands alone. */
function ZoneSide(
  props: ComponentProps<typeof ZoneCombobox> & {
    mark: ZoneMark | null | undefined;
  },
): JSX.Element {
  const { mark, describedBy, ...field } = props;
  const helperId = useId();
  if (mark === undefined)
    return <ZoneCombobox {...field} describedBy={describedBy} />;
  const marked = mark !== null;
  return (
    <div className={styles.side} data-state={mark ?? undefined}>
      <ZoneCombobox
        {...field}
        marked={marked}
        describedBy={joinIds(marked ? helperId : undefined, describedBy)}
      />
      {marked ? (
        <p id={helperId} className={formStyles.helper}>
          {mark === "low" ? LOW_HELPER : ASSUMED_ZONE_HELPER}
        </p>
      ) : null}
    </div>
  );
}

export function TimeZoneField(props: {
  value: EventFormValue;
  onChange: (value: EventFormValue) => void;
  /** Block 6: an occurrence of a series; the zones are shown, not changed. */
  locked?: boolean;
  /** CAL-158 Block 5: what capture found, on the review screen only. */
  review?: Pick<ReviewZones, "startMark" | "endMark" | "found">;
}): JSX.Element | null {
  const { value, onChange, locked, review } = props;
  const device = deviceZone();
  const startZone = sideZone(value.startTz, device);
  const endZone = sideZone(value.endTz, device);
  // A zone that matters stays visible: expanded on mount, collapse refused.
  const mustShow =
    startZone !== device || endZone !== device || startZone !== endZone;
  // A review also opens the group for a zone that was found or is marked, but
  // the owner may close that; and two marks that differ need both fields.
  const startMark = review?.startMark ?? null;
  const endMark = review?.endMark ?? null;
  const opensForReview =
    review?.found === true || startMark !== null || endMark !== null;
  const [expanded, setExpanded] = useState(mustShow || opensForReview);
  const [same, setSame] = useState(
    startZone === endZone && startMark === endMark,
  );
  const base = useId();
  const regionId = `${base}region`;
  const sentenceId = `${base}locked`;

  if (value.allDay || startZone === null || endZone === null) return null;

  const shown = expanded || mustShow;
  const { startsAt, endsAt } = toInstants(value);
  const startAt = orNow(startsAt);
  const describedBy = locked ? sentenceId : undefined;

  /** "Using your time zone" is said only while it is true. */
  const markOf = (mark: ZoneMark | null, zone: string) =>
    review === undefined
      ? undefined
      : mark === "assumed" && zone !== device
        ? null
        : mark;

  function onSame(e: ChangeEvent<HTMLInputElement>) {
    if (locked || startZone === null) return;
    const next = e.currentTarget.checked;
    setSame(next);
    if (next && startZone !== endZone) onChange(setEndZone(value, startZone));
  }

  return (
    <div className={styles.row}>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={shown}
        aria-controls={shown ? regionId : undefined}
        aria-disabled={mustShow ? true : undefined}
        onClick={() => {
          if (!mustShow) setExpanded(!shown);
        }}
      >
        {shown
          ? "Time zone"
          : `Time zone: ${zoneShortLabel(startZone, startAt)}`}
        {mustShow ? null : (
          <svg
            aria-hidden="true"
            className={styles.chevron}
            data-open={shown ? "true" : undefined}
            width="16"
            height="16"
            viewBox="0 0 16 16"
            focusable="false"
          >
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </button>
      {shown ? (
        // A fieldset is the element whose implicit role is group.
        <fieldset
          id={regionId}
          aria-label="Time zone"
          className={styles.region}
        >
          <ZoneSide
            mark={markOf(startMark, startZone)}
            label="Start time zone"
            value={startZone}
            at={startAt}
            device={device}
            locked={locked}
            describedBy={describedBy}
            onChange={(zone) => onChange(setStartZone(value, zone, same))}
          />
          <label className={styles.same}>
            <input
              type="checkbox"
              className={styles.box}
              checked={same}
              aria-disabled={locked ? true : undefined}
              aria-describedby={describedBy}
              onChange={onSame}
            />
            {SAME_LABEL}
          </label>
          {same ? null : (
            <ZoneSide
              mark={markOf(endMark, endZone)}
              label="End time zone"
              value={endZone}
              at={orNow(endsAt)}
              device={device}
              locked={locked}
              describedBy={describedBy}
              onChange={(zone) => onChange(setEndZone(value, zone))}
            />
          )}
          {locked ? (
            <p id={sentenceId} className={styles.sentence}>
              {LOCKED_TEXT}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  );
}
