# Time zones on events — Clean Calendar (v2)

_Written 2026-12-03 by the Lead Designer for the v2 plan. Working assumption
from the PO (`architecture.md`, v2 data model): an all-day event is a pair of
plain dates and has no zone; every timed event carries one IANA zone for its
start and one for its end; a new event takes the device's zone for both; the
calendar grid shows everything in the **device's** zone. Tokens from
`tokens.md`, primitives from `components.md`, copy repeated in `voice.md`._

_Amended 2026-12-08 by the Lead Designer: four owner decisions for CAL-123,
listed under "Decisions, 2026-12-08" and written into the sections they
change. Each changed passage carries "(2026-12-08)"._

## Decisions, 2026-12-08 (owner, for CAL-123)

1. **A repeating event's zone is locked in the form.** When the form edits an
   event that repeats, the zone controls are shown and cannot be changed, with
   one sentence: "A repeating event keeps its time zone." Why: neither "This
   event only" nor "All events" can save a changed zone correctly yet
   (CAL-123, `## Notes`, PO decision 1). A new event that is given a repeat
   rule in the form is not locked until it has been saved. See "Locked".
   This replaces "nothing else disables" in the states table.
2. **The phone zone picker sheet is deferred, not dropped.** It goes to a
   follow-up story. Until that ships, a phone gets the same popup list as
   desktop. See "Layout".
3. **The "Recent" group is deferred with it**, to the same follow-up story.
   Until then the default list has two groups. See "Default list".
4. **The list is capped at 50 options in every state, the empty query
   included.** The full list cannot be scrolled; a zone outside the first 50
   is reached by typing. See "The cap".

Also decided, with no change to the design: the listbox markup below
(`<ul role="listbox">`, `<li role="option">`) may carry the three lint
suppressions `KindPicker.tsx` already carries for the same pattern. The
pattern is the one this page and `accessibility.md` specify; the suppressions
silence a lint rule about element choice and do not loosen any rule here.

## Principles

1. **The grid never changes zone.** Month, week, day, the day list and every
   chip position use the device's zone, always. A zone on an event changes
   what the *form* shows and what a few secondary lines say, never where the
   chip sits.
2. **The form shows an event in its own zone.** The Starts row's date and time
   are wall-clock values in the start zone; the Ends row's in the end zone.
   Whenever a row's zone is not the device's, the row says what that is in
   "your time".
3. **Quiet by default.** An event whose two zones are both the device's shows
   one collapsed line. Nobody who never travels has to read a zone.

## Zone label

One format everywhere a zone is named, so a test can build it:

| Part | Rule | Example |
|---|---|---|
| City | the last `/` segment of the IANA id, `_` → space | `America/Los_Angeles` → "Los Angeles"; `America/Argentina/Buenos_Aires` → "Buenos Aires"; `Etc/UTC` → "UTC" |
| Offset | `Intl.DateTimeFormat('en', {timeZone, timeZoneName: 'shortOffset'})` evaluated **at the event's instant for that end** (so it is right across DST) | "GMT-8", "GMT+5:30", "GMT" |
| Generic name | `timeZoneName: 'longGeneric'`, same instant; omitted when the browser returns an offset string instead of a name | "Pacific Time", "Japan Standard Time" |

- **Short label** (buttons, helpers, chips): `{City} · {Offset}` →
  "Los Angeles · GMT-8".
- **Option label** (picker rows): `{City} · {Generic name} · {Offset}` →
  "Los Angeles · Pacific Time · GMT-8"; without a generic name,
  "Los Angeles · GMT-8".
- **Spoken/inline form**: "{City} time" → "Tokyo time".

A stored zone id the browser does not know (`Intl` throws) is shown as its raw
id with the helper "This device doesn't know this time zone. Pick another."
(field error on that combobox; Save blocked while it stands).

## The Time zone group in the event form

Sits directly under the Ends row (form order in `components.md`, "Event form
(v2)"). Not rendered while **All day** is on; the zones are kept in form state
and come back if All day is switched off before saving.

**Collapsed** (the default when both zones equal the device's zone):

- one `ghost` button, full row width, left-aligned, 14px, a chevron on the
  right: visible text "Time zone: Los Angeles · GMT-8".
- `aria-expanded="false"`, `aria-controls` the region below. Accessible name
  is the visible text.

**Expanded** (on activation; and **on open** whenever either zone differs from
the device's, the two zones differ from each other, the kind's booking type is
Flight, or a capture supplied a zone): the same button with
`aria-expanded="true"` and visible text "Time zone", then a region
(`role="group"`, `aria-label="Time zone"`) holding, in this DOM and Tab order:

1. **Start time zone** — zone combobox (below), label "Start time zone".
2. **Same time zone for start and end** — a native checkbox with that label.
   Checked by default. While checked, the end zone follows the start zone and
   field 3 is not rendered. For a kind whose booking type is Flight a **new**
   event starts with it unchecked.
3. **End time zone** — zone combobox, label "End time zone"; rendered only
   while the checkbox is off. On unchecking, it starts as the start zone.

Collapsing is allowed only while both zones equal the device's zone; otherwise
the button is `aria-disabled="true"` in its expanded state (a zone that
matters must stay visible) and its chevron is hidden.

**Changing a zone keeps the wall-clock time** in that row and so moves the
instant (Google Calendar's behaviour, and the one that matches how a booking
is read: "departs 10:05" stays 10:05 when the zone is corrected). The
"keep the duration" rule when Start moves (`components.md`) works on
instants, so a cross-zone flight keeps its real length when its start is
moved.

### Locked (a repeating event) (2026-12-08)

Applies when the form is editing an event that repeats. The group is rendered
as usual (collapsed or expanded by the rules above, the row helpers
unchanged); what changes is that no zone can be changed.

- **The disclosure button** is not affected by the lock. It toggles as
  usual, and is `aria-disabled` only by the existing rule (a zone that
  differs from the device's).
- **Each zone combobox:** the input is `aria-disabled="true"` and `readOnly`,
  and stays in the Tab order. It shows the zone's short label. Focus does not
  select the text and does not open the list; `aria-expanded` stays
  `"false"`; `↓`/`↑`, typing and a click do nothing; `Enter` does nothing and
  still must not submit the sheet; `Escape` is the sheet's.
- **The checkbox** keeps its checked or unchecked look, is
  `aria-disabled="true"`, stays in the Tab order, and `Space` or a click
  leaves it as it was. So the End time zone field is shown exactly when the
  two zones already differ, and it is locked too.
- **The sentence:** "A repeating event keeps its time zone." A `<p>`, the
  last element of the region, after the last control; 14px
  `--color-text-muted`, `--space-2` above it. Each combobox and the checkbox
  name it in `aria-describedby`, after any other helper they already name. It
  is not a live region, and it is not rendered while the group is collapsed.
- **Appearance:** the input takes the Input primitive's disabled background,
  `--color-surface-sunken`, with the 1px `--color-border-strong` border kept
  and **the text at `--color-text`, not muted**: the zone is a fact the owner
  still has to read, as with the locked weekday in `repeat-rules.md`. No
  hover change; the cursor is the default arrow; the focus ring is the
  standard one. The checkbox's label is `--color-text-muted`; the box is not
  dimmed. Nothing in the group uses the Button primitive's 40% opacity.
- **What assistive tech hears** on focus, in this order: the name ("Start
  time zone"), the role (combobox), the value ("Los Angeles · GMT-8"), the
  unavailable and read-only states, then the description "A repeating event
  keeps its time zone." The checkbox: its name, checked or not, unavailable,
  the same description.
- Colour is not the only carrier: the lock is `aria-disabled` plus the
  sentence.

### Row helpers ("your time")

Under the Starts row, and under the Ends row, a 14px `--color-text-muted`
helper appears when **that row's zone differs from the device's zone at that
instant** (compare offsets at the instant, not ids — London and Lisbon in
winter show nothing extra):

- same local date in both zones: "{HH:mm} your time" → "18:05 your time"
- different date: "{HH:mm} {EEE d MMM} your time" → "02:30 Wed 14 Oct your time"

Each helper is linked from both inputs of its row by `aria-describedby`
(alongside any confidence helper or error). When the two zones' offsets differ
at their instants, the Ends row's helper is followed, on the same line after
" · ", by the real length: "Lasts {h} h {m} min" → "07:40 your time · Lasts
5 h 35 min" ("Lasts 45 min", "Lasts 2 h", "Lasts 1 day 3 h"). The length line
appears alone ("Lasts 5 h 35 min") if only the start zone is foreign.

"End must be after start." (unchanged copy) is judged on instants.

### States

| State | Group |
|---|---|
| default | collapsed or expanded as above |
| hover / active | button and inputs per primitives |
| focus-visible | standard ring on the button, the comboboxes, the checkbox |
| disabled | the collapse button as above; and, for a repeating event, both zone comboboxes and the checkbox ("Locked", 2026-12-08). Nothing else disables |
| loading | none — the zone list is built synchronously from the browser |
| empty | cannot be empty: a zone always has a value; clearing the combobox text and leaving restores the previous zone |
| error | unknown stored zone, as above; a typed query with no match shows the list's empty row and on blur restores the previous zone (never an error) |
| confidence (confirm screen) | see "On the review screen" |

## Zone combobox

One component, used twice in the group. An editable combobox with list
autocomplete (ARIA 1.2 pattern): a text `<input role="combobox">` with
`aria-expanded`, `aria-controls`, `aria-autocomplete="list"`,
`aria-activedescendant`; a popup `<ul role="listbox">` of `<li role="option">`.
The visible `<label>` is above the input ("Start time zone").

- **Closed, not focused:** the input shows the zone's **short label**.
- **On focus:** the text is selected so typing replaces it; the list opens
  with the **default list** (below).
- **Typing** filters. A zone matches when the query, lower-cased, trimmed and
  with diacritics stripped, is a substring of any of: the city, the full IANA
  id with `_`/`/` as spaces, the generic name, the offset written as
  "gmt-8" / "utc-8" / "-8" / "-08:00", or one of its **aliases**. Results are
  ordered: city starts with the query; then any word of city/alias/generic
  name starts with it; then other substring matches; ties by UTC offset
  ascending then city A–Z. The list is capped ("The cap", below).
- **Default list** (empty query): "Your time zone" group — the device zone;
  then "All time zones" — every other zone from
  `Intl.supportedValuesOf('timeZone')` by offset then city, up to the cap.
  Groups are `role="group"` with `aria-label`; the group headings are
  12px/500 muted and not options.
  **Deferred (2026-12-08), to the follow-up story that builds the phone
  picker sheet:** a "Recent" group between the two — up to 3 zones last
  chosen on this device, most recent first (`localStorage`, not synced),
  excluding the device zone. It is still the design; it does not ship first.
- **The cap (2026-12-08).** At most **50 options** are rendered, in the
  default list as well as in a filtered one. Group headings and the rows
  below do not count. In the default list the 50 are the device zone and the
  first 49 of "All time zones". When more zones exist than are rendered, one
  more row follows the last option: a direct child of the listbox,
  `role="presentation"`, not an option, never the active option (`↓`/`↑`
  skip it and wrap over the rendered options only), 14px
  `--color-text-muted`, the option row's height, no hover state. Its text:
  - with a query: "Keep typing to narrow the list."
  - with an empty query: "Type a city or an offset to see more time zones."
    (nothing has been typed yet, and this row is the only sign that the rest
    of the list exists).

  The whole list cannot be scrolled; that is accepted. Two consequences,
  also accepted until the follow-up story: the row is not announced (a
  screen-reader user meets the end of the list by the wrap), and on focus the
  chosen zone's own row, with its check glyph, may not be among the 50 — the
  input still shows the chosen zone, and typing finds its row.
- **Nothing is active on focus (2026-12-08).** The list opens with no active
  option (`aria-activedescendant` absent) until an arrow key or typing, so
  tabbing in and pressing `Enter` cannot change the zone.
- **Option row:** the option label on one line, 14px, truncated with an
  ellipsis from the middle part (generic name) first; the selected zone has
  `aria-selected="true"` and a check glyph. Row height 40px desktop, 48px
  phone.
- **No match:** one non-option row "No time zone matches “{query}”. Try a
  city or an offset like GMT+9."
- **Aliases.** A fixed table in source mapping well-known places that are not
  IANA cities to their zone, so the owner can type what a booking says. v2
  seed (a story may extend it; each entry is `alias → zone`): San Francisco,
  Seattle, Las Vegas, San Diego → `America/Los_Angeles`; Dallas, Houston,
  Austin → `America/Chicago`; Boston, Washington, Miami, Atlanta →
  `America/New_York`; Salt Lake City → `America/Denver`; Montreal, Ottawa →
  `America/Toronto`; Mumbai, Delhi, Bangalore → `Asia/Kolkata`; Beijing →
  `Asia/Shanghai`; Osaka, Kyoto → `Asia/Tokyo`;
  Munich, Frankfurt → `Europe/Berlin`; Milan, Venice → `Europe/Rome`;
  Barcelona → `Europe/Madrid`; Geneva → `Europe/Zurich`; Edinburgh,
  Manchester → `Europe/London`. A row matched through an alias shows it:
  "San Francisco — Los Angeles · Pacific Time · GMT-8".

Keyboard (in the input):

| Key | Action |
|---|---|
| `↓` / `↑` | open the list if closed; move the active option (wraps); group headings and the cap row are skipped; with no active option, `↓` goes to the first option and `↑` to the last rendered |
| `Home` / `End` | caret to start/end of the text (not the list) |
| `Enter` | choose the active option, close the list, keep focus in the input; with the list closed, does nothing (and must not submit the sheet) |
| `Escape` | list open: close it and restore the previous zone's label, **and stop there** (the sheet's own Escape must not also fire, as with the kind picker); list closed: the sheet's Escape |
| `Tab` / `Shift+Tab` | choose nothing, restore the previous zone's label, close the list, move focus to the next/previous form control in the order above |
| typing | filter; the first result becomes the active option |

Pointer: click or tap on an option chooses it. Clicking outside closes and
restores.

**Layout.** Desktop and tablet: the listbox is a popup under the input, the
input's width, max-height 240px, `--shadow-2`, `--z-panel` + 1 inside the
panel (it must not be clipped by the panel's scroll container: it flips above
the input when there is less than 200px below).

**Phone, what ships first (2026-12-08):** the same popup as desktop, with the
same width, 240px max-height, flip rule and keyboard behaviour. Option rows
stay 48px tall on a phone (five rows show), so the target floor in
`accessibility.md` holds. No second modal, no focus trap.

**Phone, deferred (2026-12-08) to a follow-up story, with the "Recent"
group:** activating the field opens a **zone picker sheet** — a bottom sheet
at `100dvh` stacked on the event sheet, title "Time zone" (`<h2>`), a Close
button, the combobox input focused with the list always expanded and filling
the remaining height. Choosing an option, Close, Escape or the system Back
closes it and returns focus to the field in the form. It is a `dialog` with
`aria-modal="true"` and a focus trap. This is still the design for a phone:
with the on-screen keyboard up the popup has little room, and the sheet is
what fixes that.

## What the calendar shows when a zone is foreign

"Foreign" = the event's **start** zone has a different offset from the
device's at the start instant.

| Surface | Shows |
|---|---|
| Month chip, week block | unchanged: device-zone time only. No extra glyph (chip space is scarce, and the position already is the truth). |
| Day view block ≥ 60px tall | a third line, 12px, in the chip's text colour: "{HH:mm} {City} time" → "10:05 Tokyo time" |
| Day list row (phone) | the row's secondary line (new in v2, `components.md`): "10:05 Tokyo time" |
| Chip accessible name | after the time: ", {HH:mm} {City} time" → "Dinner in Ginza, Restaurant reservations, 03:05 to 05:05, 19:05 Tokyo time, …" |
| Event sheet | the Time zone group is expanded and the row helpers show "your time" |
| Reminder notification | body leads with the device-zone time, then the event's: "03:05 (19:05 Tokyo time)" (`kind-templates.md` adds the route for a flight) |

An event that spans midnight in the device zone but not in its own (or the
reverse) is drawn by the device zone like any other; the form shows its own
dates. Nothing warns about this; the helpers explain it.

## A flight

A kind whose booking type is Flight (`kind-templates.md`) uses the same group,
with these differences only:

- New event: "Same time zone for start and end" starts **unchecked** and the
  group starts expanded.
- The combobox labels read "Departure time zone" and "Arrival time zone"
  (the Starts/Ends legends and the date/time inputs keep their v1 names).
- Starts row = departure time in the departure zone; Ends row = arrival time
  in the arrival zone; each row's helper gives the device-zone equivalent,
  and the Ends helper carries "Lasts {…}" — the real flight length.

Example, device in Los Angeles, SFO 10:05 → NRT 14:20 next day:
Starts `13 Oct` `10:05`, no helper (same offset as the device); Ends
`14 Oct` `14:20`, helper "22:20 Tue 13 Oct your time · Lasts 12 h 15 min";
Departure time zone "Los Angeles · GMT-7"; Arrival time zone "Tokyo · GMT+9".

## On the review (confirm) screen

Capture may return a zone for the start and one for the end. They land in the
same group, which opens expanded whenever a zone was captured.

| Captured | Group shows | Mark |
|---|---|---|
| a zone, confidence ≥ 0.8 | that zone | none |
| a zone, confidence < 0.8 | that zone | the **low** treatment on that combobox (`--color-warning-subtle`, warning glyph in the label, helper "Not sure about this — check it") |
| no zone, booking type Flight | the device zone | warning glyph in the label and helper "Not found in the text — using your time zone" on that combobox. It is not blanked (a zone cannot be empty) and does not block Save. |
| no zone, any other kind | the device zone | none; the group stays collapsed |

Zones are **not** counted in "Found {n} of {total} details." A low or
flight-assumed zone is named in the summary's "Check …" list as "the time
zone" (both ends, or the single zone), or "the departure time zone" / "the
arrival time zone". Focus-on-open order is unchanged (first missing core
field, else first low one, else Title); a zone is never the first focus.

## What tests assert

- The short and option labels for `America/Los_Angeles` at a January and a
  July instant ("GMT-8" / "GMT-7"); `Asia/Kolkata` → "GMT+5:30"; `Etc/UTC` →
  "UTC · GMT".
- Collapsed text is "Time zone: {short label}"; the group is expanded on open
  for: a foreign zone, differing zones, a Flight kind, a captured zone.
- Changing the start zone leaves the Start date and time inputs' values
  unchanged and changes the stored instant.
- Helper strings: same-date and different-date forms; "Lasts …" appears only
  when the two offsets differ.
- Combobox by role: `getByRole('combobox', {name: 'Start time zone'})`;
  typing "tok" makes the active option "Tokyo · Japan Standard Time · GMT+9";
  "san fr" surfaces the alias row; "gmt+9" lists Tokyo and Seoul; `Escape`
  with the list open does not close the sheet; `Tab` moves to the checkbox
  and leaves the zone unchanged.
- On focus no option is active, and `Enter` then leaves the zone unchanged.
- The cap (2026-12-08): with more than 50 zones, the default list has
  exactly 50 options and a last row "Type a city or an offset to see more
  time zones."; a query matching more than 50 has 50 options and "Keep
  typing to narrow the list."; a query matching 50 or fewer has neither row.
  The default list has the groups "Your time zone" and "All time zones" and
  no "Recent".
- Locked (2026-12-08), for a repeating event: each combobox and the checkbox
  has `aria-disabled="true"` and is described by "A repeating event keeps
  its time zone."; focusing a combobox leaves `aria-expanded="false"`;
  typing, `↓`, `Enter` and a click on the checkbox change nothing.
- Deferred with the picker sheet (2026-12-08), not asserted until the
  follow-up story: at 375px the field opens the zone picker sheet and focus
  returns to the field on close. Until then, at 375px the field opens the
  popup list.
- The chip name of a foreign-zone event contains "{City} time".
