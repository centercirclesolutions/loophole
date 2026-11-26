/**
 * `live_get_device_params` (read).
 *
 * One device and all its parameters, including `defaultValue` and, for a quantized
 * parameter, the `valueItems` labels. Per-device so a 41-parameter plugin stays well
 * under the response size cap.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { DeviceReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ deviceId: DeviceReference }).strict();

export const getDeviceParamsTool = defineTool({
  name: 'live_get_device_params',
  title: 'Get device parameters',
  description:
    'Read one device (from live_list_devices, including a device inside a rack chain, or from live_insert_device) and all its parameters. Each parameter has ' +
    'a parameter reference (paramId), name, current value, min, max, defaultValue and isQuantized; a quantized ' +
    'parameter also lists its valueItems labels (index = value). Pass a paramId to live_set_param.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const device = await bridge.getDeviceParams(args.deviceId);
    const params = device.parameters.map((param) => ({
      paramId: param.id,
      name: param.name,
      value: param.value,
      min: param.min,
      max: param.max,
      isQuantized: param.isQuantized,
      defaultValue: param.defaultValue,
      ...(param.valueItems === undefined ? {} : { valueItems: param.valueItems }),
    }));
    return ok(
      {
        deviceId: device.id,
        name: device.name,
        type: device.type,
        ...(device.samplePath === undefined ? {} : { samplePath: device.samplePath }),
        params,
      },
      `Device "${device.name}": ${String(params.length)} parameter(s).`,
    );
  },
});
