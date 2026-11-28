/**
 * Handlers behind the song-structure tools (tracks, scenes). Each wraps one bridge write
 * and adds what the bridge result cannot say by itself: where in its list the new object
 * landed. Positions are reported because creation order is not controllable in Live
 * (a new track goes after the selected track), so the caller must see where it went.
 */

import type { DeviceInfo, DeviceSummary, SceneInfo, TrackInfo } from '../dtos.js';
import {
  badInput,
  isBridgeErrorOfCode,
  sdkRejected,
  staleReference,
  withArticle,
  wrongType,
} from '../errors.js';
import type { ChainId, DeviceId, SceneId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { isInstrumentName } from '../transforms/instruments.js';
import { assertDeviceDuplicable, assertTrackHasNoInstrument } from './instrument-guard.js';

/**
 * Throw `BAD_INPUT` unless `index` is an integer from -1 (append) to `sceneCount` (one
 * past the last scene). Pure; the fake and the adapter both call it before writing.
 */
export function assertValidSceneIndex(index: number, sceneCount: number): void {
  if (!Number.isInteger(index) || index < -1 || index > sceneCount) {
    throw badInput(
      `Scene index ${String(index)} must be an integer from -1 (append) to ${String(sceneCount)}.`,
      'Use -1 to add the scene at the end.',
    );
  }
}

/** A new track or scene together with its position in the list it joined. */
export interface Placed<T> {
  readonly value: T;
  /** Zero-based position among regular tracks, or among scenes. */
  readonly index: number;
}

function positionOfTrack(bridge: LiveBridge, id: TrackId): number {
  const index = bridge.listTracks().findIndex((track) => track.id === id);
  if (index < 0) throw staleReference(id);
  return index;
}

function positionOfScene(bridge: LiveBridge, id: SceneId): number {
  const index = bridge.listScenes().findIndex((scene) => scene.id === id);
  if (index < 0) throw staleReference(id);
  return index;
}

/** Create a track and report its actual position among regular tracks. */
export async function runCreateTrack(
  bridge: LiveBridge,
  kind: 'midi' | 'audio',
): Promise<Placed<TrackInfo>> {
  const track = await bridge.createTrack(kind);
  return { value: track, index: positionOfTrack(bridge, track.id) };
}

/** Duplicate a track and report where the copy landed. */
export async function runDuplicateTrack(
  bridge: LiveBridge,
  trackId: TrackId,
): Promise<Placed<TrackInfo>> {
  const track = await bridge.duplicateTrack(trackId);
  return { value: track, index: positionOfTrack(bridge, track.id) };
}

/** Create a scene (`-1` appends) and report its actual position. */
export async function runCreateScene(
  bridge: LiveBridge,
  index: number,
): Promise<Placed<SceneInfo>> {
  const scene = await bridge.createScene(index);
  return { value: scene, index: positionOfScene(bridge, scene.id) };
}

/** Duplicate a scene and report where the copy landed. */
export async function runDuplicateScene(
  bridge: LiveBridge,
  sceneId: SceneId,
): Promise<Placed<SceneInfo>> {
  const scene = await bridge.duplicateScene(sceneId);
  return { value: scene, index: positionOfScene(bridge, scene.id) };
}

/** Duplicate a device, after refusing an instrument that Live would refuse. */
export async function runDuplicateDevice(
  bridge: LiveBridge,
  deviceId: DeviceId,
): Promise<DeviceSummary> {
  await assertDeviceDuplicable(bridge, deviceId);
  return bridge.duplicateDevice(deviceId);
}

/** Live's message when it refuses a device insert. */
const LIVE_INSERT_REFUSAL = 'Failed to insert device';

/**
 * The refusals seen in Live 12.4.25b2 (2026-11-27) for an insert on a track and in a rack
 * chain: an audio effect placed before the instrument, and a second instrument. Live only
 * says "Failed to insert device", so the hint names both.
 */
export const INSERT_REFUSAL_HINT =
  'Live refuses an audio effect placed before the instrument, and a second instrument on one MIDI track ' +
  'or in one rack chain (both seen in Live 12.4.25b2). Put an audio effect after the instrument ' +
  '(live_list_devices shows the order), and a second instrument on another track or chain.';

/** Add the known reasons to Live's bare "Failed to insert device"; other errors pass through. */
async function explainInsertRefusal(write: Promise<DeviceInfo>): Promise<DeviceInfo> {
  try {
    return await write;
  } catch (error) {
    if (isBridgeErrorOfCode(error, 'SDK_REJECTED') && error.message.includes(LIVE_INSERT_REFUSAL)) {
      throw sdkRejected(error.message, INSERT_REFUSAL_HINT);
    }
    throw error;
  }
}

/** Insert a built-in device on a track, after refusing a second instrument on a MIDI track. */
export async function runInsertDevice(
  bridge: LiveBridge,
  trackId: TrackId,
  deviceName: string,
  index: number,
): Promise<DeviceInfo> {
  if (isInstrumentName(deviceName)) {
    await assertTrackHasNoInstrument(bridge, trackId, `"${deviceName}"`);
  }
  return explainInsertRefusal(bridge.insertDevice(trackId, deviceName, index));
}

/**
 * Insert a built-in device into a rack chain (a Drum Rack pad, or a chain of an Instrument
 * or Effect Rack), after the checks that need no Live: an instrument only goes into a chain
 * of a rack on a regular MIDI track, and the index must be within the chain. A second
 * instrument in the chain and an audio effect before the instrument are refused by Live
 * (proven 2026-11-27) and come back with {@link INSERT_REFUSAL_HINT}.
 */
export async function runInsertChainDevice(
  bridge: LiveBridge,
  chainId: ChainId,
  deviceName: string,
  index: number,
): Promise<DeviceInfo> {
  const target = bridge.getChainTarget(chainId);
  if (
    isInstrumentName(deviceName) &&
    (target.trackRole !== 'track' || target.trackKind !== 'midi')
  ) {
    const where =
      target.trackRole === 'track'
        ? withArticle(`${target.trackKind} track`)
        : `the ${target.trackRole} track`;
    throw wrongType(
      chainId,
      'chain of a rack on a MIDI track',
      `"${deviceName}" is an instrument; this chain sits on ${where}.`,
    );
  }
  if (Number.isInteger(index) && index > target.deviceCount) {
    throw badInput(
      `Device index ${String(index)} is past the end of the chain, which has ${String(target.deviceCount)} device(s).`,
      `Use an index from 0 to ${String(target.deviceCount)}.`,
    );
  }
  return explainInsertRefusal(bridge.insertChainDevice(chainId, deviceName, index));
}
