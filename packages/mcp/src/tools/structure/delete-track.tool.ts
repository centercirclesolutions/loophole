/** `live_delete_track` (write, destructive): remove one regular track. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ trackId: TrackReference }).strict();

export const deleteTrackTool = defineTool({
  name: 'live_delete_track',
  title: 'Delete track',
  description:
    'Delete one regular track (not a return or main track) with all its clips and devices. Undo should ' +
    'bring it back in Live (not verified). After the call, the track reference and every clip, slot, device and parameter ' +
    'reference under it are stale. Returns { deletedTrackId }.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: the second call finds a stale reference.
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    await bridge.deleteTrack(args.trackId);
    return ok({ deletedTrackId: args.trackId }, 'Deleted the track.');
  },
});
