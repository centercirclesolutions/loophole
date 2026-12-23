/**
 * `live_batch` (write).
 *
 * Apply several edits in one transaction. Each op has the same fields as its single
 * tool, plus an `op` name. Every op is validated first; if any fails, nothing is
 * written. Adding an op means adding it to the core `BATCH_OPS` table and to the
 * `opSchema` union below.
 */

import { z } from 'zod';

import { runBatch, type BatchOp } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { noteRewriteText } from '../../result/note-rewrites.js';
import { ok } from '../../result/ok.js';
import {
  ClipReference,
  CuePointReference,
  NoteSchema,
  ParameterReference,
  SceneReference,
  TrackReference,
} from '../../schemas/primitives.js';

const opSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('set_param'),
      paramId: ParameterReference,
      value: z.number().finite().optional().describe('Target value within the parameter range'),
      label: z.string().min(1).optional().describe('valueItems label of a quantized parameter'),
      reset: z.literal(true).optional().describe('Write the default value'),
    })
    .strict(),
  z.object({ op: z.literal('set_tempo'), bpm: z.number().finite().min(20).max(999) }).strict(),
  z
    .object({
      op: z.literal('set_track_props'),
      trackId: TrackReference,
      props: z
        .object({
          name: z.string().min(1).optional(),
          mute: z.boolean().optional(),
          solo: z.boolean().optional(),
          arm: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      op: z.literal('set_notes'),
      clipId: ClipReference,
      notes: z.array(NoteSchema).describe('Full replacement set of notes for the clip'),
    })
    .strict(),
  z
    .object({
      op: z.literal('set_mixer'),
      trackId: TrackReference,
      volume: z.number().finite().optional().describe('Volume in Live internal units'),
      panning: z.number().finite().optional().describe('Pan in Live internal units'),
      sends: z
        .array(
          z
            .object({
              index: z.number().int().min(0).describe('Send index, from 0'),
              value: z.number().finite().describe('Send level in Live internal units'),
            })
            .strict(),
        )
        .max(32)
        .optional()
        .describe('Send levels; each index at most once'),
    })
    .strict(),
  z
    .object({
      op: z.literal('set_clip_props'),
      clipId: ClipReference,
      props: z
        .object({
          name: z.string().min(1).optional().describe('New clip name'),
          color: z.number().int().min(0).max(0xffffff).optional().describe('Clip color, 0xRRGGBB'),
          muted: z.boolean().optional().describe('Mute the clip'),
          looping: z.boolean().optional().describe('Turn clip looping on or off'),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      op: z.literal('rename_scene'),
      sceneId: SceneReference,
      name: z.string().max(256).describe('New scene name'),
    })
    .strict(),
  z
    .object({
      op: z.literal('rename_cue_point'),
      cuePointId: CuePointReference,
      name: z.string().max(256).describe('New cue point name'),
    })
    .strict(),
  z.object({ op: z.literal('delete_clip'), clipId: ClipReference }).strict(),
]);

const inputSchema = z
  .object({
    ops: z
      .array(opSchema)
      .min(1)
      .max(64)
      .describe('The edits to apply, in order. Errors name an op by its zero-based index.'),
  })
  .strict();

export const batchTool = defineTool({
  name: 'live_batch',
  title: 'Apply several edits in one transaction',
  description:
    'Apply up to 64 edits in one transaction, in order. Each op is { op, ...the same fields as the single tool }: ' +
    'set_param (live_set_param: paramId plus one of value, label, reset), set_tempo (bpm), set_track_props ' +
    '(trackId, props), set_notes (clipId, notes), set_mixer (live_set_mixer: trackId plus volume, panning, ' +
    'sends), set_clip_props (clipId, props), rename_scene (sceneId, name), rename_cue_point (cuePointId, name) ' +
    'and delete_clip (clipId, destructive). Ops that create objects (tracks, clips, scenes, devices) are not ' +
    'allowed. Undo: two set_param edits in one batch were one undo step in Live; other op types are not ' +
    'verified, and Live records each track property written by set_track_props as its own undo step (proven for ' +
    'a single call), so a batch containing set_track_props can need several undos. Every op is validated ' +
    'before anything is written, so one bad op fails the whole batch with no change and the error names the ' +
    'op index (zero-based: the first op is index 0). A clip cannot be deleted twice in a batch, nor written to ' +
    'by another op of the same batch. If Live itself rejects a write after validation, the batch may be ' +
    'partly applied. Each set_notes clip is read back after the batch: Live 12.4.25 sometimes keeps the old ' +
    'notes without an error, and such a clip is written again by itself (one more undo step each, reported ' +
    'as noteRewrites and extraUndoSteps); if it still keeps them, the call fails with the rest of the batch ' +
    'applied. Returns { applied, results } in op order.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent as a whole: a delete_clip op fails stale on a repeat.
    idempotentHint: false,
    // A batch may contain delete_clip.
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    // Zod infers optional keys as `T | undefined`; the core BatchOp accepts that.
    const result = await runBatch(bridge, args.ops as readonly BatchOp[]);
    return ok(
      result,
      `Applied ${String(result.applied)} edit(s) in one transaction.${noteRewriteText(result)}`,
    );
  },
});
