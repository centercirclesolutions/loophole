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
import { ok } from '../../result/ok.js';
import {
  ClipReference,
  NoteSchema,
  ParameterReference,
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
    '(trackId, props) and set_notes (clipId, notes). Ops that create objects (tracks, clips, devices) are ' +
    'not allowed. Undo: two set_param edits in one batch were one undo step in Live; other op types are not ' +
    'verified, and Live records each track property written by set_track_props as its own undo step (proven for ' +
    'a single call), so a batch containing set_track_props can need several undos. Every op is validated ' +
    'before anything is written, so one bad op fails the whole batch with no change and the error names the ' +
    'op index (zero-based: the first op is index 0). If Live itself rejects a write after validation, the ' +
    'batch may be partly applied. Returns { applied, results } in op order.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    // Zod infers optional keys as `T | undefined`; the core BatchOp accepts that.
    const result = await runBatch(bridge, args.ops as readonly BatchOp[]);
    return ok(result, `Applied ${String(result.applied)} edit(s) in one transaction.`);
  },
});
