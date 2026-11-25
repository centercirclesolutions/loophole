/**
 * `live_create_arrangement_midi_clip` (write).
 *
 * Create an empty MIDI clip on the Arrangement timeline of a MIDI track. One call is one
 * queued transaction. Filling it with notes is a second call (live_set_notes) and a
 * second undo step, the same two-phase shape Session-to-Song uses.
 */

import { z } from 'zod';

import { runCreateArrangementMidiClip } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition, TrackReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    startBeat: BeatPosition.describe('Arrangement position of the clip start, in beats'),
    lengthBeats: z.number().finite().min(0.25).describe('Clip length in beats, minimum 0.25'),
  })
  .strict();

export const createArrangementMidiClipTool = defineTool({
  name: 'live_create_arrangement_midi_clip',
  title: 'Create Arrangement MIDI clip',
  description:
    'Create an empty MIDI clip on the Arrangement timeline of a MIDI track, starting at startBeat for ' +
    'lengthBeats (minimum 0.25). One undo step; adding notes afterwards with live_set_notes is a second ' +
    'undo step. The track must be a regular MIDI track (an audio, return or main track gives WRONG_TYPE). ' +
    'A clip that would overlap an existing Arrangement clip on the track is refused (BAD_INPUT, nothing ' +
    'written) because what Live does with an overlap is not verified: clear the range first with ' +
    'live_clear_arrangement_range, or choose a free position. A clip that only touches another is allowed. Returns the new clip reference and its start and end beats.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another clip.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const clip = await runCreateArrangementMidiClip(
      bridge,
      args.trackId,
      args.startBeat,
      args.lengthBeats,
    );
    const data = {
      clipId: clip.id,
      trackId: args.trackId,
      startBeat: clip.startTime,
      endBeat: clip.endTime,
    };
    return ok(
      data,
      `Created an Arrangement MIDI clip from beat ${String(clip.startTime)} to ${String(clip.endTime)}. ` +
        'Add notes with live_set_notes using the returned clip reference.',
    );
  },
});
