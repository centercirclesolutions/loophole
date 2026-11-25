/**
 * Pure rules for three things the Live adapter used to do inline, where CI cannot run
 * them: ordering cue points, labelling mixer sends with the return track they feed, and
 * naming a warp mode. The adapter and the fake both call these, so a test here pins the
 * behaviour the adapter has in Live.
 */

import type { TrackRole, WarpModeName } from '../dtos.js';

/** Cue points ordered by time. Stable: cue points at the same time keep their SDK order. */
export function sortCuePointsByTime<T extends { readonly time: number }>(
  cuePoints: readonly T[],
): T[] {
  return cuePoints
    .map((cuePoint, position) => ({ cuePoint, position }))
    .sort((a, b) => a.cuePoint.time - b.cuePoint.time || a.position - b.position)
    .map((entry) => entry.cuePoint);
}

export interface SendLayout {
  readonly role: TrackRole;
  /** Length of the track's `mixer.sends`. */
  readonly sendCount: number;
  /** Length of `Song.returnTracks`. */
  readonly returnCount: number;
  /** For a return track, its own index in `Song.returnTracks`. */
  readonly ownReturnIndex?: number;
}

/**
 * For each send, the index into `Song.returnTracks` of the return track it feeds, or
 * `null` when the layout cannot be told. Sends follow the order of the return tracks.
 * A regular track has one send per return. A return track cannot feed itself, and the
 * SDK does not say whether it lists a send slot for itself, so both layouts are read by
 * count: one send per return (a slot for every return, itself included) or one fewer
 * (its own slot omitted, so every send after its own index shifts down by one). Any
 * other count is not guessed at.
 */
export function mapSendsToReturns(layout: SendLayout): (number | null)[] {
  const { role, sendCount, returnCount, ownReturnIndex } = layout;
  const unknown = (): (number | null)[] => Array.from({ length: sendCount }, () => null);
  if (role === 'main') return unknown();
  if (sendCount === returnCount) return Array.from({ length: sendCount }, (_, index) => index);
  if (
    role === 'return' &&
    ownReturnIndex !== undefined &&
    ownReturnIndex >= 0 &&
    ownReturnIndex < returnCount &&
    sendCount === returnCount - 1
  ) {
    return Array.from({ length: sendCount }, (_, index) =>
      index < ownReturnIndex ? index : index + 1,
    );
  }
  return unknown();
}

/**
 * The port's name for a warp mode, given the SDK's numeric value and the (value, name)
 * pairs the adapter builds from the SDK's own enum. A value outside the table is
 * `'unknown'`, never a guess: reporting `'beats'` for an unrecognised mode would be wrong.
 */
export function nameWarpMode(
  mode: number,
  known: readonly (readonly [number, Exclude<WarpModeName, 'unknown'>])[],
): WarpModeName {
  return known.find(([value]) => value === mode)?.[1] ?? 'unknown';
}
