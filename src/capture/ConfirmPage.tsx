import {
  type FormEvent,
  type JSX,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { format } from "date-fns";
import { Link, useLocation, useNavigate } from "react-router";
import type { CaptureResponse, Proposal } from "../../shared/captureSchema";
import { wallToInstant } from "../../shared/zone";
import { useBreakpoint } from "../calendar/media";
import { periodOf, periodPath, readView } from "../calendar/period";
import {
  type KeepOutcome,
  type KeepScreenshot,
  keepScreenshot,
} from "../data/captureImages";
import { type CaptureJobsRepo, captureJobs } from "../data/captureJobs";
import type { Kind } from "../data/rows";
import {
  type EventFormValue,
  type FormErrors,
  deviceZone,
  hasFromField,
  newEventValue,
  shownAt,
  toInstants,
  toNewEvent,
  validate,
} from "../domain/eventForm";
import { dayKey } from "../domain/monthGrid";
import { notesWithDetails } from "../domain/notesFormat";
import { EventForm } from "../events/EventForm";
import { SAVE_FAILED } from "../events/EventSheet";
import { type EventActions, eventActions } from "../sync/eventActions";
import { type KindsStore, useKinds } from "../sync/kindsStore";
import { placed } from "../sync/useOccurrences";
import { useMaybeToast } from "../ui/Toast";
import { type CaptureHandoff, captureProposals } from "./captureClient";
import {
  blankMissing,
  type FieldStates,
  type FormField,
  fieldStates,
  firstFocus,
  saveBlockers,
  saveDescription,
  summaryText,
} from "./confirmSummary";
import { DetailLines } from "./DetailLines";
import { type ReviewZones, reviewZones, zoneCheckName } from "./proposalZones";
import { reviewDetails } from "./reviewDetails";
import { normalKindName, savedFields, savedRecord } from "./savedRecord";
import styles from "./ConfirmPage.module.css";

// CAL-020 Contract, Block 4 (components.md "Confirm screen"; voice.md
// "Confirm screen"). The proposal arrives in router state from /capture and
// fills CAL-012's EventForm; nothing is saved until "Save event", and the
// original input is shown on request but never stored (AC-6, AC-7).

const HOUR_MS = 60 * 60 * 1000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const localMidnight = (m: RegExpExecArray) =>
  new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

/** A proposal's instant; a date-only string is LOCAL midnight of that date (RED amendment). */
function parseInstant(text: string | null): Date | null {
  if (text === null) return null;
  const dateOnly = DATE_ONLY.exec(text);
  const d = dateOnly === null ? new Date(text) : localMidnight(dateOnly);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** One side of a timed event: its instant, and the date and time shown for it. */
type Side = { at: Date; shown: [string, string] };

const sideAt = (at: Date, zone: string | null): Side => ({
  at,
  shown: shownAt(at, zone),
});

/**
 * A date, then the end of the text or a clock time. What follows is not read,
 * but no match when it is AM or PM (after any seconds): `HH:mm` is then not the
 * whole clock time, and `new Date` reads the text instead.
 */
const WRITTEN =
  /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ](\d{2}):(\d{2})(?!(?::\d{2}(?:\.\d+)?)?\s*[ap]m))/i;

/**
 * A side's text (CAL-158 Block 2); null when it is missing or not a time. With
 * a zone the reply gave, the clock time is the one the text writes, in that
 * zone, and an offset after it is ignored (PO decision 2). It never passes
 * through a Date on the device's clock, which has hours of its own missing.
 * With `captured` null the side is the device's: an offset counts.
 */
function readSide(text: string | null, captured: string | null): Side | null {
  const read = parseInstant(text);
  if (text === null || read === null) return null;
  if (captured === null) return sideAt(read, null);
  const written =
    WRITTEN.exec(text) ?? WRITTEN.exec(shownAt(read, null).join("T"));
  if (written === null) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = written
    .slice(1)
    .map((part) => Number(part ?? 0));
  const wall = { year, month, day, hour, minute, second: 0, ms: 0 };
  // As UTC only to roll 30 February and 24:00 over; no zone is meant.
  const clock = wallToInstant(wall, "UTC");
  return { at: wallToInstant(wall, captured), shown: shownAt(clock, "UTC") };
}

/** `now` rounded up to the next whole hour. */
function nextWholeHour(now: Date): Date {
  const d = new Date(now);
  d.setMinutes(0, 0, 0);
  if (d.getTime() < now.getTime()) d.setHours(d.getHours() + 1);
  return d;
}

/** voice.md, Toasts, "Capture saved, screenshot not kept" (CAL-151 AC-4). */
const notKeptText = (title: string) =>
  `Added ${title}. Couldn't keep the screenshot.`;

const NOT_KEPT: KeepOutcome = { status: "not_kept", step: "upload" };

/** The keep, started; a keep that rejects settles as not kept. */
function startKeep(
  keep: KeepScreenshot,
  ...args: Parameters<KeepScreenshot>
): Promise<KeepOutcome> {
  return keep(...args).catch(() => NOT_KEPT);
}

/** The live kind whose name matches, after trim and lower-case; else null. */
function kindFor(name: string | null, kinds: Kind[]): Kind | null {
  if (name === null) return null;
  const wanted = normalKindName(name);
  return (
    kinds.find(
      (k) => k.deletedAt === null && normalKindName(k.name) === wanted,
    ) ?? null
  );
}

/**
 * Pure: the form's initial value from a proposal. Exported for its tests.
 * An all-day proposal's end date is its `endsAt` read as the last day
 * included (CAL-049 Block 4); a missing, unparseable or earlier end leaves
 * it the start's day. A timed proposal's sides are each on the clock of its
 * zone in `review` (CAL-158 Block 2); absent, both are the device's.
 */
export function proposalToFormValue(
  proposal: Proposal,
  kinds: Kind[],
  now: Date,
  review: ReviewZones = reviewZones({
    zones: undefined,
    allDay: proposal.allDay,
    flight: false,
    device: deviceZone(),
  }),
): EventFormValue {
  const kindId = kindFor(proposal.kindName, kinds)?.id ?? null;
  const { startTz, endTz } = review;
  const rest = {
    title: proposal.title ?? "",
    location: proposal.location ?? "",
    startTz,
    endTz,
  };
  if (proposal.allDay) {
    const day = parseInstant(proposal.startsAt) ?? nextWholeHour(now);
    const value = newEventValue(day, day, true, kindId);
    const proposedEnd = parseInstant(proposal.endsAt);
    if (proposedEnd !== null) {
      const lastDay = format(proposedEnd, "yyyy-MM-dd");
      if (lastDay > value.startDate) value.endDate = lastDay;
    }
    return { ...value, ...rest };
  }
  const start =
    readSide(proposal.startsAt, review.startFromReply ? startTz : null) ??
    sideAt(nextWholeHour(now), startTz);
  const proposedEnd = readSide(
    proposal.endsAt,
    review.endFromReply ? endTz : null,
  );
  // Compared as instants: a flight west can land on an earlier clock time.
  const end =
    proposedEnd !== null && proposedEnd.at.getTime() > start.at.getTime()
      ? proposedEnd
      : sideAt(new Date(start.at.getTime() + HOUR_MS), endTz);
  const [startDate, startTime] = start.shown;
  const [endDate, endTime] = end.shown;
  return {
    ...newEventValue(start.at, end.at, false, kindId),
    ...rest,
    startDate,
    startTime,
    endDate,
    endTime,
  };
}

/**
 * An empty end, filled at Save (CAL-021 PO decision 3): timed → start + 1 h,
 * on the end zone's clock (CAL-158 Block 3);
 * all day → the start's day. A partly filled end is the owner's, left to
 * `validate`.
 */
function withEnd(value: EventFormValue): EventFormValue {
  if (value.allDay)
    return value.endDate === ""
      ? { ...value, endDate: value.startDate }
      : value;
  if (value.endDate !== "" || value.endTime !== "") return value;
  const end = new Date(toInstants(value).startsAt.getTime() + HOUR_MS);
  const [endDate, endTime] = shownAt(end, value.endTz ?? null);
  return { ...value, endDate, endTime };
}

type FilledEnd = Pick<EventFormValue, "endDate" | "endTime">;

/**
 * The value as the owner left it (CAL-153 Block 6): an end that is still
 * exactly the one Save filled in is blank again, for the record only.
 */
function withoutFilledEnd(
  value: EventFormValue,
  fill: FilledEnd | null,
): EventFormValue {
  const untouched =
    value.endDate === fill?.endDate && value.endTime === fill.endTime;
  return untouched ? { ...value, endDate: "", endTime: "" } : value;
}

/** What the review opens with: all of it follows from the proposal's kind. */
type Opening = {
  /** The PROPOSAL's kind is a flight kind; the picker's does not matter. */
  flight: boolean;
  review: ReviewZones;
  /** The form as first shown: what the owner changed is judged against it. */
  shown: EventFormValue;
};

function openingOf(
  response: CaptureResponse,
  states: FieldStates,
  kinds: Kind[],
  now: Date,
): Opening {
  const { proposal, zones } = response;
  const kind =
    states.kind === "missing" ? null : kindFor(proposal.kindName, kinds);
  const flight = hasFromField(kind ?? undefined);
  const review = reviewZones({
    zones,
    allDay: proposal.allDay,
    flight,
    device: deviceZone(),
  });
  const shown = blankMissing(
    proposalToFormValue(proposal, kinds, now, review),
    states,
  );
  return { flight, review, shown };
}

type Form = Opening & {
  value: EventFormValue;
  /** The end Save last filled in. It stays in the form when that Save does not
   *  go through, so the next press must still know it is not the owner's. */
  filledEnd: FilledEnd | null;
};

/** The parts of the value that depend on the zones. */
const whenOf = (v: EventFormValue) => ({
  allDay: v.allDay,
  startDate: v.startDate,
  startTime: v.startTime,
  startTz: v.startTz,
  endDate: v.endDate,
  endTime: v.endTime,
  endTz: v.endTz,
});

function sameWhen(a: EventFormValue, b: EventFormValue): boolean {
  const left = whenOf(a);
  const right = whenOf(b);
  return (Object.keys(left) as (keyof typeof left)[]).every(
    (key) => left[key] === right[key],
  );
}

/**
 * The form once the kinds are known (CAL-158 Block 3); `opening` is what the
 * review would have opened with, had they been there. A chosen kind is kept.
 * For a flight the marks are the opening's; so are the times and zones, and
 * the `shown` they are judged against, unless the owner has changed one of
 * them. An end only Save filled in is not a change of the owner's.
 */
function withKinds(form: Form, opening: Opening): Form {
  const value = {
    ...form.value,
    kindId: form.value.kindId ?? opening.shown.kindId,
  };
  if (!opening.flight) return { ...form, value };
  if (!sameWhen(withoutFilledEnd(value, form.filledEnd), form.shown))
    return { ...form, value, flight: true, review: opening.review };
  return {
    ...opening,
    value: { ...value, ...whenOf(opening.shown) },
    filledEnd: null,
  };
}

/** The element focus lands on for a field (CAL-021 Block 4, AC-3). */
function focusTarget(
  form: HTMLFormElement | null,
  field: FormField,
  titleId: string,
): HTMLElement | null {
  switch (field) {
    case "title":
      return document.getElementById(titleId);
    case "kind":
      return (
        form?.querySelector<HTMLElement>('button[aria-haspopup="listbox"]') ??
        null
      );
    case "start":
      return (
        form?.querySelector<HTMLElement>('input[aria-label="Start date"]') ??
        null
      );
    case "end":
      return (
        form?.querySelector<HTMLElement>('input[aria-label="End date"]') ?? null
      );
    case "location": {
      const label = [...(form?.querySelectorAll("label") ?? [])].find(
        (l) => l.textContent?.trim() === "Location",
      );
      return label === undefined
        ? null
        : document.getElementById(label.htmlFor);
    }
  }
}

type Props = {
  actions?: EventActions;
  jobs?: Pick<CaptureJobsRepo, "setStatus" | "confirm">;
  kinds?: KindsStore;
  keep?: KeepScreenshot;
};

function isHandoff(state: unknown): state is CaptureHandoff {
  return (
    typeof state === "object" &&
    state !== null &&
    "response" in state &&
    "source" in state
  );
}

export function ConfirmPage(props: Props = {}): JSX.Element {
  const { state } = useLocation();
  if (!isHandoff(state)) return <NothingToConfirm />;
  return <ConfirmForm {...props} handoff={state} />;
}

/** A reload or a typed URL: nothing is stored, so there is nothing to show (PO decision 3). */
function NothingToConfirm(): JSX.Element {
  return (
    <div className={styles.page}>
      <h1 tabIndex={-1} className={styles.title}>
        Check the details
      </h1>
      <p role="status" className={styles.empty}>
        Nothing to confirm. Start from <Link to="/capture">Capture</Link>.
      </p>
    </div>
  );
}

function ConfirmForm(props: Props & { handoff: CaptureHandoff }): JSX.Element {
  const {
    handoff,
    actions = eventActions,
    jobs = captureJobs,
    keep = keepScreenshot,
  } = props;
  const { proposal, jobId } = handoff.response;
  const { source } = handoff;
  const navigate = useNavigate();
  const toast = useMaybeToast();
  const phone = useBreakpoint() === "phone";
  const kinds = useKinds(props.kinds);
  const ids = useId();
  const titleId = `${ids}-title`;
  const sourceId = `${ids}-source`;
  const saveDescriptionId = `${ids}-save-description`;
  const root = useRef<HTMLFormElement>(null);
  // The proposal's states, once: the marking and the summary describe what
  // the model did, and do not change as the owner edits (PO decision 4).
  const [states] = useState<FieldStates>(() => fieldStates(handoff.response));
  const [now] = useState(() => new Date());
  const [form, setForm] = useState<Form>(() => {
    const opening = openingOf(handoff.response, states, kinds.kinds, now);
    return { ...opening, value: opening.shown, filledEnd: null };
  });
  const { value, shown, review, flight } = form;
  const setValue = (next: EventFormValue) =>
    setForm((f) => ({ ...f, value: next }));
  // CAL-143 Block 6: the lines are not part of `form`, so neither the late
  // kinds nor the form's own Notes ever touch them.
  const [captured] = useState(() => reviewDetails(handoff.response.details));
  const [details, setDetails] = useState(captured);
  const summary = summaryText(
    states,
    proposal.allDay,
    zoneCheckName(review, flight),
    { count: captured.length, low: captured.some((d) => d.low) },
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const busyRef = useRef(false);
  // The kinds usually arrive after the first render: the proposal's kind is
  // looked up once, when they are first ready (`withKinds`). A missing kind is
  // never looked up: it stays empty (CAL-021 AC-2).
  const kindApplied = useRef(
    kinds.status === "ready" || states.kind === "missing",
  );

  useEffect(() => {
    if (kindApplied.current || kinds.status !== "ready") return;
    kindApplied.current = true;
    const opening = openingOf(handoff.response, states, kinds.kinds, now);
    setForm((f) => withKinds(f, opening));
  }, [kinds, handoff.response, states, now]);

  // Focus on open (AC-3), once. Deferred past RouteFocus, whose effect runs
  // later in this same commit and focuses the <h1>; the kind trigger exists
  // before the kinds load, so nothing here waits for them.
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current) return;
    focused.current = true;
    const target = focusTarget(root.current, firstFocus(states), titleId);
    queueMicrotask(() => {
      if (target?.isConnected) target.focus();
    });
  }, [states, titleId]);

  const blockers = saveBlockers(value);
  const blockedBy = saveDescription(blockers, value.allDay);
  const saveBlocked = blockers.length > 0 || busy;

  const begin = (): boolean => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  };
  const end = () => {
    busyRef.current = false;
    setBusy(false);
  };

  const focusField = (found: FormErrors) => {
    // Title, else End date, else Repeat until (CAL-024 Block 7).
    const target =
      found.title !== undefined
        ? document.getElementById(titleId)
        : root.current?.querySelector<HTMLElement>(
            found.end !== undefined
              ? 'input[aria-label="End date"]'
              : 'input[aria-label="Repeat until"]',
          );
    target?.focus();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveBlocked || busyRef.current) return;
    const filled = withEnd(value);
    const filledEnd: FilledEnd | null =
      filled === value
        ? form.filledEnd
        : { endDate: filled.endDate, endTime: filled.endTime };
    if (filled !== value) setForm((f) => ({ ...f, value: filled, filledEnd }));
    const found = validate(filled);
    setErrors(found);
    setFailed(false);
    if (Object.keys(found).length > 0) {
      focusField(found);
      return;
    }
    const kindId = filled.kindId;
    if (kindId === null) {
      // A kind is required, as in the sheet.
      root.current
        ?.querySelector<HTMLElement>('button[aria-haspopup="listbox"]')
        ?.focus();
      return;
    }
    if (!begin()) return;
    // The details reach the stored notes only, never the form's: a Save that
    // fails and is pressed again writes them once.
    const saved = {
      ...filled,
      notes: notesWithDetails(filled.notes, details),
    };
    const result = await actions.createEvent({
      ...toNewEvent(saved, kindId),
      origin: "capture",
      captureJobId: jobId,
    });
    if (result.status !== "ok") {
      end();
      setFailed(true);
      return;
    }
    // CAL-151 Block 5: the screenshot is kept beside the save, never
    // awaited by it; the keep outlives this screen.
    const kept =
      source.kind === "image"
        ? startKeep(keep, jobId, { dataUrl: source.dataUrl, mime: source.mime })
        : null;
    // The review is of the first proposal; the others were not saved here.
    const fields = savedFields({
      proposal,
      shown,
      saved: withoutFilledEnd(filled, filledEnd),
      // `byId`, so a kind deleted while the review was open keeps its name.
      kindName: kinds.byId(kindId)?.name ?? "",
    });
    const count = captureProposals(handoff.response).length;
    const record = savedRecord(count, new Map([[0, fields]]));
    // The event is the record that matters; a failed job update is ignored
    // (PO decision 5, CAL-153 AC-6).
    await jobs.confirm(jobId, record);
    const row = result.row;
    const state = { focusEventId: row.id };
    // CAL-121 Block 8: the stored row placed on this device's days first.
    const day = placed(row).startsAt;
    navigate(periodPath(periodOf(readView(), day, phone)), { state });
    const view = {
      label: "View",
      onClick: () => navigate(`/day/${dayKey(day)}`, { state }),
    };
    toast?.showToast({ text: `Added ${row.title}`, action: view });
    // Only after "Added": the region shows one toast, and a newer replaces
    // an older, so the notice carries the saved fact and its View too.
    void kept?.then((outcome) => {
      if (outcome.status === "not_kept")
        toast?.showToast({ text: notKeptText(row.title), action: view });
    });
  };

  const discard = async () => {
    if (!begin()) return;
    await jobs.setStatus(jobId, "discarded");
    navigate("/capture", { replace: true });
  };

  return (
    <div className={styles.page}>
      <h1 tabIndex={-1} className={styles.title}>
        Check the details
      </h1>
      <p role="status" className={styles.summary}>
        {summary}
      </p>
      <form
        ref={root}
        noValidate
        className={styles.form}
        onSubmit={(e) => void submit(e)}
      >
        {failed ? (
          <p role="alert" className={styles.alert}>
            {SAVE_FAILED}
          </p>
        ) : null}
        <EventForm
          value={value}
          onChange={setValue}
          errors={errors}
          kinds={kinds.kinds}
          kindRemoved={false}
          titleId={titleId}
          fieldStates={states}
          zoneReview={review}
          beforeNotes={
            <DetailLines
              details={details}
              captured={captured}
              template={
                kinds.kinds.find((k) => k.id === value.kindId)?.template
              }
              onChange={setDetails}
            />
          }
        />

        <div className={styles.source}>
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={showSource}
            aria-controls={sourceId}
            onClick={() => setShowSource((shown) => !shown)}
          >
            {showSource ? "Hide what was captured" : "Show what was captured"}
          </button>
          <div id={sourceId} hidden={!showSource} className={styles.original}>
            {source.kind === "text" ? (
              <pre className={styles.text}>{source.text}</pre>
            ) : (
              <img
                alt="The screenshot you captured"
                src={source.dataUrl}
                className={styles.image}
              />
            )}
          </div>
        </div>

        <div className={styles.footer}>
          <button
            type="button"
            className={styles.ghost}
            onClick={() => void discard()}
          >
            Discard
          </button>
          <button
            type="submit"
            className={styles.primary}
            aria-disabled={saveBlocked}
            aria-describedby={
              blockedBy === null ? undefined : saveDescriptionId
            }
          >
            Save event
          </button>
          {blockedBy === null ? null : (
            <p id={saveDescriptionId} className={styles.visuallyHidden}>
              {blockedBy}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
