import { HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureJobsRepo } from "../data/captureJobs";
import { installServer, onTable } from "../test/msw";
import {
  type CaptureSource,
  captureSources,
  createCaptureSources,
} from "./captureSource";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-152 Contract, Block 3 (AC-1, AC-4, AC-5; PO decision 2). What the sheet
// knows about an event's capture job: the server's answer, remembered on the
// device under `cc.captureSource.<jobId>` so an offline sheet can still tell
// an image capture from a text one. MECHANICAL: the key, the JSON, the calls.

installServer();

const JOB = "c0ffee00-1234-4567-89ab-cdef01234567";
const OTHER = "5d1e9f30-7a2b-4c6d-8e0f-1a2b3c4d5e6f";
const KEY = `cc.captureSource.${JOB}`;
const PATH = `${JOB}.png`;

type Get = CaptureJobsRepo["get"];

/** A Storage over a Map, every method a spy, so writes can be counted. */
function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: vi.fn((key: string) => items.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      items.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      items.delete(key);
    }),
  };
}

/** A storage whose every method throws, as a browser with storage disabled does. */
function brokenStorage() {
  const fail = () => {
    throw new DOMException("denied", "SecurityError");
  };
  return {
    getItem: vi.fn(fail),
    setItem: vi.fn(fail),
    removeItem: vi.fn(fail),
  };
}

function jobsAnswering(answer: Awaited<ReturnType<Get>>) {
  const get = vi.fn<Get>(async () => answer);
  return { get };
}

const imageRow = (imagePath: string | null) =>
  ({
    status: "ok",
    row: { id: JOB, inputKind: "image", imagePath },
  }) as const;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("remembered (Block 3)", () => {
  it("is null for a job this device has never looked up, and asks no server", () => {
    const jobs = jobsAnswering(imageRow(PATH));
    const sources = createCaptureSources(jobs, memoryStorage());
    expect(sources.remembered(JOB)).toBeNull();
    expect(jobs.get).not.toHaveBeenCalled();
  });

  it.each([
    [
      '{"inputKind":"image","imagePath":"x.png"}',
      { inputKind: "image", imagePath: "x.png" },
    ],
    [
      '{"inputKind":"image","imagePath":null}',
      { inputKind: "image", imagePath: null },
    ],
    [
      '{"inputKind":"text","imagePath":null}',
      { inputKind: "text", imagePath: null },
    ],
  ])("reads %s back as that answer", (stored, expected) => {
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      memoryStorage({ [KEY]: stored }),
    );
    expect(sources.remembered(JOB)).toStrictEqual(expected);
  });

  it.each([
    ["not JSON", "{inputKind:image"],
    ["JSON null", "null"],
    ["an array", '["image","x.png"]'],
    ["an unknown kind", '{"inputKind":"video","imagePath":null}'],
    ["a numeric path", '{"inputKind":"image","imagePath":7}'],
    ["a missing path", '{"inputKind":"image"}'],
    ["a missing kind", '{"imagePath":"x.png"}'],
    ["an extra key", '{"inputKind":"image","imagePath":"x.png","at":1}'],
  ])("a stored value that is %s reads as null", (_label, stored) => {
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      memoryStorage({ [KEY]: stored }),
    );
    expect(sources.remembered(JOB)).toBeNull();
  });

  it("is per job: another job's entry is not this one's", () => {
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      memoryStorage({
        [`cc.captureSource.${OTHER}`]:
          '{"inputKind":"image","imagePath":"o.png"}',
      }),
    );
    expect(sources.remembered(JOB)).toBeNull();
  });

  it("a storage that throws reads as null, and does not throw", () => {
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      brokenStorage(),
    );
    expect(() => sources.remembered(JOB)).not.toThrow();
    expect(sources.remembered(JOB)).toBeNull();
  });
});

describe("lookup (Block 3)", () => {
  it("asks the server once, for this job", async () => {
    const jobs = jobsAnswering(imageRow(PATH));
    await createCaptureSources(jobs, memoryStorage()).lookup(JOB);
    expect(jobs.get.mock.calls).toStrictEqual([[JOB]]);
  });

  it("an image job with a stored path resolves to it and is remembered under cc.captureSource.<jobId> as exactly that JSON", async () => {
    const storage = memoryStorage();
    const sources = createCaptureSources(
      jobsAnswering(imageRow(PATH)),
      storage,
    );
    await expect(sources.lookup(JOB)).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    } satisfies CaptureSource);
    expect([...storage.items]).toStrictEqual([
      [KEY, `{"inputKind":"image","imagePath":"${PATH}"}`],
    ]);
    expect(sources.remembered(JOB)).toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    });
  });

  it("an image job with no stored image resolves to imagePath null, remembered", async () => {
    const storage = memoryStorage();
    const sources = createCaptureSources(
      jobsAnswering(imageRow(null)),
      storage,
    );
    await expect(sources.lookup(JOB)).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: null,
    });
    expect(storage.items.get(KEY)).toBe(
      '{"inputKind":"image","imagePath":null}',
    );
  });

  it.each(["text", "audio", ""])(
    "input_kind %j (anything but image) resolves to text",
    async (inputKind) => {
      const storage = memoryStorage();
      const sources = createCaptureSources(
        jobsAnswering({
          status: "ok",
          row: { id: JOB, inputKind, imagePath: null },
        }),
        storage,
      );
      await expect(sources.lookup(JOB)).resolves.toStrictEqual({
        inputKind: "text",
        imagePath: null,
      });
      expect(storage.items.get(KEY)).toBe(
        '{"inputKind":"text","imagePath":null}',
      );
    },
  );

  it("a newer answer replaces the remembered one: a path removed elsewhere is forgotten here", async () => {
    const storage = memoryStorage({
      [KEY]: `{"inputKind":"image","imagePath":"${PATH}"}`,
    });
    const sources = createCaptureSources(
      jobsAnswering(imageRow(null)),
      storage,
    );
    await sources.lookup(JOB);
    expect(sources.remembered(JOB)).toStrictEqual({
      inputKind: "image",
      imagePath: null,
    });
  });

  it("conflict (no such job) forgets the job and resolves to null", async () => {
    const storage = memoryStorage({
      [KEY]: `{"inputKind":"image","imagePath":"${PATH}"}`,
    });
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      storage,
    );
    await expect(sources.lookup(JOB)).resolves.toBeNull();
    expect(storage.items.has(KEY)).toBe(false);
    expect(sources.remembered(JOB)).toBeNull();
  });

  it.each([
    [{ status: "offline" } as const],
    [{ status: "error", code: "500", message: "boom", http: 500 } as const],
  ])(
    "%j changes nothing and resolves to what is remembered",
    async (failed) => {
      const storage = memoryStorage({
        [KEY]: `{"inputKind":"image","imagePath":"${PATH}"}`,
      });
      const sources = createCaptureSources(jobsAnswering(failed), storage);
      await expect(sources.lookup(JOB)).resolves.toStrictEqual({
        inputKind: "image",
        imagePath: PATH,
      });
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
    },
  );

  it("offline with nothing remembered resolves to null", async () => {
    const sources = createCaptureSources(
      jobsAnswering({ status: "offline" }),
      memoryStorage(),
    );
    await expect(sources.lookup(JOB)).resolves.toBeNull();
  });

  it("a get that throws changes nothing, resolves to what is remembered, and does not reject", async () => {
    const storage = memoryStorage({
      [KEY]: '{"inputKind":"text","imagePath":null}',
    });
    const get = vi.fn<Get>(async () => {
      throw new TypeError("Failed to fetch");
    });
    const sources = createCaptureSources({ get }, storage);
    await expect(sources.lookup(JOB)).resolves.toStrictEqual({
      inputKind: "text",
      imagePath: null,
    });
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("a storage that throws on write still resolves to the server's answer", async () => {
    const sources = createCaptureSources(
      jobsAnswering(imageRow(PATH)),
      brokenStorage(),
    );
    await expect(sources.lookup(JOB)).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    });
  });
});

describe("imageRemoved (Block 3, AC-4)", () => {
  it("keeps the remembered kind and loses the path", () => {
    const storage = memoryStorage({
      [KEY]: `{"inputKind":"image","imagePath":"${PATH}"}`,
    });
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      storage,
    );
    sources.imageRemoved(JOB);
    expect(storage.items.get(KEY)).toBe(
      '{"inputKind":"image","imagePath":null}',
    );
    expect(sources.remembered(JOB)).toStrictEqual({
      inputKind: "image",
      imagePath: null,
    });
  });

  it("with nothing remembered writes an image capture with no path: only an image capture can have had one removed", () => {
    const storage = memoryStorage();
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      storage,
    );
    sources.imageRemoved(JOB);
    expect(storage.items.get(KEY)).toBe(
      '{"inputKind":"image","imagePath":null}',
    );
  });

  it("touches only that job's entry", () => {
    const other = `{"inputKind":"image","imagePath":"${OTHER}.png"}`;
    const storage = memoryStorage({ [`cc.captureSource.${OTHER}`]: other });
    createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      storage,
    ).imageRemoved(JOB);
    expect(storage.items.get(`cc.captureSource.${OTHER}`)).toBe(other);
  });

  it("a storage that throws does not throw", () => {
    const sources = createCaptureSources(
      jobsAnswering({ status: "conflict" }),
      brokenStorage(),
    );
    expect(() => sources.imageRemoved(JOB)).not.toThrow();
  });
});

describe("a lookup overtaken by a Remove (Block 3, R-2, AC-4)", () => {
  type Answer = Awaited<ReturnType<Get>>;

  /** A `get` whose calls stay in flight until the test answers them, by call order. */
  function jobsInFlight() {
    const calls: ((answer: Answer) => void)[] = [];
    const get = vi.fn<Get>(
      () =>
        new Promise<Answer>((resolve) => {
          calls.push(resolve);
        }),
    );
    const answer = (call: number, value: Answer) => {
      const resolve = calls[call];
      if (resolve === undefined) throw new Error(`no get call ${call}`);
      resolve(value);
    };
    return { get, answer };
  }

  const WITH_PATH = `{"inputKind":"image","imagePath":"${PATH}"}`;
  const NO_PATH = '{"inputKind":"image","imagePath":null}';

  it("an answer read before the Remove does not bring the path back: it resolves to no image, and that is what is stored", async () => {
    const storage = memoryStorage({ [KEY]: WITH_PATH });
    const jobs = jobsInFlight();
    const sources = createCaptureSources(jobs, storage);
    const looking = sources.lookup(JOB);
    sources.imageRemoved(JOB);
    jobs.answer(0, imageRow(PATH));
    await expect(looking).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: null,
    });
    expect(storage.items.get(KEY)).toBe(NO_PATH);
  });

  it("with a storage that throws, the overtaken answer still resolves to an image capture with no image", async () => {
    const jobs = jobsInFlight();
    const sources = createCaptureSources(jobs, brokenStorage());
    const looking = sources.lookup(JOB);
    sources.imageRemoved(JOB);
    jobs.answer(0, imageRow(PATH));
    await expect(looking).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: null,
    });
  });

  it("two lookups in flight across one Remove both lose the path", async () => {
    const storage = memoryStorage({ [KEY]: WITH_PATH });
    const jobs = jobsInFlight();
    const sources = createCaptureSources(jobs, storage);
    const looking = [sources.lookup(JOB), sources.lookup(JOB)];
    sources.imageRemoved(JOB);
    jobs.answer(0, imageRow(PATH));
    jobs.answer(1, imageRow(PATH));
    await expect(Promise.all(looking)).resolves.toStrictEqual([
      { inputKind: "image", imagePath: null },
      { inputKind: "image", imagePath: null },
    ]);
    expect(storage.items.get(KEY)).toBe(NO_PATH);
  });

  it("control: a Remove of another job leaves this job's lookup its path", async () => {
    const storage = memoryStorage({ [KEY]: WITH_PATH });
    const jobs = jobsInFlight();
    const sources = createCaptureSources(jobs, storage);
    const looking = sources.lookup(JOB);
    sources.imageRemoved(OTHER);
    jobs.answer(0, imageRow(PATH));
    await expect(looking).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    });
    expect(storage.items.get(KEY)).toBe(WITH_PATH);
  });

  it("control: a lookup called after the Remove shows the server's answer as it is", async () => {
    const storage = memoryStorage({ [KEY]: WITH_PATH });
    const jobs = jobsInFlight();
    const sources = createCaptureSources(jobs, storage);
    sources.imageRemoved(JOB);
    const looking = sources.lookup(JOB);
    jobs.answer(0, imageRow(PATH));
    await expect(looking).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    });
    expect(storage.items.get(KEY)).toBe(WITH_PATH);
  });
});

describe("the defaults (Block 3)", () => {
  it("with no storage given it remembers in localStorage", async () => {
    const sources = createCaptureSources(jobsAnswering(imageRow(PATH)));
    await sources.lookup(JOB);
    expect(localStorage.getItem(KEY)).toBe(
      `{"inputKind":"image","imagePath":"${PATH}"}`,
    );
  });

  it("the app's captureSources asks capture_jobs through the app's client and remembers in localStorage", async () => {
    const seen = onTable("capture_jobs", () =>
      HttpResponse.json([{ id: JOB, input_kind: "image", image_path: PATH }]),
    );
    await expect(captureSources.lookup(JOB)).resolves.toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    });
    expect(
      seen.map((r) => [r.method, r.url.searchParams.get("id")]),
    ).toStrictEqual([["GET", `eq.${JOB}`]]);
    expect(captureSources.remembered(JOB)).toStrictEqual({
      inputKind: "image",
      imagePath: PATH,
    });
  });
});
