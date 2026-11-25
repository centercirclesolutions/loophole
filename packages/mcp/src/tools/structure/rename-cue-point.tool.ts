/** `live_rename_cue_point` (write): set a cue point's name. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { CuePointReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    cuePointId: CuePointReference,
    name: z.string().max(256).describe('New cue point name; an empty string clears it'),
  })
  .strict();

export const renameCuePointTool = defineTool({
  name: 'live_rename_cue_point',
  title: 'Rename cue point',
  description:
    'Set the name of one cue point. One undo step. Returns the cue point reference, its beat and its name ' +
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
    const cue = await bridge.setCuePointName(args.cuePointId, args.name);
    return ok({ cuePointId: cue.id, beat: cue.time, name: cue.name }, 'Renamed the cue point.');
  },
});
