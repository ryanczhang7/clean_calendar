import { type JSX, useEffect, useId, useRef, useState } from "react";
import { WarningGlyph } from "../events/PlaceFields";
import { LOW_HELPER } from "./confirmSummary";
import styles from "./DetailLines.module.css";
import { addDetail, detailChoices, type ReviewDetail } from "./reviewDetails";

// CAL-143 Contract, Block 5 (AC-1, AC-2, AC-5, AC-6, AC-8; kind-templates.md
// "On the review (confirm) screen"; accessibility.md "Detail line", "Add a
// detail"). Controlled: the only state owned here is whether the choices are
// open.

/** The typing limit; a longer captured value is shown and saved whole. */
const VALUE_MAX = 200;

export function DetailLines(props: {
  details: readonly ReviewDetail[];
  captured: readonly ReviewDetail[];
  /** The booking type of the kind now chosen in the form. */
  template: string | null | undefined;
  onChange: (details: ReviewDetail[]) => void;
}): JSX.Element {
  const { details, captured, template, onChange } = props;
  const ids = useId();
  const hintId = `${ids}-hint`;
  const choicesId = `${ids}-choices`;
  // Labels have spaces, and aria-describedby splits on them.
  const inputId = (label: string) => `${ids}-${label.replaceAll(" ", "-")}`;
  const addButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const choices = detailChoices(template, details);
  // A kind change can leave nothing to offer while the choices are open:
  // closed then, so they do not open by themselves when there is again.
  if (open && choices.length === 0) setOpen(false);

  // An added line's input exists only once the owner of `details` has it.
  const toFocus = useRef<string | null>(null);
  useEffect(() => {
    if (toFocus.current === null) return;
    document.getElementById(toFocus.current)?.focus();
    toFocus.current = null;
  });

  const edit = (label: string, value: string) =>
    onChange(details.map((d) => (d.label === label ? { ...d, value } : d)));

  const remove = (index: number) => {
    // Moved before the line goes, so focus is never lost to <body>.
    const neighbour = details[index + 1] ?? details[index - 1];
    const target =
      neighbour === undefined
        ? addButton.current
        : document.getElementById(inputId(neighbour.label));
    target?.focus();
    onChange(details.filter((_, i) => i !== index));
  };

  const choose = (label: string) => {
    toFocus.current = inputId(label);
    setOpen(false);
    onChange(addDetail(details, label, captured));
  };

  return (
    <fieldset
      className={styles.group}
      aria-describedby={details.length === 0 ? undefined : hintId}
    >
      <legend className={styles.legend}>Details for the notes</legend>
      {details.length === 0 ? null : (
        <p id={hintId} className={styles.helper}>
          These are added to the event's notes when you save.
        </p>
      )}
      {details.map(({ label, value, low }, index) => {
        const id = inputId(label);
        const helperId = low ? `${id}-state` : undefined;
        return (
          <div
            key={label}
            className={styles.line}
            data-state={low ? "low" : undefined}
          >
            <label htmlFor={id} className={styles.label}>
              {label}
              {low ? <WarningGlyph /> : null}
            </label>
            <div className={styles.row}>
              <input
                id={id}
                type="text"
                className={styles.input}
                maxLength={VALUE_MAX}
                value={value}
                aria-describedby={helperId}
                onChange={(e) => edit(label, e.target.value)}
              />
              <button
                type="button"
                className={styles.remove}
                aria-label={`Remove ${label.toLowerCase()}`}
                onClick={() => remove(index)}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            {low ? (
              <p id={helperId} className={styles.helper}>
                {LOW_HELPER}
              </p>
            ) : null}
          </div>
        );
      })}
      {choices.length === 0 ? null : (
        <>
          <button
            ref={addButton}
            type="button"
            className={styles.add}
            aria-expanded={open}
            aria-controls={choicesId}
            onClick={() => setOpen(!open)}
          >
            Add a detail
          </button>
          <fieldset
            id={choicesId}
            aria-label="Choose a detail"
            hidden={!open}
            className={styles.choices}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              setOpen(false);
              addButton.current?.focus();
            }}
          >
            {choices.map((label) => (
              <button
                key={label}
                type="button"
                className={styles.option}
                onClick={() => choose(label)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </>
      )}
    </fieldset>
  );
}
