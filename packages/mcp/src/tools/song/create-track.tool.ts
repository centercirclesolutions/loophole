/**
 * Tool 8 — `live_create_track` (write).
 *
 * Add one empty MIDI or audio track at the end of the track list. One queued
 * transaction = one undo. Naming is a SEPARATE call: the SDK cannot
 * create-then-configure in one transaction, so the model renames the new track
 * with live_set_track_props afterwards.
 */

import { z } from 'zod';

import { runCreateTrack } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const inputSchema = z
  .object({
    kind: z.enum(['midi', 'audio']).describe('Track type to create'),
  })
  .strict();

export const createTrackTool = defineTool({
  name: 'live_create_track',
  title: 'Create track',
  description:
    'Create one empty MIDI or audio track. One undo step. Live places it after the currently selected track, ' +
    'or at the end when none is selected, and the position cannot be chosen or read beforehand, so use the ' +
    'returned reference and index, never a guessed position. The track is unnamed; to name it, call ' +
    'live_set_track_props with the returned track reference (the SDK cannot create and configure in a ' +
    'single undo step). Returns the new track reference, name, type, role and its index among regular tracks.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another track.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { value: track, index } = await runCreateTrack(bridge, args.kind);
    return ok(
      { ...track, index },
      `Created a ${track.kind} track. To name it, call ` +
        'live_set_track_props with the returned track reference.',
    );
  },
});
