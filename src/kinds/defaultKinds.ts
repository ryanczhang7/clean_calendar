import type { NewKind } from "../data/rows";

// The eleven default kinds (CAL-006, AC-1), exactly as
// docs/wiki/design/kinds-palette.md lists them: its order, its names, its
// hexes in upper case. Seeded on the owner's first sign-in (seedKinds.ts).
// CAL-137 Block 4: every entry carries a `template` key (kinds-palette.md,
// "v2 (2026-12-03)"; 0007's backfill), so the eleven insert bodies have the
// same columns.
// CAL-145 Block 6: every entry carries an `icon` key, the default
// docs/wiki/design/kind-icons.md tables for its name (0008's backfill).

function kind(
  sortOrder: number,
  name: string,
  colorLight: string,
  colorDark: string,
  icon: string,
  template: string | null = null,
): NewKind {
  return {
    name,
    colorLight,
    colorDark,
    sortOrder,
    isDefault: true,
    template,
    icon,
  };
}

export const DEFAULT_KINDS: readonly NewKind[] = Object.freeze([
  kind(1, "Movies", "#7E3FB8", "#CFA8F0", "clapperboard", "movie"),
  kind(2, "Entertainment", "#BD8200", "#F5CC6A", "ticket"),
  kind(3, "Flights", "#0B6E80", "#7AD4E4", "plane", "flight"),
  kind(4, "Hotel stays", "#5147C9", "#B3AEF7", "bed", "hotel"),
  kind(5, "Other travel", "#0D7265", "#74D3C2", "train"),
  kind(6, "Restaurant reservations", "#BF4A17", "#F5A47C", "utensils"),
  kind(7, "Birthdays", "#C2185B", "#F39BBE", "cake"),
  kind(8, "Gym", "#2E7D32", "#9BD69B", "dumbbell"),
  kind(9, "Work / meetings", "#2A5BD7", "#A3C0FA", "briefcase"),
  kind(10, "Appointments", "#7D5234", "#D8B297", "stethoscope"),
  kind(11, "Social / personal", "#5E7114", "#C9D66B", "users"),
]);
