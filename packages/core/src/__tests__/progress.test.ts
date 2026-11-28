/** ProgressRunner: how work is wrapped in a progress dialog and what each host failure does. */

import { describe, expect, it } from 'vitest';

import { isBridgeError } from '../errors.js';
import { NO_PROGRESS, ProgressRunner, type ShowProgressDialog } from '../progress.js';

/** A dialog that runs the callback, like Live's. `log` collects what the dialog saw. */
function dialog(log: string[] = []): ShowProgressDialog {
  return async (title, options, callback) => {
    log.push(`open ${title} ${String(options.progress)}`);
    const controller = new AbortController();
    await callback((text, percent) => {
      log.push(`update ${text} ${String(percent)}`);
      return Promise.resolve();
    }, controller.signal);
    log.push('close');
  };
}

describe('ProgressRunner', () => {
  it('runs the work inside the dialog and returns its value', async () => {
    const log: string[] = [];
    const runner = new ProgressRunner(dialog(log));
    const value = await runner.run('Working', async (progress) => {
      await progress.update('half', 50);
      return 42;
    });
    expect(value).toBe(42);
    expect(log).toEqual(['open Working 0', 'update half 50', 'close']);
  });

  it('runs the work with no dialog when none is available', async () => {
    const runner = new ProgressRunner(undefined);
    const value = await runner.run('Working', async (progress) => {
      await progress.update('ignored', 1);
      return progress.isCancelled() ? 'cancelled' : 'done';
    });
    expect(value).toBe('done');
  });

  it("rethrows the work's own error unchanged, after the dialog has closed normally", async () => {
    const log: string[] = [];
    const runner = new ProgressRunner(dialog(log));
    const boom = new Error('boom');
    await expect(
      runner.run('Working', () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(log.at(-1)).toBe('close');
  });

  it('runs the work once, without a dialog, when the dialog cannot be shown', async () => {
    let runs = 0;
    const runner = new ProgressRunner(() => Promise.reject(new Error('no UI')));
    const value = await runner.run('Working', () => {
      runs += 1;
      return Promise.resolve('ok');
    });
    expect(value).toBe('ok');
    expect(runs).toBe(1);
  });

  it("keeps the work's value when the dialog fails only while closing", async () => {
    let runs = 0;
    const runner = new ProgressRunner(async (_title, _options, callback) => {
      await callback(() => Promise.resolve(), new AbortController().signal);
      throw new Error('close failed');
    });
    const value = await runner.run('Working', () => {
      runs += 1;
      return Promise.resolve('ok');
    });
    expect(value).toBe('ok');
    expect(runs).toBe(1);
  });

  it("keeps the work's own error when the dialog also fails while closing", async () => {
    const runner = new ProgressRunner(async (_title, _options, callback) => {
      await callback(() => Promise.resolve(), new AbortController().signal);
      throw new Error('close failed');
    });
    await expect(runner.run('Working', () => Promise.reject(new Error('real')))).rejects.toThrow(
      'real',
    );
  });

  it('reports SDK_REJECTED, and runs nothing, when the dialog closes before the work started', async () => {
    let runs = 0;
    const runner = new ProgressRunner(() => Promise.resolve());
    const attempt = runner.run('Working', () => {
      runs += 1;
      return Promise.resolve('ok');
    });
    await expect(attempt).rejects.toSatisfy(
      (error: unknown) => isBridgeError(error) && error.code === 'SDK_REJECTED',
    );
    expect(runs).toBe(0);
  });

  it('lets the work see a cancel through isCancelled', async () => {
    const runner = new ProgressRunner(async (_title, _options, callback) => {
      const controller = new AbortController();
      await callback(() => {
        controller.abort();
        return Promise.resolve();
      }, controller.signal);
    });
    const seen: boolean[] = [];
    await runner.run('Working', async (progress) => {
      seen.push(progress.isCancelled());
      await progress.update('step');
      seen.push(progress.isCancelled());
    });
    expect(seen).toEqual([false, true]);
  });

  it('opens one dialog at a time and keeps going after a failed run', async () => {
    const events: string[] = [];
    let open = 0;
    let most = 0;
    const runner = new ProgressRunner(async (title, _options, callback) => {
      open += 1;
      most = Math.max(most, open);
      events.push(`open ${title}`);
      await callback(() => Promise.resolve(), new AbortController().signal);
      events.push(`close ${title}`);
      open -= 1;
    });
    const slow = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const first = runner.run('A', async () => {
      await slow(15);
      throw new Error('A failed');
    });
    const second = runner.run('B', async () => {
      await slow(1);
      return 'B done';
    });
    const third = runner.run('C', () => Promise.resolve('C done'));
    await expect(first).rejects.toThrow('A failed');
    await expect(second).resolves.toBe('B done');
    await expect(third).resolves.toBe('C done');
    expect(most).toBe(1);
    expect(events).toEqual(['open A', 'close A', 'open B', 'close B', 'open C', 'close C']);
  });

  it('NO_PROGRESS reports nothing and never cancels', async () => {
    await expect(NO_PROGRESS.update('x', 1)).resolves.toBeUndefined();
    expect(NO_PROGRESS.isCancelled()).toBe(false);
  });
});
