import { readFileSync } from "node:fs";
import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

// CAL-107: `vite preview` serves the build's own `_headers` the way Cloudflare
// Pages does, so the browser suite runs under the production policy. The only
// widening allowed is loopback sources appended to connect-src (AC-2, AC-3).

export interface HeaderRule {
  pattern: string;
  headers: [name: string, value: string][];
}

/** Cloudflare Pages' `_headers` syntax; throws, naming the line, on what it does not model. */
export function parseHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      if (!line.startsWith("/")) {
        throw new Error(`_headers: a pattern must start with "/": ${line}`);
      }
      rules.push({ pattern: line, headers: [] });
      continue;
    }
    const rule = rules.at(-1);
    if (rule === undefined) {
      throw new Error(`_headers: a header line before any pattern: ${line}`);
    }
    if (line.startsWith("!")) {
      throw new Error(`_headers: detach lines are not supported: ${line}`);
    }
    const colon = line.indexOf(":");
    if (colon <= 0) {
      throw new Error(`_headers: a header line with no colon: ${line}`);
    }
    rule.headers.push([
      line.slice(0, colon).trim(),
      line.slice(colon + 1).trim(),
    ]);
  }
  return rules;
}

/** `*` is any run of characters, `:name` one path segment, the rest literal; whole path. */
export function matchesPattern(pattern: string, path: string): boolean {
  const source = pattern
    .split(/(\*|:[A-Za-z0-9_]+)/)
    .map((part) => {
      if (part === "*") return ".*";
      if (/^:[A-Za-z0-9_]+$/.test(part)) return "[^/]+";
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

/** Every matching rule's headers, names lower-cased, repeats joined with ", " in file order. */
export function headersFor(
  rules: HeaderRule[],
  path: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules) {
    if (!matchesPattern(rule.pattern, path)) continue;
    for (const [name, value] of rule.headers) {
      const key = name.toLowerCase();
      const prev = out.get(key);
      out.set(key, prev === undefined ? value : `${prev}, ${value}`);
    }
  }
  return out;
}

const LOOPBACK_SOURCE = /^(http|ws):\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}$/;

/** The words of PREVIEW_CSP_EXTRA_CONNECT_SRC; each must be a loopback http/ws origin with a port. */
export function parseExtraConnectSrc(raw: string | undefined): string[] {
  const words = (raw ?? "").split(/\s+/).filter((w) => w !== "");
  for (const word of words) {
    if (!LOOPBACK_SOURCE.test(word)) {
      throw new Error(
        `PREVIEW_CSP_EXTRA_CONNECT_SRC: not a loopback http:// or ws:// origin with a port: ${word}`,
      );
    }
  }
  return words;
}

/** Appends `extra` to the policy's connect-src; everything else unchanged. Throws with no connect-src. */
export function withExtraConnectSrc(
  policy: string,
  extra: readonly string[],
): string {
  if (extra.length === 0) return policy;
  const parts = policy.split(";");
  const index = parts.findIndex(
    (part) => part.trim().split(/\s+/)[0]?.toLowerCase() === "connect-src",
  );
  const directive = parts[index];
  if (directive === undefined) {
    throw new Error(
      "Content-Security-Policy has no connect-src directive to add the extra sources to",
    );
  }
  const have = directive.trim().split(/\s+/);
  const added = extra.filter(
    (source, i) => !have.includes(source) && extra.indexOf(source) === i,
  );
  parts[index] = [directive.trimEnd(), ...added].join(" ");
  return parts.join(";");
}

type Next = (err?: unknown) => void;

/**
 * A preview-server plugin that sends the build output's `_headers` by path,
 * over whatever a later handler sets for the same names.
 */
export function pagesHeadersPreview(options?: {
  extraConnectSrc?: string;
}): Plugin {
  return {
    name: "pages-headers-preview",
    configurePreviewServer(server) {
      const extra = parseExtraConnectSrc(options?.extraConnectSrc);
      const dir = resolve(server.config.root, server.config.build.outDir);
      const file = join(dir, "_headers");
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch (cause) {
        throw new Error(`pages-headers-preview: cannot read ${file}`, {
          cause,
        });
      }
      const rules = parseHeaders(text);
      if (extra.length > 0) {
        const policy = headersFor(rules, "/").get("content-security-policy");
        if (policy === undefined) {
          throw new Error(
            "pages-headers-preview: extra connect-src sources given, but _headers gives / no Content-Security-Policy",
          );
        }
        withExtraConnectSrc(policy, extra);
      }
      server.middlewares.use(
        (req: IncomingMessage, res: ServerResponse, next: Next) => {
          const path = new URL(req.url ?? "/", "http://preview.invalid")
            .pathname;
          const own = headersFor(rules, path);
          const policy = own.get("content-security-policy");
          if (policy !== undefined) {
            own.set(
              "content-security-policy",
              withExtraConnectSrc(policy, extra),
            );
          }
          if (own.size > 0) applyOver(res, own);
          next();
        },
      );
    },
  };
}

/**
 * Makes `headers` win over anything set later: setHeader-ed values are replaced
 * when the head is written, and those passed to writeHead(status, headers)
 * (sirv's way) are dropped for the names `headers` gives. An implicit head
 * goes through writeHead too.
 */
function applyOver(res: ServerResponse, headers: Map<string, string>): void {
  const writeHead = res.writeHead;
  res.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    const last = args.length - 1;
    const given = args[last];
    if (last >= 1 && typeof given === "object" && given !== null) {
      args[last] = without(given as OutgoingHttpHeaders | unknown[], headers);
    }
    for (const [name, value] of headers) this.setHeader(name, value);
    return (writeHead as (...a: unknown[]) => ServerResponse).apply(this, args);
  } as ServerResponse["writeHead"];
}

/** A copy of writeHead's headers without the names in `drop`; never mutates the caller's object. */
function without(
  given: OutgoingHttpHeaders | unknown[],
  drop: Map<string, string>,
): OutgoingHttpHeaders | unknown[] {
  if (Array.isArray(given)) {
    // Node's documented array form: [name, value, name, value, ...].
    const kept: unknown[] = [];
    for (let i = 0; i < given.length; i += 2) {
      if (!drop.has(String(given[i]).toLowerCase()))
        kept.push(given[i], given[i + 1]);
    }
    return kept;
  }
  const kept: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(given)) {
    if (!drop.has(name.toLowerCase())) kept[name] = value;
  }
  return kept;
}
