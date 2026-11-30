/**
 * Tool 10 — `live_set_param` (write).
 *
 * Set one device parameter (a filter cutoff, a send level) to a value within the
 * parameter's own min..max, to a label of a quantized parameter, or back to its default. One queued transaction = one undo. The model obtains
 * a parameter reference from the `ableton://track/{reference}` resource or from
 * live_insert_device's output.
 */

import { z } from 'zod';

import { runSetParam } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ParameterReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    paramId: ParameterReference,
    value: z
      .number()
      .finite()
      .optional()
      .describe("Target value; must fall within the parameter's own min..max"),
    label: z
      .string()
      .min(1)
      .optional()
      .describe(
        'For a quantized parameter: one of its valueItems labels (e.g. "High-pass" on Auto Filter), matched ' +
          'case-insensitively. Read the labels with live_get_device_params.',
      ),
    reset: z
      .literal(true)
      .optional()
      .describe("Set true to write the parameter's defaultValue instead of a value or label"),
  })
  .strict();

export const setParamTool = defineTool({
  name: 'live_set_param',
  title: 'Set device parameter',
  description:
    "Set one device parameter reference. Give exactly one of: value (a number within the parameter's own " +
    'min..max), label (a valueItems label of a quantized parameter, such as a filter type), or reset: true ' +
    "(write the parameter's defaultValue). An unknown label returns the list of valid labels. One undo step. " +
    'Get a parameter reference from live_get_device_params, the matching ableton://track resource, or ' +
    'live_insert_device. Returns the parameter reference, value written, and its min / max.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const param = await runSetParam(bridge, args.paramId, args);
    return ok(
      param,
      `Set the referenced parameter to ${String(param.value)} (range ${String(param.min)}..${String(param.max)}).`,
    );
  },
});
