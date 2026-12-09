// The Time zone group of the event form (CAL-123 Contract, Block 4;
// time-zones.md "The Time zone group in the event form", "Locked"). A
// disclosure button and, while expanded, a region with the start zone, the
// "Same time zone" checkbox and, while that is off, the end zone. The device
// zone is read on every render, never cached.
import { type ChangeEvent, type JSX, useId, useState } from "react";
import {
  deviceZone,
  type EventFormValue,
  setEndZone,
  setStartZone,
  toInstants,
} from "../domain/eventForm";
import { zoneShortLabel } from "../domain/zoneText";
import styles from "./TimeZoneField.module.css";
import { ZoneCombobox } from "./ZoneCombobox";

const LOCKED_TEXT = "A repeating event keeps its time zone.";
const SAME_LABEL = "Same time zone for start and end";

/** `at` when it is a valid instant, else the current time (a cleared date). */
const orNow = (at: Date) => (Number.isNaN(at.getTime()) ? new Date() : at);

/** A side's zone: its own when it has one, else the device's. */
const sideZone = (zone: string | null | undefined, device: string | null) =>
  typeof zone === "string" ? zone : device;

export function TimeZoneField(props: {
  value: EventFormValue;
  onChange: (value: EventFormValue) => void;
  /** Block 6: an occurrence of a series; the zones are shown, not changed. */
  locked?: boolean;
}): JSX.Element | null {
  const { value, onChange, locked } = props;
  const device = deviceZone();
  const startZone = sideZone(value.startTz, device);
  const endZone = sideZone(value.endTz, device);
  // A zone that matters stays visible: expanded on mount, collapse refused.
  const mustShow =
    startZone !== device || endZone !== device || startZone !== endZone;
  const [expanded, setExpanded] = useState(mustShow);
  const [same, setSame] = useState(startZone === endZone);
  const base = useId();
  const regionId = `${base}region`;
  const sentenceId = `${base}locked`;

  if (value.allDay || startZone === null || endZone === null) return null;

  const shown = expanded || mustShow;
  const { startsAt, endsAt } = toInstants(value);
  const startAt = orNow(startsAt);
  const describedBy = locked ? sentenceId : undefined;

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
          <ZoneCombobox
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
            <ZoneCombobox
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
