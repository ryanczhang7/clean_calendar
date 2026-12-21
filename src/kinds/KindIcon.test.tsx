import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toKind } from "../data/rows";
import { kindRowFull, kindRowNulls } from "../test/rows-fixtures";
import { ICON_KEYS, ICONS } from "./icons";
import { KindIcon, type KindIconProps } from "./KindIcon";

// CAL-144 AC-2 and AC-3; Contract Block 2 (pinned by RED, 2026-12-16). Every
// attribute of the rendered svg is pinned exactly, at both sizes and by
// default, over all forty keys; the forbidden list is asserted over all forty
// at both sizes. Owner's decision 3 (2026-12-16): there is no labelled form,
// so an icon is always hidden from assistive technology and never carries a
// role, an aria-label or a title. Violations are accumulated per test and
// asserted once, so one bad icon names itself without forty failures.

const SVG_NS = "http://www.w3.org/2000/svg";

interface Size {
  label: string;
  props: Pick<KindIconProps, "size">;
  px: string;
  strokeWidth: string;
}

/** Block 2's table: 16 by default, 2.25 at 16 and 2.1 at 20 (viewBox units). */
const SIZES: Size[] = [
  { label: "by default", props: {}, px: "16", strokeWidth: "2.25" },
  { label: "at size 16", props: { size: 16 }, px: "16", strokeWidth: "2.25" },
  { label: "at size 20", props: { size: 20 }, px: "20", strokeWidth: "2.1" },
];

/** Every attribute of the root svg, exactly; nothing else may be on it. */
function expectedRoot(
  key: string,
  size: Size,
  className?: string,
): Record<string, string> {
  return {
    "aria-hidden": "true",
    "data-icon": key,
    fill: "none",
    focusable: "false",
    height: size.px,
    stroke: "currentColor",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "stroke-width": size.strokeWidth,
    viewBox: "0 0 24 24",
    width: size.px,
    ...(className === undefined ? {} : { class: className }),
  };
}

function attributes(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of el.getAttributeNames().sort()) {
    out[name] = el.getAttribute(name) ?? "";
  }
  return out;
}

function sorted(
  record: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** What differs between one rendered icon and Block 2, as readable lines. */
function rootViolations(
  key: (typeof ICON_KEYS)[number],
  size: Size,
  container: HTMLElement,
  className?: string,
): string[] {
  const out: string[] = [];
  const at = `${key} ${size.label}`;
  if (container.childNodes.length !== 1) {
    out.push(`${at}: ${container.childNodes.length} nodes rendered, not 1`);
  }
  const svg = container.firstElementChild;
  if (svg === null) return [...out, `${at}: no element rendered`];
  if (svg.localName !== "svg" || svg.namespaceURI !== SVG_NS) {
    out.push(`${at}: rendered <${svg.localName}> in ${svg.namespaceURI}`);
  }
  const root = JSON.stringify(attributes(svg));
  const want = JSON.stringify(sorted(expectedRoot(key, size, className)));
  if (root !== want) out.push(`${at}: root ${root}, want ${want}`);

  const nodes = ICONS[key].nodes;
  const children = [...svg.childNodes];
  if (children.length !== nodes.length) {
    out.push(`${at}: ${children.length} children, want ${nodes.length}`);
  }
  nodes.forEach(([tag, attrs], i) => {
    const child = children[i];
    if (!(child instanceof Element)) {
      out.push(`${at}: child ${i} is not an element`);
      return;
    }
    if (child.localName !== tag || child.namespaceURI !== SVG_NS) {
      out.push(`${at}: child ${i} is <${child.localName}>, want <${tag}>`);
    }
    const got = JSON.stringify(attributes(child));
    const exp = JSON.stringify(sorted(attrs));
    if (got !== exp) out.push(`${at}: child ${i} ${got}, want ${exp}`);
  });
  return out;
}

const FORBIDDEN_ELEMENTS = new Set([
  "script",
  "style",
  "image",
  "use",
  "a",
  "foreignobject",
  "title",
]);

/** Block 2's "never contains" list, over every element of one render. */
function forbidden(at: string, container: HTMLElement): string[] {
  const out: string[] = [];
  const svg = container.firstElementChild;
  for (const el of container.querySelectorAll("*")) {
    const tag = el.localName.toLowerCase();
    if (FORBIDDEN_ELEMENTS.has(tag)) out.push(`${at}: a <${el.localName}>`);
    for (const name of el.getAttributeNames()) {
      const lower = name.toLowerCase();
      const value = el.getAttribute(name);
      if (lower === "style") out.push(`${at}: style on <${el.localName}>`);
      if (lower === "href" || lower === "xlink:href" || lower === "src") {
        out.push(`${at}: ${name} on <${el.localName}>`);
      }
      if (lower.startsWith("on")) {
        out.push(`${at}: ${name} on <${el.localName}>`);
      }
      if (lower === "role" || lower === "aria-label") {
        out.push(`${at}: ${name} on <${el.localName}>`);
      }
      if (lower === "fill" && !(el === svg && value === "none")) {
        out.push(`${at}: fill=${value} on <${el.localName}>`);
      }
      if (lower === "stroke" && !(el === svg && value === "currentColor")) {
        out.push(`${at}: stroke=${value} on <${el.localName}>`);
      }
    }
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("an icon of the set renders as a bare inline svg (AC-2)", () => {
  it.each(SIZES)(
    "renders every one of the forty $label as exactly one svg with the design's attributes and the icon's own nodes",
    (size) => {
      const violations: string[] = [];
      for (const key of ICON_KEYS) {
        const { container, unmount } = render(
          <KindIcon iconKey={key} {...size.props} />,
        );
        violations.push(...rootViolations(key, size, container));
        unmount();
      }
      expect(violations).toEqual([]);
    },
  );

  it("passes className to the svg's class attribute and adds no other", () => {
    const violations: string[] = [];
    for (const size of SIZES) {
      for (const key of ICON_KEYS) {
        const { container, unmount } = render(
          <KindIcon iconKey={key} className="chip-icon" {...size.props} />,
        );
        violations.push(...rootViolations(key, size, container, "chip-icon"));
        unmount();
      }
    }
    expect(violations).toEqual([]);
  });

  it("never renders a style, a link, a script, an event handler, a label or a colour of its own, at either size", () => {
    const violations: string[] = [];
    for (const size of SIZES) {
      for (const key of ICON_KEYS) {
        const { container, unmount } = render(
          <KindIcon iconKey={key} className="chip-icon" {...size.props} />,
        );
        violations.push(...forbidden(`${key} ${size.label}`, container));
        unmount();
      }
    }
    expect(violations).toEqual([]);
  });

  it("is always hidden from assistive technology", () => {
    const hidden = ICON_KEYS.map((key) => {
      const { container, unmount } = render(
        <KindIcon iconKey={key} size={20} />,
      );
      const value = container.firstElementChild?.getAttribute("aria-hidden");
      unmount();
      return value;
    });
    expect(hidden.filter((v) => v !== "true")).toEqual([]);
    expect(hidden).toHaveLength(40);
  });

  it("imports no stylesheet", () => {
    const source = readFileSync(
      join(import.meta.dirname, "KindIcon.tsx"),
      "utf8",
    );
    expect(
      source.split("\n").filter((line) => /^\s*import\b.*\.css["']/.test(line)),
    ).toEqual([]);
  });
});

describe("a key outside the set renders nothing (AC-3)", () => {
  const notIcons: [string, KindIconProps["iconKey"]][] = [
    ["null", null],
    ["undefined", undefined],
    ["the empty string", ""],
    ["the upstream name home", "home"],
    ["the upstream name bed-double", "bed-double"],
    ["a key in the wrong case", "Plane"],
    ["constructor", "constructor"],
    ["toString", "toString"],
    ["__proto__", "__proto__"],
    ["hasOwnProperty", "hasOwnProperty"],
  ];

  it.each(notIcons)(
    "renders nothing for %s, at either size, and neither throws nor logs",
    (_label, iconKey) => {
      const errors = vi.spyOn(console, "error");
      const warnings = vi.spyOn(console, "warn");
      const rendered: string[] = [];
      for (const size of SIZES) {
        expect(() => {
          const { container, unmount } = render(
            <KindIcon iconKey={iconKey} {...size.props} />,
          );
          rendered.push(container.innerHTML);
          unmount();
        }).not.toThrow();
      }
      expect(rendered).toEqual(["", "", ""]);
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
    },
  );
});

// CAL-145 AC-4, Contract Block 5: the stored key, mapped to a Kind by toKind,
// is what KindIcon is given. Each case asserts the stored key on the Kind AND
// what is drawn, in one test, so the key half fails while the mapper does not
// carry `icon`. The "draws nothing" half of an unknown key is CAL-144's guard,
// and passes on arrival; DV-2 earns it. KindIcon.tsx is not edited here.
describe("a kind's stored icon key, mapped to a Kind, is what draws (CAL-145 AC-4)", () => {
  it("a row with icon cake (on a kind named Work) maps to a Kind with icon cake, drawn as exactly one cake svg", () => {
    const kind = toKind(kindRowFull);
    expect(kind.icon).toBe("cake");
    const { container } = render(<KindIcon iconKey={kind.icon} />);
    expect(container.children.length).toBe(1);
    expect(container.querySelectorAll('svg[data-icon="cake"]').length).toBe(1);
  });

  it("a row with icon null maps to a Kind holding null under its own key, drawn as nothing", () => {
    const kind = toKind(kindRowNulls);
    expect(Object.hasOwn(kind, "icon")).toBe(true);
    expect(kind.icon).toBeNull();
    const { container } = render(<KindIcon iconKey={kind.icon} />);
    expect(container.innerHTML).toBe("");
  });

  it.each([
    ["rocket (a real Lucide name that is not one of the forty)", "rocket"],
    ["Plane (a key in the wrong case)", "Plane"],
    ["the empty string", ""],
  ])(
    "a row with icon %s keeps the key exactly as written on the Kind, and draws nothing without throwing or logging",
    (_label, stored) => {
      const errors = vi.spyOn(console, "error");
      const warnings = vi.spyOn(console, "warn");
      const kind = toKind({ ...kindRowFull, icon: stored });
      expect(Object.hasOwn(kind, "icon")).toBe(true);
      expect(kind.icon).toBe(stored);
      let html: string | null = null;
      expect(() => {
        html = render(<KindIcon iconKey={kind.icon} />).container.innerHTML;
      }).not.toThrow();
      expect(html).toBe("");
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
    },
  );
});
