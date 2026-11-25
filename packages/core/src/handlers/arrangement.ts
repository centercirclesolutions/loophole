/**
 * Handlers behind the Arrangement tools. They wrap bridge calls that already exist and
 * add the two things the bridge cannot report on its own: how many Arrangement clips are
 * left after a clear, and which Session slot a deleted clip leaves behind.
 */

import type { ClipId, ClipSlotId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';

/** Result of {@link runClearArrangementRange}. */
export interface ClearRangeResult {
  readonly trackId: TrackId;
  readonly startBeat: number;
  readonly endBeat: number;
  /** Arrangement clips still on the track after the clear (the whole track, not only the range). */
  readonly remainingClips: number;
}

/** Result of {@link runDeleteClip}. */
export interface DeleteClipResult {
  readonly deletedClipId: ClipId;
  /** The slot a deleted Session clip leaves empty; absent for an Arrangement clip. */
  readonly slotId?: ClipSlotId;
}

/**
 * Clear an Arrangement range and report how many Arrangement clips remain on the track.
 * A bad range is rejected by the bridge before it writes, so it commits no undo step.
 */
export async function runClearArrangementRange(
  bridge: LiveBridge,
  trackId: TrackId,
  startBeat: number,
  endBeat: number,
): Promise<ClearRangeResult> {
  await bridge.clearClipsInRange(trackId, startBeat, endBeat);
  const remainingClips = bridge
    .listClips(trackId)
    .filter((entry) => entry.location === 'arrangement').length;
  return { trackId, startBeat, endBeat, remainingClips };
}

/**
 * Delete a Session or Arrangement clip. The clip is read first: its slot reference is
 * only available while the id is still live, and the read also turns a stale or
 * wrong-kind id into an error before any write is queued.
 */
export async function runDeleteClip(bridge: LiveBridge, clipId: ClipId): Promise<DeleteClipResult> {
  const before = bridge.getClip(clipId);
  await bridge.deleteClip(clipId);
  return before.location === 'session'
    ? { deletedClipId: clipId, slotId: before.slotId }
    : { deletedClipId: clipId };
}
