import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { manifest } from "./manifest";

// CAL-114 Contract Block 2. The page's own icon link is what a browser tab
// and a bookmark use; without it Chrome asks for /favicon.ico, which Pages
// answers with the single-page-app fallback (HTML, not an image). Reads the
// tracked index.html and public/ only: Contract Block 3 says why that stands
// for the built page.

const REPO = join(import.meta.dirname, "..", "..");
const html = readFileSync(join(REPO, "index.html"), "utf8");
const doc = new DOMParser().parseFromString(html, "text/html");

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Every <link> whose rel holds the whole token `icon` (`~=`, not a substring). */
function iconLinks(root: ParentNode): Element[] {
  return Array.from(root.querySelectorAll('link[rel~="icon"]'));
}

/** The one icon link; any other count throws, so no test passes vacuously. */
function theIconLink(): Element {
  const links = iconLinks(doc);
  const [only] = links;
  if (links.length !== 1 || only === undefined) {
    throw new Error(
      `index.html declares ${links.length} icon links, expected exactly 1`,
    );
  }
  return only;
}

describe("the page's icon link (CAL-114)", () => {
  test("index.html declares exactly one icon link, inside <head> (AC-1)", () => {
    // Control for the instrument: the parser read the real page.
    expect(doc.title).toBe("Clean Calendar");
    expect(iconLinks(doc)).toHaveLength(1);
    expect(iconLinks(doc.head)).toHaveLength(1);
  });

  test('the icon link is rel="icon" and points at a plain PNG icon the manifest declares (AC-2)', () => {
    const link = theIconLink();
    // getAttribute, never .href: jsdom resolves .href against about:blank.
    const href = link.getAttribute("href");
    const type = link.getAttribute("type");
    expect(link.getAttribute("rel")).toBe("icon");
    expect(href).toBe("/icons/icon-192.png");
    expect(type).toBe("image/png");

    const declared = manifest.icons.filter((i) => i.src === href);
    expect(declared).toHaveLength(1);
    const [icon] = declared;
    if (icon === undefined) throw new Error(`manifest declares no ${href}`);
    expect("purpose" in icon).toBe(false);
    expect(icon.type).toBe(type);
  });

  test("the icon link's href names a PNG file under public/ (AC-3)", () => {
    const href = theIconLink().getAttribute("href") ?? "";
    expect(href).toMatch(/^\/icons\/[A-Za-z0-9._-]+\.png$/);

    const file = join(REPO, "public", href);
    expect(existsSync(file), `no file at ${file}`).toBe(true);
    expect(Array.from(readFileSync(file).subarray(0, 8))).toEqual(
      PNG_SIGNATURE,
    );
  });
});
