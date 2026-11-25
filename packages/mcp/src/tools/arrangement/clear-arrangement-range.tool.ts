/**
 * `live_clear_arrangement_range` (write, destructive).
 *
 * Clear the Arrangement of one track between two beats. Clips fully inside the range are
 * deleted; clips crossing an edge are truncated by Live.
 */

import { z } from 'zod';

import { runClearArrangementRange } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition, TrackReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    startBeat: BeatPosition.describe('Start of the range to clear, in beats'),
    endBeat: BeatPosition.describe('End of the range to clear, in beats; must be after startBeat'),
  })
  .strict()
  .refine((args) => args.endBeat > args.startBeat, {
    message: 'endBeat must be greater than startBeat',
    path: ['endBeat'],
  });

export const clearArrangementRangeTool = defineTool({
  name: 'live_clear_arrangement_range',
  title: 'Clear Arrangement range',
  description:
    'Delete the Arrangement clips of one track between startBeat and endBeat. Clips fully inside the range ' +
    'are removed; a clip crossing one edge is truncated to the part outside the range, and a clip spanning the ' +
    'whole range is split in two: the part before startBeat keeps its reference, the part after endBeat is ' +
    'a new clip with a new reference (proven in Live 12.4.25). Destructive: undo should bring ' +
    'the clips back in Live (not verified). Works on any regular track. Returns { trackId, startBeat, endBeat, remainingClips } where ' +
    'remainingClips counts the Arrangement clips left on the whole track.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Idempotent: clearing an already-clear range changes nothing.
    idempotentHint: true,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const result = await runClearArrangementRange(
      bridge,
      args.trackId,
      args.startBeat,
      args.endBeat,
    );
    return ok(
      result,
      `Cleared beats ${String(args.startBeat)} to ${String(args.endBeat)}; ` +
        `${String(result.remainingClips)} Arrangement clip(s) remain on the track.`,
    );
  },
});
