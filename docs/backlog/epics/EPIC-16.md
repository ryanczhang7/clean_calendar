---
id: EPIC-16
title: Loose ends from v1
status: todo
stories: [CAL-156, CAL-157, CAL-164, CAL-179, CAL-180, CAL-184, CAL-185, CAL-186]
---

## Goal

The app reports the version that was released, and the mutation run cannot overload the machine it runs on.

## Why now

Two open items from the v1 audits that are cheap, touch files no v2 story touches, and can run beside anything.

## Done when

`package.json` and the app agree on the released version from one source; a mutation run uses a stated number of workers; following the deployment guide, a reminder arrives on a subscribed device of the live site.

## Stories

- CAL-156 - The app's version is the released one, stated once
- CAL-157 - The mutation run has a concurrency cap
- CAL-164 - A green coverage run stands in for unit, and unit still runs alone every week (2026-12-08, harness runtime audit round 2, item 1)
- CAL-179 - The live site can deliver a reminder (2026-12-29, found during CAL-178's hosted check)
- CAL-180 - Settings says whether reminders are really on (2026-12-29, CAL-179 question 1)
- CAL-184 - On a phone the event sheet's Save and Cancel are not covered by the bottom bar (2027-01-01, the owner's report from the phone; it blocks CAL-179's DV-4)
- CAL-185 - Double-tapping a day in the month on a phone starts a new event on that day (2027-01-01, the owner's request)
- CAL-186 - An event's location opens in the maps app (2027-01-01, the owner's question; `components.md`, Event sheet, field 5, never built)

## Deliberately not in this epic

The other open audit items (the import guard's time budget, a zod import guard, the CSP fixture's flush loop, `(require)(...)` in the Playwright import guard): left open, see the 2026-12-03 audits. The Tab-order browser test is in CAL-115.
