/** `live_delete_device` (write, destructive): remove a device from its track. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { DeviceReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ deviceId: DeviceReference }).strict();

export const deleteDeviceTool = defineTool({
  name: 'live_delete_device',
  title: 'Delete device',
  description:
    'Delete one device from its track (a regular, return or main track). Devices inside rack chains cannot ' +
    'be addressed yet. One undo step (undo should bring it back in Live; not verified). The device reference and every parameter reference under it ' +
    'are stale afterwards. Returns { deletedDeviceId }.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: the second call finds a stale reference.
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    await bridge.deleteDevice(args.deviceId);
    return ok({ deletedDeviceId: args.deviceId }, 'Deleted the device.');
  },
});
