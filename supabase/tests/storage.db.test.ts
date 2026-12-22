// CAL-150: a private place to keep capture screenshots - the Storage bucket
// `captures` and `capture_jobs.image_path`, migration 0009. Needs a running
// local stack with the migrations applied (`pnpm exec supabase db reset`).
//
// Every Storage answer pinned here was MEASURED on the local stack (CLI
// 2.120.0, storage schema migration 73) with a throwaway bucket and
// throwaway policies, 2026-12-21; the story's Handoff has the output.
//
// Two measured facts shape every refusal below:
//   * a list or a remove against a bucket that does not exist answers an
//     empty list and NO error, exactly as a refused list or remove does. So
//     "the object is absent" is never asserted without first proving the
//     bucket exists (`bucketExists`), or a refusal would pass against a
//     missing bucket;
//   * a refused upload answers statusCode "403", a refused download "404"
//     (the API does not say "forbidden" for an object a policy hides), an
//     oversized upload "413" and a refused type "415". A missing bucket
//     answers "404" Bucket not found to every write, so each refused write is
//     pinned by its own code, and the refused download by "404" AND by the
//     owner reading the same object.
//
// Objects are named uniquely per test and removed in afterEach through the
// SERVICE client's Storage API, never by SQL (a direct delete from
// storage.objects is refused, 42501, by the storage schema's own trigger).
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  anonClient,
  clientFor,
  closeSql,
  LOOKALIKE_EMAIL,
  type LocalEnv,
  loadLocalEnv,
  OTHER_EMAIL,
  OWNER_EMAIL,
  serviceClient,
  sql,
  truncateClientTables,
} from "./helpers";

// Budget: every call is one local HTTP round trip or statement; the largest
// is a 4 MiB upload, measured at 191 ms on the local stack (2026-12-21, a
// probe, not CI). 30 s is the other db suites' budget and also covers a cold
// `supabase status` and three sign-ins in beforeAll. It is given to every
// test and every hook in the file.
const BUDGET_MS = 30_000;

/** Contract Block 1: the bucket id every client call names. */
const BUCKET = "captures";
/** Contract Block 1: 4 MiB, MAX_IMAGE_BYTES of src/capture/downscale.ts. Written out, not imported. */
const MAX_BYTES = 4194304;
/** Contract Block 1: ACCEPTED of src/capture/downscale.ts. Written out, not imported. */
const MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** Contract Block 4: the public bucket that gives the public-URL check its positive control. */
const CONTROL_BUCKET = "captures-public-control";

/** Storage API answers, measured (see the header). */
const REFUSED_WRITE = "403";
const REFUSED_READ = "404";
const TOO_LARGE = "413";
const WRONG_TYPE = "415";

/** pg_policies' rendering of the one predicate, measured on a probe bucket. */
const PREDICATE = "((bucket_id = 'captures'::text) AND is_owner())";

let env: LocalEnv;
let owner: SupabaseClient;
let others: [label: string, client: () => SupabaseClient][];

/** Every object name a test placed or tried to place, removed in afterEach. */
let placed: string[] = [];

beforeAll(async () => {
  env = await loadLocalEnv();
  owner = await clientFor(env, OWNER_EMAIL);
  const other = await clientFor(env, OTHER_EMAIL);
  const lookalike = await clientFor(env, LOOKALIKE_EMAIL);
  others = [
    [`another e-mail (${OTHER_EMAIL})`, () => other],
    [`the lookalike e-mail (${LOOKALIKE_EMAIL})`, () => lookalike],
    ["the anon key with no session", () => anonClient(env)],
  ];
}, BUDGET_MS);

afterAll(async () => {
  await closeSql();
}, BUDGET_MS);

beforeEach(async () => {
  placed = [];
  await truncateClientTables(env);
}, BUDGET_MS);

afterEach(async () => {
  const svc = serviceClient(env);
  if (placed.length > 0) {
    const { error } = await svc.storage.from(BUCKET).remove(placed);
    if (error && !isNoSuchBucket(error)) throw error;
  }
  const emptied = await svc.storage.emptyBucket(CONTROL_BUCKET);
  if (emptied.error && !isNoSuchBucket(emptied.error)) throw emptied.error;
  const deleted = await svc.storage.deleteBucket(CONTROL_BUCKET);
  if (deleted.error && !isNoSuchBucket(deleted.error)) throw deleted.error;
}, BUDGET_MS);

// ---------------------------------------------------------------------------
// Helpers.

/** The Storage API's own code ("403", "404", "413", "415"), or undefined. */
function codeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === "string" ? code : undefined;
}

/** Cleanup tolerates "bucket not found" (RED: no bucket yet) and nothing else. */
function isNoSuchBucket(error: unknown): boolean {
  return (
    codeOf(error) === "404" &&
    /bucket not found/i.test((error as { message?: string }).message ?? "")
  );
}

/** A unique object name, registered for cleanup. */
function newName(ext = "jpg"): string {
  const name = `cal150-${randomUUID()}.${ext}`;
  placed.push(name);
  return name;
}

/** `n` distinctive bytes (not all zeros), different per `seed`. */
function bytesOf(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 255;
  return out;
}

async function bytesOfBlob(blob: Blob | null): Promise<Uint8Array | null> {
  return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
}

/**
 * Throws unless the service role sees the bucket. A list or remove against a
 * missing bucket answers [] with no error (measured), so every "absent"
 * below goes through this first.
 */
async function bucketExists(): Promise<void> {
  const { data, error } = await serviceClient(env).storage.getBucket(BUCKET);
  if (error || !data) {
    throw new Error(
      `the bucket '${BUCKET}' does not exist: ${error?.message ?? "no data"}`,
    );
  }
}

/** Is `name` in the bucket, as the service role sees it (bypasses policies)? */
async function stored(name: string): Promise<boolean> {
  await bucketExists();
  const { data, error } = await serviceClient(env)
    .storage.from(BUCKET)
    .list("", { search: name, limit: 100 });
  expect(error).toBeNull();
  return (data ?? []).some((o) => o.name === name);
}

/** Size of `name` in the bucket as the service role sees it, or null. */
async function storedSize(name: string): Promise<number | null> {
  await bucketExists();
  const { data, error } = await serviceClient(env)
    .storage.from(BUCKET)
    .list("", { search: name, limit: 100 });
  expect(error).toBeNull();
  const found = (data ?? []).find((o) => o.name === name);
  return found ? Number(found.metadata?.size) : null;
}

/** Place an object through the service client (a fixture; bypasses policies). */
async function place(name: string, bytes: Uint8Array): Promise<void> {
  const { error } = await serviceClient(env)
    .storage.from(BUCKET)
    .upload(name, bytes, { contentType: "image/jpeg", upsert: false });
  if (error) {
    throw new Error(
      `fixture: the service client could not place ${name} in '${BUCKET}': ` +
        `${codeOf(error)} ${error.message}`,
    );
  }
}

/** The owner reads `name` back; the bytes, or null with the error. */
async function ownerReads(name: string): Promise<Uint8Array | null> {
  const { data, error } = await owner.storage.from(BUCKET).download(name);
  expect(error).toBeNull();
  return bytesOfBlob(data);
}

/** A capture_jobs row placed by the service client. */
async function insertJob(): Promise<string> {
  const { data, error } = await serviceClient(env)
    .from("capture_jobs")
    .insert({ input_kind: "image", input_hash: randomUUID(), model: "test" })
    .select("id")
    .single();
  if (error || !data) {
    throw new Error(`fixture: capture_jobs insert failed: ${error?.message}`);
  }
  return (data as { id: string }).id;
}

/** image_path of a job as the service role reads it. */
async function serviceImagePath(id: string): Promise<unknown> {
  const { data, error } = await serviceClient(env)
    .from("capture_jobs")
    .select("id, image_path")
    .eq("id", id)
    .single();
  expect(error).toBeNull();
  return (data as { image_path: unknown } | null)?.image_path;
}

// ---------------------------------------------------------------------------

describe("AC-1: the bucket captures is private and carries the Contract's limits", () => {
  it(
    "storage.buckets holds captures, not public, limited to 4194304 bytes and exactly png, jpeg and webp",
    async () => {
      const rows = await sql(env)<
        {
          id: string;
          name: string;
          public: boolean | null;
          file_size_limit: string | null;
          allowed_mime_types: string[] | null;
        }[]
      >`
      select id, name, public, file_size_limit, allowed_mime_types
      from storage.buckets where id = ${BUCKET}`;
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row?.name).toBe(BUCKET);
      expect(row?.public).toBe(false);
      // bigint: `postgres` returns it as a string (measured).
      expect(row?.file_size_limit).toBe(String(MAX_BYTES));
      expect([...(row?.allowed_mime_types ?? [])].sort()).toEqual(
        [...MIME_TYPES].sort(),
      );
      expect(row?.allowed_mime_types).toHaveLength(3);
    },
    BUDGET_MS,
  );

  it(
    "storage.objects has exactly the four captures policies, for authenticated, on bucket_id = 'captures' and is_owner()",
    async () => {
      const rows = await sql(env)<
        {
          policyname: string;
          cmd: string;
          roles: string[];
          qual: string | null;
          with_check: string | null;
        }[]
      >`
      select policyname, cmd, roles, qual, with_check from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and (coalesce(qual, '') like '%captures%'
             or coalesce(with_check, '') like '%captures%'
             or policyname like '%captures%')
      order by policyname`;
      const unq = (s: string | null): string | null =>
        s === null ? null : s.replaceAll("public.", "");
      expect(
        rows.map((r) => [
          r.policyname,
          r.cmd,
          r.roles,
          unq(r.qual),
          unq(r.with_check),
        ]),
      ).toEqual([
        ["captures_delete_owner", "DELETE", ["authenticated"], PREDICATE, null],
        ["captures_insert_owner", "INSERT", ["authenticated"], null, PREDICATE],
        ["captures_select_owner", "SELECT", ["authenticated"], PREDICATE, null],
        [
          "captures_update_owner",
          "UPDATE",
          ["authenticated"],
          PREDICATE,
          PREDICATE,
        ],
      ]);
    },
    BUDGET_MS,
  );

  it(
    `the owner stores an image of exactly ${MAX_BYTES} bytes`,
    async () => {
      const name = newName();
      const { error } = await owner.storage
        .from(BUCKET)
        .upload(name, bytesOf(MAX_BYTES), { contentType: "image/jpeg" });
      expect(error).toBeNull();
      expect(await storedSize(name)).toBe(MAX_BYTES);
    },
    BUDGET_MS,
  );

  it(
    `the owner is refused an image of ${MAX_BYTES + 1} bytes (413) and nothing is stored`,
    async () => {
      const name = newName();
      const { data, error } = await owner.storage
        .from(BUCKET)
        .upload(name, bytesOf(MAX_BYTES + 1), { contentType: "image/jpeg" });
      expect(codeOf(error)).toBe(TOO_LARGE);
      expect(data).toBeNull();
      expect(await stored(name)).toBe(false);
    },
    BUDGET_MS,
  );

  for (const type of MIME_TYPES) {
    it(
      `the owner stores a ${type} object`,
      async () => {
        const name = newName(type.slice("image/".length));
        const { error } = await owner.storage
          .from(BUCKET)
          .upload(name, bytesOf(64), { contentType: type });
        expect(error).toBeNull();
        expect(await stored(name)).toBe(true);
      },
      BUDGET_MS,
    );
  }

  for (const type of ["image/gif", "text/plain"]) {
    it(
      `the owner is refused a ${type} object (415) and nothing is stored`,
      async () => {
        const name = newName("bin");
        const { data, error } = await owner.storage
          .from(BUCKET)
          .upload(name, bytesOf(64), { contentType: type });
        expect(codeOf(error)).toBe(WRONG_TYPE);
        expect(data).toBeNull();
        expect(await stored(name)).toBe(false);
      },
      BUDGET_MS,
    );
  }
});

describe("AC-2: the owner uploads, reads back and deletes an image", () => {
  it(
    "the owner's upload, list, download (byte for byte, image/jpeg) and remove each succeed, and the remove really removes",
    async () => {
      const name = newName();
      const bytes = bytesOf(1024, 13);
      const bucket = owner.storage.from(BUCKET);

      const up = await bucket.upload(name, bytes, {
        contentType: "image/jpeg",
        upsert: false,
      });
      expect(up.error).toBeNull();

      const listed = await bucket.list("", { search: name, limit: 100 });
      expect(listed.error).toBeNull();
      expect((listed.data ?? []).map((o) => o.name)).toContain(name);

      const down = await bucket.download(name);
      expect(down.error).toBeNull();
      expect(down.data?.type).toBe("image/jpeg");
      expect(await bytesOfBlob(down.data)).toEqual(bytes);

      const removed = await bucket.remove([name]);
      expect(removed.error).toBeNull();
      expect((removed.data ?? []).map((o) => o.name)).toEqual([name]);

      const again = await bucket.download(name);
      expect(again.data).toBeNull();
      expect(codeOf(again.error)).toBe(REFUSED_READ);
      expect(await stored(name)).toBe(false);
    },
    BUDGET_MS,
  );
});

describe("AC-3: everyone but the owner is refused, and the public URL does not serve", () => {
  for (const [index, label] of [
    `another e-mail (${OTHER_EMAIL})`,
    `the lookalike e-mail (${LOOKALIKE_EMAIL})`,
    "the anon key with no session",
  ].entries()) {
    const who = (): SupabaseClient => {
      const found = others[index];
      if (!found || found[0] !== label)
        throw new Error(`no client for ${label}`);
      return found[1]();
    };

    describe(label, () => {
      let name: string;
      let original: Uint8Array;

      beforeEach(async () => {
        name = newName();
        original = bytesOf(512, 41);
        await place(name, original);
      }, BUDGET_MS);

      it(
        `${label} lists the bucket without seeing the owner's object`,
        async () => {
          expect(await stored(name)).toBe(true);
          const { data, error } = await who().storage.from(BUCKET).list();
          expect(error).toBeNull();
          expect((data ?? []).map((o) => o.name)).not.toContain(name);
        },
        BUDGET_MS,
      );

      it(
        `${label} is refused a download of the owner's object (404), which the owner still reads`,
        async () => {
          const { data, error } = await who()
            .storage.from(BUCKET)
            .download(name);
          expect(data).toBeNull();
          expect(codeOf(error)).toBe(REFUSED_READ);
          expect(await ownerReads(name)).toEqual(original);
        },
        BUDGET_MS,
      );

      it(
        `${label} is refused an upload (403) and nothing is stored`,
        async () => {
          const theirs = newName();
          const { data, error } = await who()
            .storage.from(BUCKET)
            .upload(theirs, bytesOf(64, 99), { contentType: "image/jpeg" });
          expect(data).toBeNull();
          expect(codeOf(error)).toBe(REFUSED_WRITE);
          expect(await stored(theirs)).toBe(false);
        },
        BUDGET_MS,
      );

      it(
        `${label} is refused an overwrite of the owner's object (403), whose bytes are unchanged`,
        async () => {
          const { data, error } = await who()
            .storage.from(BUCKET)
            .upload(name, bytesOf(64, 99), {
              contentType: "image/jpeg",
              upsert: true,
            });
          expect(data).toBeNull();
          expect(codeOf(error)).toBe(REFUSED_WRITE);
          expect(await ownerReads(name)).toEqual(original);
        },
        BUDGET_MS,
      );

      it(
        `${label} removes nothing: the owner's object is still stored and readable`,
        async () => {
          const { data, error } = await who()
            .storage.from(BUCKET)
            .remove([name]);
          // Measured: a refused remove answers an empty list and no error.
          expect(error).toBeNull();
          expect(data).toEqual([]);
          expect(await stored(name)).toBe(true);
          expect(await ownerReads(name)).toEqual(original);
        },
        BUDGET_MS,
      );
    });
  }

  it(
    "the object's public URL does not serve it, while the same URL shape on a public bucket does",
    async () => {
      const name = newName();
      const bytes = bytesOf(256, 77);
      await place(name, bytes);

      // Positive control: a public bucket, the same bytes under the same name.
      const svc = serviceClient(env);
      const made = await svc.storage.createBucket(CONTROL_BUCKET, {
        public: true,
      });
      expect(made.error).toBeNull();
      const ctl = await svc.storage
        .from(CONTROL_BUCKET)
        .upload(name, bytes, { contentType: "image/jpeg" });
      expect(ctl.error).toBeNull();
      const controlUrl = svc.storage.from(CONTROL_BUCKET).getPublicUrl(name)
        .data.publicUrl;
      const served = await fetch(controlUrl);
      expect(served.status).toBe(200);
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);

      const url = svc.storage.from(BUCKET).getPublicUrl(name).data.publicUrl;
      expect(url).toBe(
        controlUrl.replace(`/${CONTROL_BUCKET}/`, `/${BUCKET}/`),
      );
      const refused = await fetch(url);
      const body = new Uint8Array(await refused.arrayBuffer());
      expect(refused.ok).toBe(false);
      expect(body).not.toEqual(bytes);
    },
    BUDGET_MS,
  );
});

describe("AC-4: capture_jobs.image_path is nullable text the owner can set", () => {
  it(
    "capture_jobs.image_path is text, nullable, with no default",
    async () => {
      const rows = await sql(env)<
        {
          data_type: string;
          is_nullable: string;
          column_default: string | null;
        }[]
      >`
      select data_type, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'public' and table_name = 'capture_jobs'
        and column_name = 'image_path'`;
      expect(
        rows.map((r) => [r.data_type, r.is_nullable, r.column_default]),
      ).toEqual([["text", "YES", null]]);
    },
    BUDGET_MS,
  );

  it(
    "the owner sets image_path on a job, reads it back, then clears it to null",
    async () => {
      const id = await insertJob();
      const path = `${id}.jpg`;

      const set = await owner
        .from("capture_jobs")
        .update({ image_path: path })
        .eq("id", id)
        .select("id, image_path");
      expect(set.error).toBeNull();
      expect(set.data).toEqual([{ id, image_path: path }]);
      expect(await serviceImagePath(id)).toBe(path);

      const cleared = await owner
        .from("capture_jobs")
        .update({ image_path: null })
        .eq("id", id)
        .select("id, image_path");
      expect(cleared.error).toBeNull();
      expect(cleared.data).toEqual([{ id, image_path: null }]);
      expect(await serviceImagePath(id)).toBeNull();
    },
    BUDGET_MS,
  );

  for (const [label, email] of [
    ["another e-mail", OTHER_EMAIL],
    ["the lookalike e-mail", LOOKALIKE_EMAIL],
  ] as const) {
    it(
      `${label} (${email}) updates zero jobs when writing image_path, and the stored value is unchanged`,
      async () => {
        const id = await insertJob();
        const seeded = await serviceClient(env)
          .from("capture_jobs")
          .update({ image_path: `${id}.jpg` })
          .eq("id", id)
          .select("id");
        expect(seeded.error).toBeNull();
        const { data, error } = await (await clientFor(env, email))
          .from("capture_jobs")
          .update({ image_path: "elsewhere.jpg" })
          .eq("id", id)
          .select("id, image_path");
        expect(error).toBeNull();
        expect(data).toEqual([]);
        expect(await serviceImagePath(id)).toBe(`${id}.jpg`);
      },
      BUDGET_MS,
    );
  }

  it(
    "the anon key alone updates zero jobs when writing image_path",
    async () => {
      const id = await insertJob();
      const { data, error } = await anonClient(env)
        .from("capture_jobs")
        .update({ image_path: "elsewhere.jpg" })
        .eq("id", id)
        .select("id, image_path");
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await serviceImagePath(id)).toBeNull();
    },
    BUDGET_MS,
  );
});

describe("AC-5: deleting a job keeps its image, owner-only", () => {
  /** A job naming an image the owner uploaded, then deleted by the owner. */
  async function deletedJobWithImage(): Promise<{
    name: string;
    bytes: Uint8Array;
  }> {
    const id = await insertJob();
    const name = `${id}.jpg`;
    placed.push(name);
    const bytes = bytesOf(2048, 53);
    const up = await owner.storage
      .from(BUCKET)
      .upload(name, bytes, { contentType: "image/jpeg" });
    expect(up.error).toBeNull();
    const named = await owner
      .from("capture_jobs")
      .update({ image_path: name })
      .eq("id", id)
      .select("id, image_path");
    expect(named.error).toBeNull();
    expect(named.data).toEqual([{ id, image_path: name }]);

    const gone = await owner
      .from("capture_jobs")
      .delete()
      .eq("id", id)
      .select("id");
    expect(gone.error).toBeNull();
    expect(gone.data).toEqual([{ id }]);
    return { name, bytes };
  }

  it(
    "the owner deletes a job naming a stored image; the image is still stored and the owner reads the same bytes",
    async () => {
      const { name, bytes } = await deletedJobWithImage();
      expect(await stored(name)).toBe(true);
      expect(await ownerReads(name)).toEqual(bytes);
    },
    BUDGET_MS,
  );

  it(
    "after its job is deleted, no one but the owner can read the image",
    async () => {
      const { name } = await deletedJobWithImage();
      for (const [label, client] of others) {
        const { data, error } = await client()
          .storage.from(BUCKET)
          .download(name);
        expect({ label, data, code: codeOf(error) }).toEqual({
          label,
          data: null,
          code: REFUSED_READ,
        });
      }
      expect(await stored(name)).toBe(true);
    },
    BUDGET_MS,
  );
});
