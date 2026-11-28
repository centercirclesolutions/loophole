/**
 * `live_create_take_lane_midi_clip` (write).
 *
 * An empty MIDI clip on a take lane of a MIDI track. Filling it with notes is a second
 * call (live_set_notes), the same two-phase shape the Arrangement tool has.
 */

import { z } from 'zod';

import { runCreateTakeLaneMidiClip } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition, TakeLaneReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    takeLaneId: TakeLaneReference,
    startBeat: BeatPosition.describe('Arrangement position of the clip start, in beats'),
    lengthBeats: z.number().finite().min(0.25).describe('Clip length in beats, minimum 0.25'),
  })
  .strict();

export const createTakeLaneMidiClipTool = defineTool({
  name: 'live_create_take_lane_midi_clip',
  title: 'Create take lane MIDI clip',
  description:
    'Create an empty MIDI clip on a take lane of a MIDI track, starting at startBeat for lengthBeats ' +
    '(minimum 0.25). Use it to write an alternate version of a part without touching the clip on the ' +
    "track's main lane. One undo step; adding notes afterwards with live_set_notes is a second undo step. " +
    'A lane of an audio track gives WRONG_TYPE. A clip that would overlap a clip already on the same lane ' +
    'is refused (BAD_INPUT, nothing written) because what Live does with an overlap is not verified: pick a ' +
    'free position or another lane. A clip that only touches another is allowed. Returns the new clip ' +
    'reference and its start and end beats.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const clip = await runCreateTakeLaneMidiClip(
      bridge,
      args.takeLaneId,
      args.startBeat,
      args.lengthBeats,
    );
    return ok(
      {
        clipId: clip.id,
        takeLaneId: args.takeLaneId,
        startBeat: clip.startTime,
        endBeat: clip.endTime,
      },
      `Created a MIDI clip on the take lane from beat ${String(clip.startTime)} to ${String(clip.endTime)}. ` +
        'Add notes with live_set_notes using the returned clip reference.',
    );
  },
});
