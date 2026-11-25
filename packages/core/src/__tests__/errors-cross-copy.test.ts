import { describe, expect, it } from 'vitest';
import { BridgeError, isBridgeError, staleReference } from '../errors.js';
import type * as ErrorsNs from '../errors.js';

type ErrorsModule = typeof ErrorsNs;

// The extension bundle holds two copies of core's errors module (mcp inlines core, the
// extension imports it directly). An error thrown by one copy must still be recognised by
// the other, or safeHandle reports it as an internal failure (seen in Live 12.4.25).
describe('isBridgeError across module copies', () => {
  it('recognises a BridgeError thrown by a second copy of the module', async () => {
    // The query string makes Vite load a separate module instance with its own class.
    const spec = new URL('../errors.ts?second-copy', import.meta.url).href;
    const copy = (await import(/* @vite-ignore */ spec)) as ErrorsModule;
    const foreign = copy.staleReference('lhref_cue_AAAAAAAAAAAAAAAA');
    expect(foreign).not.toBeInstanceOf(BridgeError);
    expect(isBridgeError(foreign)).toBe(true);
    expect(copy.isBridgeError(staleReference('lhref_cue_AAAAAAAAAAAAAAAA'))).toBe(true);
  });

  it('does not accept a plain Error that only borrows the name', () => {
    const impostor = Object.assign(new Error('x'), {
      name: 'BridgeError',
      code: 'STALE_REFERENCE',
    });
    expect(isBridgeError(impostor)).toBe(false);
    expect(isBridgeError(null)).toBe(false);
    expect(isBridgeError('BridgeError')).toBe(false);
  });
});
