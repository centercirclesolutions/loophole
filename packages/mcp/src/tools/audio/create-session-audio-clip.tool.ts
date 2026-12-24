/**
 * `live_create_session_audio_clip` (write).
 *
 * Create an audio clip from a file in an empty Session clip slot of an audio track.
 */

import { z } from 'zod';

import { runCreateSessionAudioClip } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ClipSlotReference } from '../../schemas/primitives.js';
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
    slotId: ClipSlotReference,
    filePath: FilePath,
    importIntoProject: ImportFlag,
    isWarped: IsWarped,
    loopSettings: LoopSettings,
  })
  .strict();

export const createSessionAudioClipTool = defineTool({
  name: 'live_create_session_audio_clip',
  title: 'Create Session audio clip',
  description:
    'Create an audio clip from a file in an empty Session clip slot of an audio track (slot references come ' +
    'from live_list_clips). By default the file is first copied into the project folder (importIntoProject), ' +
    'and the clip uses the copy. The path is checked before anything happens: absolute, existing file, ' +
    'audio extension (.wav .aif .aiff .flac .mp3 .ogg .m4a); loopSettings must satisfy the loop rules ' +
    '(needs isWarped; startMarker <= endMarker; loop at least 0.25 beats; looping false means loop equals the ' +
    'markers; an unwarped clip cannot loop). A slot on a MIDI track gives WRONG_TYPE and an occupied slot ' +
    'SDK_REJECTED. The clip creation is expected to be one undo step (not verified), and whether undo removes ' +
    'the imported copy is not verified. Change warping afterwards with live_set_audio_warp. Returns the clip, slot, file path, ' +
    'length in beats, warping and warpMode.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { clip, ...source } = await runCreateSessionAudioClip(bridge, {
      slotId: args.slotId,
      filePath: args.filePath,
      ...(args.importIntoProject === undefined
        ? {}
        : { importIntoProject: args.importIntoProject }),
      ...(args.isWarped === undefined ? {} : { isWarped: args.isWarped }),
      ...(args.loopSettings === undefined ? {} : { loopSettings: args.loopSettings }),
    });
    const data = {
      clipId: clip.id,
      slotId: clip.slotId ?? args.slotId,
      lengthBeats: clip.duration,
      ...audioFields(clip),
      ...importFields(source),
    };
    return ok(
      data,
      `Created a Session audio clip (${String(clip.duration)} beats).${importNote(source)}`,
    );
  },
});
