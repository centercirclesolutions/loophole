/**
 * Checks that keep an instrument write from reaching Live when Live is known to refuse
 * it ("Failed to insert device", "Failed to duplicate device"). Proven in Live 12.4.25:
 * a MIDI track holds one instrument, and an instrument cannot be duplicated. Every check
 * runs before any file copy or write.
 */

import { badInput } from '../errors.js';
import type { DeviceId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { findInstrument, isInstrumentDevice } from '../transforms/instruments.js';

/**
 * Throw `BAD_INPUT` when the track's top-level chain already has an instrument. Only a
 * regular MIDI track is looked at; any other track is left to the caller's own role check
 * or to Live. `adding` names what was about to go in ("a Drum Rack").
 */
export async function assertTrackHasNoInstrument(
  bridge: LiveBridge,
  trackId: TrackId,
  adding: string,
): Promise<void> {
  const target = bridge.getTrackTarget(trackId);
  if (target.role !== 'track' || target.kind !== 'midi' || target.deviceCount === 0) return;
  const existing = findInstrument(bridge.listDevices(trackId, { includeChains: true }));
  if (existing === undefined) return;
  const replaceHint =
    existing.type === 'simpler'
      ? ` To swap the sample, call live_load_sample with deviceId ${existing.id}, or`
      : ' Use';
  throw badInput(
    `Track "${target.name}" already has an instrument, "${existing.name}" (deviceId ${existing.id}); ` +
      `a MIDI track holds one, so Live would refuse to add ${adding}.`,
    `${replaceHint} a new MIDI track (live_create_track) for the second instrument, or delete the existing one first (live_delete_device).`,
  );
}

/**
 * Throw `BAD_INPUT` when the device is an instrument: Live refuses to duplicate one.
 * Recognised by type, by built-in name, or as a rack named "Instrument Rack"; a renamed
 * rack or a plug-in is not recognised and is left to Live (`SDK_REJECTED`).
 */
export async function assertDeviceDuplicable(
  bridge: LiveBridge,
  deviceId: DeviceId,
): Promise<void> {
  const device = await bridge.getDeviceParams(deviceId);
  if (!isInstrumentDevice(device)) return;
  throw badInput(
    `Live cannot duplicate an instrument ("${device.name}"); duplicate the track instead with live_duplicate_track.`,
    'Effects (and effect racks) can be duplicated; an instrument, Instrument Rack or Drum Rack cannot.',
  );
}
