import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import { type CaptureJobsRepo, captureJobs } from "./captureJobs";
import type { Database } from "./database.types";
import type { Failure } from "./result";

// The captured screenshot, kept with its job (CAL-151 Contract, Blocks 1 and
// 3). One job, one object, named `<jobId>.<ext>`: the name is exactly what
// `capture_jobs.image_path` holds. One attempt per confirm; no retry, no
// queue (PO decision 4).

/** The bucket of migration 0009. */
export const CAPTURES_BUCKET = "captures";

/** What the confirm screen holds: the DOWNSCALED image, as CapturePage handed it over. */
export type ImageToKeep = { dataUrl: string; mime: string };

// The bucket's allowed_mime_types, and `ACCEPTED` in downscale.ts.
const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** The object's name inside the bucket for a job's image, or null for a type the bucket refuses. */
export function captureImagePath(jobId: string, mime: string): string | null {
  const ext = Object.hasOwn(EXTENSIONS, mime) ? EXTENSIONS[mime] : undefined;
  return ext === undefined ? null : `${jobId}.${ext}`;
}

export type UploadResult = { status: "ok"; path: string } | Failure;
export type DownloadResult = { status: "ok"; blob: Blob } | Failure;
export type DeleteResult = { status: "ok" } | Failure;

export type CaptureImagesRepo = {
  upload(jobId: string, image: ImageToKeep): Promise<UploadResult>;
  /** The object's bytes, through the session. A missing object is an `error` (CAL-152 Block 2). */
  download(path: string): Promise<DownloadResult>;
  /** Deletes the object. An object that is not there is `ok` (CAL-152 PO decision 5). */
  remove(path: string): Promise<DeleteResult>;
};

/**
 * The data URL's bytes, or null when it cannot be decoded. Never through
 * `fetch(dataUrl)`: the page's CSP `connect-src` has no `data:`.
 */
function decode(dataUrl: string): Uint8Array | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  try {
    const binary = atob(dataUrl.slice(comma + 1));
    // A plain loop: `Uint8Array.from` with a callback took ~300 ms on 4 MiB.
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** A storage error that got an HTTP answer (`StorageApiError`) carries `status`. */
function hasHttpStatus(
  error: unknown,
): error is { status: number; statusCode?: unknown; message: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { status?: unknown }).status === "number"
  );
}

/**
 * A storage error as a Failure: one that got an HTTP answer is `error` with
 * `http`; anything else (no answer at all) is `offline`.
 */
function storageFailure(error: unknown): Failure {
  if (hasHttpStatus(error)) {
    return {
      status: "error",
      code: String(error.statusCode ?? error.status),
      message: error.message,
      http: error.status,
    };
  }
  return { status: "offline" };
}

export function captureImagesRepo(
  client: SupabaseClient<Database>,
): CaptureImagesRepo {
  return {
    upload: async (jobId, image) => {
      const path = captureImagePath(jobId, image.mime);
      if (path === null) {
        return {
          status: "error",
          code: "unsupported_media_type",
          message: `The bucket does not take ${image.mime || "this type"}.`,
        };
      }
      const bytes = decode(image.dataUrl);
      if (bytes === null) {
        return {
          status: "error",
          code: "unreadable",
          message: "The image could not be read.",
        };
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return { status: "offline" };
      }
      try {
        // A Uint8Array, never a Blob: a Blob is sent as multipart/form-data.
        const { error } = await client.storage
          .from(CAPTURES_BUCKET)
          .upload(path, bytes, { contentType: image.mime, upsert: true });
        if (error === null) return { status: "ok", path };
        return storageFailure(error);
      } catch {
        return { status: "offline" };
      }
    },
    // Neither consults navigator.onLine first (CAL-152 PO decision 6).
    download: async (path) => {
      try {
        const { data, error } = await client.storage
          .from(CAPTURES_BUCKET)
          .download(path);
        if (error === null) return { status: "ok", blob: data };
        return storageFailure(error);
      } catch {
        return { status: "offline" };
      }
    },
    remove: async (path) => {
      try {
        const { error } = await client.storage
          .from(CAPTURES_BUCKET)
          .remove([path]);
        if (error === null) return { status: "ok" };
        return storageFailure(error);
      } catch {
        return { status: "offline" };
      }
    },
  };
}

export const captureImages: CaptureImagesRepo = captureImagesRepo(supabase);

export type KeepOutcome =
  | { status: "kept"; path: string }
  | { status: "not_kept"; step: "upload" | "link" };

export type KeepScreenshot = (
  jobId: string,
  image: ImageToKeep,
) => Promise<KeepOutcome>;

export type KeepDeps = {
  images: Pick<CaptureImagesRepo, "upload">;
  jobs: Pick<CaptureJobsRepo, "setImagePath">;
};

/** Upload the job's image, then write its path on the job. Never throws. */
export async function keepScreenshot(
  jobId: string,
  image: ImageToKeep,
  deps: KeepDeps = { images: captureImages, jobs: captureJobs },
): Promise<KeepOutcome> {
  let uploaded: UploadResult;
  try {
    uploaded = await deps.images.upload(jobId, image);
  } catch {
    return { status: "not_kept", step: "upload" };
  }
  // A path with no object behind it is never written on the job.
  if (uploaded.status !== "ok") return { status: "not_kept", step: "upload" };
  try {
    const linked = await deps.jobs.setImagePath(jobId, uploaded.path);
    if (linked.status === "ok") return { status: "kept", path: uploaded.path };
  } catch {
    // Treated as any other failed link.
  }
  return { status: "not_kept", step: "link" };
}

export type RemoveOutcome =
  | { status: "removed" }
  | { status: "not_removed"; step: "delete" | "clear" };

export type RemoveScreenshot = (
  jobId: string,
  path: string,
) => Promise<RemoveOutcome>;

export type RemoveDeps = {
  images: Pick<CaptureImagesRepo, "remove">;
  jobs: Pick<CaptureJobsRepo, "setImagePath">;
};

/**
 * Delete the object, then clear the job's path (CAL-152 PO decision 4): the
 * other order could leave a private image nothing points at. Never throws.
 */
export async function removeScreenshot(
  jobId: string,
  path: string,
  deps: RemoveDeps = { images: captureImages, jobs: captureJobs },
): Promise<RemoveOutcome> {
  try {
    const deleted = await deps.images.remove(path);
    if (deleted.status !== "ok")
      return { status: "not_removed", step: "delete" };
  } catch {
    return { status: "not_removed", step: "delete" };
  }
  try {
    const cleared = await deps.jobs.setImagePath(jobId, null);
    // `conflict`: the job row is gone, so nothing points at the image (decision 5).
    if (cleared.status === "ok" || cleared.status === "conflict") {
      return { status: "removed" };
    }
  } catch {
    // Treated as any other failed clear.
  }
  return { status: "not_removed", step: "clear" };
}
