// The purge-screenshots edge function (CAL-177 Contract Block 2). One run
// reads public.purgeable_capture_images() and, job by job, deletes the
// screenshot and then clears the job's image_path. That order is the point: a
// path cleared before its object is gone leaves a private image nothing names,
// while a delete whose clear failed is simply listed again next time.
//
// A log line names the job, the step and the HTTP status, and nothing else: a
// thrown error's text or an upstream body may carry the service key.
//
// No Deno.* here: supabase/tests/purge.db.test.ts runs this under Node.

import { jsonResponse } from "../_shared/owner.ts";
import { isServiceRole } from "../_shared/serviceRole.ts";

export type PurgeDeps = {
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
  log: (line: string) => void;
};
export type PurgeSummary = {
  candidates: number;
  removed: number;
  failed: number;
};

/** The bucket of migration 0009. */
export const CAPTURES_BUCKET = "captures";

type Listed = { job_id: string; image_path: string };

/** The database already guarantees this; a changed query must not delete another job's image. */
function isUsable(row: unknown): row is Listed {
  if (typeof row !== "object" || row === null) return false;
  const { job_id, image_path } = row as Record<string, unknown>;
  return typeof job_id === "string" && typeof image_path === "string" &&
    image_path.startsWith(`${job_id}.`);
}

/** The listed rows, or null on a non-2xx, a throw or a body that is not an array. */
async function readList(
  deps: PurgeDeps,
  base: string,
  headers: Record<string, string>,
): Promise<unknown[] | null> {
  try {
    const res = await deps.fetch(
      `${base}/rest/v1/rpc/purgeable_capture_images`,
      { method: "POST", headers, body: "{}" },
    );
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** Sends one step of one job's purge; true on any 2xx, else logged and false. */
async function succeeded(
  deps: PurgeDeps,
  jobId: string,
  step: "delete" | "clear",
  url: string,
  init: RequestInit,
): Promise<boolean> {
  let outcome: string;
  try {
    const res = await deps.fetch(url, init);
    if (res.ok) return true;
    outcome = String(res.status);
  } catch {
    outcome = "no answer";
  }
  deps.log(`purge-screenshots: job ${jobId}: ${step} failed: ${outcome}`);
  return false;
}

export async function handlePurgeScreenshots(
  req: Request,
  deps: PurgeDeps,
): Promise<Response> {
  if (!isServiceRole(req)) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  if (req.method !== "POST") return jsonResponse({ error: "method" }, 405);

  const base = deps.env("SUPABASE_URL") ?? "";
  const key = deps.env("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const headers = {
    apikey: key,
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
  };

  const rows = await readList(deps, base, headers);
  if (rows === null) return jsonResponse({ error: "upstream" }, 502);

  let removed = 0;
  for (const [i, row] of rows.entries()) {
    if (!isUsable(row)) {
      deps.log(`purge-screenshots: listed row ${i} is not usable: skipped`);
      continue;
    }
    const { job_id, image_path } = row;
    const deleted = await succeeded(
      deps,
      job_id,
      "delete",
      `${base}/storage/v1/object/${CAPTURES_BUCKET}`,
      {
        method: "DELETE",
        headers,
        body: JSON.stringify({ prefixes: [image_path] }),
      },
    );
    if (!deleted) continue;
    // Filtered on the path too: one changed since the list was read stays.
    const cleared = await succeeded(
      deps,
      job_id,
      "clear",
      `${base}/rest/v1/capture_jobs?id=eq.${job_id}&image_path=eq.${
        encodeURIComponent(image_path)
      }`,
      {
        method: "PATCH",
        headers: { ...headers, prefer: "return=minimal" },
        body: JSON.stringify({ image_path: null }),
      },
    );
    if (cleared) removed++;
  }

  const summary: PurgeSummary = {
    candidates: rows.length,
    removed,
    failed: rows.length - removed,
  };
  return jsonResponse(summary, 200);
}
