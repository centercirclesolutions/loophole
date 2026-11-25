/** `live_delete_cue_point` (write, destructive): remove one cue point. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { CuePointReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ cuePointId: CuePointReference }).strict();

export const deleteCuePointTool = defineTool({
  name: 'live_delete_cue_point',
  title: 'Delete cue point',
  description:
    'Delete one Arrangement cue point. One undo step (undo should bring it back in Live; not verified). The reference is stale afterwards. ' +
    'Returns { deletedCuePointId }.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: the second call finds a stale reference.
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    await bridge.deleteCuePoint(args.cuePointId);
    return ok({ deletedCuePointId: args.cuePointId }, 'Deleted the cue point.');
  },
});
