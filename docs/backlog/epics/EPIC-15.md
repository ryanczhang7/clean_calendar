---
id: EPIC-15
title: Bookings arrive from Gmail on their own
status: todo
stories: [CAL-155]
---

## Goal

Booking e-mails become proposals waiting in the app's "To review" list without the owner sharing anything.

## Why now

The brief's oldest v2 item and the largest and riskiest: a restricted Google scope, Google's verification rules, a long-lived token to keep safe, and an LLM call per e-mail. It is last, and only its spike is cut: the stories cannot be named until the spike has decided how the connection works (question 2 asks whether to park it for v3).

## Done when

Not yet stated as behaviour: CAL-155's document ends with the done-when and the story list, and this epic is revised from it.

**Parked by the owner, 2026-12-29:** none of the routes in
`docs/wiki/gmail-capture.md` for now. Taking it up again starts from that
document.

## Stories

- CAL-155 - Spike: how the app can read booking e-mails from Gmail
- (none cut: parked, see above)

## Deliberately not in this epic

Everything, until the spike reports. In particular no OAuth client change, no stored Google token and no Gmail scope is requested by any story in this plan.
