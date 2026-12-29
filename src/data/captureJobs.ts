import type { SupabaseClient } from "@supabase/supabase-js";
import type { Proposal } from "../../shared/captureSchema";
import { supabase } from "../lib/supabase";
import type { Database } from "./database.types";
import { fromPostgrestOne, type Result } from "./result";

// The capture job repository (CAL-020 Contract, Block 6). Jobs are created by
// the capture function (CAL-018); the client updates `status`,
// `image_path` and `saved` (CAL-153), and reads the job back for the sheet (CAL-152 Block 1). The
// update goes straight to PostgREST, not through the outbox (PO decision 5).

export type CaptureJobStatus = "confirmed" | "discarded";

export type CaptureJobsRepo = {
  /** PATCH /rest/v1/capture_jobs?id=eq.<id> with {status}; zero rows back is `conflict`. */
  setStatus(
    id: string,
    status: CaptureJobStatus,
  ): Promise<Result<{ id: string; status: string }>>;
  /**
   * PATCH /rest/v1/capture_jobs?id=eq.<id> with {status: "confirmed", saved};
   * zero rows back is `conflict`. One request, so the status and the record of
   * what the owner saved land together or not at all (CAL-153 Block 5).
   */
  confirm(
    id: string,
    saved: (Proposal | null)[],
  ): Promise<Result<{ id: string; status: string }>>;
  /** PATCH ...?id=eq.<id> with {image_path}; null clears it. Zero rows back is `conflict` (CAL-151 Block 2, CAL-152 Block 1). */
  setImagePath(
    id: string,
    path: string | null,
  ): Promise<Result<{ id: string; imagePath: string | null }>>;
  /** GET /rest/v1/capture_jobs?id=eq.<id>&select=id,input_kind,image_path; zero rows is `conflict`. */
  get(
    id: string,
  ): Promise<
    Result<{ id: string; inputKind: string; imagePath: string | null }>
  >;
};

export function captureJobsRepo(
  client: SupabaseClient<Database>,
): CaptureJobsRepo {
  return {
    // `.select()`, never `.single()`, so zero rows is data, not an error.
    setStatus: async (id, status) =>
      fromPostgrestOne(
        await client
          .from("capture_jobs")
          .update({ status })
          .eq("id", id)
          .select("id, status"),
        (row) => ({ id: row.id, status: row.status }),
      ),
    confirm: async (id, saved) =>
      fromPostgrestOne(
        await client
          .from("capture_jobs")
          .update({ status: "confirmed", saved })
          .eq("id", id)
          .select("id, status"),
        (row) => ({ id: row.id, status: row.status }),
      ),
    setImagePath: async (id, path) =>
      fromPostgrestOne(
        await client
          .from("capture_jobs")
          .update({ image_path: path })
          .eq("id", id)
          .select("id, image_path"),
        (row) => ({ id: row.id, imagePath: row.image_path }),
      ),
    get: async (id) =>
      fromPostgrestOne(
        await client
          .from("capture_jobs")
          .select("id, input_kind, image_path")
          .eq("id", id),
        (row) => ({
          id: row.id,
          inputKind: row.input_kind,
          imagePath: row.image_path,
        }),
      ),
  };
}

export const captureJobs: CaptureJobsRepo = captureJobsRepo(supabase);
