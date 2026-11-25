/**
 * `live_set_mixer` (write).
 *
 * Write volume, panning and / or send levels of one track (regular, return or main).
 * Every value is checked against its range before anything is written.
 */

import { z } from 'zod';

import type { MixerPatch } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { shapeMixer } from './shape.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    volume: z
      .number()
      .finite()
      .optional()
      .describe('Volume in Live internal units (see live_get_mixer min and max)'),
    panning: z
      .number()
      .finite()
      .optional()
      .describe('Pan in Live internal units (see live_get_mixer min and max)'),
    sends: z
      .array(
        z
          .object({
            index: z.number().int().min(0).describe('Send index, from 0'),
            value: z.number().finite().describe('Send level in Live internal units'),
          })
          .strict(),
      )
      .max(32)
      .optional()
      .describe('Send levels to write; each index at most once'),
  })
  .strict()
  .refine(
    (args) =>
      args.volume !== undefined || args.panning !== undefined || (args.sends?.length ?? 0) > 0,
    'Provide at least one of volume, panning or sends',
  );

export const setMixerTool = defineTool({
  name: 'live_set_mixer',
  title: 'Set mixer',
  description:
    'Set volume, panning and / or send levels of one track reference (regular, return or main). Values are Live ' +
    'internal units; read each range with live_get_mixer. Every value and send index is validated before any ' +
    'write, so a bad value or a send index that does not exist changes nothing. Each field is a parameter ' +
    'write; two parameter writes in one live_batch were one undo step in Live, but a volume, pan and send ' +
    'patch in one call has not been measured, so one undo may not revert the whole call. Returns the ' +
    'post-write mixer of that track.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const patch: MixerPatch = {
      ...(args.volume === undefined ? {} : { volume: args.volume }),
      ...(args.panning === undefined ? {} : { panning: args.panning }),
      ...(args.sends === undefined ? {} : { sends: args.sends }),
    };
    const mixer = await bridge.setMixer(args.trackId, patch);
    return ok(shapeMixer(mixer), 'Updated the mixer of the referenced track.');
  },
});
