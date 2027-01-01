---
id: EPIC-09
title: A roomier event form
status: todo
stories: [CAL-115, CAL-116, CAL-159, CAL-160, CAL-182, CAL-183]
---

## Goal

On the laptop and the phone the event form gives the start and the end a row each, in the v2 field order the designer fixed, and the keyboard path through it is pinned in a real browser.

## Why now

Brief section 5, the owner's first request after using v1. It comes first because every other v2 control (time zone, custom repeat, From/To, captured details) is placed in this form: laying it out once avoids moving each of them twice.

## Done when

Opening an event shows Title, Kind, All day, Starts, Ends, Repeat, Reminder, Location, Notes, one field per row; Tab walks them in that order, including out of the open kind list; and "Manage kinds…" can be reached with the arrow keys.

## Stories

- CAL-115 - Start and end each get their own row, in the v2 field order
- CAL-116 - "Manage kinds…" in the open kind list is reachable by keyboard
- CAL-159 - The open kind list keeps its active row when the kinds change under it
- CAL-160 - A row made active by the keyboard in the kind list is scrolled into view
- CAL-182 - The open kind list's scroll and active row hold for the kinds changes no test covers
- CAL-183 - The highlight on the kind list's active row is pinned by a test

## Deliberately not in this epic

The Time zone group (EPIC-10), the Repeat options (EPIC-11) and From/To (EPIC-12): this epic leaves their places in the order and adds none of them.
