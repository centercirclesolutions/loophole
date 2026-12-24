/**
 * `live_create_take_lane_audio_clip` (write).
 *
 * An audio clip from a file on a take lane of an audio track.
 */

import { z } from 'zod';

import { runCreateTakeLaneAudioClip } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition, TakeLaneReference } from '../../schemas/primitives.js';
import {
  audioFields,
  FilePath,
  ImportFlag,
  importFields,
  importNote,
  IsWarped,
  LoopSettings,
} from '../audio/shape.js';

const inputSchema = z
  .object({
    takeLaneId: TakeLaneReference,
    startBeat: BeatPosition.describe('Arrangement position of the clip start, in beats'),
    lengthBeats: z
      .number()
      .finite()
      .gt(0)
      .optional()
      .describe("Clip length in beats. Omitted: the sample's natural length at the current tempo"),
    filePath: FilePath,
    importIntoProject: ImportFlag,
    isWarped: IsWarped,
    loopSettings: LoopSettings,
  })
  .strict();

export const createTakeLaneAudioClipTool = defineTool({
  name: 'live_create_take_lane_audio_clip',
  title: 'Create take lane audio clip',
  description:
    'Create an audio clip from a file on a take lane of an audio track, starting at startBeat. Use it to ' +
    "lay down an alternate take without touching the clip on the track's main lane. It takes the same " +
    'arguments and follows the same rules as live_create_arrangement_audio_clip: lengthBeats is optional ' +
    '(omitted, Live uses the sample length at the current tempo; a non-looping clip is capped at the sample ' +
    'length), the file is first copied into the project folder by default (importIntoProject) and the clip ' +
    'uses the copy, the path is checked before anything happens (absolute, existing file, audio extension ' +
    '.wav .aif .aiff .flac .mp3 .ogg .m4a), and loopSettings follow the rules of live_create_session_audio_clip. ' +
    'A lane of a MIDI track gives WRONG_TYPE. When lengthBeats is given, a clip that would overlap a clip ' +
    'already on the same lane is refused (BAD_INPUT, nothing written, no file copied); when it is omitted the ' +
    'overlap is not checked, because the length is not known before Live reads the file. The clip creation is ' +
    'expected to be one undo step (not verified), and whether undo removes the imported copy is not verified. ' +
    'Returns the clip reference, start and end beats, the file path and the warp state.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { clip, ...source } = await runCreateTakeLaneAudioClip(bridge, {
      laneId: args.takeLaneId,
      startBeat: args.startBeat,
      filePath: args.filePath,
      ...(args.lengthBeats === undefined ? {} : { lengthBeats: args.lengthBeats }),
      ...(args.importIntoProject === undefined
        ? {}
        : { importIntoProject: args.importIntoProject }),
      ...(args.isWarped === undefined ? {} : { isWarped: args.isWarped }),
      ...(args.loopSettings === undefined ? {} : { loopSettings: args.loopSettings }),
    });
    return ok(
      {
        clipId: clip.id,
        takeLaneId: args.takeLaneId,
        startBeat: clip.startTime,
        endBeat: clip.endTime,
        ...audioFields(clip),
        ...importFields(source),
      },
      `Created an audio clip on the take lane from beat ${String(clip.startTime)} to ${String(clip.endTime)}.${importNote(source)}`,
    );
  },
});
