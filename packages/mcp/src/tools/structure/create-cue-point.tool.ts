/** `live_create_cue_point` (write): add an Arrangement cue point, optionally named. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    beat: BeatPosition.describe('Arrangement position of the cue point, in beats'),
    name: z.string().min(1).max(256).optional().describe('Optional cue point name'),
  })
  .strict();

export const createCuePointTool = defineTool({
  name: 'live_create_cue_point',
  title: 'Create cue point',
  description:
    'Create an Arrangement cue point at beat. Without a name it is one undo step. With a name it is TWO undo ' +
    'steps (create, then rename; proven in Live 12.4.25), because the SDK cannot do both in one transaction, and one undo removes ' +
    'only the name. A cue point cannot be moved afterwards. Returns the cue point reference, its beat and ' +
    'its name.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another cue point.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const cue = await bridge.createCuePoint(args.beat, args.name);
    return ok(
      { cuePointId: cue.id, beat: cue.time, name: cue.name },
      `Created a cue point at beat ${String(cue.time)}.`,
    );
  },
});
