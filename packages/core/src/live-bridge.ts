/**
 * The `LiveBridge` port: the entire contract between the MCP tool layer and the
 * Ableton object model.
 *
 * This interface mirrors the SDK shape documented in API_REFERENCE.md but speaks
 * plain DTOs and opaque session references, never `Handle`/`bigint` and never
 * an SDK type. Two implementations exist:
 *  - {@link FakeLiveBridge} (this package, for tests and the out-of-Live playground), and
 *  - `AbletonLiveBridge` (the extension shell). In the extension package the SDK is
 *    imported only by the adapter, the five command modules, and `activate()`, all
 *    excluded from the committed CI tsconfig.
 *
 * It is the seam the Loophole Bridge tools sit on: each read tool calls one read
 * method and shapes the result; each write tool calls one mutation method, which is
 * itself one queued transaction (one undo). Mutations return the rich post-write DTO
 * so a tool can report the resulting state without a follow-up read.
 *
 * Contract rules, taken verbatim from the SDK semantics:
 *  1. Most reads are handle-backed getters and are SYNCHRONOUS (`getSongOverview`,
 *     `listTracks`, `findTrack`, `listClips`, `getNotes`, `listScenes`). They return a
 *     snapshot, never a Promise. The two exceptions are `listDeviceParams` and
 *     `getTrackMixer`: a parameter's live value comes from `DeviceParameter.getValue()`,
 *     the only asynchronous getter used by this port, so these reads return a Promise.
 *     They are still pure reads: they open no transaction and add no undo step.
 *  2. Mutations are ASYNC and return Promises (`setTempo`, `setTrackProps`,
 *     `setNotes`, `setClipProps`, `createTrack`, `createMidiClip`,
 *     `createArrangementMidiClip`, `createArrangementAudioClip`, `clearClipsInRange`,
 *     `createCuePoint`, `deleteTrack`, `deleteClip`, `setParam`, `insertDevice`,
 *     `renderTrack`). Always `await` them. Each is one queued transaction = one undo
 *     (and collapses to zero extra undo steps when called inside
 *     {@link LiveBridge.transaction}).
 *  3. Group several mutations into ONE user-facing undo step with
 *     {@link LiveBridge.transaction}, mirroring the SDK's `withinTransaction`.
 *  4. Referencing a deleted or unknown id throws a `BridgeError` with code
 *     `STALE_REFERENCE`; referencing the wrong object kind throws `WRONG_TYPE`.
 *  5. A track reference has a role (regular, return or main). Methods that take a
 *     `TrackId` accept any role unless they say "regular track": clip, Arrangement,
 *     render, delete and duplicate methods throw `WRONG_TYPE` for a return or main track.
 */

import type {
  ArrangementClipInfo,
  TakeLaneInfo,
  DeviceTarget,
  EnvironmentInfo,
  ChainMixerInfo,
  ChainTarget,
  SlotTarget,
  TrackTarget,
  ChainSummary,
  AudioWarpPatch,
  ClipInfo,
  ClipPropsPatch,
  CreateAudioClipArgs,
  CreateSessionAudioClipArgs,
  ImportResult,
  CuePointInfo,
  DeviceInfo,
  DeviceParamInfo,
  DeviceSummary,
  ListDevicesOptions,
  MixerPatch,
  NoteDTO,
  PopulatedClipInfo,
  RenderResult,
  TrackLoudnessInfo,
  SceneInfo,
  SetNotesResult,
  SongOverview,
  TrackDeviceParamInfo,
  TrackDetail,
  WarpMarkerInfo,
  TrackInfo,
  TrackKind,
  TrackMatch,
  TrackMixerInfo,
  TrackPropsPatch,
} from './dtos.js';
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
} from './ids.js';
import type { ProgressControl } from './progress.js';
import type { SelectionRecordInput, StoredSelection } from './selection-store.js';

export interface LiveBridge {
  // --- reads: synchronous handle-backed getters, return a snapshot ---

  /**
   * Snapshot of the Set: tempo, scale, grid, object counts, and a flat list of
   * tracks with opaque references. A summary, not a full dump; drill down with the list/read
   * methods. Backs `live_get_song_overview`.
   */
  getSongOverview(): SongOverview;

  /**
   * All non-return, non-main tracks, in track order. Matches the SDK's `tracks`
   * (which excludes return and main tracks). Backs the overview, the find, and the
   * track resource.
   */
  listTracks(): readonly TrackInfo[];

  /**
   * Where the host runs the extension: the temp and storage directories and the Live UI
   * language, each `null` when the host reports none. Synchronous, no undo step. Backs
   * `live_get_environment`. It never reports the host's user id.
   */
  getEnvironment(): EnvironmentInfo;

  /**
   * Every track of the Set, any role, in the order regular tracks, return tracks, main
   * track (the order {@link LiveBridge.listMixer} uses), each as a {@link TrackDetail}:
   * mute, solo, muted-via-solo, arm, group membership and device count. Synchronous
   * snapshot, no undo step. Backs `live_list_tracks`, which joins it with `listMixer`.
   */
  listTrackDetails(): readonly TrackDetail[];

  /**
   * A track of ANY role (regular, return or main) as a write target: its kind, role and
   * device count. Lets a multi-step tool refuse a stale, return or main track, or an insert
   * index past the end, before it copies a file or writes anything. Synchronous, no undo
   * step.
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is gone, `WRONG_TYPE` if the id is
   *   not a track.
   */
  getTrackTarget(trackId: TrackId): TrackTarget;

  /**
   * The Session slot an audio clip would be created in: the kind of its track and whether
   * it already holds a clip. Lets the audio tools refuse a MIDI track's slot or an
   * occupied slot before the file is copied. Synchronous, no undo step.
   *
   * @throws BridgeError `STALE_REFERENCE`, or `WRONG_TYPE` if the id is not a clip slot.
   */
  getSlotTarget(slotId: ClipSlotId): SlotTarget;

  /**
   * What a rack chain belongs to: its rack's type and the kind and role of the track that
   * holds it. Lets `live_load_sample` refuse a chain that cannot hold an instrument before
   * the file is copied. Synchronous, no undo step.
   *
   * @throws BridgeError `STALE_REFERENCE`, or `WRONG_TYPE` if the id is not a chain.
   */
  getChainTarget(chainId: ChainId): ChainTarget;

  /**
   * Resolve a human track query (name or substring, case-insensitive) to the
   * matching opaque track references, each as `{ name, id, type }`. Returns an empty
   * array when nothing matches; does not throw on no match (an empty result is a
   * valid answer). Backs `live_find_track`.
   */
  findTrack(query: string): readonly TrackMatch[];

  /**
   * Clips on a track: both Session-view clips (from clip slots) and Arrangement
   * clips, each tagged with its `location` and `kind`, and each carrying its loop
   * geometry including `endMarker` (so Set Janitor's loop-overrun rule can compare
   * `endMarker > loopEnd` through the port). Empty Session slots are reported too (as
   * `kind: 'empty'` entries carrying their `slotId`, with `endMarker: 0`) so the model
   * knows where it can create a clip. Backs `live_list_clips`.
   *
   * @throws BridgeError `STALE_REFERENCE` if `trackId` is unknown/deleted,
   *   `WRONG_TYPE` if it does not resolve to a track.
   */
  listClips(trackId: TrackId): readonly ClipInfo[];

  /**
   * One clip (Session or Arrangement) as the same {@link PopulatedClipInfo} that
   * {@link LiveBridge.listClips} reports for it: geometry, flags, and for a Session clip
   * its parent slot reference and scene index. Synchronous snapshot, no undo step.
   * Backs `live_get_clip` and lets `live_delete_clip` report the slot a Session clip
   * leaves behind (read before the delete, because the clip id is stale afterwards).
   *
   * @throws BridgeError `STALE_REFERENCE` if the clip is gone, `WRONG_TYPE` if the id
   *   is not a clip (an empty-slot reference is a slot, not a clip).
   */
  getClip(clipId: ClipId): PopulatedClipInfo;

  /**
   * The take lanes of one regular track, in order, each with its clips (a lane clip is an
   * Arrangement clip with a normal clip reference). An empty array when the track has no
   * take lanes. Synchronous snapshot, no undo step. Backs `live_list_take_lanes`.
   *
   * @throws BridgeError `STALE_REFERENCE`, or `WRONG_TYPE` for a return or main track or an
   *   id that is not a track.
   */
  listTakeLanes(trackId: TrackId): readonly TakeLaneInfo[];

  /**
   * One take lane with its clips: the same {@link TakeLaneInfo} that
   * {@link LiveBridge.listTakeLanes} reports for it.
   *
   * @throws BridgeError `STALE_REFERENCE` if the lane is gone, `WRONG_TYPE` if the id is not
   *   a take lane.
   */
  getTakeLane(laneId: TakeLaneId): TakeLaneInfo;

  /**
   * The warp markers of an audio clip, in the order the SDK lists them: each pairs a
   * position in the source audio (`sampleTime`) with a position in the clip in beats
   * (`beatTime`). Synchronous snapshot, no undo step. Backs the warp marker list of
   * `live_get_clip`.
   *
   * @throws BridgeError `STALE_REFERENCE` if the clip is gone, `WRONG_TYPE` if it is a
   *   MIDI clip.
   */
  getWarpMarkers(clipId: ClipId): readonly WarpMarkerInfo[];

  /**
   * The MIDI notes of a clip, cloned (the SDK contract is read-array, map,
   * assign-back; callers must not mutate the returned objects in place). Backs
   * `live_get_notes`.
   *
   * @throws BridgeError `STALE_REFERENCE` if the clip is gone, `WRONG_TYPE` if the
   *   reference is not a MIDI clip.
   */
  getNotes(clipId: ClipId): readonly NoteDTO[];

  /**
   * Every device parameter on a track, each as a {@link DeviceParamInfo} carrying an
   * opaque {@link ParamId}, so the model can obtain a parameter reference to pass to
   * {@link LiveBridge.setParam}. Backs the `ableton://track/{i}` resource.
   *
   * ASYNC because each parameter's `value` is read with `DeviceParameter.getValue()`,
   * the only asynchronous getter used by this port, so the real adapter returns the
   * live value rather than a placeholder. It is still a pure read: it opens NO
   * transaction and adds NO undo step.
   *
   * @throws BridgeError `STALE_REFERENCE` if `trackId` is unknown/deleted,
   *   `WRONG_TYPE` if it does not resolve to a track.
   */
  listDeviceParams(trackId: TrackId): Promise<readonly TrackDeviceParamInfo[]>;

  /**
   * The top-level devices on a track, in chain order, each as a {@link DeviceSummary}
   * (id, name, type, parameter count). A rack also reports `chainCount`. With
   * `includeChains`, each rack lists its chains (each with a {@link ChainId}, its index and
   * its devices, for a Drum Rack also the receiving note) and the devices in them,
   * recursively, down to `MAX_CHAIN_DEPTH` levels; a rack at the cap is marked
   * `chainsTruncated` and lists no chains. Synchronous: every getter it touches is a sync
   * snapshot. Pure read, no undo step.
   */
  listDevices(trackId: TrackId, options?: ListDevicesOptions): readonly DeviceSummary[];

  /**
   * One device with all its parameters, including a device inside a rack chain (any
   * depth). ASYNC for the same reason as {@link LiveBridge.listDeviceParams}: each value
   * comes from `getValue()`. Pure read, no undo step.
   */
  getDeviceParams(deviceId: DeviceId): Promise<DeviceInfo>;

  /**
   * The mixer of one rack chain: volume, panning and every send, each an addressable
   * parameter. A chain send names no return track (the SDK exposes none for racks).
   * ASYNC (`getValue()`). Pure read, no undo step.
   *
   * @throws BridgeError `STALE_REFERENCE` if the chain is gone, `WRONG_TYPE` if the id is
   *   not a chain.
   */
  getChainMixer(chainId: ChainId): Promise<ChainMixerInfo>;

  /**
   * A device anywhere in a rack tree as a read target: its name and type, the track that
   * holds it, the chain it sits in (null on the track itself), and for a Simpler its sample
   * path. Lets a caller that holds only a device reference (for example the "Send to
   * Loophole" selection) say what it points at. Synchronous, no undo step.
   *
   * @throws BridgeError `STALE_REFERENCE` if the device is gone, `WRONG_TYPE` if the id is
   *   not a device.
   */
  getDeviceTarget(deviceId: DeviceId): DeviceTarget;

  /**
   * Check an audio file path the way the audio calls do (absolute, allowed extension, no
   * UNC or `..`, and in the adapter an existing regular file) WITHOUT calling Live, and
   * return it normalised. Lets a multi-step tool refuse a bad path before its first
   * structural write. Synchronous, no undo step.
   *
   * @throws BridgeError `BAD_INPUT`.
   */
  checkAudioFile(filePath: string): string;

  /**
   * One parameter's current snapshot, including `valueItems` for a quantized parameter.
   * Used to resolve a label or a reset to a number before `setParam`. ASYNC (`getValue()`).
   * Pure read, no undo step.
   */
  getParam(paramId: ParamId): Promise<DeviceParamInfo>;

  /**
   * Every scene in the Set, in scene order, each as a {@link SceneInfo} carrying its
   * opaque {@link import("./ids.js").SceneId}, name, and (read-only) tempo / time
   * signature. Mirrors `Song.scenes`. Session-to-Song reads this so the user can
   * map each scene to a song section.
   */
  listScenes(): readonly SceneInfo[];

  /**
   * Every Arrangement cue point, sorted by time. Pure read, no undo step. Backs
   * `live_list_cue_points`; the references resolve for {@link LiveBridge.setCuePointName}
   * and {@link LiveBridge.deleteCuePoint}.
   */
  listCuePoints(): readonly CuePointInfo[];

  /**
   * The mixer of any track (regular, return or main): volume, panning and every send,
   * each as an addressable {@link DeviceParamInfo} with `min` / `max` / `defaultValue` /
   * `value`, plus the track's role. Each send also names the return track it feeds
   * (`sends[i]` feeds `returnTracks[i]`, a Live convention that is inferred, not
   * documented). ASYNC because each live `value` comes from `DeviceParameter.getValue()`.
   * Pure read: NO transaction and NO undo step. Gain Stage Doctor computes a trim from
   * `volume` and commits it through {@link LiveBridge.setParam} with `volume.id`.
   *
   * @throws BridgeError `STALE_REFERENCE` if `trackId` is unknown/deleted,
   *   `WRONG_TYPE` if it does not resolve to a track.
   */
  getTrackMixer(trackId: TrackId): Promise<TrackMixerInfo>;

  /**
   * The mixer of every track: regular tracks in order, then return tracks, then the main
   * track. ASYNC for the same reason as {@link LiveBridge.getTrackMixer}. Pure read.
   */
  listMixer(): Promise<readonly TrackMixerInfo[]>;

  // --- mutations: async, awaitable, each ONE queued transaction = ONE undo ---

  /**
   * Append a new empty take lane to a regular track (`Track.createTakeLane`). Without a
   * name it is one undo step. With a name it is two writes, create then rename, because the
   * lane exists only after the first; that cannot join a surrounding
   * {@link LiveBridge.transaction}, so inside one it throws `BAD_INPUT`. Resolves to the new
   * lane.
   *
   * @throws BridgeError `STALE_REFERENCE`, `WRONG_TYPE` for a return or main track.
   */
  createTakeLane(trackId: TrackId, name?: string): Promise<TakeLaneInfo>;

  /**
   * Rename a take lane (`TakeLane.name` setter), one write. Resolves to the lane after the
   * write.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` for a bad `laneId`.
   */
  setTakeLaneName(laneId: TakeLaneId, name: string): Promise<TakeLaneInfo>;

  /**
   * Create an empty MIDI clip on a take lane of a MIDI track (`TakeLane.createMidiClip`),
   * starting at `startBeat` for `lengthBeats`. One write.
   *
   * @throws BridgeError `STALE_REFERENCE`, `WRONG_TYPE` if the lane's track is not a MIDI
   *   track, `BAD_INPUT` for a bad position or length.
   */
  createTakeLaneMidiClip(
    laneId: TakeLaneId,
    startBeat: number,
    lengthBeats: number,
  ): Promise<ArrangementClipInfo>;

  /**
   * Create an audio clip from a file on a take lane of an audio track
   * (`TakeLane.createAudioClip`), with the same argument rules as
   * {@link LiveBridge.createArrangementAudioClip}. One write.
   *
   * @throws BridgeError `STALE_REFERENCE`, `WRONG_TYPE` if the lane's track is not an audio
   *   track, `BAD_INPUT` for a bad file path or arguments.
   */
  createTakeLaneAudioClip(
    laneId: TakeLaneId,
    args: CreateAudioClipArgs,
  ): Promise<ArrangementClipInfo>;

  /**
   * Set the Set tempo in BPM. Resolves to the post-write {@link SongOverview} so the
   * tool can report the new state. Backs `live_set_tempo`.
   *
   * @throws BridgeError `BAD_INPUT` if `bpm` is not a finite positive number.
   */
  setTempo(bpm: number): Promise<SongOverview>;

  /**
   * Apply a partial patch of writable track properties (`name`, `mute`, `solo`,
   * `arm`) in one undo step. Only the keys present are written. Resolves to the
   * post-write {@link TrackInfo}. Backs `live_set_track_props`.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` for a bad `trackId`.
   */
  setTrackProps(trackId: TrackId, props: TrackPropsPatch): Promise<TrackInfo>;

  /**
   * Replace the notes of a MIDI clip wholesale (read-map-assign). Pitches and
   * velocities are clamped to 0..127 to match Live rejecting out-of-range values.
   * Every numeric note field must be finite; starts must be non-negative, durations
   * strictly positive, and probability within 0..1.
   * Resolves to `{ id, name, count }` with the resulting note count. Backs
   * `live_set_notes`.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` as for {@link getNotes}.
   */
  setNotes(clipId: ClipId, notes: readonly NoteDTO[]): Promise<SetNotesResult>;

  /**
   * Write volume, panning and / or send levels of any track (regular, return or main) in
   * one queued transaction. Every value is checked against its parameter's `min..max`,
   * and every send index against the send count, before ANY write, so a bad patch changes
   * nothing. Each field is a `DeviceParameter.setValue` call batched in one
   * `withinTransaction`; two `setParam` writes in one transaction were one undo step in
   * Live, so this is expected to be one step, but a mixed patch has not been measured.
   * Resolves to the post-write {@link TrackMixerInfo}.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` for a bad `trackId`, `BAD_INPUT`
   *   for an empty patch, an out-of-range value, or a missing or repeated send index.
   */
  setMixer(trackId: TrackId, patch: MixerPatch): Promise<TrackMixerInfo>;

  /**
   * Write volume, panning and / or send levels of one rack chain, validated against each
   * parameter's `min..max` and the chain's send count before ANY write, like
   * {@link LiveBridge.setMixer}. Each field is a `DeviceParameter.setValue` batched in one
   * `withinTransaction`; whether a mixed patch is one undo step is NOT verified for chain
   * mixers (a track mixer call was one step in Live 12.4.25). Resolves to the post-write
   * {@link ChainMixerInfo}.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` for a bad `chainId`, `BAD_INPUT`
   *   for an empty patch, an out-of-range value, or a missing or repeated send index.
   */
  setChainMixer(chainId: ChainId, patch: MixerPatch): Promise<ChainMixerInfo>;

  /**
   * Create one new, empty MIDI or audio track. Live inserts it after the last selected
   * track, or appends it when none is selected, and the SDK cannot read or clear the
   * selection, so the position is not controllable: the returned reference is the only
   * reliable handle (the fake appends unless a test selects a track).
   * Resolves to the new {@link TrackInfo}. Naming is a separate call (the SDK cannot
   * create-then-configure in one transaction): use {@link LiveBridge.setTrackProps}.
   * Backs `live_create_track`. Mirrors `Song.createMidiTrack()` /
   * `Song.createAudioTrack()`.
   *
   * @throws BridgeError `SDK_REJECTED` if the host refuses creation.
   */
  createTrack(kind: TrackKind): Promise<TrackInfo>;

  /**
   * Create an empty MIDI clip in a Session clip slot, ready for
   * {@link LiveBridge.setNotes}. Resolves to the new clip's {@link ClipInfo}. Mirrors
   * `ClipSlot.createMidiClip(length)` (a single positional length in beats). Backs
   * `live_create_midi_clip`.
   *
   * @throws BridgeError `STALE_REFERENCE` if the slot is gone, `WRONG_TYPE` if the id
   *   is not a clip slot or the slot is on an audio track, `SDK_REJECTED` if the slot
   *   is already occupied, `BAD_INPUT` if `lengthBeats` is non-finite or not > 0.
   */
  createMidiClip(slotId: ClipSlotId, lengthBeats: number): Promise<ClipInfo>;

  /**
   * Apply a partial patch of writable clip properties (`name`, `color`, `muted`,
   * `looping`). Only the keys present are written. Each is a synchronous SDK property
   * setter; whether several of them share one undo step in Live is not verified (track
   * property setters did not), so callers must not rely on grouping (the fake charges one step for the whole
   * patch). Accepts a Session or Arrangement clip
   * id. Resolves to the post-write {@link ClipInfo}. Mirrors the sync `Clip.name =` /
   * `Clip.color =` setters. Backs Set Janitor recolor/rename and Session-to-Song clip
   * naming/coloring.
   *
   * @throws BridgeError `STALE_REFERENCE` if the clip is gone, `WRONG_TYPE` if the id
   *   is not a clip, `BAD_INPUT` if `color` is not an integer in 0..0xFFFFFF.
   */
  setClipProps(clipId: ClipId, props: ClipPropsPatch): Promise<ClipInfo>;

  /**
   * Duplicate a regular track: clips, devices and mixer values are copied, and every
   * object in the copy has a fresh reference. The copy sits right after the original.
   * Mirrors `Song.duplicateTrack`. Whether Live renames the copy is unverified.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` (a return or main track is
   *   `WRONG_TYPE`).
   */
  duplicateTrack(trackId: TrackId): Promise<TrackInfo>;

  /**
   * Create a scene. `index` is the position it takes (existing scenes from there shift
   * down); `-1` appends. A new, empty clip slot appears at the same position in every
   * regular track, so existing slot and clip references keep pointing at the same
   * clips. Mirrors `Song.createScene(index)`.
   *
   * @throws BridgeError `BAD_INPUT` if `index` is not an integer in `-1..sceneCount`.
   */
  createScene(index: number): Promise<SceneInfo>;

  /**
   * Duplicate a scene: a new scene right after it, with a copy of every track's clip in
   * that scene (fresh references). Mirrors `Song.duplicateScene`.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` for a bad scene id.
   */
  duplicateScene(sceneId: SceneId): Promise<SceneInfo>;

  /**
   * Delete a scene and the clip slot at its position in every regular track. Clip and
   * slot references inside it become stale. Deleting the only remaining scene is
   * `SDK_REJECTED` (Live always keeps one; inferred). Mirrors `Song.deleteScene`.
   */
  deleteScene(sceneId: SceneId): Promise<void>;

  /** Rename a scene (a synchronous SDK setter). Resolves to the post-write scene. */
  setSceneName(sceneId: SceneId, name: string): Promise<SceneInfo>;

  /** Delete a cue point. Its reference becomes stale. Mirrors `Song.deleteCuePoint`. */
  deleteCuePoint(cuePointId: CuePointId): Promise<void>;

  /**
   * Load an audio file into an existing Simpler (`Simpler.replaceSample`) and resolve to
   * the Simpler's {@link DeviceSummary} (its `samplePath` is the new file). The path is
   * validated like {@link LiveBridge.checkAudioFile} before the SDK is called. One queued
   * transaction; modelled as one undo step, NOT measured in Live.
   *
   * @throws BridgeError `STALE_REFERENCE` if the device is gone, `WRONG_TYPE` if it is not
   *   a Simpler, `BAD_INPUT` for a bad path.
   */
  loadSample(deviceId: DeviceId, filePath: string): Promise<DeviceSummary>;

  /**
   * Insert a built-in Live device into a rack chain at an index (`Chain.insertDevice`).
   * Resolves to the new {@link DeviceInfo}. Like {@link LiveBridge.insertDevice} for a
   * track; modelled as one undo step.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` for a bad `chainId`, `BAD_INPUT`
   *   for a negative index, `SDK_REJECTED` for an unknown device name.
   */
  insertChainDevice(chainId: ChainId, deviceName: string, index: number): Promise<DeviceInfo>;

  /**
   * Insert an empty chain into a rack at an index (`RackDevice.insertChain`; the index is
   * `0..chains.length`). Resolves to the new {@link ChainSummary} (its `receivingNote` is
   * whatever Live assigns on a Drum Rack: set it explicitly with
   * {@link LiveBridge.setChainReceivingNote}). Modelled as one undo step, NOT measured.
   *
   * @throws BridgeError `STALE_REFERENCE` if the rack is gone, `WRONG_TYPE` if the device
   *   is not a rack, `BAD_INPUT` for an index outside `0..chains.length`.
   */
  insertChain(rackId: DeviceId, index: number): Promise<ChainSummary>;

  /**
   * Set the MIDI note that triggers a Drum Rack chain (`DrumChain.receivingNote`).
   * Resolves to the chain's {@link ChainSummary}. Modelled as one undo step, NOT measured.
   *
   * @throws BridgeError `STALE_REFERENCE` if the chain is gone, `WRONG_TYPE` if it is not
   *   a Drum Rack chain, `BAD_INPUT` unless `note` is an integer 0..127.
   */
  setChainReceivingNote(chainId: ChainId, note: number): Promise<ChainSummary>;

  /**
   * Delete a device from its track (return and main tracks included) or from a rack
   * chain. Parameter and device references under it become stale. Mirrors
   * `Track.deleteDevice` and `Chain.deleteDevice`.
   */
  deleteDevice(deviceId: DeviceId): Promise<void>;

  /**
   * Duplicate a device: the copy sits right after the original in the same track or rack
   * chain, with its parameter values copied and fresh references. Resolves to the copy's
   * summary. Mirrors `Track.duplicateDevice` and `Chain.duplicateDevice`.
   */
  duplicateDevice(deviceId: DeviceId): Promise<DeviceSummary>;

  /**
   * Delete a track from the Set. Resolves when the track is gone. Mirrors
   * `Song.deleteTrack(track)`. Backs Set Janitor's empty-track removal. After this,
   * ids that referenced the track (or objects under it) are stale.
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is unknown/deleted,
   *   `WRONG_TYPE` if the id is not a track.
   */
  deleteTrack(trackId: TrackId): Promise<void>;

  /**
   * Delete a clip, accepting either a Session clip id (mirrors `ClipSlot.deleteClip()`,
   * which empties the slot) or an Arrangement clip id (mirrors `Track.deleteClip(clip)`).
   * Resolves when the clip is gone. Backs Set Janitor's clip removal. After this, the
   * clip id is stale; for a Session clip the slot remains and reports empty.
   *
   * @throws BridgeError `STALE_REFERENCE` if the clip is gone, `WRONG_TYPE` if the id
   *   is not a clip.
   */
  deleteClip(clipId: ClipId): Promise<void>;

  /**
   * Create an empty MIDI clip on the Arrangement timeline of a track at `startBeat`
   * for `lengthBeats`, ready for {@link LiveBridge.setNotes}. Resolves to the new
   * clip's {@link ClipInfo} (its id is an indexed arrangement clip id,
   * an opaque clip reference. Mirrors `MidiTrack.createMidiClip(startTime, duration)`
   * (positional, beats). Backs Session-to-Song's MIDI placements.
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is gone, `WRONG_TYPE` if it is
   *   not a MIDI track, `BAD_INPUT` if `startBeat` is negative or `lengthBeats` is
   *   non-finite or not > 0.
   */
  createArrangementMidiClip(
    trackId: TrackId,
    startBeat: number,
    lengthBeats: number,
  ): Promise<ClipInfo>;

  /**
   * Create an audio clip on the Arrangement timeline of an audio track by file
   * reference. Resolves to the new clip's {@link ClipInfo} (carrying `filePath`,
   * `warping` and `warpMode`). Mirrors `AudioTrack.createAudioClip({ filePath, startTime,
   * duration?, isWarped?, loopSettings? })`. `duration` omitted means the sample's
   * natural length at the current tempo. The path and the loop settings are validated
   * (see `assertValidAudioClipArgs`) before anything is queued, and the adapter also
   * requires the file to exist. Backs Session-to-Song's audio placements and
   * `live_create_arrangement_audio_clip`. Expected to be one undo step (not verified in Live).
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is gone, `WRONG_TYPE` if it is
   *   not an audio track, `BAD_INPUT` for a bad path, a negative `startTime`, a
   *   `duration` that is not finite and > 0, or a loop setting that breaks an SDK rule.
   */
  createArrangementAudioClip(trackId: TrackId, args: CreateAudioClipArgs): Promise<ClipInfo>;

  /**
   * Create an audio clip in an empty Session clip slot of an audio track. Mirrors
   * `ClipSlot.createAudioClip({ filePath, isWarped?, loopSettings? })`. Validated like
   * {@link LiveBridge.createArrangementAudioClip}. Expected to be one undo step (not verified in Live).
   *
   * @throws BridgeError `STALE_REFERENCE` if the slot is gone, `WRONG_TYPE` if it is on a
   *   MIDI track, `SDK_REJECTED` if the slot is occupied, `BAD_INPUT` as above.
   */
  createSessionAudioClip(slotId: ClipSlotId, args: CreateSessionAudioClipArgs): Promise<ClipInfo>;

  /**
   * Set warping and / or the warp mode of an audio clip (two sync setters in one
   * transaction; one undo step per call is modelled, not measured). Resolves to the
   * post-write {@link ClipInfo}. Idempotent.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` (a MIDI clip), `BAD_INPUT` for an
   *   empty patch.
   */
  setAudioWarp(clipId: ClipId, patch: AudioWarpPatch): Promise<ClipInfo>;

  /**
   * Copy an audio file into the Live project folder (`Resources.importIntoProject`) and
   * resolve to the imported path, which is the path to use in later calls. A file
   * operation: no undo step, queued so it does not interleave with writes. The path is
   * validated (absolute, allowed audio extension, and in the adapter an existing file)
   * before the SDK is called. Cannot run inside `transaction`.
   *
   * @throws BridgeError `BAD_INPUT` for a path that fails validation, `SDK_REJECTED` when
   *   Live refuses the import (Live 12.4.25 does for a file outside Ableton's extension folders).
   */
  importIntoProject(filePath: string): Promise<ImportResult>;

  /**
   * Clear the Arrangement timeline of a track over a beat range, deleting clips fully
   * inside it, TRUNCATING a clip that overlaps one boundary and
   * SPLITTING a clip that spans the whole range (head keeps its reference, tail is a new
   * clip; proven in Live 12.4.25), matching `Track.clearClipsInRange(startTime, endTime)`. Resolves when done. Backs
   * Session-to-Song cleaning the target range before it writes the new arrangement.
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is gone, `WRONG_TYPE` if the id
   *   is not a track, `BAD_INPUT` if a bound is non-finite, either is negative, or
   *   `endBeat <= startBeat`.
   */
  clearClipsInRange(trackId: TrackId, startBeat: number, endBeat: number): Promise<void>;

  /**
   * Create an Arrangement cue point at `beat`. `name` is a compatibility convenience
   * for standalone callers; Session-to-Song creates unnamed cue points and names them
   * in its dependent second phase. With a `name` this is TWO undo steps (the SDK cannot
   * create and rename in one transaction) and it cannot run inside {@link
   * LiveBridge.transaction}.
   */
  createCuePoint(beat: number, name?: string): Promise<CuePointInfo>;

  /** Set a cue point name after its creator returned its opaque reference. */
  setCuePointName(cuePointId: CuePointId, name: string): Promise<CuePointInfo>;

  /**
   * Set one device parameter to a value (within the parameter's own `min..max`).
   * Resolves to the post-write {@link DeviceParamInfo}. Mirrors
   * `DeviceParameter.setValue(value)`. Backs `live_set_param`.
   *
   * @throws BridgeError `STALE_REFERENCE` if the device/param is gone, `WRONG_TYPE`
   *   if the id is not a parameter, `BAD_INPUT` if `value` is outside `min..max`,
   *   `SDK_REJECTED` on host refusal.
   */
  setParam(paramId: ParamId, value: number): Promise<DeviceParamInfo>;

  /**
   * Insert a built-in Live device (e.g. `"Reverb"`, `"EQ Eight"`) onto a track at an
   * index in its device chain. Resolves to the new {@link DeviceInfo} (with its
   * parameters) so the model can immediately address parameters with
   * {@link LiveBridge.setParam}. Built-in devices only; third-party / VST is not
   * supported. Mirrors `Track.insertDevice(deviceName, index)`. Backs
   * `live_insert_device`.
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is gone, `WRONG_TYPE` if the
   *   id is not a track, `BAD_INPUT` for a negative index, `SDK_REJECTED` if
   *   `deviceName` is not a known built-in device.
   */
  insertDevice(trackId: TrackId, deviceName: string, index: number): Promise<DeviceInfo>;

  /**
   * Render a track's pre-FX audio over a beat range to a WAV in the temp directory,
   * and resolve to `{ path, track }`. This produces a file; it does not change the
   * Set, so it is NOT wrapped in a transaction (there is nothing to undo). The render
   * is pre-FX. Mirrors `Resources.renderPreFxAudio(track, startTime, endTime)`. Backs
   * `live_render_track`.
   *
   * @throws BridgeError `STALE_REFERENCE` if the track is gone, `WRONG_TYPE` if the id
   *   is not a track, `BAD_INPUT` if a bound is non-finite, `startBeat` is negative,
   *   or `endBeat <= startBeat`, `UNSUPPORTED` /
   *   `SDK_REJECTED` if the host cannot render this track.
   */
  renderTrack(trackId: TrackId, startBeat: number, endBeat: number): Promise<RenderResult>;

  /**
   * Render an AUDIO track's pre-FX audio over a beat range, decode and measure it (peak,
   * RMS, crest, duration), and delete the rendered temp file. Reads only: no undo step,
   * nothing in the Set changes. Same bounds rules and errors as {@link LiveBridge.renderTrack}
   * (a MIDI, return or main track is `WRONG_TYPE`, raised before any render). The level is
   * measured before the track's devices and fader. Backs `live_analyze_track_loudness`.
   */
  analyzeTrackLoudness(
    trackId: TrackId,
    startBeat: number,
    endBeat: number,
  ): Promise<TrackLoudnessInfo>;

  // --- progress dialog around slow work ---

  /**
   * Run `work` inside Live's progress dialog (`Ui.withinProgressDialog`), so the user sees
   * that something is running instead of a Live that looks frozen. The dialog blocks the rest
   * of Live's UI while it is open and needs no input. `work` gets a {@link ProgressControl}
   * to change the text and percentage and to notice a cancel. One dialog at a time: a second
   * call waits for the first. If the dialog cannot be shown, `work` runs without one. The
   * dialog is not a write: it adds no undo step, and writes made inside `work` keep their own.
   * Must not be called inside {@link LiveBridge.transaction}.
   *
   * @throws BridgeError `SDK_REJECTED` if the dialog was closed before `work` started;
   *   otherwise whatever `work` throws.
   */
  withProgress<T>(title: string, work: (progress: ProgressControl) => Promise<T>): Promise<T>;

  // --- the user's last "Send to Loophole" selection ---

  /**
   * Store the selection the user just sent from a context menu, replacing the previous one.
   * Called by the extension's menu command, never by a tool. Touches only an in-memory store:
   * no Live call, so no undo step. Returns the stored record with its sequence number.
   */
  recordSelection(input: SelectionRecordInput): StoredSelection;

  /** The most recently sent selection, or null if none was sent this session. Pure read. */
  peekSelection(): StoredSelection | null;

  // --- transaction grouping ---

  /**
   * Group several mutations into ONE user-facing undo step, mirroring the SDK's
   * `withinTransaction`.
   *
   * The callback is **synchronous**: it must not be `async` and must not `await`.
   * To batch async mutations, return `Promise.all([...])` from the callback. On any
   * rejection, the whole transaction rolls back so one call stays one undo.
   *
   * @throws BridgeError `BAD_INPUT` if the callback does not return a Promise (the
   *   most common misuse, matching the SDK's sync-callback rule).
   */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}
