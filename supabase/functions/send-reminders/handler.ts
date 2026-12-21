// The send-reminders edge function (CAL-028 Contract Block 2). pg_cron posts
// here every minute with the service-role JWT; this selects the due reminders,
// pushes each to every subscription, prunes the gone ones and marks sent_at.
// Every outbound call goes through deps.fetch / deps.sendPush.

//
// CAL-029 Contract Block 3: before the due decision, each run also reads the
// recurring series, materialises one row per occurrence in the next 48 hours
// (materialise.ts's plan, one conflict-ignoring POST), and fires the due
// materialised rows after the plain ones.

import { bearer, jsonResponse } from "../_shared/owner.ts";
import {
  flightFrom,
  type KindRef,
  type OccurrenceReminder,
  plan,
  type SeriesRow,
  zoneOf,
} from "./materialise.ts";
import { wallToInstant } from "../../../shared/zone.ts";

export type Subscription = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};
export type PushPayload = {
  eventId: string;
  title: string;
  startsAt: string;
  allDay: boolean;
  location: string | null;
  /** Block 0's zone. ALWAYS present; null when the row names no usable zone. */
  startTz: string | null;
  /** `YYYY-MM-DD`. Present ONLY on a dated reminder; otherwise the key is absent. */
  startDate?: string;
  /** A flight's From, verbatim; "" when the flight has none. Present for EVERY flight; for any other event the key is absent. */
  from?: string;
};
export type PushOutcome =
  | { status: "sent" }
  | { status: "gone"; code: 404 | 410 }
  | { status: "failed"; code: number | null; message: string };
export type ReminderRow = {
  id: string;
  minutes_before: number;
  sent_at: string | null;
  event: {
    id: string;
    title: string;
    starts_at: string;
    all_day: boolean;
    location: string | null;
    start_date?: string | null;
    start_tz?: string | null;
    /** jsonb */
    details?: unknown;
    kind?: KindRef | null;
  };
};
export type SendDeps = {
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
  now: () => Date;
  /** null when the VAPID secrets are not set (index.ts decides) */
  sendPush:
    | ((sub: Subscription, payload: PushPayload) => Promise<PushOutcome>)
    | null;
  log: (line: string) => void;
};

export const WINDOW_MS = 5 * 60_000;

function base64UrlDecode(segment: string): string {
  const b64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** A bearer JWT whose payload's `role` is exactly `service_role`. No signature check: the gateway did it. */
export function isServiceRole(req: Request): boolean {
  const header = bearer(req);
  if (header === null) return false;
  const token = header.replace(/^Bearer\s+/i, "").trim();
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const claims: unknown = JSON.parse(base64UrlDecode(parts[1]!));
    return typeof claims === "object" && claims !== null &&
      !Array.isArray(claims) &&
      (claims as Record<string, unknown>).role === "service_role";
  } catch {
    return false;
  }
}

export function fireAt(startsAt: string, minutesBefore: number): Date {
  return new Date(Date.parse(startsAt) - minutesBefore * 60_000);
}

export function isDue(fireAt: Date, sentAt: string | null, now: Date): boolean {
  const fire = fireAt.getTime();
  const t = now.getTime();
  return t - WINDOW_MS <= fire && fire <= t &&
    (sentAt === null || Date.parse(sentAt) < fire - WINDOW_MS);
}

/** CAL-125 Block 1: `minutesBefore` minutes before 00:00 on `startDate`,
 *  counted on the WALL CLOCK of `zone`, as an instant. */
export function allDayFireAt(
  startDate: string,
  zone: string,
  minutesBefore: number,
): Date {
  const [y, m, d] = startDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const wall = new Date(Date.UTC(y, m - 1, d) - minutesBefore * 60_000);
  return wallToInstant({
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    hour: wall.getUTCHours(),
    minute: wall.getUTCMinutes(),
    second: wall.getUTCSeconds(),
    ms: wall.getUTCMilliseconds(),
  }, zone);
}

/** Block 0: the date and zone of a dated reminder, or null (v1's path). */
function datedOf(
  allDay: boolean,
  startDate: string | null | undefined,
  zone: string | null | undefined,
): { date: string; zone: string } | null {
  return allDay && typeof startDate === "string" && typeof zone === "string"
    ? { date: startDate, zone }
    : null;
}

const rowDated = (row: ReminderRow) =>
  datedOf(row.event.all_day, row.event.start_date, zoneOf(row.event.start_tz));

const occurrenceDated = (c: OccurrenceReminder) =>
  datedOf(c.occurrence.allDay, c.occurrence.startDate, c.startTz);

/** Block 0's rule for one non-repeating reminder row. */
export function reminderFireAt(row: ReminderRow): Date {
  const dated = rowDated(row);
  return dated === null
    ? fireAt(row.event.starts_at, row.minutes_before)
    : allDayFireAt(dated.date, dated.zone, row.minutes_before);
}

/** Block 0's rule for one materialised occurrence reminder. */
export function occurrenceFireAt(c: OccurrenceReminder): Date {
  const dated = occurrenceDated(c);
  return dated === null
    ? fireAt(c.occurrence.startsAt.toISOString(), c.minutes_before)
    : allDayFireAt(dated.date, dated.zone, c.minutes_before);
}

export function dueReminders(rows: ReminderRow[], now: Date): ReminderRow[] {
  return rows.filter((r) => isDue(reminderFireAt(r), r.sent_at, now));
}

/** Block 4: a dated payload's `startsAt` is the midnight of its date in its
 *  zone, so a v1 worker reads the right day; its `startDate` is present. */
function withDates(
  base: Omit<PushPayload, "startTz" | "startDate">,
  startTz: string | null,
  dated: { date: string; zone: string } | null,
): PushPayload {
  if (dated === null) return { ...base, startTz };
  return {
    ...base,
    startsAt: allDayFireAt(dated.date, dated.zone, 0).toISOString(),
    startTz: dated.zone,
    startDate: dated.date,
  };
}

/** CAL-141 Block 3: a string, "" included, is sent as the `from` key (its
 *  presence says "a flight"); null or undefined sends no key at all. */
const fromKey = (from: string | null | undefined): { from?: string } =>
  typeof from === "string" ? { from } : {};

export function payloadFor(row: ReminderRow): PushPayload {
  return withDates(
    {
      eventId: row.event.id,
      title: row.event.title,
      startsAt: row.event.starts_at,
      allDay: row.event.all_day,
      location: row.event.location === "" ? null : row.event.location,
      ...fromKey(flightFrom(row.event.details, row.event.kind)),
    },
    zoneOf(row.event.start_tz),
    rowDated(row),
  );
}

export function dueOccurrences(
  candidates: readonly OccurrenceReminder[],
  now: Date,
): OccurrenceReminder[] {
  return candidates.filter((c) => isDue(occurrenceFireAt(c), c.sent_at, now));
}

/** AC-3: the occurrence's start (overrides applied) and the series id. */
export function payloadForOccurrence(c: OccurrenceReminder): PushPayload {
  return withDates(
    {
      eventId: c.occurrence.seriesId,
      title: c.occurrence.title,
      startsAt: c.occurrence.startsAt.toISOString(),
      allDay: c.occurrence.allDay,
      location: c.occurrence.location === "" ? null : c.occurrence.location,
      ...fromKey(c.from),
    },
    c.startTz ?? null,
    occurrenceDated(c),
  );
}

/** CAL-029 Block 4 step 1, the query string from `select=`: GET `${base}/events?${SERIES_QUERY}`. */
export const SERIES_QUERY =
  "select=id,title,kind_id,starts_at,ends_at,all_day,location,notes,recurrence,start_date,end_date,start_tz,details,kind:kinds(template,deleted_at)," +
  "reminders(id,minutes_before,sent_at,occurrence_date,deleted_at)," +
  "event_overrides(occurrence_date,cancelled,title,kind_id,starts_at,ends_at,all_day,location,notes,start_date,end_date,start_tz,details,kind:kinds(template,deleted_at))" +
  "&deleted_at=is.null&recurrence=not.is.null";

const CANDIDATES_QUERY =
  "select=id,minutes_before,sent_at,event:events!inner(id,title,starts_at,all_day,location,start_date,start_tz,details,kind:kinds(template,deleted_at))" +
  "&deleted_at=is.null&occurrence_date=is.null&event.deleted_at=is.null&event.recurrence=is.null";

/** GET a JSON array, or null on a non-2xx, a throw or a non-array body. */
async function readArray<T>(
  deps: SendDeps,
  url: string,
  headers: Record<string, string>,
): Promise<T[] | null> {
  try {
    const res = await deps.fetch(url, { method: "GET", headers });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return Array.isArray(body) ? (body as T[]) : null;
  } catch {
    return null;
  }
}

export async function handleSendReminders(
  req: Request,
  deps: SendDeps,
): Promise<Response> {
  if (!isServiceRole(req)) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  if (req.method !== "POST") return jsonResponse({ error: "method" }, 405);
  const sendPush = deps.sendPush;
  if (sendPush === null) {
    return jsonResponse({ error: "vapid not configured" }, 503);
  }

  const base = `${deps.env("SUPABASE_URL")}/rest/v1`;
  const key = deps.env("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const auth = { apikey: key, authorization: `Bearer ${key}` };
  const upstream = () => jsonResponse({ error: "upstream" }, 502);

  const rows = await readArray<ReminderRow>(
    deps,
    `${base}/reminders?${CANDIDATES_QUERY}`,
    auth,
  );
  if (rows === null) return upstream();

  const series = await readArray<SeriesRow>(
    deps,
    `${base}/events?${SERIES_QUERY}`,
    auth,
  );
  if (series === null) return upstream();

  const now = deps.now();
  const p = plan(series, now);
  for (const s of p.skipped) {
    deps.log(`send-reminders: series ${s.seriesId} skipped: ${s.reason}`);
  }

  if (p.inserts.length > 0) {
    const n = p.inserts.length;
    try {
      const res = await deps.fetch(
        `${base}/reminders?on_conflict=event_id,occurrence_date`,
        {
          method: "POST",
          headers: {
            ...auth,
            prefer: "resolution=ignore-duplicates,return=minimal",
            "content-type": "application/json",
          },
          body: JSON.stringify(p.inserts),
        },
      );
      if (!res.ok) {
        deps.log(
          `send-reminders: materialising ${n} reminders failed: ${res.status}`,
        );
      }
    } catch (err) {
      deps.log(
        `send-reminders: materialising ${n} reminders failed: ${
          String((err as { message?: unknown })?.message ?? err)
        }`,
      );
    }
  }

  const due: { id: string; payload: PushPayload }[] = [
    ...dueReminders(rows, now).map((r) => ({
      id: r.id,
      payload: payloadFor(r),
    })),
    ...dueOccurrences(p.candidates, now).map((c) => ({
      id: c.id,
      payload: payloadForOccurrence(c),
    })),
  ];
  const counts = {
    due: due.length,
    sent: 0,
    pruned: 0,
    failed: 0,
    materialised: p.inserts.length,
  };
  if (due.length === 0) return jsonResponse(counts, 200);

  const subs = await readArray<Subscription>(
    deps,
    `${base}/push_subscriptions?select=id,endpoint,p256dh,auth`,
    auth,
  );
  if (subs === null) return upstream();

  const gone = new Set<string>();
  for (const row of due) {
    const payload = row.payload;
    for (const sub of subs) {
      if (gone.has(sub.id)) continue;
      const outcome = await sendPush(sub, payload);
      if (outcome.status === "sent") {
        counts.sent++;
      } else if (outcome.status === "gone") {
        gone.add(sub.id);
        counts.pruned++;
        try {
          const res = await deps.fetch(
            `${base}/push_subscriptions?id=eq.${sub.id}`,
            { method: "DELETE", headers: auth },
          );
          if (!res.ok) {
            deps.log(
              `send-reminders: delete of subscription ${sub.id} failed: ${res.status}`,
            );
          }
        } catch (err) {
          deps.log(
            `send-reminders: delete of subscription ${sub.id} failed: ${
              String((err as { message?: unknown })?.message ?? err)
            }`,
          );
        }
      } else {
        counts.failed++;
        deps.log(
          `send-reminders: push to ${sub.id} failed: ${outcome.code} ${outcome.message}`,
        );
      }
    }
    try {
      const res = await deps.fetch(`${base}/reminders?id=eq.${row.id}`, {
        method: "PATCH",
        headers: {
          ...auth,
          prefer: "return=minimal",
          "content-type": "application/json",
        },
        body: JSON.stringify({ sent_at: deps.now().toISOString() }),
      });
      if (!res.ok) {
        deps.log(
          `send-reminders: marking reminder ${row.id} sent failed: ${res.status}`,
        );
      }
    } catch (err) {
      deps.log(
        `send-reminders: marking reminder ${row.id} sent failed: ${
          String((err as { message?: unknown })?.message ?? err)
        }`,
      );
    }
  }
  return jsonResponse(counts, 200);
}
