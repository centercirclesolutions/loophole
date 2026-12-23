/**
 * Plain, serializable Data Transfer Objects returned across the MCP wire.
 *
 * These are the shapes the tool layer and, eventually, the MCP client see. They are
 * pure JSON: numbers, strings, booleans, arrays, and nested DTOs. No Ableton SDK
 * type, no `Handle`, and no `bigint` ever leaks into this file. Object references
 * are carried as opaque session references, never as host handles or positional paths.
 *
 * The DTO field names mirror the SDK surface in API_REFERENCE.md so the mapping in
 * the `AbletonLiveBridge` adapter stays a near-mechanical translation.
 */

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

/** A track is one of these two concrete kinds in the SDK. */
export type TrackKind = 'audio' | 'midi';

/**
 * Which group of the Set a track reference points into: a regular track (`Song.tracks`),
 * a return track (`Song.returnTracks`) or the main track (`Song.mainTrack`). All three
 * share the one `track` reference kind. Tools that only make sense on regular tracks
 * (clip slots, arrangement clips, render, delete) reject the other roles with
 * `WRONG_TYPE`.
 */
export type TrackRole = 'track' | 'return' | 'main';

/**
 * The warp modes the SDK defines (its enum skips 5), or `'unknown'` for a value the port
 * does not recognise.
 */
export type WarpModeName =
  'beats' | 'tones' | 'texture' | 'repitch' | 'complex' | 'complex-pro' | 'unknown';

/** Where a clip lives: a Session-view clip slot or the Arrangement timeline. */
export type ClipLocation = 'session' | 'arrangement';

/**
 * What a {@link ClipInfo} entry from {@link import("./live-bridge.js").LiveBridge.listClips}
 * represents: a MIDI clip, an audio clip, or an empty Session clip slot (so the
 * model can see where it may create a clip). `'empty'` entries carry a
 * {@link ClipInfo.slotId} and have no notes.
 */
export type ClipEntryKind = 'midi' | 'audio' | 'empty';

/**
 * One MIDI note, mirroring the SDK's `NoteDescription`.
 *
 * Required fields are always present; optional fields follow `NoteDescription`
 * exactly and are omitted (not set to `undefined`) when the host does not report
 * them, matching `exactOptionalPropertyTypes`. `startTime` and `duration` are in
 * beats; `pitch` and the velocities are MIDI values in 0..127.
 */
export interface NoteDTO {
  /** MIDI pitch, 0..127. */
  readonly pitch: number;
  /** Start position in beats, relative to the clip. */
  readonly startTime: number;
  /** Length in beats. */
  readonly duration: number;
  /** Note-on velocity, 0..127. */
  readonly velocity?: number;
  readonly muted?: boolean;
  /** Playback probability, 0..1. */
  readonly probability?: number;
  /** Per-note velocity randomization range. */
  readonly velocityDeviation?: number;
  /** Note-off velocity, 0..127. */
  readonly releaseVelocity?: number;
  readonly selected?: boolean;
}

/**
 * One entry in {@link SongOverview.tracks}: the minimum a model needs to address a
 * track in a follow-up call. Mirrors the `live_get_song_overview` track list, which
 * pairs each human name with an opaque track reference and concrete kind.
 */
export interface TrackRef {
  readonly id: TrackId;
  readonly name: string;
  /** Concrete track kind, surfaced as `type` to match the tool output naming. */
  readonly type: TrackKind;
  readonly role: TrackRole;
}

/**
 * The Set's scale state, lifted out of {@link SongOverview} so Scale Lock and the
 * overview tool share one shape. Root note is a pitch class 0..11 (C..B), and the
 * intervals are semitone offsets from the root that define scale membership.
 */
export interface ScaleInfo {
  /** Root note of the Set scale, 0..11 (C..B). */
  readonly rootNote: number;
  readonly scaleName: string;
  /** Whether Live's Scale Mode is enabled. */
  readonly scaleMode: boolean;
  /** Semitone offsets that define the current scale. */
  readonly scaleIntervals: readonly number[];
}

/**
 * The Set's grid quantization state, surfaced in the overview snapshot and consumed
 * by Humanize to scale a nudge to "up to ± half a grid cell".
 *
 * `beatsPerCell` is the width of one grid cell in beats, DERIVED from the two raw
 * fields the {@link SongOverview} reports (`gridQuantization` + `gridIsTriplet`). It
 * is carried here so Humanize never has to parse the label string itself. The
 * mapping (one quarter note = 1 beat) is:
 *
 * | `quantization` | straight beats | × triplet (×2/3) |
 * |----------------|----------------|------------------|
 * | `'1/4'`        | `1`            | `0.6666…`        |
 * | `'1/8'`        | `0.5`          | `0.3333…`        |
 * | `'1/16'`       | `0.25`         | `0.1666…`        |
 * | `'1/32'`       | `0.125`        | `0.0833…`        |
 *
 * In general `beatsPerCell = (4 / denominator) * (isTriplet ? 2 / 3 : 1)`, where
 * `denominator` is the number under the `1/` in the label. When Live reports a grid
 * label this code does not recognise (e.g. `'None'`), the derivation falls back to a
 * sane default of one beat (a quarter-note cell); the command handler decides whether
 * to apply Humanize at all in that case.
 */
export interface GridInfo {
  /** Live's grid quantization label (e.g. the value of `song.gridQuantization`). */
  readonly quantization: string;
  readonly isTriplet: boolean;
  /**
   * Width of one grid cell in beats (one quarter note = 1 beat). Derived from
   * `quantization` + `isTriplet` per the mapping documented on this interface.
   */
  readonly beatsPerCell: number;
}

/**
 * High-level snapshot of the Live Set. A summary, not a full dump: it carries the
 * small scalar song properties, the object counts, and a flat list of tracks with
 * ids so the model can orient and drill down without a second read. Per-clip and
 * per-device detail is left to {@link ClipInfo} and {@link DeviceParamInfo} reads.
 */
export interface SongOverview {
  /** Tempo in BPM. */
  readonly tempo: number;
  /** Root note of the Set scale, 0..11 (C..B). */
  readonly rootNote: number;
  readonly scaleName: string;
  readonly scaleMode: boolean;
  /** Semitone offsets that define the current scale. */
  readonly scaleIntervals: readonly number[];
  /** Live's grid quantization label. */
  readonly gridQuantization: string;
  readonly gridIsTriplet: boolean;
  /** Number of non-return, non-main tracks. */
  readonly trackCount: number;
  readonly returnTrackCount: number;
  readonly sceneCount: number;
  readonly cuePointCount: number;
  /** The non-return, non-main tracks, each with its id, name, and kind. */
  readonly tracks: readonly TrackRef[];
  /** The return tracks, in order; send `i` of a track feeds `returnTracks[i]` (a Live convention). */
  readonly returnTracks: readonly TrackRef[];
  /** The main track. */
  readonly mainTrack: TrackRef;
}

/** Mixer summary for a track (volume / pan as current scalar values, 0..1-ish). */
export interface MixerInfo {
  /** Current volume parameter value. */
  readonly volume: number;
  /** Current panning parameter value. */
  readonly panning: number;
  /** Number of send parameters on this track. */
  readonly sendCount: number;
}

/** A track and its current session-scoped {@link TrackId}. */
export interface TrackInfo {
  readonly id: TrackId;
  readonly kind: TrackKind;
  readonly role: TrackRole;
  readonly name: string;
  readonly mute: boolean;
  readonly solo: boolean;
  readonly mutedViaSolo: boolean;
  readonly arm: boolean;
  /** Number of Session-view clip slots on this track. */
  readonly clipSlotCount: number;
  /** Number of clips on the Arrangement timeline for this track. */
  readonly arrangementClipCount: number;
  /** Number of devices in this track's chain. */
  readonly deviceCount: number;
  readonly mixer: MixerInfo;
}

/**
 * One track of the Set, any role, as `live_list_tracks` reports it: the state of its
 * controls, its group, and how many devices it holds. Result of
 * {@link import("./live-bridge.js").LiveBridge.listTrackDetails}. The mixer levels are not
 * here: they come from `listMixer`, which returns the tracks in the same order.
 *
 * `mute`, `solo` and `mutedViaSolo` are `null` where Live has no such control on the track
 * (the main track), and `arm` is `null` on a return or main track, which cannot be
 * record-armed. Nothing is guessed: a value is `null` because the adapter could not read it.
 */
export interface TrackDetail {
  readonly id: TrackId;
  readonly name: string;
  /**
   * Concrete SDK kind. A group track has no kind of its own in the SDK, so the port reports
   * it as `audio` (see {@link TrackDetail.isGroup}).
   */
  readonly kind: TrackKind;
  readonly role: TrackRole;
  /** True when at least one other track lists this track as its group. */
  readonly isGroup: boolean;
  readonly mute: boolean | null;
  readonly solo: boolean | null;
  readonly mutedViaSolo: boolean | null;
  readonly arm: boolean | null;
  /** The group track this track sits in, or null for a track outside any group. */
  readonly groupTrackId: TrackId | null;
  readonly groupTrackName: string | null;
  readonly deviceCount: number;
}

/**
 * What the host tells an extension about where it runs: the SDK's `Environment`. Each value
 * is `null` when the host reports none. The user id the host may also know is not part of
 * the port on purpose: it is undocumented and personal.
 */
export interface EnvironmentInfo {
  /**
   * Per-extension directory for temporary files, such as intermediate audio. The host may
   * clean it up between sessions.
   */
  readonly tempDirectory: string | null;
  /** Per-extension directory for persistent state, which survives across Live sessions. */
  readonly storageDirectory: string | null;
  /** Live's UI language as an uppercase ISO 639-1 code (`EN`, `DE`, `JA`). */
  readonly language: string | null;
}

/**
 * A track match from {@link import("./live-bridge.js").LiveBridge.findTrack}: the
 * minimal `{ name, id, type }` triple the model needs to disambiguate and then
 * address a track. `type` is the concrete track kind.
 */
export interface TrackMatch {
  readonly id: TrackId;
  readonly name: string;
  readonly type: TrackKind;
  readonly role: TrackRole;
}

/**
 * One entry from {@link import("./live-bridge.js").LiveBridge.listClips}: either a
 * clip (audio or MIDI) or an empty Session clip slot.
 *
 * - For a clip, `id` is an opaque clip reference,
 *   `kind` is `'midi'` or `'audio'`, and the geometry fields describe the clip.
 *   Session clips additionally carry their parent {@link ClipInfo.slotId}.
 * - For an empty Session slot, `kind` is `'empty'`, `id` and `slotId` are the slot
 *   id, `isMidi` is `false`, `name` is empty, and the geometry fields are zero. The
 *   model reads these to know where it can create a clip.
 */
interface ClipInfoBase {
  /** Whether the clip is a MIDI clip (so `getNotes` / `setNotes` apply). */
  readonly isMidi: boolean;
  /** Clip kind, or `'empty'` for an empty Session clip slot. */
  readonly kind: ClipEntryKind;
  readonly location: ClipLocation;
  /** The parent clip-slot id, present for Session clips and empty slots. */
  readonly slotId?: ClipSlotId;
  /** Session-scene position, present for Session clips and empty slots only. */
  readonly sceneIndex?: number;
  readonly name: string;
  /** Start position in beats. */
  readonly startTime: number;
  /** End position in beats. */
  readonly endTime: number;
  /** Length in beats. */
  readonly duration: number;
  readonly looping: boolean;
  readonly loopStart: number;
  readonly loopEnd: number;
  /**
   * Clip content end marker in beats (mirrors `Clip.endMarker`, a read-only SDK
   * getter). For a looping clip, `endMarker > loopEnd` means the written content
   * extends past the loop brace (the playback loops before the content ends); Set
   * Janitor's loop-overrun rule compares the two. For an empty Session slot this is
   * `0` (there is no content). Always present so the loop-overrun rule is not blind
   * through the port.
   */
  readonly endMarker: number;
  /**
   * Clip content start marker in beats (mirrors `Clip.startMarker`, a read-only SDK
   * getter), in the same units as `endMarker` and the loop bounds. For an empty Session
   * slot this is `0`.
   */
  readonly startMarker: number;
  /** Live's numeric color value. */
  readonly color: number;
  readonly muted: boolean;
  /** Whether the audio clip is warped (`AudioClip.warping`). Present only for audio clips. */
  readonly warping?: boolean;
  /** Warp mode of an audio clip (`AudioClip.warpMode`). Present only for audio clips. */
  readonly warpMode?: WarpModeName;
  /** Number of warp markers of an audio clip (`AudioClip.warpMarkers.length`). Audio only. */
  readonly warpMarkerCount?: number;
  /**
   * Absolute path to the source audio file, present ONLY for audio clips (mirrors
   * `AudioClip.filePath`). Omitted for MIDI clips and empty slots
   * (`exactOptionalPropertyTypes`: a missing key, never `filePath: undefined`).
   * Session-to-Song reads this to reference an audio clip by file when it
   * recreates the clip on the Arrangement timeline.
   */
  readonly filePath?: string;
}

/**
 * One warp marker of an audio clip, as the SDK reports it: `sampleTime` is the position in
 * the source audio and `beatTime` the position in the clip, in beats. The markers pin the
 * audio to the beat grid; evenly spaced pairs mean a constant tempo.
 */
export interface WarpMarkerInfo {
  readonly sampleTime: number;
  readonly beatTime: number;
}

/** An Arrangement clip has no Session-slot metadata. */
export type ArrangementClipInfo = ClipInfoBase & {
  readonly id: ClipId;
  readonly kind: 'midi' | 'audio';
  readonly location: 'arrangement';
};

/** A populated Session clip must carry the slot and scene needed to recreate it. */
export type SessionClipInfo = ClipInfoBase & {
  readonly id: ClipId;
  readonly kind: 'midi' | 'audio';
  readonly location: 'session';
  readonly slotId: ClipSlotId;
  readonly sceneIndex: number;
};

/** A concrete clip keeps its clip reference; an empty slot keeps its slot reference. */
export type PopulatedClipInfo = ArrangementClipInfo | SessionClipInfo;

export type EmptyClipSlotInfo = ClipInfoBase & {
  readonly id: ClipSlotId;
  readonly kind: 'empty';
  readonly location: 'session';
  readonly slotId: ClipSlotId;
  readonly sceneIndex: number;
};

export type ClipInfo = PopulatedClipInfo | EmptyClipSlotInfo;

/** Narrow a listed entry to an actual clip, never an addressable empty slot. */
export function isPlayableClip(entry: ClipInfo): entry is PopulatedClipInfo {
  return entry.kind !== 'empty';
}

/**
 * One take lane of a regular track, with the clips on it. A lane clip is an Arrangement
 * clip (`location: 'arrangement'`) and carries a normal clip reference, so the clip tools
 * work on it. Whether Live also lists a lane clip in the track's own `arrangementClips`
 * is not verified; `live_list_clips` is not relied on to show them.
 */
export interface TakeLaneInfo {
  readonly id: TakeLaneId;
  /** The track the lane belongs to. */
  readonly trackId: TrackId;
  readonly trackName: string;
  readonly trackKind: TrackKind;
  /** Position in the track's `takeLanes`, from 0. */
  readonly index: number;
  readonly name: string;
  readonly clips: readonly ArrangementClipInfo[];
}

/** A Session-view clip slot and whether it currently holds a clip. */
export interface ClipSlotInfo {
  readonly id: ClipSlotId;
  /** The clip in this slot, or `null` if the slot is empty. */
  readonly clip: ClipInfo | null;
}

/** A device parameter snapshot (value is the current value, not a Promise). */
export interface DeviceParamInfo {
  readonly id: ParamId;
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly isQuantized: boolean;
  readonly defaultValue: number;
  /** Current value (the adapter awaits `getValue()` before building this DTO). */
  readonly value: number;
  /**
   * Display labels of a quantized parameter, in index order (`DeviceParameter.valueItems`).
   * Absent for continuous parameters and for parameters with no labels.
   */
  readonly valueItems?: readonly string[];
}

/** What kind of device a {@link DeviceSummary} describes. */
export type DeviceType = 'device' | 'rack' | 'drum-rack' | 'simpler';

/** A device parameter plus the device that owns it (as returned by `listDeviceParams`). */
export interface TrackDeviceParamInfo extends DeviceParamInfo {
  readonly deviceId: DeviceId;
  readonly deviceName: string;
  readonly deviceType: DeviceType;
}

/** A device on a track and its parameters, addressed by a {@link DeviceId}. */
export interface DeviceInfo {
  readonly id: DeviceId;
  readonly name: string;
  readonly type: DeviceType;
  readonly parameters: readonly DeviceParamInfo[];
  /** Simpler only: the loaded sample's file path, or null when no sample is loaded. */
  readonly samplePath?: string | null;
}

/**
 * A device, without its parameters: a top-level device on a track or a device inside a
 * rack chain. A rack type carries `chainCount`; its `chains` are listed only when the
 * caller asked for them and the nesting depth allows (see `MAX_CHAIN_DEPTH`).
 */
export interface DeviceSummary {
  readonly id: DeviceId;
  readonly name: string;
  readonly type: DeviceType;
  readonly parameterCount: number;
  /** Rack and drum-rack types only: how many chains the rack has. */
  readonly chainCount?: number;
  /** Rack types only, and only when chains were requested and the depth cap allows. */
  readonly chains?: readonly ChainSummary[];
  /** True when chains were requested but this rack sits at the depth cap, so they are not listed. */
  readonly chainsTruncated?: boolean;
  /** Simpler only: the loaded sample's file path, or null when no sample is loaded. */
  readonly samplePath?: string | null;
}

/**
 * One chain of a rack. `index` is its position in the rack. `receivingNote` is the MIDI
 * note that triggers the chain and exists on Drum Rack chains only. The SDK has no chain
 * name.
 */
export interface ChainSummary {
  readonly id: ChainId;
  readonly index: number;
  readonly receivingNote?: number;
  readonly devices: readonly DeviceSummary[];
}

/** Options for {@link import("./live-bridge.js").LiveBridge.listDevices}. */
export interface ListDevicesOptions {
  /** List rack chains (and the devices in them) down to `MAX_CHAIN_DEPTH` levels. */
  readonly includeChains?: boolean;
  /**
   * First chain to list in each TOP-LEVEL rack (a rack directly on the track). Nested racks
   * always start at chain 0, so a nested rack's chains stay listable by paging the top-level
   * rack to the pad that holds it. Only with includeChains. Default 0.
   */
  readonly chainOffset?: number;
  /**
   * Most chains to list per rack (top-level: from `chainOffset`; nested: from 0). A rack
   * still reports its full `chainCount`. References are issued only for what is listed.
   * Default: every chain.
   */
  readonly chainLimit?: number;
}

/** One send of a chain mixer. Unlike a track send it names no return track. */
export interface ChainSendInfo extends DeviceParamInfo {
  readonly sendIndex: number;
}

/**
 * A track of any role (regular, return or main) as a target for a write. Result of
 * {@link import("./live-bridge.js").LiveBridge.getTrackTarget}. Unlike `listTracks` it
 * covers return and main tracks and fails on a stale reference.
 */
export interface TrackTarget {
  readonly id: TrackId;
  readonly name: string;
  readonly kind: TrackKind;
  readonly role: TrackRole;
  /** Number of devices on the track; the largest valid insert index. */
  readonly deviceCount: number;
}

/**
 * A device anywhere in a rack tree, with where it sits. Result of
 * {@link import("./live-bridge.js").LiveBridge.getDeviceTarget}.
 */
export interface DeviceTarget {
  readonly id: DeviceId;
  readonly name: string;
  readonly type: DeviceType;
  /** The track whose device chain holds the device, directly or inside a rack. */
  readonly trackId: TrackId;
  readonly trackName: string;
  readonly trackRole: TrackRole;
  /** The rack chain the device sits in, or null for a device directly on the track. */
  readonly chainId: ChainId | null;
  /** Simpler only: the loaded sample's file path, or null when no sample is loaded. */
  readonly samplePath?: string | null;
}

/** The rack a chain belongs to. Result of {@link import("./live-bridge.js").LiveBridge.getChainTarget}. */
export interface ChainTarget {
  readonly chainId: ChainId;
  /** The rack's type: `drum-rack` for a Drum Rack, `rack` for any other rack. */
  readonly rackType: DeviceType;
  /** True for a Drum Rack chain (a pad). */
  readonly isDrumChain: boolean;
  /** Kind and role of the track that holds the rack, however deeply it is nested. */
  readonly trackKind: TrackKind;
  readonly trackRole: TrackRole;
  /** Number of devices in the chain; the largest valid insert index. */
  readonly deviceCount: number;
}

/** Where a Session audio clip would go. Result of {@link import("./live-bridge.js").LiveBridge.getSlotTarget}. */
export interface SlotTarget {
  readonly slotId: ClipSlotId;
  readonly trackId: TrackId;
  readonly trackKind: TrackKind;
  /** True when the slot already holds a clip. */
  readonly occupied: boolean;
}

/**
 * The mixer of one rack chain: volume, panning and sends, each an addressable
 * {@link DeviceParamInfo}. Result of
 * {@link import("./live-bridge.js").LiveBridge.getChainMixer}.
 */
export interface ChainMixerInfo {
  readonly chainId: ChainId;
  /** Position of the chain in its rack. */
  readonly index: number;
  /** Drum Rack chains only. */
  readonly receivingNote?: number;
  readonly volume: DeviceParamInfo;
  readonly panning: DeviceParamInfo;
  readonly sends: readonly ChainSendInfo[];
}

/** A Session/Arrangement scene summary. */
export interface SceneInfo {
  readonly id: SceneId;
  readonly name: string;
  /** The scene's own tempo in BPM, or null when it has none (Live reports -1; proven in Live 12.4.25). */
  readonly tempo: number | null;
  /** The scene's own time signature numerator, or null when it has none (Live reports -1n). */
  readonly signatureNumerator: number | null;
  /** The scene's own time signature denominator, or null when it has none (Live reports -1n). */
  readonly signatureDenominator: number | null;
}

/** An Arrangement cue point (marker). */
export interface CuePointInfo {
  readonly id: CuePointId;
  /** Position in beats. */
  readonly time: number;
  readonly name: string;
}

/**
 * Properties that {@link import("./live-bridge.js").LiveBridge.setTrackProps} can
 * write. Mirrors the SDK's writable track fields (`name`, `mute`, `solo`, `arm`).
 * Every field is optional: only the keys present are applied. Omitted keys are not
 * set to `undefined` (per `exactOptionalPropertyTypes`).
 */
export interface TrackPropsPatch {
  readonly name?: string;
  readonly mute?: boolean;
  readonly solo?: boolean;
  readonly arm?: boolean;
}

/**
 * Properties that {@link import("./live-bridge.js").LiveBridge.setClipProps} can write.
 * Loop bounds, markers and position are read-only in the SDK. Every field is optional:
 * only the keys present are applied. Enabling `looping` on an unwarped audio clip also
 * enables warping (an SDK rule).
 */
export interface ClipPropsPatch {
  readonly name?: string;
  /** Live's numeric clip color, an integer 0..0xFFFFFF. */
  readonly color?: number;
  readonly muted?: boolean;
  readonly looping?: boolean;
}

/**
 * A structured track filter (name substring + kind). Not used by the current port
 * ({@link import("./live-bridge.js").LiveBridge.findTrack} takes a plain string); kept
 * as a forward-declared shape for future richer multi-criteria queries.
 */
export interface TrackQuery {
  /** Case-insensitive substring match against the track name. */
  readonly name?: string;
  /** Restrict to a track kind. */
  readonly kind?: TrackKind;
}

/**
 * Arguments for creating a MIDI clip on the Arrangement timeline (positional
 * `start` + `duration`, per `MidiTrack.createMidiClip`). Not used by the current
 * port ({@link import("./live-bridge.js").LiveBridge.createMidiClip} targets a Session
 * slot); kept as a forward-declared shape for future arrangement-clip creation.
 */
export interface CreateMidiClipArgs {
  /** Target track. */
  readonly trackId: TrackId;
  /** Start position in beats. */
  readonly startTime: number;
  /** Length in beats (must be > 0). */
  readonly duration: number;
}

/**
 * Result of {@link import("./live-bridge.js").LiveBridge.setNotes}: the clip id, its
 * name, and the number of notes now in the clip after the wholesale replacement.
 */
export interface SetNotesResult {
  readonly id: ClipId;
  readonly name: string;
  readonly count: number;
}

/**
 * Result of {@link import("./live-bridge.js").LiveBridge.renderTrack}: the path to
 * the rendered WAV (in the extension temp directory) and the rendered track's name.
 */
export interface RenderResult {
  readonly path: string;
  readonly track: string;
}

/**
 * Result of {@link import("./live-bridge.js").LiveBridge.analyzeTrackLoudness}: the level of a
 * track's PRE-FX render (before devices and the fader). Levels are dBFS; silence reports the
 * -120 dBFS floor with a 0 dB crest and `silent: true`.
 */
export interface TrackLoudnessInfo {
  readonly track: string;
  readonly peakDb: number;
  readonly rmsDb: number;
  /** Crest factor in dB (`peakDb - rmsDb`). */
  readonly crestDb: number;
  /** True when every sample is zero (or there are none). */
  readonly silent: boolean;
  readonly channelCount: number;
  readonly sampleRate: number;
  /** Samples in the longest channel. */
  readonly samplesPerChannel: number;
  readonly durationSeconds: number;
  /** False when the host refused to delete the rendered temp file. */
  readonly tempFileDeleted: boolean;
}

/**
 * Arguments for creating an audio clip on the Arrangement timeline by file
 * reference, mirroring `AudioTrack.createAudioClip({ filePath, startTime, duration })`.
 * `startTime` is the arrangement position in beats and `duration` is the clip length
 * in beats. Used by
 * {@link import("./live-bridge.js").LiveBridge.createArrangementAudioClip} so
 * Session-to-Song can reference an audio clip by its source file.
 */
export interface CreateAudioClipArgs {
  /** Absolute path to the source audio file (mirrors `AudioClip.filePath`). */
  readonly filePath: string;
  /** Arrangement position in beats. */
  readonly startTime: number;
  /** Clip length in beats (must be > 0). Omitted: the sample's natural length at the current tempo. */
  readonly duration?: number;
  /** Whether warping is on. Omitted: Live's saved settings for the file or its Auto-Warp preference. */
  readonly isWarped?: boolean;
  /** Initial loop settings. Requires `isWarped` to be defined. */
  readonly loopSettings?: ClipLoopSettingsDTO;
}

/** Initial loop settings of a new audio clip (mirrors the SDK's `ClipLoopSettings`), in beats. */
export interface ClipLoopSettingsDTO {
  readonly looping: boolean;
  readonly startMarker: number;
  readonly endMarker: number;
  readonly loopStart: number;
  readonly loopEnd: number;
}

/** Arguments for creating an audio clip in a Session clip slot (`ClipSlot.createAudioClip`). */
export interface CreateSessionAudioClipArgs {
  /** Absolute path to the source audio file. */
  readonly filePath: string;
  readonly isWarped?: boolean;
  /** Requires `isWarped` to be defined. */
  readonly loopSettings?: ClipLoopSettingsDTO;
}

/** A warp mode a caller may set (`'unknown'` is read-only). */
export type SettableWarpMode = Exclude<WarpModeName, 'unknown'>;

/** Patch for {@link import("./live-bridge.js").LiveBridge.setAudioWarp}; at least one key. */
export interface AudioWarpPatch {
  readonly warping?: boolean;
  readonly warpMode?: SettableWarpMode;
}

/** Result of {@link import("./live-bridge.js").LiveBridge.importIntoProject}. */
export interface ImportResult {
  /** The path that was passed in. */
  readonly sourcePath: string;
  /** The copy Live manages inside the project folder; use this path from now on. */
  readonly importedPath: string;
}

/**
 * One send of a track's mixer: the send level as an addressable parameter, plus the
 * return track it feeds. That `sends[i]` feeds `returnTracks[i]` is Live's convention
 * and is INFERRED, not stated by the SDK (a Live check confirms it); `returnTrackId` is
 * `null` when there is no return at that index.
 */
export interface MixerSendInfo extends DeviceParamInfo {
  readonly sendIndex: number;
  readonly returnTrackId: TrackId | null;
  readonly returnTrackName: string | null;
}

/**
 * The mixer of any track (regular, return or main): volume, panning and sends, each an
 * addressable {@link DeviceParamInfo}. Result of
 * {@link import("./live-bridge.js").LiveBridge.getTrackMixer}. Gain Stage Doctor reads
 * `volume` and commits a trim through `setParam` with `volume.id`. A main track has no
 * sends.
 */
export interface TrackMixerInfo {
  readonly trackId: TrackId;
  readonly name: string;
  readonly role: TrackRole;
  readonly volume: DeviceParamInfo;
  readonly panning: DeviceParamInfo;
  readonly sends: readonly MixerSendInfo[];
}

/**
 * Values to write with {@link import("./live-bridge.js").LiveBridge.setMixer}, each in
 * its parameter's own units and checked against that parameter's `min..max`. Only the
 * keys present are written.
 */
export interface MixerPatch {
  readonly volume?: number;
  readonly panning?: number;
  readonly sends?: readonly { readonly index: number; readonly value: number }[];
}

// ===========================================================================
// Transform input/output types.
//
// The shapes the five pure transforms consume and produce are defined here so the
// transformation boundary stays plain-data-only and independent from host handles.
// All are plain and handle-free; object references are opaque session references.
// ===========================================================================

// --- Scale Lock ---

/**
 * The direction `snapToScale` moves an off-scale note: to the next in-scale pitch
 * `'up'`, the previous one `'down'`, or whichever is closer `'nearest'` (the UI
 * default).
 */
export type SnapMode = 'up' | 'down' | 'nearest';

/**
 * The minimal scale `snapToScale` needs: a root pitch class and the in-scale
 * semitone offsets from it. This is the handle-free transform input the handler
 * builds from the Set's scale state ({@link ScaleInfo} / {@link SongOverview}):
 * `{ root: overview.rootNote, intervals: overview.scaleIntervals }`. Kept separate
 * from {@link ScaleInfo} (which also carries the display name and Scale-Mode flag)
 * so the pure function takes only what it uses:
 * `snapToScale(notes, { root, intervals }, mode)`.
 */
export interface Scale {
  /** Root note as a pitch class 0..11 (C..B). */
  readonly root: number;
  /** In-scale semitone offsets from the root (e.g. major = `[0,2,4,5,7,9,11]`). */
  readonly intervals: readonly number[];
}

// --- Humanize / Groove Sculptor ---

/**
 * Options for `humanize`, mapped one-to-one from the Humanize modal. `strength` and
 * `swing` are 0..1 fractions (the UI shows 0-100%); `strength` 0 is an identity
 * transform. The three `do*`
 * flags gate which `NoteDescription` fields are nudged; `living`, when set, also
 * writes `probability` / `velocityDeviation` for a less mechanical feel.
 */
export interface HumanizeOpts {
  /** Overall amount, 0..1 (UI 0-100%). At 0, `humanize` returns its input unchanged. */
  readonly strength: number;
  /** Optional swing amount, 0..1 (UI 0-100%); delays off-beat positions. */
  readonly swing?: number;
  /** Nudge note `startTime` (scaled to the grid cell). */
  readonly doTiming: boolean;
  /** Vary note `velocity` (result clamped to 1..127). */
  readonly doVelocity: boolean;
  /** Jitter note `duration`. */
  readonly doDuration: boolean;
  /** Also write `probability` / `velocityDeviation` for a "living" pattern. */
  readonly living?: boolean;
}

// --- Gain Stage Doctor ---

/**
 * Result of `analyzeLoudness(channels)`: the measured levels of a rendered audio
 * region. `peakDb` is `max|sample|` in dBFS, `rmsDb` is
 * the RMS level in dBFS, and `crest` is the crest factor (`peakDb - rmsDb`, in dB).
 * Silence maps `peakDb`/`rmsDb` to a guarded floor rather than `-Infinity`.
 */
export interface LoudnessResult {
  /** True-peak level in dBFS (`max|sample|` → dB). */
  readonly peakDb: number;
  /** RMS level in dBFS. */
  readonly rmsDb: number;
  /** Crest factor in dB (`peakDb - rmsDb`). */
  readonly crest: number;
  /** True only when the rendered channel set contains no non-zero finite sample. */
  readonly isSilent: boolean;
}

/**
 * The slice of a mixer-volume {@link DeviceParamInfo} that `dbToParamValue` maps a
 * dB delta onto: the parameter's internal `min`, `max`,
 * and `defaultValue` (its unity point). A structural subset of
 * {@link DeviceParamInfo}, so a handler can pass the volume param straight in.
 */
export interface MixerParam {
  /** Internal minimum (raw units, not display). */
  readonly min: number;
  /** Internal maximum (raw units, not display). */
  readonly max: number;
  /** Internal value at unity gain (the parameter's default). */
  readonly defaultValue: number;
}

// --- Session-to-Song Builder ---

/**
 * A musical time signature. The Set has no Set-level time signature in the SDK; it
 * lives on the {@link SceneDTO}, so `planArrangement` takes one explicitly and
 * defaults callers to 4/4 when no scene-specific value is available.
 */
export interface TimeSig {
  /** Beats per bar (the numerator). */
  readonly num: number;
  /** Beat unit (the denominator: 4 = quarter, 8 = eighth). */
  readonly den: number;
}

/**
 * One Session clip as `planArrangement` sees it: handle-free, the source for a
 * recreated Arrangement clip. MIDI clips carry their `notes`; audio clips carry a
 * `filePath`. `clipRef` is the opaque reference of the source clip, echoed onto the
 * resulting {@link Placement.sourceClipRef} so the handler knows which clip to copy.
 */
export interface SessionClipDTO {
  /** Opaque reference of the source Session clip. */
  readonly clipRef: ClipId;
  /** Index of the owning track within {@link SessionDTO.tracks}. */
  readonly trackIndex: number;
  /** Index of the owning scene within {@link SessionDTO.scenes}. */
  readonly sceneIndex: number;
  readonly isMidi: boolean;
  readonly name: string;
  /** Live's numeric color value. */
  readonly color: number;
  /** Clip length in beats (the source loop length). */
  readonly durationBeats: number;
  /** Whether the source Session clip loops during playback. */
  readonly looping: boolean;
  /** Start of the active source loop window in clip-local beats. */
  readonly loopStart: number;
  /** End of the active source loop window in clip-local beats. */
  readonly loopEnd: number;
  /** MIDI notes, present for MIDI clips only (omitted for audio). */
  readonly notes?: readonly NoteDTO[];
  /** Source audio file path, present for audio clips only (omitted for MIDI). */
  readonly filePath?: string;
}

/** One Session scene as `planArrangement` sees it (handle-free). */
export interface SceneDTO {
  /** Index of this scene within {@link SessionDTO.scenes}. */
  readonly index: number;
  readonly name: string;
  /**
   * The scene's time signature, when it overrides the Set; omitted when the scene
   * does not report one (the caller then falls back to the `planArrangement`
   * `timeSig` argument). Mirrors `Scene.signatureNumerator/Denominator`.
   */
  readonly timeSig?: TimeSig;
}

/**
 * The whole Session as plain data, the input to `planArrangement`. Tracks are
 * named/typed so a {@link Placement} can name
 * the lane; clips are flat and each tags its owning track + scene so the planner can
 * find "every track that has a clip in the mapped scene".
 */
export interface SessionDTO {
  readonly tracks: readonly TrackRef[];
  readonly scenes: readonly SceneDTO[];
  readonly clips: readonly SessionClipDTO[];
}

/**
 * One row of the user's section map: a named song section, the Session scene it is
 * built from, and its length in bars (for example, "Intro 8, Verse 16"). An optional
 * color tints every clip placed for the section.
 */
export interface Section {
  readonly name: string;
  /**
   * Opaque reference to the scene selected when the Session-to-Song dialog opened.
   * The handler resolves it against a fresh scene list immediately before writing so
   * a reordered scene keeps its identity and a deleted one fails closed.
   */
  readonly sceneRef: SceneId;
  /** Section length in bars. */
  readonly bars: number;
  /** Optional color applied to the section's clips and used for its swatch. */
  readonly color?: number;
}

/**
 * A {@link Section} after the Session-to-Song handler has resolved its opaque scene
 * reference against the current scene list. This is internal planning data: callers
 * provide only {@link Section}, never a caller-controlled reference/index pair.
 */
export interface ResolvedSection {
  readonly name: string;
  /** Current index of {@link Section.sceneRef} in the freshly listed scene array. */
  readonly sceneIndex: number;
  /** Section length in bars. */
  readonly bars: number;
  /** Optional color applied to the section's clips and used for its swatch. */
  readonly color?: number;
}

/**
 * One clip `planArrangement` decides to write onto the Arrangement timeline. The
 * handler turns each into a create-then-populate on
 * the target track: `createArrangementMidiClip` / `createArrangementAudioClip` at
 * `startBeat` for `durationBeats`, then name + color from this DTO, copying the
 * source clip identified by `sourceClipRef`.
 */
export interface Placement {
  /** Target track index within the Set's track list. */
  readonly trackIndex: number;
  /** Arrangement start position in beats. */
  readonly startBeat: number;
  /** Clip length in beats. */
  readonly durationBeats: number;
  /** Clip-local source beat that becomes beat zero in this physical Arrangement clip. */
  readonly sourceStartBeat: number;
  /** Opaque reference of the source Session clip to copy (notes for MIDI, file for audio). */
  readonly sourceClipRef: ClipId;
  /** Name to set on the placed clip. */
  readonly name: string;
  /** Optional color to set on the placed clip. */
  readonly color?: number;
}

/**
 * Output of `planArrangement`: the clips to place and the section-boundary cue points
 * to create. Both are plain data the handler then writes through the bridge.
 */
export interface PlanResult {
  readonly placements: readonly Placement[];
  readonly cuePoints: readonly { readonly beat: number; readonly name: string }[];
}

// --- Set Janitor ---

/**
 * One track as `detectIssues` sees it (handle-free). Carries just what the rules
 * need: an opaque reference (so a {@link Fix} can target it), the name
 * (placeholder-name rule), whether it has any device (empty-track rule also checks
 * clips), and its clips.
 */
export interface SetTrackDTO {
  readonly id: TrackId;
  readonly kind: TrackKind;
  readonly name: string;
  /** Number of devices in the track's chain (0 with no clips = empty track). */
  readonly deviceCount: number;
  /** True when other tracks sit inside this one. Deleting a group deletes them too. */
  readonly isGroup?: boolean;
  /** True when a take lane of this track holds a clip. */
  readonly hasTakeLaneClips?: boolean;
  readonly clips: readonly SetClipDTO[];
}

/**
 * One clip as `detectIssues` sees it (handle-free): name (placeholder rule), color
 * (off-palette rule), and the loop geometry the loop-
 * overrun rule compares (`endMarker > loopEnd`).
 */
export interface SetClipDTO {
  readonly id: ClipId;
  readonly name: string;
  /** Live's numeric color value (checked against the palette). */
  readonly color: number;
  readonly looping: boolean;
  readonly loopStart: number;
  readonly loopEnd: number;
  /** Clip content end marker; `endMarker > loopEnd` flags a loop overrun. */
  readonly endMarker: number;
  /** Parent clip-slot id, present for Session clips (so a delete can target the slot). */
  readonly slotId?: ClipSlotId;
}

/**
 * The whole Set as plain data, the input to `detectIssues`: a flat track list, each
 * track carrying its clips.
 */
export interface SetDTO {
  readonly tracks: readonly SetTrackDTO[];
}

/** The kinds of Set hygiene problem {@link Issue} flags. */
export type IssueKind = 'emptyTrack' | 'placeholderName' | 'offPaletteColor' | 'loopOverrun';

/**
 * A deterministic identifier for one detected {@link Issue}, used to mark which
 * issues the user chose to fix when calling `planFixes(issues, chosen)`.
 */
export type IssueId = string;

/**
 * One problem `detectIssues` found. `target` is the handle-free reference of the
 * offending track or clip.
 * `detail` is a short human description for the checklist UI.
 */
export interface Issue {
  readonly id: IssueId;
  readonly kind: IssueKind;
  /** Opaque reference of the offending object. */
  readonly target: TrackId | ClipId;
  /** Concrete target type, carried explicitly so callers never parse a reference. */
  readonly targetKind: 'track' | 'clip';
  /** Deterministic proposed name when this issue is a placeholder-name issue. */
  readonly suggestedName?: string;
  /** Short human-readable description of the issue. */
  readonly detail: string;
}

/** The kinds of repair {@link Fix} describes. */
export type FixKind = 'rename' | 'recolor' | 'deleteTrack' | 'deleteClip';

/**
 * One repair `planFixes` emits for a chosen {@link Issue}. `target` is the opaque
 * reference of the track or clip to change. `value` carries the new
 * name (`rename`) or color (`recolor`) and is absent for the destructive `deleteTrack`
 * / `deleteClip` kinds. The handler does the sync edits (`rename`/`recolor`) inline
 * and batches the async deletes, all in one transaction.
 */
export interface Fix {
  readonly kind: FixKind;
  readonly target: TrackId | ClipId;
  readonly targetKind: 'track' | 'clip';
  readonly name?: string;
  readonly color?: number;
}
