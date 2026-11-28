/**
 * `live_get_device_params` (read).
 *
 * One device and its parameters, including `defaultValue` and, for a quantized parameter,
 * the `valueItems` labels. Parameters come in pages that stay under the result size cap:
 * Operator's 195 parameters serialize to about 29 KB, over the 25 KB cap, and were cut
 * silently before paging (seen in Live 12.4.25 on 2026-11-28).
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { DeviceReference } from '../../schemas/primitives.js';

/** Serialized size one page of parameters may reach, well under the result size cap. */
const PAGE_BUDGET_BYTES = 18_000;

const inputSchema = z
  .object({
    deviceId: DeviceReference,
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Index of the first parameter to return (default 0)'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(512)
      .optional()
      .describe(
        'Most parameters to return (default: all that fit). The page may hold fewer to stay under the size cap.',
      ),
  })
  .strict();

export const getDeviceParamsTool = defineTool({
  name: 'live_get_device_params',
  title: 'Get device parameters',
  description:
    'Read one device (from live_list_devices, including a device inside a rack chain, or from live_insert_device) and its parameters. Each parameter has ' +
    'a parameter reference (paramId), name, current value, min, max, defaultValue and isQuantized; a quantized ' +
    'parameter also lists its valueItems labels (index = value). Parameters come in pages (offset and limit; a ' +
    'page also shrinks to stay under the result size cap, so a large device such as Operator takes two calls). ' +
    'The result has parameterCount (all of the device), offset, returned and nextOffset (null on the last page). ' +
    'Pass a paramId to live_set_param.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const device = await bridge.getDeviceParams(args.deviceId);
    const total = device.parameters.length;
    const offset = Math.min(args.offset ?? 0, total);
    const candidates = device.parameters
      .slice(offset, args.limit === undefined ? undefined : offset + args.limit)
      .map((param) => ({
        paramId: param.id,
        name: param.name,
        value: param.value,
        min: param.min,
        max: param.max,
        isQuantized: param.isQuantized,
        defaultValue: param.defaultValue,
        ...(param.valueItems === undefined ? {} : { valueItems: param.valueItems }),
      }));
    // Keep at least one parameter per page, then stop before the page outgrows the budget.
    const params: typeof candidates = [];
    let used = 0;
    for (const entry of candidates) {
      const size = JSON.stringify(entry).length + 1;
      if (params.length > 0 && used + size > PAGE_BUDGET_BYTES) break;
      used += size;
      params.push(entry);
    }
    const end = offset + params.length;
    const nextOffset = end < total ? end : null;
    const range =
      params.length === 0
        ? 'no parameters'
        : `parameters ${String(offset)}..${String(end - 1)} of ${String(total)}`;
    const next =
      nextOffset === null ? '' : ` More remain: call again with offset ${String(nextOffset)}.`;
    return ok(
      {
        deviceId: device.id,
        name: device.name,
        type: device.type,
        ...(device.samplePath === undefined ? {} : { samplePath: device.samplePath }),
        parameterCount: total,
        offset,
        returned: params.length,
        nextOffset,
        params,
      },
      `Device "${device.name}": ${range}.${next}`,
    );
  },
});
