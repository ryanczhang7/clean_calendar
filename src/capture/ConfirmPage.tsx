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
import type { Proposal } from "../../shared/captureSchema";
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
  newEventValue,
  toInstants,
  toNewEvent,
  validate,
} from "../domain/eventForm";
import { dayKey } from "../domain/monthGrid";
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
function kindIdFor(name: string | null, kinds: Kind[]): string | null {
  if (name === null) return null;
  const wanted = normalKindName(name);
  const match = kinds.find(
    (k) => k.deletedAt === null && normalKindName(k.name) === wanted,
  );
  return match?.id ?? null;
}

/**
 * Pure: the form's initial value from a proposal. Exported for its tests.
 * An all-day proposal's end date is its `endsAt` read as the last day
 * included (CAL-049 Block 4); a missing, unparseable or earlier end leaves
 * it the start's day.
 */
export function proposalToFormValue(
  proposal: Proposal,
  kinds: Kind[],
  now: Date,
): EventFormValue {
  const kindId = kindIdFor(proposal.kindName, kinds);
  const start = parseInstant(proposal.startsAt) ?? nextWholeHour(now);
  const proposedEnd = parseInstant(proposal.endsAt);
  const end =
    proposedEnd !== null && proposedEnd.getTime() > start.getTime()
      ? proposedEnd
      : new Date(start.getTime() + HOUR_MS);
  const value = newEventValue(start, end, proposal.allDay, kindId);
  if (proposal.allDay && proposedEnd !== null) {
    const lastDay = format(proposedEnd, "yyyy-MM-dd");
    if (lastDay > value.startDate) value.endDate = lastDay;
  }
  return {
    ...value,
    title: proposal.title ?? "",
    location: proposal.location ?? "",
  };
}

/**
 * An empty end, filled at Save (CAL-021 PO decision 3): timed → start + 1 h;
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
  return {
    ...value,
    endDate: format(end, "yyyy-MM-dd"),
    endTime: format(end, "HH:mm"),
  };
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
  // The form as first shown: what the owner changed is judged against it.
  const [shown] = useState(() =>
    blankMissing(
      proposalToFormValue(proposal, kinds.kinds, new Date()),
      states,
    ),
  );
  const [value, setValue] = useState(shown);
  const [summary] = useState(() => summaryText(states, value.allDay));
  const [errors, setErrors] = useState<FormErrors>({});
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const busyRef = useRef(false);
  // The end Save last filled in. It stays in the form when that Save does not
  // go through, so the next press must still know it is not the owner's.
  const filledEnd = useRef<FilledEnd | null>(null);
  // The kinds usually arrive after the first render: the proposal's kind is
  // looked up once they are ready, unless one has been chosen by then. A
  // missing kind is never looked up: it stays empty (CAL-021 AC-2).
  const kindApplied = useRef(
    kinds.status === "ready" || states.kind === "missing",
  );

  useEffect(() => {
    if (kindApplied.current || kinds.status !== "ready") return;
    kindApplied.current = true;
    const kindId = kindIdFor(proposal.kindName, kinds.kinds);
    setValue((v) => (v.kindId === null ? { ...v, kindId } : v));
  }, [kinds, proposal.kindName]);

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
    if (filled !== value) {
      setValue(filled);
      filledEnd.current = { endDate: filled.endDate, endTime: filled.endTime };
    }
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
    const result = await actions.createEvent({
      ...toNewEvent(filled, kindId),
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
      saved: withoutFilledEnd(filled, filledEnd.current),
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
    const shownAt = placed(row).startsAt;
    navigate(periodPath(periodOf(readView(), shownAt, phone)), { state });
    const view = {
      label: "View",
      onClick: () => navigate(`/day/${dayKey(shownAt)}`, { state }),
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
