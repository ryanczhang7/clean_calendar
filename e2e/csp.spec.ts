import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures/csp.ts";
import { local } from "./fixtures/session.ts";

// CAL-107 AC-5 and AC-6, Contract Block 5. No session: every case uses
// /signin or a plain request.
//
// AC-5 is SETTLED: the expected values are read out of public/_headers at run
// time, with an anchored regex per header, and never written here. This file
// does not import src/deploy/pagesHeaders.ts, so a bug shared by the server and
// a reader cannot agree with itself.

const REPO = join(import.meta.dirname, "..");
const PUBLIC_HEADERS = join(REPO, "public", "_headers");
const DIST_HEADERS = join(REPO, "dist", "_headers");

/** The value on the ONE line of public/_headers that sets `name`. */
function fileValue(name: string): string {
  const text = readFileSync(PUBLIC_HEADERS, "utf8");
  const re = new RegExp(`^[ \\t]+${name}:[ \\t]*(.*)$`, "gm");
  const values = [...text.matchAll(re)].map((m) => (m[1] ?? "").trim());
  expect(
    values,
    `exactly one ${name} line in public/_headers (the expected value is read from it)`,
  ).toHaveLength(1);
  return values[0] as string;
}

/** A policy as [directive name lower-cased, sources] in order. */
function directives(policy: string): [string, string[]][] {
  return policy
    .split(";")
    .map((d) => d.trim())
    .filter((d) => d !== "")
    .map((d) => {
      const [name = "", ...sources] = d.split(/\s+/);
      return [name.toLowerCase(), sources];
    });
}

/** The local Supabase origin and its `ws:` form: the only widening allowed. */
function extraSources(): string[] {
  const { url } = local();
  return [url, url.replace(/^http/, "ws")];
}

/** The file's policy with the two extra sources after connect-src's own. */
function expectedDirectives(): [string, string[]][] {
  return directives(fileValue("Content-Security-Policy")).map(
    ([name, sources]) =>
      name === "connect-src"
        ? [name, [...sources, ...extraSources()]]
        : [name, sources],
  );
}

/** Every value the response carries for `name` (one per header line). */
function valuesOf(
  headers: { name: string; value: string }[],
  name: string,
): string[] {
  return headers
    .filter((h) => h.name.toLowerCase() === name.toLowerCase())
    .map((h) => h.value);
}

test.describe("the preview serves public/_headers, plus only the local origin in connect-src (AC-5)", () => {
  async function assetPath(request: APIRequestContext): Promise<string> {
    const html = await (await request.get("/")).text();
    const m = /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/.exec(html);
    expect(m, "index.html has a module script").not.toBeNull();
    const src = (m as RegExpExecArray)[1] as string;
    expect(src).toMatch(/^\/assets\/.+\.js$/);
    return src;
  }

  for (const which of ["/", "/signin", "/sw.js", "asset"] as const) {
    test(`${which === "asset" ? "the app's /assets/*.js" : which} is sent the file's policy with the local Supabase origin added to connect-src and nothing else changed (AC-5)`, async ({
      request,
    }) => {
      const path = which === "asset" ? await assetPath(request) : which;
      const res = await request.get(path);
      expect(res.status(), `GET ${path}`).toBe(200);
      const headers = res.headersArray();

      const policies = valuesOf(headers, "Content-Security-Policy");
      expect(
        policies,
        `GET ${path} carries exactly one Content-Security-Policy`,
      ).toHaveLength(1);
      expect(
        directives(policies[0] as string),
        `GET ${path}: the file's directives in the file's order, connect-src followed by the local origin and its ws: form`,
      ).toEqual(expectedDirectives());

      for (const name of [
        "X-Frame-Options",
        "X-Content-Type-Options",
        "Referrer-Policy",
      ]) {
        expect(
          valuesOf(headers, name),
          `GET ${path}: ${name} is the value on its line in public/_headers`,
        ).toEqual([fileValue(name)]);
      }
    });
  }

  test("/sw.js is sent Cache-Control: no-cache and no other Cache-Control value (AC-5)", async ({
    request,
  }) => {
    const res = await request.get("/sw.js");
    expect(res.status()).toBe(200);
    expect(valuesOf(res.headersArray(), "Cache-Control")).toEqual(["no-cache"]);
  });

  // Passes on arrival (Vite copies public/ verbatim); kept because the preview
  // reads dist/_headers and THIS is what ties it to the authored file. Earned
  // by a probe in the story's handoff.
  test("dist/_headers, which the preview serves from, is byte-identical to public/_headers (AC-5)", () => {
    const pub = readFileSync(PUBLIC_HEADERS);
    const dist = readFileSync(DIST_HEADERS);
    expect(
      dist.equals(pub),
      "dist/_headers is a byte-for-byte copy of public/_headers",
    ).toBe(true);
  });
});

/**
 * Open the sign-in page and check the precondition every AC-6 control states:
 * it is served under the policy of AC-5, and loading it raised nothing.
 */
async function signInUnderPolicy(
  page: Page,
  csp: { take(): Promise<unknown[]> },
): Promise<void> {
  const res = await page.goto("/signin");
  expect(res, "the sign-in document loaded").not.toBeNull();
  const policy = res?.headers()["content-security-policy"];
  expect(
    policy,
    "precondition: /signin is served under a Content-Security-Policy (AC-5)",
  ).toBeDefined();
  expect(
    directives(policy ?? "").find(([n]) => n === "connect-src")?.[1],
    "precondition: connect-src admits the local Supabase origin",
  ).toEqual(expect.arrayContaining(extraSources()));
  expect(
    await csp.take(),
    "loading the sign-in page itself raises no violation",
  ).toEqual([]);
}

test.describe("a policy violation fails the test that raised it (AC-6)", () => {
  test("an inline style attribute on the sign-in page is recorded, every report as style-src-attr (AC-6 control)", async ({
    page,
    csp,
  }) => {
    await page.goto("/signin");
    expect(await csp.take(), "the page load itself is clean").toEqual([]);
    await page.evaluate(() =>
      document.body.setAttribute("style", "color: red"),
    );
    const found = await csp.take();
    expect(
      found.length,
      "setAttribute('style') records at least one violation",
    ).toBeGreaterThanOrEqual(1);
    expect(found.map((v) => v.effectiveDirective)).toEqual(
      found.map(() => "style-src-attr"),
    );
  });

  test("a fetch of another origin is recorded as connect-src with that URL as the blocked URI (AC-6 control)", async ({
    page,
    csp,
  }) => {
    await page.goto("/signin");
    expect(await csp.take(), "the page load itself is clean").toEqual([]);
    await page.evaluate(() => {
      void fetch("https://csp-control.invalid/").catch(() => {});
    });
    const found = await csp.take();
    expect(found, "exactly one violation").toHaveLength(1);
    expect(found[0]?.effectiveDirective).toBe("connect-src");
    expect(found[0]?.blockedURI.startsWith("https://csp-control.invalid")).toBe(
      true,
    );
  });

  test("an untaken violation's failure message names its effective directive and blocked URI (AC-6)", async ({
    page,
    csp,
  }) => {
    await page.goto("/signin");
    expect(await csp.take(), "the page load itself is clean").toEqual([]);
    await page.evaluate(() => {
      void fetch("https://csp-control.invalid/").catch(() => {});
    });
    const message = await csp.assertNone().then(
      () => "assertNone() did not throw",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(message).toContain("connect-src");
    expect(message).toContain("https://csp-control.invalid");
    // Taken here so this test's own teardown stays quiet, whether or not
    // assertNone() also took what it reported.
    await csp.take();
  });

  test("a violation raised by the test's last statement, and not taken, fails the test (AC-6 control)", async ({
    page,
  }) => {
    // Expected to FAIL: the auto `csp` fixture's teardown must see the
    // violation the last statement raises. Passing means it went unseen.
    test.fail();
    await page.goto("/signin");
    await page.evaluate(() =>
      document.body.setAttribute("style", "color: red"),
    );
  });

  test("setting a custom property through the CSSOM records no violation (AC-6 control)", async ({
    page,
    csp,
  }) => {
    await signInUnderPolicy(page, csp);
    await page.evaluate(() => document.body.style.setProperty("--x", "1px"));
    expect(await csp.take()).toEqual([]);
  });

  test("a fetch of the local Supabase origin's /rest/v1/ records no violation (AC-6 control)", async ({
    page,
    csp,
  }) => {
    await signInUnderPolicy(page, csp);
    const [origin] = extraSources();
    // May fail on the network; may not be refused by the policy.
    await page.evaluate(
      (url) =>
        fetch(url).then(
          (r) => r.status,
          () => -1,
        ),
      `${origin}/rest/v1/`,
    );
    expect(await csp.take()).toEqual([]);
  });

  test("a WebSocket opened to the local Supabase origin's ws: form records no violation (AC-6 control)", async ({
    page,
    csp,
  }) => {
    await signInUnderPolicy(page, csp);
    const [, ws] = extraSources();
    // Open, error or close: the network outcome is not the point.
    await page.evaluate(
      (url) =>
        new Promise<string>((resolve) => {
          const socket = new WebSocket(url as string);
          socket.onopen = () => {
            socket.close();
            resolve("open");
          };
          socket.onerror = () => resolve("error");
          socket.onclose = () => resolve("close");
          setTimeout(() => resolve("timeout"), 5_000);
        }),
      `${ws}/`,
    );
    expect(await csp.take()).toEqual([]);
  });
});
