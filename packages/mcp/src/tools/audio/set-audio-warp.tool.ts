/**
 * `live_set_audio_warp` (write).
 *
 * Set warping and / or the warp mode of one audio clip.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ClipReference } from '../../schemas/primitives.js';
import { audioFields, WarpModeEnum } from './shape.js';

const inputSchema = z
  .object({
    clipId: ClipReference,
    warping: z.boolean().optional().describe('Turn warping on or off'),
    warpMode: WarpModeEnum.optional().describe(
      'beats, tones, texture, repitch, complex or complex-pro',
    ),
  })
  .strict()
  .refine(
    (args) => args.warping !== undefined || args.warpMode !== undefined,
    'Provide warping, warpMode or both',
  );

export const setAudioWarpTool = defineTool({
  name: 'live_set_audio_warp',
  title: 'Set audio warp',
  description:
    'Set warping and / or the warp mode (beats, tones, texture, repitch, complex, complex-pro) of one audio ' +
    'clip, Session or Arrangement. At least one of the two. A MIDI clip gives WRONG_TYPE. The two writes go in ' +
    'one transaction; whether the two writes make one undo step is modelled on clip properties and not verified in Live ' +
    'for warp. Idempotent. Warp markers cannot be edited with this SDK. Returns the clip reference, warping ' +
    'and warpMode.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const clip = await bridge.setAudioWarp(args.clipId, {
      ...(args.warping === undefined ? {} : { warping: args.warping }),
      ...(args.warpMode === undefined ? {} : { warpMode: args.warpMode }),
    });
    const { warping, warpMode } = audioFields(clip);
    return ok({ clipId: clip.id, warping, warpMode }, 'Updated the audio clip warp settings.');
  },
});
