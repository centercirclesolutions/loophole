/**
 * Handlers behind the take lane clip tools. They add what a single bridge call does not:
 * the checks that need no write (the lane's track kind, an overlap with a clip already on
 * the lane, the audio file path) before anything is copied or queued, and the optional
 * import of an audio file into the project folder.
 */

import type { ArrangementClipInfo, CreateAudioClipArgs } from '../dtos.js';
import { badInput, wrongType } from '../errors.js';
import type { TakeLaneId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertValidAudioClipArgs } from '../transforms/audio.js';
import {
  defined,
  importOrUseInPlace,
  importReport,
  type AudioClipCreation,
  type CommonAudioArgs,
} from './audio.js';

/** The overlap rule for a take lane, shared by the MIDI and audio creators. */
function assertFreeOnLane(
  lane: { readonly clips: readonly ArrangementClipInfo[] },
  startBeat: number,
  endBeat: number,
): void {
  const overlapping = lane.clips.filter(
    (entry) => entry.startTime < endBeat && startBeat < entry.endTime,
  );
  if (overlapping.length === 0) return;
  const spans = overlapping
    .map((entry) => `${String(entry.startTime)}..${String(entry.endTime)}`)
    .join(', ');
  throw badInput(
    `A clip from beat ${String(startBeat)} to ${String(endBeat)} would overlap ${String(overlapping.length)} existing clip(s) on this take lane (${spans}).`,
    'Pick a free position on the lane, or put the clip on another take lane.',
  );
}

/**
 * Create an empty MIDI clip on a take lane. The lane's track must be a MIDI track, and the
 * clip must not overlap one already on the lane: what Live does with an overlap is not
 * verified and a silent overwrite would be destructive. Clips that only touch do not
 * overlap. Everything is checked before the write is queued.
 */
export async function runCreateTakeLaneMidiClip(
  bridge: LiveBridge,
  laneId: TakeLaneId,
  startBeat: number,
  lengthBeats: number,
): Promise<ArrangementClipInfo> {
  const lane = bridge.getTakeLane(laneId);
  if (lane.trackKind !== 'midi') {
    throw wrongType(
      laneId,
      'take lane of a MIDI track',
      `A MIDI clip goes on a take lane of a MIDI track; this lane belongs to the audio track "${lane.trackName}".`,
    );
  }
  if (!Number.isFinite(startBeat) || startBeat < 0) {
    throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
  }
  if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
    throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
  }
  assertFreeOnLane(lane, startBeat, startBeat + lengthBeats);
  return bridge.createTakeLaneMidiClip(laneId, startBeat, lengthBeats);
}

/**
 * Create an audio clip from a file on a take lane, importing the file into the project
 * folder first unless told not to. The lane's track must be an audio track. The checks that
 * need no write (arguments, file path, track kind, overlap when the length is known) run
 * before the copy, which is the one step undo cannot remove.
 */
export async function runCreateTakeLaneAudioClip(
  bridge: LiveBridge,
  args: CommonAudioArgs & {
    readonly laneId: TakeLaneId;
    readonly startBeat: number;
    readonly lengthBeats?: number | undefined;
  },
): Promise<AudioClipCreation & { readonly clip: ArrangementClipInfo }> {
  assertValidAudioClipArgs({
    filePath: args.filePath,
    startTime: args.startBeat,
    duration: args.lengthBeats,
    isWarped: args.isWarped,
    loopSettings: args.loopSettings,
  });
  bridge.checkAudioFile(args.filePath);
  const lane = bridge.getTakeLane(args.laneId);
  if (lane.trackKind !== 'audio') {
    throw wrongType(
      args.laneId,
      'take lane of an audio track',
      `An audio clip goes on a take lane of an audio track; this lane belongs to the MIDI track "${lane.trackName}".`,
    );
  }
  // The clip's end is known only when the caller gave a length; with the sample's natural
  // length unknown, an overlap with a clip further along is Live's call.
  if (args.lengthBeats !== undefined) {
    assertFreeOnLane(lane, args.startBeat, args.startBeat + args.lengthBeats);
  }
  const source = await importOrUseInPlace(bridge, args.filePath, args.importIntoProject);
  const clip = await bridge.createTakeLaneAudioClip(
    args.laneId,
    defined<CreateAudioClipArgs>({
      filePath: source.filePath,
      startTime: args.startBeat,
      duration: args.lengthBeats,
      isWarped: args.isWarped,
      loopSettings: args.loopSettings,
    }),
  );
  return { clip, ...importReport(source) };
}
