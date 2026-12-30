# Accessibility floor — Clean Calendar

_Written 2026-10-12 by the Lead Designer. This is the floor every user-facing
story is measured against, specific to this product; the generic floor is the
`design-system` skill's reference. Tests assert it (last section)._

## Contrast

- Body and chip text **≥ 4.5:1**; large text (≥ 24px regular or ≥ 19px bold)
  and the boundary of every interactive control **≥ 3:1**. Values for the
  chrome are tabulated in `tokens.md`; every default kind colour and its
  derived text colour in both themes in `kinds-palette.md` (minimum 4.99:1).
- **Chip text is derived, never stored** (`tokens.md`, "Chip text rule"), so a
  user-chosen kind colour always gets the better of `#1B1B1F` and `#FFFFFF`;
  the kind editor refuses to save a colour where even the better one is
  < 4.5:1. This is the mechanism that guarantees the floor against content the
  product does not author — test the mechanism (`domain/colour`), not a
  screenshot.
- Muted text (`--color-text-muted`) is used only for secondary text that is
  also conveyed elsewhere or is not required to operate the product (weekday
  headers are still 6.05:1).
- Grid lines (`--color-border`) are decorative and exempt; control boundaries
  use `--color-border-strong` (4.43:1 light, 5.7:1 dark).

## Focus

- Every interactive element shows the `:focus-visible` ring from `tokens.md`
  (2px `--color-focus`, 2px offset; doubled with a surface-colour gap on
  chips, swatches and filled buttons so it is ≥ 3:1 against whatever it sits
  on).
- Focus order follows visual order: top bar left to right, then the grid,
  then the open panel/sheet. The bottom nav on phone comes **after** the grid
  in DOM order (it is visually last).
- Focus is trapped only inside an open dialog, bottom sheet or the overlaying
  side panel (tablet); the docked desktop side panel does **not** trap —
  Tab moves from the panel back to the grid. On close, focus returns to the
  element that opened it (the chip, the cell, the button).
- After a route change (view switch, capture → confirm → calendar) focus
  moves to the new page's `<h1>` or, after saving a capture, to the new chip.

## Keyboard paths

The grid is a `role="grid"` with roving `tabindex`: one cell is tabbable, the
rest reachable by arrows. From anywhere in the app:

| Key | Action |
|---|---|
| `T` | go to today |
| `M` / `W` / `D` | switch view |
| `N` | new event on the focused day (or now, if none) — opens the sheet with Title focused |
| `C` | open capture |
| `L` | toggle the legend |
| `?` | show the shortcut list (a dialog) |
| `Escape` | close the topmost sheet/dialog/popover/legend |
| `Ctrl+Z` | Undo, while an undo toast is showing |

In the month grid (cell focused):

| Key | Action |
|---|---|
| `←` `→` | previous / next day |
| `↑` `↓` | same weekday, previous / next week |
| `Home` / `End` | first / last day of the row (Monday / Sunday) |
| `PageUp` / `PageDown` | previous / next month, keeping the day-of-month where possible |
| `Enter` or `Space` | open the day: on phone, show its list; on desktop, open Day view **if the cell has events**, else open the new-event sheet for that day |
| `Tab` | leaves the grid (chips inside the focused cell are reached with `Enter` then arrows in the day list/sheet, not by Tab — one tab stop for the whole grid) |

In the week/day time grid (slot focused):

| Key | Action |
|---|---|
| `↑` `↓` | previous / next 30-minute slot |
| `←` `→` | same time, previous / next day |
| `Enter` | new 1-hour event at the slot |
| `Shift+↓` while on a slot | extend the selected range by 30 min; `Enter` creates with that range |

With a chip focused (chips are buttons reached by arrowing within a cell's
day list, or with `Tab` once the cell's list is open):

| Key | Action |
|---|---|
| `Enter` / `Space` | open the event sheet |
| `Delete` / `Backspace` | delete (undo toast; series → edit-scope dialog) |
| `Alt+←/→/↑/↓` | move by one day (month) or 15 minutes / one day (week/day) |
| `Alt+Shift+↓/↑` | lengthen / shorten by 15 minutes |

Everything a pointer can do — move, resize, create by dragging a range — has a
keyboard path above or a field in the sheet. No action exists only on hover,
long-press or drag.

## Roles and names

| Element | Role | Accessible name |
|---|---|---|
| Period grid | `grid`, `aria-label` | "October 2026" / "Week of 13 October 2026" / "Tuesday 14 October 2026" |
| Weekday header | `columnheader` | "Monday" (visible "MON") |
| Day cell | `gridcell`, `aria-selected` on the focused day, `aria-current="date"` on today | "Tuesday 14 October, 3 events" (0 → "no events") |
| Time slot | `gridcell` | "Tuesday 14 October, 09:00" |
| Event chip | `button` | "Flight to Tokyo, Flights, 09:00 to 11:30" + ", repeats every Tuesday" (", repeats " + the rule's pattern sentence, no end, first letter lower-cased; `repeat-rules.md`) + ", reminder 30 minutes before" + ", captured" + ", saving" / ", not synced" as applicable; deleted kind → ", kind removed" |
| "+N more" | `button` | "2 more events on Tuesday 14 October" |
| Now line | none (`aria-hidden`) | the current time is available from the clock, not the grid |
| View switcher | `radiogroup` "View"; radios "Month", "Week", "Day" | |
| Sync status | `status` | the label text in `components.md` |
| Legend | `dialog` "Kind legend"; rows are `listitem` | "Movies, 4 events this month" |
| Kind swatch (editor) | `radio` in `radiogroup` "Light theme colour" / "Dark theme colour" | "Purple" (a plain-language name per palette default; custom → the hex) |
| Event sheet | `dialog`, `aria-labelledby` | "New event" / "Edit event: Flight to Tokyo" |
| Edit-scope dialog | `alertdialog` | "Change which events?" |
| Toast region | `status` (`polite`); error/conflict toasts `alert` | the toast text |
| Capture result summary | `status` | "Found 4 of 5 details. …" |
| Icon-only buttons | `button`, `aria-label` | "Previous month", "Close", "Delete Flight to Tokyo", "Remove screenshot" |

Colour is never the only carrier: kind → initial letter + name in the
accessible name; recurring/reminder → glyphs + name; confidence on the
confirm screen → glyph + helper text + focus order + status summary; sync
state → glyph + label; deleted kind → dashed border + `?`.

## Live regions

- One `role="status"` region for toasts and sync-state changes (polite).
- `role="alert"` for: conflict toast, failed-sync toast, alert strips in the
  sheet/capture/sign-in, the full-page error.
- The capture flow announces: "Reading what you shared…" (status), "Asking
  the assistant…" (status), then the confirm summary (status). The keyboard
  move/resize toasts announce the new time (status).
- Form validation errors are linked with `aria-describedby` and
  `aria-invalid`; on submit, focus moves to the first invalid field, which is
  the announcement.

## Targets

- Phone: **44×44px** minimum for everything tapped (`--size-touch`); the
  month cell, legend row, list row and bottom-nav tab are each a single
  target of that size or larger.
- Desktop: 24×24px minimum; buttons are 40px tall; chips in the month grid
  are 20px tall but their hit area is padded to 24px with no visual change.

## Motion

`prefers-reduced-motion: reduce` removes every transform transition and sets
`--duration-base` and `--duration-slow` to 0 (`tokens.md`). Spinners become
static. There is no autoplaying or looping motion anywhere in the product.

## Zoom and text

The layout works at 200% browser zoom (effectively the phone layout on a
laptop) and at 320px viewport width without horizontal scrolling. Nothing
sets `user-scalable=no`. All sizes are px in tokens but text sizes are
applied with `rem` in components (`--font-size-md` → `1rem`) so a user font
size preference scales the type.

## What tests assert

Component tests (Vitest + Testing Library):

- **Query by role and name only.** `getByRole('gridcell', {name: /Tuesday 14 October/})`,
  `getByRole('button', {name: /Flight to Tokyo, Flights/})`. A test that
  reaches for a test-id for a control the user can see is a design smell.
- **Keyboard paths directly.** `user.keyboard('{ArrowRight}')` from the focused
  cell and assert the new cell has focus and `aria-selected`; `N` opens the
  sheet with the Title input focused; `Escape` returns focus to the cell;
  `Delete` on a chip removes it and the toast with name "Undo" exists.
- **Chip text derivation.** `domain/colour`: for every default in
  `kinds-palette.md`, in both themes, the chosen text colour's contrast
  ≥ 4.5; for a fixed set of pathological hexes (`#808080`, `#7F7F7F`,
  `#FFFF00`, `#000080`) the function picks the higher one and reports the
  ratio to two decimals; the kind editor disables Save when it is < 4.5.
- **Tokens exist.** `src/styles/tokens.css` declares every property named in
  `tokens.md` on `:root`, and the dark block declares every `--color-*`
  (a test parses the file and diffs the two lists).
- **Names carry the markers.** A recurring event's chip name includes
  "repeats"; a captured event's includes "captured"; a deleted-kind event's
  includes "kind removed".
- **Live regions.** After a save, the status region contains the toast text;
  after a conflict, an element with `role="alert"` contains "edited elsewhere".

Integration (Playwright, the `integration` gate):

- **axe** (`@axe-core/playwright`) on: sign-in, walkthrough, month view with
  events in all eleven kinds in both colour schemes (`page.emulateMedia({colorScheme})`),
  week view with the sheet open, capture, confirm with a missing field, the
  edit-scope dialog. Zero violations at `wcag2a`, `wcag2aa`, `wcag21aa`.
- **Narrow viewport**: at 375×812 the page has no horizontal scroll, every
  bottom-nav tab's bounding box is ≥ 44×44, and the sheet opens as a bottom
  sheet.
- **Reduced motion**: with `reducedMotion: 'reduce'` the sheet's computed
  `transition-duration` is `0s`.
- **Focus return**: open a chip, Escape, expect `document.activeElement` to be
  that chip.

---

# v2 (2026-12-03)

_Added by the Lead Designer for the v2 plan. The floor above stands in full;
this part adds the control types v2 introduces and what v2 tests assert.
Details live with each component (`time-zones.md`, `repeat-rules.md`,
`kind-templates.md`, `kind-icons.md`, `components.md` "v2")._

## New control types

| Control | Pattern | Tab stops | Keys | Must not |
|---|---|---|---|---|
| **Zone combobox** | ARIA 1.2 editable combobox, list autocomplete: `input[role=combobox]` + `aria-expanded`, `aria-controls`, `aria-autocomplete="list"`, `aria-activedescendant`; popup `listbox` of `option`s in labelled `group`s | 1 | `↓`/`↑` open and move; `Enter` chooses; `Escape` closes the list only; `Tab` restores the old value and moves on; typing filters | let `Escape` with the list open close the sheet; let `Enter` submit the sheet; trap `Tab`; make an option active on focus alone; take a locked field (a repeating event, 2026-12-08) out of the tab order — it is `aria-disabled` and read-only, never `disabled`, and is described by its sentence |
| **Disclosure** (Time zone) | a `button` with `aria-expanded` and `aria-controls`; the region is `role="group"` with a label | 1 + its contents when open | `Enter`/`Space` toggle | hide a zone that differs from the device's (the button is `aria-disabled` when collapse is not allowed, never removed) |
| **Toggle-button group** (weekdays) | `role="group"` + label; each day a `button` with `aria-pressed` and a full-name `aria-label` | 7 | `Enter`/`Space` toggle | use a visible single letter as the only name ("T" twice); remove the locked day from the tab order (`aria-disabled`, not `disabled`) |
| **Icon radiogroup grid** | `role="radiogroup"` + label; cells `button[role=radio]` with `aria-checked`, roving `tabindex` | 1 | arrows in two dimensions, `Home`/`End`; focus selects | name a cell by its key or leave it unnamed — plain names only ("Plane") |
| **Detail line** | `<label>` + text input + icon-only Remove with `aria-label="Remove {label}"` | 2 per line | — | drop focus to `<body>` on Remove (it moves to the next line, the previous, or Add a detail) |
| **Add a detail** | a `button` with `aria-expanded` and `aria-controls`; the choices are `button`s in a `role="group"` "Choose a detail" | 1 + 1 per choice when open | `Enter`/`Space`; `Escape` in the group closes it | drop focus to `<body>` when a choice is made (it moves to the new line's input); be a `<select>`, which on Windows would add a line on an arrow key |
| **Native radios with a revealed input** (Repeat ends; Each month) | a `fieldset`/`legend` with native radios; the revealed input follows its radio in DOM order | 1 for the radios + 1 for the input | native | reveal an input above the radio that reveals it |
| **Stacked modal** (zone picker sheet — deferred 2026-12-08, `time-zones.md` "Layout"; Custom repeat; screenshot viewer) | `dialog`, `aria-modal="true"`, `aria-labelledby`, focus trapped | — | `Escape` closes the top one only | return focus anywhere but the control that opened it |
| **Checkbox list with a row action** (proposal list) | `<ul>`; each row a native checkbox "Include {title}" and a button "Review {title}" | 2 per row | native | make the row itself the only target |
| **Badge on a navigation control** (To review) | the count is part of the control's accessible name ("Capture, 3 to review"); the badge element is `aria-hidden` | — | — | announce the count through a live region on every sync |

## Focus order in the event form

The single source is `components.md`, "Event form (v2)", "Tab order". Stated
here because a test pins it: **`Tab` from the open kind list lands on the All
day switch; `Shift+Tab` lands on the Kind trigger.**

## Roles and names (v2 additions)

| Element | Role | Accessible name |
|---|---|---|
| Time zone disclosure | `button` (`aria-expanded`) | collapsed: "Time zone: Los Angeles · GMT-8"; expanded: "Time zone" |
| Zone fields | `combobox` | "Start time zone", "End time zone"; for a Flight kind "Departure time zone", "Arrival time zone" |
| Same-zone checkbox | `checkbox` | "Same time zone for start and end" |
| Zone picker sheet (phone; deferred 2026-12-08, not in the first build) | `dialog` | "Time zone" |
| Zone controls of a repeating event (2026-12-08) | `combobox`, `checkbox`, each `aria-disabled="true"` | names as above; description "A repeating event keeps its time zone." |
| Repeat | `combobox` (native select) | "Repeat" — options are the summary sentences |
| Repeat ends | `group` | "Repeat ends"; radios "Never", "On date", "After"; inputs "Repeat until", "Number of times" |
| Custom repeat | `dialog` | "Custom repeat"; "Interval" (`spinbutton`), "Unit" (`combobox`), group "Repeat on", group "Each month" |
| Weekday toggle | `button` (`aria-pressed`) | "Monday" … "Sunday" |
| Flight places | `textbox` | "From", "To" |
| Booking type | `combobox` (native select) | "Booking type" |
| Icon picker | `radiogroup` / `radio` | "Icon" / "No icon", "Plane", … |
| Details | `group` | "Details for the notes"; inputs named by their label; "Remove confirmation number"; "Add a detail"; inside it the `group` "Choose a detail" with a `button` per label |
| Event chip | `button` | order of parts in `components.md`, "Event chip (v2)" |
| Proposal list | `list`; `checkbox`, `button` per row | "Include Flight to New York", "Review Flight to New York" |
| Screenshot | `button`; `dialog`; `img` | "View screenshot"; "Screenshot"; alt "Screenshot this event was captured from" |
| Capture control with waiting proposals | `link`/`button` as v1 | "Capture, 3 to review" |

Colour is never the only carrier, v2 additions: kind → **icon shape** or
initial + name; a pressed weekday → `aria-pressed` + filled shape; a locked
weekday → `aria-disabled` + its helper sentence; a locked zone (a repeating
event, 2026-12-08) → `aria-disabled` + its sentence; a low or assumed zone →
glyph + helper; a proposal that needs a look → glyph + "Check this one".

## Live regions (v2 additions)

- The Custom repeat dialog's preview sentence is `role="status"`.
- The event form has one visually hidden `role="status"` for kind-change
  notices ("This was the event's Location.", "From (SFO) is kept but not
  shown for this kind.", "Added to notes.").
- The zone combobox announces nothing itself beyond what
  `aria-activedescendant` gives; the "no match" row is a `status`. The cap
  row ("Keep typing to narrow the list." / "Type a city or an offset to see
  more time zones.", `time-zones.md` "The cap", 2026-12-08) is
  `role="presentation"` and is not announced. The locked sentence is a
  description, not a live region.

## Targets (v2 additions)

Phone, all ≥ 44×44: each weekday toggle, each icon cell, each zone option row
(48px tall), a detail line's Remove, the proposal row's checkbox and Review,
every radio row in Repeat ends and Each month (the row is the label). Desktop:
weekday toggles 40×40, icon cells 44×44, zone option rows 40px.

## Contrast (v2 additions)

- A kind icon is a graphic: ≥ 3:1 is required and it always takes a colour
  already held to ≥ 4.5:1 (the derived chip text colour, or `--color-text`).
  It is never drawn in the kind colour on the page surface.
- Pressed weekday: `--color-primary-contrast` on `--color-primary`, 5.85:1 /
  8.91:1. Unpressed: `--color-text` with a `--color-border-strong` boundary.
- The day list's secondary line and all v2 helpers are `--color-text-muted`
  on `--color-surface` or `--color-surface-raised` (≥ 5.6:1).
- Warning-subtle backgrounds on zone and detail inputs are the same pairing
  the v1 confirm screen already uses.

## What v2 tests assert

Component tests, by role and name as above — the per-file lists are at the
foot of `time-zones.md`, `repeat-rules.md`, `kind-templates.md` and
`kind-icons.md`. Integration (Playwright):

- **The v1 audit gap:** open the event sheet, open the kind list, press
  `Tab` → the focused element is the switch "All day"; reopen, press
  `Shift+Tab` → the Kind trigger. In a real browser.
- **Whole-form traversal:** on a new timed event with the Time zone group
  expanded and a repeating rule, `Tab` from Title visits the controls in the
  order listed in `components.md` and reaches Save without leaving the sheet
  early (desktop docked panel: it then leaves to the grid, as v1).
- **axe**, zero violations at the v1 tags, on: the sheet with the Time zone
  group expanded and a zone list open; the Custom repeat dialog on unit week
  and unit month; the kind editor with the icon picker; a Flight event's
  sheet; the confirm screen with detail lines, one low; the proposal list —
  each in both colour schemes.
- **Narrow viewport (375×812):** the zone field opens the popup list with
  48px option rows (2026-12-08; "opens the picker sheet" returns with the
  deferred sheet's story);
  Custom repeat is a bottom sheet; weekday toggles and icon cells are
  ≥ 44×44; no horizontal scroll in any of them.
- **Escape layering:** with a zone list open, one `Escape` closes the list
  and the sheet is still open; with Custom repeat open, one `Escape` closes
  it and the sheet is still open.
- **CSP:** rendering every kind icon raises no violation
  (`securitypolicyviolation` listener, as the existing CSP spec does).
