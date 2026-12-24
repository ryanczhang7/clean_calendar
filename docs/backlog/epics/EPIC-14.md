---
id: EPIC-14
title: Capture that keeps up
status: todo
stories: [CAL-148, CAL-149, CAL-150, CAL-151, CAL-152, CAL-176, CAL-177, CAL-178, CAL-153, CAL-154]
---

## Goal

One shared message can become several events; the screenshot a capture came from is kept and can be opened from the event; and capture gets better at the owner's own bookings by seeing what they corrected.

## Why now

Brief section 5's original v2 items other than Gmail. After EPIC-12, which changes the same capture reply and review screen; doing these first would mean reshaping the reply twice.

## Done when

A return-flight confirmation yields two proposals the owner saves together; the event's sheet offers "View screenshot"; and after the owner has twice changed a proposed kind for the same sort of booking, the next such capture proposes the corrected kind.

## Stories

- CAL-148 - The capture function proposes every event a message holds
- CAL-149 - Several proposals are reviewed and saved from one list
- CAL-150 - A private place to keep capture screenshots exists
- CAL-151 - Confirming an image capture keeps its screenshot
- CAL-152 - The screenshot can be viewed and removed from the event
- CAL-176 - Escape pressed again and again cannot close a dialog that is refusing to close (fix; after CAL-152, from its diff review)
- CAL-177 - A purge run deletes a screenshot once its last event has stayed deleted (after CAL-152, owner 2026-12-23; the run is not scheduled here, CAL-178 schedules it)
- CAL-178 - The screenshot purge runs by itself every day (after CAL-177, owner 2026-12-23; a daily cron job, and one Vault entry the owner makes by hand on the hosted project)
- CAL-153 - What the owner saved is recorded beside what was proposed
- CAL-154 - Capture uses the owner's recent corrections

## Deliberately not in this epic

Storing shared text. Showing the screenshot offline. Any model training or a second AI service. Automatic capture (EPIC-15).
