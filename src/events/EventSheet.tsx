import { format } from "date-fns";
import {
  type FormEvent,
  type JSX,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  type CaptureImagesRepo,
  captureImages,
  type RemoveScreenshot,
  removeScreenshot as appRemoveScreenshot,
} from "../data/captureImages";
import type { Event, EventPatch } from "../data/rows";
import {
  defaultKindId,
  type EventFormValue,
  type FormErrors,
  newEventValue,
  patchOf,
  readLastKind,
  storeLastKind,
  toNewEvent,
  validate,
  valueFromEvent,
} from "../domain/eventForm";
import { seriesSpan } from "../domain/moveEvent";
import { choiceFor, minutesFor, type ReminderChoice } from "../domain/reminder";
import { useOnline } from "../lib/useOnline";
import { type EventActions, eventActions } from "../sync/eventActions";
import { type EventsStore, eventsStore } from "../sync/eventsStore";
import type { KindsSnapshot } from "../sync/kindsStore";
import {
  type OverrideActions,
  type OverrideFields,
  overrideActions,
} from "../sync/overrideActions";
import { type ReminderActions, reminderActions } from "../sync/reminderActions";
import {
  type RemindersStore,
  remindersStore,
  useReminder,
} from "../sync/remindersStore";
import { type FailedOp, type SheetSync, sheetSync } from "../sync/sheetSync";
import { Dialog } from "../ui/Dialog";
import { useMaybeToast } from "../ui/Toast";
import {
  type CaptureSource,
  type CaptureSources,
  captureSources as appCaptureSources,
} from "./captureSource";
import { type EditScope, EditScopeDialog } from "./EditScopeDialog";
import { EventForm } from "./EventForm";
import styles from "./EventSheet.module.css";
import { ScreenshotViewer } from "./ScreenshotViewer";

// CAL-012 Contract, Block 5 (components.md "Event sheet"; voice.md;
// accessibility.md). Not a native <dialog>: the docked desktop panel must not
// trap focus, so it is a div with role="dialog" and Escape handled here. The
// nested "Discard changes?" IS the Dialog primitive, which does trap; it is
// rendered as a sibling of the sheet, outside it, so a key pressed in it never
// reaches the sheet's own Escape handler.
//
// CAL-025 Contract, Block 4: saving an edit to an OCCURRENCE asks which
// events first, through the edit-scope dialog - rendered as a sibling too.
// "This event only" writes an override of the changed fields; "All events in
// the series" updates the series row, its times moved by the occurrence's
// wall-clock delta (seriesSpan). A repeat-rule change is always the series'
// (PO decision 4).
//
// CAL-152 Contract, Block 5: an image capture's header offers "View
// screenshot", which opens the ScreenshotViewer - a sibling too, so a key
// pressed in it never reaches the sheet's Escape handler.

export type SheetRequest =
  | {
      mode: "create";
      start: Date;
      end: Date;
      allDay: boolean;
      opener: HTMLElement | null;
    }
  | {
      mode: "edit";
      event: Event;
      opener: HTMLElement | null;
      /** The series row when `event` is an occurrence; absent otherwise (Block 6 fills it). */
      series?: Event;
    };

/** The patch's override fields: everything but `recurrence`, verbatim. */
function overrideFieldsOf(patch: EventPatch): OverrideFields {
  const fields: OverrideFields = {};
  if ("title" in patch) fields.title = patch.title;
  if ("kindId" in patch) fields.kindId = patch.kindId;
  if ("startsAt" in patch) fields.startsAt = patch.startsAt;
  if ("endsAt" in patch) fields.endsAt = patch.endsAt;
  if ("allDay" in patch) fields.allDay = patch.allDay;
  if ("location" in patch) fields.location = patch.location;
  if ("notes" in patch) fields.notes = patch.notes;
  if ("details" in patch) fields.details = patch.details; // CAL-139 AC-6
  return fields;
}

/** The patch for the series row: verbatim, but a time moves by the occurrence's delta. */
function seriesPatchOf(
  series: Event,
  occurrence: Event,
  patch: EventPatch,
): EventPatch {
  if (!("startsAt" in patch) && !("endsAt" in patch)) return patch;
  const span = seriesSpan(series, occurrence, {
    startsAt: patch.startsAt ?? occurrence.startsAt,
    endsAt: patch.endsAt ?? occurrence.endsAt,
  });
  const out: EventPatch = { ...patch };
  if ("startsAt" in patch) out.startsAt = span.startsAt;
  if ("endsAt" in patch) out.endsAt = span.endsAt;
  return out;
}

export const SAVE_FAILED = "Couldn't save. Try again.";

const OK = (): Promise<{ status: string }> => Promise.resolve({ status: "ok" });

/** One sheet per request: a new request remounts it with a fresh value. */
function keyOf(request: SheetRequest): string {
  return request.mode === "create"
    ? `create:${request.start.getTime()}:${request.end.getTime()}:${request.allDay}`
    : `edit:${request.event.id}:${request.event.updatedAt}`;
}

export function EventSheet(props: {
  /** null → renders nothing. */
  request: SheetRequest | null;
  kinds: KindsSnapshot;
  actions?: EventActions;
  onClose: () => void;
  /** CAL-013 Block 7: edit mode's Delete button; absent → no button. */
  onDelete?: (event: Event) => void;
  /** CAL-025 Block 4: an occurrence's "This event only"; default the app's. */
  overrides?: OverrideActions;
  /** CAL-045 Block 2: a failed op's strip, Retry and Discard; default the app's. */
  sync?: SheetSync;
  /** CAL-057 Block 4: the Reminder field's writes; default the app's. */
  reminderActions?: ReminderActions;
  /** CAL-057 Block 4: what the Reminder field shows; default the app's. */
  remindersStore?: RemindersStore;
  /** CAL-152 Block 3: what the capture line shows. */
  captureSources?: CaptureSources;
  /** CAL-152 Block 6: the viewer's image. */
  images?: Pick<CaptureImagesRepo, "download">;
  /** CAL-152 Block 2: the viewer's Remove. */
  removeScreenshot?: RemoveScreenshot;
  /** CAL-152 decision 8: the other events of the capture are counted from its snapshot. */
  events?: Pick<EventsStore, "getSnapshot">;
}): JSX.Element | null {
  const {
    request,
    kinds,
    actions = eventActions,
    overrides = overrideActions,
    sync = sheetSync,
    reminderActions: reminders = reminderActions,
    remindersStore: reminderStore = remindersStore,
    captureSources = appCaptureSources,
    images = captureImages,
    removeScreenshot = appRemoveScreenshot,
    events = eventsStore,
    onClose,
    onDelete,
  } = props;
  // CAL-045 Block 2, PO decision 5: a Discard that leaves a row reopens the
  // sheet on it. The replacement belongs to the request it was made for, and
  // the generation remounts OpenSheet even when the row's stamp is unchanged.
  const [replaced, setReplaced] = useState<{
    for: SheetRequest;
    event: Event;
    generation: number;
  } | null>(null);
  if (request === null) return null;
  const current =
    replaced !== null && replaced.for === request && request.mode === "edit"
      ? { ...request, event: replaced.event }
      : request;
  const generation = replaced?.for === request ? replaced.generation : 0;
  return (
    <OpenSheet
      key={`${keyOf(current)}:${generation}`}
      request={current}
      kinds={kinds}
      actions={actions}
      overrides={overrides}
      sync={sync}
      reminders={reminders}
      reminderStore={reminderStore}
      shot={{ sources: captureSources, images, removeScreenshot, events }}
      onClose={onClose}
      onDelete={onDelete}
      onDiscarded={(fresh) =>
        setReplaced({ for: request, event: fresh, generation: generation + 1 })
      }
    />
  );
}

function initialOf(
  request: SheetRequest,
  kinds: KindsSnapshot,
): { value: EventFormValue; removed: boolean } {
  if (request.mode === "create") {
    const kindId = defaultKindId(kinds.kinds, readLastKind());
    return {
      value: newEventValue(request.start, request.end, request.allDay, kindId),
      removed: false,
    };
  }
  const kind = kinds.byId(request.event.kindId);
  const removed = kind === undefined || kind.deletedAt !== null;
  const value = valueFromEvent(request.event);
  // A removed kind is shown as "Kind removed" and kept unless a live one is
  // picked: a null kindId never reaches the patch (AC-7).
  return { value: removed ? { ...value, kindId: null } : value, removed };
}

/** CAL-152 Block 5: what the screenshot part of the header needs. */
type ShotDeps = {
  sources: CaptureSources;
  images: Pick<CaptureImagesRepo, "download">;
  removeScreenshot: RemoveScreenshot;
  events: Pick<EventsStore, "getSnapshot">;
};

const sameValue = (a: EventFormValue, b: EventFormValue) =>
  (Object.keys(a) as Array<keyof EventFormValue>).every((k) => a[k] === b[k]);

function OpenSheet(props: {
  request: SheetRequest;
  kinds: KindsSnapshot;
  actions: EventActions;
  overrides: OverrideActions;
  sync: SheetSync;
  reminders: ReminderActions;
  reminderStore: RemindersStore;
  shot: ShotDeps;
  onClose: () => void;
  onDelete: ((event: Event) => void) | undefined;
  /** CAL-045 Block 2: Discard left this row; the outer sheet reopens on it. */
  onDiscarded: (fresh: Event) => void;
}): JSX.Element {
  const {
    kinds,
    actions,
    overrides,
    sync,
    reminders,
    reminderStore,
    shot,
    onClose,
    onDelete,
    onDiscarded,
  } = props;
  // The request this sheet was opened for; a different one remounts it.
  const [request] = useState(props.request);
  const ids = useId();
  const headingId = `${ids}-heading`;
  const titleId = `${ids}-title`;
  const [initial] = useState(() => initialOf(request, kinds));
  const [value, setValue] = useState(initial.value);
  const [errors, setErrors] = useState<FormErrors>({});
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // CAL-025 Block 4: an occurrence's patch, waiting for the edit-scope answer.
  const [scoping, setScoping] = useState<EventPatch | null>(null);
  const saving = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  // CAL-152 Block 5: the capture job behind a captured event, what this
  // device remembers about it, then what the server says.
  const jobId =
    request.mode === "edit" && request.event.origin === "capture"
      ? request.event.captureJobId
      : null;
  const online = useOnline();
  const toast = useMaybeToast();
  const [source, setSource] = useState<CaptureSource | null>(() =>
    jobId === null ? null : shot.sources.remembered(jobId),
  );
  // The viewer, with the count of other events taken when it opened.
  const [viewer, setViewer] = useState<{ others: number } | null>(null);
  const viewButton = useRef<HTMLButtonElement>(null);
  // Where focus goes once the viewer has gone: back to "View screenshot"
  // after Escape or Close, to the sheet's Close after a Remove.
  const afterViewer = useRef<"view" | "close" | null>(null);

  useEffect(() => {
    if (jobId === null || !online) return;
    let live = true;
    void shot.sources.lookup(jobId).then((answer) => {
      if (live) setSource(answer);
    });
    return () => {
      live = false;
    };
  }, [shot.sources, jobId, online]);

  useEffect(() => {
    if (viewer !== null) return;
    const target = afterViewer.current;
    afterViewer.current = null;
    if (target === "view") viewButton.current?.focus();
    else if (target === "close") closeButton.current?.focus();
  }, [viewer]);

  // CAL-045 Block 2: the event's failed outbox op, once asked for.
  const [syncFailure, setSyncFailure] = useState<FailedOp | null>(null);
  const syncBusy = useRef(false);

  // CAL-057 Block 4: the event's template - an occurrence carries its series'
  // id, so it shows and writes the series' one. A new event has none.
  const reminderId = request.mode === "edit" ? request.event.id : "";
  const original = useReminder(reminderId, reminderStore);
  const originalMinutes = original?.minutesBefore ?? null;
  // null = untouched: the field follows the store. An untouched field is
  // never written - except a stored "At time" (0 or -540) when All day was
  // switched in this sheet: then it counts as chosen and is rewritten to the
  // other "At time" value. A date whose All day merely differs from the
  // series' template is not a switch. "This event only" never writes an
  // untouched reminder either (see writeReminder): the series keeps its own.
  const [chosen, setChosen] = useState<ReminderChoice | null>(null);
  const shownChoice = chosen ?? choiceFor(originalMinutes);
  const effective =
    chosen ??
    (choiceFor(originalMinutes) === "at" &&
    value.allDay !== initial.value.allDay
      ? "at"
      : null);
  // Block 4, amended a third time: "At time" converts with the SERIES' All
  // day, which a date's own All day does not change. `storedAllDay` is the
  // series' as stored; `sheetAllDay` is what a save writes to it - the sheet's
  // when All day was switched here (or the event is not an occurrence),
  // else the stored one. "This event only" never writes it (writeReminder).
  const occurrence =
    request.mode === "edit" && request.event.occurrenceDate !== undefined;
  const storedAllDay =
    request.mode === "edit"
      ? (request.series?.allDay ?? initial.value.allDay)
      : value.allDay;
  const sheetAllDay =
    occurrence && value.allDay === initial.value.allDay
      ? storedAllDay
      : value.allDay;
  const reminderChanged =
    effective !== null &&
    minutesFor(effective, sheetAllDay) !== originalMinutes;

  const kindRemoved = initial.removed && value.kindId === null;
  const dirty = !sameValue(value, initial.value) || reminderChanged;

  // CAL-045 Block 2, PO decision 3: only an event whose cached copy says its
  // op failed asks for it; a queued op, a synced event or a new one never do.
  const failedEventId =
    request.mode === "edit" && request.event.sync === "failed"
      ? request.event.id
      : null;
  useEffect(() => {
    if (failedEventId === null) return;
    let live = true;
    void sync.failedOp(failedEventId).then((found) => {
      if (live) setSyncFailure(found);
    });
    return () => {
      live = false;
    };
  }, [sync, failedEventId]);

  const retrySync = async (op: FailedOp) => {
    if (failedEventId === null || syncBusy.current) return;
    syncBusy.current = true;
    await sync.retry(op.seq);
    const found = await sync.failedOp(failedEventId);
    syncBusy.current = false;
    setSyncFailure(found);
  };

  const discardSync = async (op: FailedOp) => {
    if (failedEventId === null || syncBusy.current) return;
    syncBusy.current = true;
    const fresh = await sync.discard(op.seq, failedEventId);
    syncBusy.current = false;
    if (fresh === null) onClose();
    else onDiscarded(fresh);
  };

  // Focus on open: Title for a new event, Close for an existing one. On
  // unmount, focus goes back to whatever opened the sheet, if still there.
  useEffect(() => {
    if (request.mode === "create") document.getElementById(titleId)?.focus();
    else closeButton.current?.focus();
    const opener = request.opener;
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [request, titleId]);

  const requestClose = () => {
    if (dirty) setConfirming(true);
    else onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    requestClose();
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
    if (saving.current) return;
    const found = validate(value);
    setErrors(found);
    setFailed(false);
    if (Object.keys(found).length > 0) {
      focusField(found);
      return;
    }
    if (request.mode === "create") {
      const kindId = value.kindId;
      // No live kind to choose: nothing can be saved (unreachable after the
      // walkthrough, which seeds the default kinds).
      if (kindId === null) return;
      await commit(() => actions.createEvent(toNewEvent(value, kindId)));
      return;
    }
    const patch = patchOf(request.event, value);
    const keys = Object.keys(patch);
    if (keys.length === 0) {
      if (!reminderChanged) {
        onClose();
        return;
      }
      // CAL-057 Block 4: the reminder alone changed - no scope is asked.
      saving.current = true;
      const result = await writeReminder(request.event.id, false);
      saving.current = false;
      if (result.status !== "ok") setFailed(true);
      else onClose();
      return;
    }
    if (request.event.occurrenceDate === undefined) {
      await commit(() =>
        actions.updateEvent(request.event.id, patch, request.event.updatedAt),
      );
      return;
    }
    // CAL-025 Block 4, PO decision 4: the repeat rule alone is the series'.
    if (keys.length === 1 && "recurrence" in patch) {
      await commit(() => writeSeries(patch));
      return;
    }
    setScoping(patch);
  };

  /**
   * CAL-057 Block 4: the reminder's write for `eventId`, once the event's own
   * write succeeded. A new event writes any choice but "None"; an existing
   * one writes only a changed field that was touched, or a stored "At time"
   * across an All-day switch. On "This event only" (`thisOnly`) only a
   * touched field is written - to the series. Nothing to write is `ok`.
   */
  const writeReminder = (
    eventId: string,
    thisOnly: boolean,
  ): Promise<{ status: string }> => {
    const choice = request.mode === "create" ? shownChoice : effective;
    if (thisOnly && chosen === null) return OK();
    // "This event only" leaves the series' All day as stored.
    const basis = thisOnly ? storedAllDay : sheetAllDay;
    const minutes = choice === null ? null : minutesFor(choice, basis);
    if (
      request.mode === "edit" &&
      (choice === null || minutes === originalMinutes)
    ) {
      return OK();
    }
    if (minutes !== null) return reminders.setReminder(eventId, minutes);
    return request.mode === "create" ? OK() : reminders.clearReminder(eventId);
  };

  /**
   * One save: the event's write, then the reminder's (AC-2). A refusal of
   * either shows SAVE_FAILED; success remembers the kind and closes.
   */
  const commit = async (
    write: () => Promise<{ status: string; row?: { id: string } }>,
    thisOnly = false,
  ) => {
    saving.current = true;
    let result = await write();
    if (result.status === "ok") {
      const eventId =
        request.mode === "edit" ? request.event.id : result.row?.id;
      if (eventId !== undefined) {
        result = await writeReminder(eventId, thisOnly);
      }
    }
    saving.current = false;
    if (result.status !== "ok") {
      setFailed(true);
      return;
    }
    if (value.kindId !== null) storeLastKind(value.kindId);
    onClose();
  };

  // CAL-025 Block 4: an occurrence's writes go to its series row, with the
  // SERIES row's token. An occurrence opened without its series row cannot
  // reach the series: that write is refused as a failed save.
  const writeSeries = (patch: EventPatch): Promise<{ status: string }> => {
    if (request.mode !== "edit" || request.series === undefined) {
      return Promise.resolve({ status: "missing" });
    }
    const { series, event } = request;
    return actions.updateEvent(
      event.id,
      seriesPatchOf(series, event, patch),
      series.updatedAt,
    );
  };

  const confirmScope = async (scope: EditScope) => {
    const patch = scoping;
    setScoping(null);
    if (patch === null || request.mode !== "edit") return;
    const { event } = request;
    const date = event.occurrenceDate;
    if (scope === "series" || date === undefined) {
      await commit(() => writeSeries(patch));
      return;
    }
    await commit(async () => {
      const result = await overrides.setOverride(
        event.id,
        date,
        overrideFieldsOf(patch),
      );
      // PO decision 4: a repeat change rides on the series row as well.
      if (result.status !== "ok" || !("recurrence" in patch)) return result;
      return writeSeries({ recurrence: patch.recurrence });
    }, true);
  };

  const heading =
    request.mode === "create"
      ? "New event"
      : `Edit event: ${request.event.title}`;
  const capturedOn =
    request.mode === "edit" && request.event.origin === "capture"
      ? format(new Date(request.event.createdAt), "d MMM")
      : null;
  const fromImage = jobId !== null && source?.inputKind === "image";
  const captured =
    capturedOn === null
      ? null
      : fromImage
        ? `Captured from a screenshot, ${capturedOn}`
        : `Captured from text, ${capturedOn}`;
  const imagePath = fromImage ? (source?.imagePath ?? null) : null;
  const offlineReasonId = `${ids}-shot-offline`;

  const openViewer = () => {
    if (!online || jobId === null || imagePath === null) return;
    const others = shot.events
      .getSnapshot()
      .events.filter(
        (e) =>
          e.captureJobId === jobId &&
          (request.mode !== "edit" || e.id !== request.event.id),
      ).length;
    setViewer({ others });
  };

  const viewerClosed = () => {
    afterViewer.current = "view";
    setViewer(null);
  };

  const imageRemoved = () => {
    if (jobId !== null) shot.sources.imageRemoved(jobId);
    setSource((s) => (s === null ? s : { ...s, imagePath: null }));
    afterViewer.current = "close";
    setViewer(null);
    toast?.showToast({ text: "Removed the screenshot", tone: "status" });
  };

  return (
    <>
      <div
        ref={root}
        role="dialog"
        aria-modal="false"
        aria-labelledby={headingId}
        data-sheet=""
        className={styles.sheet}
        onKeyDown={onKeyDown}
      >
        <header className={styles.header}>
          <button
            ref={closeButton}
            type="button"
            aria-label="Close"
            className={styles.close}
            onClick={requestClose}
          >
            <span aria-hidden="true">×</span>
          </button>
          <div className={styles.heading}>
            <h2 id={headingId} className={styles.title}>
              {heading}
            </h2>
          </div>
          {/* CAL-025 Block 4: an occurrence has Delete too; the page asks which. */}
          {request.mode === "edit" && onDelete !== undefined ? (
            <button
              type="button"
              aria-label={`Delete ${request.event.title}`}
              className={styles.delete}
              onClick={() => {
                // Deleting discards any edit, so nothing is asked (Block 7).
                onDelete(request.event);
                onClose();
              }}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
              </svg>
            </button>
          ) : null}
          {/* CAL-152: after Delete in the DOM, so Tab runs Close, Delete, View screenshot, Title. */}
          {captured === null ? null : (
            <div className={styles.capturedRow}>
              <p className={styles.captured}>{captured}</p>
              {imagePath === null ? null : (
                <>
                  <button
                    ref={viewButton}
                    type="button"
                    aria-disabled={online ? undefined : "true"}
                    aria-describedby={online ? undefined : offlineReasonId}
                    className={styles.viewShot}
                    onClick={openViewer}
                  >
                    View screenshot
                  </button>
                  {online ? null : (
                    <span id={offlineReasonId} className={styles.shotReason}>
                      The screenshot needs a connection.
                    </span>
                  )}
                </>
              )}
            </div>
          )}
        </header>
        <form
          noValidate
          className={styles.form}
          onSubmit={(e) => void submit(e)}
        >
          {syncFailure === null || request.mode !== "edit" ? null : (
            <div role="alert" className={styles.syncAlert}>
              <p className={styles.syncMessage}>
                <span aria-hidden="true" className={styles.syncGlyph}>
                  !
                </span>{" "}
                {`${request.event.title} couldn't sync.`} {syncFailure.message}
              </p>
              <div className={styles.syncActions}>
                <button
                  type="button"
                  className={styles.syncButton}
                  onClick={() => void retrySync(syncFailure)}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className={styles.syncButton}
                  onClick={() => void discardSync(syncFailure)}
                >
                  Discard
                </button>
              </div>
            </div>
          )}
          {failed ? (
            <p role="alert" className={styles.alert}>
              {SAVE_FAILED}
            </p>
          ) : null}
          <div className={styles.body}>
            <EventForm
              value={value}
              onChange={setValue}
              errors={errors}
              kinds={kinds.kinds}
              kindRemoved={kindRemoved}
              titleId={titleId}
              zonesLocked={occurrence}
              reminder={{
                choice: shownChoice,
                allDay: sheetAllDay,
                onChange: setChosen,
              }}
            />
          </div>
          <footer className={styles.footer}>
            <button
              type="button"
              className={styles.button}
              onClick={requestClose}
            >
              Cancel
            </button>
            <button type="submit" className={styles.primary}>
              Save
            </button>
          </footer>
        </form>
      </div>
      {confirming ? (
        <Dialog
          open
          title="Discard changes?"
          onClose={() => setConfirming(false)}
          actions={
            <>
              <button
                type="button"
                className={styles.button}
                onClick={() => setConfirming(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                data-variant="danger"
                className={styles.danger}
                onClick={onClose}
              >
                Discard
              </button>
            </>
          }
        >
          <p>You've edited this event.</p>
        </Dialog>
      ) : null}
      {viewer === null || jobId === null || imagePath === null ? null : (
        <ScreenshotViewer
          jobId={jobId}
          path={imagePath}
          others={viewer.others}
          images={shot.images}
          remove={shot.removeScreenshot}
          onClose={viewerClosed}
          onRemoved={imageRemoved}
        />
      )}
      <EditScopeDialog
        open={scoping !== null}
        kind="change"
        moving={
          scoping !== null && ("startsAt" in scoping || "endsAt" in scoping)
        }
        onCancel={() => setScoping(null)}
        onConfirm={(scope) => void confirmScope(scope)}
      />
    </>
  );
}
