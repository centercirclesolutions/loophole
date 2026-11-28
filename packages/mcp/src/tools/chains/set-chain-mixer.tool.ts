/**
 * `live_set_chain_mixer` (write).
 *
 * Write volume, panning and / or send levels of one rack chain. Every value is checked
 * against its range before anything is written.
 */

import { z } from 'zod';

import type { MixerPatch } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ChainReference } from '../../schemas/primitives.js';
import { shapeChainMixer } from './shape.js';

const inputSchema = z
  .object({
    chainId: ChainReference,
    volume: z
      .number()
      .finite()
      .optional()
      .describe('Volume in Live internal units (see live_get_chain_mixer min and max)'),
    panning: z
      .number()
      .finite()
      .optional()
      .describe('Pan in Live internal units (see live_get_chain_mixer min and max)'),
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

export const setChainMixerTool = defineTool({
  name: 'live_set_chain_mixer',
  title: 'Set chain mixer',
  description:
    'Set volume, panning and / or send levels of one rack chain reference (chainId from live_list_devices with ' +
    'includeChains). Values are Live internal units; read each range with live_get_chain_mixer. Every value and ' +
    'send index is validated before any write, so a bad value or a send index that does not exist changes ' +
    'nothing. The writes go in one transaction; how many undo steps a chain mixer call takes in Live is not ' +
    'verified (a track mixer call was one step). Returns the post-write chain mixer.',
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
    const mixer = await bridge.setChainMixer(args.chainId, patch);
    return ok(shapeChainMixer(mixer), 'Updated the mixer of the referenced chain.');
  },
});
