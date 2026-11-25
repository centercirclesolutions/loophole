/** `live_duplicate_track` (write): copy a regular track, with its clips, devices and mixer. */

import { z } from 'zod';

import { runDuplicateTrack } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ trackId: TrackReference }).strict();

export const duplicateTrackTool = defineTool({
  name: 'live_duplicate_track',
  title: 'Duplicate track',
  description:
    'Duplicate one regular track (MIDI or audio; not a return or main track). The copy is expected to ' +
    "carry the original track's clips, devices and mixer values (not verified: read the copy to check), every " +
    'object in it has a new reference, and it is placed right after the original. Whether Live renames the ' +
    'copy is not verified, so use the returned name. Expected to be one undo step (not verified). Returns the copy reference (trackId), name, type and index among regular tracks.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another track.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { value: track, index } = await runDuplicateTrack(bridge, args.trackId);
    return ok(
      { trackId: track.id, name: track.name, type: track.kind, index },
      `Duplicated the track as "${track.name}" at position ${String(index)}.`,
    );
  },
});
