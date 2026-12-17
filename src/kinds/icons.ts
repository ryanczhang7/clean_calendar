/*
 * The forty kind icons (CAL-144; design: docs/wiki/design/kind-icons.md).
 *
 * The path data is Lucide's, transcribed from lucide-static@1.93.0 (npm
 * registry) under our own keys, and is used under the ISC licence. The
 * licence text, Lucide's notice for the portion derived from Feather (MIT)
 * included, ships at public/third-party-licences.txt.
 *
 * Every node is copied as upstream wrote it, in upstream order, with one
 * exception: upstream's bike.svg puts fill="currentColor" on its circle
 * cx="16" cy="5" r="1". That attribute is not copied (owner's decision,
 * 2026-12-16); at r="1" the root's stroke alone covers the disc. Nothing
 * here is drawn by hand. Re-vendoring repeats CAL-144's Contract Block 4.
 *
 * This module has no imports: CAL-144's DV-2 loads it with Node directly.
 */

/** The forty keys, in the order of the table in kind-icons.md. */
export const ICON_KEYS = [
  "plane",
  "bed",
  "train",
  "car",
  "bus",
  "ship",
  "luggage",
  "map-pin",
  "tent",
  "mountain",
  "clapperboard",
  "ticket",
  "utensils",
  "coffee",
  "wine",
  "music",
  "theater",
  "trophy",
  "gamepad",
  "ferris-wheel",
  "cake",
  "gift",
  "users",
  "heart",
  "party",
  "baby",
  "paw",
  "phone",
  "dumbbell",
  "stethoscope",
  "pill",
  "scissors",
  "bike",
  "footprints",
  "briefcase",
  "video",
  "graduation",
  "book",
  "house",
  "wrench",
] as const;

export type IconKey = (typeof ICON_KEYS)[number];

export type IconTag =
  | "path"
  | "circle"
  | "rect"
  | "line"
  | "polyline"
  | "polygon"
  | "ellipse";

/** One drawing element: the tag and its geometry attributes, as upstream wrote them. */
export type IconNode = readonly [
  tag: IconTag,
  attrs: Readonly<Record<string, string>>,
];

export interface IconDef {
  /** The plain name of kind-icons.md ("Fork and knife"): the accessible name CAL-146's picker uses. */
  readonly name: string;
  /** The upstream icon name in the pinned release ("bed-double"). Provenance only; never stored, never shown. */
  readonly lucide: string;
  /** The icon's children, in upstream order. Never empty. */
  readonly nodes: readonly IconNode[];
}

export const ICONS: Readonly<Record<IconKey, IconDef>> = {
  plane: {
    name: "Plane",
    lucide: "plane",
    nodes: [
      [
        "path",
        {
          d: "M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2",
        },
      ],
    ],
  },
  bed: {
    name: "Bed",
    lucide: "bed-double",
    nodes: [
      ["path", { d: "M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8" }],
      ["path", { d: "M4 10V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4" }],
      ["path", { d: "M12 4v6" }],
      ["path", { d: "M2 18h20" }],
    ],
  },
  train: {
    name: "Train",
    lucide: "train-front",
    nodes: [
      ["path", { d: "M8 3.1V7a4 4 0 0 0 8 0V3.1" }],
      ["path", { d: "m9 15-1-1" }],
      ["path", { d: "m15 15 1-1" }],
      [
        "path",
        { d: "M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z" },
      ],
      ["path", { d: "m8 19-2 3" }],
      ["path", { d: "m16 19 2 3" }],
    ],
  },
  car: {
    name: "Car",
    lucide: "car",
    nodes: [
      [
        "path",
        {
          d: "M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2",
        },
      ],
      ["circle", { cx: "7", cy: "17", r: "2" }],
      ["path", { d: "M9 17h6" }],
      ["circle", { cx: "17", cy: "17", r: "2" }],
    ],
  },
  bus: {
    name: "Bus",
    lucide: "bus",
    nodes: [
      ["path", { d: "M8 6v6" }],
      ["path", { d: "M15 6v6" }],
      ["path", { d: "M2 12h19.6" }],
      [
        "path",
        {
          d: "M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2s-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3",
        },
      ],
      ["circle", { cx: "7", cy: "18", r: "2" }],
      ["path", { d: "M9 18h5" }],
      ["circle", { cx: "16", cy: "18", r: "2" }],
    ],
  },
  ship: {
    name: "Ship",
    lucide: "ship",
    nodes: [
      ["path", { d: "M12 2v2" }],
      ["path", { d: "M12 9.189V13" }],
      ["path", { d: "M19 12V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6" }],
      [
        "path",
        {
          d: "M19.38 19A11.6 11.6 0 0 0 21 13l-8.188-3.639a2 2 0 0 0-1.624 0L3 13.001a11.6 11.6 0 0 0 2.81 7.76",
        },
      ],
      [
        "path",
        {
          d: "M2 20c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1",
        },
      ],
    ],
  },
  luggage: {
    name: "Suitcase",
    lucide: "luggage",
    nodes: [
      [
        "path",
        {
          d: "M6 20a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2",
        },
      ],
      ["path", { d: "M8 18V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v14" }],
      ["path", { d: "M10 20h4" }],
      ["circle", { cx: "16", cy: "20", r: "2" }],
      ["circle", { cx: "8", cy: "20", r: "2" }],
    ],
  },
  "map-pin": {
    name: "Map pin",
    lucide: "map-pin",
    nodes: [
      [
        "path",
        {
          d: "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0",
        },
      ],
      ["circle", { cx: "12", cy: "10", r: "3" }],
    ],
  },
  tent: {
    name: "Tent",
    lucide: "tent",
    nodes: [
      ["path", { d: "M3.5 21 14 3" }],
      ["path", { d: "M20.5 21 10 3" }],
      ["path", { d: "M15.5 21 12 15l-3.5 6" }],
      ["path", { d: "M2 21h20" }],
    ],
  },
  mountain: {
    name: "Mountain",
    lucide: "mountain",
    nodes: [
      [
        "path",
        {
          d: "M9.895 2.553a1 1 0 0 0-1.777-.021l-.061.135-6 17A1 1 0 0 0 3 21h18a1 1 0 0 0 .942-1.336l-5-14a1 1 0 0 0-1.717-.296l-1.208 1.993a1 1 0 0 1-1.752-.067z",
        },
      ],
    ],
  },
  clapperboard: {
    name: "Clapperboard",
    lucide: "clapperboard",
    nodes: [
      ["path", { d: "m12.296 3.464 3.02 3.956" }],
      [
        "path",
        {
          d: "M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3z",
        },
      ],
      ["path", { d: "M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }],
      ["path", { d: "m6.18 5.276 3.1 3.899" }],
    ],
  },
  ticket: {
    name: "Ticket",
    lucide: "ticket",
    nodes: [
      [
        "path",
        {
          d: "M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z",
        },
      ],
      ["path", { d: "M13 5v2" }],
      ["path", { d: "M13 17v2" }],
      ["path", { d: "M13 11v2" }],
    ],
  },
  utensils: {
    name: "Fork and knife",
    lucide: "utensils",
    nodes: [
      ["path", { d: "M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" }],
      ["path", { d: "M7 2v20" }],
      ["path", { d: "M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2zm0 0v7" }],
    ],
  },
  coffee: {
    name: "Coffee cup",
    lucide: "coffee",
    nodes: [
      ["path", { d: "M10 2v2" }],
      ["path", { d: "M14 2v2" }],
      [
        "path",
        {
          d: "M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1",
        },
      ],
      ["path", { d: "M6 2v2" }],
    ],
  },
  wine: {
    name: "Wine glass",
    lucide: "wine",
    nodes: [
      ["path", { d: "M8 22h8" }],
      ["path", { d: "M7 10h10" }],
      ["path", { d: "M12 15v7" }],
      [
        "path",
        {
          d: "M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5",
        },
      ],
    ],
  },
  music: {
    name: "Music note",
    lucide: "music",
    nodes: [
      [
        "path",
        { d: "M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19" },
      ],
      ["circle", { cx: "18", cy: "16", r: "3" }],
      ["circle", { cx: "6", cy: "19", r: "3" }],
    ],
  },
  theater: {
    name: "Theatre masks",
    lucide: "drama",
    nodes: [
      ["path", { d: "M10 11h.01" }],
      ["path", { d: "M14 6h.01" }],
      ["path", { d: "M18 6h.01" }],
      ["path", { d: "M6.5 13.1h.01" }],
      ["path", { d: "M22 5c0 9-4 12-6 12s-6-3-6-12q0-3 6-3c6 0 6 1 6 3" }],
      ["path", { d: "M17.4 9.9c-.8.8-2 .8-2.8 0" }],
      [
        "path",
        {
          d: "M10.1 7.1C9 7.2 7.7 7.7 6 8.6c-3.5 2-4.7 3.9-3.7 5.6 4.5 7.8 9.5 8.4 11.2 7.4.9-.5 1.9-2.1 1.9-4.7",
        },
      ],
      ["path", { d: "M9.1 16.5c.3-1.1 1.4-1.7 2.4-1.4" }],
    ],
  },
  trophy: {
    name: "Trophy",
    lucide: "trophy",
    nodes: [
      ["path", { d: "M10 14.66V17a1 1 0 0 1-1 1 2 2 0 0 0-2 2v2" }],
      ["path", { d: "M14 14.66V17a1 1 0 0 0 1 1 2 2 0 0 1 2 2v2" }],
      [
        "path",
        { d: "M17.916 10H19.5A2.5 2.5 0 0 0 22 7.5V5a1 1 0 0 0-1-1h-3" },
      ],
      ["path", { d: "M4 22h16" }],
      ["path", { d: "M6 9a6 6 0 0 0 12 0V3a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z" }],
      ["path", { d: "M6.084 10H4.5A2.5 2.5 0 0 1 2 7.5V5a1 1 0 0 1 1-1h3" }],
    ],
  },
  gamepad: {
    name: "Game controller",
    lucide: "gamepad-2",
    nodes: [
      ["line", { x1: "6", x2: "10", y1: "11", y2: "11" }],
      ["line", { x1: "8", x2: "8", y1: "9", y2: "13" }],
      ["line", { x1: "15", x2: "15.01", y1: "12", y2: "12" }],
      ["line", { x1: "18", x2: "18.01", y1: "10", y2: "10" }],
      [
        "path",
        {
          d: "M17.32 5H6.68a4 4 0 0 0-3.978 3.59l-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258q-.01-.075-.017-.151A4 4 0 0 0 17.32 5",
        },
      ],
    ],
  },
  "ferris-wheel": {
    name: "Ferris wheel",
    lucide: "ferris-wheel",
    nodes: [
      ["circle", { cx: "12", cy: "12", r: "2" }],
      ["path", { d: "M12 2v4" }],
      ["path", { d: "m6.8 15-3.5 2" }],
      ["path", { d: "m20.7 7-3.5 2" }],
      ["path", { d: "M6.8 9 3.3 7" }],
      ["path", { d: "m20.7 17-3.5-2" }],
      ["path", { d: "m9 22 3-8 3 8" }],
      ["path", { d: "M8 22h8" }],
      ["path", { d: "M18 18.7a9 9 0 1 0-12 0" }],
    ],
  },
  cake: {
    name: "Cake",
    lucide: "cake",
    nodes: [
      ["path", { d: "M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8" }],
      ["path", { d: "M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1" }],
      ["path", { d: "M2 21h20" }],
      ["path", { d: "M7 8v3" }],
      ["path", { d: "M12 8v3" }],
      ["path", { d: "M17 8v3" }],
      ["path", { d: "M7 4h.01" }],
      ["path", { d: "M12 4h.01" }],
      ["path", { d: "M17 4h.01" }],
    ],
  },
  gift: {
    name: "Gift",
    lucide: "gift",
    nodes: [
      ["path", { d: "M12 7v14" }],
      ["path", { d: "M20 11v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8" }],
      [
        "path",
        {
          d: "M7.5 7a1 1 0 0 1 0-5A4.8 8 0 0 1 12 7a4.8 8 0 0 1 4.5-5 1 1 0 0 1 0 5",
        },
      ],
      ["rect", { x: "3", y: "7", width: "18", height: "4", rx: "1" }],
    ],
  },
  users: {
    name: "People",
    lucide: "users",
    nodes: [
      ["path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
      ["path", { d: "M16 3.128a4 4 0 0 1 0 7.744" }],
      ["path", { d: "M22 21v-2a4 4 0 0 0-3-3.87" }],
      ["circle", { cx: "9", cy: "7", r: "4" }],
    ],
  },
  heart: {
    name: "Heart",
    lucide: "heart",
    nodes: [
      [
        "path",
        {
          d: "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5",
        },
      ],
    ],
  },
  party: {
    name: "Party popper",
    lucide: "party-popper",
    nodes: [
      ["path", { d: "M10 2.015a3 3 0 0 1 .836 3.216" }],
      [
        "path",
        {
          d: "M14.53 8.849c0-.798.37-1.596 1.755-1.596 1.126 0 1.855-.515 1.855-1.684C18.153 2.948 20.6 2 22 2",
        },
      ],
      ["path", { d: "M15 2h.01" }],
      ["path", { d: "M21 16h.01" }],
      ["path", { d: "M22 11.764a3 3 0 0 0-4.246.247" }],
      ["path", { d: "M22 7h.01" }],
      ["path", { d: "M3.828 15.828 8.13 20.13" }],
      ["path", { d: "m5.46 11.462 7.001 7" }],
      ["path", { d: "M6 3h.01" }],
      [
        "path",
        {
          d: "M6.591 8.465a1 1 0 0 1 1.585-.249l7.595 7.454a1 1 0 0 1-.341 1.646l-12.134 4.68A1 1 0 0 1 2 20.713L6.54 8.579z",
        },
      ],
    ],
  },
  baby: {
    name: "Baby",
    lucide: "baby",
    nodes: [
      ["path", { d: "M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5" }],
      ["path", { d: "M15 12h.01" }],
      [
        "path",
        {
          d: "M19.38 6.813A9 9 0 0 1 20.8 10.2a2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1",
        },
      ],
      ["path", { d: "M9 12h.01" }],
    ],
  },
  paw: {
    name: "Paw print",
    lucide: "paw-print",
    nodes: [
      ["circle", { cx: "11", cy: "4", r: "2" }],
      ["circle", { cx: "18", cy: "8", r: "2" }],
      ["circle", { cx: "20", cy: "16", r: "2" }],
      [
        "path",
        {
          d: "M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045q-.64-2.065-2.7-2.705A3.5 3.5 0 0 1 5.5 10Z",
        },
      ],
    ],
  },
  phone: {
    name: "Phone",
    lucide: "phone",
    nodes: [
      [
        "path",
        {
          d: "M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384",
        },
      ],
    ],
  },
  dumbbell: {
    name: "Dumbbell",
    lucide: "dumbbell",
    nodes: [
      [
        "path",
        {
          d: "M17.596 12.768a2 2 0 1 0 2.829-2.829l-1.768-1.767a2 2 0 0 0 2.828-2.829l-2.828-2.828a2 2 0 0 0-2.829 2.828l-1.767-1.768a2 2 0 1 0-2.829 2.829z",
        },
      ],
      ["path", { d: "m2.5 21.5 1.4-1.4" }],
      ["path", { d: "m20.1 3.9 1.4-1.4" }],
      [
        "path",
        {
          d: "M5.343 21.485a2 2 0 1 0 2.829-2.828l1.767 1.768a2 2 0 1 0 2.829-2.829l-6.364-6.364a2 2 0 1 0-2.829 2.829l1.768 1.767a2 2 0 0 0-2.828 2.829z",
        },
      ],
      ["path", { d: "m9.6 14.4 4.8-4.8" }],
    ],
  },
  stethoscope: {
    name: "Stethoscope",
    lucide: "stethoscope",
    nodes: [
      ["path", { d: "M11 2v2" }],
      ["path", { d: "M5 2v2" }],
      [
        "path",
        { d: "M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1" },
      ],
      ["path", { d: "M8 15a6 6 0 0 0 12 0v-3" }],
      ["circle", { cx: "20", cy: "10", r: "2" }],
    ],
  },
  pill: {
    name: "Pill",
    lucide: "pill",
    nodes: [
      [
        "path",
        {
          d: "m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7",
        },
      ],
      ["path", { d: "m8.5 8.5 7 7" }],
    ],
  },
  scissors: {
    name: "Scissors",
    lucide: "scissors",
    nodes: [
      ["circle", { cx: "6", cy: "6", r: "3" }],
      ["path", { d: "M8.12 8.12 12 12" }],
      ["path", { d: "M20 4 8.12 15.88" }],
      ["circle", { cx: "6", cy: "18", r: "3" }],
      ["path", { d: "M14.8 14.8 20 20" }],
    ],
  },
  bike: {
    name: "Bicycle",
    lucide: "bike",
    nodes: [
      [
        "path",
        {
          d: "M12 17.5v-2.672a2 2 0 0 0-.586-1.414l-2.006-2.006a.5.5 0 0 1 .053-.754l3.116-2.337a.5.5 0 0 1 .716.123l1.113 1.67a2 2 0 0 0 1.664.89H17",
        },
      ],
      ["circle", { cx: "16", cy: "5", r: "1" }],
      ["circle", { cx: "18.5", cy: "17.5", r: "3.5" }],
      ["circle", { cx: "5.5", cy: "17.5", r: "3.5" }],
    ],
  },
  footprints: {
    name: "Footprints",
    lucide: "footprints",
    nodes: [
      [
        "path",
        {
          d: "M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0",
        },
      ],
      [
        "path",
        {
          d: "M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0",
        },
      ],
      ["path", { d: "M16 17h4" }],
      ["path", { d: "M4 13h4" }],
    ],
  },
  briefcase: {
    name: "Briefcase",
    lucide: "briefcase",
    nodes: [
      ["path", { d: "M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" }],
      ["rect", { width: "20", height: "14", x: "2", y: "6", rx: "2" }],
    ],
  },
  video: {
    name: "Video camera",
    lucide: "video",
    nodes: [
      [
        "path",
        {
          d: "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5",
        },
      ],
      ["rect", { x: "2", y: "6", width: "14", height: "12", rx: "2" }],
    ],
  },
  graduation: {
    name: "Graduation cap",
    lucide: "graduation-cap",
    nodes: [
      [
        "path",
        {
          d: "M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z",
        },
      ],
      ["path", { d: "M22 10v6" }],
      ["path", { d: "M6 12.5V16a6 3 0 0 0 12 0v-3.5" }],
    ],
  },
  book: {
    name: "Open book",
    lucide: "book-open",
    nodes: [
      ["path", { d: "M12 5v16" }],
      [
        "path",
        {
          d: "M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z",
        },
      ],
    ],
  },
  house: {
    name: "House",
    lucide: "house",
    nodes: [
      ["path", { d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" }],
      [
        "path",
        {
          d: "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
        },
      ],
    ],
  },
  wrench: {
    name: "Wrench",
    lucide: "wrench",
    nodes: [
      [
        "path",
        {
          d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z",
        },
      ],
    ],
  },
};

/** True only for one of the forty keys. A type guard, total over any input. */
export function isIconKey(value: unknown): value is IconKey {
  return typeof value === "string" && Object.hasOwn(ICONS, value);
}
