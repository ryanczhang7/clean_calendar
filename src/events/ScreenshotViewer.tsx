import {
  type JSX,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  type CaptureImagesRepo,
  captureImages,
  type DownloadResult,
  type RemoveScreenshot,
  removeScreenshot,
} from "../data/captureImages";
import { useOnline } from "../lib/useOnline";
import { Dialog } from "../ui/Dialog";
import styles from "./ScreenshotViewer.module.css";

// CAL-152 Contract, Block 6, and the Design notes "Viewer" and "Remove"
// (components.md "Stored screenshot"; voice.md "Screenshot"). Mounted means
// open: a native modal <dialog>. The Remove confirmation is the shared Dialog,
// rendered AFTER the viewer as a sibling, so it sits above it in the top layer
// and Escape reaches it first.

const TEXT = {
  title: "Screenshot",
  alt: "Screenshot this event was captured from",
  region: "Screenshot image",
  actual: "Actual size",
  removeScreenshot: "Remove screenshot",
  loading: "Loading the screenshot…",
  offline: "The screenshot needs a connection.",
  loadFailed: "Couldn't load the screenshot. Try again.",
  retry: "Retry",
  confirmTitle: "Remove the screenshot?",
  confirmBody: "The event stays. You can't undo this.",
  removeFailed: "Couldn't remove the screenshot. Try again.",
} as const;

/** The confirmation's one paragraph; `others` is how many other live events share the job. */
function confirmBody(others: number): string {
  if (others <= 0) return TEXT.confirmBody;
  const events = others === 1 ? "1 other event" : `${others} other events`;
  return `${TEXT.confirmBody} It is also removed from ${events}.`;
}

/** The alert's glyph, so the danger colour is not the only signal; no text of its own. */
function AlertGlyph(): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={styles.glyph}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 17h.01" />
    </svg>
  );
}

/** Not yet asked for (waiting for a connection), asked for, shown, or failed. */
type Load = "idle" | "loading" | "shown" | "error";

/** Closed, open, removing (a Remove running), or open after a failed Remove. */
type Confirm = "closed" | "open" | "removing" | "failed";

export function ScreenshotViewer(props: {
  jobId: string;
  /** `capture_jobs.image_path`: the object's name in the bucket. */
  path: string;
  /** How many other live events share the job (decision 8); 0 gives the one-event body. */
  others: number;
  images?: Pick<CaptureImagesRepo, "download">;
  remove?: RemoveScreenshot;
  /** Escape or Close. */
  onClose: () => void;
  /** A Remove that finished. */
  onRemoved: () => void;
}): JSX.Element {
  const {
    jobId,
    path,
    others,
    images = captureImages,
    remove = removeScreenshot,
    onClose,
    onRemoved,
  } = props;
  const ids = useId();
  const titleId = `${ids}-title`;
  const offlineId = `${ids}-offline`;
  const online = useOnline();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const confirmRemove = useRef<HTMLButtonElement>(null);
  const [load, setLoad] = useState<Load>("idle");
  const [src, setSrc] = useState<string | null>(null);
  const [actual, setActual] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>("closed");
  // The newest object URL, revoked when a newer replaces it and on unmount.
  const url = useRef<string | null>(null);
  // Only the newest download's answer counts; none after unmount.
  const request = useRef(0);
  const mounted = useRef(false);
  const removing = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const node = dialog.current;
    node?.showModal();
    closeButton.current?.focus();
    return () => {
      mounted.current = false;
      request.current += 1;
      node?.close();
      if (url.current !== null) URL.revokeObjectURL(url.current);
      url.current = null;
    };
  }, []);

  const startLoad = useCallback(() => {
    const id = ++request.current;
    setLoad("loading");
    void (async () => {
      let result: DownloadResult | null;
      try {
        result = await images.download(path);
      } catch {
        result = null;
      }
      if (!mounted.current || id !== request.current) return;
      if (result?.status !== "ok") {
        setLoad("error");
        return;
      }
      const next = URL.createObjectURL(result.blob);
      if (url.current !== null) URL.revokeObjectURL(url.current);
      url.current = next;
      setSrc(next);
      setLoad("shown");
    })();
  }, [images, path]);

  // Online at mount, or when the connection returns before the first load:
  // load with no press. Once asked for, going offline changes nothing.
  useEffect(() => {
    if (online && load === "idle") startLoad();
  }, [online, load, startLoad]);

  const retry = () => {
    startLoad();
    closeButton.current?.focus();
  };

  // Escape is the dialog's `cancel`: the parent unmounts the viewer.
  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    onClose();
  };

  const offlineShown = load === "idle" && !online;
  const busy = load === "loading" || (load === "idle" && online);

  const openConfirm = () => {
    if (!online) return;
    setConfirm("open");
  };

  const closeConfirm = () => {
    if (removing.current) return;
    setConfirm("closed");
  };

  const confirmed = async () => {
    if (removing.current) return;
    removing.current = true;
    setConfirm("removing");
    let removed = false;
    try {
      removed = (await remove(jobId, path)).status === "removed";
    } catch {
      removed = false;
    }
    removing.current = false;
    if (!mounted.current) return;
    if (removed) {
      onRemoved();
      return;
    }
    setConfirm("failed");
    confirmRemove.current?.focus();
  };

  let body: JSX.Element;
  if (offlineShown) {
    body = (
      <p id={offlineId} role="status" className={styles.message}>
        {TEXT.offline}
      </p>
    );
  } else if (busy) {
    body = (
      <p role="status" className={styles.message}>
        <span aria-hidden="true" className={styles.spinner} />
        {TEXT.loading}
      </p>
    );
  } else if (load === "error" || src === null) {
    body = (
      <div className={styles.failed}>
        <p role="alert" className={styles.alert}>
          <AlertGlyph />
          {TEXT.loadFailed}
        </p>
        <button type="button" className={styles.button} onClick={retry}>
          {TEXT.retry}
        </button>
      </div>
    );
  } else {
    body = (
      <fieldset
        aria-label={TEXT.region}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus, or the arrow keys cannot scroll it
        tabIndex={0}
        data-zoom={actual ? "actual" : "fit"}
        className={styles.region}
      >
        <img
          src={src}
          alt={TEXT.alt}
          className={styles.image}
          onError={() => setLoad("error")}
        />
      </fieldset>
    );
  }

  return (
    <>
      <dialog
        ref={dialog}
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.viewer}
        onCancel={handleCancel}
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {TEXT.title}
          </h2>
          <button
            ref={closeButton}
            type="button"
            aria-label="Close"
            className={styles.close}
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className={styles.body} aria-busy={busy ? "true" : undefined}>
          {body}
        </div>
        <footer className={styles.footer}>
          {load === "shown" && src !== null ? (
            <button
              type="button"
              aria-pressed={actual}
              className={styles.button}
              onClick={() => setActual((a) => !a)}
            >
              {TEXT.actual}
            </button>
          ) : null}
          <button
            type="button"
            aria-disabled={online ? undefined : "true"}
            aria-describedby={offlineShown ? offlineId : undefined}
            className={styles.removeScreenshot}
            onClick={openConfirm}
          >
            {TEXT.removeScreenshot}
          </button>
        </footer>
      </dialog>
      {confirm === "closed" ? null : (
        <Dialog
          open
          role="alertdialog"
          title={TEXT.confirmTitle}
          onClose={closeConfirm}
          actions={
            <>
              <button
                type="button"
                aria-disabled={confirm === "removing" ? "true" : undefined}
                className={styles.button}
                onClick={closeConfirm}
              >
                Cancel
              </button>
              <button
                ref={confirmRemove}
                type="button"
                data-variant="danger"
                aria-busy={confirm === "removing" ? "true" : undefined}
                className={styles.danger}
                onClick={() => void confirmed()}
              >
                {confirm === "removing" ? (
                  <span aria-hidden="true" className={styles.buttonSpinner} />
                ) : null}
                <span className={styles.label}>Remove</span>
              </button>
            </>
          }
        >
          <p>{confirmBody(others)}</p>
          {confirm === "failed" ? (
            <p role="alert" className={styles.alert}>
              <AlertGlyph />
              {TEXT.removeFailed}
            </p>
          ) : null}
        </Dialog>
      )}
    </>
  );
}
