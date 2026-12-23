import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// CAL-030 AC-3, Contract Block 2. Vite copies public/ into dist/ verbatim
// (settled Vite behaviour, the `build` gate's), so the hosting files are
// asserted where they are authored: public/_headers, and the ABSENCE of
// public/404.html and public/_redirects - with neither, Cloudflare Pages
// serves index.html for every client route (its single-page-app default).
//
// `_headers` is PARSED with Cloudflare Pages' syntax: a URL pattern at column
// 0, then indented `Name: value` lines. Pages applies EVERY rule whose
// pattern matches a request, and joins repeated headers, so a `/*` rule with
// its own Cache-Control would quietly add to `no-cache`. The assertion is
// therefore over all matching rules, not the one written for the path.

const REPO = join(import.meta.dirname, "..", "..");
const PUBLIC = join(REPO, "public");
const HEADERS = join(PUBLIC, "_headers");

interface Rule {
  pattern: string;
  headers: [name: string, value: string][];
}

/** Cloudflare Pages `_headers`: patterns at column 0, indented headers. */
function parseHeaders(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      rules.push({ pattern: raw.trim(), headers: [] });
      continue;
    }
    const current = rules.at(-1);
    if (current === undefined) {
      throw new Error(`header line before any path: ${JSON.stringify(raw)}`);
    }
    const colon = raw.indexOf(":");
    if (colon < 0) throw new Error(`not a header line: ${JSON.stringify(raw)}`);
    current.headers.push([
      raw.slice(0, colon).trim(),
      raw.slice(colon + 1).trim(),
    ]);
  }
  return rules;
}

/** Does a Pages pattern (`*` splat, `:name` placeholder) match a path? */
function matches(pattern: string, path: string): boolean {
  const re = pattern
    .split(/(\*|:[A-Za-z]\w*)/)
    .map((part) =>
      part === "*"
        ? ".*"
        : part.startsWith(":")
          ? "[^/]+"
          : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  return new RegExp(`^${re}$`).test(path);
}

/**
 * Every value of header `name` Pages would send for `path`: every matching
 * rule, the name compared case-insensitively, values in file order.
 */
function headerValuesFor(rules: Rule[], path: string, name: string): string[] {
  const wanted = name.toLowerCase();
  return rules
    .filter((r) => matches(r.pattern, path))
    .flatMap((r) => r.headers)
    .filter(([n]) => n.toLowerCase() === wanted)
    .map(([, value]) => value);
}

/** Every Cache-Control value Pages would send for `path`, in file order. */
function cacheControlFor(rules: Rule[], path: string): string[] {
  return headerValuesFor(rules, path, "cache-control");
}

/** The distinct header names Pages would send for `path`, lower-cased, sorted. */
function headerNamesFor(rules: Rule[], path: string): string[] {
  const names = rules
    .filter((r) => matches(r.pattern, path))
    .flatMap((r) => r.headers)
    .map(([n]) => n.toLowerCase());
  return [...new Set(names)].sort();
}

/**
 * A CSP value as `directive -> sources`: split on `;`, trim, drop empties;
 * the first token is the directive (lower-cased), the rest its sources. A
 * directive written twice is an error (browsers silently ignore the second).
 */
function parsePolicy(value: string): Map<string, string[]> {
  const policy = new Map<string, string[]>();
  for (const part of value.split(";")) {
    const tokens = part
      .trim()
      .split(/\s+/)
      .filter((t) => t !== "");
    const [first, ...sources] = tokens;
    if (first === undefined) continue;
    const directive = first.toLowerCase();
    if (policy.has(directive)) {
      throw new Error(`directive repeated: ${directive}`);
    }
    policy.set(directive, sources);
  }
  return policy;
}

/** A parsed policy as a plain object, each directive's sources sorted. */
function policyShape(policy: Map<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(
    [...policy].map(([d, sources]) => [d, [...sources].sort()]),
  );
}

/** Cloudflare Pages' `_headers` limits: 2,000 characters a line, 100 rules. */
const MAX_LINE = 2000;
const MAX_RULES = 100;

/** What Pages would silently drop from this `_headers` text; [] if nothing. */
function limitViolations(text: string): string[] {
  const violations: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.length > MAX_LINE) {
      violations.push(`line ${i + 1} is ${line.length} characters`);
    }
  });
  const rules = parseHeaders(text).length;
  if (rules > MAX_RULES) violations.push(`${rules} rules`);
  return violations;
}

function readHeaders(): string {
  if (!existsSync(HEADERS)) throw new Error("public/_headers does not exist");
  return readFileSync(HEADERS, "utf8");
}

// AC-1, settled: Contract Block 1's policy, read out, not re-derived.
// CAL-152 Block 7 (AC-3, settled): img-src gains blob: and nothing else - the
// viewer shows the stored screenshot from an object URL.
const POLICY: Record<string, string[]> = {
  "default-src": ["'self'"],
  "script-src": ["'self'"],
  "style-src": ["'self'"],
  "img-src": ["'self'", "data:", "blob:"],
  "connect-src": ["'self'", "https://*.supabase.co", "wss://*.supabase.co"],
  "worker-src": ["'self'"],
  "manifest-src": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};
const EXPECTED_POLICY = policyShape(new Map(Object.entries(POLICY)));
const POLICY_TEXT = Object.entries(POLICY)
  .map(([d, s]) => [d, ...s].join(" "))
  .join("; ");

// AC-2, settled.
const OTHER_HEADERS: [name: string, value: string][] = [
  ["X-Frame-Options", "DENY"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
];

const PROBE_PATHS = [
  "/",
  "/signin",
  "/month/2026-11",
  "/assets/index-abc123.js",
  "/icons/icon-192.png",
  "/sw.js",
  "/manifest.webmanifest",
];

describe("the _headers parser (instrument controls)", () => {
  test("parses a path line and its indented header, CRLF or LF", () => {
    expect(parseHeaders("/a\r\n  X-Y: z\r\n/b\n  P: q\n")).toEqual([
      { pattern: "/a", headers: [["X-Y", "z"]] },
      { pattern: "/b", headers: [["P", "q"]] },
    ]);
  });

  test("a splat rule's Cache-Control is counted for a path it covers", () => {
    const rules = parseHeaders(
      "/sw.js\n  Cache-Control: no-cache\n/*\n  Cache-Control: max-age=31536000\n",
    );
    expect(cacheControlFor(rules, "/sw.js")).toEqual([
      "no-cache",
      "max-age=31536000",
    ]);
    expect(cacheControlFor(rules, "/assets/x.js")).toEqual([
      "max-age=31536000",
    ]);
  });

  test("a rule for another path is not counted", () => {
    const rules = parseHeaders("/sw.jsx\n  Cache-Control: max-age=60\n");
    expect(cacheControlFor(rules, "/sw.js")).toEqual([]);
  });
});

describe("public/_headers (AC-3)", () => {
  test("every rule is a path at column 0 followed by indented Name: value lines", () => {
    const rules = parseHeaders(readHeaders());
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) {
      expect(r.pattern, "a pattern starts with /").toMatch(/^\//);
      expect(r.headers.length, `${r.pattern} has no headers`).toBeGreaterThan(
        0,
      );
    }
  });

  test.each(["/sw.js", "/manifest.webmanifest"])(
    "%s is served with Cache-Control: no-cache and no other Cache-Control",
    (path) => {
      expect(cacheControlFor(parseHeaders(readHeaders()), path)).toEqual([
        "no-cache",
      ]);
    },
  );
});

describe("public/ leaves client routes to Pages' single-page-app default (AC-3)", () => {
  // Control: the listing is the real public/ (it holds the icons), so the
  // absences below are not read off an empty or wrong directory.
  const entries = readdirSync(PUBLIC);

  test("the listing is the real public/ directory", () => {
    expect(entries).toContain("icons");
  });

  test("public/ has no top-level 404.html, which would switch off the SPA fallback", () => {
    expect(entries.map((e) => e.toLowerCase())).not.toContain("404.html");
  });

  test("public/ has no _redirects, whose /* -> /index.html rewrite Pages treats as a loop", () => {
    expect(entries).not.toContain("_redirects");
  });
});

describe("the header and policy helpers (instrument controls)", () => {
  test("a header's values come from every matching rule, name case-insensitive, in file order", () => {
    const rules = parseHeaders(
      "/*\n  X-Frame-Options: DENY\n/a\n  x-frame-options: SAMEORIGIN\n/b\n  X-Frame-Options: ALLOW\n",
    );
    expect(headerValuesFor(rules, "/a", "X-FRAME-OPTIONS")).toEqual([
      "DENY",
      "SAMEORIGIN",
    ]);
  });

  test("the header names for a path are the distinct lower-cased names of every matching rule", () => {
    const rules = parseHeaders(
      "/*\n  X-A: 1\n  X-B: 2\n/sw.js\n  x-a: 3\n  Cache-Control: no-cache\n/other\n  X-C: 4\n",
    );
    expect(headerNamesFor(rules, "/sw.js")).toEqual([
      "cache-control",
      "x-a",
      "x-b",
    ]);
  });

  test("a policy splits on ';', trims, drops empties, lower-cases the directive and keeps the sources", () => {
    expect([
      ...parsePolicy(" Default-Src 'self' ;; img-src 'self' data: ;"),
    ]).toEqual([
      ["default-src", ["'self'"]],
      ["img-src", ["'self'", "data:"]],
    ]);
  });

  test("a directive written twice is an error", () => {
    expect(() =>
      parsePolicy("script-src 'self'; SCRIPT-SRC 'unsafe-inline'"),
    ).toThrow(/script-src/);
  });

  test("the expected policy written out parses back to itself, and one extra source does not", () => {
    expect(policyShape(parsePolicy(POLICY_TEXT))).toEqual(EXPECTED_POLICY);
    const weakened = POLICY_TEXT.replace(
      "script-src 'self'",
      "script-src 'self' 'unsafe-inline'",
    );
    expect(weakened).not.toBe(POLICY_TEXT);
    expect(policyShape(parsePolicy(weakened))).not.toEqual(EXPECTED_POLICY);
  });
});

describe("public/_headers sends the security headers on every path (AC-1, AC-2)", () => {
  test.each(PROBE_PATHS)(
    "%s is sent exactly one Content-Security-Policy, with no comma in it",
    (path) => {
      const values = headerValuesFor(
        parseHeaders(readHeaders()),
        path,
        "Content-Security-Policy",
      );
      expect(values, "Content-Security-Policy values sent").toHaveLength(1);
      expect(values[0], "a comma makes it two policies").not.toContain(",");
    },
  );

  test.each(PROBE_PATHS)(
    "%s is sent exactly the eleven directives of Contract Block 1, each with exactly its sources",
    (path) => {
      const values = headerValuesFor(
        parseHeaders(readHeaders()),
        path,
        "Content-Security-Policy",
      );
      expect(
        values.map((v) => policyShape(parsePolicy(v))),
        "the policy sent, directive by directive",
      ).toEqual([EXPECTED_POLICY]);
    },
  );

  test.each(
    PROBE_PATHS.flatMap((path) =>
      OTHER_HEADERS.map(([name, value]) => ({ path, name, value })),
    ),
  )("$path is sent $name: $value exactly once", ({ path, name, value }) => {
    expect(headerValuesFor(parseHeaders(readHeaders()), path, name)).toEqual([
      value,
    ]);
  });
});

describe("public/_headers adds nothing else to a hashed asset (AC-3)", () => {
  test("/assets/index-abc123.js is sent exactly the four security headers and no other header", () => {
    expect(
      headerNamesFor(parseHeaders(readHeaders()), "/assets/index-abc123.js"),
    ).toEqual([
      "content-security-policy",
      "referrer-policy",
      "x-content-type-options",
      "x-frame-options",
    ]);
  });
});

describe("public/_headers fits Cloudflare Pages' limits (AC-4)", () => {
  test("no line is over 2,000 characters and there are at most 100 rules", () => {
    expect(limitViolations(readHeaders())).toEqual([]);
  });

  // Controls: the same check at the boundary, on fixture text.
  const headerLine = (length: number) => {
    const prefix = "  X-Long: ";
    return prefix + "a".repeat(length - prefix.length);
  };

  test("control: a header line of 2,001 characters is rejected", () => {
    const line = headerLine(2001);
    expect(line).toHaveLength(2001);
    expect(limitViolations(`/*\n${line}\n`)).toEqual([
      "line 2 is 2001 characters",
    ]);
  });

  test("control: a header line of exactly 2,000 characters is accepted", () => {
    const line = headerLine(2000);
    expect(line).toHaveLength(2000);
    expect(limitViolations(`/*\n${line}\n`)).toEqual([]);
  });

  const rulesText = (count: number) =>
    Array.from({ length: count }, (_, i) => `/p${i}\n  X-A: 1\n`).join("");

  test("control: 101 rules are rejected and 100 accepted", () => {
    expect(limitViolations(rulesText(101))).toEqual(["101 rules"]);
    expect(limitViolations(rulesText(100))).toEqual([]);
  });
});

// AC-5. Under `script-src 'self'; style-src 'self'; base-uri 'self'` the
// tracked index.html must need nothing inline. Parsed with jsdom's DOMParser,
// not matched with a regex (Contract Block 3).
const INDEX_HTML = join(REPO, "index.html");

/** Everything in an HTML document the AC-1 policy would refuse, or that would defeat it. */
function inlineViolations(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const found: string[] = [];
  for (const s of doc.querySelectorAll("script:not([src])")) {
    found.push(`inline <script>: ${s.outerHTML}`);
  }
  if (doc.querySelector("style") !== null) found.push("<style> element");
  if (doc.querySelector("base") !== null) found.push("<base> element");
  for (const meta of doc.querySelectorAll("meta[http-equiv]")) {
    const equiv = meta.getAttribute("http-equiv") ?? "";
    if (equiv.trim().toLowerCase() === "content-security-policy") {
      found.push("<meta http-equiv=Content-Security-Policy>");
    }
  }
  for (const el of doc.querySelectorAll("*")) {
    for (const attr of el.attributes) {
      const name = attr.name.toLowerCase();
      if (name === "style") found.push(`style attribute on <${el.localName}>`);
      if (name.startsWith("on")) {
        found.push(`${name} attribute on <${el.localName}>`);
      }
    }
  }
  const refs = [
    ...[...doc.querySelectorAll("script[src]")].map(
      (e) => e.getAttribute("src") ?? "",
    ),
    ...[...doc.querySelectorAll("link[href]")].map(
      (e) => e.getAttribute("href") ?? "",
    ),
  ];
  for (const ref of refs) {
    if (!/^\/(?!\/)/.test(ref)) found.push(`not root-relative: ${ref}`);
  }
  return found;
}

const page = (head: string, body = "") =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe("the inline-content check (instrument controls)", () => {
  test("a page with only root-relative script and link references passes", () => {
    expect(
      inlineViolations(
        page(
          '<link rel="stylesheet" href="/assets/a.css">',
          '<script type="module" src="/assets/a.js"></script>',
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    ["an inline script", page("", "<script>1</script>"), "inline <script>"],
    ["a <style> element", page("<style>p{}</style>"), "<style> element"],
    [
      "a style attribute",
      page("", '<div style="color:red"></div>'),
      "style attribute",
    ],
    [
      "an event-handler attribute",
      page("", '<img src="/x.png" onerror="x()">'),
      "onerror attribute",
    ],
    ["a <base> element", page('<base href="/">'), "<base> element"],
    [
      "a CSP meta element",
      page(
        '<meta http-equiv="content-security-policy" content="default-src *">',
      ),
      "<meta http-equiv=Content-Security-Policy>",
    ],
    [
      "a protocol-relative script",
      page("", '<script src="//cdn.example/a.js"></script>'),
      "not root-relative: //cdn.example/a.js",
    ],
    [
      "a relative stylesheet",
      page('<link rel="stylesheet" href="assets/a.css">'),
      "not root-relative: assets/a.css",
    ],
    [
      "an absolute stylesheet",
      page('<link rel="stylesheet" href="https://cdn.example/a.css">'),
      "not root-relative: https://cdn.example/a.css",
    ],
  ])("%s is reported", (_label, html, needle) => {
    expect(inlineViolations(html)).toEqual([expect.stringContaining(needle)]);
  });
});

describe("index.html needs nothing the policy refuses (AC-5)", () => {
  const html = readFileSync(INDEX_HTML, "utf8");

  test("the tracked index.html loads at least one script by src, so the check below is not vacuous", () => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("script[src]").length).toBeGreaterThan(0);
  });

  test("the tracked index.html has no inline script, style, event handler, <base> or CSP meta, and only root-relative script and link references", () => {
    expect(inlineViolations(html)).toEqual([]);
  });
});

// CAL-108 AC-1, Contract Block 2. The four security headers are set by the
// `/*` rule and by nothing else (docs/wiki/architecture.md, "Response
// headers"). Pages applies every matching rule and joins repeated headers, so
// a second rule setting one of them would add to or override the `/*` value
// on the paths it covers - including paths PROBE_PATHS does not list.
const SECURITY_HEADER_NAMES = [
  "content-security-policy",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
];

/**
 * One `pattern: name` entry per header line, in any rule, whose lower-cased
 * name is one of the four security headers; file order, repeats kept.
 */
function securityHeaderSetters(rules: Rule[]): string[] {
  return rules.flatMap((rule) =>
    rule.headers
      .map(([name]) => name.toLowerCase())
      .filter((name) => SECURITY_HEADER_NAMES.includes(name))
      .map((name) => `${rule.pattern}: ${name}`),
  );
}

const ONLY_UNDER_SPLAT = [
  "/*: content-security-policy",
  "/*: referrer-policy",
  "/*: x-content-type-options",
  "/*: x-frame-options",
];

const SPLAT_RULE = [
  "/*",
  "  Content-Security-Policy: default-src 'self'",
  "  X-Frame-Options: DENY",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: strict-origin-when-cross-origin",
].join("\n");

describe("the security-header setter check (instrument controls, CAL-108)", () => {
  test("control: a second rule setting x-frame-options in lower case is reported against that rule", () => {
    const setters = securityHeaderSetters(
      parseHeaders(`${SPLAT_RULE}\n/x\n  x-frame-options: SAMEORIGIN\n`),
    );
    // Contract Block 3: contains `/x: x-frame-options`, five entries. Pinned
    // as the whole list, in file order.
    expect(setters).toEqual([
      "/*: content-security-policy",
      "/*: x-frame-options",
      "/*: x-content-type-options",
      "/*: referrer-policy",
      "/x: x-frame-options",
    ]);
    expect([...setters].sort()).not.toEqual(ONLY_UNDER_SPLAT);
  });

  test("control: a /sw.js rule that sets only Cache-Control beside the /* rule is accepted", () => {
    const setters = securityHeaderSetters(
      parseHeaders(`/sw.js\n  Cache-Control: no-cache\n${SPLAT_RULE}\n`),
    );
    expect([...setters].sort()).toEqual(ONLY_UNDER_SPLAT);
  });
});

describe("public/_headers sets each security header once, under /* only (CAL-108 AC-1)", () => {
  test("each of the four security headers is set by exactly one line in the file, and that line is in the /* rule", () => {
    expect(
      [...securityHeaderSetters(parseHeaders(readHeaders()))].sort(),
      "every `pattern: header` line setting a security header",
    ).toEqual(ONLY_UNDER_SPLAT);
  });
});

// CAL-152 Contract, Block 7 (AC-3, settled: "`img-src 'self' data:` becomes
// `img-src 'self' data: blob:`. Nothing else in the file changes."). v1's
// header value is written out here verbatim, as public/_headers held it
// before this story, so the comparison is against v1 and not against a table
// this story also edits: the policy sent must be v1's text with exactly that
// one substitution, byte for byte - directive order and spacing included.
const V1_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const V1_IMG_SRC = "img-src 'self' data:;";
const CAL152_IMG_SRC = "img-src 'self' data: blob:;";

describe("CAL-152 the policy gains blob: in img-src, and nothing else (AC-3, Block 7)", () => {
  test("control: v1's value holds exactly one img-src, the one the substitution replaces", () => {
    expect(V1_POLICY.split(V1_IMG_SRC)).toHaveLength(2);
    expect(V1_POLICY.replace(V1_IMG_SRC, CAL152_IMG_SRC)).not.toBe(V1_POLICY);
  });

  test("the /* rule's Content-Security-Policy is v1's value with img-src 'self' data: blob:, byte for byte", () => {
    const values = headerValuesFor(
      parseHeaders(readHeaders()),
      "/",
      "Content-Security-Policy",
    );
    expect(values).toEqual([V1_POLICY.replace(V1_IMG_SRC, CAL152_IMG_SRC)]);
  });

  test("img-src is exactly 'self', data: and blob:; every other directive is v1's, source for source", () => {
    const [sent] = headerValuesFor(
      parseHeaders(readHeaders()),
      "/",
      "Content-Security-Policy",
    );
    const now = policyShape(parsePolicy(sent ?? ""));
    const v1 = policyShape(parsePolicy(V1_POLICY));
    expect(now["img-src"]).toEqual(["'self'", "blob:", "data:"]);
    const { "img-src": _nowImg, ...nowOthers } = now;
    const { "img-src": _v1Img, ...v1Others } = v1;
    expect(nowOthers).toEqual(v1Others);
  });
});
