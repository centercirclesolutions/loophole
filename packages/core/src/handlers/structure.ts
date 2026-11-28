/**
 * Handlers behind the song-structure tools (tracks, scenes). Each wraps one bridge write
 * and adds what the bridge result cannot say by itself: where in its list the new object
 * landed. Positions are reported because creation order is not controllable in Live
 * (a new track goes after the selected track), so the caller must see where it went.
 */

import type { DeviceInfo, DeviceSummary, SceneInfo, TrackInfo } from '../dtos.js';
import { badInput, staleReference } from '../errors.js';
import type { DeviceId, SceneId, TrackId } from '../ids.js';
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
  return bridge.insertDevice(trackId, deviceName, index);
}
