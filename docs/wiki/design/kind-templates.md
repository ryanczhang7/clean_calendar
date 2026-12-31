# Booking types, flight places and captured details — Clean Calendar (v2)

_Written 2026-12-03 by the Lead Designer for the v2 plan. Working assumption
from the PO: each kind may carry a `template` with a stable key — `flight`,
`hotel`, `movie` or none — chosen in the kind editor (kinds are renamable, so
the name cannot decide it). A template decides (a) extra event fields — first
case, a flight's From and To places — and (b) which extra details capture
pulls from a message. Captured details are shown on the review screen as
editable label/value lines and written into the event's Notes as "Label:
value" lines on save. Only the flight places are structured fields._

## Naming

The data model's word is `template`; **the product's word is "booking
type"**. `voice.md` reserves "kind" and rules out "type" on its own; "booking
type" is distinct from "kind", reads correctly in a sentence ("a kind's
booking type"), and says what it is for. The four values are shown as
"None", "Flight", "Hotel stay" and "Movie".

## Booking type in the kind editor

A new field in the kind editor, between **Name** and the colour rows (and
before **Icon**, `kind-icons.md`):

- Label "Booking type"; a native `<select>` (Input primitive) with options
  "None", "Flight", "Hotel stay", "Movie". Default for a new kind: "None".
- Helper under it (14px muted, `aria-describedby`), by value:
  - None: "Events of this kind have the standard fields."
  - Flight: "Events get From and To instead of Location. Capture also looks
    for the confirmation and flight numbers."
  - Hotel stay: "Capture also looks for the room and the number of guests."
  - Movie: "Capture also looks for the screen and the seats."
- More than one kind may share a booking type (two airlines' kinds can both be
  Flight). Nothing warns.
- **Changing away from Flight on a kind that has events** adds a second helper
  line while the unsaved value differs: "From places on existing events stay
  saved but are hidden." Changing **to** Flight adds: "Existing events show
  their Location as To." Neither is a confirmation: no event data is changed
  by saving the kind.
- Defaults for the eleven seeded kinds: Flights → Flight, Hotel stays → Hotel
  stay, Movies → Movie, all others → None. (For a v1 account the seeded kinds
  already exist and may have been renamed; how they acquire a booking type is
  a migration question — see the report's open questions.)

States: as the Input primitive; no loading/empty/error of its own.

## Flight places: From and To

For an event whose kind's booking type is Flight, the form's **Location**
field is replaced, in the same position, by two full-width rows:

1. **From** — label "From", text input, optional, same length limit as
   Location, placeholder "Airport or city".
2. **To** — label "To", text input, optional, placeholder "Airport or city".

Tab order: From, then To, where Location was. On a phone a non-empty **To**
is followed by the same "open in maps" link Location has; From has none.

**To and Location are one value.** The design need is that changing an
event's kind never loses or silently moves where the event is. So the form
treats *To* as the flight's name for *Location*: the same stored text, shown
under a different label. **From** is the one extra structured value. (This is
a narrowing of the PO's "From and To places instead of one Location": one new
field, not two. See the report.)

### Short place and route

Used wherever a flight is shown in one line.

- `short(place)`: if the text contains a standalone token of exactly three
  upper-case ASCII letters (`\b[A-Z]{3}\b`), the **first** such token
  ("San Francisco (SFO)" → "SFO"); otherwise the text before the first comma,
  trimmed, cut to 16 characters with "…" if longer ("London Heathrow, UK" →
  "London Heathrow").
- `route`: both places → "{short(from)} → {short(to)}" ("SFO → JFK", the
  arrow is U+2192 with a space each side); only From → "From {short}"; only
  To → "To {short}"; neither → no route.
- Spoken form for accessible names: "from {short(from)} to {short(to)}" /
  "from {short}" / "to {short}".

### Where a flight's route appears

The event's **title stays the title** everywhere; the route is a secondary
fact and never replaces it.

| Surface | Shows |
|---|---|
| Month chip (desktop/tablet) | unchanged: "10:05 {title}". No route — the cell is too narrow to carry both. |
| Month dots (phone) | unchanged |
| Week / day block | on the time line (blocks ≥ 40px tall), after the times: "10:05 – 15:40 · SFO → JFK"; truncated from the end. Blocks under 40px: title only. |
| Day list row (phone) | the row's secondary line: "SFO → JFK" (joined with a foreign-zone line as "SFO → JFK · 10:05 Los Angeles time") |
| Event sheet | the From and To fields are the display; no separate read-only line |
| Chip accessible name | after the kind: "Flight to New York, Flights, from SFO to JFK, 10:05 to 15:40, …" |
| Reminder notification | title = the event title (unchanged); body = "{time} · {route}" → "10:05 · SFO → JFK"; with a foreign start zone "07:05 (10:05 New York time) · JFK → SFO"; with no route, "{time}" alone (a flight never falls back to printing To as a location) |

### Changing an event's kind

Nothing is dropped by a kind change. From stays stored on the event and in
the form's state while the form is open, whatever the kind.

| Change | Fields | The user is told |
|---|---|---|
| non-flight → flight kind | Location's value is shown in **To**; **From** shows its stored value (usually empty) | if Location was non-empty: helper under To, "This was the event's Location." |
| flight → non-flight kind | To's value is shown in **Location**; From is hidden | if From is non-empty: a notice under Location, "From ({short(from)}) is kept but not shown for this kind." with a `ghost` button **Add to notes** |
| flight → another flight kind | no change | nothing |

- **Add to notes** appends the line "From: {from}" to Notes (after a blank
  line if Notes is non-empty and does not already end with that line), and
  the notice becomes "Added to notes." The stored From is still kept.
- Both helpers are 14px `--color-text-muted`, linked to their input by
  `aria-describedby`, and are also written once to the form's polite status
  region so a screen-reader user hears the change. They last until the form
  closes; switching back removes them.
- The same rules apply on the review screen when the proposed kind is
  changed.

States for From/To: as the Input primitive, plus the confirm screen's low and
missing treatments (below). No field-level validation: both are optional.

## Captured details

### The fixed labels

Which lines capture may return, by booking type. The label is the exact text
shown on the review screen **and** written into Notes.

| Booking type | Label | Holds (example) |
|---|---|---|
| Flight | Confirmation number | "K7QX2M" |
| Flight | Flight number | "UA 328" |
| Hotel stay | Room type | "Deluxe king" |
| Hotel stay | Room details | "City view, non-smoking, breakfast included" |
| Hotel stay | Guests | "2 adults" |
| Movie | Screen | "Screen 7" |
| Movie | Seats | "H12, H13" |
| any (including None) | Arrive early | "30 minutes before" |
| any | What to wear | "Smart casual" |
| any | What to bring | "Photo ID and the booking email" |
| any | Before you go | "Check in online from 24 hours before" |

Order on screen and in Notes is this table's order: the booking type's own
lines first, then the four general ones. A hotel's confirmation number is
deliberately not captured (brief §5). The owner may ask for more labels per
booking type later; a new label is a new row here.

### On the review (confirm) screen

A fieldset placed **directly above Notes** (so what will join the notes sits
next to them), legend "Details for the notes", always rendered: with no detail
it holds only the legend and **Add a detail**. While there is at least one line,
a 14px muted line stands under the legend: "These are added to the event's notes
when you save."

Each detail is one **detail line**:

- a visible `<label>` (the fixed label, e.g. "Confirmation number") above a
  single-line text input holding the value, 200 chars max; and
- an icon-only **Remove** button at the right end of the input row, a square of
  `--size-touch` (44×44), `aria-label="Remove {label, lower-cased}"` →
  "Remove confirmation number". Removing a line moves focus to the next
  line's input, else the previous line's, else the **Add a detail** button.
  No undo toast and no confirmation: nothing has been saved yet, and Add a
  detail restores it, with its captured value, while the kind has that label.

Below the lines, a `secondary` button **Add a detail** (`aria-expanded`). It
opens a group, "Choose a detail", with one button per fixed label of the kind's
booking type and per general label that is not already on screen. Choosing one
adds its line in the table's order, closes the group and moves focus to the new
input; `Escape` in the group closes it and returns focus to the button. With no
label left to offer the button is not rendered. The owner cannot make a label of
their own (owner, 2026-12-29): Notes, directly below, takes free text.

Field states, consistent with the five core fields:

| State | When | Visual | Accessible |
|---|---|---|---|
| Confident | confidence ≥ 0.8 | plain | — |
| Low | confidence < 0.8 | `--color-warning-subtle` input background, warning glyph in the label, helper "Not sure about this — check it" | `aria-describedby` the helper |
| Not found | a fixed label for this booking type that the message did not contain | **no line is rendered.** Details are optional; an empty warning row for every movie without a seat number would bury the fields that matter. The label is offered by Add a detail (owner, 2026-12-29). | — |
| Empty value | the user cleared a line's value | plain; the line is simply left out of Notes on save | — |

Summary line (`role="status"`), extending the v1 sentence:

- Details are **not** counted in "Found {n} of {total} details." — that count
  stays the core fields: five, or **six for a Flight proposal** (title, kind,
  start, end, From, To; To takes Location's place and is named "the arrival
  place", From "the departure place").
- When detail lines exist, the sentence " Plus {n} for the notes." follows
  the count: "Found 6 of 6 details. Plus 2 for the notes." It counts the lines
  as captured and does not follow the owner's edits. With no core field found
  there is no count, and the sentence is the v1 "nothing found" one alone.
- A low detail line adds "the notes details" to the "Check …" list: "Found 5
  of 6 details. Plus 2 for the notes. Check the notes details and add the
  departure place."
- Focus on open is unchanged; a detail line is never the first focus.

When the proposed **kind is changed** on the review screen to one with a
different booking type, every line stays and is saved until the owner removes it
(it came from the message and is still true; owner, 2026-12-29); only what Add a
detail offers changes.

### What is written into Notes on save

```
{notes as typed, trailing whitespace removed}
<blank line>
{Label}: {value}
{Label}: {value}
```

- One line per detail with a non-empty value, in on-screen order, exactly
  `Label`, a colon, one space, the value. The value is trimmed and any line
  break still in it becomes "; ". Capture itself sends a value on one line, its
  line breaks already joined by a space.
- No heading and no bullet characters: the block is plain text the owner can
  edit freely afterwards.
- If Notes is empty the block starts at the first line (no leading blank
  line). If there are no details nothing is appended.
- After save the details are **just notes**. The event sheet shows them in
  the Notes textarea; nothing parses them back into lines.

Example for a captured flight with nothing typed in Notes:

```
Confirmation number: K7QX2M
Flight number: UA 328
Arrive early: 2 hours before
```

Notes grows by default to 6 lines (v1); with details it will often scroll,
which is why v2 moves Notes to the end of the form (`components.md`).

## What tests assert

- The kind editor has `getByRole('combobox', {name: 'Booking type'})` with
  the four options, and the helper text per value.
- A Flight-kind event's form has textboxes "From" and "To" and no "Location";
  a non-flight event has "Location" and neither.
- `short` and `route` over: "San Francisco (SFO)", "JFK", "London Heathrow,
  UK", a 30-character city, empty From, empty To, both empty.
- Changing kind flight → non-flight with From set shows the notice and the
  **Add to notes** button; activating it appends "From: …" to Notes; switching
  back to a flight kind shows From's value again.
- The chip name of a flight contains "from SFO to JFK"; the reminder body is
  "10:05 · SFO → JFK".
- Review screen: each detail line is `getByRole('textbox', {name:
  'Confirmation number'})` with a button "Remove confirmation number"; a low
  line has the helper; removing a line moves focus as specified. Add a detail
  offers exactly the fixed labels not on screen, and with no detail the group
  holds only that button.
- The Notes string for: typed notes + two details; no notes + details; a
  detail with a multi-line value; a detail with an empty value (omitted).
- The summary strings above, verbatim.
