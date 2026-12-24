/**
 * `AbletonLiveBridge`: the real, in-Live implementation of the core {@link LiveBridge}
 * port and the SDK import boundary. The SDK is
 * imported only by the adapter, the five command modules, and `activate()`, all excluded
 * from the committed CI tsconfig. Everything that touches a `Handle`, an `instanceof`,
 * the {@link WriteQueue}, and `withinTransaction` lives behind this seam, so the MCP
 * tools and the five command handlers stay pure DTO-in / DTO-out and never see an SDK
 * type.
 *
 * It is constructed once in `activate()` from the {@link ExtensionContext} returned by
 * `initialize(activation, "1.0.0")` and lives for the whole Live session:
 *
 * ```ts
 * const context = initialize(activation, '1.0.0');
 * const bridge = new AbletonLiveBridge(context);
 * const server = buildServer(bridge);
 * ```
 *
 * The adapter contract stays aligned with {@link
 * import("@othmanadi/loophole-core").FakeLiveBridge} so both implementations pass the
 * same contract tests:
 *  - READS resolve a fresh object via the {@link Resolver}, shape it through
 *    {@link import("./mappers.js")}, and bypass the queue (no transaction, no undo step).
 *    Most are synchronous handle-backed getters. The two exceptions, `getTrackMixer` and
 *    `listDeviceParams`, are async: a parameter's live `value` comes from
 *    `DeviceParameter.getValue()`, the one async getter, so they `await` it for the real
 *    value and return a Promise. They are still pure reads.
 *  - PROPERTY SETTERS are synchronous: `track.name = x`, `clip.color = c`,
 *    `cuePoint.name = n` commit immediately and are never awaited. Only `create*` /
 *    `delete*` / `insertDevice` / `DeviceParameter.setValue` /
 *    `renderPreFxAudio` are awaited.
 *  - MUTATIONS run through the {@link WriteQueue} (one FIFO) and are wrapped in
 *    `context.withinTransaction`, so one method call = one undo. The transaction
 *    callback is SYNCHRONOUS and returns the Promise(s) to batch; you cannot
 *    create-then-configure in one transaction (you need the instance first), so a
 *    "create then set props" intent is two sequential transactions.
 *  - Type narrowing uses `instanceof` (in the {@link Resolver} and mappers), throwing
 *    the core {@link import("@othmanadi/loophole-core").BridgeError}s `WRONG_TYPE` /
 *    `STALE_REFERENCE` / `BAD_INPUT` / `SDK_REJECTED`.
 *
 * Ableton runtime verification is NOT_RUN here: each mutation's undo behavior, the
 * two-step create-then-rename of a cue point (two undo steps, an SDK limitation; see
 * {@link AbletonLiveBridge.createCuePoint}), Gain Stage Doctor's dB-to-internal-volume
 * mapping, and the install / `.ablx` flow remain manual checks in `E2E_CHECKLIST.md`.
 * The code is typed against the real v1.0.0-beta.0 `.d.mts`.
 */

import { decodeAudioFile, removeFile } from './audio-file.js';
import {
  AudioClip,
  AudioTrack,
  type Chain,
  type Clip,
  type Device,
  type ExtensionContext,
  type CuePoint,
  DrumChain,
  GridQuantization,
  MidiTrack,
  RackDevice,
  type Scene,
  Simpler,
  type TakeLane,
  type Track,
} from '@ableton-extensions/sdk';
import {
  assertValidClipProps,
  assertValidReceivingNote,
  assertValidNote,
  assertValidSceneIndex,
  chainWindowRange,
  mayExpandChains,
  validateMixerPatch,
  assertValidAudioClipArgs,
  assertValidAudioWarpPatch,
  badInput,
  type AudioWarpPatch,
  type ChainId,
  type ChainMixerInfo,
  type ChainSummary,
  type ClipId,
  type ClipInfo,
  type ClipPropsPatch,
  type ClipSlotId,
  type CreateAudioClipArgs,
  type CreateSessionAudioClipArgs,
  type ImportResult,
  type CuePointId,
  type CuePointInfo,
  type DeviceId,
  type DeviceInfo,
  type DeviceParamInfo,
  type ListDevicesOptions,
  type LiveBridge,
  type MixerPatch,
  type NoteDTO,
  type ParamId,
  type PopulatedClipInfo,
  type RenderResult,
  type TrackLoudnessInfo,
  measureRenderedTrack,
  SelectionStore,
  type SelectionRecordInput,
  type StoredSelection,
  type DeviceSummary,
  type SceneId,
  type SceneInfo,
  sdkRejected,
  staleReference,
  type SetNotesResult,
  type SongOverview,
  type TrackId,
  type TrackDeviceParamInfo,
  type DeviceTarget,
  type ProgressControl,
  ProgressRunner,
  type EnvironmentInfo,
  type ArrangementClipInfo,
  type TakeLaneId,
  type TakeLaneInfo,
  type TrackDetail,
  type WarpMarkerInfo,
  type TrackInfo,
  type TrackKind,
  type TrackMatch,
  type TrackTarget,
  type SlotTarget,
  type ChainTarget,
  type TrackMixerInfo,
  type TrackPropsPatch,
  type TrackRef,
  type TrackRole,
  isBridgeError,
  mapSendsToReturns,
  sortCuePointsByTime,
  wrongType,
  sdkNumber,
} from '@othmanadi/loophole-core';
import {
  clipInfo,
  cuePointInfo,
  deviceInfo,
  deviceType,
  emptySlotInfo,
  mixerInfo,
  mixerRanges,
  noteToDescription,
  noteToDTO,
  paramInfo,
  samplePathOf,
  sceneInfo,
  trackInfo,
  trackKind,
  trackMixerInfo,
  warpModeValue,
} from './mappers.js';
import { hostCanRead, importRefused, validateAudioFilePath } from './file-path.js';
import { ReferenceService, trackLocatorKey } from './reference-service.js';
import { Resolver, type V } from './resolver.js';
import { WriteQueue } from './write-queue.js';

/**
 * Map the SDK's {@link GridQuantization} enum to the `"1/N"` label the core
 * {@link import("@othmanadi/loophole-core").GridInfo} derivation parses (and to which
 * Humanize scales its nudge). The enum is NUMERIC, so `String(enum)` would emit `"8"`,
 * not `"1/16"`, and Humanize would silently fall back to a one-beat cell. The bar-level
 * values have no `1/N` form; they map to a label core treats as the safe fallback.
 *
 * SDK-DIFFERS (flagged): the port's `gridQuantization` is a free string; the SDK value
 * is this enum. This mapping is the adapter's translation, not a port change.
 */
function gridLabel(grid: GridQuantization): string {
  switch (grid) {
    case GridQuantization.Quarter:
      return '1/4';
    case GridQuantization.Eighth:
      return '1/8';
    case GridQuantization.Sixteenth:
      return '1/16';
    case GridQuantization.ThirtySecond:
      return '1/32';
    case GridQuantization.Half:
      return '1/2';
    case GridQuantization.Bar:
      return '1 Bar';
    case GridQuantization.TwoBars:
      return '2 Bars';
    case GridQuantization.FourBars:
      return '4 Bars';
    case GridQuantization.EightBars:
      return '8 Bars';
    case GridQuantization.NoGrid:
      return 'None';
    default:
      return 'None';
  }
}

/**
 * Read one SDK getter that Live may not offer on every track, returning null when it
 * throws. Only used for controls whose presence depends on the track's role.
 */
function readOrNull<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Minimal thenable check, mirroring `FakeLiveBridge`, for the transaction contract. */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** True for an `async function` (whose body cannot legally run inside a transaction). */
function isAsyncFunction(fn: () => unknown): boolean {
  return fn.constructor.name === 'AsyncFunction';
}

/**
 * How long the write queue holds its slot after a notes write, in milliseconds.
 *
 * PROVEN in Live 13.0b32 (2026-12-22): a second `MidiClip.notes` assignment to one clip
 * is lost when it follows the first within about 25 ms (60 of 60 immediately after, 0 of
 * 120 at 30 and 45 ms). A read right after the lost write still shows the new notes, so
 * the read-back check cannot see the loss either. Holding the slot puts the next write,
 * the read-back and any rewrite past that window. 60 is about twice the measured limit.
 */
export const NOTE_SETTLE_MS = 60;

export class AbletonLiveBridge implements LiveBridge {
  readonly #context: ExtensionContext<V>;
  readonly #references: ReferenceService;
  readonly #resolver: Resolver;
  readonly #queue: WriteQueue;
  /** Opens Live's progress dialog around slow tools, one at a time. */
  readonly #progress: ProgressRunner;
  /** The user's last "Send to Loophole" selection (memory only; never touches Live). */
  readonly #selections = new SelectionStore();
  /**
   * Nesting depth of {@link AbletonLiveBridge.transaction}. While > 0, a single
   * mutation does NOT take its own queue slot or open its own `withinTransaction`: the
   * surrounding transaction already holds the queue slot and owns the one undo step,
   * and re-entering {@link WriteQueue.run} from inside the in-flight transaction would
   * DEADLOCK (the slot is held until the outer batch resolves). Mutations check this
   * and run their structural op inline so the outer `withinTransaction` batches it.
   */
  #txDepth = 0;
  readonly #noteSettleMs: number;
  /** Whether the queued task that is running has assigned a clip's notes. */
  #notesAssigned = false;

  constructor(
    context: ExtensionContext<V>,
    references: ReferenceService,
    maxPending?: number,
    noteSettleMs: number = NOTE_SETTLE_MS,
  ) {
    this.#noteSettleMs = noteSettleMs;
    this.#context = context;
    this.#references = references;
    this.#resolver = new Resolver(context, references);
    this.#queue = new WriteQueue(maxPending);
    // `withinProgressDialog` is a method of `Ui`, so it is called through the context.
    this.#progress = new ProgressRunner((title, options, callback) =>
      context.ui.withinProgressDialog(title, options, callback),
    );
  }

  // --- internal write machinery ---

  /**
   * Run one structural mutation as a single undo step. Outside a transaction it takes a
   * {@link WriteQueue} slot (writes never interleave) and is wrapped in
   * `context.withinTransaction` (one undo). `body` is SYNCHRONOUS and returns the
   * Promise to await (the SDK's sync-callback rule); `withinTransaction` returns that
   * Promise, which this awaits.
   *
   * Inside a {@link AbletonLiveBridge.transaction} (`#txDepth > 0`), `body` runs WITHOUT
   * its own queue hop or transaction wrap: the surrounding transaction holds the slot
   * and owns the undo step, the SDK collapses nested transactions, and re-entering the
   * queue here would deadlock. The op is still INITIATED synchronously (an async method
   * runs synchronously up to its first `await`, and `body()` is that first slice), so it
   * is batched into the outer transaction's one undo step.
   */
  async #write<T>(body: () => Promise<T>, resolve?: () => unknown): Promise<T> {
    // Resolve the target references BEFORE the queue slot and the host transaction, so a
    // stale reference is a STALE_REFERENCE here and never an error raised inside the
    // host's callback (which the host may wrap in a generic error).
    resolve?.();
    try {
      return await this.#writeNow(body);
    } catch (error) {
      if (isBridgeError(error)) throw error;
      // A host error: if the target is gone by now (deleted while queued, or the SDK threw
      // on a dead handle) the caller's mistake is a stale reference, not an internal failure.
      resolve?.();
      // Live's own refusals reject with a plain `Error(message)`. Left as is they reach the
      // MCP layer as INTERNAL, and a multi-step handler (drum kit, sample load) cannot tell
      // which step Live refused. Converted here, every write reports a refusal as
      // SDK_REJECTED with Live's message, and handlers can attach what a partial failure
      // left behind.
      const message = error instanceof Error ? error.message : String(error);
      throw sdkRejected(`Live refused the change: ${message}`);
    }
  }

  async #writeNow<T>(body: () => Promise<T>): Promise<T> {
    if (this.#txDepth > 0) {
      return body();
    }
    return this.#enqueue(body);
  }

  /**
   * Queue one host transaction. When it assigned a clip's notes, the slot is held for
   * {@link NOTE_SETTLE_MS} after it settles, whether it succeeded or not. The wait is
   * outside the host transaction.
   */
  #enqueue<T>(body: () => Promise<T>): Promise<T> {
    return this.#queue.run(async () => {
      this.#notesAssigned = false;
      try {
        return await this.#context.withinTransaction(body);
      } finally {
        if (this.#notesAssigned) {
          await new Promise<void>((resolve) => setTimeout(resolve, this.#noteSettleMs));
        }
      }
    });
  }

  // --- reads (synchronous; resolve a fresh object, shape it, bypass the queue) ---

  getSongOverview(): SongOverview {
    const song = this.#resolver.song;
    const tracks = song.tracks;
    return {
      tempo: song.tempo,
      rootNote: sdkNumber(song.rootNote),
      scaleName: song.scaleName,
      scaleMode: song.scaleMode,
      scaleIntervals: [...song.scaleIntervals].map((interval) => sdkNumber(interval)),
      gridQuantization: gridLabel(song.gridQuantization),
      gridIsTriplet: song.gridIsTriplet,
      trackCount: tracks.length,
      returnTrackCount: song.returnTracks.length,
      sceneCount: song.scenes.length,
      cuePointCount: song.cuePoints.length,
      tracks: tracks.map((track, index) => this.#trackRef(track, index, 'track')),
      returnTracks: song.returnTracks.map((track, index) => this.#trackRef(track, index, 'return')),
      mainTrack: this.#trackRef(song.mainTrack, 0, 'main'),
    };
  }

  /** A track as the `{ id, name, type, role }` the overview and `findTrack` report. */
  #trackRef(track: Track<V>, index: number, role: TrackRole): TrackRef {
    return {
      id: this.#references.issueTrack(track, index, role),
      name: track.name,
      type: trackKind(track),
      role,
    };
  }

  /** Every track with its role and index within its group: regular, returns, then main. */
  #allTracks(): { track: Track<V>; index: number; role: TrackRole }[] {
    const song = this.#resolver.song;
    return [
      ...song.tracks.map((track, index) => ({ track, index, role: 'track' as const })),
      ...song.returnTracks.map((track, index) => ({ track, index, role: 'return' as const })),
      { track: song.mainTrack, index: 0, role: 'main' as const },
    ];
  }

  listTracks(): readonly TrackInfo[] {
    // A full TrackInfo's mixer scalars (volume / panning) are async parameter values
    // (DeviceParameter.getValue()), but the port types listTracks() as synchronous.
    // Report the structural facts and a sync-safe mixer (sendCount from the sync `sends`
    // getter; volume / panning seeded 0). The exact, addressable volume value is obtained
    // via getTrackMixer, which is async precisely so it can await that real value.
    return this.#resolver.song.tracks.map((track, index) =>
      trackInfo(track, this.#references.issueTrack(track, index), {
        volume: 0,
        panning: 0,
        sendCount: track.mixer.sends.length,
      }),
    );
  }

  withProgress<T>(title: string, work: (progress: ProgressControl) => Promise<T>): Promise<T> {
    if (this.#txDepth > 0) {
      return Promise.reject(
        badInput(
          'A progress dialog cannot be opened inside a transaction or batch.',
          'Call the slow tool on its own.',
        ),
      );
    }
    return this.#progress.run(title, work);
  }

  getEnvironment(): EnvironmentInfo {
    // Each Environment getter is `string | undefined`. Only these three are read: the host
    // may also know a user id, which is undocumented and personal, so it is never touched.
    const environment = this.#context.environment;
    return {
      tempDirectory: environment.tempDirectory ?? null,
      storageDirectory: environment.storageDirectory ?? null,
      language: environment.language ?? null,
    };
  }

  listTrackDetails(): readonly TrackDetail[] {
    const song = this.#resolver.song;
    const regular = song.tracks;
    const all = this.#allTracks();
    // A track is a group when another track names it as its group. One pass over the
    // regular tracks, comparing by object identity and handle id like every other lookup.
    const groupOf = (track: Track<V>): { track: Track<V>; index: number } | null => {
      const group = track.groupTrack;
      if (group === null) return null;
      const index = regular.findIndex((t) => t === group && t.handle.id === group.handle.id);
      return index < 0 ? null : { track: group, index };
    };
    const groups = regular.map((track) => groupOf(track));
    return all.map(({ track, index, role }) => {
      const group = role === 'track' ? groupOf(track) : null;
      const isGroup = groups.some((g) => g !== null && g.track === track);
      // Live has no activator or solo on the main track and no arm on a return or main
      // track, so those controls are not read there.
      const hasControls = role !== 'main';
      const mute = hasControls ? readOrNull(() => track.mute) : null;
      const solo = hasControls ? readOrNull(() => track.solo) : null;
      return {
        id: this.#references.issueTrack(track, index, role),
        name: track.name,
        kind: trackKind(track),
        role,
        isGroup,
        mute,
        solo,
        mutedViaSolo: hasControls ? readOrNull(() => track.mutedViaSolo) : null,
        arm: role === 'track' ? readOrNull(() => track.arm) : null,
        groupTrackId:
          group === null ? null : this.#references.issueTrack(group.track, group.index, 'track'),
        groupTrackName: group === null ? null : group.track.name,
        deviceCount: track.devices.length,
      };
    });
  }

  getSlotTarget(id: ClipSlotId): SlotTarget {
    const { track, trackIndex, slot } = this.#resolver.resolveSlot(id);
    return {
      slotId: id,
      trackId: this.#references.issueTrack(track, trackIndex),
      trackKind: trackKind(track),
      occupied: slot.clip !== null,
    };
  }

  getDeviceTarget(id: DeviceId): DeviceTarget {
    const { device, container, track, locator } = this.#resolver.resolveDevice(id);
    const groupKey = locator[0];
    const group = this.#allTracks().find(
      (entry) => entry.track === track && trackLocatorKey(entry.role, entry.index) === groupKey,
    );
    if (group === undefined) throw staleReference(id);
    const samplePath = samplePathOf(device);
    // A device inside a rack sits in a chain; the chain's locator is the device's own locator
    // without its last step (the device index).
    const inChain = container !== track;
    return {
      id,
      name: device.name,
      type: deviceType(device),
      trackId: this.#references.issueTrack(track, group.index, group.role),
      trackName: track.name,
      trackRole: group.role,
      chainId: inChain
        ? this.#references.issueChain(container as unknown as Chain<V>, locator.slice(0, -1))
        : null,
      ...(samplePath === undefined ? {} : { samplePath }),
    };
  }

  getChainTarget(id: ChainId): ChainTarget {
    const { chain, rack, track, role } = this.#resolver.resolveChain(id);
    return {
      chainId: id,
      rackType: deviceType(rack),
      isDrumChain: chain instanceof DrumChain,
      trackKind: trackKind(track),
      trackRole: role,
      deviceCount: chain.devices.length,
    };
  }

  getTrackTarget(id: TrackId): TrackTarget {
    const { track, role } = this.#resolver.resolveAnyTrack(id);
    return {
      id,
      name: track.name,
      kind: trackKind(track),
      role,
      deviceCount: track.devices.length,
    };
  }

  findTrack(query: string): readonly TrackMatch[] {
    const needle = query.toLowerCase();
    const matches: TrackMatch[] = [];
    this.#allTracks().forEach(({ track, index, role }) => {
      if (track.name.toLowerCase().includes(needle)) {
        matches.push(this.#trackRef(track, index, role));
      }
    });
    return matches;
  }

  listClips(id: TrackId): readonly ClipInfo[] {
    const { track, index } = this.#resolver.resolveTrack(id);
    const out: ClipInfo[] = [];
    track.clipSlots.forEach((slot, slotIndex) => {
      const clip = slot.clip;
      if (clip !== null) {
        out.push(
          clipInfo(
            clip,
            this.#references.issueClip(clip, index, slotIndex),
            'session',
            this.#references.issueClipSlot(slot, index, slotIndex),
            slotIndex,
          ),
        );
      } else {
        out.push(emptySlotInfo(this.#references.issueClipSlot(slot, index, slotIndex), slotIndex));
      }
    });
    track.arrangementClips.forEach((clip, clipIndex) => {
      out.push(clipInfo(clip, this.#references.issueClip(clip, index, clipIndex), 'arrangement'));
    });
    return out;
  }

  getClip(id: ClipId): PopulatedClipInfo {
    const resolved = this.#resolver.resolveClip(id);
    const info = clipInfo(
      resolved.clip,
      id,
      resolved.location,
      resolved.slotId,
      resolved.sceneIndex,
    );
    // clipInfo never returns the 'empty' kind for a resolved clip.
    if (info.kind === 'empty') throw wrongType(id, 'clip');
    return info;
  }

  listTakeLanes(id: TrackId): readonly TakeLaneInfo[] {
    const { track, index } = this.#resolver.resolveTrack(id);
    return track.takeLanes.map((lane, laneIndex) =>
      this.#takeLaneInfo(track, index, lane, laneIndex),
    );
  }

  getTakeLane(id: TakeLaneId): TakeLaneInfo {
    const { lane, track, trackIndex, laneIndex } = this.#resolver.resolveTakeLane(id);
    return this.#takeLaneInfo(track, trackIndex, lane, laneIndex);
  }

  /** A take lane with its clips, each issued a clip reference that resolves through the lane. */
  #takeLaneInfo(
    track: Track<V>,
    trackIndex: number,
    lane: TakeLane<V>,
    laneIndex: number,
  ): TakeLaneInfo {
    return {
      id: this.#references.issueTakeLane(lane, trackIndex, laneIndex),
      trackId: this.#references.issueTrack(track, trackIndex),
      trackName: track.name,
      trackKind: trackKind(track),
      index: laneIndex,
      name: lane.name,
      clips: lane.clips.map((clip, clipIndex) =>
        this.#laneClipInfo(clip, trackIndex, laneIndex, clipIndex),
      ),
    };
  }

  #laneClipInfo(
    clip: Clip<V>,
    trackIndex: number,
    laneIndex: number,
    clipIndex: number,
  ): ArrangementClipInfo {
    const info = clipInfo(
      clip,
      this.#references.issueTakeLaneClip(clip, trackIndex, laneIndex, clipIndex),
      'arrangement',
    );
    // clipInfo reports 'arrangement' as an Arrangement clip, never as an empty slot.
    if (info.kind === 'empty' || info.location !== 'arrangement') throw wrongType(info.id, 'clip');
    return info;
  }

  getWarpMarkers(id: ClipId): readonly WarpMarkerInfo[] {
    const { clip } = this.#resolver.resolveClip(id);
    if (!(clip instanceof AudioClip)) throw wrongType(id, 'audio clip');
    // AudioClip.warpMarkers is a sync snapshot of { sampleTime, beatTime } pairs.
    return clip.warpMarkers.map((marker) => ({
      sampleTime: sdkNumber(marker.sampleTime),
      beatTime: sdkNumber(marker.beatTime),
    }));
  }

  getNotes(id: ClipId): readonly NoteDTO[] {
    const resolved = this.#resolver.resolveClip(id);
    const midi = this.#resolver.asMidiClip(id, resolved.clip);
    // Clone-on-read: notes is a fresh snapshot getter; noteToDTO builds new objects so
    // a caller cannot mutate Live state without a setNotes write.
    return midi.notes.map(noteToDTO);
  }

  async listDeviceParams(id: TrackId): Promise<readonly TrackDeviceParamInfo[]> {
    // ASYNC read (no undo step): a parameter's current value comes from
    // DeviceParameter.getValue(), the one async getter. paramInfo awaits that real value;
    // the reads run in parallel with Promise.all, order preserved so the
    // param ids line up with their index.
    // Top-level devices only: the track resource stays flat. Devices inside rack chains are
    // read with live_list_devices (includeChains) and live_get_device_params.
    const { track, key } = this.#resolver.resolveAnyTrack(id);
    const params = track.devices.flatMap((device, deviceIndex) => {
      const deviceId = this.#references.issueDevice(device, key, deviceIndex);
      const owner = { deviceId, deviceName: device.name, deviceType: deviceType(device) };
      return device.parameters.map(async (param, paramIndex) => ({
        ...(await paramInfo(
          param,
          this.#references.issueParameter(param, key, deviceIndex, paramIndex),
        )),
        ...owner,
      }));
    });
    return Promise.all(params);
  }

  listDevices(id: TrackId, options?: ListDevicesOptions): readonly DeviceSummary[] {
    // Sync read: Device.name, Device.parameters and RackDevice.chains are plain getters.
    // With includeChains the walk recurses into rack chains to the core depth cap.
    const { track, key } = this.#resolver.resolveAnyTrack(id);
    const includeChains = options?.includeChains === true;
    return track.devices.map((device, deviceIndex) =>
      this.#deviceSummary(device, [key, deviceIndex], includeChains, 0, options),
    );
  }

  /** `depth` counts the racks between this device and its track (a top-level rack is 0). */
  #deviceSummary(
    device: Device<V>,
    locator: readonly number[],
    includeChains: boolean,
    depth: number,
    window?: ListDevicesOptions,
  ): DeviceSummary {
    const chains = device instanceof RackDevice ? (device.chains as Chain<V>[]) : undefined;
    const samplePath = samplePathOf(device);
    let chainFields: Pick<DeviceSummary, 'chainCount' | 'chains' | 'chainsTruncated'> = {};
    if (chains !== undefined) {
      chainFields = { chainCount: chains.length };
      if (includeChains) {
        // The window is applied BEFORE any reference is issued, so a reference exists only
        // for a chain (and the devices in it) that the listing returns.
        const range = chainWindowRange(depth, chains.length, window);
        chainFields = mayExpandChains(depth)
          ? {
              chainCount: chains.length,
              chains: chains
                .map((chain, index) => ({ chain, index }))
                .slice(range.start, range.end)
                .map(({ chain, index }) =>
                  this.#chainSummary(chain, [...locator, index], index, depth + 1, window),
                ),
            }
          : { chainCount: chains.length, chainsTruncated: true };
      }
    }
    return {
      id: this.#references.issueDeviceAt(device, locator),
      name: device.name,
      type: deviceType(device),
      parameterCount: device.parameters.length,
      ...chainFields,
      ...(samplePath === undefined ? {} : { samplePath }),
    };
  }

  #chainSummary(
    chain: Chain<V>,
    locator: readonly number[],
    index: number,
    depth: number,
    window?: ListDevicesOptions,
  ): ChainSummary {
    return {
      id: this.#references.issueChain(chain, locator),
      index,
      ...(chain instanceof DrumChain ? { receivingNote: sdkNumber(chain.receivingNote) } : {}),
      devices: chain.devices.map((device, deviceIndex) =>
        this.#deviceSummary(device, [...locator, deviceIndex], true, depth, window),
      ),
    };
  }

  async getDeviceParams(id: DeviceId): Promise<DeviceInfo> {
    const { device, locator } = this.#resolver.resolveDevice(id);
    const parameters = await Promise.all(
      device.parameters.map((param, parameterIndex) =>
        paramInfo(param, this.#references.issueParameterAt(param, locator, parameterIndex)),
      ),
    );
    return deviceInfo(device, id, parameters);
  }

  async getChainMixer(id: ChainId): Promise<ChainMixerInfo> {
    const { chain, locator } = this.#resolver.resolveChain(id);
    return this.#chainMixerOf(chain, locator, id);
  }

  async #chainMixerOf(
    chain: Chain<V>,
    locator: readonly number[],
    id: ChainId,
  ): Promise<ChainMixerInfo> {
    const refs = this.#references;
    const mixer = chain.mixer;
    const [volume, panning, sends] = await Promise.all([
      paramInfo(mixer.volume, refs.issueChainVolume(mixer.volume, locator)),
      paramInfo(mixer.panning, refs.issueChainPanning(mixer.panning, locator)),
      Promise.all(
        mixer.sends.map(async (send, sendIndex) => ({
          ...(await paramInfo(send, refs.issueChainSend(send, locator, sendIndex))),
          sendIndex,
        })),
      ),
    ]);
    return {
      chainId: id,
      index: locator[locator.length - 1]!,
      ...(chain instanceof DrumChain ? { receivingNote: sdkNumber(chain.receivingNote) } : {}),
      volume,
      panning,
      sends,
    };
  }

  async getParam(id: ParamId): Promise<DeviceParamInfo> {
    return paramInfo(this.#resolver.resolveParam(id), id);
  }

  listScenes(): readonly SceneInfo[] {
    return this.#resolver.song.scenes.map((scene, index) =>
      sceneInfo(scene, this.#references.issueScene(scene, index)),
    );
  }

  listCuePoints(): readonly CuePointInfo[] {
    return sortCuePointsByTime(
      this.#resolver.song.cuePoints.map((cuePoint, index) =>
        cuePointInfo(this.#references.issueCuePoint(cuePoint, index), cuePoint.time, cuePoint.name),
      ),
    );
  }

  async getTrackMixer(id: TrackId): Promise<TrackMixerInfo> {
    // ASYNC read (no undo step): every live value comes from DeviceParameter.getValue(),
    // the one async getter. Works for a regular, return or main track. Gain Stage Doctor
    // reads `volume` and commits the trim via setParam (one undo).
    const { track, role, index, key } = this.#resolver.resolveAnyTrack(id);
    return this.#mixerOf(track, role, index, key);
  }

  async listMixer(): Promise<readonly TrackMixerInfo[]> {
    return Promise.all(
      this.#allTracks().map(({ track, role, index }) =>
        this.#mixerOf(track, role, index, trackLocatorKey(role, index)),
      ),
    );
  }

  /**
   * One track's mixer with its references. Which return each send feeds comes from the
   * core rule `mapSendsToReturns` (sends follow the return order, a return track's own
   * slot may or may not be listed; a layout it cannot tell stays unlabelled). Inferred,
   * a Live check confirms it.
   */
  #mixerOf(track: Track<V>, role: TrackRole, index: number, key: number): Promise<TrackMixerInfo> {
    const refs = this.#references;
    const returns = this.#resolver.song.returnTracks;
    const feeds = mapSendsToReturns({
      role,
      sendCount: track.mixer.sends.length,
      returnCount: returns.length,
      ...(role === 'return' ? { ownReturnIndex: index } : {}),
    });
    return trackMixerInfo(track, role, {
      trackId: refs.issueTrack(track, index, role),
      volume: refs.issueMixerVolume(track.mixer.volume, key),
      panning: refs.issueMixerPanning(track.mixer.panning, key),
      sends: track.mixer.sends.map((send, sendIndex) => refs.issueMixerSend(send, key, sendIndex)),
      returns: feeds.map((returnIndex) => {
        const target = returnIndex === null ? undefined : returns[returnIndex];
        return returnIndex === null || target === undefined
          ? null
          : { id: refs.issueTrack(target, returnIndex, 'return'), name: target.name };
      }),
    });
  }

  // --- mutations (async; one queued transaction = one undo) ---

  async setTempo(bpm: number): Promise<SongOverview> {
    if (!Number.isFinite(bpm) || bpm <= 0) {
      throw badInput(`Tempo ${String(bpm)} is not a positive number.`);
    }
    await this.#write(() => {
      // tempo is a SYNC setter: assign, do not await. Return a resolved Promise so the
      // transaction callback's contract (return a Promise to batch) holds.
      this.#resolver.song.tempo = bpm;
      return Promise.resolve();
    });
    return this.getSongOverview();
  }

  async setTrackProps(id: TrackId, props: TrackPropsPatch): Promise<TrackInfo> {
    await this.#write(
      () => {
        const { track } = this.#resolver.resolveAnyTrack(id);
        // All four are SYNC setters; assign whichever keys are present (never await).
        if (props.name !== undefined) track.name = props.name;
        if (props.mute !== undefined) track.mute = props.mute;
        if (props.solo !== undefined) track.solo = props.solo;
        if (props.arm !== undefined) track.arm = props.arm;
        return Promise.resolve();
      },
      () => this.#resolver.resolveAnyTrack(id),
    );
    const { track, role } = this.#resolver.resolveAnyTrack(id);
    const mixer = await mixerInfo(track.mixer);
    return trackInfo(track, id, mixer, role);
  }

  async setNotes(id: ClipId, notes: readonly NoteDTO[]): Promise<SetNotesResult> {
    for (const note of notes) {
      assertValidNote(note);
    }
    const descriptions = notes.map(noteToDescription);
    await this.#write(() => {
      const resolved = this.#resolver.resolveClip(id);
      const midi = this.#resolver.asMidiClip(id, resolved.clip);
      // notes is a SYNC setter (whole-array assign-back). Assign, do not await.
      this.#notesAssigned = true;
      midi.notes = descriptions;
      return Promise.resolve();
    });
    const resolved = this.#resolver.resolveClip(id);
    const midi = this.#resolver.asMidiClip(id, resolved.clip);
    return { id, name: midi.name, count: midi.notes.length };
  }

  async setMixer(id: TrackId, patch: MixerPatch): Promise<TrackMixerInfo> {
    // Resolve and validate synchronously, so a bad patch (range, send index) fails before
    // anything is queued or written, and #write is the first await.
    const resolved = this.#resolver.resolveAnyTrack(id);
    validateMixerPatch(mixerRanges(resolved.track.mixer), patch);
    await this.#write(() => {
      const { track } = this.#resolver.resolveAnyTrack(id);
      const mixer = track.mixer;
      // The queue may have waited: a send can be gone now (a return deleted in Live's UI),
      // so check the patch again, synchronously, before any setValue is initiated.
      validateMixerPatch(mixerRanges(mixer), patch);
      // Each field is a DeviceParameter.setValue (async); batch them in the one transaction.
      const writes: Promise<void>[] = [];
      if (patch.volume !== undefined) writes.push(mixer.volume.setValue(patch.volume));
      if (patch.panning !== undefined) writes.push(mixer.panning.setValue(patch.panning));
      for (const send of patch.sends ?? []) {
        writes.push(mixer.sends[send.index]!.setValue(send.value));
      }
      return Promise.all(writes);
    });
    const after = this.#resolver.resolveAnyTrack(id);
    return this.#mixerOf(after.track, after.role, after.index, after.key);
  }

  async setChainMixer(id: ChainId, patch: MixerPatch): Promise<ChainMixerInfo> {
    // Resolve and validate synchronously so a bad patch fails before anything is queued
    // and #write is the first await, as for setMixer.
    const resolved = this.#resolver.resolveChain(id);
    validateMixerPatch(mixerRanges(resolved.chain.mixer), patch);
    await this.#write(
      () => {
        const { chain } = this.#resolver.resolveChain(id);
        const mixer = chain.mixer;
        // The queue may have waited: re-check against the live send list before any write.
        validateMixerPatch(mixerRanges(mixer), patch);
        const writes: Promise<void>[] = [];
        if (patch.volume !== undefined) writes.push(mixer.volume.setValue(patch.volume));
        if (patch.panning !== undefined) writes.push(mixer.panning.setValue(patch.panning));
        for (const send of patch.sends ?? []) {
          writes.push(mixer.sends[send.index]!.setValue(send.value));
        }
        return Promise.all(writes);
      },
      () => this.#resolver.resolveChain(id),
    );
    const after = this.#resolver.resolveChain(id);
    return this.#chainMixerOf(after.chain, after.locator, id);
  }

  async createTrack(kind: TrackKind): Promise<TrackInfo> {
    // The two creators return different concrete subclasses; widen to the base Track so
    // #write's result type is monomorphic (the result is unused — we re-resolve below).
    const created = await this.#write<Track<V>>(() => {
      const operation =
        kind === 'midi'
          ? this.#resolver.song.createMidiTrack()
          : this.#resolver.song.createAudioTrack();
      return operation as Promise<Track<V>>;
    });
    // The new track is appended (no track was selected via the API). Re-derive its
    // index from the post-create list; build the DTO outside the transaction (you
    // cannot create-then-read in one sync callback).
    const index = this.#resolver.song.tracks.findIndex(
      (track) => track === created && track.handle.id === created.handle.id,
    );
    if (index < 0) throw sdkRejected('Track creation did not yield a track.');
    const track = created;
    const mixer = await mixerInfo(track.mixer);
    return trackInfo(track, this.#references.issueTrack(track, index), mixer, 'track');
  }

  async duplicateTrack(id: TrackId): Promise<TrackInfo> {
    // Regular tracks only; the copy sits right after the original.
    const created = await this.#write<Track<V>>(
      () => {
        const { track } = this.#resolver.resolveTrack(id);
        return this.#resolver.song.duplicateTrack(track);
      },
      () => this.#resolver.resolveTrack(id),
    );
    const index = this.#resolver.song.tracks.findIndex(
      (track) => track === created && track.handle.id === created.handle.id,
    );
    if (index < 0) throw sdkRejected('Track duplication did not yield a track.');
    const mixer = await mixerInfo(created.mixer);
    return trackInfo(created, this.#references.issueTrack(created, index), mixer, 'track');
  }

  async createScene(index: number): Promise<SceneInfo> {
    assertValidSceneIndex(index, this.#resolver.song.scenes.length);
    const created = await this.#write<Scene<V>>(() => this.#resolver.song.createScene(index));
    return this.#sceneOf(created);
  }

  async duplicateScene(id: SceneId): Promise<SceneInfo> {
    const created = await this.#write<Scene<V>>(
      () => {
        const scene = this.#references.resolveScene(id) as Scene<V>;
        return this.#resolver.song.duplicateScene(scene);
      },
      () => this.#references.resolveScene(id),
    );
    return this.#sceneOf(created);
  }

  async deleteScene(id: SceneId): Promise<void> {
    // No local guard for the last scene: Live decides whether it may be deleted.
    await this.#write(
      () => {
        const scene = this.#references.resolveScene(id) as Scene<V>;
        return this.#resolver.song.deleteScene(scene);
      },
      () => this.#references.resolveScene(id),
    );
  }

  async setSceneName(id: SceneId, name: string): Promise<SceneInfo> {
    await this.#write(
      () => {
        const scene = this.#references.resolveScene(id) as Scene<V>;
        // Scene.name is a SYNC setter.
        scene.name = name;
        return Promise.resolve();
      },
      () => this.#references.resolveScene(id),
    );
    return this.#sceneOf(this.#references.resolveScene(id) as Scene<V>);
  }

  /** A scene as a DTO, with its reference issued from its current position. */
  #sceneOf(scene: Scene<V>): SceneInfo {
    const index = this.#resolver.song.scenes.findIndex(
      (candidate) => candidate === scene && candidate.handle.id === scene.handle.id,
    );
    if (index < 0) throw sdkRejected('The scene is no longer in the Set.');
    return sceneInfo(scene, this.#references.issueScene(scene, index));
  }

  async deleteCuePoint(id: CuePointId): Promise<void> {
    await this.#write(
      () => {
        const cuePoint = this.#references.resolveCuePoint(id) as CuePoint<V>;
        return this.#resolver.song.deleteCuePoint(cuePoint);
      },
      () => this.#references.resolveCuePoint(id),
    );
  }

  async deleteDevice(id: DeviceId): Promise<void> {
    await this.#write(
      () => {
        const { container, device } = this.#resolver.resolveDevice(id);
        // Track.deleteDevice and Chain.deleteDevice share one signature.
        return container.deleteDevice(device);
      },
      () => this.#resolver.resolveDevice(id),
    );
  }

  async duplicateDevice(id: DeviceId): Promise<DeviceSummary> {
    const { created, container, locator } = await this.#write(
      () => {
        const resolved = this.#resolver.resolveDevice(id);
        return resolved.container.duplicateDevice(resolved.device).then((copy) => ({
          created: copy,
          container: resolved.container,
          locator: resolved.locator,
        }));
      },
      () => this.#resolver.resolveDevice(id),
    );
    // The copy sits right after the original in the same container; find where it landed.
    const index = container.devices.findIndex(
      (device) => device === created && device.handle.id === created.handle.id,
    );
    if (index < 0) throw sdkRejected('Device duplication did not yield a device.');
    return this.#deviceSummary(created, [...locator.slice(0, -1), index], false, 0);
  }

  async createMidiClip(id: ClipSlotId, lengthBeats: number): Promise<ClipInfo> {
    if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
      throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
    }
    const created = await this.#write(() => {
      const { track, slot } = this.#resolver.resolveSlot(id);
      if (!(track instanceof MidiTrack)) throw wrongType(id, 'MIDI track clip slot');
      if (slot.clip !== null) {
        throw sdkRejected(
          `Clip slot "${id}" is already occupied.`,
          'Pick an empty slot or clear it first.',
        );
      }
      // ClipSlot.createMidiClip(length): single POSITIONAL length in beats.
      return slot.createMidiClip(lengthBeats);
    });
    const { trackIndex, slotIndex, slot } = this.#resolver.resolveSlot(id);
    return clipInfo(
      created,
      this.#references.issueClip(created, trackIndex, slotIndex),
      'session',
      this.#references.issueClipSlot(slot, trackIndex, slotIndex),
      slotIndex,
    );
  }

  async setClipProps(id: ClipId, props: ClipPropsPatch): Promise<ClipInfo> {
    if (Object.keys(props).length > 0) assertValidClipProps(props);
    await this.#write(
      () => {
        const resolved = this.#resolver.resolveClip(id);
        // name, color, muted and looping are SYNC setters on Clip; assign whichever keys are
        // present. Enabling looping on an unwarped audio clip also enables warping (SDK rule).
        if (props.name !== undefined) resolved.clip.name = props.name;
        if (props.color !== undefined) resolved.clip.color = props.color;
        if (props.muted !== undefined) resolved.clip.muted = props.muted;
        if (props.looping !== undefined) resolved.clip.looping = props.looping;
        return Promise.resolve();
      },
      () => this.#resolver.resolveClip(id),
    );
    const resolved = this.#resolver.resolveClip(id);
    return clipInfo(resolved.clip, id, resolved.location, resolved.slotId, resolved.sceneIndex);
  }

  async deleteTrack(id: TrackId): Promise<void> {
    await this.#write(
      () => {
        const { track } = this.#resolver.resolveTrack(id);
        return this.#resolver.song.deleteTrack(track);
      },
      () => this.#resolver.resolveTrack(id),
    );
  }

  async deleteClip(id: ClipId): Promise<void> {
    await this.#write(
      () => {
        const target = this.#resolver.resolveClipForDelete(id);
        if (target.kind === 'session') {
          // ClipSlot.deleteClip(): empties the slot (the slot remains, reports empty).
          return target.slot.deleteClip();
        }
        // Arrangement clip: Track.deleteClip(clip).
        return target.track.deleteClip(target.clip);
      },
      () => this.#resolver.resolveClipForDelete(id),
    );
  }

  async createArrangementMidiClip(
    id: TrackId,
    startBeat: number,
    lengthBeats: number,
  ): Promise<ClipInfo> {
    if (!(startBeat >= 0) || !Number.isFinite(startBeat)) {
      throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
    }
    if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
      throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
    }
    const created = await this.#write(() => {
      const { track } = this.#resolver.resolveTrackOfKind(id, 'midi');
      // MidiTrack.createMidiClip(startTime, duration) takes two positional beat values.
      return track.createMidiClip(startBeat, lengthBeats);
    });
    const { index } = this.#resolver.resolveTrackOfKind(id, 'midi');
    return clipInfo(created, this.#references.issueClip(created, index, -1), 'arrangement');
  }

  async createTakeLane(id: TrackId, name?: string): Promise<TakeLaneInfo> {
    if (name !== undefined && this.#txDepth > 0) {
      throw badInput(
        'A take lane name depends on the asynchronous creator result and cannot share this transaction.',
        'Create the take lane first, then set its name in a second transaction.',
      );
    }
    this.#resolver.resolveTrack(id);
    const created = await this.#write(
      () => {
        const { track } = this.#resolver.resolveTrack(id);
        // Track.createTakeLane() appends to takeLanes and takes no arguments.
        return track.createTakeLane();
      },
      () => this.#resolver.resolveTrack(id),
    );
    const { track, index } = this.#resolver.resolveTrack(id);
    const laneIndex = track.takeLanes.findIndex(
      (lane) => lane === created && lane.handle.id === created.handle.id,
    );
    if (laneIndex < 0) throw sdkRejected('Take lane creation did not yield a take lane.');
    const laneId = this.#references.issueTakeLane(created, index, laneIndex);
    return name === undefined ? this.getTakeLane(laneId) : this.setTakeLaneName(laneId, name);
  }

  async setTakeLaneName(id: TakeLaneId, name: string): Promise<TakeLaneInfo> {
    await this.#write(
      () => {
        // TakeLane.name is a sync setter.
        this.#resolver.resolveTakeLane(id).lane.name = name;
        return Promise.resolve();
      },
      () => this.#resolver.resolveTakeLane(id),
    );
    return this.getTakeLane(id);
  }

  async createTakeLaneMidiClip(
    id: TakeLaneId,
    startBeat: number,
    lengthBeats: number,
  ): Promise<ArrangementClipInfo> {
    if (!(startBeat >= 0) || !Number.isFinite(startBeat)) {
      throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
    }
    if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
      throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
    }
    this.#assertTakeLaneOfKind(id, 'midi');
    const created = await this.#write(
      () => {
        this.#assertTakeLaneOfKind(id, 'midi');
        // TakeLane.createMidiClip(startTime, duration) takes two positional beat values.
        return this.#resolver.resolveTakeLane(id).lane.createMidiClip(startBeat, lengthBeats);
      },
      () => this.#resolver.resolveTakeLane(id),
    );
    const { trackIndex, laneIndex } = this.#resolver.resolveTakeLane(id);
    return this.#laneClipInfo(created, trackIndex, laneIndex, -1);
  }

  async createTakeLaneAudioClip(
    id: TakeLaneId,
    args: CreateAudioClipArgs,
  ): Promise<ArrangementClipInfo> {
    // Everything that can fail without Live fails here, before anything is queued.
    assertValidAudioClipArgs(args);
    const filePath = validateAudioFilePath(args.filePath);
    this.#assertTakeLaneOfKind(id, 'audio');
    const created = await this.#write(
      () => {
        this.#assertTakeLaneOfKind(id, 'audio');
        // TakeLane.createAudioClip takes one object, like AudioTrack.createAudioClip; keys
        // not given are left out so Live applies its own defaults.
        return this.#resolver.resolveTakeLane(id).lane.createAudioClip({
          filePath,
          startTime: args.startTime,
          ...(args.duration === undefined ? {} : { duration: args.duration }),
          ...(args.isWarped === undefined ? {} : { isWarped: args.isWarped }),
          ...(args.loopSettings === undefined ? {} : { loopSettings: { ...args.loopSettings } }),
        });
      },
      () => this.#resolver.resolveTakeLane(id),
    );
    const { trackIndex, laneIndex } = this.#resolver.resolveTakeLane(id);
    return this.#laneClipInfo(created, trackIndex, laneIndex, -1);
  }

  /** Resolve a take lane and check its track is of `kind` (sync, no write). */
  #assertTakeLaneOfKind(id: TakeLaneId, kind: TrackKind): void {
    const { track } = this.#resolver.resolveTakeLane(id);
    if (trackKind(track) !== kind) {
      throw wrongType(
        id,
        kind === 'midi' ? 'take lane of a MIDI track' : 'take lane of an audio track',
      );
    }
  }

  async createArrangementAudioClip(id: TrackId, args: CreateAudioClipArgs): Promise<ClipInfo> {
    // Everything that can fail without Live fails here, before anything is queued: the rules
    // in core, then the file on disk. No path reaches the SDK without both.
    assertValidAudioClipArgs(args);
    const filePath = validateAudioFilePath(args.filePath);
    this.#resolver.resolveTrackOfKind(id, 'audio');
    const created = await this.#write(
      () => {
        const { track } = this.#resolver.resolveTrackOfKind(id, 'audio');
        // AudioTrack.createAudioClip takes one object, with startTime required; the other
        // keys are left out when not given so Live applies its own defaults.
        return track.createAudioClip({
          filePath,
          startTime: args.startTime,
          ...(args.duration === undefined ? {} : { duration: args.duration }),
          ...(args.isWarped === undefined ? {} : { isWarped: args.isWarped }),
          ...(args.loopSettings === undefined ? {} : { loopSettings: { ...args.loopSettings } }),
        });
      },
      () => this.#resolver.resolveTrackOfKind(id, 'audio'),
    );
    const { index } = this.#resolver.resolveTrackOfKind(id, 'audio');
    return clipInfo(created, this.#references.issueClip(created, index, -1), 'arrangement');
  }

  async createSessionAudioClip(
    id: ClipSlotId,
    args: CreateSessionAudioClipArgs,
  ): Promise<ClipInfo> {
    assertValidAudioClipArgs(args);
    const filePath = validateAudioFilePath(args.filePath);
    this.#assertAudioSlot(id);
    const created = await this.#write(
      () => {
        const { slot } = this.#assertAudioSlot(id);
        // ClipSlot.createAudioClip takes one object; optional keys are left out when unset.
        return slot.createAudioClip({
          filePath,
          ...(args.isWarped === undefined ? {} : { isWarped: args.isWarped }),
          ...(args.loopSettings === undefined ? {} : { loopSettings: { ...args.loopSettings } }),
        });
      },
      () => this.#resolver.resolveSlot(id),
    );
    const { trackIndex, slotIndex, slot } = this.#resolver.resolveSlot(id);
    return clipInfo(
      created,
      this.#references.issueClip(created, trackIndex, slotIndex),
      'session',
      this.#references.issueClipSlot(slot, trackIndex, slotIndex),
      slotIndex,
    );
  }

  /** Resolve a slot and check it is an empty slot of an audio track (sync, no write). */
  #assertAudioSlot(id: ClipSlotId): ReturnType<Resolver['resolveSlot']> {
    const resolved = this.#resolver.resolveSlot(id);
    if (!(resolved.track instanceof AudioTrack)) throw wrongType(id, 'audio track clip slot');
    if (resolved.slot.clip !== null) {
      throw sdkRejected(
        `Clip slot "${id}" is already occupied.`,
        'Pick an empty slot or clear it first.',
      );
    }
    return resolved;
  }

  async setAudioWarp(id: ClipId, patch: AudioWarpPatch): Promise<ClipInfo> {
    assertValidAudioWarpPatch(patch);
    const before = this.#resolver.resolveClip(id);
    if (!(before.clip instanceof AudioClip)) throw wrongType(id, 'audio clip');
    await this.#write(
      () => {
        const { clip } = this.#resolver.resolveClip(id);
        if (!(clip instanceof AudioClip)) throw wrongType(id, 'audio clip');
        // warping and warpMode are sync setters on AudioClip.
        if (patch.warping !== undefined) clip.warping = patch.warping;
        if (patch.warpMode !== undefined) clip.warpMode = warpModeValue(patch.warpMode);
        return Promise.resolve();
      },
      () => this.#resolver.resolveClip(id),
    );
    const resolved = this.#resolver.resolveClip(id);
    return clipInfo(resolved.clip, id, resolved.location, resolved.slotId, resolved.sceneIndex);
  }

  async importIntoProject(filePath: string): Promise<ImportResult> {
    const sourcePath = validateAudioFilePath(filePath);
    if (this.#txDepth > 0) {
      throw badInput(
        'A file import cannot run inside a transaction or batch.',
        'Call the import on its own, then use the imported path.',
      );
    }
    // A file copy: not wrapped in a transaction (nothing to undo), queued so the I/O does
    // not interleave with writes, like renderTrack.
    const importedPath = await this.#queue.run(async () => {
      try {
        return await this.#context.resources.importIntoProject(sourcePath);
      } catch (error) {
        throw importRefused(
          filePath,
          error,
          hostCanRead(sourcePath),
          this.getEnvironment().tempDirectory,
        );
      }
    });
    return { sourcePath: filePath, importedPath };
  }

  async clearClipsInRange(id: TrackId, startBeat: number, endBeat: number): Promise<void> {
    if (!(startBeat >= 0) || !Number.isFinite(startBeat)) {
      throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
    }
    if (!Number.isFinite(endBeat) || !(endBeat > startBeat)) {
      throw badInput(
        `endBeat ${String(endBeat)} must be greater than startBeat ${String(startBeat)}.`,
      );
    }
    await this.#write(() => {
      const { track } = this.#resolver.resolveTrack(id);
      // Track.clearClipsInRange(startTime, endTime) truncates clips that overlap a
      // boundary; it does not delete them.
      return track.clearClipsInRange(startBeat, endBeat);
    });
  }

  async createCuePoint(beat: number, name?: string): Promise<CuePointInfo> {
    if (!Number.isFinite(beat) || beat < 0) {
      throw badInput(`Cue point beat ${String(beat)} must be a non-negative number.`);
    }
    if (name !== undefined && this.#txDepth > 0) {
      throw badInput(
        'A cue point name depends on the asynchronous creator result and cannot share this transaction.',
        'Create the cue point first, then set its name in a second transaction.',
      );
    }
    const created = await this.#write(() => this.#resolver.song.createCuePoint(beat));
    const index = this.#resolver.song.cuePoints.findIndex(
      (cuePoint) => cuePoint === created && cuePoint.handle.id === created.handle.id,
    );
    if (index < 0) throw sdkRejected('Cue point creation did not yield a cue point.');
    const id = this.#references.issueCuePoint(created, index);
    const info = cuePointInfo(id, created.time, created.name);
    return name === undefined ? info : this.setCuePointName(id, name);
  }

  async setCuePointName(id: CuePointId, name: string): Promise<CuePointInfo> {
    const cuePoints = this.#resolver.song.cuePoints;
    await this.#write(
      () => {
        const cuePoint = this.#references.resolveCuePoint(id) as (typeof cuePoints)[number];
        cuePoint.name = name;
        return Promise.resolve();
      },
      () => this.#references.resolveCuePoint(id),
    );
    const cuePoint = this.#references.resolveCuePoint(id) as (typeof cuePoints)[number];
    return cuePointInfo(id, cuePoint.time, cuePoint.name);
  }

  async setParam(id: ParamId, value: number): Promise<DeviceParamInfo> {
    await this.#write(
      () => {
        const fresh = this.#resolver.resolveParam(id);
        if (!Number.isFinite(value) || value < fresh.min || value > fresh.max) {
          throw badInput(
            `Value ${String(value)} is outside the parameter range ${String(
              fresh.min,
            )}..${String(fresh.max)}.`,
          );
        }
        // DeviceParameter.setValue(value) is ASYNC; return it for the transaction to
        // batch. It rejects with Error(message) on host refusal -> surfaces upstream.
        return fresh.setValue(value);
      },
      () => this.#resolver.resolveParam(id),
    );
    const fresh = this.#resolver.resolveParam(id);
    return paramInfo(fresh, id);
  }

  async insertDevice(id: TrackId, deviceName: string, index: number): Promise<DeviceInfo> {
    if (!Number.isInteger(index) || index < 0) {
      throw badInput(`Device index ${String(index)} must be a non-negative integer.`);
    }
    const device = await this.#write(() => {
      const { track } = this.#resolver.resolveAnyTrack(id);
      // Track.insertDevice(deviceName, index): built-in Live devices ONLY; rejects on an
      // unknown name (-> SDK_REJECTED upstream). index is a public number.
      return track.insertDevice(deviceName, index);
    });
    const { locator } = this.#resolver.resolveDevice(this.#references.issueDeviceAt(device, [-1]));
    const parameters = await Promise.all(
      device.parameters.map((param, parameterIndex) =>
        paramInfo(param, this.#references.issueParameterAt(param, locator, parameterIndex)),
      ),
    );
    return deviceInfo(device, this.#references.issueDeviceAt(device, locator), parameters);
  }

  async insertChain(id: DeviceId, index: number): Promise<ChainSummary> {
    if (!Number.isInteger(index) || index < 0) {
      throw badInput(`Chain index ${String(index)} must be a non-negative integer.`);
    }
    const before = this.#resolver.resolveDevice(id).device;
    if (!(before instanceof RackDevice)) {
      throw wrongType(id, 'rack');
    }
    // RackDevice.insertChain(index): index in [0, chains.length]. Checked here so a bad
    // index is a clean BAD_INPUT before anything is queued, and again in the write because
    // the queue may have waited.
    const chainCount = (before.chains as Chain<V>[]).length;
    if (index > chainCount) {
      throw badInput(
        `Chain index ${String(index)} must be an integer from 0 to ${String(chainCount)}.`,
      );
    }
    const chain = await this.#write(
      () => {
        const { device } = this.#resolver.resolveDevice(id);
        if (!(device instanceof RackDevice)) throw wrongType(id, 'rack');
        const count = (device.chains as Chain<V>[]).length;
        // RackDevice.insertChain(index): index in [0, chains.length]. Checked again here
        // because the queue may have waited.
        if (index > count) {
          throw badInput(
            `Chain index ${String(index)} must be an integer from 0 to ${String(count)}.`,
          );
        }
        return device.insertChain(index);
      },
      () => this.#resolver.resolveDevice(id),
    );
    const { locator } = this.#resolver.resolveChain(this.#references.issueChain(chain, [-1]));
    return this.#chainSummary(
      chain,
      locator,
      locator[locator.length - 1]!,
      (locator.length - 1) / 2,
    );
  }

  async setChainReceivingNote(id: ChainId, note: number): Promise<ChainSummary> {
    assertValidReceivingNote(note);
    if (!(this.#resolver.resolveChain(id).chain instanceof DrumChain)) {
      throw wrongType(id, 'Drum Rack chain');
    }
    await this.#write(
      () => {
        const { chain } = this.#resolver.resolveChain(id);
        if (!(chain instanceof DrumChain)) throw wrongType(id, 'Drum Rack chain');
        // DrumChain.receivingNote is a sync setter.
        chain.receivingNote = note;
        return Promise.resolve();
      },
      () => this.#resolver.resolveChain(id),
    );
    const { chain, locator } = this.#resolver.resolveChain(id);
    return this.#chainSummary(
      chain,
      locator,
      locator[locator.length - 1]!,
      (locator.length - 1) / 2,
    );
  }

  checkAudioFile(filePath: string): string {
    return validateAudioFilePath(filePath);
  }

  async loadSample(id: DeviceId, filePath: string): Promise<DeviceSummary> {
    const validated = validateAudioFilePath(filePath);
    if (!(this.#resolver.resolveDevice(id).device instanceof Simpler)) {
      throw wrongType(id, 'Simpler');
    }
    await this.#write(
      () => {
        const { device } = this.#resolver.resolveDevice(id);
        if (!(device instanceof Simpler)) throw wrongType(id, 'Simpler');
        // Simpler.replaceSample(filePath): async; the returned Sample is not needed.
        return device.replaceSample(validated);
      },
      () => this.#resolver.resolveDevice(id),
    );
    const { device, locator } = this.#resolver.resolveDevice(id);
    return this.#deviceSummary(device, locator, false, 0);
  }

  async insertChainDevice(id: ChainId, deviceName: string, index: number): Promise<DeviceInfo> {
    if (!Number.isInteger(index) || index < 0) {
      throw badInput(`Device index ${String(index)} must be a non-negative integer.`);
    }
    this.#resolver.resolveChain(id);
    const device = await this.#write(
      () => {
        const { chain } = this.#resolver.resolveChain(id);
        // Chain.insertDevice(deviceName, index): built-in Live devices ONLY.
        return chain.insertDevice(deviceName, index);
      },
      () => this.#resolver.resolveChain(id),
    );
    const { locator } = this.#resolver.resolveDevice(this.#references.issueDeviceAt(device, [-1]));
    const parameters = await Promise.all(
      device.parameters.map((param, parameterIndex) =>
        paramInfo(param, this.#references.issueParameterAt(param, locator, parameterIndex)),
      ),
    );
    return deviceInfo(device, this.#references.issueDeviceAt(device, locator), parameters);
  }

  async renderTrack(id: TrackId, startBeat: number, endBeat: number): Promise<RenderResult> {
    // A render produces a file and does NOT change the Set, so it is NOT wrapped in a
    // transaction (nothing to undo). It is queued so the I/O does not interleave with
    // structural writes. renderPreFxAudio takes an AudioTrack only.
    if (!Number.isFinite(startBeat) || startBeat < 0) {
      throw badInput(`startBeat ${String(startBeat)} must be a finite non-negative number.`);
    }
    if (!Number.isFinite(endBeat) || !(endBeat > startBeat)) {
      throw badInput(
        `endBeat ${String(endBeat)} must be greater than startBeat ${String(startBeat)}.`,
      );
    }
    return this.#queue.run(async () => {
      const { track } = this.#resolver.resolveTrackOfKind(id, 'audio');
      const path = await this.#context.resources.renderPreFxAudio(track, startBeat, endBeat);
      return { path, track: track.name };
    });
  }

  async analyzeTrackLoudness(
    id: TrackId,
    startBeat: number,
    endBeat: number,
  ): Promise<TrackLoudnessInfo> {
    // renderTrack validates the bounds and refuses a non-audio track before it renders. The
    // decode and delete run after the queue slot is released, so they never hold up writes.
    const render = await this.renderTrack(id, startBeat, endBeat);
    return measureRenderedTrack(render, decodeAudioFile, removeFile);
  }

  recordSelection(input: SelectionRecordInput): StoredSelection {
    return this.#selections.record(input);
  }

  peekSelection(): StoredSelection | null {
    return this.#selections.peek();
  }

  // --- transaction grouping (one call = one undo, sync callback contract) ---

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    // The SDK contract: the callback is SYNCHRONOUS and returns a Promise (typically
    // Promise.all([...])). An async callback is the most common misuse (you cannot await
    // inside withinTransaction), so reject it before running anything, matching
    // FakeLiveBridge and the port's documented BAD_INPUT.
    if (isAsyncFunction(fn)) {
      throw badInput(
        'transaction callback must be synchronous (not async).',
        'Make the callback synchronous and return Promise.all([...]) of your mutations.',
      );
    }
    // One queued unit, one withinTransaction. Inside the callback each bridge mutation
    // sees #txDepth > 0 and runs inline (no queue hop, no own transaction), so the SDK
    // records a single undo step for the whole batch. Each mutation's structural op is
    // INITIATED synchronously during fn()'s synchronous run (an async method runs
    // synchronously up to its first await), so all ops land inside this transaction.
    return this.#enqueue(() => this.#runTransactionBody(fn));
  }

  /**
   * Run a transaction callback with `#txDepth` raised for the duration of its
   * SYNCHRONOUS execution, validate it returned a thenable, and hand that Promise back
   * to `withinTransaction` to batch. `#txDepth` is lowered as soon as `fn()` returns
   * (its structural ops are already initiated synchronously; the awaited continuations
   * only build read DTOs, which must not be inside the transaction).
   */
  #runTransactionBody<T>(fn: () => Promise<T>): Promise<T> {
    this.#txDepth += 1;
    try {
      const value = fn();
      if (!isThenable(value)) {
        throw badInput(
          'transaction callback must return a Promise.',
          'Make the callback synchronous and return Promise.all([...]) of your mutations.',
        );
      }
      return value;
    } finally {
      this.#txDepth -= 1;
    }
  }
}
