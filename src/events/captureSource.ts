import { type CaptureJobsRepo, captureJobs } from "../data/captureJobs";

// What the sheet knows about an event's capture job (CAL-152 Contract,
// Block 3; PO decision 2): the server's answer, remembered on the device so
// an offline sheet can still tell an image capture from a text one.

export type CaptureSource = {
  inputKind: "text" | "image";
  imagePath: string | null;
};

export type CaptureSources = {
  /** The last answer this device holds for the job, or null. Synchronous, never throws. */
  remembered(jobId: string): CaptureSource | null;
  /** Ask the server, and resolve to what the sheet should now show. Never throws. */
  lookup(jobId: string): Promise<CaptureSource | null>;
  /** After a Remove: the remembered answer keeps its kind and loses its path. */
  imageRemoved(jobId: string): void;
};

type SourceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const keyOf = (jobId: string) => `cc.captureSource.${jobId}`;

/** Exactly `{inputKind, imagePath}` with the right types, or null. */
function parse(text: string | null): CaptureSource | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "imagePath" || keys[1] !== "inputKind") {
    return null;
  }
  const { inputKind, imagePath } = value as Record<string, unknown>;
  if (inputKind !== "text" && inputKind !== "image") return null;
  if (imagePath !== null && typeof imagePath !== "string") return null;
  return { inputKind, imagePath };
}

export function createCaptureSources(
  jobs: Pick<CaptureJobsRepo, "get">,
  storage?: SourceStorage,
): CaptureSources {
  // Resolved per call, so a page where localStorage throws on access is swallowed too.
  const store = (): SourceStorage => storage ?? localStorage;

  const remembered = (jobId: string): CaptureSource | null => {
    try {
      return parse(store().getItem(keyOf(jobId)));
    } catch {
      return null;
    }
  };

  const remember = (jobId: string, source: CaptureSource): void => {
    try {
      // Key order as written: the stored text is compared as a string.
      store().setItem(
        keyOf(jobId),
        JSON.stringify({
          inputKind: source.inputKind,
          imagePath: source.imagePath,
        }),
      );
    } catch {
      // Not remembered; the next lookup asks again.
    }
  };

  const forget = (jobId: string): void => {
    try {
      store().removeItem(keyOf(jobId));
    } catch {
      // Nothing to do.
    }
  };

  return {
    remembered,
    lookup: async (jobId) => {
      try {
        const answer = await jobs.get(jobId);
        if (answer.status === "ok") {
          const source: CaptureSource = {
            inputKind: answer.row.inputKind === "image" ? "image" : "text",
            imagePath: answer.row.imagePath,
          };
          remember(jobId, source);
          return source;
        }
        if (answer.status === "conflict") {
          forget(jobId);
          return null;
        }
      } catch {
        // Treated as any other failed lookup.
      }
      return remembered(jobId);
    },
    imageRemoved: (jobId) => {
      const kind = remembered(jobId)?.inputKind ?? "image";
      remember(jobId, { inputKind: kind, imagePath: null });
    },
  };
}

export const captureSources: CaptureSources = createCaptureSources(captureJobs);
