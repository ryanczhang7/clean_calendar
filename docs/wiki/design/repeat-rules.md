# Repeat rules — Clean Calendar (v2)

_Written 2026-12-03 by the Lead Designer for the v2 plan. Working assumption
from the PO: recurrence is a structured rule equal to Google Calendar's
"Custom" recurrence — every N days/weeks/months/years; chosen weekdays for
weekly; monthly on a day-of-month or on the nth/last weekday; ends never, on a
date, or after N occurrences — and v1's rules (none/daily/weekly/yearly with an
optional end date) remain valid. Supersedes field 7 of the v1 event sheet in
`components.md`._

## Decisions in one place

1. The Repeat field stays a **native `<select>`** with presets plus
   "Custom…"; its option labels are the rule's summary sentence.
2. "Custom…" opens a **Custom repeat** dialog holding the *pattern* only:
   interval, unit, weekdays (weekly), monthly mode.
3. **How the series ends stays in the form**, under the select, for presets
   and custom rules alike — one place, three choices (Never / On date /
   After N). This departs from Google, which hides the end inside its custom
   dialog; it is kept here because v1 already lets a preset carry an end
   date, and one Ends control is easier to find than two.
4. **Every rule is anchored to the event's start.** The start's weekday is
   always one of a weekly rule's days; a monthly rule's day or nth-weekday and
   a yearly rule's date are read from the start. The UI never lets a rule
   exclude its own first occurrence.
5. One **summary sentence** grammar (below) feeds the select's option labels,
   the helper under the select, the dialog's live preview and the chip's
   accessible name.

## The Repeat select

Fieldset "Repeat" (as v1), a `<select aria-label="Repeat">`. Options, in
order, for a start of Tuesday 13 October 2026:

| Value | Label | Rule |
|---|---|---|
| `none` | Does not repeat | — |
| `daily` | Every day | every 1 day |
| `weekly` | Every Tuesday | every 1 week on the start's weekday |
| `monthly` | Every month on day 13 | every 1 month on the start's day-of-month |
| `yearly` | Every year on 13 October | every 1 year on the start's date |
| `weekdays` | Every weekday | every 1 week on Monday–Friday. Offered only when the start is a Monday–Friday. |
| `current` | *(the current rule's pattern summary)* | present only when the event's rule is none of the above, e.g. "Every 2 weeks on Monday and Thursday"; it is the selected option |
| `custom` | Custom… | opens the dialog |

- The labels re-render when the Start date changes.
- v1's labels "Daily", "Weekly", "Yearly" are **superseded** by the summary
  sentences above; the v1 helper text under the select ("Every Tuesday") is
  superseded by the summary line below, which now also carries the end.
- Choosing **Custom…** opens the dialog prefilled from the current rule (or
  "every 1 week on the start's weekday" from Does not repeat). **Done**
  applies the pattern: if it equals a preset the select shows that preset,
  otherwise the `current` option. **Cancel**/Escape leaves the rule and the
  select's value exactly as they were. Either way focus returns to the select.
- To edit a custom rule again, choose Custom… again (it is always the last
  option). No separate Edit button.

Under the select, while the event repeats:

- **Summary line** — a `<p>` the select is `aria-describedby`: the full
  sentence including the end, e.g. "Every 2 weeks on Monday and Thursday,
  until 31 Mar 2027".
- **Skips helper** (14px muted, only when it applies): monthly on day 29, 30
  or 31 → "Months without a day {d} are skipped."; yearly on 29 February →
  "Years without 29 February are skipped."
- **Ends** — fieldset with visible legend "Ends" and `aria-label="Repeat
  ends"` (v1 naming, kept: the Ends row of the form owns "Ends"). Three native
  radios sharing one name, each on its own row:
  1. "Never"
  2. "On date" — followed, while selected, by a date input
     `aria-label="Repeat until"` (v1 name kept). Default when first selected:
     the start date plus 1 month (weekly/daily), 1 year (monthly), 5 years
     (yearly).
  3. "After" — followed, while selected, by a number input
     `aria-label="Number of times"` (`inputmode="numeric"`, min 1, max 999,
     width 72px, default 10) and the static word "times" ("time" when 1).
  The radios are one Tab stop (native arrow-key behaviour); the revealed
  input is the next Tab stop.

Editing or deleting an occurrence of a series still goes through the
edit-scope dialog; "This event only" hides the Repeat field's controls behind
the static line "Part of a series: {summary}" (the rule belongs to the
series).

### When the Start date moves

| Rule | Effect |
|---|---|
| weekly | the old start weekday is removed from the set and the new one added (a one-day rule simply follows the start; "Monday and Thursday" started on Monday and moved to Tuesday becomes "Tuesday and Thursday") |
| monthly, on day | the day becomes the new start's day-of-month |
| monthly, nth weekday | becomes the new start's own nth weekday; "last" is kept only if the new start is also the last such weekday of its month |
| yearly | the date becomes the new start's |
| daily | no change |

The summary line updates at once; that is the only notice.

## Custom repeat dialog

A `Dialog` primitive (`<dialog>`, modal, focus-trapped), title "Custom
repeat" (`<h2>`, `aria-labelledby`). Desktop/tablet: 400px centred over the
scrim (it sits above the docked panel). Phone: a bottom sheet stacked on the
event sheet, height fits its content up to `92dvh`, actions full-width and
stacked with **Done** on top.

Contents, in DOM and Tab order:

1. **Repeat every** — a group (`role="group"`, `aria-label="Repeat every"`)
   on one row: visible text "Repeat every", a number input
   `aria-label="Interval"` (`inputmode="numeric"`, min 1, max 99, default 1,
   width 72px), and a `<select aria-label="Unit">` with options "day", "week",
   "month", "year" — pluralised to "days", "weeks", "months", "years" while
   the interval is not 1. Initial focus is on the Interval input, its text
   selected.
2. **Repeat on** — rendered only for unit *week*. A **weekday toggle group**:
   `role="group"`, `aria-label="Repeat on"`, seven `<button type="button">`
   in Monday-first order (the grid's week start), visible text "M", "T", "W",
   "T", "F", "S", "S", each with `aria-label` the full day name and
   `aria-pressed`. Each button is its own Tab stop (seven stops; plain toggle
   buttons, no roving index — simpler, and Space/Enter toggle as buttons do).
   - Pressed: `--color-primary` fill, `--color-primary-contrast` text.
     Unpressed: 1px `--color-border-strong`, `--color-text`. Hover: 8% tint.
     Focus-visible: the doubled ring (it can sit on a filled button).
   - Size: 40×40px circles (`--radius-full`) on desktop, 4px gap; on phone
     44×44px with a 2px gap (7 × 44 + 6 × 2 = 320px, fits the 328px content
     width at 360px). Below 360px the row **wraps**; the buttons never shrink
     under 44px.
   - **The start's weekday is pressed and locked**: `aria-disabled="true"`,
     still focusable, activating it does nothing, and the group is
     `aria-describedby` a 14px muted helper "Always includes {Tuesday}, the
     day this event starts." It keeps the pressed look at full opacity (it is
     a fact, not an unavailable control).
3. **Monthly on** — rendered only for unit *month*. A fieldset, legend
   "Each month", native radios:
   - "On day {d}" → "On day 13"
   - "On the {ordinal} {weekday}" → "On the second Tuesday" — offered when the
     start is the first to fourth such weekday of its month
   - "On the last {weekday}" → "On the last Tuesday" — offered when the start
     is the last such weekday of its month (so a start on the fourth and last
     Tuesday offers both; a start on a fifth offers only "last")
   Default: "On day {d}". Ordinals: first, second, third, fourth.
4. Unit *day* and *year* render nothing extra.
5. **Preview** — a `<p role="status">` (polite): the pattern summary for the
   dialog's current values, e.g. "Every 2 weeks on Monday and Thursday". It
   does not include the end (that lives in the form). Followed by the skips
   helper when it applies.
6. Actions: **Done** (primary) and **Cancel** (ghost). Enter in a number
   input activates Done.

States: default; hover/focus/active per primitive; disabled — the locked
weekday only; loading — none (nothing is written until the event is saved);
empty — cannot be empty (defaults); error — the Interval field, below.

## Validation

| Where | Condition | Message | Behaviour |
|---|---|---|---|
| Interval | empty, not a whole number, < 1 or > 99 | "Enter a number from 1 to 99." | field error; Done moves focus to it and does not close |
| Number of times | empty, not a whole number, < 1 or > 999 | "Enter a number from 1 to 999." | field error; the event's Save moves focus to it |
| Repeat until | before the event's start date | "The series must end after it starts." (v1 copy, kept) | as v1 |
| Repeat until | empty while "On date" is selected | "Pick the date the series ends." | field error on Save |

Field errors use the Input primitive's error state (`aria-invalid`,
`aria-describedby`). There is no "pick at least one day" error: the locked
start weekday makes an empty set impossible.

## Summary sentence

```
summary  := pattern [end]
pattern  := daily | weekly | monthly | yearly
daily    := "Every day"                         (n = 1)
          | "Every {n} days"
weekly   := "Every {day}"                       (n = 1, exactly one day)
          | "Every weekday"                     (n = 1, exactly Monday–Friday)
          | "Every day"                         (n = 1, all seven days)
          | "Every week on {days}"              (n = 1, otherwise)
          | "Every {n} weeks on {days}"         (n > 1)
monthly  := ("Every month" | "Every {n} months") " on " monthpart
monthpart:= "day {d}" | "the {ordinal} {day}" | "the last {day}"
yearly   := ("Every year" | "Every {n} years") " on {d MMMM}"
days     := full day names in Monday-first order, joined "a and b" /
            "a, b and c"; exactly Monday–Friday with n > 1 → "weekdays";
            all seven with n > 1 → "every day"
end      := ""                                   (never)
          | ", until {d MMM yyyy}"
          | ", {n} times"   ("1 time")
```

The sentence is English only, and so are its weekday and month names, as v1's
helper text is; it does not follow the device locale. Localising it would be
its own decision. (Owner, 2026-12-10, CAL-131 PO decision 2; this replaces the
earlier line here saying the names follow the device locale.)

| Rule | Sentence |
|---|---|
| every day | Every day |
| every 3 days, 10 times | Every 3 days, 10 times |
| weekly on Tuesday | Every Tuesday |
| weekly on Monday–Friday | Every weekday |
| weekly on Monday and Thursday | Every week on Monday and Thursday |
| every 2 weeks on Monday, Wednesday and Friday, until 31 Mar 2027 | Every 2 weeks on Monday, Wednesday and Friday, until 31 Mar 2027 |
| every 2 weeks on Monday–Friday | Every 2 weeks on weekdays |
| monthly on day 15 | Every month on day 15 |
| monthly on the third Tuesday | Every month on the third Tuesday |
| every 3 months on the last Friday, 4 times | Every 3 months on the last Friday, 4 times |
| yearly on 14 October | Every year on 14 October |
| every 4 years on 29 February | Every 4 years on 29 February |

The three v1 sentences ("Every day", "Every Tuesday", "Every year on 14
October") are unchanged by this grammar.

**Chip accessible name.** v1's ", repeats daily/weekly/yearly" is superseded
by ", repeats " + the **pattern** with its first letter lower-cased and no
end: ", repeats every Tuesday", ", repeats every 2 weeks on Monday and
Thursday". The name still contains "repeats" (the assertion in
`accessibility.md` stands). The repeat glyph on the chip is unchanged.

## Phone

- The select is the platform's native picker.
- The dialog is a bottom sheet (above); the number inputs bring up the numeric
  keypad; the sheet uses `dvh` so Done stays above the keyboard.
- Every radio row and the "After … times" row is at least 44px tall, the
  whole row being the label.
- Weekday toggles as sized above.

## What tests assert

- Option labels for a given start, by role and name:
  `getByRole('option', {name: 'Every month on day 13'})` (start 13 Oct 2026); "Every weekday" is
  absent for a Saturday start.
- The summary function over the table above, verbatim.
- Choosing Custom…, setting 2 / week / pressing Thursday, Done → the select's
  value is the `current` option named "Every 2 weeks on Tuesday and Thursday";
  Cancel leaves the previous value; focus is back on the select both times.
- `getByRole('button', {name: 'Tuesday', pressed: true})` has
  `aria-disabled="true"` for a Tuesday start and stays pressed when activated.
- Month unit: a start on 27 Oct 2026 (fourth and last Tuesday) offers three
  radios; a start on 29 Sep 2026 (fifth Tuesday) offers "On day 29" and "On
  the last Tuesday" only.
- Moving Start from Monday to Tuesday turns "Monday and Thursday" into
  "Tuesday and Thursday".
- Interval "0" → the error text, focus on Interval, dialog still open.
- At 375px the dialog renders as a bottom sheet and each weekday toggle's
  bounding box is ≥ 44×44.
