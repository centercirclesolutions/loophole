/**
 * `live_list_devices` (read).
 *
 * The top-level devices on one track, each with its device reference, name, type and
 * parameter count. Pass a device reference to `live_get_device_params` to see its
 * parameters. Rack chains are not listed yet.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ trackId: TrackReference }).strict();

export const listDevicesTool = defineTool({
  name: 'live_list_devices',
  title: 'List devices',
  description:
    'List the top-level devices on one current track reference, in chain order. Each entry has a device ' +
    'reference (deviceId), name, type (device / rack / drum-rack / simpler) and parameterCount. A VST3 or AU ' +
    'plugin is one device of type "device". Devices inside rack chains are not listed. Pass a deviceId to ' +
    'live_get_device_params to read its parameters.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (args, bridge) => {
    const devices = bridge.listDevices(args.trackId).map((device) => ({
      deviceId: device.id,
      name: device.name,
      type: device.type,
      parameterCount: device.parameterCount,
    }));
    return Promise.resolve(
      ok(
        { trackId: args.trackId, devices },
        `Track ${args.trackId}: ${String(devices.length)} device(s).`,
      ),
    );
  },
});
