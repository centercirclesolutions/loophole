/**
 * `live_set_clip_props` (write).
 *
 * Rename, recolor, mute or loop-toggle one Session or Arrangement clip. Only the keys
 * present are written; at least one is required.
 */

import { z } from 'zod';

import { runSetClipProps, type ClipPropsPatch } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ClipReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    clipId: ClipReference,
    props: z
      .object({
        name: z.string().min(1).optional().describe('New clip name'),
        color: z
          .number()
          .int()
          .min(0)
          .max(0xffffff)
          .optional()
          .describe('Clip color as 0xRRGGBB (0..16777215); Live may snap it to its own palette'),
        muted: z.boolean().optional().describe('Mute the clip (deactivate it)'),
        looping: z
          .boolean()
          .optional()
          .describe(
            'Turn clip looping on or off; on an unwarped audio clip this also turns warping on',
          ),
      })
      .strict()
      .refine((p) => Object.keys(p).length > 0, 'Provide at least one property'),
  })
  .strict();

export const setClipPropsTool = defineTool({
  name: 'live_set_clip_props',
  title: 'Set clip properties',
  description:
    "Set a clip reference's name, color, muted flag and / or looping flag (Session or Arrangement clip). " +
    'Provide at least one property; only the given keys are written. Loop start, loop end, markers and ' +
    'position cannot be changed after creation. Turning looping on for an unwarped audio clip also turns ' +
    'warping on (the result shows warping). Whether Live keeps the color exactly or snaps it to its clip ' +
    'palette is not verified: read the returned color. One call is ONE undo step ' +
    'however many properties it writes (name, muted and looping reverted with a single undo; proven in Live ' +
    '12.4.25). Track properties are different: see live_set_track_props. Returns the post-write clip state.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const clip = await runSetClipProps(bridge, args.clipId, args.props as ClipPropsPatch);
    const data = {
      clipId: args.clipId,
      name: clip.name,
      color: clip.color,
      muted: clip.muted,
      looping: clip.looping,
      loopStart: clip.loopStart,
      loopEnd: clip.loopEnd,
      ...(clip.warping === undefined ? {} : { warping: clip.warping }),
    };
    return ok(data, 'Updated the referenced clip.');
  },
});
