---
id: EPIC-11
title: Repeat any way Google can
status: todo
stories: [CAL-127, CAL-128, CAL-129, CAL-130, CAL-131, CAL-132, CAL-133, CAL-134, CAL-169, CAL-170, CAL-171]
---

## Goal

An event can repeat every N days, weeks, months or years; on chosen weekdays; monthly on a date or on the nth or last weekday; and end never, on a date or after a number of times. The rule reads as a sentence everywhere it appears.

## Why now

Brief section 5, "Custom repeat rules at least matching Google Calendar's Custom recurrence", which supersedes v1's daily/weekly/yearly. After EPIC-10 because the expander's zone source changes there, and both edit `shared/recurrence.ts`.

## Done when

The owner can make "every 2 weeks on Monday and Thursday, 10 times" and "the last Friday of every month", sees each occurrence on the calendar, can still edit one occurrence or the series, gets a reminder for each, and every v1 series is unchanged.

## Stories

- CAL-127 - A series can repeat every N days, weeks, months or years
- CAL-128 - A weekly series can pick its weekdays, and a monthly one the nth or last weekday
- CAL-129 - A series can end after a number of times
- CAL-130 - A custom rule survives saving, syncing and the reminder scheduler
- CAL-131 - Any repeat rule reads as one sentence
- CAL-132 - Repeat offers sentence presets, and a series can end never, on a date or after N times
- CAL-133 - "Custom…" opens a dialog that builds any supported rule
- CAL-134 - A repeating event's name on the calendar says how it repeats
- CAL-169 - Moving a monthly series changes its day of the month (after CAL-127 and CAL-130; owner, 2026-12-09)
- CAL-170 - A series moved on the calendar keeps its weekday rule true to its new start (after CAL-128, CAL-130 and CAL-169; owner, 2026-12-09)
- CAL-171 - A rule cached by an older app is read again from the server after an update (after CAL-130, before CAL-132 and CAL-133; owner, 2026-12-10)

## Deliberately not in this epic

RRULE text, `.ics` import or export (brief non-goal). Rules Google's Custom dialog cannot make (BYSETPOS lists, BYYEARDAY, hourly). "This and following events" as an edit scope.
