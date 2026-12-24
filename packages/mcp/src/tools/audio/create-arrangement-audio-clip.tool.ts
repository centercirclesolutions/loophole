/**
 * `live_create_arrangement_audio_clip` (write).
 *
 * Create an audio clip from a file on the Arrangement timeline of an audio track.
 */

import { z } from 'zod';

import { runCreateArrangementAudioClip } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition, TrackReference } from '../../schemas/primitives.js';
import {
  audioFields,
  FilePath,
  ImportFlag,
  importFields,
  importNote,
  IsWarped,
  LoopSettings,
} from './shape.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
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

export const createArrangementAudioClipTool = defineTool({
  name: 'live_create_arrangement_audio_clip',
  title: 'Create Arrangement audio clip',
  description:
    'Create an audio clip from a file on the Arrangement timeline of an audio track, starting at startBeat. ' +
    'lengthBeats is optional: omitted, Live uses the sample length at the current tempo; a non-looping clip ' +
    'is capped at the sample length. By default the file is first copied into the project folder ' +
    '(importIntoProject) and the clip uses the copy. The path is checked before anything happens: absolute, ' +
    'existing file, audio extension (.wav .aif .aiff .flac .mp3 .ogg .m4a); loopSettings follow the same ' +
    'rules as live_create_session_audio_clip. What Live does with a clip that overlaps an existing one is ' +
    'not verified: clear the range first with live_clear_arrangement_range. A MIDI, return or main track ' +
    'gives WRONG_TYPE. The clip creation is expected to be one undo step (not verified), and whether undo ' +
    'removes the imported copy is not verified. Returns the clip reference, ' +
    'start and end beats, the file path and the warp state.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { clip, ...source } = await runCreateArrangementAudioClip(bridge, {
      trackId: args.trackId,
      startBeat: args.startBeat,
      filePath: args.filePath,
      ...(args.lengthBeats === undefined ? {} : { lengthBeats: args.lengthBeats }),
      ...(args.importIntoProject === undefined
        ? {}
        : { importIntoProject: args.importIntoProject }),
      ...(args.isWarped === undefined ? {} : { isWarped: args.isWarped }),
      ...(args.loopSettings === undefined ? {} : { loopSettings: args.loopSettings }),
    });
    const data = {
      clipId: clip.id,
      trackId: args.trackId,
      startBeat: clip.startTime,
      endBeat: clip.endTime,
      ...audioFields(clip),
      ...importFields(source),
    };
    return ok(
      data,
      `Created an Arrangement audio clip from beat ${String(clip.startTime)} to ${String(clip.endTime)}.${importNote(source)}`,
    );
  },
});
