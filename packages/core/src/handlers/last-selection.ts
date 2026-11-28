/**
 * Resolve the stored "Send to Loophole" selection against the Set as it is now.
 *
 * Shared by the tool and tests. It only reads: it calls the bridge's lookups, never a
 * write, so it is not an undo step. Every reference is re-resolved on each call; one that
 * no longer resolves (deleted track, clip or scene) marks the whole selection `stale` with a
 * reason, and its entry carries `stale: true` and no name.
 */

import type { ClipEntryKind, DeviceType, TrackKind, TrackRole } from '../dtos.js';
import { isBridgeErrorOfCode } from '../errors.js';
import type { ChainId, ClipId, ClipSlotId, DeviceId, SceneId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import type { SelectionMenuScope, StoredSelection } from '../selection-store.js';

export interface SelectedTrack {
  readonly trackId: TrackId;
  readonly name: string | null;
  readonly kind: TrackKind | null;
  /** Present when the lane was a take lane (as it was at the click). */
  readonly takeLane?: { readonly index: number; readonly name: string };
  readonly stale: boolean;
}

export interface SelectedSlot {
  readonly slotId: ClipSlotId;
  readonly trackId: TrackId | null;
  readonly track: string | null;
  readonly trackKind: TrackKind | null;
  readonly sceneIndex: number | null;
  /** The clip in the slot now: null for an empty slot. */
  readonly clip: {
    readonly clipId: ClipId;
    readonly name: string;
    readonly kind: ClipEntryKind;
  } | null;
  readonly stale: boolean;
}

export interface SelectedClip {
  readonly clipId: ClipId;
  readonly name: string | null;
  readonly kind: ClipEntryKind | null;
  readonly location: 'session' | 'arrangement' | null;
  readonly startBeat: number | null;
  readonly endBeat: number | null;
  readonly sceneIndex: number | null;
  readonly stale: boolean;
}

export interface SelectedScene {
  readonly sceneId: SceneId;
  readonly name: string | null;
  readonly index: number | null;
  readonly stale: boolean;
}

/** A device the user pointed at: a Drum Rack or a Simpler, with where it sits. */
export interface SelectedDevice {
  readonly deviceId: DeviceId;
  readonly name: string | null;
  readonly type: DeviceType | null;
  readonly trackId: TrackId | null;
  readonly track: string | null;
  readonly trackRole: TrackRole | null;
  /** The rack chain the device sits in (a Drum Rack pad, for example), or null on the track itself. */
  readonly chainId: ChainId | null;
  readonly stale: boolean;
}

/**
 * A sample the user pointed at in a Simpler. The sample has no reference of its own: the
 * Simpler that holds it does, and `samplePath` is that Simpler's current sample.
 */
export interface SelectedSample {
  readonly deviceId: DeviceId;
  /** The Simpler that holds the sample. */
  readonly device: string | null;
  readonly samplePath: string | null;
  readonly trackId: TrackId | null;
  readonly track: string | null;
  readonly chainId: ChainId | null;
  readonly stale: boolean;
}

/** `sent: false`: nothing has been sent this session. */
export interface LastSelectionEmpty {
  readonly sent: false;
  readonly message: string;
}

export interface LastSelectionResult {
  readonly sent: true;
  readonly kind: StoredSelection['kind'];
  /** The menu the user right-clicked in, for example `MidiTrack.ArrangementSelection`. */
  readonly menuScope: SelectionMenuScope;
  readonly sequence: number;
  readonly sentAt: string;
  readonly ageSeconds: number;
  readonly stale: boolean;
  readonly staleReasons: readonly string[];
  readonly arrangement?: {
    readonly startBeat: number;
    readonly endBeat: number;
    readonly lengthBeats: number;
    readonly tracks: readonly SelectedTrack[];
    readonly unmappedLanes: number;
  };
  readonly clipSlots?: { readonly slots: readonly SelectedSlot[]; readonly unmappedSlots: number };
  readonly track?: SelectedTrack;
  readonly clip?: SelectedClip;
  readonly scene?: SelectedScene;
  readonly device?: SelectedDevice;
  readonly sample?: SelectedSample;
}

export const EMPTY_SELECTION_MESSAGE =
  'Nothing has been sent to Loophole yet. In Live, select the region, clips or tracks you mean, ' +
  'right-click, and choose "Send to Loophole". Then call this tool again.';

const isStale = (error: unknown): boolean => isBridgeErrorOfCode(error, 'STALE_REFERENCE');

/** Resolve a stored selection (or its absence) into the tool's result. */
export async function resolveLastSelection(
  bridge: LiveBridge,
  stored: StoredSelection | null,
  nowMs: number = Date.now(),
): Promise<LastSelectionEmpty | LastSelectionResult> {
  if (stored === null) return { sent: false, message: EMPTY_SELECTION_MESSAGE };

  const reasons: string[] = [];
  const base = {
    sent: true as const,
    kind: stored.kind,
    menuScope: stored.menuScope,
    sequence: stored.sequence,
    sentAt: new Date(stored.sentAtMs).toISOString(),
    ageSeconds: Math.max(0, Math.round((nowMs - stored.sentAtMs) / 100) / 10),
  };
  let body: Pick<
    LastSelectionResult,
    'arrangement' | 'clipSlots' | 'track' | 'clip' | 'scene' | 'device' | 'sample'
  >;

  switch (stored.kind) {
    case 'arrangement': {
      const tracks = stored.lanes.map((lane) => resolveTrack(bridge, lane.trackId, lane.takeLane));
      tracks.forEach((track) => {
        if (track.stale) reasons.push(`Track ${track.trackId} no longer exists.`);
      });
      if (stored.lanes.length === 0) reasons.push('The selection held no track lanes.');
      body = {
        arrangement: {
          startBeat: stored.startBeat,
          endBeat: stored.endBeat,
          lengthBeats: stored.endBeat - stored.startBeat,
          tracks,
          unmappedLanes: stored.unmappedLanes,
        },
      };
      break;
    }
    case 'clip-slots': {
      const slots = stored.slotIds.map((slotId) => resolveSlot(bridge, slotId));
      slots.forEach((slot) => {
        if (slot.stale) reasons.push(`Clip slot ${slot.slotId} no longer exists.`);
      });
      if (stored.slotIds.length === 0) reasons.push('The selection held no clip slots.');
      body = { clipSlots: { slots, unmappedSlots: stored.unmappedSlots } };
      break;
    }
    case 'track': {
      const track = resolveTrack(bridge, stored.trackId);
      if (track.stale) reasons.push(`Track ${track.trackId} no longer exists.`);
      body = { track };
      break;
    }
    case 'clip': {
      const clip = resolveClip(bridge, stored.clipId);
      if (clip.stale) reasons.push(`Clip ${clip.clipId} no longer exists.`);
      body = { clip };
      break;
    }
    case 'scene': {
      const scene = resolveScene(bridge, stored.sceneId);
      if (scene.stale) reasons.push(`Scene ${scene.sceneId} no longer exists.`);
      body = { scene };
      break;
    }
    case 'device': {
      const device = resolveDevice(bridge, stored.deviceId);
      if (device.stale) reasons.push(`Device ${device.deviceId} no longer exists.`);
      body = { device };
      break;
    }
    case 'sample': {
      const sample = resolveSample(bridge, stored.deviceId);
      if (sample.stale)
        reasons.push(`The Simpler ${sample.deviceId} holding the sample no longer exists.`);
      body = { sample };
      break;
    }
  }

  return { ...base, stale: reasons.length > 0, staleReasons: reasons, ...body };
}

function resolveTrack(
  bridge: LiveBridge,
  trackId: TrackId,
  takeLane?: { readonly index: number; readonly name: string },
): SelectedTrack {
  const lane = takeLane === undefined ? {} : { takeLane };
  try {
    const target = bridge.getTrackTarget(trackId);
    return { trackId: target.id, name: target.name, kind: target.kind, ...lane, stale: false };
  } catch (error) {
    if (!isStale(error)) throw error;
    return { trackId, name: null, kind: null, ...lane, stale: true };
  }
}

function resolveSlot(bridge: LiveBridge, slotId: ClipSlotId): SelectedSlot {
  try {
    const target = bridge.getSlotTarget(slotId);
    const track = bridge.getTrackTarget(target.trackId);
    const entry = bridge.listClips(target.trackId).find((clip) => clip.slotId === slotId);
    return {
      slotId,
      trackId: target.trackId,
      track: track.name,
      trackKind: target.trackKind,
      sceneIndex: entry?.sceneIndex ?? null,
      clip:
        entry === undefined || entry.kind === 'empty'
          ? null
          : { clipId: entry.id, name: entry.name, kind: entry.kind },
      stale: false,
    };
  } catch (error) {
    if (!isStale(error)) throw error;
    return {
      slotId,
      trackId: null,
      track: null,
      trackKind: null,
      sceneIndex: null,
      clip: null,
      stale: true,
    };
  }
}

function resolveClip(bridge: LiveBridge, clipId: ClipId): SelectedClip {
  try {
    const info = bridge.getClip(clipId);
    return {
      clipId,
      name: info.name,
      kind: info.kind,
      location: info.location,
      startBeat: info.startTime,
      endBeat: info.endTime,
      sceneIndex: info.sceneIndex ?? null,
      stale: false,
    };
  } catch (error) {
    if (!isStale(error)) throw error;
    return {
      clipId,
      name: null,
      kind: null,
      location: null,
      startBeat: null,
      endBeat: null,
      sceneIndex: null,
      stale: true,
    };
  }
}

function resolveScene(bridge: LiveBridge, sceneId: SceneId): SelectedScene {
  const scenes = bridge.listScenes();
  const index = scenes.findIndex((candidate) => candidate.id === sceneId);
  const scene = scenes[index];
  return scene === undefined
    ? { sceneId, name: null, index: null, stale: true }
    : { sceneId, name: scene.name, index, stale: false };
}

function resolveDevice(bridge: LiveBridge, deviceId: DeviceId): SelectedDevice {
  try {
    const target = bridge.getDeviceTarget(deviceId);
    return {
      deviceId,
      name: target.name,
      type: target.type,
      trackId: target.trackId,
      track: target.trackName,
      trackRole: target.trackRole,
      chainId: target.chainId,
      stale: false,
    };
  } catch (error) {
    if (!isStale(error)) throw error;
    return {
      deviceId,
      name: null,
      type: null,
      trackId: null,
      track: null,
      trackRole: null,
      chainId: null,
      stale: true,
    };
  }
}

function resolveSample(bridge: LiveBridge, deviceId: DeviceId): SelectedSample {
  try {
    const target = bridge.getDeviceTarget(deviceId);
    return {
      deviceId,
      device: target.name,
      samplePath: target.samplePath ?? null,
      trackId: target.trackId,
      track: target.trackName,
      chainId: target.chainId,
      stale: false,
    };
  } catch (error) {
    if (!isStale(error)) throw error;
    return {
      deviceId,
      device: null,
      samplePath: null,
      trackId: null,
      track: null,
      chainId: null,
      stale: true,
    };
  }
}
