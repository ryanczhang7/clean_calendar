# Voice — Clean Calendar

_Written 2026-10-12 by the Lead Designer. Short on purpose: one user, and the
copy below is the copy, not a style to interpret. When a story needs a string
that is not here, write it in this voice and add it here._

## Tone

Plain, brief, second person, present tense. The app talks the way a
competent assistant would in a one-line note: says what happened, says what
to do next, and stops. No exclamation marks, no "Oops", no "Awesome". Never
blames the user ("invalid input"); says what the app needs ("Give the event
a title."). Sentences end with a full stop; button labels do not. Title Case
is not used — only the first word of a label or title is capitalised.

## Naming

| Say | Not | Why |
|---|---|---|
| **kind** | category, type, tag, label, colour | the brief's word; a kind is a named colour, and "colour" would make the colour the thing instead of the kind |
| **capture** | import, scan, AI, parse | the brief's word; it is what the user does, not what the model does |
| **the assistant** | Gemini, the AI, the model | the capture screen names the thing that reads the text without naming a vendor the owner may swap |
| **event** | appointment, entry, item | "Appointments" is a kind |
| **series** / **this event only** | recurring instance, occurrence | what the user sees; "occurrence" is a code word |
| **reminder** | notification, alert | a reminder is the thing set on the event; "notification" is only used for the browser permission |
| **sync** / **synced** / **couldn't sync** | upload, push, save to cloud | |
| **Kind removed** | deleted kind, unknown kind, (none) | what the neutral chip's legend row and sheet field say |
| **Today**, **Month**, **Week**, **Day**, **Legend**, **Capture**, **Add** | | the fixed names of the navigation controls |

Dates and times follow the device locale; relative words are limited to
"today", "tomorrow" and "yesterday" in toasts and summaries.

## Error-message style

`<what happened>. <what to do>.` — two short sentences, the second one
actionable, no codes. Examples:

- "Give the event a title."
- "End must be after start."
- "Couldn't save. Try again." (the event sheet, when a write is refused; CAL-012)
- "You already have a kind called Gym."
- "Text would be hard to read. Try a darker shade."
- "Couldn't read that. Try pasting the text instead."
- "1 change couldn't sync. Retry or discard it."
- "Capture needs a connection. Your other changes are saved and will sync."
- "This calendar belongs to another account. Sign out and try the right one."
- "Can't open the calendar. Reload to try again."

## Fixed copy

**Sign-in screen**

- Heading: "Clean Calendar"
- Line: "Your calendar, with every event coloured by what it is."
- Button: "Sign in with Google"
- Footnote: "One account, yours only."

**Kinds walkthrough**

- Title: "Your event kinds"
- Line: "Every event gets a kind, and the kind decides its colour. Rename,
  recolour or remove these, or add your own. You can change them later."
- Buttons: "Add kind", "Done, show my calendar"

**Empty month** (card over the grid)

- Title: "Nothing this month"
- Line: "Share a booking email to the app, or paste it here, and it becomes
  an event."
- Primary action: "Capture a booking"
- Secondary link: "or add an event"

**Empty day list** (phone): "No events on Tue 14 Oct" · button "Add"

**Capture screen**

- Title: "Capture"
- Paste box label: "Booking email or text"
- Paste box placeholder: "Paste the confirmation email, or any text with a
  date in it."
- Drop zone: "Choose a screenshot" · desktop adds "or drop one here"
- Button: "Propose event"
- Sharing in: "Reading what you shared…"
- Working: "Asking the assistant… usually takes a few seconds."
- Offline: "Capture needs a connection. Your other changes are saved and
  will sync."
- Paste button: "Paste" (CAL-020)
- Thumbnail alt text: "Screenshot preview" · remove button: "Remove
  screenshot" (CAL-020)
- Both text and a screenshot present: "Only the screenshot will be sent."
  (CAL-020)
- While working, beside the status line: "Cancel"; on the error strip:
  "Retry" (CAL-020)
- Too large after shrinking: "That screenshot is too large, even after
  shrinking it. Try cropping it." (CAL-020)

**Confirm screen**

- Title: "Check the details"
- Summary: "Found {n} of {total} details." + when applicable " Check {low
  fields} and add {missing fields}." e.g. "Found 4 of 5 details. Check the
  kind and add the end time."
- Low-confidence helper: "Not sure about this — check it"
- Missing helper: "Not found in the text — add it"
- Field names in the summary carry the article: "the title", "the kind",
  "the start time", "the end time", "the location" (all-day: "the start
  date", "the end date"); lists join as "a and b" / "a, b and c". Summary
  with only low fields: " Check {low fields}."; only missing: " Add {missing
  fields}." (CAL-021)
- Save blocked (Title or Start empty), described to screen readers: "Add
  {fields} to save." - "Add the title to save.", "Add the title and the
  start time to save." (CAL-021)
- Nothing found: "Couldn't find event details. Fill them in, or try a clearer
  screenshot."
- Buttons: "Save event", "Discard"
- Collapsed source: "Show what was captured" / "Hide what was captured"
- Opened with nothing to confirm (a reload, a typed URL): "Nothing to
  confirm. Start from Capture." with "Capture" linking to `/capture` (CAL-020)
- After save (toast): "Added {title} · View"

**Notification permission**

- Title: "Get reminders on this device"
- Line: "Allow notifications so reminders can reach you when the app is
  closed."
- Laptop addendum: "Reminders are only reliable on your phone when the app is
  closed."
- Buttons: "Allow notifications", "Not now"
- Denied: "Notifications are blocked for this site. Turn them on in your
  browser's site settings to get reminders here."
- Allowed (Settings → Notifications only, CAL-027): "Notifications are on for
  this device."

**Sync status** (labels): "Synced" · "Syncing {n} changes" ("Syncing 1
change") · "Offline — changes will sync later" · "{n} changes couldn't sync"

**Toasts**

| Event | Copy | Action |
|---|---|---|
| Delete event | "Deleted {title}" | Undo |
| Delete series | "Deleted {title} and all its occurrences" | Undo |
| Move (drag or keyboard) | "Moved to {Tue 14 Oct, 10:00}" | Undo |
| Resize | "Now ends at {11:30}" | Undo |
| Conflict (server copy newer) | "Edited elsewhere; your change to {field} was not applied." | Redo |
| Sync failed (4xx) | "{title} couldn't sync." | Retry |
| Back online, drained | "Back online. {n} changes synced." ("Back online. 1 change synced.") | — |
| Kind deleted | "Deleted the kind {name}. Its events now show as Kind removed." | — |
| Capture saved | "Added {title}" | View |
| Capture saved, screenshot not kept | "Added {title}. Couldn't keep the screenshot." | View |
| New version (service worker updated) | "A new version is ready." | Reload |

"Capture saved, screenshot not kept" (CAL-151) replaces "Added {title}" when
an image capture's event is saved and its screenshot could not be kept
(upload refused, no connection, or the link to the job failed): one string
for every cause, tone `status` (the polite region, not an alert: the event
is saved and there is nothing to do), View going where "Added {title}"'s
View goes, 10 s, no Retry. It shows only after "Added {title}" has been
shown, and still shows if that toast has already gone.

The `{field}` in the conflict toast is the plain field name: "title",
"start time", "end time", "all day", "location", "departure place", "notes",
"kind", "repeat", "reminder"; for a kind: "name", "colour", "order" (CAL-015
PO decision 8). "departure place" is a flight's From, the word its summary
name already uses ("the departure place"); a flight's To is stored as the
location and reads "location" (CAL-139 PO decision 6, accepted by the owner
2026-12-17; added by the Lead PO on that decision, built by CAL-173).
Several fields: "your changes to title and location were not applied."; three
or more: "title, start time and notes".

**Dialogs**

- Edit scope: "Change which events?" / "Delete which events?" — "This event
  only" / "All events in the series" — Cancel / Save (Delete)
- Discard changes: "Discard changes?" — "You've edited this event." — "Keep
  editing" / "Discard"
- Delete kind: "Delete the kind {name}?" — "{n} events keep their details
  and show as Kind removed. You can't undo this." — Cancel / Delete
- Shortcuts (`?`): "Keyboard shortcuts" — the table in `accessibility.md`

**Event form**: "The series must end after it starts." (Repeat, Ends on date)

**Not found** (unknown route): heading "Nothing here" · link "Go to today"

**Legend**: title "Kind legend" · row "{name}" · link "Manage kinds" ·
empty "No kinds. Add one." with "Add". (Per-kind counts and the "Kind removed"
row are cut from v1 by the PO, 2026-10-12; see `components.md`, PO decisions.)

## Concerns for the PO

- The conflict toast's copy is quoted from `architecture.md` and kept
  verbatim so the test for the conflict rule and the UI agree; if the PO
  rewords one, reword both.
- "Done, show my calendar" is the one button label with a comma; it is
  deliberate (the owner chose the walkthrough over landing on the calendar,
  so the button names the reward). A story may shorten it to "Show my
  calendar" if it wraps at 360px — both are acceptable; record which.

---

# v2 (2026-12-03)

_Added by the Lead Designer for the v2 plan. The tone and the v1 copy stand
except where a line here says "supersedes"._

## Naming (v2 additions)

| Say | Not | Why |
|---|---|---|
| **booking type** | template, type, category | what a kind's `template` is called in the product; "type" alone collides with "kind" |
| **time zone**; **your time** | TZ, timezone, local time, device time | "your time" is the device's zone, said the way the owner would |
| **{City} time** | PST, JST, abbreviations | abbreviations are ambiguous (CST, IST) and change with daylight saving |
| **From** / **To** | origin, destination, departure airport | the words on a boarding pass |
| **details** (for the notes) | metadata, extras, attributes | |
| **To review** | inbox, queue, pending | what the owner does with them |
| **screenshot** | image, attachment, source | the brief's word; "attachments" is a non-goal |
| **times** (a series ending "after 10 times") | occurrences | `voice.md` v1 already rules out "occurrence" |

Offsets are written as the browser gives them: "GMT-8", "GMT+5:30", "GMT".
A route is "{from} → {to}" with the arrow U+2192 and a space each side.

## Fixed copy (v2)

**Time zone** (`time-zones.md`)

- Disclosure, collapsed: "Time zone: {City} · {offset}"; expanded: "Time zone"
- Labels: "Start time zone", "End time zone"; Flight: "Departure time zone",
  "Arrival time zone"
- Checkbox: "Same time zone for start and end"
- Row helper: "{HH:mm} your time" / "{HH:mm} {EEE d MMM} your time"
- Length: "Lasts {h} h {m} min" ("Lasts 45 min", "Lasts 2 h", "Lasts 1 day 3 h")
- List groups: "Your time zone", "Recent" (deferred 2026-12-08, with the
  phone picker sheet), "All time zones"
- Too many results: "Keep typing to narrow the list."; with nothing typed
  (2026-12-08): "Type a city or an offset to see more time zones."
- A repeating event (2026-12-08): "A repeating event keeps its time zone."
- No match: "No time zone matches “{query}”. Try a city or an offset like
  GMT+9."
- Unknown stored zone: "This device doesn't know this time zone. Pick
  another."
- Review screen, zone not found on a flight: "Not found in the text — using
  your time zone"
- Summary names: "the time zone", "the departure time zone", "the arrival
  time zone"
- Calendar secondary line and chip name: "{HH:mm} {City} time"

**Repeat** (`repeat-rules.md`)

- Options: "Does not repeat", then the summary sentences ("Every day",
  "Every Tuesday", "Every month on day 13", "Every year on 13 October",
  "Every weekday"), then "Custom…" — **supersedes** "Daily / Weekly / Yearly"
- Summary sentence: the grammar in `repeat-rules.md`
- Ends: legend "Ends"; "Never", "On date", "After" … "times" ("time" for 1)
- Skips: "Months without a day {d} are skipped." / "Years without 29
  February are skipped."
- Editing one event of a series: "Part of a series: {summary}"
- Dialog: title "Custom repeat"; "Repeat every"; units "day(s)", "week(s)",
  "month(s)", "year(s)"; group "Repeat on"; legend "Each month" with "On day
  {d}", "On the {ordinal} {weekday}", "On the last {weekday}"; buttons
  "Done", "Cancel"
- Locked day: "Always includes {weekday}, the day this event starts."
- Errors: "Enter a number from 1 to 99." · "Enter a number from 1 to 999." ·
  "Pick the date the series ends." · "The series must end after it starts."
  (v1, kept)
- Chip name: ", repeats {pattern, first letter lower-cased}" — **supersedes**
  ", repeats weekly"

**Booking type and flight places** (`kind-templates.md`)

- Kind editor: label "Booking type"; options "None", "Flight", "Hotel stay",
  "Movie"; helpers:
  - "Events of this kind have the standard fields."
  - "Events get From and To instead of Location. Capture also looks for the
    confirmation and flight numbers."
  - "Capture also looks for the room and the number of guests."
  - "Capture also looks for the screen and the seats."
  - changing away from Flight: "From places on existing events stay saved
    but are hidden." · changing to Flight: "Existing events show their
    Location as To."
- Fields: "From", "To"; placeholder "Airport or city"
- Kind changed to a flight kind: "This was the event's Location."
- Kind changed from a flight kind: "From ({place}) is kept but not shown for
  this kind." · button "Add to notes" · then "Added to notes."
- Summary names: "the departure place", "the arrival place"
- Route: "SFO → JFK"; one end only: "From SFO" / "To JFK"; spoken: "from SFO
  to JFK"
- Reminder notification body: "{time} · {route}" → "10:05 · SFO → JFK";
  foreign zone: "{your time} ({HH:mm} {City} time) · {route}"

**Details** (`kind-templates.md`)

- Legend: "Details for the notes" · line: "These are added to the event's
  notes when you save." (only while there is a line)
- Labels (also the text written into Notes): "Confirmation number", "Flight
  number", "Room type", "Room details", "Guests", "Screen", "Seats", "Arrive
  early", "What to wear", "What to bring", "Before you go"
- Buttons: "Add a detail"; "Remove {label, lower-cased}". Add a detail opens
  the group "Choose a detail"; its buttons are the labels above
- Summary additions: " Plus {n} for the notes." ("Plus 1 for the notes.");
  check-list name "the notes details"
- In Notes: "{Label}: {value}", one per line

**Icons** (`kind-icons.md`)

- Label "Icon"; first choice "No icon"; plain names as tabled
- Warning: "{Other kind} also uses this icon."

**Several events** (`components.md`, v2)

- Title: "Check the events" · status: "Found {n} events in what you shared."
- Row: "Include {title}" · "Review {title}" (visible "Review") · "Check this
  one" · "Add the title to save this one" / "Add the start time to save this
  one"
- In review: "Done" · "Skip this one"
- Footer: "Save {n} events" ("Save 1 event") · "Tick at least one event to
  save." · "Discard all"
- Dialog: "Discard all {n} events?" — "Keep reviewing" / "Discard"
- Toast: "Added {n} events" · View

**Screenshot** (`components.md`, v2)

- Header line: "Captured from a screenshot, {d MMM}" · button "View
  screenshot"
- Viewer: title "Screenshot"; alt "Screenshot this event was captured from";
  "Actual size" (a pressed toggle; no "Fit" label, CAL-152); "Remove
  screenshot"
- "Loading the screenshot…" · "The screenshot needs a connection." ·
  "Couldn't load the screenshot. Try again." (Retry)
- Dialog: "Remove the screenshot?" — "The event stays. You can't undo this."
  (+ " It is also removed from {n} other events."; "1 other event") —
  Cancel / Remove
- Remove failed: "Couldn't remove the screenshot. Try again." · removed
  (toast, 6 s, no action): "Removed the screenshot" (CAL-152)

**To review** (`components.md`, v2; outline)

- Heading: "To review" · control name: "Capture, {n} to review"
- Source line: "From Gmail · {sender} · {d MMM}"
- Buttons: "Review", "Dismiss" · toast "Dismissed {title}" (Undo)
- Empty: "Nothing to review. New bookings from Gmail will show up here."
- Error: "Couldn't check Gmail. Try again." (Retry) · "Gmail isn't
  connected." (Connect Gmail)
