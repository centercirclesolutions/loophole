/**
 * Pure rules for rack chains. The adapter and the fake both call these, so a test here
 * pins the behaviour the adapter has in Live, where CI cannot run it.
 */

import { badInput } from '../errors.js';

/**
 * How many levels of nested racks `live_list_devices` expands. Level 1 is the chains of a
 * rack on the track, level 2 the chains of a rack inside one of those chains, and so on.
 * A rack at the cap still reports `chainCount` but lists no chains and is marked
 * `chainsTruncated`. The cap bounds the size of a read; resolving a reference found
 * deeper is not capped.
 */
export const MAX_CHAIN_DEPTH = 4;

/**
 * Whether a rack that sits `depth` levels below the track (a rack directly on the track
 * is depth 0) may list its chains.
 */
export function mayExpandChains(depth: number): boolean {
  return depth < MAX_CHAIN_DEPTH;
}

/**
 * The range of chain indexes a rack at `depth` lists under a window: a top-level rack
 * (depth 0) from `chainOffset`, a nested rack from 0, both for at most `chainLimit` chains
 * (default all). Applied by both bridges so references are issued only for listed chains.
 */
export function chainWindowRange(
  depth: number,
  chainCount: number,
  options?: { readonly chainOffset?: number | undefined; readonly chainLimit?: number | undefined },
): { readonly start: number; readonly end: number } {
  const start = depth === 0 ? Math.min(options?.chainOffset ?? 0, chainCount) : 0;
  const end = Math.min(chainCount, start + (options?.chainLimit ?? chainCount));
  return { start, end };
}

/** Throw `BAD_INPUT` unless `note` is an integer MIDI note, 0..127 (a Drum Rack pad). */
export function assertValidReceivingNote(note: number): void {
  if (!Number.isInteger(note) || note < 0 || note > 127) {
    throw badInput(
      `Receiving note ${String(note)} must be an integer from 0 to 127.`,
      'Use a MIDI note number; 36 is the first pad of a standard Drum Rack (C1).',
    );
  }
}
