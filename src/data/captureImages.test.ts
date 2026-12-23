import { createClient } from "@supabase/supabase-js";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installServer,
  onTable,
  type Recorded,
  server,
  TEST_ORIGIN,
  testClient,
} from "../test/msw";
import type { Database } from "./database.types";
import {
  CAPTURES_BUCKET,
  type CaptureImagesRepo,
  captureImagePath,
  captureImages,
  captureImagesRepo,
  type ImageToKeep,
  type KeepDeps,
  keepScreenshot,
  type RemoveDeps,
  removeScreenshot,
} from "./captureImages";
import { type CaptureJobsRepo, captureJobsRepo } from "./captureJobs";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-151 Contract, Blocks 1, 3 and 4 (AC-1, AC-4, AC-5, AC-6). The upload
// and the keep, observed at the HTTP boundary: a real supabase-js client at
// TEST_ORIGIN, MSW answering /storage/v1/* (the recorder below, kept in this
// file: src/test/msw.ts is not this story's) and /rest/v1/capture_jobs
// (onTable). A request no handler answers fails the run. MECHANICAL: method,
// URL, headers, body bytes, call counts and order are pinned exactly.
//
// SETTLED (Block 1's measured table, supabase-js 2.117.3): a Uint8Array body
// is sent as-is with `content-type` the image's MIME type and `x-upsert:
// true`; read out here and confirmed through MSW, not re-derived.

installServer();

afterEach(() => {
  vi.restoreAllMocks();
});

const JOB_ID = "0b6c2a7e-3f4d-4c1a-9e2b-7d8f9a0b1c2d";
const OTHER_JOB = "5d1e9f30-7a2b-4c6d-8e0f-1a2b3c4d5e6f";
const OWNER_TOKEN = "owner-session-token";

// The downscaled image's bytes. Deliberately holds zero bytes and bytes above
// 127 (Block 1's control for AC-6): an upload of the base64 text (24 bytes),
// of the data URL (47 bytes), or of the binary string through a text
// encoding (24 bytes, different values) differs from these 16 bytes, and the
// body is compared byte for byte, not only by length.
const FIXTURE = Uint8Array.of(
  0x00,
  0xff,
  0xd8,
  0xff,
  0x80,
  0x7f,
  0x00,
  0x01,
  0xfe,
  0xc3,
  0x28,
  0x0a,
  0x0d,
  0x3d,
  0xd9,
  0xff,
);
const BASE64 = btoa(String.fromCharCode(...FIXTURE));

function image(mime = "image/jpeg", bytes: Uint8Array = FIXTURE): ImageToKeep {
  return {
    dataUrl: `data:${mime};base64,${btoa(String.fromCharCode(...bytes))}`,
    mime,
  };
}

/** One storage request as the server saw it: headers and the body's bytes. */
type StorageSeen = {
  method: string;
  url: URL;
  headers: Headers;
  bytes: Uint8Array;
};

/** The object reply supabase-js reads as success (Block 1's measured table). */
function stored(req: StorageSeen): Response {
  const key = req.url.pathname.replace("/storage/v1/object/", "");
  return HttpResponse.json({
    Key: key,
    Id: "11111111-2222-4333-8444-555555555555",
  });
}

/**
 * Answers EVERY method under /storage/v1/ with `respond` and records each
 * request, so an upload to the wrong bucket or with the wrong method is
 * recorded and asserted against rather than surfacing as an unhandled request.
 * `log`, when given, gets "upload <object>" on arrival and "upload replied"
 * just before the reply is returned.
 */
function onStorage(
  respond: (req: StorageSeen) => Response | Promise<Response> = stored,
  log?: string[],
): StorageSeen[] {
  const seen: StorageSeen[] = [];
  server.use(
    http.all(`${TEST_ORIGIN}/storage/v1/*`, async ({ request }) => {
      const rec: StorageSeen = {
        method: request.method,
        url: new URL(request.url),
        headers: request.headers,
        bytes: new Uint8Array(await request.arrayBuffer()),
      };
      seen.push(rec);
      log?.push(`upload ${rec.url.pathname}`);
      const reply = await respond(rec);
      await new Promise((r) => setTimeout(r, 5));
      log?.push("upload replied");
      return reply;
    }),
  );
  return seen;
}

/** The PATCH of capture_jobs answered with the row it names; logged as "patch". */
function onJobs(log?: string[]): Recorded[] {
  return onTable("capture_jobs", (req) => {
    log?.push("patch");
    const body = req.body as { image_path?: string; status?: string };
    return HttpResponse.json([{ id: JOB_ID, ...body }]);
  });
}

const bytesOf = (seen: StorageSeen | undefined) => [...(seen?.bytes ?? [])];

/** A client that sends the owner's session, as the app's does once signed in. */
function ownerClient() {
  return createClient<Database>(TEST_ORIGIN, "test-anon-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { retry: false },
    accessToken: async () => OWNER_TOKEN,
  });
}

describe("captureImagePath: the object's name is <jobId>.<ext> (AC-1, AC-5, Block 1)", () => {
  it('the bucket is "captures"', () => {
    expect(CAPTURES_BUCKET).toBe("captures");
  });

  it.each([
    ["image/png", `${JOB_ID}.png`],
    ["image/jpeg", `${JOB_ID}.jpg`],
    ["image/webp", `${JOB_ID}.webp`],
  ])(
    "%s names the object %s: no folder, no bucket, no leading slash",
    (mime, path) => {
      expect(captureImagePath(JOB_ID, mime)).toBe(path);
    },
  );

  it.each([
    "image/gif",
    "image/svg+xml",
    "image/jpg",
    "text/plain",
    "application/octet-stream",
    "",
  ])("a type the bucket refuses (%j) has no path: null", (mime) => {
    expect(captureImagePath(JOB_ID, mime)).toBeNull();
  });

  it("depends on the job and the type only: the same job twice is one name, two jobs are two", () => {
    const first = captureImagePath(JOB_ID, "image/jpeg");
    const again = captureImagePath(JOB_ID, "image/jpeg");
    const other = captureImagePath(OTHER_JOB, "image/jpeg");
    expect(again).toBe(first);
    expect(other).toBe(`${OTHER_JOB}.jpg`);
    expect(other).not.toBe(first);
  });
});

describe("captureImagesRepo.upload: the request (AC-6, AC-1, Block 1)", () => {
  it("is one POST to /storage/v1/object/captures/<jobId>.jpg with the image's own type, x-upsert true, and exactly the downscaled bytes", async () => {
    const seen = onStorage();
    await captureImagesRepo(testClient()).upload(JOB_ID, image());

    expect(seen).toHaveLength(1);
    const [req] = seen;
    expect(req?.method).toBe("POST");
    expect(req?.url.pathname).toBe(`/storage/v1/object/captures/${JOB_ID}.jpg`);
    expect(req?.headers.get("content-type")).toBe("image/jpeg");
    expect(req?.headers.get("x-upsert")).toBe("true");
    expect(req?.bytes.byteLength).toBe(FIXTURE.byteLength);
    expect(bytesOf(req)).toStrictEqual([...FIXTURE]);
  });

  it.each([
    ["image/png", "png"],
    ["image/webp", "webp"],
  ])("a %s image is sent as %s under its own type", async (mime, ext) => {
    const seen = onStorage();
    await captureImagesRepo(testClient()).upload(JOB_ID, image(mime));
    expect(seen.map((r) => r.url.pathname)).toStrictEqual([
      `/storage/v1/object/captures/${JOB_ID}.${ext}`,
    ]);
    expect(seen[0]?.headers.get("content-type")).toBe(mime);
    expect(bytesOf(seen[0])).toStrictEqual([...FIXTURE]);
  });

  it("the body is not the base64 text, the data URL, or a multipart envelope (the size is the downscaled size)", async () => {
    const seen = onStorage();
    await captureImagesRepo(testClient()).upload(JOB_ID, image());
    const sent = seen[0]?.bytes.byteLength;
    expect(sent).toBe(16);
    expect(sent).not.toBe(BASE64.length);
    expect(sent).not.toBe(image().dataUrl.length);
    expect(seen[0]?.headers.get("content-type")).not.toMatch(/multipart/);
  });

  it("carries the owner's session: authorization is Bearer <the client's session token>", async () => {
    const seen = onStorage();
    await captureImagesRepo(ownerClient()).upload(JOB_ID, image());
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${OWNER_TOKEN}`);
    expect(seen[0]?.headers.get("apikey")).toBe("test-anon-key");
  });

  it("control: a client with no session sends Bearer <anon key>, so the header is read, not a constant", async () => {
    const seen = onStorage();
    await captureImagesRepo(testClient()).upload(JOB_ID, image());
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer test-anon-key");
  });

  it("never fetches the data URL itself (the page's CSP has no data: in connect-src)", async () => {
    onStorage();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await captureImagesRepo(testClient()).upload(JOB_ID, image());
    const urls = fetchSpy.mock.calls.map(([input]) =>
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    expect(urls.filter((u) => u.startsWith("data:"))).toStrictEqual([]);
  });
});

describe("captureImagesRepo.upload: what it resolves to (AC-1, AC-4, Block 1)", () => {
  it("a stored object is ok with the object's name", async () => {
    onStorage();
    await expect(
      captureImagesRepo(testClient()).upload(JOB_ID, image()),
    ).resolves.toStrictEqual({ status: "ok", path: `${JOB_ID}.jpg` });
  });

  it.each([
    ["403", "new row violates row-level security policy"],
    ["413", "The object exceeded the maximum allowed size"],
    ["415", "mime type image/jpeg is not supported"],
  ])(
    "a refusal (HTTP 400, statusCode %s) is an error carrying that code, the message and http 400",
    async (code, message) => {
      onStorage(() =>
        HttpResponse.json(
          { statusCode: code, error: "Refused", message },
          { status: 400 },
        ),
      );
      await expect(
        captureImagesRepo(testClient()).upload(JOB_ID, image()),
      ).resolves.toStrictEqual({ status: "error", code, message, http: 400 });
    },
  );

  it("a rejected fetch is offline, and does not throw", async () => {
    onStorage(() => HttpResponse.error());
    await expect(
      captureImagesRepo(testClient()).upload(JOB_ID, image()),
    ).resolves.toStrictEqual({ status: "offline" });
  });

  it("navigator.onLine false is offline with no request", async () => {
    const seen = onStorage();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await expect(
      captureImagesRepo(testClient()).upload(JOB_ID, image()),
    ).resolves.toStrictEqual({ status: "offline" });
    expect(seen).toHaveLength(0);
  });

  it("a type the bucket refuses is unsupported_media_type with no request", async () => {
    const seen = onStorage();
    await expect(
      captureImagesRepo(testClient()).upload(JOB_ID, image("image/gif")),
    ).resolves.toStrictEqual({
      status: "error",
      code: "unsupported_media_type",
      message: expect.any(String),
    });
    expect(seen).toHaveLength(0);
  });

  it.each([
    ["no comma", "data:image/jpeg;base64"],
    ["text atob refuses", "data:image/jpeg;base64,***"],
  ])(
    "a data URL that cannot be decoded (%s) is unreadable with no request",
    async (_label, dataUrl) => {
      const seen = onStorage();
      await expect(
        captureImagesRepo(testClient()).upload(JOB_ID, {
          dataUrl,
          mime: "image/jpeg",
        }),
      ).resolves.toStrictEqual({
        status: "error",
        code: "unreadable",
        message: expect.any(String),
      });
      expect(seen).toHaveLength(0);
    },
  );

  it("the app's instance is bound to the app's client: its upload reaches the same captures object", async () => {
    const seen = onStorage();
    await expect(captureImages.upload(JOB_ID, image())).resolves.toStrictEqual({
      status: "ok",
      path: `${JOB_ID}.jpg`,
    });
    expect(seen.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["POST", `/storage/v1/object/captures/${JOB_ID}.jpg`],
    ]);
  });
});

type Fakes = {
  upload: ReturnType<typeof vi.fn<CaptureImagesRepo["upload"]>>;
  setImagePath: ReturnType<typeof vi.fn<CaptureJobsRepo["setImagePath"]>>;
};

function fakes(): Fakes & { deps: KeepDeps } {
  const upload = vi.fn<CaptureImagesRepo["upload"]>(async (jobId) => ({
    status: "ok",
    path: `${jobId}.jpg`,
  }));
  const setImagePath = vi.fn<CaptureJobsRepo["setImagePath"]>(
    async (id, path) => ({ status: "ok", row: { id, imagePath: path } }),
  );
  return {
    upload,
    setImagePath,
    deps: { images: { upload }, jobs: { setImagePath } },
  };
}

describe("keepScreenshot: upload, then link (AC-1, AC-4, Block 3)", () => {
  it("uploads the job's image, then writes the path the upload returned on the job: kept with that path", async () => {
    const f = fakes();
    const img = image();
    await expect(keepScreenshot(JOB_ID, img, f.deps)).resolves.toStrictEqual({
      status: "kept",
      path: `${JOB_ID}.jpg`,
    });
    expect(f.upload.mock.calls).toStrictEqual([[JOB_ID, img]]);
    expect(f.setImagePath.mock.calls).toStrictEqual([
      [JOB_ID, `${JOB_ID}.jpg`],
    ]);
    expect(f.upload.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      f.setImagePath.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it.each([
    [{ status: "offline" } as const],
    [{ status: "error", code: "403", message: "refused", http: 400 } as const],
    [
      {
        status: "error",
        code: "unsupported_media_type",
        message: "x",
      } as const,
    ],
  ])(
    "an upload that is not ok (%j) is not_kept at step upload, and the job is never linked",
    async (failed) => {
      const f = fakes();
      f.upload.mockResolvedValue(failed);
      await expect(
        keepScreenshot(JOB_ID, image(), f.deps),
      ).resolves.toStrictEqual({ status: "not_kept", step: "upload" });
      expect(f.setImagePath).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ status: "conflict" } as const],
    [{ status: "offline" } as const],
    [{ status: "error", code: "42501", message: "denied", http: 403 } as const],
  ])("a link that is not ok (%j) is not_kept at step link", async (failed) => {
    const f = fakes();
    f.setImagePath.mockResolvedValue(failed);
    await expect(
      keepScreenshot(JOB_ID, image(), f.deps),
    ).resolves.toStrictEqual({ status: "not_kept", step: "link" });
    expect(f.upload).toHaveBeenCalledTimes(1);
  });

  it("never throws: an upload that rejects is not_kept at upload, a link that rejects is not_kept at link", async () => {
    const up = fakes();
    up.upload.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(
      keepScreenshot(JOB_ID, image(), up.deps),
    ).resolves.toStrictEqual({ status: "not_kept", step: "upload" });
    expect(up.setImagePath).not.toHaveBeenCalled();

    const link = fakes();
    link.setImagePath.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(
      keepScreenshot(JOB_ID, image(), link.deps),
    ).resolves.toStrictEqual({ status: "not_kept", step: "link" });
  });
});

describe("keepScreenshot at the HTTP boundary (AC-1, AC-4, Blocks 1 to 3)", () => {
  const repos = (): KeepDeps => ({
    images: captureImagesRepo(testClient()),
    jobs: captureJobsRepo(testClient()),
  });

  it("the object name in the upload's URL is the image_path the PATCH writes, and the PATCH comes after the upload's reply", async () => {
    const log: string[] = [];
    const uploads = onStorage(stored, log);
    const patches = onJobs(log);

    await expect(
      keepScreenshot(JOB_ID, image(), repos()),
    ).resolves.toStrictEqual({ status: "kept", path: `${JOB_ID}.jpg` });

    expect(log).toStrictEqual([
      `upload /storage/v1/object/captures/${JOB_ID}.jpg`,
      "upload replied",
      "patch",
    ]);
    const object = uploads[0]?.url.pathname.replace(
      "/storage/v1/object/captures/",
      "",
    );
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { image_path: object }],
    ]);
    expect(patches[0]?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
  });

  it("a refused upload (HTTP 400, statusCode 403) is not_kept at upload, and no PATCH is sent", async () => {
    onStorage(() =>
      HttpResponse.json(
        {
          statusCode: "403",
          error: "Unauthorized",
          message: "new row violates row-level security policy",
        },
        { status: 400 },
      ),
    );
    const patches = onJobs();
    await expect(
      keepScreenshot(JOB_ID, image(), repos()),
    ).resolves.toStrictEqual({ status: "not_kept", step: "upload" });
    expect(patches).toHaveLength(0);
  });

  it("a rejected fetch is not_kept at upload, and no PATCH is sent", async () => {
    onStorage(() => HttpResponse.error());
    const patches = onJobs();
    await expect(
      keepScreenshot(JOB_ID, image(), repos()),
    ).resolves.toStrictEqual({ status: "not_kept", step: "upload" });
    expect(patches).toHaveLength(0);
  });

  it("offline (navigator.onLine false) is not_kept at upload with no request at all", async () => {
    const uploads = onStorage();
    const patches = onJobs();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await expect(
      keepScreenshot(JOB_ID, image(), repos()),
    ).resolves.toStrictEqual({ status: "not_kept", step: "upload" });
    expect(uploads).toHaveLength(0);
    expect(patches).toHaveLength(0);
  });

  it("an upload stored but a link refused (zero rows back) is not_kept at link", async () => {
    const uploads = onStorage();
    onTable("capture_jobs", () => HttpResponse.json([]));
    await expect(
      keepScreenshot(JOB_ID, image(), repos()),
    ).resolves.toStrictEqual({ status: "not_kept", step: "link" });
    expect(uploads).toHaveLength(1);
  });

  it("with no deps it uses the app's repositories: the same upload, then the same PATCH", async () => {
    const uploads = onStorage();
    const patches = onJobs();
    await expect(keepScreenshot(JOB_ID, image())).resolves.toStrictEqual({
      status: "kept",
      path: `${JOB_ID}.jpg`,
    });
    expect(uploads.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["POST", `/storage/v1/object/captures/${JOB_ID}.jpg`],
    ]);
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { image_path: `${JOB_ID}.jpg` }],
    ]);
  });
});

describe("one job, one image (AC-5, Block 4)", () => {
  /**
   * A bucket as the Storage API keeps it: one object per name; a second write
   * to a name that exists is refused unless it is an upsert (statusCode 409,
   * as the API answers a duplicate).
   */
  function bucket(): Map<string, number[]> {
    const objects = new Map<string, number[]>();
    onStorage((req) => {
      const name = req.url.pathname;
      if (objects.has(name) && req.headers.get("x-upsert") !== "true") {
        return HttpResponse.json(
          {
            statusCode: "409",
            error: "Duplicate",
            message: "The resource already exists",
          },
          { status: 400 },
        );
      }
      objects.set(name, [...req.bytes]);
      return stored(req);
    });
    return objects;
  }

  it("the same job kept twice: two uploads to the same object, each an upsert, two PATCHes of the same image_path, one object in the bucket", async () => {
    const objects = bucket();
    const patches = onJobs();
    const deps: KeepDeps = {
      images: captureImagesRepo(testClient()),
      jobs: captureJobsRepo(testClient()),
    };
    const second = Uint8Array.of(0x89, 0x50, 0x00, 0xff, 0x10);

    const first = await keepScreenshot(JOB_ID, image(), deps);
    const again = await keepScreenshot(
      JOB_ID,
      image("image/jpeg", second),
      deps,
    );

    expect([first, again]).toStrictEqual([
      { status: "kept", path: `${JOB_ID}.jpg` },
      { status: "kept", path: `${JOB_ID}.jpg` },
    ]);
    expect([...objects.keys()]).toStrictEqual([
      `/storage/v1/object/captures/${JOB_ID}.jpg`,
    ]);
    expect(
      objects.get(`/storage/v1/object/captures/${JOB_ID}.jpg`),
    ).toStrictEqual([...second]);
    expect(patches.map((r) => r.body)).toStrictEqual([
      { image_path: `${JOB_ID}.jpg` },
      { image_path: `${JOB_ID}.jpg` },
    ]);
  });

  it("two jobs kept: two objects, each under its own job's name", async () => {
    const objects = bucket();
    onJobs();
    const deps: KeepDeps = {
      images: captureImagesRepo(testClient()),
      jobs: captureJobsRepo(testClient()),
    };
    await keepScreenshot(JOB_ID, image(), deps);
    await keepScreenshot(OTHER_JOB, image(), deps);
    expect([...objects.keys()]).toStrictEqual([
      `/storage/v1/object/captures/${JOB_ID}.jpg`,
      `/storage/v1/object/captures/${OTHER_JOB}.jpg`,
    ]);
  });
});

// CAL-152 Contract, Block 2 (AC-2, AC-4, AC-5). Reading the object back and
// deleting it, observed at the HTTP boundary as the upload is. SETTLED (RED's
// probe of supabase-js 2.117.3 through MSW, 2026-12-22): `download(path)` is
// one GET of /storage/v1/object/captures/<path> and resolves a Blob of the
// reply's bytes; a refusal answered HTTP 400 {statusCode:"404"} surfaces as a
// StorageApiError with status 400 and statusCode "404"; a rejected fetch as a
// StorageUnknownError with no status. `remove([path])` is one DELETE of
// /storage/v1/object/captures with the JSON body {"prefixes":[path]}, and an
// empty array back (the object was not there) is no error. MECHANICAL.

const PNG_PATH = `${JOB_ID}.png`;
/** The bytes the bucket holds for PNG_PATH: a zero byte and bytes above 127. */
const STORED = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a);

/** The object read back as the Storage API sends it: the raw bytes. */
function objectBytes(): Response {
  return new HttpResponse(STORED, { headers: { "content-type": "image/png" } });
}

/** The Storage API's reply to a read of a name the bucket does not hold. */
function notFound(): Response {
  return HttpResponse.json(
    { statusCode: "404", error: "not_found", message: "Object not found" },
    { status: 400 },
  );
}

const textOf = (seen: StorageSeen | undefined) =>
  new TextDecoder().decode(seen?.bytes ?? new Uint8Array());

describe("captureImagesRepo.download: the stored object, through the session (CAL-152 AC-2, AC-5, Block 2)", () => {
  it("is one GET of /storage/v1/object/captures/<path>, carrying the owner's session", async () => {
    const seen = onStorage(objectBytes);
    await captureImagesRepo(ownerClient()).download(PNG_PATH);

    expect(seen.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["GET", `/storage/v1/object/captures/${PNG_PATH}`],
    ]);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${OWNER_TOKEN}`);
  });

  it("a stored object is ok with a Blob holding exactly the object's bytes", async () => {
    onStorage(objectBytes);
    const result = await captureImagesRepo(testClient()).download(PNG_PATH);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.blob).toBeInstanceOf(Blob);
    expect([...new Uint8Array(await result.blob.arrayBuffer())]).toStrictEqual([
      ...STORED,
    ]);
    expect(Object.keys(result).sort()).toStrictEqual(["blob", "status"]);
  });

  it("a missing object (HTTP 400, statusCode 404) is an error carrying that code, the message and http 400", async () => {
    onStorage(notFound);
    await expect(
      captureImagesRepo(testClient()).download(PNG_PATH),
    ).resolves.toStrictEqual({
      status: "error",
      code: "404",
      message: "Object not found",
      http: 400,
    });
  });

  it("a rejected fetch is offline, and does not throw", async () => {
    onStorage(() => HttpResponse.error());
    await expect(
      captureImagesRepo(testClient()).download(PNG_PATH),
    ).resolves.toStrictEqual({ status: "offline" });
  });

  it("does not consult navigator.onLine first: with it false the GET is still sent (PO decision 6)", async () => {
    const seen = onStorage(objectBytes);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const result = await captureImagesRepo(testClient()).download(PNG_PATH);
    expect(result.status).toBe("ok");
    expect(seen).toHaveLength(1);
  });

  it("the app's instance has it, bound to the app's client", async () => {
    const seen = onStorage(objectBytes);
    const result = await captureImages.download(PNG_PATH);
    expect(result.status).toBe("ok");
    expect(seen.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["GET", `/storage/v1/object/captures/${PNG_PATH}`],
    ]);
  });
});

describe("captureImagesRepo.remove: deleting the object (CAL-152 AC-4, Block 2, PO decision 5)", () => {
  it('is one DELETE of /storage/v1/object/captures whose body is {"prefixes":[path]}, carrying the owner\'s session', async () => {
    const seen = onStorage(() => HttpResponse.json([{ name: PNG_PATH }]));
    await captureImagesRepo(ownerClient()).remove(PNG_PATH);

    expect(seen.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["DELETE", "/storage/v1/object/captures"],
    ]);
    expect(JSON.parse(textOf(seen[0]))).toStrictEqual({ prefixes: [PNG_PATH] });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${OWNER_TOKEN}`);
  });

  it("an object deleted is ok, and nothing else", async () => {
    onStorage(() => HttpResponse.json([{ name: PNG_PATH }]));
    await expect(
      captureImagesRepo(testClient()).remove(PNG_PATH),
    ).resolves.toStrictEqual({ status: "ok" });
  });

  it("an object that is not there (an empty array back) is ok too (PO decision 5)", async () => {
    onStorage(() => HttpResponse.json([]));
    await expect(
      captureImagesRepo(testClient()).remove(PNG_PATH),
    ).resolves.toStrictEqual({ status: "ok" });
  });

  it("a refusal (HTTP 400, statusCode 403) is an error carrying that code, the message and http 400", async () => {
    onStorage(() =>
      HttpResponse.json(
        {
          statusCode: "403",
          error: "Unauthorized",
          message: "new row violates row-level security policy",
        },
        { status: 400 },
      ),
    );
    await expect(
      captureImagesRepo(testClient()).remove(PNG_PATH),
    ).resolves.toStrictEqual({
      status: "error",
      code: "403",
      message: "new row violates row-level security policy",
      http: 400,
    });
  });

  it("a rejected fetch is offline, and does not throw", async () => {
    onStorage(() => HttpResponse.error());
    await expect(
      captureImagesRepo(testClient()).remove(PNG_PATH),
    ).resolves.toStrictEqual({ status: "offline" });
  });

  it("does not consult navigator.onLine first: with it false the DELETE is still sent", async () => {
    const seen = onStorage(() => HttpResponse.json([]));
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await expect(
      captureImagesRepo(testClient()).remove(PNG_PATH),
    ).resolves.toStrictEqual({ status: "ok" });
    expect(seen).toHaveLength(1);
  });

  it("the app's instance has it, bound to the app's client", async () => {
    const seen = onStorage(() => HttpResponse.json([]));
    await expect(captureImages.remove(PNG_PATH)).resolves.toStrictEqual({
      status: "ok",
    });
    expect(seen.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["DELETE", "/storage/v1/object/captures"],
    ]);
  });
});

type RemoveFakes = {
  remove: ReturnType<typeof vi.fn<CaptureImagesRepo["remove"]>>;
  setImagePath: ReturnType<typeof vi.fn<CaptureJobsRepo["setImagePath"]>>;
  deps: RemoveDeps;
};

function removeFakes(): RemoveFakes {
  const remove = vi.fn<CaptureImagesRepo["remove"]>(async () => ({
    status: "ok",
  }));
  const setImagePath = vi.fn<CaptureJobsRepo["setImagePath"]>(
    async (id, path) => ({ status: "ok", row: { id, imagePath: path } }),
  );
  return {
    remove,
    setImagePath,
    deps: { images: { remove }, jobs: { setImagePath } },
  };
}

describe("removeScreenshot: delete the object, then clear the path (CAL-152 AC-4, Block 2, PO decision 4)", () => {
  it("removes the object at `path`, then sets the job's image_path to null: removed", async () => {
    const f = removeFakes();
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, f.deps),
    ).resolves.toStrictEqual({ status: "removed" });
    expect(f.remove.mock.calls).toStrictEqual([[PNG_PATH]]);
    expect(f.setImagePath.mock.calls).toStrictEqual([[JOB_ID, null]]);
    expect(f.remove.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      f.setImagePath.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("the path is cleared only after the delete has resolved, not merely started", async () => {
    const f = removeFakes();
    let release: () => void = () => {};
    f.remove.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ status: "ok" });
        }),
    );
    const pending = removeScreenshot(JOB_ID, PNG_PATH, f.deps);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.setImagePath).not.toHaveBeenCalled();
    release();
    await expect(pending).resolves.toStrictEqual({ status: "removed" });
    expect(f.setImagePath).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ status: "offline" } as const],
    [{ status: "error", code: "403", message: "refused", http: 400 } as const],
  ])(
    "a delete that is not ok (%j) is not_removed at step delete, and the path is never cleared",
    async (failed) => {
      const f = removeFakes();
      f.remove.mockResolvedValue(failed);
      await expect(
        removeScreenshot(JOB_ID, PNG_PATH, f.deps),
      ).resolves.toStrictEqual({ status: "not_removed", step: "delete" });
      expect(f.setImagePath).not.toHaveBeenCalled();
    },
  );

  it("a delete that throws is not_removed at step delete, and the path is never cleared", async () => {
    const f = removeFakes();
    f.remove.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, f.deps),
    ).resolves.toStrictEqual({ status: "not_removed", step: "delete" });
    expect(f.setImagePath).not.toHaveBeenCalled();
  });

  it("a clear answered conflict (the job row is gone) still counts as removed (PO decision 5)", async () => {
    const f = removeFakes();
    f.setImagePath.mockResolvedValue({ status: "conflict" });
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, f.deps),
    ).resolves.toStrictEqual({ status: "removed" });
  });

  it.each([
    [{ status: "offline" } as const],
    [{ status: "error", code: "42501", message: "denied", http: 403 } as const],
  ])(
    "a clear that is not ok or conflict (%j) is not_removed at step clear",
    async (failed) => {
      const f = removeFakes();
      f.setImagePath.mockResolvedValue(failed);
      await expect(
        removeScreenshot(JOB_ID, PNG_PATH, f.deps),
      ).resolves.toStrictEqual({ status: "not_removed", step: "clear" });
      expect(f.remove).toHaveBeenCalledTimes(1);
    },
  );

  it("a clear that throws is not_removed at step clear, and does not throw", async () => {
    const f = removeFakes();
    f.setImagePath.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, f.deps),
    ).resolves.toStrictEqual({ status: "not_removed", step: "clear" });
  });

  it("calling it again after a failed clear is the retry: the delete of the now-missing object is ok, the clear succeeds, removed", async () => {
    const f = removeFakes();
    f.setImagePath.mockResolvedValueOnce({ status: "offline" });
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, f.deps),
    ).resolves.toStrictEqual({ status: "not_removed", step: "clear" });
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, f.deps),
    ).resolves.toStrictEqual({ status: "removed" });
    expect(f.remove.mock.calls).toStrictEqual([[PNG_PATH], [PNG_PATH]]);
    expect(f.setImagePath.mock.calls).toStrictEqual([
      [JOB_ID, null],
      [JOB_ID, null],
    ]);
  });
});

describe("removeScreenshot at the HTTP boundary (CAL-152 AC-4, Blocks 1 and 2)", () => {
  it("the DELETE of the object comes back before the PATCH of {image_path: null} on that job is sent", async () => {
    const log: string[] = [];
    const deletes = onStorage(
      () => HttpResponse.json([{ name: PNG_PATH }]),
      log,
    );
    const patches = onJobs(log);
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, {
        images: captureImagesRepo(testClient()),
        jobs: captureJobsRepo(testClient()),
      }),
    ).resolves.toStrictEqual({ status: "removed" });

    expect(log).toStrictEqual([
      "upload /storage/v1/object/captures",
      "upload replied",
      "patch",
    ]);
    expect(deletes.map((r) => r.method)).toStrictEqual(["DELETE"]);
    expect(JSON.parse(textOf(deletes[0]))).toStrictEqual({
      prefixes: [PNG_PATH],
    });
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { image_path: null }],
    ]);
    expect(patches[0]?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
  });

  it("a refused DELETE sends no PATCH: not_removed at delete", async () => {
    onStorage(() =>
      HttpResponse.json(
        { statusCode: "403", error: "Unauthorized", message: "denied" },
        { status: 400 },
      ),
    );
    const patches = onJobs();
    await expect(
      removeScreenshot(JOB_ID, PNG_PATH, {
        images: captureImagesRepo(testClient()),
        jobs: captureJobsRepo(testClient()),
      }),
    ).resolves.toStrictEqual({ status: "not_removed", step: "delete" });
    expect(patches).toHaveLength(0);
  });

  it("with no deps it uses the app's repositories: the same DELETE, then the same PATCH", async () => {
    const deletes = onStorage(() => HttpResponse.json([]));
    const patches = onJobs();
    await expect(removeScreenshot(JOB_ID, PNG_PATH)).resolves.toStrictEqual({
      status: "removed",
    });
    expect(deletes.map((r) => [r.method, r.url.pathname])).toStrictEqual([
      ["DELETE", "/storage/v1/object/captures"],
    ]);
    expect(patches.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { image_path: null }],
    ]);
  });
});
