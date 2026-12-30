---
id: EPIC-12
title: Kinds that know what they are
status: todo
stories: [CAL-135, CAL-136, CAL-137, CAL-138, CAL-139, CAL-140, CAL-141, CAL-142, CAL-143, CAL-181, CAL-173, CAL-174]
---

## Goal

A kind can have a booking type (flight, hotel stay, movie). A flight has a From and a To instead of one location and shows its route; and capture pulls each type's useful details (confirmation and flight numbers, room and guests, screen and seats, and for any event what to bring, wear, do beforehand and how early to arrive) onto the review screen and into the event's notes.

## Why now

Brief section 5, "Richer capture, per kind" and "Kind-specific event fields". After EPIC-10: a flight's two places pair with its two zones, and both add fields to the same capture reply.

## Done when

Sharing a flight confirmation produces a review screen with From, To, both times in their own zones and "Confirmation number: …", "Flight number: …" lines; saving puts those lines in Notes; the week view shows "SFO → JFK"; a hotel and a movie capture bring their own lines; and renaming the Flights kind changes none of it.

## Stories

- CAL-135 - Kinds gain a booking type and events a details field in the database
- CAL-136 - One registry says what each booking type captures and which fields it adds
- CAL-137 - The app reads, caches and seeds booking types and event details
- CAL-138 - A kind's booking type can be set in the kind editor
- CAL-139 - A flight has From and To in place of Location
- CAL-140 - A flight shows its route on the calendar
- CAL-141 - A flight's reminder says its route
- CAL-142 - Capture returns each booking type's details and a flight's From
- CAL-143 - Captured details appear on the review screen and are written into Notes
- CAL-181 - A captured flight opens with its From filled and counted (split from CAL-143, owner 2026-12-29; after it, and before EPIC-14's CAL-149)
- CAL-173 - A flight's To says it was the Location, the kind editor warns about existing events, and a conflict names From (after CAL-139; its PO decisions 5 and 6)
- CAL-174 - A flight's time zones are labelled Departure and Arrival (after CAL-139; its PO decision 7)

## Deliberately not in this epic

The owner editing in the app what a kind captures (question 4; a story per addition until then). Structured storage of captured details. Templates beyond the three. The hotel confirmation number (the owner excluded it).
