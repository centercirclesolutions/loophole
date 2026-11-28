/**
 * Progress dialogs around slow tools.
 *
 * The SDK's `Ui.withinProgressDialog` shows Live's own progress bar while a callback runs,
 * and blocks the rest of Live's UI for that time. It needs no input from the user, which is
 * why a tool may run inside it. This module holds the SDK-free half: how a dialog is wrapped
 * around work, what happens when it cannot be shown, when the user cancels, and how two
 * calls are kept from opening two dialogs. The adapter hands in the SDK's function and the
 * fake hands in a recorder, so both run this same code.
 */

import { sdkRejected } from './errors.js';

/** What the work gets to report progress and notice a cancel. */
export interface ProgressControl {
  /** Change the dialog text and, optionally, its percentage (0 to 100). */
  update(text: string, percent?: number): Promise<void>;
  /**
   * True once the user has cancelled the dialog. Work that can stop between steps should
   * check this; a step already running (a render) cannot be interrupted and runs on.
   */
  isCancelled(): boolean;
}

/** The shape of the SDK's `Ui.withinProgressDialog`. */
export type ShowProgressDialog = (
  title: string,
  options: { readonly progress?: number },
  callback: (
    update: (text: string, percent?: number) => Promise<void>,
    signal: AbortSignal,
  ) => Promise<unknown>,
) => Promise<unknown>;

/** A control that reports nothing and never cancels: the work runs with no dialog. */
export const NO_PROGRESS: ProgressControl = {
  update: () => Promise.resolve(),
  isCancelled: () => false,
};

/**
 * Runs work inside a progress dialog, one dialog at a time.
 *
 * The callback given to the dialog never throws: the work's outcome is captured and handed
 * back after the dialog closes, so the host never wraps the work's own error. Three host
 * behaviours are covered:
 *
 *  - the dialog cannot be shown at all (it rejects before the work started): the work runs
 *    with no dialog, once;
 *  - the dialog rejects while closing, after the work finished: the work's outcome stands;
 *  - the dialog resolves without ever running the work (the user cancelled before it
 *    started): nothing ran, and that is reported as a refusal, not a silent success.
 */
export class ProgressRunner {
  readonly #show: ShowProgressDialog | undefined;
  #tail: Promise<unknown> = Promise.resolve();

  /** `show` undefined means no dialog is available: every run goes straight to the work. */
  constructor(show: ShowProgressDialog | undefined) {
    this.#show = show;
  }

  run<T>(title: string, work: (progress: ProgressControl) => Promise<T>): Promise<T> {
    // One dialog at a time: a second call waits for the first dialog to close.
    const next = this.#tail.then(
      () => this.#runNow(title, work),
      () => this.#runNow(title, work),
    );
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async #runNow<T>(title: string, work: (progress: ProgressControl) => Promise<T>): Promise<T> {
    const show = this.#show;
    if (show === undefined) return work(NO_PROGRESS);

    type Outcome =
      { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };
    let outcome: Outcome | undefined;
    try {
      await show(title, { progress: 0 }, async (update, signal) => {
        try {
          outcome = {
            ok: true,
            value: await work({
              update: (text, percent) => update(text, percent),
              isCancelled: () => signal.aborted,
            }),
          };
        } catch (error) {
          outcome = { ok: false, error };
        }
      });
    } catch {
      // The dialog failed. If the work never ran, run it without one; if it ran, its own
      // outcome is what the caller needs and the dialog's failure to close is not.
      if (outcome === undefined) return work(NO_PROGRESS);
    }
    if (outcome === undefined) {
      throw sdkRejected(
        'The progress dialog was closed before the work started, so nothing was done.',
        'Run the tool again and leave the progress dialog open until it finishes.',
      );
    }
    const finished: Outcome = outcome;
    if (!finished.ok) throw finished.error;
    return finished.value;
  }
}
