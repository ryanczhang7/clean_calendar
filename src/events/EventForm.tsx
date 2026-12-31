import { type JSX, type ReactNode, useId } from "react";
import {
  type FieldState,
  type FormField,
  LOW_HELPER,
  MISSING_HELPER,
} from "../capture/confirmSummary";
import type { ReviewZones } from "../capture/proposalZones";
import type { Kind } from "../data/rows";
import {
  type EventFormValue,
  type FormErrors,
  deviceZone,
  hasFromField,
  moveStart,
  setAllDay,
  TITLE_MAX,
} from "../domain/eventForm";
import type { ReminderChoice } from "../domain/reminder";
import { rowHelpers } from "../domain/zoneText";
import styles from "./EventForm.module.css";
import { KindPicker } from "./KindPicker";
import { joinIds, PlaceFields, WarningGlyph } from "./PlaceFields";
import { ReminderField } from "./ReminderField";
import { RepeatField } from "./RepeatField";
import { TimeZoneField } from "./TimeZoneField";

// CAL-012 Contract, Block 4 (components.md "Event sheet", fields in order).
// Controlled, with no <form> of its own: the sheet owns submit, and the
// capture confirm screen (CAL-020) renders the same fields. A change to the
// start goes through moveStart, so the end keeps the duration (AC-3); the
// time inputs are not rendered while All day is on.
//
// CAL-021 Contract, Block 2 (components.md "Confirm screen"): a field whose
// state is "low" or "missing" carries data-state on its wrapper, a warning
// glyph in its label and a helper every input of the field is described by.
// A state is a warning, never an error: it does not set aria-invalid. With
// no `fieldStates` (the sheet) the markup is what it always was.

type Marked = Exclude<FieldState, "confident">;

export function EventForm(props: {
  value: EventFormValue;
  onChange: (value: EventFormValue) => void;
  errors: FormErrors;
  kinds: Kind[];
  kindRemoved: boolean;
  /** The id the Title input carries, so the sheet can focus it. */
  titleId: string;
  /** The confirm screen's per-field state (CAL-021); absent, every field is confident. */
  fieldStates?: Partial<Record<FormField, FieldState>>;
  /**
   * CAL-057 Block 3: the sheet's Reminder field (field 8); absent, no field.
   * `allDay` is the All day "At time" converts with (Block 4: an occurrence's
   * is its series'); absent, the form's own.
   */
  reminder?: {
    choice: ReminderChoice;
    allDay?: boolean;
    onChange: (c: ReminderChoice) => void;
  };
  /** CAL-123 Block 6: an occurrence of a series; its zones are locked. */
  zonesLocked?: boolean;
  /** CAL-158 Block 5: the review screen's zones; absent, nothing is marked. */
  zoneReview?: ReviewZones;
  /** CAL-143 Block 4: the review screen's details; absent, nothing is there. */
  beforeNotes?: ReactNode;
}): JSX.Element {
  const {
    value,
    onChange,
    errors,
    kinds,
    kindRemoved,
    titleId,
    fieldStates,
    reminder,
    zonesLocked,
    zoneReview,
    beforeNotes,
  } = props;
  const ids = useId();
  const titleErrorId = `${ids}-title-error`;
  const endErrorId = `${ids}-end-error`;
  const notesId = `${ids}-notes`;
  const startRowId = `${ids}-start-row`;
  const endRowId = `${ids}-end-row`;
  // CAL-123 Block 5: the "your time" helpers, the device zone read per render.
  const rows = rowHelpers(value, deviceZone());

  const set = (patch: Partial<EventFormValue>) =>
    onChange({ ...value, ...patch });

  const stateOf = (field: FormField): Marked | undefined => {
    const state = fieldStates?.[field];
    return state === "low" || state === "missing" ? state : undefined;
  };
  const helperIdOf = (field: FormField) =>
    stateOf(field) === undefined ? undefined : `${ids}-${field}-state`;
  const glyph = (field: FormField) =>
    stateOf(field) === undefined ? null : <WarningGlyph />;
  const helper = (field: FormField) => {
    const state = stateOf(field);
    if (state === undefined) return null;
    return (
      <p id={helperIdOf(field)} className={styles.helper}>
        {state === "low" ? LOW_HELPER : MISSING_HELPER}
      </p>
    );
  };

  const titleDescribedBy = joinIds(
    helperIdOf("title"),
    errors.title === undefined ? undefined : titleErrorId,
  );
  const startDescribedBy = joinIds(
    helperIdOf("start"),
    rows.start === null ? undefined : startRowId,
  );
  const endInvalid = errors.end === undefined ? undefined : "true";
  const endDescribedBy = joinIds(
    helperIdOf("end"),
    rows.end === null ? undefined : endRowId,
    errors.end === undefined ? undefined : endErrorId,
  );

  return (
    <div className={styles.form}>
      <div className={styles.field} data-state={stateOf("title")}>
        <label htmlFor={titleId} className={styles.label}>
          Title
          {glyph("title")}
        </label>
        <input
          id={titleId}
          type="text"
          className={styles.input}
          maxLength={TITLE_MAX}
          value={value.title}
          aria-invalid={errors.title === undefined ? undefined : "true"}
          aria-describedby={titleDescribedBy}
          onChange={(e) => set({ title: e.target.value })}
        />
        {helper("title")}
        {errors.title === undefined ? null : (
          <p id={titleErrorId} className={styles.error}>
            {errors.title}
          </p>
        )}
      </div>

      <div className={styles.field} data-state={stateOf("kind")}>
        <span className={styles.label}>
          Kind
          {glyph("kind")}
        </span>
        <KindPicker
          kinds={kinds}
          value={value.kindId}
          removed={kindRemoved}
          onChange={(kindId) => set({ kindId })}
          describedBy={helperIdOf("kind")}
        />
        {helper("kind")}
      </div>

      <div className={styles.field}>
        <button
          type="button"
          role="switch"
          aria-checked={value.allDay}
          className={styles.switch}
          onClick={() => onChange(setAllDay(value, !value.allDay))}
        >
          <span className={styles.switchLabel}>All day</span>
          <span aria-hidden="true" className={styles.track}>
            <span className={styles.thumb} />
          </span>
        </button>
      </div>

      <fieldset className={styles.group} data-state={stateOf("start")}>
        <legend className={styles.label}>
          Starts
          {glyph("start")}
        </legend>
        <div className={styles.pair}>
          <input
            type="date"
            aria-label="Start date"
            className={styles.input}
            value={value.startDate}
            aria-describedby={startDescribedBy}
            onChange={(e) =>
              onChange(moveStart(value, e.target.value, value.startTime))
            }
          />
          {value.allDay ? null : (
            <input
              type="time"
              step={900}
              aria-label="Start time"
              className={styles.input}
              value={value.startTime}
              aria-describedby={startDescribedBy}
              onChange={(e) =>
                onChange(moveStart(value, value.startDate, e.target.value))
              }
            />
          )}
        </div>
        {helper("start")}
        {rows.start === null ? null : (
          <p id={startRowId} className={styles.helper}>
            {rows.start}
          </p>
        )}
      </fieldset>

      <fieldset className={styles.group} data-state={stateOf("end")}>
        <legend className={styles.label}>
          Ends
          {glyph("end")}
        </legend>
        <div className={styles.pair}>
          <input
            type="date"
            aria-label="End date"
            className={styles.input}
            value={value.endDate}
            aria-invalid={endInvalid}
            aria-describedby={endDescribedBy}
            onChange={(e) => set({ endDate: e.target.value })}
          />
          {value.allDay ? null : (
            <input
              type="time"
              step={900}
              aria-label="End time"
              className={styles.input}
              value={value.endTime}
              aria-invalid={endInvalid}
              aria-describedby={endDescribedBy}
              onChange={(e) => set({ endTime: e.target.value })}
            />
          )}
        </div>
        {helper("end")}
        {rows.end === null ? null : (
          <p id={endRowId} className={styles.helper}>
            {rows.end}
          </p>
        )}
        {errors.end === undefined ? null : (
          <p id={endErrorId} className={styles.error}>
            {errors.end}
          </p>
        )}
      </fieldset>

      {/* The group reads the marks once, as it opens. When the review screen
          learns late that the kind is a flight, new marks start it again. */}
      <TimeZoneField
        key={`${zoneReview?.startMark} ${zoneReview?.endMark}`}
        value={value}
        onChange={onChange}
        locked={zonesLocked}
        review={zoneReview}
      />

      <RepeatField
        value={value}
        onChange={onChange}
        error={errors.repeatUntil}
      />
      {reminder === undefined ? null : (
        <ReminderField
          choice={reminder.choice}
          allDay={reminder.allDay ?? value.allDay}
          onChange={reminder.onChange}
        />
      )}

      <PlaceFields
        flight={hasFromField(kinds.find((k) => k.id === value.kindId))}
        location={value.location}
        from={value.from ?? ""}
        notes={value.notes}
        onChange={set}
        state={stateOf("location")}
      />

      {beforeNotes}

      <div className={styles.field}>
        <label htmlFor={notesId} className={styles.label}>
          Notes
        </label>
        <textarea
          id={notesId}
          className={styles.textarea}
          rows={4}
          value={value.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />
      </div>
    </div>
  );
}
