# Kind icons — Clean Calendar (v2)

_Written 2026-12-03 by the Lead Designer for the v2 plan. Supersedes the
"initial letter in the 16px slot" rule of `kinds-palette.md` and the last
sentence of `tokens.md`, "Iconography", for any kind that has an icon. A kind
with no icon keeps its initial letter exactly as in v1._

## The set

**Lucide** (lucide.dev), licence **ISC**; a part of the set descends from
Feather and carries Feather's **MIT** notice. Both are permissive and allow
embedding and modification; both require the copyright and permission notice
to travel with the copies.

Why this set: it is drawn on a 24px grid as stroke-only outlines in
`currentColor`, which is the style `tokens.md` already fixes (outline,
`currentColor`); every icon is a handful of `<path>`/`<circle>`/`<rect>`
elements with no fills, masks or embedded styles, so it embeds as **inline
SVG rendered by the app's own script** — no icon font, no sprite fetched from
another origin, no `<style>` element, nothing the site's CSP
(`script-src 'self'; style-src 'self'; img-src 'self' data:`) has to be
loosened for.

How it is embedded (the constraint the design depends on; the mechanism is
the PO's/`stack.md`'s call):

- Only the icons listed below are shipped, as path data in the app's own
  source, each under **our stable key**. The key is what is stored on a kind;
  the Lucide name is provenance only. Lucide has renamed icons between
  releases (`home` → `house`, `palmtree` → `tree-palm`), so a stored key must
  not be an upstream name that can move.
- The licence text ships with them (a third-party notices file and a header
  on the icon module).
- **Checked against a pinned release (CAL-144, 2026-12-16):** every upstream
  name in the table exists in `lucide-static@1.93.0` (npm registry,
  integrity
  `sha512-8DDSwY2UG8jX19WMYLoLbpKphvJiRDcTua4E6S/vk6/HeMh6HupR49I5+UwYzIHvzS54Uoj+m719+O3cwzv09w==`),
  so no name was substituted and the table is unchanged. The path data in
  `src/kinds/icons.ts` and the licence text in
  `public/third-party-licences.txt` are that release's. One attribute is not
  copied, by the owner's decision: the `fill="currentColor"` on `bike`'s
  circle `cx="16" cy="5" r="1"` (at that radius the stroke alone covers the
  disc). The **keys** stay ours; a later re-vendoring repeats this check.

## The icons (40)

`key` — plain name (the accessible name in the picker) — Lucide name.

| Group | Icons |
|---|---|
| Travel | `plane` — Plane — `plane` · `bed` — Bed — `bed-double` · `train` — Train — `train-front` · `car` — Car — `car` · `bus` — Bus — `bus` · `ship` — Ship — `ship` · `luggage` — Suitcase — `luggage` · `map-pin` — Map pin — `map-pin` · `tent` — Tent — `tent` · `mountain` — Mountain — `mountain` |
| Going out | `clapperboard` — Clapperboard — `clapperboard` · `ticket` — Ticket — `ticket` · `utensils` — Fork and knife — `utensils` · `coffee` — Coffee cup — `coffee` · `wine` — Wine glass — `wine` · `music` — Music note — `music` · `theater` — Theatre masks — `drama` · `trophy` — Trophy — `trophy` · `gamepad` — Game controller — `gamepad-2` · `ferris-wheel` — Ferris wheel — `ferris-wheel` |
| People | `cake` — Cake — `cake` · `gift` — Gift — `gift` · `users` — People — `users` · `heart` — Heart — `heart` · `party` — Party popper — `party-popper` · `baby` — Baby — `baby` · `paw` — Paw print — `paw-print` · `phone` — Phone — `phone` |
| Health and sport | `dumbbell` — Dumbbell — `dumbbell` · `stethoscope` — Stethoscope — `stethoscope` · `pill` — Pill — `pill` · `scissors` — Scissors — `scissors` · `bike` — Bicycle — `bike` · `footprints` — Footprints — `footprints` |
| Work and home | `briefcase` — Briefcase — `briefcase` · `video` — Video camera — `video` · `graduation` — Graduation cap — `graduation-cap` · `book` — Open book — `book-open` · `house` — House — `house` · `wrench` — Wrench — `wrench` |

The picker's order is this table's order, left to right, top to bottom.

## Defaults for the eleven seeded kinds

| # | Kind | Icon key | Why this one |
|---|---|---|---|
| 1 | Movies | `clapperboard` | unmistakable at 16px; film-strip icons turn to noise at that size |
| 2 | Entertainment | `ticket` | covers mini golf, games, theme parks without naming one |
| 3 | Flights | `plane` | |
| 4 | Hotel stays | `bed` | a bed, not a building: distinct from `house` and from Work's `briefcase` |
| 5 | Other travel | `train` | the brief's own example ("trains, etc.") |
| 6 | Restaurant reservations | `utensils` | |
| 7 | Birthdays | `cake` | |
| 8 | Gym | `dumbbell` | |
| 9 | Work / meetings | `briefcase` | |
| 10 | Appointments | `stethoscope` | the brief's examples are doctor and dentist |
| 11 | Social / personal | `users` | |

The eleven were chosen to differ in outline, not only in detail, so they
stay apart at 16px. That has **not** been checked on a real screen; the icon
story's review does it, in both themes, at the month-chip size.

## Drawing rules

- Source viewBox `0 0 24 24`; `fill="none"`, `stroke="currentColor"`,
  round caps and joins; `aria-hidden="true"` and `focusable="false"` always —
  an icon never carries the meaning alone, the kind's **name** is in every
  accessible name that involves it.
- No fills, with one thing to know (2026-12-16, CAL-144): upstream draws
  the bicycle's head dot as a small circle with a fill, and our copy drops
  that fill; at our stroke widths the stroke alone covers the dot, so it
  still draws solid.
- **16px** (chips, kind picker options, legend swatch):
  `stroke-width="2.25"` in viewBox units = 1.5px drawn.
- **20px** (kind editor picker, kind list rows): `stroke-width="2.1"` =
  1.75px drawn, matching the chrome icons in `tokens.md`.
- Colour is whatever text colour the icon sits beside:
  - on a **filled** chip or block: the derived chip text colour — already
    ≥ 4.5:1 against the kind colour by the chip text rule, above the 3:1 a
    graphic needs;
  - on a **timed month chip** (grid text beside a 6px colour dot):
    `--color-text`. The dot stays the colour carrier; the icon is **not**
    tinted with the kind colour, because a kind colour is only *warned*, not
    refused, below 3:1 against the surface;
  - in the legend, picker options and kind list: `--color-text`.
- The neutral chip of a deleted kind keeps `?` in the slot (no icon).

## On a chip, by density

The icon takes the existing 16px leading slot; nothing else on the chip moves.

| Surface | Chip height | Icon |
|---|---|---|
| Month chip, desktop/tablet | 20px (hit area 24px, unchanged) | 16px in the slot, vertically centred; 4px gap to the dot (timed) or the title (all-day) |
| Month, phone | dots | none — unchanged |
| Week/day block ≥ 20px tall | 20px and up | 16px, top-aligned with the title's first line |
| Week/day block whose inner width is < 56px (three or more overlapping in a week column) | — | the slot is **dropped**; the title gets the width. The kind is still in the name and the colour. |
| Multi-day bar | 20px | once, at the left, and again at the start of each new row with the repeated title |
| Day list row (phone) | 56px row | 16px in the slot, as the month chip |

The contrast and size floors in `accessibility.md` are untouched: chip text
is still 12px/500 at ≥ 4.5:1, the chip's hit area is still ≥ 24px (desktop)
and its row ≥ 44px (phone), and the icon is decorative to assistive
technology.

**Colour is still never the only carrier.** v1 used the initial letter for
that; v2 uses the icon's shape where a kind has one and the initial where it
does not. Two kinds sharing an icon is allowed and warned about (below), as
two kinds sharing an initial was.

## Elsewhere

- **Kind picker** (event form): trigger and options show swatch (16px circle),
  then the 16px icon (or initial), then the name.
- **Legend** rows and the **kinds page** rows: swatch, 16px icon (20px on the
  kinds page), name.
- **Kind editor preview chips**: render the chosen icon live in both themes.

## The picker in the kind editor

A new field **Icon**, after **Booking type** and before the colour rows.

- A visible label "Icon" (`<span id>`), then a
  `role="radiogroup"` `aria-labelledby` it, laid out as a **6-column grid** of
  44×44px cells (4px gap; 284px wide, fits the 328px phone content width and
  the 352px dialog). 41 radios: **No icon** first, then the 40 icons in table
  order — 7 rows.
- Each cell is a `<button type="button" role="radio">` with `aria-checked`
  and `aria-label` the plain name ("Plane"); the first is "No icon" and shows
  the kind's current initial letter at 16px/500 so the choice is visible.
  The glyph is drawn at 20px.
- Unselected: transparent, `--color-text`. Hover: `--color-surface-sunken`.
  Selected: `--color-primary-subtle` background and a 2px `--color-primary`
  border, `aria-checked="true"`. Focus-visible: the standard ring. Active:
  12% tint.
- **Keyboard:** one Tab stop (roving `tabindex`, on the checked radio).
  `←`/`→` previous/next, wrapping across rows and at the ends; `↑`/`↓` same
  column in the previous/next row (stops at the first/last row); `Home`/`End`
  first/last. Moving focus **selects** (radio semantics). `Space` selects the
  focused radio if it is somehow not checked.
- The grid shows in full; it does not scroll on its own and there is no
  search (41 cells). The editor's body scrolls.
- A new kind starts with "No icon".
- **Warning, not an error**, under the grid when another live kind already
  uses the chosen icon: "{Other} also uses this icon." (14px, warning glyph,
  `aria-describedby` on the radiogroup). The v1 same-initial warning now
  applies only between kinds that have **no** icon.

States: default; hover/focus/active as above; disabled — none; loading —
none (icons are in the bundle); empty — "No icon"; error — a stored key the
app does not know (a newer client wrote it) renders as "No icon" on chips and
leaves the stored key untouched unless the user picks another.

## What tests assert

- Every key in the table resolves to an icon component that renders an
  `<svg>` with `aria-hidden="true"`, `viewBox="0 0 24 24"`,
  `stroke="currentColor"` and no `fill` other than `none`; no rendered icon
  contains a `<style>`, `<image>`, `<use href>` to another document, or an
  `href`/`src` at all.
- The eleven defaults map as tabled.
- A chip for a kind with an icon contains that svg and not the initial; with
  no icon, the initial; a deleted kind, `?`.
- The chip's accessible name is unchanged by the icon.
- `getByRole('radiogroup', {name: 'Icon'})` has 41 radios; arrow keys move
  and select as specified; `getByRole('radio', {name: 'Plane'})`.
- The duplicate-icon warning text.
- e2e (`e2e/csp.spec.ts` territory): the month view with all eleven default
  kinds raises no CSP violation, and axe stays at zero violations in both
  colour schemes.
- At 375px each picker cell's bounding box is ≥ 44×44.
