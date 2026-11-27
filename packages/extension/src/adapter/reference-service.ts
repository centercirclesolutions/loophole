/**
 * Host-local opaque reference registry. SDK handles stay here: callers receive only a
 * bounded `lhref_*` token and every use re-resolves the live object before acting.
 */
import { randomBytes } from 'node:crypto';
import { isBridgeError, sdkRejected, staleReference, wrongType } from '@othmanadi/loophole-core';
import type {
  ChainId,
  ClipId,
  ClipSlotId,
  CuePointId,
  DeviceId,
  ParamId,
  SceneId,
  TakeLaneId,
  TrackId,
} from '@othmanadi/loophole-core';
type ReferenceKind =
  | 'track'
  | 'scene'
  | 'cue-point'
  | 'clip-slot'
  | 'clip'
  | 'device'
  | 'chain'
  | 'parameter'
  | 'take-lane';
type AnyReference =
  TrackId | SceneId | CuePointId | ClipSlotId | ClipId | DeviceId | ChainId | ParamId | TakeLaneId;
type Entry = {
  readonly kind: ReferenceKind;
  readonly fingerprint: bigint;
  /** Original SDK object instance; never exposed outside this host-local registry. */
  readonly object: HandleBacked;
  locator: readonly number[];
};
type HandleBacked = { readonly handle: { readonly id: bigint } };
type ClipSlotNode = HandleBacked & { readonly clip: HandleBacked | null };
type DeviceNode = HandleBacked & {
  readonly parameters: readonly HandleBacked[];
  /** Present only on a rack device (the SDK's `RackDevice.chains`). */
  readonly chains?: readonly ChainNode[];
};
type ChainNode = HandleBacked & {
  readonly devices: readonly DeviceNode[];
  readonly mixer: {
    readonly volume: HandleBacked;
    readonly panning: HandleBacked;
    readonly sends: readonly HandleBacked[];
  };
};

/** A device found by {@link walkDeviceTree}: where it sits, as a private locator. */
export interface WalkedDevice {
  readonly device: DeviceNode;
  readonly locator: readonly number[];
  /** The chain whose device list holds it, or null for a device directly on a track. */
  readonly chain: ChainNode | null;
}

/** A chain found by {@link walkChains}. */
export interface WalkedChain {
  readonly chain: ChainNode;
  readonly locator: readonly number[];
  readonly rack: DeviceNode;
}

/**
 * Follow a private locator below a track straight to its device or chain, without walking
 * the Set. `rest` is the locator minus the track key: device index, then chain index and
 * device index for each level down. An odd-length `rest` ends at a device, an even-length
 * one at a chain. Returns undefined when the path no longer exists (the caller then falls
 * back to the full walk, which also decides STALE_REFERENCE). The result is only a
 * candidate: the caller still checks object identity and handle fingerprint.
 */
export function descendLocator(
  devices: readonly DeviceNode[],
  rest: readonly number[],
): { device: DeviceNode; chain: ChainNode | null; rack: DeviceNode | null } | undefined {
  let list = devices;
  let device: DeviceNode | undefined;
  let chain: ChainNode | null = null;
  let rack: DeviceNode | null = null;
  for (const [step, at] of rest.entries()) {
    if (step % 2 === 0) {
      device = list[at];
      if (device === undefined) return undefined;
    } else {
      const next: ChainNode | undefined = device?.chains?.[at];
      if (next === undefined) return undefined;
      chain = next;
      rack = device ?? null;
      list = next.devices;
    }
  }
  return device === undefined ? undefined : { device, chain, rack };
}

/**
 * Every device in a device list and in every rack chain below it, depth first, each with a
 * private locator (`base` plus the device index, then chain index and device index for each
 * level down). Duck-typed on `chains`, so a non-rack device is a leaf. The locator is never
 * sent over the wire: references resolve by object identity and handle fingerprint.
 */
export function* walkDeviceTree(
  devices: readonly DeviceNode[],
  base: readonly number[],
  chain: ChainNode | null = null,
): Generator<WalkedDevice> {
  for (const [index, device] of devices.entries()) {
    const locator = [...base, index];
    yield { device, locator, chain };
    for (const [chainIndex, inner] of (device.chains ?? []).entries()) {
      yield* walkDeviceTree(inner.devices, [...locator, chainIndex], inner);
    }
  }
}

/** Every rack chain below a device list, depth first, with the rack that owns it. */
export function* walkChains(
  devices: readonly DeviceNode[],
  base: readonly number[],
): Generator<WalkedChain> {
  for (const [index, device] of devices.entries()) {
    const locator = [...base, index];
    for (const [chainIndex, chain] of (device.chains ?? []).entries()) {
      const chainLocator = [...locator, chainIndex];
      yield { chain, locator: chainLocator, rack: device };
      yield* walkChains(chain.devices, chainLocator);
    }
  }
}
/** One take lane of a track: a list of clips. */
type TakeLaneNode = HandleBacked & { readonly clips: readonly HandleBacked[] };
type TrackNode = HandleBacked & {
  readonly clipSlots: readonly ClipSlotNode[];
  readonly arrangementClips: readonly HandleBacked[];
  /** Optional so a minimal test double without take lanes still works. */
  readonly takeLanes?: readonly TakeLaneNode[];
  readonly devices: readonly DeviceNode[];
  /** `panning` and `sends` are always present in the SDK; optional here so a minimal test double works. */
  readonly mixer: {
    readonly volume: HandleBacked;
    readonly panning?: HandleBacked;
    readonly sends?: readonly HandleBacked[];
  };
};
/** Which group of the Set a track belongs to; mirrors core's `TrackRole`. */
export type TrackGroup = 'track' | 'return' | 'main';
type SongNode = {
  readonly tracks: readonly TrackNode[];
  /** Return and main tracks are always present in the SDK; optional so a minimal test double works. */
  readonly returnTracks?: readonly TrackNode[];
  readonly mainTrack?: TrackNode;
  readonly scenes: readonly HandleBacked[];
  readonly cuePoints: readonly HandleBacked[];
};
type ReferenceContext = { readonly application: { readonly song: SongNode } };
type Located = { readonly object: HandleBacked; readonly locator: readonly number[] };

const PREFIX: Record<ReferenceKind, string> = {
  track: 'lhref_trk',
  scene: 'lhref_scn',
  'cue-point': 'lhref_cue',
  'clip-slot': 'lhref_slot',
  clip: 'lhref_clip',
  device: 'lhref_dev',
  chain: 'lhref_chn',
  parameter: 'lhref_param',
  'take-lane': 'lhref_lane',
};
/**
 * A private number that stands in for "which track" in a locator: the index for a regular
 * track, a large offset for a return track, and a fixed value for the main track. It is
 * never sent over the wire and never parsed back; only the handle identity resolves a
 * reference.
 */
export function trackLocatorKey(role: TrackGroup, index: number): number {
  if (role === 'return') return 10_000 + index;
  if (role === 'main') return 20_000;
  return index;
}

const MAX_REFERENCES = 4096;
const MAX_LIFETIME_ISSUANCES = 65_536;
const MAX_TOKEN_ATTEMPTS = 32;

export interface ReferenceServiceOptions {
  /** Active reference bound. Least-recently used entries are evicted first. */
  readonly maxEntries?: number;
  /** Session-lifetime bound, which also bounds the permanently retired token set. */
  readonly maxLifetimeIssuances?: number;
  /** Injectable source used by tests; returns only the unprefixed base64url token. */
  readonly nextToken?: () => string;
}

/**
 * A single instance belongs to the extension session and is shared by commands and the
 * MCP bridge. Entries are evicted LRU; issued tokens are permanently retired for the
 * extension session, so an old capability can never be replayed for a new object.
 */
export class ReferenceService {
  readonly #context: ReferenceContext;
  readonly #entries = new Map<string, Entry>();
  readonly #dedupe = new WeakMap<HandleBacked, Map<ReferenceKind, string>>();
  readonly #retiredTokens = new Set<string>();
  readonly #maxEntries: number;
  readonly #maxLifetimeIssuances: number;
  readonly #nextToken: () => string;
  #issuedCount = 0;

  constructor(context: ReferenceContext, options: ReferenceServiceOptions = {}) {
    this.#context = context;
    this.#maxEntries = options.maxEntries ?? MAX_REFERENCES;
    this.#maxLifetimeIssuances = options.maxLifetimeIssuances ?? MAX_LIFETIME_ISSUANCES;
    this.#nextToken = options.nextToken ?? (() => randomBytes(12).toString('base64url'));
    if (!Number.isInteger(this.#maxEntries) || this.#maxEntries < 1) {
      throw new RangeError('maxEntries must be a positive integer.');
    }
    if (!Number.isInteger(this.#maxLifetimeIssuances) || this.#maxLifetimeIssuances < 1) {
      throw new RangeError('maxLifetimeIssuances must be a positive integer.');
    }
  }

  issueTrack(track: HandleBacked, index: number, role: TrackGroup = 'track'): TrackId {
    return this.#issue('track', track, [trackLocatorKey(role, index)]) as TrackId;
  }

  issueScene(scene: HandleBacked, index: number): SceneId {
    return this.#issue('scene', scene, [index]) as SceneId;
  }

  issueCuePoint(cue: HandleBacked, index: number): CuePointId {
    return this.#issue('cue-point', cue, [index]) as CuePointId;
  }

  issueClipSlot(slot: HandleBacked, track: number, index: number): ClipSlotId {
    return this.#issue('clip-slot', slot, [track, index]) as ClipSlotId;
  }

  issueClip(clip: HandleBacked, track: number, index: number): ClipId {
    return this.#issue('clip', clip, [track, index]) as ClipId;
  }

  /** A take lane of regular track `track`, at index `index` of its `takeLanes`. */
  issueTakeLane(lane: HandleBacked, track: number, index: number): TakeLaneId {
    return this.#issue('take-lane', lane, [track, index]) as TakeLaneId;
  }

  /**
   * A clip on a take lane. The locator ends in 2 where an Arrangement clip's ends in 1 and
   * a Session clip's in 0; `clip` is the clip's index in `TakeLane.clips` (-1 for a clip just
   * created, rebased on the first resolve).
   */
  issueTakeLaneClip(clip: HandleBacked, track: number, lane: number, index: number): ClipId {
    return this.#issue('clip', clip, [track, lane, index, 2]) as ClipId;
  }

  issueDevice(device: HandleBacked, track: number, index: number): DeviceId {
    return this.#issue('device', device, [track, index]) as DeviceId;
  }

  /** A device anywhere in a rack tree; `locator` comes from {@link walkDeviceTree}. */
  issueDeviceAt(device: HandleBacked, locator: readonly number[]): DeviceId {
    return this.#issue('device', device, locator) as DeviceId;
  }

  issueParameter(param: HandleBacked, track: number, device: number, index: number): ParamId {
    return this.#issue('parameter', param, [track, device, index]) as ParamId;
  }

  /** A parameter of the device at `deviceLocator` (any depth), at parameter `index`. */
  issueParameterAt(param: HandleBacked, deviceLocator: readonly number[], index: number): ParamId {
    return this.#issue('parameter', param, [...deviceLocator, index]) as ParamId;
  }

  /** A rack chain; `locator` comes from {@link walkChains}. */
  issueChain(chain: HandleBacked, locator: readonly number[]): ChainId {
    return this.#issue('chain', chain, locator) as ChainId;
  }

  issueChainVolume(param: HandleBacked, chainLocator: readonly number[]): ParamId {
    return this.#issue('parameter', param, [...chainLocator, -1, 0]) as ParamId;
  }

  issueChainPanning(param: HandleBacked, chainLocator: readonly number[]): ParamId {
    return this.#issue('parameter', param, [...chainLocator, -2, 0]) as ParamId;
  }

  issueChainSend(param: HandleBacked, chainLocator: readonly number[], sendIndex: number): ParamId {
    return this.#issue('parameter', param, [...chainLocator, -3, sendIndex]) as ParamId;
  }

  /** `track` is a {@link trackLocatorKey}. */
  issueMixerVolume(param: HandleBacked, track: number): ParamId {
    return this.#issue('parameter', param, [track, -1, 0]) as ParamId;
  }

  issueMixerPanning(param: HandleBacked, track: number): ParamId {
    return this.#issue('parameter', param, [track, -2, 0]) as ParamId;
  }

  issueMixerSend(param: HandleBacked, track: number, sendIndex: number): ParamId {
    return this.#issue('parameter', param, [track, -3, sendIndex]) as ParamId;
  }

  /** Resolve a track of any role: regular, return or main. */
  resolveTrack(ref: TrackId): HandleBacked {
    return this.#resolve(ref, 'track', () =>
      this.#allTracks().map(({ track, key }) => ({ object: track, locator: [key] })),
    );
  }

  /** Every track of the Set with its locator key: regular, then returns, then main. */
  #allTracks(): { track: TrackNode; key: number }[] {
    const song = this.#context.application.song;
    return [
      ...song.tracks.map((track, index) => ({ track, key: trackLocatorKey('track', index) })),
      ...(song.returnTracks ?? []).map((track, index) => ({
        track,
        key: trackLocatorKey('return', index),
      })),
      ...(song.mainTrack === undefined
        ? []
        : [{ track: song.mainTrack, key: trackLocatorKey('main', 0) }]),
    ];
  }

  resolveScene(ref: SceneId): HandleBacked {
    return this.#resolve(ref, 'scene', () =>
      this.#context.application.song.scenes.map((object, index) => ({ object, locator: [index] })),
    );
  }

  resolveCuePoint(ref: CuePointId): HandleBacked {
    return this.#resolve(ref, 'cue-point', () =>
      this.#context.application.song.cuePoints.map((object, index) => ({
        object,
        locator: [index],
      })),
    );
  }

  resolveClipSlot(ref: ClipSlotId): HandleBacked {
    return this.#resolve(ref, 'clip-slot', () =>
      this.#context.application.song.tracks.flatMap((track, trackIndex) =>
        track.clipSlots.map((object, slotIndex) => ({ object, locator: [trackIndex, slotIndex] })),
      ),
    );
  }

  resolveClip(ref: ClipId): HandleBacked {
    return this.#resolve(ref, 'clip', () =>
      this.#context.application.song.tracks.flatMap((track, trackIndex) => [
        ...track.clipSlots.flatMap((slot, slotIndex) =>
          slot.clip === null ? [] : [{ object: slot.clip, locator: [trackIndex, slotIndex, 0] }],
        ),
        ...track.arrangementClips.map((object, clipIndex) => ({
          object,
          locator: [trackIndex, clipIndex, 1],
        })),
        // A clip on a take lane. Whether Live also lists it in `arrangementClips` is not
        // proven; the Arrangement entry above wins when it does.
        ...(track.takeLanes ?? []).flatMap((lane, laneIndex) =>
          lane.clips.map((object, clipIndex) => ({
            object,
            locator: [trackIndex, laneIndex, clipIndex, 2],
          })),
        ),
      ]),
    );
  }

  resolveTakeLane(ref: TakeLaneId): HandleBacked {
    return this.#resolve(ref, 'take-lane', () =>
      this.#context.application.song.tracks.flatMap((track, trackIndex) =>
        (track.takeLanes ?? []).map((object, laneIndex) => ({
          object,
          locator: [trackIndex, laneIndex],
        })),
      ),
    );
  }

  resolveDevice(ref: DeviceId): HandleBacked {
    return this.#resolve(
      ref,
      'device',
      () =>
        this.#allTracks().flatMap(({ track, key }) =>
          [...walkDeviceTree(track.devices, [key])].map(({ device, locator }) => ({
            object: device,
            locator,
          })),
        ),
      (locator) => this.#descend(locator)?.device,
    );
  }

  resolveChain(ref: ChainId): HandleBacked {
    return this.#resolve(
      ref,
      'chain',
      () =>
        this.#allTracks().flatMap(({ track, key }) =>
          [...walkChains(track.devices, [key])].map(({ chain, locator }) => ({
            object: chain,
            locator,
          })),
        ),
      (locator) => this.#descend(locator)?.chain ?? undefined,
    );
  }

  /** The locator an entry was last confirmed at, or undefined for an unknown reference. */
  locatorOf(ref: string): readonly number[] | undefined {
    return this.#entries.get(ref)?.locator;
  }

  /** Follow a device or chain locator from its track key without walking the Set. */
  #descend(
    locator: readonly number[],
  ): { device: DeviceNode; chain: ChainNode | null; rack: DeviceNode | null } | undefined {
    const [key, ...rest] = locator;
    const track = this.#allTracks().find((entry) => entry.key === key)?.track;
    return track === undefined ? undefined : descendLocator(track.devices, rest);
  }

  resolveParameter(ref: ParamId): HandleBacked {
    return this.#resolve(ref, 'parameter', () =>
      this.#allTracks().flatMap(({ track, key }) => [
        { object: track.mixer.volume, locator: [key, -1, 0] },
        ...(track.mixer.panning === undefined
          ? []
          : [{ object: track.mixer.panning, locator: [key, -2, 0] }]),
        ...(track.mixer.sends ?? []).map((object, sendIndex) => ({
          object,
          locator: [key, -3, sendIndex],
        })),
        ...[...walkDeviceTree(track.devices, [key])].flatMap(({ device, locator }) =>
          device.parameters.map((object, parameterIndex) => ({
            object,
            locator: [...locator, parameterIndex],
          })),
        ),
        ...[...walkChains(track.devices, [key])].flatMap(({ chain, locator }) => [
          { object: chain.mixer.volume, locator: [...locator, -1, 0] },
          { object: chain.mixer.panning, locator: [...locator, -2, 0] },
          ...chain.mixer.sends.map((object, sendIndex) => ({
            object,
            locator: [...locator, -3, sendIndex],
          })),
        ]),
      ]),
    );
  }

  #issue(kind: ReferenceKind, object: HandleBacked, locator: readonly number[]): AnyReference {
    let fingerprint: bigint;
    try {
      fingerprint = object.handle.id;
    } catch {
      throw sdkRejected(
        `Cannot issue a ${kind} reference because the host identity is unavailable.`,
        'Refresh the Live object list and retry.',
      );
    }
    const existing = this.#dedupe.get(object)?.get(kind);
    if (existing !== undefined) {
      const entry = this.#entries.get(existing);
      if (entry !== undefined && entry.fingerprint === fingerprint) {
        this.#touch(existing);
        return existing as AnyReference;
      }
      if (entry !== undefined) this.#remove(existing, entry);
    }
    if (this.#issuedCount >= this.#maxLifetimeIssuances) {
      throw sdkRejected(
        'Reference lifetime issuance limit reached. Reopen the extension to start a new session.',
      );
    }
    const token = this.#allocateToken(kind);
    this.#entries.set(token, { kind, fingerprint, object, locator });
    const byKind = this.#dedupe.get(object) ?? new Map<ReferenceKind, string>();
    byKind.set(kind, token);
    this.#dedupe.set(object, byKind);
    this.#retiredTokens.add(token);
    this.#issuedCount += 1;
    if (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.entries().next().value;
      if (oldest !== undefined) {
        this.#remove(oldest[0], oldest[1]);
      }
    }
    return token as AnyReference;
  }

  #resolve(
    ref: string,
    expected: ReferenceKind,
    candidates: () => readonly Located[],
    atLocator?: (locator: readonly number[]) => HandleBacked | undefined,
  ): HandleBacked {
    const entry = this.#entries.get(ref);
    if (entry === undefined) throw staleReference(ref);
    if (entry.kind !== expected) throw wrongType(ref, expected);
    // Fast path: the object is usually still where it was issued. Identity AND handle
    // fingerprint must both match, exactly as in the full walk, so a moved, replaced or
    // deleted object falls through to the walk (which finds it again or reports it stale).
    if (atLocator !== undefined) {
      try {
        const there = atLocator(entry.locator);
        if (
          there !== undefined &&
          there === entry.object &&
          there.handle.id === entry.fingerprint
        ) {
          this.#touch(ref);
          return there;
        }
      } catch {
        // A host getter threw on a dead handle: let the full walk decide.
      }
    }
    try {
      const found = candidates().find(
        ({ object }) => object === entry.object && object.handle.id === entry.fingerprint,
      );
      if (found === undefined) {
        this.#remove(ref, entry);
        throw staleReference(ref);
      }
      // An object may be reordered. Its index locator is private, and is rebased only
      // after both the SDK object identity and its handle fingerprint prove this is
      // the same object. A future handle-id reuse cannot retarget the capability.
      entry.locator = found.locator;
      this.#touch(ref);
      return found.object;
    } catch (error) {
      if (isBridgeError(error)) throw error;
      this.#remove(ref, entry);
      throw staleReference(ref);
    }
  }

  #allocateToken(kind: ReferenceKind): string {
    for (let attempt = 0; attempt < MAX_TOKEN_ATTEMPTS; attempt += 1) {
      const suffix = this.#nextToken();
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(suffix)) {
        throw new RangeError('Reference token source returned an invalid token.');
      }
      const token = `${PREFIX[kind]}_${suffix}`;
      if (!this.#retiredTokens.has(token)) return token;
    }
    throw sdkRejected('Reference token source repeatedly produced a retired token.');
  }

  #touch(token: string): void {
    const entry = this.#entries.get(token);
    if (entry === undefined) return;
    this.#entries.delete(token);
    this.#entries.set(token, entry);
  }

  #remove(token: string, entry: Entry): void {
    this.#entries.delete(token);
    const byKind = this.#dedupe.get(entry.object);
    if (byKind?.get(entry.kind) === token) {
      byKind.delete(entry.kind);
      if (byKind.size === 0) this.#dedupe.delete(entry.object);
    }
  }
}
