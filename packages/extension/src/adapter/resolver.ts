/** Fresh SDK-object resolution for opaque, session-scoped Loophole references. */

import {
  AudioTrack,
  type Chain,
  type Clip,
  type ClipSlot,
  type Device,
  type DeviceParameter,
  type ExtensionContext,
  MidiClip,
  MidiTrack,
  type Song,
  type TakeLane,
  type Track,
} from '@ableton-extensions/sdk';
import {
  type ChainId,
  type ClipId,
  type ClipSlotId,
  type DeviceId,
  staleReference,
  unsupported,
  type ParamId,
  type TakeLaneId,
  type TrackId,
  type TrackKind,
  type TrackRole,
  wrongType,
} from '@othmanadi/loophole-core';
import {
  ReferenceService,
  descendLocator,
  trackLocatorKey,
  walkChains,
  walkDeviceTree,
} from './reference-service.js';

/** The API version the extension pins in `initialize`. */
export type V = '1.0.0';

export interface ResolvedClip {
  readonly clip: Clip<V>;
  readonly location: 'session' | 'arrangement';
  readonly slotId?: ClipSlotId;
  readonly sceneIndex?: number;
  /** Set when the clip was found on a take lane (and not in the track's `arrangementClips`). */
  readonly takeLane?: TakeLane<V>;
}

export type ResolvedClipForDelete =
  | { readonly kind: 'session'; readonly slot: ClipSlot<V> }
  | { readonly kind: 'arrangement'; readonly track: Track<V>; readonly clip: Clip<V> };

/**
 * Resolves references through the session-owned registry, then derives transient array
 * positions only for local SDK operations and issuing response references. Positions
 * are never parsed from or sent over a Loophole reference.
 */
export class Resolver {
  readonly #context: ExtensionContext<V>;
  readonly #references: ReferenceService;

  constructor(context: ExtensionContext<V>, references: ReferenceService) {
    this.#context = context;
    this.#references = references;
  }

  get song(): Song<V> {
    return this.#context.application.song;
  }

  /**
   * Resolve a track of ANY role. `index` is the position within its own group (regular
   * tracks, return tracks, or 0 for the main track) and `key` is the private locator key
   * to pass to the reference service when issuing references under this track.
   */
  resolveAnyTrack(id: TrackId): { track: Track<V>; role: TrackRole; index: number; key: number } {
    const track = this.#references.resolveTrack(id) as Track<V>;
    const regular = this.#indexOf(this.song.tracks, track);
    if (regular >= 0) return { track, role: 'track', index: regular, key: regular };
    const returned = this.#indexOf(this.song.returnTracks, track);
    if (returned >= 0) {
      return { track, role: 'return', index: returned, key: trackLocatorKey('return', returned) };
    }
    const main = this.song.mainTrack;
    if (main === track && main.handle.id === track.handle.id) {
      return { track, role: 'main', index: 0, key: trackLocatorKey('main', 0) };
    }
    throw staleReference(id);
  }

  /** Resolve a REGULAR track; a return or main reference is `WRONG_TYPE`. */
  resolveTrack(id: TrackId): { track: Track<V>; index: number } {
    const { track, role, index } = this.resolveAnyTrack(id);
    if (role !== 'track') throw wrongType(id, 'regular track');
    return { track, index };
  }

  resolveTrackOfKind(id: TrackId, kind: 'midi'): { track: MidiTrack<V>; index: number };
  resolveTrackOfKind(id: TrackId, kind: 'audio'): { track: AudioTrack<V>; index: number };
  resolveTrackOfKind(
    id: TrackId,
    kind: TrackKind,
  ): { track: MidiTrack<V> | AudioTrack<V>; index: number } {
    const { track, index } = this.resolveTrack(id);
    if (kind === 'midi') {
      if (!(track instanceof MidiTrack)) throw wrongType(id, 'MIDI track');
      return { track, index };
    }
    if (!(track instanceof AudioTrack)) throw wrongType(id, 'audio track');
    return { track, index };
  }

  resolveSlot(id: ClipSlotId): {
    track: Track<V>;
    trackIndex: number;
    slot: ClipSlot<V>;
    slotIndex: number;
  } {
    const slot = this.#references.resolveClipSlot(id) as ClipSlot<V>;
    for (const [trackIndex, track] of this.song.tracks.entries()) {
      const slotIndex = this.#indexOf(track.clipSlots, slot);
      if (slotIndex >= 0) return { track, trackIndex, slot, slotIndex };
    }
    throw staleReference(id);
  }

  resolveClip(id: ClipId): ResolvedClip {
    const clip = this.#references.resolveClip(id) as Clip<V>;
    for (const [trackIndex, track] of this.song.tracks.entries()) {
      for (const [sceneIndex, slot] of track.clipSlots.entries()) {
        if (slot.clip === clip && slot.clip.handle.id === clip.handle.id) {
          return {
            clip,
            location: 'session',
            slotId: this.#references.issueClipSlot(slot, trackIndex, sceneIndex),
            sceneIndex,
          };
        }
      }
      if (this.#indexOf(track.arrangementClips, clip) >= 0)
        return { clip, location: 'arrangement' };
    }
    // A take lane clip. Whether Live also lists it in `arrangementClips` is not proven, so
    // every Arrangement list is checked first and the lanes only when they all miss.
    for (const track of this.song.tracks) {
      for (const takeLane of track.takeLanes) {
        if (this.#indexOf(takeLane.clips, clip) >= 0) {
          return { clip, location: 'arrangement', takeLane };
        }
      }
    }
    throw staleReference(id);
  }

  /** Resolve a take lane with its regular track and both positions. */
  resolveTakeLane(id: TakeLaneId): {
    lane: TakeLane<V>;
    track: Track<V>;
    trackIndex: number;
    laneIndex: number;
  } {
    const lane = this.#references.resolveTakeLane(id) as TakeLane<V>;
    for (const [trackIndex, track] of this.song.tracks.entries()) {
      const laneIndex = this.#indexOf(track.takeLanes, lane);
      if (laneIndex >= 0) return { lane, track, trackIndex, laneIndex };
    }
    throw staleReference(id);
  }

  resolveClipForDelete(id: ClipId): ResolvedClipForDelete {
    const resolved = this.resolveClip(id);
    if (resolved.location === 'session') {
      const slotId = resolved.slotId;
      if (slotId === undefined) throw staleReference(id);
      return { kind: 'session', slot: this.resolveSlot(slotId).slot };
    }
    if (resolved.takeLane !== undefined) {
      // Proven in Live 12.4.25: Track.deleteClip reports success and leaves a take lane clip
      // in place, and no SDK member removes one (TakeLane has no delete). Refuse up front.
      throw unsupported(
        'A clip on a take lane cannot be deleted through the SDK: Track.deleteClip leaves it in place (proven in Live 12.4.25) and the SDK has no other way to remove a lane clip.',
        'Delete the clip in Live, or leave it; live_list_take_lanes shows what is on the lane.',
      );
    }
    for (const track of this.song.tracks) {
      if (this.#indexOf(track.arrangementClips, resolved.clip) >= 0) {
        return { kind: 'arrangement', track, clip: resolved.clip };
      }
    }
    throw staleReference(id);
  }

  asMidiClip(id: ClipId, clip: Clip<V>): MidiClip<V> {
    if (!(clip instanceof MidiClip)) throw wrongType(id, 'MIDI clip');
    return clip;
  }

  /**
   * Resolve a device to itself and its container, anywhere in a rack tree. The container
   * is the track whose device list holds it, or the rack chain that does; both have
   * `deleteDevice`, `duplicateDevice` and `insertDevice`. `locator` is the private locator
   * to issue references under this device with. `trackIndex` is the locator key of the
   * track (or of the track the rack tree hangs off) and `deviceIndex` the device's index
   * in its container.
   */
  resolveDevice(id: DeviceId): {
    device: Device<V>;
    container: Track<V> | Chain<V>;
    track: Track<V>;
    locator: readonly number[];
    trackIndex: number;
    deviceIndex: number;
  } {
    const device = this.#references.resolveDevice(id) as Device<V>;
    const quick = this.#quickDevice(id, device);
    if (quick !== undefined) return quick;
    for (const { track, key } of this.#allTrackGroups()) {
      for (const found of walkDeviceTree(track.devices, [key])) {
        if (found.device === device && found.device.handle.id === device.handle.id) {
          return {
            device,
            container: (found.chain as unknown as Chain<V> | null) ?? track,
            track,
            locator: found.locator,
            trackIndex: key,
            deviceIndex: found.locator[found.locator.length - 1]!,
          };
        }
      }
    }
    throw staleReference(id);
  }

  /** Resolve a rack chain to itself, its rack and its private locator. */
  resolveChain(id: ChainId): {
    chain: Chain<V>;
    rack: Device<V>;
    locator: readonly number[];
    track: Track<V>;
    role: TrackRole;
  } {
    const chain = this.#references.resolveChain(id) as Chain<V>;
    const quick = this.#quickChain(id, chain);
    if (quick !== undefined) return quick;
    for (const { track, key, role } of this.#allTrackGroups()) {
      for (const found of walkChains(track.devices, [key])) {
        if (found.chain === chain && found.chain.handle.id === chain.handle.id) {
          return {
            chain,
            rack: found.rack as unknown as Device<V>,
            locator: found.locator,
            track,
            role,
          };
        }
      }
    }
    throw staleReference(id);
  }

  /**
   * The reference service has just confirmed the device and holds its locator. Follow that
   * locator instead of walking every device of the Set; the identity check is repeated here
   * so a wrong locator can only cost the walk, never a wrong answer.
   */
  #quickDevice(id: DeviceId, device: Device<V>): ReturnType<Resolver['resolveDevice']> | undefined {
    const locator = this.#references.locatorOf(id);
    const group = this.#groupOf(locator);
    if (locator === undefined || group === undefined) return undefined;
    const at = descendLocator(group.track.devices as never, locator.slice(1));
    if (at === undefined || at.device !== (device as never)) return undefined;
    if (at.device.handle.id !== device.handle.id) return undefined;
    return {
      device,
      container: (at.chain as unknown as Chain<V> | null) ?? group.track,
      track: group.track,
      locator,
      trackIndex: group.key,
      deviceIndex: locator[locator.length - 1]!,
    };
  }

  #quickChain(id: ChainId, chain: Chain<V>): ReturnType<Resolver['resolveChain']> | undefined {
    const locator = this.#references.locatorOf(id);
    const group = this.#groupOf(locator);
    if (locator === undefined || group === undefined) return undefined;
    const at = descendLocator(group.track.devices as never, locator.slice(1, -1));
    // A chain locator is a device locator plus the chain index.
    const found = at?.device.chains?.[locator[locator.length - 1]!];
    if (at === undefined || found === undefined || found !== (chain as never)) return undefined;
    if (found.handle.id !== chain.handle.id) return undefined;
    return {
      chain,
      rack: at.device as unknown as Device<V>,
      locator,
      track: group.track,
      role: group.role,
    };
  }

  #groupOf(
    locator: readonly number[] | undefined,
  ): { track: Track<V>; key: number; role: TrackRole } | undefined {
    if (locator === undefined) return undefined;
    return this.#allTrackGroups().find((group) => group.key === locator[0]);
  }

  #allTrackGroups(): { track: Track<V>; key: number; role: TrackRole }[] {
    return [
      ...this.song.tracks.map((track, index) => ({ track, key: index, role: 'track' as const })),
      ...this.song.returnTracks.map((track, index) => ({
        track,
        key: trackLocatorKey('return', index),
        role: 'return' as const,
      })),
      { track: this.song.mainTrack, key: trackLocatorKey('main', 0), role: 'main' as const },
    ];
  }

  resolveParam(id: ParamId): DeviceParameter<V> {
    return this.#references.resolveParameter(id) as DeviceParameter<V>;
  }

  #indexOf<T extends { readonly handle: { readonly id: bigint } }>(
    objects: readonly T[],
    target: T,
  ): number {
    return objects.findIndex(
      (object) => object === target && object.handle.id === target.handle.id,
    );
  }
}
