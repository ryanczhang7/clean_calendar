// The zone combobox (CAL-165 Block 2; time-zones.md "Zone combobox"): an
// editable ARIA 1.2 combobox with list autocomplete. The input keeps focus and
// names the active option through aria-activedescendant.
import {
  type ChangeEvent,
  type FocusEvent,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { listZones, searchZones, type ZoneEntry } from "../domain/zoneList";
import { zoneShortLabel } from "../domain/zoneText";
import { WarningGlyph } from "./PlaceFields";
import styles from "./ZoneCombobox.module.css";

/** At most this many options are rendered (time-zones.md, "The cap"). */
const CAP = 50;
const CAP_EMPTY = "Type a city or an offset to see more time zones.";
const CAP_QUERY = "Keep typing to narrow the list.";
/** Under this much room below the input, the list opens above it
 *  (time-zones.md, "Zone combobox"). */
const ROOM_BELOW = 200;

type Row = { zone: string; text: string };
type View = {
  /** True for the empty-query list, drawn in groups. */
  grouped: boolean;
  /** 1 when options[0] is the device's row (grouped only), else 0. */
  yours: number;
  options: Row[];
  cap: string | null;
  noMatch: string | null;
};

const row = (entry: ZoneEntry, alias: string | null = null): Row => ({
  zone: entry.zone,
  text: alias === null ? entry.label : `${alias} — ${entry.label}`,
});

/** The runtime's ids (or `zoneIds`) plus the device and the chosen zone, with
 *  one UTC row when the device is UTC: the device's own spelling is kept. */
function buildList(
  at: Date,
  zoneIds: readonly string[] | undefined,
  device: string | null,
  value: string,
): ZoneEntry[] {
  const ids = [...(zoneIds ?? Intl.supportedValuesOf("timeZone"))];
  for (const id of [device, value])
    if (id !== null && !ids.includes(id)) ids.push(id);
  const other =
    device === "UTC" ? "Etc/UTC" : device === "Etc/UTC" ? "UTC" : null;
  return listZones(
    at,
    ids.filter((id) => id !== other || id === value),
  );
}

function viewOf(
  list: readonly ZoneEntry[],
  query: string,
  device: string | null,
): View {
  const q = query.trim();
  if (q === "") {
    const mine = list.find((e) => e.zone === device);
    const others = list.filter((e) => e !== mine);
    const room = mine === undefined ? CAP : CAP - 1;
    return {
      grouped: true,
      yours: mine === undefined ? 0 : 1,
      options: [
        ...(mine === undefined ? [] : [row(mine)]),
        ...others.slice(0, room).map((e) => row(e)),
      ],
      cap: others.length > room ? CAP_EMPTY : null,
      noMatch: null,
    };
  }
  const matches = searchZones(list, query, device);
  return {
    grouped: false,
    yours: 0,
    options: matches.slice(0, CAP).map((m) => row(m.entry, m.alias)),
    cap: matches.length > CAP ? CAP_QUERY : null,
    noMatch:
      matches.length === 0
        ? `No time zone matches “${q}”. Try a city or an offset like GMT+9.`
        : null,
  };
}

export function ZoneCombobox(props: {
  /** The visible label and the accessible name: "Start time zone". */
  label: string;
  /** The chosen zone, an IANA id. */
  value: string;
  /** The instant every label in the field is computed at. */
  at: Date;
  /** The device zone; null when the runtime has none usable. */
  device: string | null;
  onChange: (zone: string) => void;
  /** Shown and not changeable. CAL-123 sets it for a repeating event. */
  locked?: boolean;
  /** The ids of any element that describes the input. */
  describedBy?: string;
  /** CAL-158: a warning glyph follows the label's text. */
  marked?: boolean;
  /** For tests: the runtime's list by default (Intl.supportedValuesOf). */
  zoneIds?: readonly string[];
}): JSX.Element {
  const {
    label,
    value,
    at,
    device,
    onChange,
    locked,
    describedBy,
    marked,
    zoneIds,
  } = props;
  const base = useId();
  const inputId = `${base}input`;
  const labelId = `${base}label`;
  const listId = `${base}list`;
  const optionId = (index: number) => `${base}option${index}`;

  // Open while `list` is set; built once per open, not per keystroke.
  const [list, setList] = useState<ZoneEntry[] | null>(null);
  // What the user typed since the list opened; null shows the short label.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null);
  // Measured on open: true when under ROOM_BELOW px are free below the input.
  const [above, setAbove] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set when the list closes with focus kept in the input; read after React
  // has written the label back, so the label (not the old query) is selected.
  const reselect = useRef(false);

  const view = useMemo(
    () => (list === null ? null : viewOf(list, query ?? "", device)),
    [list, query, device],
  );

  useLayoutEffect(() => {
    if (!reselect.current) return;
    reselect.current = false;
    const input = inputRef.current;
    if (input !== null && input === document.activeElement) input.select();
  });

  // The active option is brought into the list's view; `view` is a dependency
  // because typing can put a different option at the same index.
  useEffect(() => {
    if (view === null || active === null) return;
    const el = document.getElementById(`${base}option${active}`);
    if (el !== null && typeof el.scrollIntoView === "function")
      el.scrollIntoView({ block: "nearest" });
  }, [view, active, base]);

  function open(): ZoneEntry[] {
    const built = buildList(at, zoneIds, device, value);
    const rect = inputRef.current?.getBoundingClientRect();
    setAbove(
      rect !== undefined && window.innerHeight - rect.bottom < ROOM_BELOW,
    );
    setList(built);
    setQuery(null);
    setActive(null);
    return built;
  }

  function close() {
    setList(null);
    setQuery(null);
    setActive(null);
  }

  /** Closes with focus kept in the input: its text is selected again. */
  function closeKeepingFocus() {
    reselect.current = true;
    close();
  }

  function choose(zone: string) {
    onChange(zone);
    closeKeepingFocus();
  }

  function onFocus(e: FocusEvent<HTMLInputElement>) {
    if (locked) return;
    e.currentTarget.select();
    open();
  }

  /** Focus never left after a choice or an Escape, so only a click can open
   *  the list again. The first click also focuses (which opens): a click on
   *  an open list leaves it open. */
  function onClick(e: MouseEvent<HTMLInputElement>) {
    if (locked || list !== null) return;
    e.currentTarget.select();
    open();
  }

  /** On a focused, closed field the press's mouseup would collapse the
   *  label `onClick` is about to select (mouseup comes before click). The
   *  first click on an unfocused field finds the list already open (focus
   *  opened it on mousedown), so its caret placement is left alone. */
  function onMouseUp(e: MouseEvent<HTMLInputElement>) {
    if (locked || list !== null) return;
    if (e.currentTarget === document.activeElement) e.preventDefault();
  }

  function onTextChange(e: ChangeEvent<HTMLInputElement>) {
    if (locked) return;
    const text = e.currentTarget.value;
    const current = list ?? open();
    setQuery(text);
    const next = viewOf(current, text, device);
    setActive(text.trim() === "" || next.options.length === 0 ? null : 0);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    switch (e.key) {
      case "Enter": {
        // Never lets the form the input sits in be submitted from it.
        e.preventDefault();
        if (locked || view === null || active === null) return;
        const chosen = view.options[active];
        if (chosen !== undefined) choose(chosen.zone);
        return;
      }
      case "Escape":
        // A closed list's Escape is the sheet's: left alone.
        if (locked || list === null) return;
        e.preventDefault();
        e.stopPropagation();
        closeKeepingFocus();
        return;
      case "ArrowDown":
      case "ArrowUp": {
        if (locked) return;
        e.preventDefault();
        const shown = view ?? viewOf(list ?? open(), "", device);
        const count = shown.options.length;
        if (count === 0) return;
        const down = e.key === "ArrowDown";
        const from = view === null ? null : active;
        setActive(
          from === null
            ? down
              ? 0
              : count - 1
            : (from + (down ? 1 : -1) + count) % count,
        );
        return;
      }
    }
  }

  /** A press inside the popup must not blur the input. */
  const keepFocus = (e: MouseEvent) => e.preventDefault();

  function renderOption(item: Row, index: number): JSX.Element {
    return (
      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: an option is not focusable and has no key handler of its own - the input keeps focus and owns the keyboard through aria-activedescendant
      <li
        key={item.zone}
        id={optionId(index)}
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: Contract Block 2 pins <li role="option"> (time-zones.md, Zone combobox)
        role="option"
        aria-selected={item.zone === value}
        data-active={index === active ? "true" : undefined}
        className={styles.option}
        onClick={() => choose(item.zone)}
      >
        <span className={styles.text}>{item.text}</span>
      </li>
    );
  }

  /** Options [from, to) under a visible heading that is not an option. */
  function renderGroup(name: string, from: number, to: number) {
    if (view === null || to <= from) return null;
    return (
      <li role="presentation">
        {/* A fieldset is the element whose implicit role is group. */}
        <fieldset aria-label={name} className={styles.group}>
          <div aria-hidden="true" className={styles.heading}>
            {name}
          </div>
          <ul role="presentation" className={styles.rows}>
            {view.options
              .slice(from, to)
              .map((item, i) => renderOption(item, from + i))}
          </ul>
        </fieldset>
      </li>
    );
  }

  const shownText =
    list !== null && query !== null ? query : zoneShortLabel(value, at);

  return (
    <div className={styles.field}>
      <label id={labelId} htmlFor={inputId} className={styles.label}>
        {label}
        {marked ? <WarningGlyph /> : null}
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={list !== null}
        aria-controls={list === null ? undefined : listId}
        aria-activedescendant={
          list === null || active === null ? undefined : optionId(active)
        }
        aria-describedby={describedBy}
        aria-disabled={locked ? true : undefined}
        readOnly={locked}
        autoComplete="off"
        spellCheck={false}
        className={styles.input}
        value={shownText}
        onFocus={onFocus}
        onClick={onClick}
        onMouseUp={onMouseUp}
        onBlur={close}
        onChange={onTextChange}
        onKeyDown={onKeyDown}
      />
      {view === null ? null : (
        <div
          className={styles.popup}
          data-placement={above ? "above" : "below"}
        >
          <ul
            id={listId}
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: Contract Block 2 pins <ul role="listbox"> (time-zones.md, Zone combobox)
            role="listbox"
            aria-labelledby={labelId}
            className={styles.list}
            tabIndex={-1}
            // A press on the list must not blur the input before its click.
            onMouseDown={keepFocus}
          >
            {view.grouped ? (
              <>
                {renderGroup("Your time zone", 0, view.yours)}
                {renderGroup("All time zones", view.yours, view.options.length)}
              </>
            ) : (
              view.options.map(renderOption)
            )}
            {view.cap === null ? null : (
              <li role="presentation" className={styles.cap}>
                <span className={styles.text}>{view.cap}</span>
              </li>
            )}
          </ul>
          {/* A sibling of the listbox: a listbox owns only options and groups. */}
          {view.noMatch === null ? null : (
            <div role="status" className={styles.cap} onMouseDown={keepFocus}>
              <span className={styles.text}>{view.noMatch}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
