/**
 * `live_delete_clip` (write, destructive).
 *
 * Delete one Session or Arrangement clip by its reference. A Session clip leaves its
 * slot behind, empty; an Arrangement clip is removed from the timeline.
 */

import { z } from 'zod';

import { runDeleteClip } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ClipReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ clipId: ClipReference }).strict();

export const deleteClipTool = defineTool({
  name: 'live_delete_clip',
  title: 'Delete clip',
  description:
    'Delete one clip by its reference (Session or Arrangement). One undo step (undo should bring it back in Live; not verified). After the call the ' +
    'clip reference is stale. The call checks afterwards that the clip is really gone and returns SDK_REJECTED ' +
    'if Live left it in place. A clip on a take lane cannot be deleted through the SDK (Track.deleteClip leaves ' +
    'it in place, proven in Live 12.4.25): that gives UNSUPPORTED and changes nothing. A deleted Session clip leaves its slot empty and the result names that slot ' +
    '(slotId), which can take a new clip; an Arrangement clip has no slot. Returns { deletedClipId, slotId? }.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: the second call finds a stale reference.
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const result = await runDeleteClip(bridge, args.clipId);
    return ok(
      result,
      result.slotId === undefined
        ? 'Deleted the Arrangement clip.'
        : 'Deleted the Session clip; its slot is now empty.',
    );
  },
});
