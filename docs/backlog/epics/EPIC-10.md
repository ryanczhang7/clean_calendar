---
id: EPIC-10
title: Events keep their day and their zone
status: todo
stories: [CAL-117, CAL-118, CAL-119, CAL-120, CAL-121, CAL-122, CAL-165, CAL-123, CAL-124, CAL-125, CAL-126, CAL-158, CAL-161, CAL-162, CAL-163, CAL-166, CAL-168, CAL-167]
---

## Goal

An all-day event stays on its day wherever the phone or the laptop is; every timed event knows which clock it was meant on; a flight can leave in one zone and land in another and keep its real length; reminders fire at the right moment; and capture keeps the zones a booking states.

## Why now

Brief section 5, "Robust time zones" (owner, 2026-12-03). It precedes custom repeats because a series repeats on its zone's wall clock, and precedes flights because a flight's two ends are two zones. It carries the one migration that rewrites how existing events are read, so it goes while the data is small.

## Done when

With the laptop's zone changed to Tokyo, every all-day event created under v1 is on the day it was on before; a timed event shows its own zone when that differs from the device's; a 10:05 Los Angeles to 18:40 New York flight reads 5 h 35 min; its reminder fires 30 minutes before 10:05 Pacific; and a captured booking that says "PST" arrives with Los Angeles time, not the device's.

Verification note (owner, 2026-12-09): the captured-booking clause depends on a real model reply, which no gate calls. It is checked by hand on the hosted app once CAL-126 and CAL-158 are both done: capture a booking that says "PST" and confirm the review shows America/Los_Angeles and the event lands at Los Angeles time.

## Stories

- CAL-117 - Events gain plain dates and zones in the database, and every existing event is backfilled
- CAL-118 - One zone-arithmetic module serves the browser and the functions
- CAL-119 - The app reads and caches dates and zones, and upgrades what the phone already holds
- CAL-120 - A series repeats on its own zone's clock, and an all-day series by its dates
- CAL-121 - An all-day event is saved and shown by its dates, in any device zone
- CAL-122 - Time zones can be searched by city, name, offset or alias
- CAL-165 - A time zone can be chosen from a searchable list with the keyboard alone
- CAL-123 - A timed event's time zone can be seen and changed in the form
- CAL-124 - An event in another zone says so on the calendar
- CAL-125 - Reminders use the event's dates and zone
- CAL-126 - Capture keeps the time zones a booking states
- CAL-158 - The review screen shows the time zones capture found
- CAL-161 - An event made repeating by a v1 update takes its series' zone
- CAL-162 - The zone triggers look a zone id up once when both ends name the same zone
- CAL-163 - An override keeps the dates a v2 write names together with new times
- CAL-166 - A repeating event's time zone can be changed
- CAL-168 - Tab out of an open time zone list moves focus to the next control
- CAL-167 - On a phone a time zone is picked in its own sheet, with recent zones first

## Deliberately not in this epic

Dropping the v1 columns (`recurrence.tz`, all-day instants): kept through v2 so a cached v1 client still works. A "home zone" setting. A second time-zone column on the week grid. Flight-specific labels for the two zones (EPIC-12).
