// The owner's recent corrections (CAL-154): read from the confirmed capture
// jobs, chosen, and encoded for the prompt. No runtime import and nothing
// Deno-specific: the db test runs readCorrections under Vitest.

export type Change<P, S = P> = { proposed: P; saved: S };

/** One past event the owner corrected, as the prompt shows it. */
export type Correction = {
  /** The event's title: what tells the model which sort of event this was. */
  event: string;
  /** At least one key. Only fields the owner changed, in this key order. */
  changes: {
    title?: Change<string>;
    location?: Change<string>;
    kindName?: Change<string | null, string>;
    allDay?: Change<boolean>;
  };
};

/** Job rows read, newest first; corrected or not, only the code can tell. */
export const CORRECTION_JOBS_READ = 50;

/** Corrections shown. Not jobs: one job can give several. */
export const MAX_CORRECTIONS = 10;

/** The longest `encodeData(text)` carried, quotes included, in UTF-16 units. */
export const MAX_ENCODED_CHARS = 200;

/** From the call of readCorrections until its body is parsed. */
export const CORRECTIONS_TIMEOUT_MS = 2_000;

/**
 * A value as one line of JSON that cannot hold a delimiter: `<`, `>` and the
 * line breaks JSON leaves raw are written as `\u` escapes, so JSON.parse still
 * gives the value back whole.
 */
export function encodeData(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>\u0085\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * The newest confirmed jobs' `{proposal, saved}`; [] on ANY failure, silently
 * (PO decision 9). Never rejects. The limit and `signal` are raced against
 * the read, not only passed to the fetch, so a fetch that ignores its signal
 * or a body that never ends cannot hold a capture up.
 */
export async function readCorrections(args: {
  fetch: typeof fetch;
  supabaseUrl: string;
  headers: Record<string, string>;
  /** Defaults to CORRECTIONS_TIMEOUT_MS; tests of this module pass less. */
  timeoutMs?: number;
  /** Aborting it ends the read at once, with []. */
  signal?: AbortSignal;
}): Promise<unknown[]> {
  const { signal } = args;
  if (signal?.aborted) return [];

  const request = new AbortController();
  const stopped = new Promise<unknown[]>((resolve) => {
    request.signal.addEventListener("abort", () => resolve([]));
  });
  const stop = () => request.abort();
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, args.timeoutMs ?? CORRECTIONS_TIMEOUT_MS);

  // Catches everything itself, so a failure after the race is lost is not an
  // unhandled rejection.
  const read = async (): Promise<unknown[]> => {
    try {
      const query = new URLSearchParams({
        select: "proposal,saved",
        status: "eq.confirmed",
        saved: "not.is.null",
        // Never updated_at: keeping or purging a screenshot moves it.
        order: "created_at.desc",
        limit: String(CORRECTION_JOBS_READ),
      });
      const res = await args.fetch(
        `${args.supabaseUrl}/rest/v1/capture_jobs?${query}`,
        { method: "GET", headers: args.headers, signal: request.signal },
      );
      if (!res.ok) {
        await res.body?.cancel();
        return [];
      }
      const rows: unknown = await res.json();
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };

  try {
    return await Promise.race([read(), stopped]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null;
}

/** A string that is not blank, trimmed; anything else is null. */
function asText(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function fits(text: string): boolean {
  return encodeData(text).length <= MAX_ENCODED_CHARS;
}

/** As asText, and null too when it is over the length the prompt carries. */
function asShortText(value: unknown): string | null {
  const text = asText(value);
  return text !== null && fits(text) ? text : null;
}

/** A blank side is not a change (PO decision 3): it may never have been seen. */
function textChange(
  proposed: unknown,
  saved: unknown,
): Change<string> | undefined {
  const p = asShortText(proposed);
  const s = asShortText(saved);
  return p === null || s === null || p === s
    ? undefined
    : { proposed: p, saved: s };
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * undefined: the kind was not changed. "dead": it was, and one of its names is
 * no live kind's, which drops the whole correction (AC-3).
 */
function kindChange(
  proposed: unknown,
  saved: unknown,
  kinds: readonly { name: string }[],
): Change<string | null, string> | "dead" | undefined {
  const p = asText(proposed);
  const s = asText(saved);
  if (s === null || (p === null && proposed !== null)) return undefined;
  if (p !== null && sameName(p, s)) return undefined;
  const live = (said: string) =>
    kinds.find(({ name }) => sameName(name, said) && fits(name))?.name;
  const from = p === null ? null : live(p);
  const to = live(s);
  if (from === undefined || to === undefined) return "dead";
  return { proposed: from, saved: to };
}

/** One proposal beside what was saved of it; null when it is no correction. */
function correctionOf(
  proposed: Fields,
  saved: Fields,
  kinds: readonly { name: string }[],
): Correction | null {
  // An unnamed example teaches the wrong thing (PO decision 1).
  const event = asShortText(proposed.title) ?? asShortText(saved.title);
  if (event === null) return null;

  const kindName = kindChange(proposed.kindName, saved.kindName, kinds);
  if (kindName === "dead") return null;
  const title = textChange(proposed.title, saved.title);
  const location = textChange(proposed.location, saved.location);

  const changes: Correction["changes"] = {};
  if (title !== undefined) changes.title = title;
  if (location !== undefined) changes.location = location;
  if (kindName !== undefined) changes.kindName = kindName;
  if (
    typeof proposed.allDay === "boolean" && typeof saved.allDay === "boolean" &&
    proposed.allDay !== saved.allDay
  ) {
    changes.allDay = { proposed: proposed.allDay, saved: saved.allDay };
  }
  return Object.keys(changes).length === 0 ? null : { event, changes };
}

/**
 * The first MAX_CORRECTIONS corrections of `rows`, which come newest first;
 * `kinds` are the owner's live kinds. The columns are unconstrained jsonb, so
 * a row or an entry of any other shape is skipped and affects no other.
 */
export function selectCorrections(
  rows: readonly unknown[],
  kinds: readonly { name: string }[],
): Correction[] {
  const chosen: Correction[] = [];
  for (const row of rows) {
    if (!isObject(row) || !isObject(row.proposal)) continue;
    const { saved } = row;
    const { proposals } = row.proposal;
    if (!Array.isArray(saved) || !Array.isArray(proposals)) continue;
    for (const [i, proposed] of proposals.entries()) {
      const kept: unknown = saved[i];
      if (!isObject(proposed) || !isObject(kept)) continue;
      const correction = correctionOf(proposed, kept, kinds);
      if (correction === null) continue;
      chosen.push(correction);
      if (chosen.length === MAX_CORRECTIONS) return chosen;
    }
  }
  return chosen;
}
