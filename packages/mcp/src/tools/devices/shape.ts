/** The wire shape of a device listing, with rack chains windowed to fit the size cap. */

import type { DeviceSummary } from '@othmanadi/loophole-core';

/** Chains listed per rack unless the caller asks for another window. */
export const DEFAULT_CHAIN_LIMIT = 16;

export interface ChainWindow {
  readonly offset: number;
  readonly limit: number;
}

/** One device, with the chains of every rack below it cut to `window`. */
export function shapeDevice(device: DeviceSummary, window: ChainWindow): Record<string, unknown> {
  return {
    deviceId: device.id,
    name: device.name,
    type: device.type,
    parameterCount: device.parameterCount,
    ...(device.chainCount === undefined ? {} : { chainCount: device.chainCount }),
    ...(device.samplePath === undefined ? {} : { samplePath: device.samplePath }),
    ...(device.chainsTruncated === true ? { chainsTruncated: true } : {}),
    ...(device.chains === undefined
      ? {}
      : {
          chains: device.chains.slice(window.offset, window.offset + window.limit).map((chain) => ({
            chainId: chain.id,
            index: chain.index,
            ...(chain.receivingNote === undefined ? {} : { receivingNote: chain.receivingNote }),
            devices: chain.devices.map((inner) => shapeDevice(inner, window)),
          })),
        }),
  };
}

export interface FittedDevices {
  readonly devices: Record<string, unknown>[];
  /** The chain window actually used; its limit is smaller than asked when the list was shrunk. */
  readonly window: ChainWindow;
  /** True when the window was shrunk below the requested limit. */
  readonly shrunk: boolean;
}

/**
 * Shape a device list, halving the per-rack chain limit until the serialized list fits
 * `budgetBytes` (or the limit is 1). A listing without chains never shrinks.
 */
export function fitDevices(
  devices: readonly DeviceSummary[],
  requested: ChainWindow,
  budgetBytes: number,
): FittedDevices {
  let limit = requested.limit;
  for (;;) {
    const window = { offset: requested.offset, limit };
    const shaped = devices.map((device) => shapeDevice(device, window));
    if (limit <= 1 || JSON.stringify(shaped).length <= budgetBytes) {
      return { devices: shaped, window, shrunk: limit < requested.limit };
    }
    limit = Math.max(1, Math.floor(limit / 2));
  }
}
