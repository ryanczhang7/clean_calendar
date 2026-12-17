import { createElement, type JSX } from "react";
import { ICONS, isIconKey } from "./icons";

export interface KindIconProps {
  /** A stored icon key. Anything that is not one of the forty renders nothing. */
  iconKey: string | null | undefined;
  /** Drawn size in CSS pixels. Default 16. */
  size?: 16 | 20;
  /** Passed to the svg's class attribute, for the caller's layout. */
  className?: string;
}

/**
 * One of the forty kind icons (CAL-144), stroke-only in the text colour it
 * sits beside, always hidden from assistive technology: the kind's name is
 * in the surrounding accessible name. A key that is not one of the forty
 * renders nothing; the stored key is not this component's to change.
 */
export function KindIcon(props: KindIconProps): JSX.Element | null {
  const { iconKey, size = 16, className } = props;
  if (!isIconKey(iconKey)) {
    return null;
  }
  // The nodes go in as arguments, not as an array: they are a fixed,
  // ordered drawing, so there is no list for React to key.
  const children = ICONS[iconKey].nodes.map(([tag, attrs]) =>
    createElement(tag, attrs),
  );
  return createElement(
    "svg",
    {
      "aria-hidden": "true",
      "data-icon": iconKey,
      className,
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      // viewBox units: 2.25 x 16/24 = 1.5px drawn, 2.1 x 20/24 = 1.75px drawn.
      strokeWidth: size === 20 ? "2.1" : "2.25",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      focusable: "false",
    },
    ...children,
  );
}
