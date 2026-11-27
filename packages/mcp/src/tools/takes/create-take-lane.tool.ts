/**
 * `live_create_take_lane` (write).
 *
 * Append a new empty take lane to a regular track, optionally named.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { shapeTakeLane } from './shape.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    name: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe('Name for the new lane. Omitted: Live names it itself.'),
  })
  .strict();

export const createTakeLaneTool = defineTool({
  name: 'live_create_take_lane',
  title: 'Create take lane',
  description:
    'Append a new empty take lane to a regular track (audio or MIDI); it goes after the existing lanes. ' +
    'Without a name it is one undo step and Live names the lane. With a name it is two writes, create then ' +
    'rename, so two undo steps, because the lane only exists after the first; that is why a name cannot be ' +
    'combined with other edits in one transaction. A return or main track gives WRONG_TYPE. Returns the lane ' +
    '(takeLaneId, index, name, no clips). Use the lane to hold alternate versions of a part: put a clip on ' +
    'it with live_create_take_lane_midi_clip or live_create_take_lane_audio_clip, and let the user comp the ' +
    'takes in Live.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another lane.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const lane = await bridge.createTakeLane(args.trackId, args.name);
    return ok(shapeTakeLane(lane), `Created take lane ${String(lane.index)} "${lane.name}".`);
  },
});
