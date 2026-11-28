/** Shared result shaping for the take lane tools. */

import type { ArrangementClipInfo, TakeLaneInfo } from '@othmanadi/loophole-core';

/** One clip on a take lane: enough to find it again and pass its reference to the clip tools. */
export function shapeLaneClip(clip: ArrangementClipInfo): Record<string, unknown> {
  return {
    clipId: clip.id,
    name: clip.name,
    kind: clip.kind,
    startBeat: clip.startTime,
    endBeat: clip.endTime,
    lengthBeats: clip.duration,
    muted: clip.muted,
    looping: clip.looping,
  };
}

/** One take lane with its clips. */
export function shapeTakeLane(lane: TakeLaneInfo): Record<string, unknown> {
  return {
    takeLaneId: lane.id,
    trackId: lane.trackId,
    track: lane.trackName,
    index: lane.index,
    name: lane.name,
    clipCount: lane.clips.length,
    clips: lane.clips.map(shapeLaneClip),
  };
}
