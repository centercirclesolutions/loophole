/**
 * `live_get_mixer` (read).
 *
 * Volume, panning and sends of one track, or of every track including the return tracks
 * and the main track.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { shapeMixer } from './shape.js';

const inputSchema = z
  .object({
    trackId: TrackReference.optional().describe(
      'One track (regular, return or main). Omit it to read every track.',
    ),
  })
  .strict();

export const getMixerTool = defineTool({
  name: 'live_get_mixer',
  title: 'Get mixer',
  description:
    'Read the mixer of one track reference (regular, return or main), or of every track when trackId is ' +
    'omitted: regular tracks, then return tracks, then the main track. Each entry has trackId, name, role ' +
    '(track / return / main), volume and panning ({ paramId, value, min, max, defaultValue }), and sends ' +
    '(each with index, paramId, value, min, max and the returnTrackId and returnTrackName it feeds). Values ' +
    'are Live internal units, not dB. Send i feeding return i is how Live orders them but the SDK does not ' +
    'state it. The main track has no sends. A large set can exceed the result size cap, in which case the ' +
    'result is marked truncated: pass trackId for one track. Write with live_set_mixer, or pass any paramId ' +
    'to live_set_param.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const mixers =
      args.trackId === undefined
        ? await bridge.listMixer()
        : [await bridge.getTrackMixer(args.trackId)];
    return ok(
      { tracks: mixers.map(shapeMixer) },
      `Mixer of ${String(mixers.length)} track(s). If the result is marked truncated, pass trackId for one track.`,
    );
  },
});
