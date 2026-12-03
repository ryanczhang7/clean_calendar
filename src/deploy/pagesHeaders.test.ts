// @vitest-environment node

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  headersFor,
  matchesPattern,
  pagesHeadersPreview,
  parseExtraConnectSrc,
  parseHeaders,
  withExtraConnectSrc,
} from "./pagesHeaders.ts";

// CAL-107 AC-1 to AC-4, Contract Blocks 1, 2 and 7. The preview server sends
// what the build's own _headers gives a path, and the only widening it may
// make is loopback sources appended to connect-src.
//
// AC-1, AC-2 and AC-4 go through the PLUGIN and a real HTTP response, not only
// the pure functions: configurePreviewServer() is called with a stub server,
// the middleware it registers is captured, and a node:http server runs it in
// front of a `downstream` handler that sets its own headers the way Vite's
// static handler (sirv) does. The _headers texts and policies here are this
// file's own; the real public/_headers is AC-5's, in e2e/csp.spec.ts.

type Middleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void,
) => void;

type Downstream = (req: IncomingMessage, res: ServerResponse) => void;

/** sirv's way: every header in one writeHead(status, headers) call. */
const viaWriteHead: Downstream = (_req, res) => {
  res.writeHead(200, {
    "Cache-Control": "max-age=60",
    "X-Other": "kept",
    "Content-Security-Policy": "default-src *",
  });
  res.end("ok");
};

/** Vite's html/fallback way: setHeader, then end() writes them implicitly. */
const viaSetHeader: Downstream = (_req, res) => {
  res.setHeader("Cache-Control", "max-age=60");
  res.setHeader("X-Other", "kept");
  res.setHeader("Content-Security-Policy", "default-src *");
  res.end("ok");
};

/** A 404, set the sirv way: the file's headers still apply by path. */
const notFound: Downstream = (_req, res) => {
  res.writeHead(404, { "Cache-Control": "max-age=60", "X-Other": "kept" });
  res.end("not found");
};

/** Node's flat array form: writeHead(status, [name, value, name, value, ...]). */
const viaWriteHeadArray: Downstream = (_req, res) => {
  res.writeHead(200, [
    "Cache-Control",
    "max-age=120",
    "X-Other",
    "kept-array",
    "Content-Security-Policy",
    "default-src *",
  ]);
  res.end("ok");
};

/** The three-argument form: writeHead(status, statusMessage, headers). */
const viaWriteHeadMessage: Downstream = (_req, res) => {
  res.writeHead(200, "OK", {
    "Cache-Control": "max-age=180",
    "X-Other": "kept-message",
    "Content-Security-Policy": "default-src *",
  });
  res.end("ok");
};

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A temp project root whose `dist/` holds `_headers` (or none, when null). */
function projectWith(headersText: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "cal107-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "dist"));
  if (headersText !== null) {
    writeFileSync(join(root, "dist", "_headers"), headersText);
  }
  return root;
}

type Started = {
  use: ReturnType<typeof vi.fn>;
  returned: unknown;
};

/** Call the plugin's configurePreviewServer on a stub server. */
function configure(
  root: string,
  options?: { extraConnectSrc?: string },
): Started {
  const plugin = pagesHeadersPreview(options);
  const use = vi.fn();
  const server = {
    config: { root, build: { outDir: "dist" } },
    middlewares: { use },
  };
  const hook = plugin.configurePreviewServer as unknown as (
    s: typeof server,
  ) => unknown;
  const returned = hook(server);
  return { use, returned };
}

/** Start the plugin on `headersText`, serve it in front of `downstream`, GET `path`. */
async function serve(
  headersText: string,
  path: string,
  downstream: Downstream = viaWriteHead,
  options?: { extraConnectSrc?: string },
): Promise<Response> {
  const root = projectWith(headersText);
  const { use } = configure(root, options);
  expect(
    use,
    "the plugin registers exactly one middleware",
  ).toHaveBeenCalledTimes(1);
  const mw = use.mock.calls[0]?.[0] as Middleware;
  const http: Server = createServer((req, res) =>
    mw(req, res, () => downstream(req, res)),
  );
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  cleanups.push(() => new Promise<void>((r) => http.close(() => r())));
  const address = http.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  await res.text();
  return res;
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

const LOOPBACK = "http://127.0.0.1:54321 ws://127.0.0.1:54321";

const POLICY =
  "default-src 'self'; script-src 'self'; connect-src 'self' https://*.example.test; img-src 'self' data:; frame-ancestors 'none'";

const FILE = [
  "# a comment, and a blank line, are skipped",
  "",
  "/sw.js",
  "  Cache-Control: no-cache",
  "/*",
  `  Content-Security-Policy: ${POLICY}`,
  "  X-Frame-Options: DENY",
  "",
].join("\n");

describe("the preview sends the file's headers for a path, over the server's own (AC-1)", () => {
  test("a header the file gives the path replaces the value the server's handler set with writeHead, and the query string is ignored", async () => {
    const res = await serve(FILE, "/sw.js?v=1");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe(POLICY);
  });

  test("a header the file gives the path replaces the value the server's handler set with setHeader", async () => {
    const res = await serve(FILE, "/sw.js", viaSetHeader);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toBe(POLICY);
  });

  test("a header name the file does not give the path is left as the server set it", async () => {
    const res = await serve(FILE, "/assets/app.js");
    // `/*` matches, `/sw.js` does not: the server's own Cache-Control stays.
    expect(res.headers.get("cache-control")).toBe("max-age=60");
    expect(res.headers.get("x-other")).toBe("kept");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  test("a path no rule matches is sent exactly the server's headers", async () => {
    const res = await serve("/sw.js\n  Cache-Control: no-cache\n", "/other");
    expect(res.headers.get("cache-control")).toBe("max-age=60");
    expect(res.headers.get("x-other")).toBe("kept");
    expect(res.headers.get("content-security-policy")).toBe("default-src *");
  });

  test("the file's headers apply by path to a 404 too", async () => {
    const res = await serve(FILE, "/missing", notFound);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-security-policy")).toBe(POLICY);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  test("a name the file writes in another case still replaces the server's (names are case-insensitive)", async () => {
    const res = await serve("/*\n  cache-control: no-store\n", "/x");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("two matching rules setting one name send both values joined with ', ' in file order", async () => {
    const res = await serve(
      "/a/*\n  X-Test: first\n/*\n  X-Test: second\n",
      "/a/b",
    );
    expect(res.headers.get("x-test")).toBe("first, second");
  });

  test("a header the file gives the path replaces the value the server's handler passed to writeHead as Node's flat [name, value, ...] array, and the handler's other names are kept as set", async () => {
    const res = await serve(FILE, "/sw.js", viaWriteHeadArray);
    // Headers.get joins duplicates with ", ", so a value sent twice shows here.
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toBe(POLICY);
    expect(res.headers.get("x-other")).toBe("kept-array");
  });

  test("a header the file gives the path replaces the value the server's handler passed to writeHead(status, message, headers), and the handler's other names are kept as set", async () => {
    const res = await serve(FILE, "/sw.js", viaWriteHeadMessage);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toBe(POLICY);
    expect(res.headers.get("x-other")).toBe("kept-message");
  });
});

describe("extra sources are appended to connect-src and nowhere else (AC-2)", () => {
  test("with the two loopback sources, connect-src is the file's followed by exactly those two, every other directive the file's, in the file's order", async () => {
    const res = await serve(FILE, "/signin", viaWriteHead, {
      extraConnectSrc: LOOPBACK,
    });
    const sent = res.headers.get("content-security-policy");
    expect(sent).not.toBeNull();
    expect(directives(sent as string)).toEqual([
      ["default-src", ["'self'"]],
      ["script-src", ["'self'"]],
      [
        "connect-src",
        [
          "'self'",
          "https://*.example.test",
          "http://127.0.0.1:54321",
          "ws://127.0.0.1:54321",
        ],
      ],
      ["img-src", ["'self'", "data:"]],
      ["frame-ancestors", ["'none'"]],
    ]);
    // Every other header is as AC-1 has it.
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-other")).toBe("kept");
  });

  test("with no extra sources the policy sent is the file's value byte for byte, odd spacing included", async () => {
    const odd =
      "default-src 'self';  connect-src 'self'   https://a.test ;img-src data:";
    for (const extra of [undefined, "", "  \t "]) {
      const res = await serve(
        `/*\n  Content-Security-Policy: ${odd}\n`,
        "/",
        viaWriteHead,
        extra === undefined ? undefined : { extraConnectSrc: extra },
      );
      expect(
        res.headers.get("content-security-policy"),
        `extraConnectSrc ${JSON.stringify(extra)}`,
      ).toBe(odd);
    }
  });

  test("withExtraConnectSrc returns the same string when there is nothing to add", () => {
    const policy = "default-src 'self';  connect-src 'self'";
    expect(withExtraConnectSrc(policy, [])).toBe(policy);
  });

  test("withExtraConnectSrc finds connect-src whatever its case, and keeps the trailing directives", () => {
    expect(
      directives(
        withExtraConnectSrc(
          "default-src 'self'; Connect-Src 'self'; img-src data:;",
          ["ws://localhost:1"],
        ),
      ),
    ).toEqual([
      ["default-src", ["'self'"]],
      ["connect-src", ["'self'", "ws://localhost:1"]],
      ["img-src", ["data:"]],
    ]);
  });

  test("withExtraConnectSrc does not add a source connect-src already has", () => {
    expect(
      directives(
        withExtraConnectSrc("connect-src 'self' http://127.0.0.1:54321", [
          "http://127.0.0.1:54321",
          "ws://127.0.0.1:54321",
        ]),
      ),
    ).toEqual([
      [
        "connect-src",
        ["'self'", "http://127.0.0.1:54321", "ws://127.0.0.1:54321"],
      ],
    ]);
  });

  test("withExtraConnectSrc throws when the policy has no connect-src, rather than adding one", () => {
    expect(() =>
      withExtraConnectSrc("default-src 'self'; img-src data:", [
        "http://127.0.0.1:54321",
      ]),
    ).toThrow();
  });
});

describe("extra sources are loopback http/ws with a port, or the preview refuses to start (AC-3)", () => {
  // The criterion's control list, exactly. Do not add accepted forms.
  const REFUSED: [raw: string, word: string][] = [
    ["*", "*"],
    ["https://example.com", "https://example.com"],
    ["'unsafe-inline'", "'unsafe-inline'"],
    ["data:", "data:"],
    ["http://*:54321", "http://*:54321"],
    ["http://127.0.0.1", "http://127.0.0.1"],
    ["http://127.0.0.1:54321/x", "http://127.0.0.1:54321/x"],
    ["http://127.0.0.1.example.com:80", "http://127.0.0.1.example.com:80"],
    ["https://127.0.0.1:54321", "https://127.0.0.1:54321"],
    ["http://127.0.0.1:54321; script-src *", "http://127.0.0.1:54321;"],
    [
      "https://evil.test/http://127.0.0.1:54321",
      "https://evil.test/http://127.0.0.1:54321",
    ],
    ["http://127.0.0.1:", "http://127.0.0.1:"],
    ["http://127.0.0.1:123456", "http://127.0.0.1:123456"],
    ["http://127a0b0c1:54321", "http://127a0b0c1:54321"],
    ["http://127a0.0.1:54321", "http://127a0.0.1:54321"],
    ["http://127.0a0.1:54321", "http://127.0a0.1:54321"],
    ["http://127.0.0a1:54321", "http://127.0.0a1:54321"],
    ["http://127.0.0.1:*", "http://127.0.0.1:*"],
    ["http://10.0.0.1:54321", "http://10.0.0.1:54321"],
    ["http://192.168.1.1:80", "http://192.168.1.1:80"],
    ["http://intranet:8080", "http://intranet:8080"],
  ];
  const ACCEPTED = [
    "http://127.0.0.1:54321",
    "ws://127.0.0.1:54321",
    "http://localhost:54321",
  ];

  test.each(REFUSED)(
    "refuses to start given %j, with an error naming the source",
    (raw, word) => {
      const root = projectWith(FILE);
      let error: unknown;
      let use: ReturnType<typeof vi.fn> | undefined;
      try {
        ({ use } = configure(root, { extraConnectSrc: raw }));
      } catch (e) {
        error = e;
      }
      expect(error, `${raw} must be refused`).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(word);
      expect(use, "no middleware registered").toBeUndefined();
      expect(() => parseExtraConnectSrc(raw)).toThrow(word);
    },
  );

  test("refuses a refused source even beside accepted ones, naming the refused one", () => {
    expect(() =>
      parseExtraConnectSrc("http://127.0.0.1:54321 https://example.com"),
    ).toThrow("https://example.com");
  });

  test.each(ACCEPTED)("accepts %s and starts", (raw) => {
    expect(parseExtraConnectSrc(raw)).toEqual([raw]);
    const { use } = configure(projectWith(FILE), { extraConnectSrc: raw });
    expect(use).toHaveBeenCalledTimes(1);
  });

  test("accepts the three together, split on any whitespace, in order", () => {
    expect(
      parseExtraConnectSrc(
        " http://127.0.0.1:54321\tws://127.0.0.1:54321\n http://localhost:54321 ",
      ),
    ).toEqual(ACCEPTED);
  });

  test("unset, empty and all-whitespace mean no extra sources", () => {
    expect(parseExtraConnectSrc(undefined)).toEqual([]);
    expect(parseExtraConnectSrc("")).toEqual([]);
    expect(parseExtraConnectSrc(" \t\n ")).toEqual([]);
  });
});

describe("the preview refuses to start rather than serve without the file, or widen the wrong directive (AC-4)", () => {
  function refusal(
    headersText: string | null,
    options?: { extraConnectSrc?: string },
  ): { error: unknown; root: string; use: ReturnType<typeof vi.fn> } {
    const root = projectWith(headersText);
    const use = vi.fn();
    const plugin = pagesHeadersPreview(options);
    const hook = plugin.configurePreviewServer as unknown as (
      s: unknown,
    ) => unknown;
    let error: unknown;
    try {
      hook({
        config: { root, build: { outDir: "dist" } },
        middlewares: { use },
      });
    } catch (e) {
      error = e;
    }
    return { error, root, use };
  }

  test("no _headers in the build output: refuses, naming the missing file", () => {
    const { error, root, use } = refusal(null);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain(resolve(root, "dist"));
    expect(message).toContain("_headers");
    expect(use).not.toHaveBeenCalled();
  });

  test("extra sources and a file that gives / no Content-Security-Policy: refuses", () => {
    const { error, use } = refusal("/*\n  X-Frame-Options: DENY\n", {
      extraConnectSrc: LOOPBACK,
    });
    expect(error).toBeInstanceOf(Error);
    expect(use).not.toHaveBeenCalled();
  });

  test("extra sources and a policy for / with no connect-src: refuses, never adding them under another directive", () => {
    const { error, use } = refusal(
      "/*\n  Content-Security-Policy: default-src 'self'; img-src data:\n",
      { extraConnectSrc: LOOPBACK },
    );
    expect(error).toBeInstanceOf(Error);
    expect(use).not.toHaveBeenCalled();
  });

  test("with no extra sources, a file with no policy for / is served as it is", () => {
    const { error, use } = refusal("/*\n  X-Frame-Options: DENY\n");
    expect(error).toBeUndefined();
    expect(use).toHaveBeenCalledTimes(1);
  });
});

describe("the plugin's shape (Contract Block 2)", () => {
  test("is named pages-headers-preview and has configurePreviewServer as a plain function and no other hook", () => {
    const plugin = pagesHeadersPreview();
    expect(plugin.name).toBe("pages-headers-preview");
    expect(typeof plugin.configurePreviewServer).toBe("function");
    expect(Object.keys(plugin).sort()).toEqual([
      "configurePreviewServer",
      "name",
    ]);
  });

  test("registers its middleware during configurePreviewServer and returns no post hook", () => {
    const { use, returned } = configure(projectWith(FILE));
    expect(use).toHaveBeenCalledTimes(1);
    expect(returned).toBeUndefined();
  });
});

describe("parseHeaders reads Cloudflare Pages' _headers syntax (Contract Block 1)", () => {
  test("patterns at column 0, indented Name: value lines, comments and blank lines skipped, LF or CRLF", () => {
    const expected = [
      { pattern: "/sw.js", headers: [["Cache-Control", "no-cache"]] },
      {
        pattern: "/*",
        headers: [
          ["Content-Security-Policy", POLICY],
          ["X-Frame-Options", "DENY"],
        ],
      },
    ];
    expect(parseHeaders(FILE)).toEqual(expected);
    expect(parseHeaders(FILE.replace(/\n/g, "\r\n"))).toEqual(expected);
  });

  test("a value keeps its inner colons", () => {
    expect(
      parseHeaders("/*\n  Link: <https://a.test/x>; rel=preload\n"),
    ).toEqual([
      { pattern: "/*", headers: [["Link", "<https://a.test/x>; rel=preload"]] },
    ]);
  });

  test.each([
    [
      "a header line before any pattern",
      "  X-Frame-Options: DENY\n/*\n",
      "X-Frame-Options: DENY",
    ],
    [
      "a header line with no colon",
      "/*\n  X-Frame-Options DENY\n",
      "X-Frame-Options DENY",
    ],
    [
      "a pattern that does not start with /",
      "https://example.com/*\n  X-A: b\n",
      "https://example.com/*",
    ],
    ["a detach line", "/*\n  ! X-Frame-Options\n", "! X-Frame-Options"],
  ])("throws on %s, naming the line", (_what, text, line) => {
    expect(() => parseHeaders(text)).toThrow(line);
  });
});

describe("matchesPattern and headersFor follow Pages' matching (Contract Block 1)", () => {
  test.each([
    ["/*", "/", true],
    ["/*", "/assets/a.js", true],
    ["/sw.js", "/sw.js", true],
    ["/sw.js", "/swxjs", false],
    ["/sw.js", "/sw.js.map", false],
    ["/sw.js", "/x/sw.js", false],
    ["/assets/*", "/assets/a/b.js", true],
    ["/users/:id", "/users/42", true],
    ["/users/:id", "/users/42/edit", false],
    ["/users/:id/edit", "/users/42/edit", true],
  ])("%s against %s is %s", (pattern, path, expected) => {
    expect(matchesPattern(pattern, path)).toBe(expected);
  });

  test("headersFor keys by lower-cased name and joins every matching rule's value with ', ' in file order", () => {
    const rules = parseHeaders(
      "/*\n  X-Test: one\n  Cache-Control: a\n/sw.js\n  x-test: two\n",
    );
    // The map's iteration order is not pinned; its contents are.
    expect(Object.fromEntries(headersFor(rules, "/sw.js"))).toEqual({
      "x-test": "one, two",
      "cache-control": "a",
    });
  });

  test("headersFor is an empty map when nothing matches", () => {
    expect(headersFor(parseHeaders("/sw.js\n  A: b\n"), "/").size).toBe(0);
  });
});
