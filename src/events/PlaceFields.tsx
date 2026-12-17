import {
  type JSX,
  type ReactNode,
  type Ref,
  useId,
  useRef,
  useState,
} from "react";
import { LOW_HELPER, MISSING_HELPER } from "../capture/confirmSummary";
import { addFromToNotes } from "../domain/eventForm";
import { shortPlace } from "../domain/route";
import styles from "./EventForm.module.css";

// CAL-139 Contract, Blocks 3 and 4 (kind-templates.md "Flight places: From
// and To", "Changing an event's kind"; voice.md "Booking type and flight
// places"). Where Location was: one Location field, or for a flight kind From
// then To, To being the stored `location`. Rendered as a fragment, so each
// field wrapper is a row of the form root like every other field (Block 3,
// amended in RED). Controlled; the only state owned here is whether "Add to
// notes" has been pressed, and it lives in the Location field, so it is gone
// when a flight kind replaces that field and fresh when it comes back.

type Marked = "low" | "missing";
type PlacePatch = { location?: string; from?: string; notes?: string };

/** A 16px triangle-bang; aria-hidden, because the helper carries the meaning.
 *  CAL-021's, moved here from EventForm.tsx so both files can draw it. */
export function WarningGlyph(): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      data-glyph="warning"
      className={styles.glyph}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      focusable="false"
    >
      <path d="M8 1.5 15 14.5H1Z" fill="currentColor" />
      <path
        d="M8 6v4M8 11.75v.5"
        stroke="var(--color-surface)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The ids, space-joined; undefined when there are none. Moved with the glyph. */
export function joinIds(...list: (string | undefined)[]): string | undefined {
  const present = list.filter((id) => id !== undefined);
  return present.length === 0 ? undefined : present.join(" ");
}

/** One text field: a visible label, the input, and CAL-021's mark when
 *  `state` is set. `children` follow the helper, inside the same wrapper. */
function PlaceField(props: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  state?: Marked;
  describedBy?: string;
  inputRef?: Ref<HTMLInputElement>;
  children?: ReactNode;
}): JSX.Element {
  const id = useId();
  const helperId = props.state === undefined ? undefined : `${id}-state`;
  return (
    <div className={styles.field} data-state={props.state}>
      <label htmlFor={id} className={styles.label}>
        {props.label}
        {props.state === undefined ? null : <WarningGlyph />}
      </label>
      <input
        ref={props.inputRef}
        id={id}
        type="text"
        className={styles.input}
        placeholder={props.placeholder}
        value={props.value}
        aria-describedby={joinIds(helperId, props.describedBy)}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.state === undefined ? null : (
        <p id={helperId} className={styles.helper}>
          {props.state === "low" ? LOW_HELPER : MISSING_HELPER}
        </p>
      )}
      {props.children}
    </div>
  );
}

/** Location, with Block 4's notice while a From is kept but not shown. */
function LocationField(props: {
  location: string;
  from: string;
  notes: string;
  onChange: (patch: PlacePatch) => void;
  state?: Marked;
}): JSX.Element {
  const { location, from, notes, onChange, state } = props;
  const noticeId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState(false);
  // AC-5: no notice without a From.
  const notice = from.trim() !== "";

  const addToNotes = () => {
    const next = addFromToNotes(notes, from);
    if (next !== notes) onChange({ notes: next });
    setAdded(true);
    input.current?.focus();
  };

  return (
    <PlaceField
      label="Location"
      value={location}
      onChange={(text) => onChange({ location: text })}
      state={state}
      describedBy={notice ? noticeId : undefined}
      inputRef={input}
    >
      {notice ? (
        <p id={noticeId} role="status" className={styles.helper}>
          {added
            ? "Added to notes."
            : `From (${shortPlace(from)}) is kept but not shown for this kind.`}
        </p>
      ) : null}
      {notice && !added ? (
        <button type="button" className={styles.ghost} onClick={addToNotes}>
          Add to notes
        </button>
      ) : null}
    </PlaceField>
  );
}

export function PlaceFields(props: {
  /** `hasFromField` of the selected kind. */
  flight: boolean;
  location: string;
  from: string;
  notes: string;
  /** Only the keys that change: `{ location }`, `{ from }`, or `{ notes }`
   *  (Add to notes). EventForm merges it into the value. */
  onChange: (patch: PlacePatch) => void;
  /** The confirm screen's mark for the one stored place (FormField
   *  "location"): on Location, or on To for a flight. Absent: no mark. */
  state?: Marked;
}): JSX.Element {
  const { flight, location, from, notes, onChange, state } = props;
  if (!flight)
    return (
      <LocationField
        location={location}
        from={from}
        notes={notes}
        onChange={onChange}
        state={state}
      />
    );
  return (
    <>
      <PlaceField
        label="From"
        value={from}
        placeholder="Airport or city"
        onChange={(text) => onChange({ from: text })}
      />
      <PlaceField
        label="To"
        value={location}
        placeholder="Airport or city"
        onChange={(text) => onChange({ location: text })}
        state={state}
      />
    </>
  );
}
