import type { CaptureDetail } from "../../shared/captureSchema";
import {
  detailLabelsFor,
  GENERAL_DETAIL_LABELS,
  KIND_TEMPLATES,
  TEMPLATE_DETAIL_LABELS,
} from "../../shared/kindTemplates";
import { oneLine } from "../domain/notesFormat";
import { LOW_CONFIDENCE } from "./confirmSummary";

// CAL-143 Contract, Block 2 (AC-1, AC-2, AC-5, AC-6; kind-templates.md "On the
// review (confirm) screen"). Pure: the lines the review opens with, the labels
// "Add a detail" offers, and where an added line goes.

export type ReviewDetail = { label: string; value: string; low: boolean };

/** Every label in the one order; for any one booking type, `detailLabelsFor`'s. */
const ALL_LABELS: readonly string[] = [
  ...KIND_TEMPLATES.flatMap((template) => TEMPLATE_DETAIL_LABELS[template]),
  ...GENERAL_DETAIL_LABELS,
];

/** The first line of each label, in the one order; an unknown label has none. */
const inOrder = (lines: readonly ReviewDetail[]): ReviewDetail[] =>
  ALL_LABELS.flatMap((label) => lines.find((l) => l.label === label) ?? []);

/** The lines the review opens with. */
export function reviewDetails(
  details: readonly CaptureDetail[] | undefined,
): ReviewDetail[] {
  const lines = (details ?? []).map(({ label, value, confidence }) => ({
    label,
    value: oneLine(value),
    low: confidence !== undefined && confidence < LOW_CONFIDENCE,
  }));
  return inOrder(lines.filter((line) => line.value !== ""));
}

/** The labels "Add a detail" offers. */
export function detailChoices(
  template: string | null | undefined,
  shown: readonly ReviewDetail[],
): string[] {
  return detailLabelsFor(template).filter(
    (label) => !shown.some((line) => line.label === label),
  );
}

/**
 * `shown` with `label` added in its place. One capture gave comes back as
 * captured. A label already shown changes nothing: its own line is the first.
 */
export function addDetail(
  shown: readonly ReviewDetail[],
  label: string,
  captured: readonly ReviewDetail[],
): ReviewDetail[] {
  const added = captured.find((line) => line.label === label);
  return inOrder([...shown, added ?? { label, value: "", low: false }]);
}
