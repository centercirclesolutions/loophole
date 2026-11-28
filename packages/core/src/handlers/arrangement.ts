/**
 * Handlers behind the Arrangement tools. They wrap bridge calls that already exist and
 * add the two things the bridge cannot report on its own: how many Arrangement clips are
 * left after a clear, and which Session slot a deleted clip leaves behind.
 */

import type { ArrangementClipInfo, ClipInfo } from '../dtos.js';
import { badInput, isBridgeErrorOfCode, sdkRejected } from '../errors.js';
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
 * Create an empty Arrangement MIDI clip, refusing a clip that would overlap an existing
 * Arrangement clip on the track. What Live does with an overlap (replace the overlapped
 * region, split, or refuse) is unverified, and a silent overwrite would be destructive, so
 * the check is made here against the clip list and the caller must clear the range first
 * (live_clear_arrangement_range). Clips that only touch (one ends where the next starts)
 * do not overlap. The check runs before any write is queued.
 */
export async function runCreateArrangementMidiClip(
  bridge: LiveBridge,
  trackId: TrackId,
  startBeat: number,
  lengthBeats: number,
): Promise<ClipInfo> {
  // Let the bridge report a wrong-type track (audio, return, main) itself: the overlap
  // check below only applies to MIDI tracks, and WRONG_TYPE must not turn into BAD_INPUT.
  const info = bridge.listTracks().find((entry) => entry.id === trackId);
  if (info === undefined || info.kind !== 'midi') {
    return bridge.createArrangementMidiClip(trackId, startBeat, lengthBeats);
  }
  const endBeat = startBeat + lengthBeats;
  const overlapping = bridge
    .listClips(trackId)
    .filter(
      (entry): entry is ArrangementClipInfo =>
        entry.location === 'arrangement' && entry.startTime < endBeat && startBeat < entry.endTime,
    );
  if (overlapping.length > 0) {
    const spans = overlapping
      .map((entry) => `${String(entry.startTime)}..${String(entry.endTime)}`)
      .join(', ');
    throw badInput(
      `A clip from beat ${String(startBeat)} to ${String(endBeat)} would overlap ${String(overlapping.length)} existing Arrangement clip(s) on this track (${spans}).`,
      'Clear the range first with live_clear_arrangement_range, or pick a free position.',
    );
  }
  return bridge.createArrangementMidiClip(trackId, startBeat, lengthBeats);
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
  // Live can report a delete as done and leave the clip in place (take lane clips did), so
  // the reference is checked: a deleted clip must now be stale.
  try {
    bridge.getClip(clipId);
  } catch (error) {
    if (!isBridgeErrorOfCode(error, 'STALE_REFERENCE')) throw error;
    return before.location === 'session'
      ? { deletedClipId: clipId, slotId: before.slotId }
      : { deletedClipId: clipId };
  }
  throw sdkRejected(
    'Live reported the clip deleted, but it is still in the Set.',
    'Nothing was removed. Delete the clip in Live, or check with live_list_clips and live_list_take_lanes.',
  );
}
