/** `live_rename_take_lane` (write): set a take lane's name. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TakeLaneReference } from '../../schemas/primitives.js';
import { shapeTakeLane } from './shape.js';

const inputSchema = z
  .object({
    takeLaneId: TakeLaneReference,
    name: z.string().max(256).describe('New lane name; an empty string clears it'),
  })
  .strict();

export const renameTakeLaneTool = defineTool({
  name: 'live_rename_take_lane',
  title: 'Rename take lane',
  description:
    'Set the name of one take lane. One write. Returns the lane (takeLaneId, index, name and its clips) ' +
    'after the write.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Idempotent: writing the same name again lands the same state.
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const lane = await bridge.setTakeLaneName(args.takeLaneId, args.name);
    return ok(shapeTakeLane(lane), `Renamed take lane ${String(lane.index)}.`);
  },
});
