import { type BrowserContext, test as base, expect } from "@playwright/test";

// CAL-107 Contract Block 4. Every browser test runs under the policy the
// preview serves (public/_headers, through src/deploy/pagesHeaders.ts), and
// fails if a document in its context raises a Content-Security-Policy
// violation the test did not take on purpose.
//
// The DOM's `securitypolicyviolation` event, not console text: it is specified,
// structured, and does not depend on the wording of a browser message.
//
// Limits (Contract Block 4): the event fires on documents, so a violation in
// the service worker's own global is not seen (requests the worker passes
// through are judged by the page's policy, and are); pages fulfilled by
// `page.route` carry no policy and can raise nothing; `frame-ancestors` cannot
// be exercised here.

export { expect };

export type CspViolation = {
  documentURI: string;
  effectiveDirective: string;
  blockedURI: string;
  sourceFile: string;
  lineNumber: number;
};

export type CspWatch = {
  /** Every violation recorded so far and not yet taken; takes them. */
  take(): Promise<CspViolation[]>;
  /** Throws if any violation is untaken; the message lists each one's effectiveDirective and blockedURI. */
  assertNone(): Promise<void>;
};

/** The binding the init script reports through. One per context. */
const BINDING = "__cal107CspViolation";

/**
 * Records every `securitypolicyviolation` raised by a document in `context`,
 * from before any page script runs.
 */
export async function watchCsp(context: BrowserContext): Promise<CspWatch> {
  const recorded: CspViolation[] = [];

  // `null` is the flush marker: see flush() below.
  await context.exposeBinding(
    BINDING,
    (_source, violation: CspViolation | null) => {
      if (violation !== null) recorded.push(violation);
    },
  );

  await context.addInitScript((name: string) => {
    document.addEventListener(
      "securitypolicyviolation",
      (e) => {
        const send = (
          window as unknown as Record<string, (v: unknown) => Promise<void>>
        )[name];
        void send?.({
          documentURI: e.documentURI,
          effectiveDirective: e.effectiveDirective,
          blockedURI: e.blockedURI,
          sourceFile: e.sourceFile,
          lineNumber: e.lineNumber,
        });
      },
      true,
    );
  }, BINDING);

  /**
   * A violation raised by the statement just before must be counted (AC-6,
   * "the last statement"). The event is dispatched as a task after the
   * violation, so each open page first lets queued tasks run, then makes one
   * binding call of its own: binding calls reach this process in order, so
   * when that one has been answered every earlier report has been recorded.
   */
  async function flush(): Promise<void> {
    for (const page of context.pages()) {
      if (page.isClosed()) continue;
      try {
        await page.evaluate(async (name: string) => {
          for (let i = 0; i < 3; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const send = (
            window as unknown as Record<string, (v: unknown) => Promise<void>>
          )[name];
          await send?.(null);
        }, BINDING);
      } catch {
        // A page mid-navigation or closing has no document to flush; what it
        // reported before that has already been recorded.
      }
    }
  }

  return {
    async take() {
      await flush();
      return recorded.splice(0, recorded.length);
    },
    async assertNone() {
      await flush();
      if (recorded.length === 0) return;
      const found = recorded.splice(0, recorded.length);
      const lines = found.map(
        (v) =>
          `  ${v.effectiveDirective} blocked ${JSON.stringify(v.blockedURI)} on ${v.documentURI}` +
          (v.sourceFile ? ` (${v.sourceFile}:${v.lineNumber})` : ""),
      );
      throw new Error(
        `${found.length} Content-Security-Policy violation(s) the test did not take:\n${lines.join("\n")}`,
      );
    },
  };
}

/** `test` with an AUTO `csp` fixture: a test that never mentions it is still judged. */
export const test = base.extend<{ csp: CspWatch }>({
  csp: [
    async ({ context }, use) => {
      const watch = await watchCsp(context);
      await use(watch);
      await watch.assertNone();
    },
    { auto: true },
  ],
});
