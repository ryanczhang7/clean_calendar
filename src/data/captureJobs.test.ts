import { HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { Proposal } from "../../shared/captureSchema";
import {
  installServer,
  onTable,
  pgError,
  preferTokens,
  testClient,
} from "../test/msw";
import { captureJobs, captureJobsRepo } from "./captureJobs";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-020 Contract, Block 6 (AC-5, AC-6; PO decision 5). The job repository
// in the kinds.ts shape: a real supabase-js client at TEST_ORIGIN, MSW
// answering /rest/v1/capture_jobs (src/test/msw.ts). It only ever PATCHes
// `status`; jobs are created by the function (CAL-018). MECHANICAL.

installServer();

const JOB_ID = "0b6c2a7e-3f4d-4c1a-9e2b-7d8f9a0b1c2d";

describe("captureJobs.setStatus (AC-5, AC-6, Block 6)", () => {
  it.each(["confirmed", "discarded"] as const)(
    "%s is one PATCH of {status} on capture_jobs?id=eq.<id>, and nothing else",
    async (status) => {
      const seen = onTable("capture_jobs", () =>
        HttpResponse.json([{ id: JOB_ID, status }]),
      );
      await captureJobsRepo(testClient()).setStatus(JOB_ID, status);

      expect(seen).toHaveLength(1);
      const [req] = seen;
      expect(req?.method).toBe("PATCH");
      expect(req?.url.pathname).toBe("/rest/v1/capture_jobs");
      expect(req?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
      expect(req?.url.searchParams.getAll("id")).toHaveLength(1);
      expect(req?.body).toStrictEqual({ status });
    },
  );

  it("asks for the updated row back, so zero rows can be told from one", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    await captureJobsRepo(testClient()).setStatus(JOB_ID, "confirmed");
    expect(preferTokens(seen[0]?.prefer ?? null)).toContain(
      "return=representation",
    );
  });

  it("one row back is ok with that row's id and status", async () => {
    onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    await expect(
      captureJobsRepo(testClient()).setStatus(JOB_ID, "confirmed"),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, status: "confirmed" },
    });
  });

  it("zero rows back (no such job, or not the owner's) is conflict", async () => {
    onTable("capture_jobs", () => HttpResponse.json([]));
    await expect(
      captureJobsRepo(testClient()).setStatus(JOB_ID, "discarded"),
    ).resolves.toStrictEqual({ status: "conflict" });
  });

  it("an HTTP refusal is an error carrying PostgREST's code, message and the status", async () => {
    onTable("capture_jobs", () =>
      pgError(403, "42501", "permission denied for table capture_jobs"),
    );
    await expect(
      captureJobsRepo(testClient()).setStatus(JOB_ID, "confirmed"),
    ).resolves.toStrictEqual({
      status: "error",
      code: "42501",
      message: "permission denied for table capture_jobs",
      http: 403,
    });
  });

  it("a rejected fetch is offline, and does not throw", async () => {
    onTable("capture_jobs", () => HttpResponse.error());
    await expect(
      captureJobsRepo(testClient()).setStatus(JOB_ID, "confirmed"),
    ).resolves.toStrictEqual({ status: "offline" });
  });
});

describe("captureJobs, the app's instance (Block 6)", () => {
  it("is bound to the app's client: its PATCH reaches the same capture_jobs endpoint", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "discarded" }]),
    );
    await expect(
      captureJobs.setStatus(JOB_ID, "discarded"),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, status: "discarded" },
    });
    expect(seen.map((r) => r.method)).toStrictEqual(["PATCH"]);
  });
});

// CAL-151 Contract, Block 2 (AC-1). `setImagePath` writes the stored
// screenshot's object name on the job: one PATCH of exactly {image_path},
// straight to PostgREST, `.select("id, image_path")` and never `.single()`,
// through fromPostgrestOne as setStatus is. MECHANICAL.

const IMAGE_PATH = `${JOB_ID}.jpg`;

describe("captureJobs.setImagePath (CAL-151 AC-1, Block 2)", () => {
  it("is one PATCH of exactly {image_path} on capture_jobs?id=eq.<id>: no status, nothing else", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, image_path: IMAGE_PATH }]),
    );
    await captureJobsRepo(testClient()).setImagePath(JOB_ID, IMAGE_PATH);

    expect(seen).toHaveLength(1);
    const [req] = seen;
    expect(req?.method).toBe("PATCH");
    expect(req?.url.pathname).toBe("/rest/v1/capture_jobs");
    expect(req?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
    expect(req?.url.searchParams.getAll("id")).toHaveLength(1);
    expect(req?.body).toStrictEqual({ image_path: IMAGE_PATH });
  });

  it("asks for id and image_path back, as the representation, so zero rows can be told from one", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, image_path: IMAGE_PATH }]),
    );
    await captureJobsRepo(testClient()).setImagePath(JOB_ID, IMAGE_PATH);
    expect(seen[0]?.url.searchParams.get("select")).toBe("id,image_path");
    expect(preferTokens(seen[0]?.prefer ?? null)).toContain(
      "return=representation",
    );
  });

  it("one row back is ok with that row's id and imagePath", async () => {
    onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, image_path: IMAGE_PATH }]),
    );
    await expect(
      captureJobsRepo(testClient()).setImagePath(JOB_ID, IMAGE_PATH),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, imagePath: IMAGE_PATH },
    });
  });

  it("zero rows back (no such job, or not the owner's) is conflict", async () => {
    onTable("capture_jobs", () => HttpResponse.json([]));
    await expect(
      captureJobsRepo(testClient()).setImagePath(JOB_ID, IMAGE_PATH),
    ).resolves.toStrictEqual({ status: "conflict" });
  });

  it("an HTTP refusal is an error carrying PostgREST's code, message and the status", async () => {
    onTable("capture_jobs", () =>
      pgError(403, "42501", "permission denied for table capture_jobs"),
    );
    await expect(
      captureJobsRepo(testClient()).setImagePath(JOB_ID, IMAGE_PATH),
    ).resolves.toStrictEqual({
      status: "error",
      code: "42501",
      message: "permission denied for table capture_jobs",
      http: 403,
    });
  });

  it("a rejected fetch is offline, and does not throw", async () => {
    onTable("capture_jobs", () => HttpResponse.error());
    await expect(
      captureJobsRepo(testClient()).setImagePath(JOB_ID, IMAGE_PATH),
    ).resolves.toStrictEqual({ status: "offline" });
  });

  it("the app's instance has it too, bound to the app's client", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, image_path: IMAGE_PATH }]),
    );
    await expect(
      captureJobs.setImagePath(JOB_ID, IMAGE_PATH),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, imagePath: IMAGE_PATH },
    });
    expect(seen.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { image_path: IMAGE_PATH }],
    ]);
  });
});

// CAL-152 Contract, Block 1 (AC-1, AC-4). `get` reads the three columns the
// sheet needs, `.select("id, input_kind, image_path").eq("id", id)` through
// fromPostgrestOne, never `.single()`; `setImagePath` is widened to take null,
// which clears the path (the Remove's second step). MECHANICAL.

describe("captureJobs.get (CAL-152 AC-1, Block 1)", () => {
  it("is one GET of capture_jobs?id=eq.<id> selecting exactly id, input_kind and image_path, with no body", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([
        { id: JOB_ID, input_kind: "image", image_path: IMAGE_PATH },
      ]),
    );
    await captureJobsRepo(testClient()).get(JOB_ID);

    expect(seen).toHaveLength(1);
    const [req] = seen;
    expect(req?.method).toBe("GET");
    expect(req?.url.pathname).toBe("/rest/v1/capture_jobs");
    expect(req?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
    expect(req?.url.searchParams.getAll("id")).toHaveLength(1);
    expect(req?.url.searchParams.get("select")).toBe(
      "id,input_kind,image_path",
    );
    expect(req?.body).toBeUndefined();
  });

  it("one row back is ok with id, inputKind and imagePath, camel-cased", async () => {
    onTable("capture_jobs", () =>
      HttpResponse.json([
        { id: JOB_ID, input_kind: "image", image_path: IMAGE_PATH },
      ]),
    );
    await expect(
      captureJobsRepo(testClient()).get(JOB_ID),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, inputKind: "image", imagePath: IMAGE_PATH },
    });
  });

  it("a text capture's row (image_path null) is ok with imagePath null and inputKind text", async () => {
    onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, input_kind: "text", image_path: null }]),
    );
    await expect(
      captureJobsRepo(testClient()).get(JOB_ID),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, inputKind: "text", imagePath: null },
    });
  });

  it("zero rows back (no such job, or not the owner's) is conflict, not an error: never .single()", async () => {
    onTable("capture_jobs", () => HttpResponse.json([]));
    await expect(
      captureJobsRepo(testClient()).get(JOB_ID),
    ).resolves.toStrictEqual({ status: "conflict" });
  });

  it("an HTTP refusal is an error carrying PostgREST's code, message and the status", async () => {
    onTable("capture_jobs", () =>
      pgError(403, "42501", "permission denied for table capture_jobs"),
    );
    await expect(
      captureJobsRepo(testClient()).get(JOB_ID),
    ).resolves.toStrictEqual({
      status: "error",
      code: "42501",
      message: "permission denied for table capture_jobs",
      http: 403,
    });
  });

  it("a rejected fetch is offline, and does not throw", async () => {
    onTable("capture_jobs", () => HttpResponse.error());
    await expect(
      captureJobsRepo(testClient()).get(JOB_ID),
    ).resolves.toStrictEqual({ status: "offline" });
  });

  it("the app's instance has it too, bound to the app's client", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([
        { id: JOB_ID, input_kind: "image", image_path: IMAGE_PATH },
      ]),
    );
    await expect(captureJobs.get(JOB_ID)).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, inputKind: "image", imagePath: IMAGE_PATH },
    });
    expect(seen.map((r) => r.method)).toStrictEqual(["GET"]);
  });
});

describe("captureJobs.setImagePath(id, null) clears the path (CAL-152 AC-4, Block 1)", () => {
  it('is one PATCH whose body is exactly {"image_path":null}', async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, image_path: null }]),
    );
    await captureJobsRepo(testClient()).setImagePath(JOB_ID, null);

    expect(seen).toHaveLength(1);
    const [req] = seen;
    expect(req?.method).toBe("PATCH");
    expect(req?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
    expect(req?.body).toStrictEqual({ image_path: null });
    expect(Object.hasOwn(req?.body as object, "image_path")).toBe(true);
  });

  it("one row back is ok with imagePath null; zero rows back is conflict", async () => {
    onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, image_path: null }]),
    );
    await expect(
      captureJobsRepo(testClient()).setImagePath(JOB_ID, null),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, imagePath: null },
    });

    onTable("capture_jobs", () => HttpResponse.json([]));
    await expect(
      captureJobsRepo(testClient()).setImagePath(JOB_ID, null),
    ).resolves.toStrictEqual({ status: "conflict" });
  });
});

// CAL-153 Contract, Block 5 (AC-2 to AC-6). `confirm` marks the job confirmed
// and records what the owner saved, in ONE PATCH of exactly {status, saved}:
// the two land together or not at all. `.select("id, status")` through
// fromPostgrestOne, as setStatus is. MECHANICAL.

const SAVED: (Proposal | null)[] = [
  null,
  {
    title: "Dinner with Sam",
    startsAt: "2026-11-03T19:30",
    endsAt: null,
    allDay: false,
    location: null,
    kindName: "Dining",
  },
  null,
];

describe("captureJobs.confirm (CAL-153 AC-2 to AC-6, Block 5)", () => {
  it('is one PATCH of exactly {status: "confirmed", saved} on capture_jobs?id=eq.<id>: no proposal, no image_path, the nulls in place', async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    await captureJobsRepo(testClient()).confirm(JOB_ID, SAVED);

    expect(seen).toHaveLength(1);
    const [req] = seen;
    expect(req?.method).toBe("PATCH");
    expect(req?.url.pathname).toBe("/rest/v1/capture_jobs");
    expect(req?.url.searchParams.get("id")).toBe(`eq.${JOB_ID}`);
    expect(req?.url.searchParams.getAll("id")).toHaveLength(1);
    expect(req?.body).toStrictEqual({
      status: "confirmed",
      saved: [
        null,
        {
          title: "Dinner with Sam",
          startsAt: "2026-11-03T19:30",
          endsAt: null,
          allDay: false,
          location: null,
          kindName: "Dining",
        },
        null,
      ],
    });
  });

  it("asks for id and status back, as the representation, so zero rows can be told from one", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    await captureJobsRepo(testClient()).confirm(JOB_ID, SAVED);
    expect(seen[0]?.url.searchParams.get("select")).toBe("id,status");
    expect(preferTokens(seen[0]?.prefer ?? null)).toContain(
      "return=representation",
    );
  });

  it("one row back is ok with that row's id and status", async () => {
    onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    await expect(
      captureJobsRepo(testClient()).confirm(JOB_ID, SAVED),
    ).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, status: "confirmed" },
    });
  });

  it("zero rows back (no such job, or not the owner's) is conflict", async () => {
    onTable("capture_jobs", () => HttpResponse.json([]));
    await expect(
      captureJobsRepo(testClient()).confirm(JOB_ID, SAVED),
    ).resolves.toStrictEqual({ status: "conflict" });
  });

  it("a schema without the column is an error carrying PostgREST's code, message and the status, and is not retried", async () => {
    const message =
      "Could not find the 'saved' column of 'capture_jobs' in the schema cache";
    const seen = onTable("capture_jobs", () =>
      pgError(400, "PGRST204", message),
    );
    await expect(
      captureJobsRepo(testClient()).confirm(JOB_ID, SAVED),
    ).resolves.toStrictEqual({
      status: "error",
      code: "PGRST204",
      message,
      http: 400,
    });
    expect(seen).toHaveLength(1);
  });

  it("a rejected fetch is offline, and does not throw", async () => {
    onTable("capture_jobs", () => HttpResponse.error());
    await expect(
      captureJobsRepo(testClient()).confirm(JOB_ID, SAVED),
    ).resolves.toStrictEqual({ status: "offline" });
  });

  it("the app's instance has it too, bound to the app's client", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB_ID, status: "confirmed" }]),
    );
    await expect(captureJobs.confirm(JOB_ID, [null])).resolves.toStrictEqual({
      status: "ok",
      row: { id: JOB_ID, status: "confirmed" },
    });
    expect(seen.map((r) => [r.method, r.body])).toStrictEqual([
      ["PATCH", { status: "confirmed", saved: [null] }],
    ]);
  });
});
