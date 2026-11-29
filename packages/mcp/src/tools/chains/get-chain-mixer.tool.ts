/**
 * `live_get_chain_mixer` (read).
 *
 * Volume, panning and sends of one rack chain (a Drum Rack pad is a chain).
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ChainReference } from '../../schemas/primitives.js';
import { shapeChainMixer } from './shape.js';

const inputSchema = z.object({ chainId: ChainReference }).strict();

export const getChainMixerTool = defineTool({
  name: 'live_get_chain_mixer',
  title: 'Get chain mixer',
  description:
    'Read the mixer of one rack chain (a chain reference, chainId, from live_list_devices with includeChains; ' +
    'a Drum Rack pad is a chain). Returns chainId, index (its position in the rack), receivingNote (Drum Rack ' +
    'chains only), volume and panning ({ paramId, value, min, max, defaultValue }) and sends (each with index, ' +
    'name, paramId, value, min, max, defaultValue). Values are Live internal units, except volumeDb: volume ' +
    'also carries volumeDb, the fader level in dB (null means -Infinity, value 0). Chain volume follows the ' +
    'track fader curve: measured in Live 12.4.25 on 2026-11-28 at 7 points from internal 0.2 to 1.0, all within ' +
    '0.02 dB; below 0.2 (about -34 dB) the track curve is assumed, not measured on a chain. Pan and sends have ' +
    'no dB. Unlike a track send, ' +
    'a chain send names no return track: the SDK does not expose the rack return chains. Write with ' +
    'live_set_chain_mixer, or pass any paramId to live_set_param.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const mixer = await bridge.getChainMixer(args.chainId);
    return ok(shapeChainMixer(mixer), `Mixer of chain ${String(mixer.index)}.`);
  },
});
