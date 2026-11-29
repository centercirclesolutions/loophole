/**
 * `live_set_chain_mixer` (write).
 *
 * Write volume, panning and / or send levels of one rack chain. Every value is checked
 * against its range before anything is written.
 */

import { z } from 'zod';

import {
  badInput,
  dbToParamValue,
  isMeasuredVolumeRange,
  type MixerPatch,
} from '@othmanadi/loophole-core';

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
    volumeDb: z
      .number()
      .finite()
      .optional()
      .describe(
        'Volume as a fader level in dB, instead of volume (give one, not both). The chain fader follows the ' +
          'track fader curve (measured in Live 12.4.25): above +6 dB clamps to the top (1.0), very low dB clamps ' +
          'toward 0. For -Infinity pass volume 0.',
      ),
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
    (args) => args.volume === undefined || args.volumeDb === undefined,
    'Provide volume or volumeDb, not both',
  )
  .refine(
    (args) =>
      args.volume !== undefined ||
      args.volumeDb !== undefined ||
      args.panning !== undefined ||
      (args.sends?.length ?? 0) > 0,
    'Provide at least one of volume, volumeDb, panning or sends',
  );

export const setChainMixerTool = defineTool({
  name: 'live_set_chain_mixer',
  title: 'Set chain mixer',
  description:
    'Set volume, panning and / or send levels of one rack chain reference (chainId from live_list_devices with ' +
    'includeChains). Values are Live internal units; read each range with live_get_chain_mixer. Volume can ' +
    'instead be given as volumeDb (fader dB, converted with the track fader curve, which chain volume follows: ' +
    'measured in Live 12.4.25 at 7 points from internal 0.2 to 1.0, within 0.02 dB, and assumed below 0.2, about ' +
    '-34 dB; refused together with volume, ' +
    'and refused when the chain volume range is not 0..1). Every value and send index is validated before any ' +
    'write, so a bad value or a send index that does not exist changes nothing. The writes go in one ' +
    'transaction; how many undo steps a chain mixer call takes in Live is not verified (a track mixer call was ' +
    'one step). Returns the post-write chain mixer; its volume has the resulting internal value and volumeDb.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    let volume = args.volume;
    if (args.volumeDb !== undefined) {
      const current = (await bridge.getChainMixer(args.chainId)).volume;
      if (!isMeasuredVolumeRange(current)) {
        throw badInput(
          `volumeDb needs a volume range of 0..1; this chain's is ${String(current.min)}..${String(current.max)}.`,
          'Pass volume in internal units instead.',
        );
      }
      volume = dbToParamValue(args.volumeDb, current);
    }
    const patch: MixerPatch = {
      ...(volume === undefined ? {} : { volume }),
      ...(args.panning === undefined ? {} : { panning: args.panning }),
      ...(args.sends === undefined ? {} : { sends: args.sends }),
    };
    const mixer = await bridge.setChainMixer(args.chainId, patch);
    return ok(shapeChainMixer(mixer), 'Updated the mixer of the referenced chain.');
  },
});
