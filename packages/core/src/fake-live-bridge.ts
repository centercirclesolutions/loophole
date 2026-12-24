/**
 * In-memory {@link LiveBridge} that reproduces the documented SDK contract without
 * Ableton Live. It is the seam that lets the whole tool layer (and the playground)
 * run on CI with no Live install.
 *
 * Faithful to API_REFERENCE.md:
 *  - most getters are synchronous and return cloned snapshots; `listDeviceParams` and
 *    `getTrackMixer` are async reads (the real value comes from the one async getter,
 *    `DeviceParameter.getValue()`) yet still bypass the transaction counter / undo,
 *  - mutators are async (return resolved Promises),
 *  - MIDI notes use read-map-assign: a read clones, a write replaces wholesale,
 *  - pitch and velocity are clamped to 0..127 on write (Live rejects out-of-range),
 *  - referencing a deleted or unknown id throws `STALE_REFERENCE` (or `WRONG_TYPE`
 *    when the id resolves to the wrong object kind),
 *  - `insertDevice` rejects an unknown built-in device name (`SDK_REJECTED`),
 *  - `renderTrack` renders an audio track only and returns a deterministic temp path,
 *  - `transaction` groups mutations into one undo step: the callback must be
 *    synchronous (it may return `Promise.all([...])`), and any rejection rolls the
 *    whole group back so one call stays one undo.
 *
 * Beyond fidelity, the fake records how many undoable steps it has committed so the
 * integration suite can assert the headline correctness claim: one tool call = one
 * transaction = one undo. See {@link FakeLiveBridge.transactionCount}.
 *
 * The internal model is a plain mutable object graph. The fake never exposes those
 * objects; every read returns a fresh DTO so callers cannot mutate state behind the
 * fake's back (matching the SDK, where you must assign an array back to change it).
 */

import type {
  ArrangementClipInfo,
  AudioWarpPatch,
  ChainMixerInfo,
  ChainSendInfo,
  ChainSummary,
  ClipInfo,
  ClipLocation,
  ClipLoopSettingsDTO,
  ClipPropsPatch,
  CreateAudioClipArgs,
  CreateSessionAudioClipArgs,
  CuePointInfo,
  DeviceInfo,
  DeviceParamInfo,
  DeviceSummary,
  DeviceType,
  ImportResult,
  ListDevicesOptions,
  MixerInfo,
  MixerPatch,
  MixerSendInfo,
  NoteDTO,
  PopulatedClipInfo,
  RenderResult,
  TrackLoudnessInfo,
  SceneInfo,
  SetNotesResult,
  SessionClipInfo,
  SongOverview,
  TrackDeviceParamInfo,
  DeviceTarget,
  EnvironmentInfo,
  TakeLaneInfo,
  TrackDetail,
  WarpMarkerInfo,
  TrackInfo,
  TrackKind,
  TrackMatch,
  TrackTarget,
  SlotTarget,
  ChainTarget,
  TrackMixerInfo,
  TrackPropsPatch,
  TrackRef,
  TrackRole,
  WarpModeName,
} from './dtos.js';
import { badInput, sdkRejected, staleReference, unsupported, wrongType } from './errors.js';
import { assertValidClipProps } from './handlers/clip-props.js';
import { measureRenderedTrack, type DecodedAudio } from './handlers/track-loudness.js';
import { ProgressRunner, type ProgressControl } from './progress.js';
import {
  SelectionStore,
  type SelectionRecordInput,
  type StoredSelection,
} from './selection-store.js';
import { mixerRangesOf, validateMixerPatch } from './handlers/mixer.js';
import { assertValidReceivingNote } from './transforms/chains.js';
import {
  assertAudioFilePath,
  assertValidAudioClipArgs,
  assertValidAudioWarpPatch,
  pathBasename,
} from './transforms/audio.js';
import { assertValidSceneIndex } from './handlers/structure.js';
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
import type { LiveBridge } from './live-bridge.js';
import {
  SessionReferenceRegistry,
  type SessionReference,
  type SessionReferenceKind,
} from './references.js';
import { sceneInfoFromSdk } from './sdk-numbers.js';
import { chainWindowRange, mayExpandChains } from './transforms/chains.js';
import { mapSendsToReturns, sortCuePointsByTime } from './transforms/live-order.js';
import { assertValidNote, clampPitch, clampVelocity } from './transforms/notes.js';

// --- internal mutable model (never leaks out of this file) ---

interface NoteModel {
  pitch: number;
  startTime: number;
  duration: number;
  velocity?: number;
  muted?: boolean;
  probability?: number;
  velocityDeviation?: number;
  releaseVelocity?: number;
  selected?: boolean;
}

interface IdentityModel {
  /** Private monotonic identity, preserved through fake transaction snapshots. */
  identity?: number;
}

interface ClipModel extends IdentityModel {
  isMidi: boolean;
  name: string;
  startTime: number;
  duration: number;
  looping: boolean;
  loopStart: number;
  loopEnd: number;
  /**
   * Clip content end marker (beats). Defaults to the clip length; the Set Janitor
   * loop-overrun rule compares it against `loopEnd`. The SDK exposes `endMarker` as a
   * read-only getter, so the fake only reads it.
   */
  endMarker: number;
  /** Clip content start marker (beats); a missing value reads as 0. */
  startMarker?: number;
  color: number;
  muted: boolean;
  /** Present only for MIDI clips. */
  notes: NoteModel[];
  /** Absolute source file path; present only for audio clips. */
  filePath?: string;
  /** Audio clips only; a missing value reads as unwarped, `beats`, no markers. */
  warping?: boolean;
  warpMode?: WarpModeName;
  /** Audio clips only; a missing value reads as no markers. */
  warpMarkers?: WarpMarkerInfo[];
}

interface ClipSlotModel extends IdentityModel {
  clip: ClipModel | null;
}

interface ParamModel extends IdentityModel {
  name: string;
  min: number;
  max: number;
  isQuantized: boolean;
  defaultValue: number;
  value: number;
  /** Labels of a quantized parameter; index = value (mirrors `valueItems`). */
  valueItems?: string[];
}

interface DeviceModel extends IdentityModel {
  name: string;
  type?: DeviceType;
  parameters: ParamModel[];
  /** Present on a rack: its chains, in order. */
  chains?: ChainModel[];
  /** Simpler only: the loaded sample path, or null for none. */
  samplePath?: string | null;
}

/** One rack chain: a device list and a mixer, plus the receiving note on a Drum Rack. */
interface ChainModel extends IdentityModel {
  devices: DeviceModel[];
  mixer: MixerModel;
  receivingNote?: number;
}

/**
 * Describes a rack for {@link FakeLiveBridge.withRack}: a test builds an arbitrarily nested
 * rack from this instead of reaching into the model.
 */
export interface FakeRackSpec {
  /** Device name; defaults to `Drum Rack` when `drum` is set, else `Instrument Rack`. */
  readonly name?: string;
  readonly drum?: boolean;
  readonly chains: readonly FakeChainSpec[];
}

export interface FakeChainSpec {
  /** Drum chains only. */
  readonly receivingNote?: number;
  /** Built-in device names (as `insertDevice` accepts) or nested racks. */
  readonly devices: readonly (string | FakeRackSpec)[];
  /** Number of sends on the chain mixer; defaults to 2. */
  readonly sendCount?: number;
}

/**
 * A track's mixer. Volume, panning and every send are full {@link ParamModel}s (mirroring
 * the `DeviceParameter`s of `TrackMixer`), so each can be resolved by reference and written
 * through {@link FakeLiveBridge.setParam} or {@link FakeLiveBridge.setMixer}: a write
 * through the parameter's opaque reference persists because it mutates this stored
 * object, not a throwaway. `sends[i]` feeds `returnTracks[i]` (a Live convention; the SDK
 * does not state it).
 */
interface MixerModel {
  volume: ParamModel;
  panning: ParamModel;
  sends: ParamModel[];
}

/** A take lane: a named list of Arrangement clips. */
interface TakeLaneModel extends IdentityModel {
  name: string;
  clips: ClipModel[];
}

interface TrackModel extends IdentityModel {
  kind: TrackKind;
  name: string;
  mute: boolean;
  solo: boolean;
  arm: boolean;
  clipSlots: ClipSlotModel[];
  arrangementClips: ClipModel[];
  devices: DeviceModel[];
  mixer: MixerModel;
  /**
   * Take lanes, in order; absent means none. Their clips are NOT in `arrangementClips`:
   * whether Live lists a lane clip in both places is not verified, and keeping them apart is
   * the case that needs the extra lookups.
   */
  takeLanes?: TakeLaneModel[];
  /** Identity of the group track this track sits in (a track of `tracks`); absent outside a group. */
  groupTrackIdentity?: number;
}

interface SceneModel extends IdentityModel {
  name: string;
  /** Scene tempo, or null when the scene does not override the Set tempo. */
  tempo: number | null;
  signatureNumerator: number;
  signatureDenominator: number;
}

interface CuePointModel extends IdentityModel {
  /** Position in beats. */
  time: number;
  name: string;
}

interface SongModel {
  tempo: number;
  rootNote: number;
  scaleName: string;
  scaleMode: boolean;
  scaleIntervals: number[];
  gridQuantization: string;
  gridIsTriplet: boolean;
  tracks: TrackModel[];
  /** Return tracks, in order; send `i` of every regular track feeds `returnTracks[i]`. */
  returnTracks: TrackModel[];
  mainTrack: TrackModel;
  /** Real scene objects; `sceneCount` is derived from this array's length. */
  scenes: SceneModel[];
  /** Real cue-point objects; `cuePointCount` is derived from this array's length. */
  cuePoints: CuePointModel[];
}

type LocatedClip =
  | {
      readonly location: 'session';
      readonly trackIndex: number;
      readonly track: TrackModel;
      readonly slotIndex: number;
      readonly slot: ClipSlotModel;
      readonly clip: ClipModel;
    }
  | {
      readonly location: 'arrangement';
      readonly trackIndex: number;
      readonly track: TrackModel;
      readonly clipIndex: number;
      readonly clip: ClipModel;
      /** The list that holds the clip when it is not `track.arrangementClips` (a take lane's). */
      readonly container?: ClipModel[];
    };

/**
 * The built-in Live device names the fake accepts for {@link FakeLiveBridge.insertDevice}.
 * A small but representative slice; an unknown name is rejected as `SDK_REJECTED`,
 * the way the host rejects a name it does not recognise. Each accepted device is
 * modeled with one stand-in parameter so `setParam` has something to address.
 */
/** Where the fake pretends the Live project folder is. */
const FAKE_PROJECT_DIR = '/fake-project';

const KNOWN_BUILTIN_DEVICES: ReadonlyMap<string, () => ParamModel[]> = new Map([
  ['Reverb', () => [makeParam('Dry/Wet', 0, 1, 0.5)]],
  ['EQ Eight', () => [makeParam('1 Frequency A', 20, 20000, 1000)]],
  [
    // Fixture device for label-mapping tests: quantized parameters whose labels do NOT
    // line up with `min + index` over one item per integer (the real shapes are unknown).
    'Quantized Fixtures',
    () => [
      // Valid: min -2, five items, one per integer in -2..2.
      makeQuantizedParam('Offset Mode', ['Down 2', 'Down 1', 'Centre', 'Up 1', 'Up 2'], 0, -2),
      // Normalised 0..1 range with three items: items do not span the range.
      { ...makeQuantizedParam('Mode', ['Off', 'On', 'Auto'], 0), max: 1 },
      // 0..4 range but only three items: fewer items than steps.
      { ...makeQuantizedParam('Sparse', ['A', 'B', 'C'], 0), max: 4 },
      // Non-integer bounds.
      { ...makeQuantizedParam('Fractional', ['A', 'B'], 0), min: 0.5, max: 1.5 },
    ],
  ],
  [
    // Fixture standing in for a 41-parameter plugin: 35
    // continuous parameters and six twelve-item quantized ones.
    'Plugin41',
    () => [
      ...Array.from({ length: 35 }, (_, i) => makeParam(`Parameter ${String(i + 1)}`, 0, 1, 0.5)),
      ...Array.from({ length: 6 }, (_, i) =>
        makeQuantizedParam(
          `Selector ${String(i + 1)}`,
          Array.from({ length: 12 }, (_, n) => `Choice ${String(n + 1)}`),
          0,
        ),
      ),
    ],
  ],
  [
    // Fixture standing in for Operator (195 parameters in Live 12.4.25): big enough that
    // its full parameter read is over the result size cap and must be paged.
    'Plugin195',
    () => [
      ...Array.from({ length: 170 }, (_, i) => makeParam(`Parameter ${String(i + 1)}`, 0, 1, 0.5)),
      ...Array.from({ length: 25 }, (_, i) =>
        makeQuantizedParam(
          `Selector ${String(i + 1)}`,
          Array.from({ length: 8 }, (_, n) => `Choice ${String(n + 1)}`),
          0,
        ),
      ),
    ],
  ],
  [
    'Auto Filter',
    () => [
      makeParam('Frequency', 20, 20000, 1200),
      makeQuantizedParam('Filter Type', ['Lowpass', 'Highpass', 'Bandpass', 'Notch', 'Morph'], 0),
    ],
  ],
  ['Compressor', () => [makeParam('Threshold', -60, 0, -12)]],
  ['Delay', () => [makeParam('Dry/Wet', 0, 1, 0.35)]],
  ['Utility', () => [makeParam('Gain', -35, 35, 0)]],
  ['Simpler', () => [makeParam('Volume', -36, 36, 0)]],
  ['Operator', () => [makeParam('Volume', 0, 1, 0.7)]],
  ['Instrument Rack', () => [makeParam('Macro 1', 0, 127, 0)]],
  ['Audio Effect Rack', () => [makeParam('Macro 1', 0, 127, 0)]],
  ['Drum Rack', () => [makeParam('Macro 1', 0, 127, 0)]],
]);

/** Names of the built-in devices that are racks (they own chains). */
const RACK_DEVICE_NAMES: ReadonlySet<string> = new Set([
  'Instrument Rack',
  'Audio Effect Rack',
  'Drum Rack',
]);

/**
 * Built-in devices that are instruments. ASSUMPTION about Live, not stated by the SDK
 * typings: an instrument can be inserted only on a regular MIDI track, or into a chain
 * whose rack sits on one; an audio, return or main track refuses it. The smoke
 * checklist measures this.
 */
const INSTRUMENT_DEVICE_NAMES: ReadonlySet<string> = new Set([
  'Operator',
  'Simpler',
  'Instrument Rack',
  'Drum Rack',
]);

/**
 * True for an instrument as Live sees it: a built-in instrument, a Drum Rack, an Instrument
 * Rack, or a rack that holds an instrument in a chain. Proven in Live 12.4.25: such a device
 * cannot be duplicated, and a MIDI track holds one of them at its top level.
 */
function isInstrumentModel(device: DeviceModel): boolean {
  if (INSTRUMENT_DEVICE_NAMES.has(device.name)) return true;
  if (device.type === 'simpler' || device.type === 'drum-rack') return true;
  return (device.chains ?? []).some((chain) => chain.devices.some(isInstrumentModel));
}

/** Build a fresh device model for a known built-in name (a rack starts with no chains). */
function makeBuiltinDevice(name: string, makeParams: () => ParamModel[]): DeviceModel {
  const device: DeviceModel = { name, parameters: makeParams() };
  if (RACK_DEVICE_NAMES.has(name)) device.chains = [];
  if (name === 'Simpler') device.samplePath = null;
  return device;
}

function makeParam(
  name: string,
  min: number,
  max: number,
  value: number,
  isQuantized = false,
): ParamModel {
  return { name, min, max, isQuantized, defaultValue: value, value };
}

/** A quantized parameter: integer values `min..min+labels.length-1`, one label per value. */
function makeQuantizedParam(
  name: string,
  labels: readonly string[],
  value: number,
  min = 0,
): ParamModel {
  return {
    name,
    min,
    max: min + labels.length - 1,
    isQuantized: true,
    defaultValue: value,
    value,
    valueItems: [...labels],
  };
}

/** A chain with a mixer (`sendCount` sends) holding `devices`. */
function makeChain(devices: DeviceModel[], receivingNote?: number, sendCount = 2): ChainModel {
  return {
    devices,
    mixer: makeMixer(0.85, 0, sendCount),
    ...(receivingNote === undefined ? {} : { receivingNote }),
  };
}

/** A Simpler with a sample loaded, as a Drum Rack pad holds it. */
function simplerWith(samplePath: string): DeviceModel {
  return {
    name: 'Simpler',
    parameters: [makeParam('Volume', -36, 36, 0)],
    samplePath,
  };
}

/**
 * The seeded Drum Rack: a kick pad (note 36) and a snare pad (note 38), each a chain with
 * a Simpler, and a third chain holding an Instrument Rack with one chain of its own, so a
 * test can resolve a device two levels down.
 */
function seedDrumRack(): DeviceModel {
  const nested: DeviceModel = {
    name: 'Instrument Rack',
    parameters: [makeParam('Macro 1', 0, 127, 0)],
    chains: [
      makeChain([{ name: 'Reverb', parameters: [makeParam('Dry/Wet', 0, 1, 0.5)] }], undefined, 1),
    ],
  };
  return {
    name: 'Drum Rack',
    parameters: [makeParam('Macro 1', 0, 127, 0)],
    chains: [
      makeChain([simplerWith('/samples/kick.wav')], 36),
      makeChain([simplerWith('/samples/snare.wav')], 38),
      makeChain([nested], 40),
    ],
  };
}

/** Build a device model from a {@link FakeRackSpec} or a built-in device name. */
function deviceFromSpec(spec: string | FakeRackSpec): DeviceModel {
  if (typeof spec === 'string') {
    const makeParams = KNOWN_BUILTIN_DEVICES.get(spec);
    if (makeParams === undefined)
      throw new Error(`FakeLiveBridge.withRack: unknown device "${spec}".`);
    return makeBuiltinDevice(spec, makeParams);
  }
  const name = spec.name ?? (spec.drum === true ? 'Drum Rack' : 'Instrument Rack');
  return {
    name,
    ...(spec.drum === true ? { type: 'drum-rack' as const } : {}),
    parameters: [makeParam('Macro 1', 0, 127, 0)],
    chains: spec.chains.map((chain) =>
      makeChain(chain.devices.map(deviceFromSpec), chain.receivingNote, chain.sendCount),
    ),
  };
}

/** Walk a device list and every device in every chain below it, with each one's sibling list. */
function* walkDevices(
  devices: DeviceModel[],
): Generator<{ device: DeviceModel; siblings: DeviceModel[] }> {
  for (const device of devices) {
    yield { device, siblings: devices };
    for (const chain of device.chains ?? []) yield* walkDevices(chain.devices);
  }
}

/** Walk every chain below a device list, with the rack that owns it. */
function* walkChains(devices: DeviceModel[]): Generator<{ chain: ChainModel; rack: DeviceModel }> {
  for (const device of devices) {
    for (const chain of device.chains ?? []) {
      yield { chain, rack: device };
      yield* walkChains(chain.devices);
    }
  }
}

/** Device type of a built-in device name (everything else is a plain `device`). */
function deviceTypeOf(device: DeviceModel): DeviceType {
  if (device.type !== undefined) return device.type;
  if (device.name === 'Drum Rack') return 'drum-rack';
  if (device.chains !== undefined) return 'rack';
  if (device.name === 'Simpler') return 'simpler';
  if (device.name.endsWith(' Rack')) return 'rack';
  return 'device';
}

/**
 * Build a {@link MixerModel} with the volume modeled as a `DeviceParameter`-style
 * {@link ParamModel}. Its internal range is `0..1` with unity (`defaultValue`) at
 * `0.85`, matching the unity value the seeds already used when `volume` was a bare
 * number, so existing levels stay coherent. `value` defaults to that unity point.
 * Real Live 12.4.25 reports the same 0..1 range and default 0.85 for track volume (measured
 * 2026-11-26); `volumeDb` in the mixer tools is derived from `value` by the fader curve in
 * `transforms/loudness.ts`, so the fake needs no dB state of its own.
 */
function makeMixer(volume = 0.85, panning = 0.5, sendCount = 0): MixerModel {
  return {
    volume: {
      name: 'Volume',
      min: 0,
      max: 1,
      isQuantized: false,
      defaultValue: 0.85,
      value: volume,
    },
    panning: {
      name: 'Pan',
      min: -1,
      max: 1,
      isQuantized: false,
      defaultValue: 0,
      value: panning,
    },
    sends: Array.from({ length: sendCount }, (_, i) => ({
      name: `Send ${String.fromCharCode(65 + i)}`,
      min: 0,
      max: 1,
      isQuantized: false,
      defaultValue: 0,
      value: 0,
    })),
  };
}

/** A return track (no clips, no sends of its own: whether Live gives return tracks sends is unverified). */
function makeReturnTrack(name: string): TrackModel {
  return {
    kind: 'audio',
    name,
    mute: false,
    solo: false,
    arm: false,
    clipSlots: [],
    arrangementClips: [],
    devices: [],
    mixer: makeMixer(0.85, 0, 0),
  };
}

/** The main track: name, devices and a mixer with no sends. */
function makeMainTrack(): TrackModel {
  return { ...makeReturnTrack('Main'), mixer: makeMixer(0.85, 0, 0) };
}

const RETURN_NAMES = ['A-Reverb', 'B-Delay', 'C-Chorus', 'D-Drive'];

/** `count` named return tracks. */
function makeReturnTracks(count: number): TrackModel[] {
  return Array.from({ length: count }, (_, i) =>
    makeReturnTrack(RETURN_NAMES[i] ?? `Return ${String(i + 1)}`),
  );
}

/** Build a looping MIDI {@link ClipModel} for a Session slot (loopEnd = endMarker = length). */
function midiLoop(
  name: string,
  lengthBeats: number,
  color: number,
  notes: readonly NoteModel[],
): ClipModel {
  return {
    isMidi: true,
    name,
    startTime: 0,
    duration: lengthBeats,
    looping: true,
    loopStart: 0,
    loopEnd: lengthBeats,
    endMarker: lengthBeats,
    color,
    muted: false,
    notes: notes.map((n) => ({ ...n })),
  };
}

/** Build a looping audio {@link ClipModel} for a Session slot, referenced by file. */
function audioLoop(name: string, lengthBeats: number, color: number, filePath: string): ClipModel {
  return {
    isMidi: false,
    name,
    startTime: 0,
    duration: lengthBeats,
    looping: true,
    loopStart: 0,
    loopEnd: lengthBeats,
    endMarker: lengthBeats,
    color,
    muted: false,
    notes: [],
    filePath,
    // A looping audio clip is always warped in Live (an SDK rule the fake keeps).
    warping: true,
  };
}

/** Deep clone of the whole song, used for transaction snapshots / rollback. */
function cloneSong(song: SongModel): SongModel {
  return structuredClone(song);
}

/** Build a NoteModel from an incoming DTO, clamping pitch/velocity and dropping absent keys. */
function noteFromDTO(dto: NoteDTO): NoteModel {
  assertValidNote(dto);
  const model: NoteModel = {
    pitch: clampPitch(dto.pitch),
    startTime: dto.startTime,
    duration: dto.duration,
  };
  if (dto.velocity !== undefined) model.velocity = clampVelocity(dto.velocity);
  if (dto.muted !== undefined) model.muted = dto.muted;
  if (dto.probability !== undefined) model.probability = dto.probability;
  if (dto.velocityDeviation !== undefined) model.velocityDeviation = dto.velocityDeviation;
  if (dto.releaseVelocity !== undefined) model.releaseVelocity = clampVelocity(dto.releaseVelocity);
  if (dto.selected !== undefined) model.selected = dto.selected;
  return model;
}

/**
 * Build a NoteDTO from the model, dropping absent optional keys so the result
 * matches `exactOptionalPropertyTypes` (a missing key, never `key: undefined`).
 */
function noteToDTO(note: NoteModel): NoteDTO {
  const out: {
    pitch: number;
    startTime: number;
    duration: number;
    velocity?: number;
    muted?: boolean;
    probability?: number;
    velocityDeviation?: number;
    releaseVelocity?: number;
    selected?: boolean;
  } = { pitch: note.pitch, startTime: note.startTime, duration: note.duration };
  if (note.velocity !== undefined) out.velocity = note.velocity;
  if (note.muted !== undefined) out.muted = note.muted;
  if (note.probability !== undefined) out.probability = note.probability;
  if (note.velocityDeviation !== undefined) out.velocityDeviation = note.velocityDeviation;
  if (note.releaseVelocity !== undefined) out.releaseVelocity = note.releaseVelocity;
  if (note.selected !== undefined) out.selected = note.selected;
  return out;
}

/** The fake's default render: a mono 1 kHz sine at amplitude 0.5 (peak -6.02, RMS -9.03 dBFS). */
function defaultSine(seconds: number): DecodedAudio {
  const sampleRate = 48_000;
  const length = Math.max(1, Math.round(seconds * sampleRate));
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    samples[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
  }
  return { channels: [samples], sampleRate };
}

/** One progress dialog the fake showed: its title, every update, and how it ended. */
export interface FakeProgressDialog {
  readonly title: string;
  readonly startPercent: number;
  readonly updates: { readonly text: string; readonly percent?: number }[];
  cancelled: boolean;
  closed: boolean;
}

/**
 * How the fake's progress dialog behaves: `normal` runs the work; `unavailable` rejects
 * before the work starts; `fail-on-close` rejects after the work finished;
 * `cancelled-before-start` closes without running the work.
 */
export type FakeProgressMode =
  'normal' | 'unavailable' | 'fail-on-close' | 'cancelled-before-start';

export class FakeLiveBridge implements LiveBridge {
  #song: SongModel;
  /** Private monotonic identities prevent an opaque ref from silently retargeting. */
  #nextIdentity = 1;
  readonly #references: SessionReferenceRegistry<{ readonly identity: number }>;
  readonly #referenceByIdentity = new Map<string, SessionReference>();
  /** Non-null while a transaction is in flight; holds the pre-transaction snapshot. */
  #transactionSnapshot: SongModel | null = null;
  /**
   * Nesting depth of {@link FakeLiveBridge.transaction}. While > 0, a single mutation
   * does NOT open its own undo step (it collapses into the surrounding transaction),
   * mirroring the SDK's "nested transactions collapse into the outermost one".
   */
  #txDepth = 0;
  /** Count of committed undoable steps (one per standalone mutation or per transaction). */
  #undoSteps = 0;
  readonly #missingFiles = new Set<string>();
  readonly #unloadableFiles = new Set<string>();
  readonly #unimportableFiles = new Set<string>();
  readonly #audioLengths = new Map<string, number>();
  /** Audio a test installed for a track's render; absent tracks render a default sine. */
  readonly #renderAudio = new Map<string, DecodedAudio>();
  /** Rendered temp files `analyzeTrackLoudness` has deleted, for tests to assert on. */
  readonly #deletedRenders: string[] = [];
  /** The "Send to Loophole" selection. A test passes `selectionClock` to control its age. */
  readonly #selections: SelectionStore;
  /** Every progress dialog the fake has shown, for tests to assert on. */
  readonly progressDialogs: FakeProgressDialog[] = [];
  #progressMode: FakeProgressMode = 'normal';
  #openProgressDialogs = 0;
  #mostOpenProgressDialogs = 0;
  #cancelAfterUpdates: number | null = null;
  /** Note writes still to drop, and the clips they apply to (null: any clip). */
  #noteWritesToDrop = 0;
  #dropNotesOn: ReadonlySet<ClipId> | null = null;
  #droppedNoteWrites = 0;
  readonly #progress = new ProgressRunner((title, options, callback) =>
    this.#showProgressDialog(title, options, callback),
  );
  /** What the fake's host reports about its environment. */
  readonly #environment: EnvironmentInfo;
  /** The track a test selected; a new track goes after it (Live's rule), else it is appended. */
  #selectedTrack: TrackModel | null = null;
  /**
   * Writes made at transaction depth > 0, split by whether Live groups them. Grouped
   * writes (parameters, clips, structure) share the transaction's one step; track
   * property writes charge their own step each and do not make the transaction a step.
   */
  #txGroupedWrites = 0;
  #txPropertyWrites = 0;

  constructor(
    song?: SongModel,
    options?: {
      readonly referenceCapacity?: number;
      readonly selectionClock?: () => number;
      /** What `getEnvironment` reports; any key left out keeps the fake's default. */
      readonly environment?: Partial<EnvironmentInfo>;
    },
  ) {
    this.#selections = new SelectionStore(options?.selectionClock);
    this.#environment = {
      tempDirectory: '/fake-extension/temp',
      storageDirectory: '/fake-extension/storage',
      language: 'EN',
      ...options?.environment,
    };
    this.#song = song ?? FakeLiveBridge.#seedModel();
    alignScenesAndSlots(this.#song);
    this.#references = new SessionReferenceRegistry<{ readonly identity: number }>({
      maxEntries: options?.referenceCapacity ?? 4096,
    });
    this.#hydrateIdentities();
  }

  /**
   * A small, realistic Set for tests and demos: two MIDI tracks and one audio
   * track, a couple of Session clips, one Arrangement clip, and a C-minor scale.
   */
  static seeded(): FakeLiveBridge {
    return new FakeLiveBridge(FakeLiveBridge.#seedModel());
  }

  /**
   * A Set whose first MIDI track (or first audio track, with `kind: 'audio'`) holds only the
   * rack described by `spec`, plus the track's reference, so a test can build a rack tree of
   * any shape and depth.
   */
  static withRack(
    spec: FakeRackSpec,
    options: { readonly kind?: 'midi' | 'audio' } = {},
  ): {
    readonly bridge: FakeLiveBridge;
    readonly trackId: TrackId;
  } {
    const bridge = FakeLiveBridge.seeded();
    const kind = options.kind ?? 'midi';
    const track = bridge.#song.tracks.find((candidate) => candidate.kind === kind)!;
    track.devices = [deviceFromSpec(spec)];
    bridge.#hydrateIdentities();
    return { bridge, trackId: bridge.#referenceFor('track', track) };
  }

  /**
   * A Set with a single MIDI track holding one Session MIDI clip whose notes are
   * `notes`. The clip is exposed through {@link FakeLiveBridge.firstClipId}.
   * Tempo 120, C-major scale. The headline integration fixture.
   */
  static withOneMidiClip(notes: readonly NoteDTO[]): FakeLiveBridge {
    const clip: ClipModel = {
      isMidi: true,
      name: 'Clip',
      startTime: 0,
      duration: 4,
      looping: true,
      loopStart: 0,
      loopEnd: 4,
      endMarker: 4,
      color: 0,
      muted: false,
      notes: notes.map(noteFromDTO),
    };
    const song: SongModel = {
      tempo: 120,
      rootNote: 0,
      scaleName: 'Major',
      scaleMode: true,
      scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
      gridQuantization: '1/16',
      gridIsTriplet: false,
      tracks: [
        {
          kind: 'midi',
          name: 'MIDI',
          mute: false,
          solo: false,
          arm: false,
          clipSlots: [{ clip }, { clip: null }],
          arrangementClips: [],
          devices: [],
          mixer: makeMixer(0.85, 0.5, 0),
        },
      ],
      returnTracks: makeReturnTracks(0),
      mainTrack: makeMainTrack(),
      scenes: [{ name: 'Scene 1', tempo: null, signatureNumerator: 4, signatureDenominator: 4 }],
      cuePoints: [],
    };
    return new FakeLiveBridge(song);
  }

  /**
   * A Session-to-Song fixture: three scenes (`Intro` / `Verse` / `Chorus`) and
   * two tracks (one MIDI, one audio) whose clip slots are populated per scene, so a
   * scene index maps to a clip-slot index. The MIDI clips carry notes; the audio
   * clips carry a `filePath`. No Arrangement clips yet (the build writes them). Use
   * this to drive `planArrangement` + the recreate-into-Arrangement handler:
   *  - track 0 `Keys` (midi): clips in scenes 0 + 1 + 2,
   *  - track 1 `Drums` (audio): clips in scenes 1 + 2 (scene 0 slot is empty, so the
   *    planner emits no placement for `Drums` in the Intro).
   */
  static seededSession(): FakeLiveBridge {
    return new FakeLiveBridge(FakeLiveBridge.#seedSessionModel());
  }

  /**
   * A Set Janitor fixture: a deliberately messy Set so `detectIssues` has every
   * issue kind to find and the handler has rename / recolor / delete fixes to apply.
   *  - track 0 `Bass` (midi): a real clip, off-palette color, plus a clip whose
   *    `endMarker` overruns its `loopEnd` (loop-overrun issue),
   *  - track 1 `1-MIDI` (midi): a placeholder track name and an unnamed clip
   *    `"Audio 3"` (placeholder-name issues),
   *  - track 2 `Empty` (audio): no clips, no devices (empty-track issue).
   *
   * Palette policy belongs to the pure transform; the fixture just plants a clearly
   * non-standard color (`12345`) and standard ones so a rule can tell them apart.
   */
  static seededMessySet(): FakeLiveBridge {
    return new FakeLiveBridge(FakeLiveBridge.#seedMessyModel());
  }

  /**
   * A focused Gain Stage Doctor fixture: a single audio track `Gtr` with a known
   * mixer volume (`0.6`, below the `0.85` unity) and one audio Arrangement clip, so a
   * test can read {@link FakeLiveBridge.getTrackMixer}, compute a trim, and write it
   * back through {@link FakeLiveBridge.setParam} using its opaque parameter ref. (The
   * broader {@link FakeLiveBridge.seeded} Set also has an audio track with a mixer;
   * this one isolates the mixer round-trip.)
   */
  static seededAudioTrack(): FakeLiveBridge {
    const clip: ClipModel = {
      isMidi: false,
      name: 'Gtr Take',
      startTime: 0,
      duration: 8,
      looping: false,
      loopStart: 0,
      loopEnd: 8,
      endMarker: 8,
      color: 8421504,
      muted: false,
      notes: [],
      filePath: '/audio/gtr.wav',
    };
    const song: SongModel = {
      tempo: 120,
      rootNote: 0,
      scaleName: 'Major',
      scaleMode: false,
      scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
      gridQuantization: '1/16',
      gridIsTriplet: false,
      tracks: [
        {
          kind: 'audio',
          name: 'Gtr',
          mute: false,
          solo: false,
          arm: false,
          clipSlots: [{ clip: null }],
          arrangementClips: [clip],
          devices: [],
          mixer: makeMixer(0.6, 0.5, 2),
        },
      ],
      returnTracks: makeReturnTracks(2),
      mainTrack: makeMainTrack(),
      scenes: [{ name: 'Scene 1', tempo: null, signatureNumerator: 4, signatureDenominator: 4 }],
      cuePoints: [],
    };
    return new FakeLiveBridge(song);
  }

  /**
   * Test hook standing in for the user's track selection, which the SDK can neither read
   * nor clear. While a regular track is selected, {@link FakeLiveBridge.createTrack}
   * inserts the new track right after it, as Live does; with no selection it appends.
   * Pass `null` to clear. {@link FakeLiveBridge.duplicateTrack} ignores the selection.
   */
  selectTrack(id: TrackId | null): void {
    this.#selectedTrack = id === null ? null : this.#resolveTrack(id).track;
  }

  /** Opaque reference of the first fixture track's mixer-volume parameter. */
  get firstMixerVolumeId(): ParamId {
    const track = this.#song.tracks[0];
    if (track === undefined) throw staleReference('fixture:firstMixerVolume');
    return this.#referenceFor('parameter', track.mixer.volume);
  }

  /**
   * The opaque reference of the first Session clip in the
   * {@link FakeLiveBridge.withOneMidiClip} fixture. An instance accessor lets tests
   * address the seeded clip without rebuilding its reference.
   */
  get firstClipId(): ClipId {
    const slot = this.#song.tracks[0]?.clipSlots[0];
    if (slot?.clip === null || slot?.clip === undefined) throw staleReference('fixture:firstClip');
    return this.#referenceFor('clip', slot.clip);
  }

  /**
   * The opaque reference of the first Session clip slot in the
   * {@link FakeLiveBridge.withOneMidiClip}
   * fixture. The second slot is empty.
   * An instance accessor, paired with {@link FakeLiveBridge.firstClipId}.
   */
  get firstSlotId(): ClipSlotId {
    const slot = this.#song.tracks[0]?.clipSlots[0];
    if (slot === undefined) throw staleReference('fixture:firstSlot');
    return this.#referenceFor('clip-slot', slot);
  }

  /**
   * Read the notes of {@link FakeLiveBridge.firstClipId} as DTOs. A convenience for
   * tests that assert on the first clip's state after a write.
   *
   * @throws BridgeError `STALE_REFERENCE` / `WRONG_TYPE` if the first clip is not a
   *   resolvable MIDI clip (i.e. this fake was not built with `withOneMidiClip`).
   */
  firstClip(): { readonly id: ClipId; readonly notes: readonly NoteDTO[] } {
    return { id: this.firstClipId, notes: this.getNotes(this.firstClipId) };
  }

  /**
   * The number of undoable steps committed so far: one per standalone mutation and
   * one per {@link FakeLiveBridge.transaction} call (its grouped mutations collapse
   * into that single step). This lets integration tests assert "one tool
   * call = one transaction = one undo": snapshot it before a tool call and expect it
   * to grow by exactly one after.
   */
  get transactionCount(): number {
    return this.#undoSteps;
  }

  static #seedModel(): SongModel {
    const drums: TrackModel = {
      kind: 'midi',
      name: 'Drums',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [
        {
          clip: {
            isMidi: true,
            name: 'Beat',
            startTime: 0,
            duration: 4,
            looping: true,
            loopStart: 0,
            loopEnd: 4,
            endMarker: 4,
            color: 16711680,
            muted: false,
            notes: [
              { pitch: 36, startTime: 0, duration: 0.25, velocity: 100 },
              { pitch: 38, startTime: 1, duration: 0.25, velocity: 90 },
              { pitch: 36, startTime: 2, duration: 0.25, velocity: 100 },
              { pitch: 38, startTime: 3, duration: 0.25, velocity: 90 },
            ],
          },
        },
        { clip: null },
      ],
      arrangementClips: [],
      devices: [seedDrumRack()],
      mixer: makeMixer(0.85, 0.5, 2),
    };
    const bass: TrackModel = {
      kind: 'midi',
      name: 'Bass',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [
        {
          clip: {
            isMidi: true,
            name: 'Bassline',
            startTime: 0,
            duration: 4,
            looping: true,
            loopStart: 0,
            loopEnd: 4,
            endMarker: 4,
            color: 255,
            muted: false,
            notes: [
              { pitch: 36, startTime: 0, duration: 1, velocity: 110 },
              { pitch: 43, startTime: 2, duration: 1, velocity: 105 },
            ],
          },
        },
      ],
      arrangementClips: [
        {
          isMidi: true,
          name: 'Bass (arr)',
          startTime: 0,
          duration: 8,
          looping: false,
          loopStart: 0,
          loopEnd: 8,
          endMarker: 8,
          color: 255,
          muted: false,
          notes: [{ pitch: 36, startTime: 0, duration: 4, velocity: 100 }],
        },
      ],
      devices: [],
      mixer: makeMixer(0.8, 0.5, 2),
    };
    const vocals: TrackModel = {
      kind: 'audio',
      name: 'Vocals',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [{ clip: null }],
      // One AUDIO arrangement clip so the WRONG_TYPE branch of
      // getNotes / setNotes (a non-MIDI clip) is exercisable.
      arrangementClips: [
        {
          isMidi: false,
          name: 'Vox Take',
          startTime: 0,
          duration: 8,
          looping: false,
          loopStart: 0,
          loopEnd: 8,
          endMarker: 8,
          color: 16777215,
          muted: false,
          notes: [],
          filePath: '/audio/vox_take.wav',
        },
      ],
      devices: [
        { name: 'EQ Eight', parameters: [makeParam('1 Frequency A', 20, 20000, 1000)] },
        { name: 'Compressor', parameters: [makeParam('Threshold', -60, 0, -12)] },
      ],
      mixer: makeMixer(0.9, 0.5, 2),
    };
    return {
      tempo: 124,
      rootNote: 0,
      scaleName: 'Minor',
      scaleMode: true,
      scaleIntervals: [0, 2, 3, 5, 7, 8, 10],
      gridQuantization: '1/16',
      gridIsTriplet: false,
      tracks: [drums, bass, vocals],
      returnTracks: makeReturnTracks(2),
      mainTrack: makeMainTrack(),
      scenes: [
        { name: 'Verse', tempo: null, signatureNumerator: 4, signatureDenominator: 4 },
        { name: 'Chorus', tempo: null, signatureNumerator: 4, signatureDenominator: 4 },
      ],
      cuePoints: [],
    };
  }

  /** Backs {@link FakeLiveBridge.seededSession}; see that method's doc for the layout. */
  static #seedSessionModel(): SongModel {
    const keys: TrackModel = {
      kind: 'midi',
      name: 'Keys',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [
        { clip: midiLoop('Intro Keys', 4, 8421504, [{ pitch: 60, startTime: 0, duration: 4 }]) },
        { clip: midiLoop('Verse Keys', 4, 8421504, [{ pitch: 62, startTime: 0, duration: 2 }]) },
        { clip: midiLoop('Chorus Keys', 4, 8421504, [{ pitch: 64, startTime: 0, duration: 1 }]) },
      ],
      arrangementClips: [],
      devices: [],
      mixer: makeMixer(0.85, 0.5, 0),
    };
    const drums: TrackModel = {
      kind: 'audio',
      name: 'Drums',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [
        // Scene 0 (Intro) is empty for Drums: the planner emits no Drums placement there.
        { clip: null },
        { clip: audioLoop('Verse Beat', 4, 255, '/audio/verse_beat.wav') },
        { clip: audioLoop('Chorus Beat', 4, 255, '/audio/chorus_beat.wav') },
      ],
      arrangementClips: [],
      devices: [],
      mixer: makeMixer(0.85, 0.5, 0),
    };
    return {
      tempo: 120,
      rootNote: 0,
      scaleName: 'Major',
      scaleMode: true,
      scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
      gridQuantization: '1/16',
      gridIsTriplet: false,
      tracks: [keys, drums],
      returnTracks: makeReturnTracks(0),
      mainTrack: makeMainTrack(),
      scenes: [
        { name: 'Intro', tempo: null, signatureNumerator: 4, signatureDenominator: 4 },
        { name: 'Verse', tempo: null, signatureNumerator: 4, signatureDenominator: 4 },
        { name: 'Chorus', tempo: null, signatureNumerator: 4, signatureDenominator: 4 },
      ],
      cuePoints: [],
    };
  }

  /** Backs {@link FakeLiveBridge.seededMessySet}; see that method's doc for the layout. */
  static #seedMessyModel(): SongModel {
    // A clip whose content end marker overruns its loop end (loop-overrun issue).
    const overrun: ClipModel = {
      isMidi: true,
      name: 'Loop',
      startTime: 0,
      duration: 4,
      looping: true,
      loopStart: 0,
      loopEnd: 4,
      endMarker: 6,
      color: 255,
      muted: false,
      notes: [{ pitch: 36, startTime: 0, duration: 1, velocity: 100 }],
    };
    const bass: TrackModel = {
      kind: 'midi',
      name: 'Bass',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [
        // Off-palette color (12345 is not a standard Live clip color).
        { clip: midiLoop('Bassline', 4, 12345, [{ pitch: 36, startTime: 0, duration: 1 }]) },
        { clip: overrun },
      ],
      arrangementClips: [],
      devices: [{ name: 'Operator', parameters: [makeParam('Volume', 0, 1, 0.7)] }],
      mixer: makeMixer(0.85, 0.5, 0),
    };
    const placeholder: TrackModel = {
      kind: 'midi',
      // Placeholder track name (Live's default-style "<n>-MIDI").
      name: '1-MIDI',
      mute: false,
      solo: false,
      arm: false,
      // Placeholder clip name ("Audio 3"-style default).
      clipSlots: [{ clip: midiLoop('Audio 3', 4, 16711680, []) }],
      arrangementClips: [],
      devices: [],
      mixer: makeMixer(0.85, 0.5, 0),
    };
    const empty: TrackModel = {
      kind: 'audio',
      // Empty track: no clips, no devices.
      name: 'Empty',
      mute: false,
      solo: false,
      arm: false,
      clipSlots: [{ clip: null }],
      arrangementClips: [],
      devices: [],
      mixer: makeMixer(0.85, 0.5, 0),
    };
    return {
      tempo: 128,
      rootNote: 0,
      scaleName: 'Minor',
      scaleMode: true,
      scaleIntervals: [0, 2, 3, 5, 7, 8, 10],
      gridQuantization: '1/16',
      gridIsTriplet: false,
      tracks: [bass, placeholder, empty],
      returnTracks: makeReturnTracks(0),
      mainTrack: makeMainTrack(),
      scenes: [{ name: 'Scene 1', tempo: null, signatureNumerator: 4, signatureDenominator: 4 }],
      cuePoints: [],
    };
  }

  // --- resolution helpers (throw STALE_REFERENCE / WRONG_TYPE like the SDK) ---

  /** Resolve a track of ANY role (regular, return or main). */
  #resolveAnyTrack(id: TrackId): { role: TrackRole; index: number; track: TrackModel } {
    return this.#resolveReference(id, 'track', (identity) => this.#findTrack(identity), 'track');
  }

  /** Resolve a REGULAR track; a return or main reference is `WRONG_TYPE`. */
  #resolveTrack(id: TrackId): { index: number; track: TrackModel } {
    const { role, index, track } = this.#resolveAnyTrack(id);
    if (role !== 'track') throw wrongType(id, 'regular track');
    return { index, track };
  }

  /** Every track with its role and index within its group: regular, then returns, then main. */
  #allTracks(): { role: TrackRole; index: number; track: TrackModel }[] {
    return [
      ...this.#song.tracks.map((track, index) => ({ role: 'track' as const, index, track })),
      ...this.#song.returnTracks.map((track, index) => ({ role: 'return' as const, index, track })),
      { role: 'main' as const, index: 0, track: this.#song.mainTrack },
    ];
  }

  /** The mixer parameters of one track, in a fixed order: volume, panning, sends. */
  static #mixerParams(track: TrackModel): ParamModel[] {
    return [track.mixer.volume, track.mixer.panning, ...track.mixer.sends];
  }

  static #chainParams(chain: ChainModel): ParamModel[] {
    return [chain.mixer.volume, chain.mixer.panning, ...chain.mixer.sends];
  }

  /** Resolve any clip id (session or arrangement) to its mutable model. */
  #resolveClip(id: ClipId): ClipModel {
    return this.#resolveClipLocation(id).clip;
  }

  /**
   * Resolve any clip id to its model PLUS its `location` and (for Session clips) its
   * `slotId`, so {@link FakeLiveBridge.setClipProps} can rebuild the post-write
   * {@link ClipInfo} with the same shape {@link FakeLiveBridge.listClips} produces.
   */
  #resolveClipWithLocation(id: ClipId): {
    clip: ClipModel;
    location: ClipLocation;
    slotId?: ClipSlotId;
    sceneIndex?: number;
  } {
    const located = this.#resolveClipLocation(id);
    if (located.location === 'session') {
      return {
        clip: located.clip,
        location: located.location,
        slotId: this.#referenceFor('clip-slot', located.slot),
        sceneIndex: located.slotIndex,
      };
    }
    return { clip: located.clip, location: located.location };
  }

  /**
   * Resolve a clip id to its CONTAINER for deletion. A Session clip
   * resolves to its slot (deletion nulls the slot, which
   * remains and then reports empty, mirroring `ClipSlot.deleteClip()`); an
   * Arrangement clip resolves to the track's `arrangementClips`
   * array + index (deletion splices it, mirroring `Track.deleteClip(clip)`). Unlike
   * {@link FakeLiveBridge.#resolveClip}, this hands back the container so the delete
   * can detach the clip rather than just read it.
   */
  #resolveClipForDelete(
    id: ClipId,
  ):
    | { readonly kind: 'session'; readonly slot: ClipSlotModel }
    | { readonly kind: 'arrangement'; readonly clips: ClipModel[]; readonly index: number } {
    const located = this.#resolveClipLocation(id);
    if (located.location === 'session') return { kind: 'session', slot: located.slot };
    if (located.container !== undefined) {
      // Live 12.4.25: Track.deleteClip leaves a take lane clip in place and the SDK has no
      // other way to remove one, so the bridge refuses.
      throw unsupported(
        'A clip on a take lane cannot be deleted through the SDK: Track.deleteClip leaves it in place (proven in Live 12.4.25) and the SDK has no other way to remove a lane clip.',
        'Delete the clip in Live, or leave it; live_list_take_lanes shows what is on the lane.',
      );
    }
    return {
      kind: 'arrangement',
      clips: located.track.arrangementClips,
      index: located.clipIndex,
    };
  }

  /** Resolve a clip-slot reference to its mutable model + indices. */
  #resolveSlot(id: ClipSlotId): { trackIndex: number; slotIndex: number; slot: ClipSlotModel } {
    return this.#resolveReference(
      id,
      'clip-slot',
      (identity) => this.#findSlot(identity),
      'clip slot',
    );
  }

  /**
   * Resolve a parameter reference to its mutable {@link ParamModel}. It can address
   * a device-chain parameter or a mixer volume. The model is returned BY REFERENCE so a follow-up
   * {@link FakeLiveBridge.setParam} that assigns `param.value` persists.
   */
  #resolveParam(id: ParamId): { param: ParamModel } {
    return this.#resolveReference(
      id,
      'parameter',
      (identity) => this.#findParam(identity),
      'device parameter',
    );
  }

  #resolveDevice(id: DeviceId): { device: DeviceModel; siblings: DeviceModel[] } {
    return this.#resolveReference(id, 'device', (identity) => this.#findDevice(identity), 'device');
  }

  #resolveChain(id: ChainId): {
    chain: ChainModel;
    rack: DeviceModel;
    track: TrackModel;
    role: TrackRole;
  } {
    return this.#resolveReference(id, 'chain', (identity) => this.#findChain(identity), 'chain');
  }

  #resolveCuePoint(id: CuePointId): CuePointModel {
    return this.#resolveReference(
      id,
      'cue-point',
      (identity) => this.#findCuePoint(identity),
      'cue point',
    );
  }

  #resolveClipLocation(id: ClipId): LocatedClip {
    return this.#resolveReference(id, 'clip', (identity) => this.#findClip(identity), 'clip');
  }

  #resolveReference<T, K extends SessionReferenceKind>(
    reference: string,
    kind: K,
    find: (identity: number) => T | null,
    expected: string,
  ): T {
    const lookup = this.#references.resolve(reference, kind);
    if (lookup.status === 'wrong-kind') throw wrongType(reference, expected);
    if (lookup.status !== 'found') throw staleReference(reference);
    this.#rememberReference(kind, lookup.value.identity, lookup.reference);
    const located = find(lookup.value.identity);
    if (located === null) throw staleReference(reference);
    return located;
  }

  #referenceFor<K extends SessionReferenceKind>(
    kind: K,
    model: IdentityModel,
  ): SessionReference<K> {
    const identity = this.#identity(model);
    const key = `${kind}:${String(identity)}`;
    const existing = this.#referenceByIdentity.get(key);
    if (existing !== undefined && this.#references.resolve(existing, kind).status === 'found') {
      this.#rememberReference(kind, identity, existing as SessionReference<K>);
      return existing as SessionReference<K>;
    }
    this.#referenceByIdentity.delete(key);
    const reference = this.#references.issue(kind, { identity });
    this.#rememberReference(kind, identity, reference);
    return reference;
  }

  /** Keep this dedupe LRU in lockstep with every registry issue and successful resolve. */
  #rememberReference<K extends SessionReferenceKind>(
    kind: K,
    identity: number,
    reference: SessionReference<K>,
  ): void {
    const key = `${kind}:${String(identity)}`;
    this.#referenceByIdentity.delete(key);
    this.#referenceByIdentity.set(key, reference);
    while (this.#referenceByIdentity.size > this.#references.maxEntries) {
      const oldest = this.#referenceByIdentity.keys().next().value;
      if (oldest === undefined) break;
      this.#referenceByIdentity.delete(oldest);
    }
  }

  #identity(model: IdentityModel): number {
    if (model.identity === undefined) {
      model.identity = this.#nextIdentity++;
    } else if (model.identity >= this.#nextIdentity) {
      this.#nextIdentity = model.identity + 1;
    }
    return model.identity;
  }

  #hydrateIdentities(): void {
    for (const { track } of this.#allTracks()) {
      this.#identity(track);
      for (const param of FakeLiveBridge.#mixerParams(track)) this.#identity(param);
      for (const slot of track.clipSlots) {
        this.#identity(slot);
        if (slot.clip !== null) this.#identity(slot.clip);
      }
      for (const clip of track.arrangementClips) this.#identity(clip);
      for (const lane of track.takeLanes ?? []) {
        this.#identity(lane);
        for (const clip of lane.clips) this.#identity(clip);
      }
      for (const { device } of walkDevices(track.devices)) {
        this.#identity(device);
        for (const parameter of device.parameters) this.#identity(parameter);
      }
      for (const { chain } of walkChains(track.devices)) {
        this.#identity(chain);
        for (const param of [chain.mixer.volume, chain.mixer.panning, ...chain.mixer.sends]) {
          this.#identity(param);
        }
      }
    }
    for (const scene of this.#song.scenes) this.#identity(scene);
    for (const cuePoint of this.#song.cuePoints) this.#identity(cuePoint);
  }

  #findTrack(identity: number): { role: TrackRole; index: number; track: TrackModel } | null {
    return this.#allTracks().find((entry) => entry.track.identity === identity) ?? null;
  }

  #findSlot(
    identity: number,
  ): { trackIndex: number; slotIndex: number; slot: ClipSlotModel } | null {
    for (const [trackIndex, track] of this.#song.tracks.entries()) {
      const slotIndex = track.clipSlots.findIndex((slot) => slot.identity === identity);
      const slot = slotIndex < 0 ? undefined : track.clipSlots[slotIndex];
      if (slot !== undefined) return { trackIndex, slotIndex, slot };
    }
    return null;
  }

  #findClip(identity: number): LocatedClip | null {
    for (const [trackIndex, track] of this.#song.tracks.entries()) {
      for (const [slotIndex, slot] of track.clipSlots.entries()) {
        if (slot.clip?.identity === identity) {
          return { location: 'session', trackIndex, track, slotIndex, slot, clip: slot.clip };
        }
      }
      const clipIndex = track.arrangementClips.findIndex((clip) => clip.identity === identity);
      const clip = clipIndex < 0 ? undefined : track.arrangementClips[clipIndex];
      if (clip !== undefined)
        return { location: 'arrangement', trackIndex, track, clipIndex, clip };
      for (const lane of track.takeLanes ?? []) {
        const laneClipIndex = lane.clips.findIndex((candidate) => candidate.identity === identity);
        const laneClip = laneClipIndex < 0 ? undefined : lane.clips[laneClipIndex];
        if (laneClip !== undefined) {
          return {
            location: 'arrangement',
            trackIndex,
            track,
            clipIndex: laneClipIndex,
            clip: laneClip,
            container: lane.clips,
          };
        }
      }
    }
    return null;
  }

  #findTakeLane(
    identity: number,
  ): { trackIndex: number; track: TrackModel; lane: TakeLaneModel; laneIndex: number } | null {
    for (const [trackIndex, track] of this.#song.tracks.entries()) {
      const laneIndex = (track.takeLanes ?? []).findIndex((lane) => lane.identity === identity);
      const lane = laneIndex < 0 ? undefined : track.takeLanes?.[laneIndex];
      if (lane !== undefined) return { trackIndex, track, lane, laneIndex };
    }
    return null;
  }

  #resolveTakeLane(id: TakeLaneId): {
    trackIndex: number;
    track: TrackModel;
    lane: TakeLaneModel;
    laneIndex: number;
  } {
    return this.#resolveReference(
      id,
      'take-lane',
      (identity) => this.#findTakeLane(identity),
      'take lane',
    );
  }

  #takeLaneInfo(track: TrackModel, lane: TakeLaneModel, laneIndex: number): TakeLaneInfo {
    return {
      id: this.#referenceFor('take-lane', lane),
      trackId: this.#referenceFor('track', track),
      trackName: track.name,
      trackKind: track.kind,
      index: laneIndex,
      name: lane.name,
      clips: lane.clips.map((clip) => this.#clipInfo('arrangement', clip)),
    };
  }

  /** A device on a track or inside any rack chain below it, with the list that holds it. */
  #findDevice(identity: number): { device: DeviceModel; siblings: DeviceModel[] } | null {
    for (const { track } of this.#allTracks()) {
      for (const found of walkDevices(track.devices)) {
        if (found.device.identity === identity) return found;
      }
    }
    return null;
  }

  #findChain(identity: number): {
    chain: ChainModel;
    rack: DeviceModel;
    track: TrackModel;
    role: TrackRole;
  } | null {
    for (const { track, role } of this.#allTracks()) {
      for (const found of walkChains(track.devices)) {
        if (found.chain.identity === identity) return { ...found, track, role };
      }
    }
    return null;
  }

  #findParam(identity: number): { param: ParamModel } | null {
    for (const { track } of this.#allTracks()) {
      const mixerParam = FakeLiveBridge.#mixerParams(track).find((p) => p.identity === identity);
      if (mixerParam !== undefined) return { param: mixerParam };
      for (const { device } of walkDevices(track.devices)) {
        const param = device.parameters.find((candidate) => candidate.identity === identity);
        if (param !== undefined) return { param };
      }
      for (const { chain } of walkChains(track.devices)) {
        const param = FakeLiveBridge.#chainParams(chain).find((p) => p.identity === identity);
        if (param !== undefined) return { param };
      }
    }
    return null;
  }

  #findScene(identity: number): SceneModel | null {
    return this.#song.scenes.find((scene) => scene.identity === identity) ?? null;
  }

  /** Resolve a scene reference to its index in the scene list. */
  #resolveSceneIndex(id: SceneId): number {
    const scene = this.#resolveReference(
      id,
      'scene',
      (identity) => this.#findScene(identity),
      'scene',
    );
    return this.#song.scenes.indexOf(scene);
  }

  #findCuePoint(identity: number): CuePointModel | null {
    return this.#song.cuePoints.find((cuePoint) => cuePoint.identity === identity) ?? null;
  }

  // --- reads (synchronous) ---

  getSongOverview(): SongOverview {
    const s = this.#song;
    return {
      tempo: s.tempo,
      rootNote: s.rootNote,
      scaleName: s.scaleName,
      scaleMode: s.scaleMode,
      scaleIntervals: [...s.scaleIntervals],
      gridQuantization: s.gridQuantization,
      gridIsTriplet: s.gridIsTriplet,
      trackCount: s.tracks.length,
      returnTrackCount: s.returnTracks.length,
      sceneCount: s.scenes.length,
      cuePointCount: s.cuePoints.length,
      tracks: s.tracks.map((track) => this.#trackRef(track, 'track')),
      returnTracks: s.returnTracks.map((track) => this.#trackRef(track, 'return')),
      mainTrack: this.#trackRef(s.mainTrack, 'main'),
    };
  }

  listTracks(): readonly TrackInfo[] {
    return this.#song.tracks.map((track) => this.#trackInfo(track, 'track'));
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

  /** The most progress dialogs the fake ever had open at the same time (1 when they are serialized). */
  get mostConcurrentProgressDialogs(): number {
    return this.#mostOpenProgressDialogs;
  }

  /** Test hook: change how the progress dialog behaves from now on. */
  setProgressDialogMode(mode: FakeProgressMode): void {
    this.#progressMode = mode;
  }

  /**
   * Test hook: the next `count` note writes (to one of `clipIds`, or to any clip) resolve
   * as if they landed but leave the clip's notes as they were, the way Live 12.4.25b2
   * sometimes does. Each still costs its undo step and reports the clip's old count.
   */
  dropNoteWrites(count: number, clipIds?: readonly ClipId[]): void {
    this.#noteWritesToDrop = count;
    this.#dropNotesOn = clipIds === undefined ? null : new Set(clipIds);
  }

  /** How many note writes {@link FakeLiveBridge.dropNoteWrites} has dropped so far. */
  get droppedNoteWrites(): number {
    return this.#droppedNoteWrites;
  }

  /** Test hook: the user cancels the dialog once it has received this many updates. */
  cancelProgressAfterUpdates(count: number | null): void {
    this.#cancelAfterUpdates = count;
  }

  async #showProgressDialog(
    title: string,
    options: { readonly progress?: number },
    callback: (
      update: (text: string, percent?: number) => Promise<void>,
      signal: AbortSignal,
    ) => Promise<unknown>,
  ): Promise<void> {
    if (this.#progressMode === 'unavailable') {
      throw new Error('The progress dialog could not be shown.');
    }
    const dialog: FakeProgressDialog = {
      title,
      startPercent: options.progress ?? 0,
      updates: [],
      cancelled: false,
      closed: false,
    };
    this.progressDialogs.push(dialog);
    this.#openProgressDialogs += 1;
    this.#mostOpenProgressDialogs = Math.max(
      this.#mostOpenProgressDialogs,
      this.#openProgressDialogs,
    );
    if (this.#progressMode === 'cancelled-before-start') {
      this.#openProgressDialogs -= 1;
      dialog.cancelled = true;
      dialog.closed = true;
      return;
    }
    const controller = new AbortController();
    const update = (text: string, percent?: number): Promise<void> => {
      dialog.updates.push({ text, ...(percent === undefined ? {} : { percent }) });
      if (this.#cancelAfterUpdates !== null && dialog.updates.length >= this.#cancelAfterUpdates) {
        dialog.cancelled = true;
        controller.abort();
      }
      return Promise.resolve();
    };
    try {
      await callback(update, controller.signal);
    } finally {
      dialog.closed = true;
      this.#openProgressDialogs -= 1;
    }
    if (this.#progressMode === 'fail-on-close') {
      throw new Error('The progress dialog failed to close.');
    }
  }

  getEnvironment(): EnvironmentInfo {
    return { ...this.#environment };
  }

  listTrackDetails(): readonly TrackDetail[] {
    const soloActive = this.#allTracks().some(({ track }) => track.solo);
    return this.#allTracks().map(({ track, role }) => {
      const group =
        track.groupTrackIdentity === undefined
          ? undefined
          : this.#song.tracks.find((candidate) => candidate.identity === track.groupTrackIdentity);
      // Live has no activator, solo or arm on the main track, and no arm on a return track.
      const hasControls = role !== 'main';
      return {
        id: this.#referenceFor('track', track),
        name: track.name,
        kind: track.kind,
        role,
        isGroup:
          track.identity !== undefined &&
          this.#song.tracks.some((other) => other.groupTrackIdentity === track.identity),
        mute: hasControls ? track.mute : null,
        solo: hasControls ? track.solo : null,
        mutedViaSolo: hasControls ? soloActive && !track.solo && !track.mute : null,
        arm: role === 'track' ? track.arm : null,
        groupTrackId: group === undefined ? null : this.#referenceFor('track', group),
        groupTrackName: group === undefined ? null : group.name,
        deviceCount: track.devices.length,
      };
    });
  }

  /**
   * Test hook: put a regular track inside a group track (another regular track), or take it
   * out with `null`. The SDK exposes only the read side (`Track.groupTrack`), so there is no
   * port method for this.
   */
  setTrackGroup(member: TrackId, group: TrackId | null): void {
    const { track } = this.#resolveTrack(member);
    if (group === null) {
      delete track.groupTrackIdentity;
      return;
    }
    const target = this.#resolveTrack(group).track;
    if (target === track) throw badInput('A track cannot be its own group.');
    track.groupTrackIdentity = this.#identity(target);
  }

  getSlotTarget(id: ClipSlotId): SlotTarget {
    const { trackIndex, slot } = this.#resolveSlot(id);
    const track = this.#song.tracks[trackIndex];
    if (track === undefined) throw staleReference(id);
    return {
      slotId: id,
      trackId: this.#referenceFor('track', track),
      trackKind: track.kind,
      occupied: slot.clip !== null,
    };
  }

  getDeviceTarget(id: DeviceId): DeviceTarget {
    const { device } = this.#resolveDevice(id);
    // The device may sit on any track, directly or in a rack chain at any depth.
    for (const { track, role } of this.#allTracks()) {
      const chainOf = (list: DeviceModel[], chain: ChainModel | null): DeviceTarget | null => {
        for (const candidate of list) {
          if (candidate === device) {
            return {
              id,
              name: device.name,
              type: deviceTypeOf(device),
              trackId: this.#referenceFor('track', track),
              trackName: track.name,
              trackRole: role,
              chainId: chain === null ? null : this.#referenceFor('chain', chain),
              ...(deviceTypeOf(device) === 'simpler'
                ? { samplePath: device.samplePath ?? null }
                : {}),
            };
          }
          for (const inner of candidate.chains ?? []) {
            const found = chainOf(inner.devices, inner);
            if (found !== null) return found;
          }
        }
        return null;
      };
      const found = chainOf(track.devices, null);
      if (found !== null) return found;
    }
    throw staleReference(id);
  }

  getChainTarget(id: ChainId): ChainTarget {
    const { chain, rack, track, role } = this.#resolveChain(id);
    return {
      chainId: id,
      rackType: deviceTypeOf(rack),
      isDrumChain: deviceTypeOf(rack) === 'drum-rack',
      trackKind: track.kind,
      trackRole: role,
      deviceCount: chain.devices.length,
    };
  }

  getTrackTarget(id: TrackId): TrackTarget {
    const { track, role } = this.#resolveAnyTrack(id);
    return {
      id: this.#referenceFor('track', track),
      name: track.name,
      kind: track.kind,
      role,
      deviceCount: track.devices.length,
    };
  }

  findTrack(query: string): readonly TrackMatch[] {
    const needle = query.toLowerCase();
    const matches: TrackMatch[] = [];
    this.#allTracks().forEach(({ track, role }) => {
      if (track.name.toLowerCase().includes(needle)) matches.push(this.#trackRef(track, role));
    });
    return matches;
  }

  listClips(id: TrackId): readonly ClipInfo[] {
    const { track } = this.#resolveTrack(id);
    const out: ClipInfo[] = [];
    track.clipSlots.forEach((slot, slotIndex) => {
      if (slot.clip !== null) {
        out.push(this.#clipInfo('session', slot.clip, slot, slotIndex));
      } else {
        out.push(this.#emptySlotInfo(slot, slotIndex));
      }
    });
    track.arrangementClips.forEach((clip) => {
      out.push(this.#clipInfo('arrangement', clip));
    });
    return out;
  }

  getClip(id: ClipId): PopulatedClipInfo {
    const located = this.#resolveClipLocation(id);
    if (located.location === 'session') {
      return this.#clipInfo('session', located.clip, located.slot, located.slotIndex);
    }
    return this.#clipInfo('arrangement', located.clip);
  }

  listTakeLanes(id: TrackId): readonly TakeLaneInfo[] {
    const { track } = this.#resolveTrack(id);
    return (track.takeLanes ?? []).map((lane, index) => this.#takeLaneInfo(track, lane, index));
  }

  getTakeLane(id: TakeLaneId): TakeLaneInfo {
    const { track, lane, laneIndex } = this.#resolveTakeLane(id);
    return this.#takeLaneInfo(track, lane, laneIndex);
  }

  getWarpMarkers(id: ClipId): readonly WarpMarkerInfo[] {
    const clip = this.#resolveClip(id);
    if (clip.isMidi) throw wrongType(id, 'audio clip');
    return (clip.warpMarkers ?? []).map((marker) => ({ ...marker }));
  }

  /**
   * Test hook: give an audio clip warp markers and, optionally, a start marker. The SDK
   * exposes both as read-only getters, so the port has no write for them.
   */
  setClipWarpData(
    id: ClipId,
    data: { readonly warpMarkers?: readonly WarpMarkerInfo[]; readonly startMarker?: number },
  ): void {
    const clip = this.#resolveClip(id);
    if (data.warpMarkers !== undefined) {
      if (clip.isMidi) throw wrongType(id, 'audio clip');
      clip.warpMarkers = data.warpMarkers.map((marker) => ({ ...marker }));
    }
    if (data.startMarker !== undefined) clip.startMarker = data.startMarker;
  }

  getNotes(id: ClipId): readonly NoteDTO[] {
    const clip = this.#resolveClip(id);
    if (!clip.isMidi) {
      throw wrongType(id, 'MIDI clip');
    }
    // Clone on read: the SDK contract is read-array, map, assign-back. noteToDTO
    // builds fresh objects, so a caller cannot mutate fake state without a write.
    return clip.notes.map(noteToDTO);
  }

  // listDeviceParams / getTrackMixer are ASYNC: in the real SDK a parameter's value is
  // read with DeviceParameter.getValue() (the only async getter used by the port). The fake
  // holds the value in memory and could return it synchronously, but it returns a
  // resolved Promise to MATCH the port + the real adapter: an `async` method also turns a
  // #resolveTrack throw into a rejection, exactly as the adapter does. These are pure
  // reads: they do NOT go through #mutate, so they touch neither the transaction counter
  // nor the undo steps.

  async listDeviceParams(id: TrackId): Promise<readonly TrackDeviceParamInfo[]> {
    const { track } = this.#resolveAnyTrack(id);
    const out: TrackDeviceParamInfo[] = [];
    track.devices.forEach((device) => {
      const deviceId = this.#referenceFor('device', device);
      device.parameters.forEach((param) => {
        out.push({
          ...this.#paramInfo(param),
          deviceId,
          deviceName: device.name,
          deviceType: deviceTypeOf(device),
        });
      });
    });
    return out;
  }

  listDevices(id: TrackId, options?: ListDevicesOptions): readonly DeviceSummary[] {
    const { track } = this.#resolveAnyTrack(id);
    return track.devices.map((device) =>
      this.#deviceSummary(device, options?.includeChains === true, 0, options),
    );
  }

  /** `depth` is how many levels of racks lie between this device and its track. */
  #deviceSummary(
    device: DeviceModel,
    includeChains: boolean,
    depth: number,
    window?: ListDevicesOptions,
  ): DeviceSummary {
    const type = deviceTypeOf(device);
    const chains = device.chains;
    let chainFields: Pick<DeviceSummary, 'chainCount' | 'chains' | 'chainsTruncated'> = {};
    if (chains !== undefined) {
      chainFields = { chainCount: chains.length };
      if (includeChains) {
        const range = chainWindowRange(depth, chains.length, window);
        chainFields = mayExpandChains(depth)
          ? {
              chainCount: chains.length,
              chains: chains
                .map((chain, index) => ({ chain, index }))
                .slice(range.start, range.end)
                .map(({ chain, index }) => this.#chainSummary(chain, index, depth + 1, window)),
            }
          : { chainCount: chains.length, chainsTruncated: true };
      }
    }
    return {
      id: this.#referenceFor('device', device),
      name: device.name,
      type,
      parameterCount: device.parameters.length,
      ...chainFields,
      ...(type === 'simpler' ? { samplePath: device.samplePath ?? null } : {}),
    };
  }

  #chainSummary(
    chain: ChainModel,
    index: number,
    depth: number,
    window?: ListDevicesOptions,
  ): ChainSummary {
    return {
      id: this.#referenceFor('chain', chain),
      index,
      ...(chain.receivingNote === undefined ? {} : { receivingNote: chain.receivingNote }),
      devices: chain.devices.map((device) => this.#deviceSummary(device, true, depth, window)),
    };
  }

  async getChainMixer(id: ChainId): Promise<ChainMixerInfo> {
    const { chain, rack } = this.#resolveChain(id);
    return this.#chainMixerInfo(chain, rack);
  }

  #chainMixerInfo(chain: ChainModel, rack: DeviceModel): ChainMixerInfo {
    const sends: ChainSendInfo[] = chain.mixer.sends.map((send, sendIndex) => ({
      ...this.#paramInfo(send),
      sendIndex,
    }));
    return {
      chainId: this.#referenceFor('chain', chain),
      index: (rack.chains ?? []).indexOf(chain),
      ...(chain.receivingNote === undefined ? {} : { receivingNote: chain.receivingNote }),
      volume: this.#paramInfo(chain.mixer.volume),
      panning: this.#paramInfo(chain.mixer.panning),
      sends,
    };
  }

  async getDeviceParams(id: DeviceId): Promise<DeviceInfo> {
    const { device } = this.#resolveDevice(id);
    return this.#deviceInfo(device);
  }

  async getParam(id: ParamId): Promise<DeviceParamInfo> {
    const { param } = this.#resolveParam(id);
    return this.#paramInfo(param);
  }

  listScenes(): readonly SceneInfo[] {
    return this.#song.scenes.map((scene) => this.#sceneInfo(scene));
  }

  listCuePoints(): readonly CuePointInfo[] {
    return sortCuePointsByTime(this.#song.cuePoints).map((cuePoint) =>
      this.#cuePointInfo(cuePoint),
    );
  }

  async getTrackMixer(id: TrackId): Promise<TrackMixerInfo> {
    const { track, role } = this.#resolveAnyTrack(id);
    return this.#mixerInfo(track, role);
  }

  async listMixer(): Promise<readonly TrackMixerInfo[]> {
    return this.#allTracks().map(({ track, role }) => this.#mixerInfo(track, role));
  }

  // --- mutations (async; each is one undo step unless inside a transaction) ---

  async setTempo(bpm: number): Promise<SongOverview> {
    return this.#mutate(() => {
      if (!Number.isFinite(bpm) || bpm <= 0) {
        throw badInput(`Tempo ${String(bpm)} is not a positive number.`);
      }
      this.#song.tempo = bpm;
      this.#chargeProperties(1);
      return this.getSongOverview();
    }, 0);
  }

  async setTrackProps(id: TrackId, props: TrackPropsPatch): Promise<TrackInfo> {
    // Proven in Live 12.4.25: one call writing name and mute became TWO undo steps even
    // though the adapter wraps it in one `withinTransaction`, so track property setters
    // are not grouped. The fake charges one undo step per property written, standalone
    // or inside a transaction, so a test cannot assume they collapse. A transaction that
    // holds only property writes adds no step of its own (see #chargeProperties).
    return this.#mutate(() => {
      const { track, role } = this.#resolveAnyTrack(id);
      // Return tracks cannot be armed and the main track has no mute, solo or arm in Live's
      // UI. Whether the SDK refuses them is unverified (Live check); the fake refuses, so a
      // test cannot assume the friendlier outcome.
      if (role !== 'track' && props.arm !== undefined) {
        throw sdkRejected(`A ${role} track cannot be armed.`, 'Arm only regular tracks.');
      }
      if (role === 'main' && (props.mute !== undefined || props.solo !== undefined)) {
        throw sdkRejected('The main track cannot be muted or soloed.', 'Only its name can change.');
      }
      let written = 0;
      if (props.name !== undefined) {
        track.name = props.name;
        written += 1;
      }
      if (props.mute !== undefined) {
        track.mute = props.mute;
        written += 1;
      }
      if (props.solo !== undefined) {
        track.solo = props.solo;
        written += 1;
      }
      if (props.arm !== undefined) {
        track.arm = props.arm;
        written += 1;
      }
      this.#chargeProperties(written);
      return this.#trackInfo(track, role);
    }, 0);
  }

  async setNotes(id: ClipId, notes: readonly NoteDTO[]): Promise<SetNotesResult> {
    return this.#mutate(() => {
      const clip = this.#resolveClip(id);
      if (!clip.isMidi) {
        throw wrongType(id, 'MIDI clip');
      }
      const replacement = notes.map(noteFromDTO);
      if (this.#noteWritesToDrop > 0 && (this.#dropNotesOn?.has(id) ?? true)) {
        // Live accepted the write and kept the old notes (see dropNoteWrites).
        this.#noteWritesToDrop -= 1;
        this.#droppedNoteWrites += 1;
        return { id, name: clip.name, count: clip.notes.length };
      }
      // Replace wholesale (assign-back), clamping pitch/velocity like Live does.
      clip.notes = replacement;
      return { id, name: clip.name, count: clip.notes.length };
    });
  }

  async setMixer(id: TrackId, patch: MixerPatch): Promise<TrackMixerInfo> {
    return this.#mutate(() => {
      const { track, role } = this.#resolveAnyTrack(id);
      const current = this.#mixerInfo(track, role);
      // Validate everything first: nothing is written unless the whole patch is valid.
      validateMixerPatch(mixerRangesOf(current), patch);
      if (patch.volume !== undefined) track.mixer.volume.value = patch.volume;
      if (patch.panning !== undefined) track.mixer.panning.value = patch.panning;
      for (const send of patch.sends ?? []) track.mixer.sends[send.index]!.value = send.value;
      // Proven in Live 12.4.25: volume, pan and two sends in one call were ONE undo step.
      this.#chargeProperties(
        patch.volume !== undefined || patch.panning !== undefined || (patch.sends?.length ?? 0) > 0
          ? 1
          : 0,
      );
      return this.#mixerInfo(track, role);
    }, 0);
  }

  async setChainMixer(id: ChainId, patch: MixerPatch): Promise<ChainMixerInfo> {
    return this.#mutate(() => {
      const { chain, rack } = this.#resolveChain(id);
      validateMixerPatch(mixerRangesOf(this.#chainMixerInfo(chain, rack)), patch);
      if (patch.volume !== undefined) chain.mixer.volume.value = patch.volume;
      if (patch.panning !== undefined) chain.mixer.panning.value = patch.panning;
      for (const send of patch.sends ?? []) chain.mixer.sends[send.index]!.value = send.value;
      // Modelled on the track mixer (one step per call, proven in Live 12.4.25 for tracks).
      // NOT measured for chain mixers.
      this.#chargeProperties(1);
      return this.#chainMixerInfo(chain, rack);
    }, 0);
  }

  async createTrack(kind: TrackKind): Promise<TrackInfo> {
    return this.#mutate(() => {
      const name = kind === 'midi' ? 'MIDI' : 'Audio';
      const created = FakeLiveBridge.#emptyTrack(
        kind,
        name,
        this.#song.returnTracks.length,
        this.#song.scenes.length,
      );
      // Live inserts after the last selected track, else appends. Nothing in the SDK can
      // read or clear the selection, so a client must use the returned reference.
      const selected =
        this.#selectedTrack === null ? -1 : this.#song.tracks.indexOf(this.#selectedTrack);
      if (selected < 0) this.#song.tracks.push(created);
      else this.#song.tracks.splice(selected + 1, 0, created);
      return this.#trackInfo(created, 'track');
    });
  }

  async duplicateTrack(id: TrackId): Promise<TrackInfo> {
    return this.#mutate(() => {
      const { index, track } = this.#resolveTrack(id);
      const copy = copyWithFreshIdentity(track);
      this.#song.tracks.splice(index + 1, 0, copy);
      return this.#trackInfo(copy, 'track');
    });
  }

  async createScene(index: number): Promise<SceneInfo> {
    return this.#mutate(() => {
      assertValidSceneIndex(index, this.#song.scenes.length);
      const at = index === -1 ? this.#song.scenes.length : index;
      const scene: SceneModel = {
        name: '',
        tempo: null,
        signatureNumerator: 4,
        signatureDenominator: 4,
      };
      this.#song.scenes.splice(at, 0, scene);
      // Scenes and clip slots move together: every regular track gets an empty slot here.
      for (const track of this.#song.tracks) track.clipSlots.splice(at, 0, { clip: null });
      return this.#sceneInfo(scene);
    });
  }

  async duplicateScene(id: SceneId): Promise<SceneInfo> {
    return this.#mutate(() => {
      const at = this.#resolveSceneIndex(id);
      const original = this.#song.scenes[at]!;
      const scene = copyWithFreshIdentity(original);
      this.#song.scenes.splice(at + 1, 0, scene);
      for (const track of this.#song.tracks) {
        const source = track.clipSlots[at]!;
        track.clipSlots.splice(at + 1, 0, copyWithFreshIdentity(source));
      }
      return this.#sceneInfo(scene);
    });
  }

  async deleteScene(id: SceneId): Promise<void> {
    return this.#mutate(() => {
      const at = this.#resolveSceneIndex(id);
      if (this.#song.scenes.length === 1) {
        throw sdkRejected(
          'The last remaining scene cannot be deleted.',
          'A Live Set always keeps at least one scene.',
        );
      }
      this.#song.scenes.splice(at, 1);
      for (const track of this.#song.tracks) track.clipSlots.splice(at, 1);
    });
  }

  async setSceneName(id: SceneId, name: string): Promise<SceneInfo> {
    return this.#mutate(() => {
      const scene = this.#resolveReference(
        id,
        'scene',
        (identity) => this.#findScene(identity),
        'scene',
      );
      scene.name = name;
      this.#chargeProperties(1);
      return this.#sceneInfo(scene);
    }, 0);
  }

  async deleteCuePoint(id: CuePointId): Promise<void> {
    return this.#mutate(() => {
      const cuePoint = this.#resolveCuePoint(id);
      this.#song.cuePoints.splice(this.#song.cuePoints.indexOf(cuePoint), 1);
    });
  }

  async deleteDevice(id: DeviceId): Promise<void> {
    return this.#mutate(() => {
      const { device, siblings } = this.#resolveDevice(id);
      siblings.splice(siblings.indexOf(device), 1);
    });
  }

  async duplicateDevice(id: DeviceId): Promise<DeviceSummary> {
    return this.#mutate(() => {
      const { device, siblings } = this.#resolveDevice(id);
      if (isInstrumentModel(device)) {
        // Proven in Live 12.4.25 (Operator): the host refuses and reports only this.
        throw sdkRejected('Failed to duplicate device');
      }
      const copy = copyWithFreshIdentity(device);
      siblings.splice(siblings.indexOf(device) + 1, 0, copy);
      return this.#deviceSummary(copy, false, 0);
    });
  }

  async createMidiClip(id: ClipSlotId, lengthBeats: number): Promise<ClipInfo> {
    return this.#mutate(() => {
      const { trackIndex, slotIndex, slot } = this.#resolveSlot(id);
      const track = this.#song.tracks[trackIndex];
      if (track === undefined) {
        throw staleReference(id);
      }
      if (track.kind !== 'midi') {
        throw wrongType(id, 'MIDI track clip slot');
      }
      if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
        throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
      }
      if (slot.clip !== null) {
        throw sdkRejected(
          `Clip slot "${id}" is already occupied.`,
          'Pick an empty slot or clear it first.',
        );
      }
      const clip: ClipModel = {
        isMidi: true,
        name: 'MIDI Clip',
        startTime: 0,
        duration: lengthBeats,
        looping: true,
        loopStart: 0,
        loopEnd: lengthBeats,
        endMarker: lengthBeats,
        color: 0,
        muted: false,
        notes: [],
      };
      slot.clip = clip;
      return this.#clipInfo('session', clip, slot, slotIndex);
    });
  }

  async setClipProps(id: ClipId, props: ClipPropsPatch): Promise<ClipInfo> {
    // Proven in Live 12.4.25: one call writing name, muted and looping was ONE undo step
    // (unlike track properties, which are one step each). So a call charges one step for
    // all the properties it writes, and none when it writes nothing.
    return this.#mutate(() => {
      const { clip, location, slotId, sceneIndex } = this.#resolveClipWithLocation(id);
      if (Object.keys(props).length > 0) assertValidClipProps(props);
      this.#chargeProperties(
        [props.name, props.color, props.muted, props.looping].some((v) => v !== undefined) ? 1 : 0,
      );
      if (props.name !== undefined) clip.name = props.name;
      if (props.color !== undefined) clip.color = props.color;
      if (props.muted !== undefined) clip.muted = props.muted;
      if (props.looping !== undefined) {
        clip.looping = props.looping;
        // SDK rule: enabling looping on an unwarped audio clip also enables warping.
        if (props.looping && !clip.isMidi && clip.warping !== true) clip.warping = true;
      }
      if (location === 'session') {
        if (slotId === undefined || sceneIndex === undefined) {
          throw badInput('A resolved Session clip is missing its slot or scene metadata.');
        }
        return this.#clipInfo('session', clip, this.#resolveSlot(slotId).slot, sceneIndex);
      }
      return this.#clipInfo('arrangement', clip);
    }, 0);
  }

  async deleteTrack(id: TrackId): Promise<void> {
    return this.#mutate(() => {
      const { index } = this.#resolveTrack(id);
      this.#song.tracks.splice(index, 1);
    });
  }

  async deleteClip(id: ClipId): Promise<void> {
    return this.#mutate(() => {
      const target = this.#resolveClipForDelete(id);
      if (target.kind === 'session') {
        // Empties the slot (the slot remains and then reports empty).
        target.slot.clip = null;
      } else {
        target.clips.splice(target.index, 1);
      }
    });
  }

  async createArrangementMidiClip(
    id: TrackId,
    startBeat: number,
    lengthBeats: number,
  ): Promise<ClipInfo> {
    return this.#mutate(() => {
      const { track } = this.#resolveTrack(id);
      if (track.kind !== 'midi') {
        throw wrongType(id, 'MIDI track');
      }
      if (!(startBeat >= 0) || !Number.isFinite(startBeat)) {
        throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
      }
      if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
        throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
      }
      const clip: ClipModel = {
        isMidi: true,
        name: 'MIDI Clip',
        startTime: startBeat,
        duration: lengthBeats,
        looping: false,
        loopStart: startBeat,
        loopEnd: startBeat + lengthBeats,
        endMarker: startBeat + lengthBeats,
        color: 0,
        muted: false,
        notes: [],
      };
      track.arrangementClips.push(clip);
      return this.#clipInfo('arrangement', clip);
    });
  }

  async createTakeLane(id: TrackId, name?: string): Promise<TakeLaneInfo> {
    // A name is a second SDK write (create, then rename), so it is two undo steps, and it
    // cannot join an outer transaction because the rename needs the creator's result.
    if (name !== undefined && this.#txDepth > 0) {
      throw badInput(
        'A take lane name depends on the asynchronous creator result and cannot share this transaction.',
        'Create the take lane first, then set its name in a second transaction.',
      );
    }
    return this.#mutate(
      () => {
        const { track } = this.#resolveTrack(id);
        const lanes = (track.takeLanes ??= []);
        const lane: TakeLaneModel = { name: name ?? `Take ${String(lanes.length + 1)}`, clips: [] };
        this.#identity(lane);
        lanes.push(lane);
        return this.#takeLaneInfo(track, lane, lanes.length - 1);
      },
      name === undefined ? 1 : 2,
    );
  }

  async setTakeLaneName(id: TakeLaneId, name: string): Promise<TakeLaneInfo> {
    return this.#mutate(() => {
      const { track, lane, laneIndex } = this.#resolveTakeLane(id);
      lane.name = name;
      this.#chargeProperties(1);
      return this.#takeLaneInfo(track, lane, laneIndex);
    }, 0);
  }

  async createTakeLaneMidiClip(
    id: TakeLaneId,
    startBeat: number,
    lengthBeats: number,
  ): Promise<ArrangementClipInfo> {
    return this.#mutate(() => {
      const { track, lane } = this.#resolveTakeLane(id);
      if (track.kind !== 'midi') throw wrongType(id, 'take lane of a MIDI track');
      if (!(startBeat >= 0) || !Number.isFinite(startBeat)) {
        throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
      }
      if (!Number.isFinite(lengthBeats) || !(lengthBeats > 0)) {
        throw badInput(`Clip length ${String(lengthBeats)} must be a finite number > 0.`);
      }
      const clip: ClipModel = {
        isMidi: true,
        name: 'MIDI Clip',
        startTime: startBeat,
        duration: lengthBeats,
        looping: false,
        loopStart: startBeat,
        loopEnd: startBeat + lengthBeats,
        endMarker: startBeat + lengthBeats,
        color: 0,
        muted: false,
        notes: [],
      };
      lane.clips.push(clip);
      return this.#laneClipInfo(clip);
    });
  }

  async createTakeLaneAudioClip(
    id: TakeLaneId,
    args: CreateAudioClipArgs,
  ): Promise<ArrangementClipInfo> {
    return this.#mutate(() => {
      const { track, lane } = this.#resolveTakeLane(id);
      if (track.kind !== 'audio') throw wrongType(id, 'take lane of an audio track');
      assertValidAudioClipArgs(args);
      this.#assertFileExists(args.filePath);
      const natural = this.#audioLength(args.filePath);
      const requested = args.duration ?? natural;
      const duration =
        args.loopSettings?.looping === true ? requested : Math.min(requested, natural);
      const clip = this.#newAudioClip(args.filePath, args.startTime, duration, args);
      lane.clips.push(clip);
      return this.#laneClipInfo(clip);
    });
  }

  /** The Arrangement-clip info of a clip just created on a take lane. */
  #laneClipInfo(clip: ClipModel): ArrangementClipInfo {
    return this.#clipInfo('arrangement', clip);
  }

  async createArrangementAudioClip(id: TrackId, args: CreateAudioClipArgs): Promise<ClipInfo> {
    return this.#mutate(() => {
      const { track } = this.#resolveTrack(id);
      if (track.kind !== 'audio') {
        throw wrongType(id, 'audio track');
      }
      assertValidAudioClipArgs(args);
      this.#assertFileExists(args.filePath);
      // The SDK caps the duration of a clip that does not loop at the sample's natural
      // length; a looping clip may be longer (the loop repeats the sample).
      const natural = this.#audioLength(args.filePath);
      const requested = args.duration ?? natural;
      const duration =
        args.loopSettings?.looping === true ? requested : Math.min(requested, natural);
      const clip = this.#newAudioClip(args.filePath, args.startTime, duration, args);
      track.arrangementClips.push(clip);
      return this.#clipInfo('arrangement', clip);
    });
  }

  async createSessionAudioClip(
    id: ClipSlotId,
    args: CreateSessionAudioClipArgs,
  ): Promise<ClipInfo> {
    return this.#mutate(() => {
      const { trackIndex, slotIndex, slot } = this.#resolveSlot(id);
      const track = this.#song.tracks[trackIndex];
      if (track === undefined) {
        throw staleReference(id);
      }
      if (track.kind !== 'audio') {
        throw wrongType(id, 'audio track clip slot');
      }
      assertValidAudioClipArgs(args);
      this.#assertFileExists(args.filePath);
      if (slot.clip !== null) {
        throw sdkRejected(
          `Clip slot "${id}" is already occupied.`,
          'Pick an empty slot or clear it first.',
        );
      }
      const clip = this.#newAudioClip(args.filePath, 0, this.#audioLength(args.filePath), args);
      slot.clip = clip;
      return this.#clipInfo('session', clip, slot, slotIndex);
    });
  }

  async setAudioWarp(id: ClipId, patch: AudioWarpPatch): Promise<ClipInfo> {
    // Modelled as one undo step per call, like setClipProps (proven for clip properties in
    // Live 12.4.25); NOT measured for the two warp setters.
    return this.#mutate(() => {
      const { clip, location, slotId, sceneIndex } = this.#resolveClipWithLocation(id);
      if (clip.isMidi) {
        throw wrongType(id, 'audio clip');
      }
      assertValidAudioWarpPatch(patch);
      this.#chargeProperties(1);
      if (patch.warping !== undefined) clip.warping = patch.warping;
      if (patch.warpMode !== undefined) clip.warpMode = patch.warpMode;
      if (location === 'session') {
        if (slotId === undefined || sceneIndex === undefined) {
          throw badInput('A resolved Session clip is missing its slot or scene metadata.');
        }
        return this.#clipInfo('session', clip, this.#resolveSlot(slotId).slot, sceneIndex);
      }
      return this.#clipInfo('arrangement', clip);
    }, 0);
  }

  async importIntoProject(filePath: string): Promise<ImportResult> {
    // A file copy: no undo step, nothing in the Set changes, like renderTrack.
    const sourcePath = this.checkAudioFile(filePath);
    // The adapter refuses an import inside a transaction (it would deadlock the write queue);
    // the fake does the same so a handler that did it fails here too.
    if (this.#txDepth > 0) {
      throw badInput(
        'A file import cannot run inside a transaction or batch.',
        'Call the import on its own, then use the imported path.',
      );
    }
    if (this.#unimportableFiles.has(filePath)) {
      throw sdkRejected(`Live did not import "${filePath}" into the project folder.`);
    }
    return Promise.resolve({
      sourcePath,
      importedPath: `${FAKE_PROJECT_DIR}/Samples/Imported/${pathBasename(filePath)}`,
    });
  }

  /**
   * Install the audio the fake "renders" for a track, so `analyzeTrackLoudness` measures a
   * known buffer. Pass `null` to go back to the default (a 1 kHz sine at amplitude 0.5,
   * 48 kHz, mono, as long as the requested range at the Set tempo, capped at 10 s).
   */
  setRenderAudio(trackId: TrackId, audio: DecodedAudio | null): void {
    const { track } = this.#resolveTrack(trackId);
    if (audio === null) this.#renderAudio.delete(track.name);
    else this.#renderAudio.set(track.name, audio);
  }

  /** Paths of the rendered temp files `analyzeTrackLoudness` has deleted, in order. */
  get deletedRenderPaths(): readonly string[] {
    return this.#deletedRenders;
  }

  /**
   * Make this path pass `checkAudioFile` (the host cannot stat it) but be refused by
   * `loadSample` with SDK_REJECTED, as Live refused a missing file in the regression run.
   */
  markFileUnloadable(filePath: string): void {
    this.#unloadableFiles.add(filePath);
  }

  /**
   * Make `importIntoProject` refuse this path with SDK_REJECTED while everything else still
   * opens it, as Live 12.4.25 does for a file outside Ableton's extension folders.
   */
  markFileUnimportable(filePath: string): void {
    this.#unimportableFiles.add(filePath);
  }

  /** Make `importIntoProject` and the audio clip creators refuse this path as missing. */
  markFileMissing(filePath: string): void {
    this.#missingFiles.add(filePath);
  }

  /** The natural length in beats of an audio file the fake "reads" (default 4). */
  setAudioFileLength(filePath: string, beats: number): void {
    this.#audioLengths.set(filePath, beats);
  }

  #assertFileExists(filePath: string): void {
    // The real adapter stats the file (file-path.ts); the fake has no disk, so a test marks
    // a path missing explicitly. Same code, same hint.
    if (this.#missingFiles.has(filePath)) {
      throw badInput(
        `No file exists at "${filePath}".`,
        'Check the path; the file must exist on the machine running Live.',
      );
    }
  }

  #audioLength(filePath: string): number {
    return this.#audioLengths.get(filePath) ?? 4;
  }

  #newAudioClip(
    filePath: string,
    startTime: number,
    duration: number,
    args: {
      readonly isWarped?: boolean;
      readonly loopSettings?: ClipLoopSettingsDTO;
    },
  ): ClipModel {
    const loop = args.loopSettings;
    // A looping audio clip is always warped in Live (an SDK rule the fake keeps).
    const warping = loop?.looping === true ? true : (args.isWarped ?? false);
    return {
      isMidi: false,
      name: pathBasename(filePath).replace(/\.[^.]*$/, ''),
      startTime,
      duration,
      looping: loop?.looping ?? false,
      loopStart: loop?.loopStart ?? 0,
      loopEnd: loop?.loopEnd ?? duration,
      endMarker: loop?.endMarker ?? duration,
      ...(loop === undefined ? {} : { startMarker: loop.startMarker }),
      color: 0,
      muted: false,
      notes: [],
      filePath,
      warping,
      warpMode: 'beats',
    };
  }

  async clearClipsInRange(id: TrackId, startBeat: number, endBeat: number): Promise<void> {
    return this.#mutate(() => {
      const { track } = this.#resolveTrack(id);
      if (!(startBeat >= 0) || !Number.isFinite(startBeat)) {
        throw badInput(`startBeat ${String(startBeat)} must be a non-negative number.`);
      }
      if (!Number.isFinite(endBeat) || !(endBeat > startBeat)) {
        throw badInput(
          `endBeat ${String(endBeat)} must be greater than startBeat ${String(startBeat)}.`,
        );
      }
      // Clips fully inside [startBeat, endBeat) are removed; clips overlapping a
      // boundary are TRUNCATED to the part outside the range (mirroring the SDK's
      // clearClipsInRange, which truncates rather than deletes boundary clips).
      track.arrangementClips = clearRange(track.arrangementClips, startBeat, endBeat);
    });
  }

  async createCuePoint(beat: number, name?: string): Promise<CuePointInfo> {
    // A name is a second SDK write (create, then rename), so it is two undo steps, and it
    // cannot join an outer transaction because the rename needs the creator's result.
    if (name !== undefined && this.#txDepth > 0) {
      throw badInput(
        'A cue point name depends on the asynchronous creator result and cannot share this transaction.',
        'Create the cue point first, then set its name in a second transaction.',
      );
    }
    return this.#mutate(
      () => {
        if (!Number.isFinite(beat) || beat < 0) {
          throw badInput(`Cue point beat ${String(beat)} must be a non-negative number.`);
        }
        // Proven in Live 13.0b32: one cue point per position, a second one is refused.
        if (this.#song.cuePoints.some((cue) => cue.time === beat)) {
          throw sdkRejected('Live refused the change: Failed to create cue point');
        }
        const created: CuePointModel = { time: beat, name: name ?? '' };
        this.#identity(created);
        // Kept in creation order on purpose: ordering by time is listCuePoints' job (the
        // adapter reads Live's cue points the same way), so a test cannot pass without it.
        this.#song.cuePoints.push(created);
        return this.#cuePointInfo(created);
      },
      name === undefined ? 1 : 2,
    );
  }

  async setCuePointName(id: CuePointId, name: string): Promise<CuePointInfo> {
    return this.#mutate(() => {
      const cuePoint = this.#resolveCuePoint(id);
      cuePoint.name = name;
      this.#chargeProperties(1);
      return this.#cuePointInfo(cuePoint);
    }, 0);
  }

  async setParam(id: ParamId, value: number): Promise<DeviceParamInfo> {
    return this.#mutate(() => {
      const { param } = this.#resolveParam(id);
      if (!Number.isFinite(value) || value < param.min || value > param.max) {
        throw badInput(
          `Value ${String(value)} is outside the parameter range ${String(param.min)}..${String(param.max)}.`,
        );
      }
      param.value = value;
      return this.#paramInfo(param);
    });
  }

  async insertDevice(id: TrackId, deviceName: string, index: number): Promise<DeviceInfo> {
    return this.#mutate(() => {
      const { track, role } = this.#resolveAnyTrack(id);
      if (!Number.isInteger(index) || index < 0) {
        throw badInput(`Device index ${String(index)} must be a non-negative integer.`);
      }
      if (INSTRUMENT_DEVICE_NAMES.has(deviceName) && (role !== 'track' || track.kind !== 'midi')) {
        throw wrongType(
          id,
          'MIDI track',
          `"${deviceName}" is an instrument; Live loads instruments only on a MIDI track.`,
        );
      }
      if (INSTRUMENT_DEVICE_NAMES.has(deviceName) && track.devices.some(isInstrumentModel)) {
        // Proven in Live 12.4.25: a MIDI track holds one instrument; the host's message is this.
        throw sdkRejected('Failed to insert device');
      }
      if (index > track.devices.length) {
        // Live's behaviour for an index past the end is not measured; the fake refuses
        // instead of clamping so a caller that relies on clamping is found here.
        throw badInput(
          `Device index ${String(index)} is past the end of the track, which has ${String(track.devices.length)} device(s).`,
          `Use an index from 0 to ${String(track.devices.length)}.`,
        );
      }
      const makeParams = KNOWN_BUILTIN_DEVICES.get(deviceName);
      if (makeParams === undefined) {
        throw sdkRejected(
          `"${deviceName}" is not a known built-in Live device.`,
          'Use a built-in Live device name (e.g. "Reverb", "EQ Eight"); third-party / VST is not supported.',
        );
      }
      const device = makeBuiltinDevice(deviceName, makeParams);
      track.devices.splice(index, 0, device);
      return this.#deviceInfo(device);
    });
  }

  async insertChain(id: DeviceId, index: number): Promise<ChainSummary> {
    return this.#mutate(() => {
      const { device } = this.#resolveDevice(id);
      if (device.chains === undefined) {
        throw wrongType(id, 'rack');
      }
      if (!Number.isInteger(index) || index < 0 || index > device.chains.length) {
        throw badInput(
          `Chain index ${String(index)} must be an integer from 0 to ${String(device.chains.length)}.`,
        );
      }
      // The note Live gives a new Drum Rack chain is not measured; the fake picks the next
      // pad from C1 so two new chains never collide until a caller sets them.
      const drum = deviceTypeOf(device) === 'drum-rack';
      const chain = makeChain([], drum ? 36 + device.chains.length : undefined);
      device.chains.splice(index, 0, chain);
      return this.#chainSummary(chain, index, 1);
    });
  }

  async setChainReceivingNote(id: ChainId, note: number): Promise<ChainSummary> {
    return this.#mutate(() => {
      const { chain, rack } = this.#resolveChain(id);
      if (deviceTypeOf(rack) !== 'drum-rack') {
        throw wrongType(id, 'Drum Rack chain');
      }
      assertValidReceivingNote(note);
      chain.receivingNote = note;
      return this.#chainSummary(chain, rack.chains!.indexOf(chain), 1);
    });
  }

  checkAudioFile(filePath: string): string {
    assertAudioFilePath(filePath);
    this.#assertFileExists(filePath);
    // The adapter returns the path normalised for the host; on Windows a drive path gets
    // backslashes. The fake does the same so a caller that keys on the input spelling fails.
    return /^[A-Za-z]:[\\/]/.test(filePath) ? filePath.replace(/\//g, '\\') : filePath;
  }

  async loadSample(id: DeviceId, filePath: string): Promise<DeviceSummary> {
    return this.#mutate(() => {
      const { device } = this.#resolveDevice(id);
      if (deviceTypeOf(device) !== 'simpler') {
        throw wrongType(id, 'Simpler');
      }
      this.checkAudioFile(filePath);
      if (this.#unloadableFiles.has(filePath)) {
        // Proven in Live 12.4.25 for a missing file the host could not stat: the Simpler
        // exists, the sample is refused with this message.
        throw sdkRejected('Failed to insert device');
      }
      device.samplePath = filePath;
      return this.#deviceSummary(device, false, 0);
    });
  }

  async insertChainDevice(id: ChainId, deviceName: string, index: number): Promise<DeviceInfo> {
    return this.#mutate(() => {
      const { chain, track, role } = this.#resolveChain(id);
      if (!Number.isInteger(index) || index < 0) {
        throw badInput(`Device index ${String(index)} must be a non-negative integer.`);
      }
      if (INSTRUMENT_DEVICE_NAMES.has(deviceName) && (role !== 'track' || track.kind !== 'midi')) {
        throw wrongType(
          id,
          'chain of a rack on a MIDI track',
          `"${deviceName}" is an instrument; Live loads instruments only into chains of a rack on a MIDI track.`,
        );
      }
      if (index > chain.devices.length) {
        throw badInput(
          `Device index ${String(index)} is past the end of the chain, which has ${String(chain.devices.length)} device(s).`,
          `Use an index from 0 to ${String(chain.devices.length)}.`,
        );
      }
      if (INSTRUMENT_DEVICE_NAMES.has(deviceName) && chain.devices.some(isInstrumentModel)) {
        // Proven in Live 12.4.25b2 (2026-11-27): a rack chain holds one instrument, as a MIDI
        // track does; an Operator after or before a pad's Simpler got this message. Live also
        // refuses an audio effect before the instrument; the fake does not model that order.
        throw sdkRejected('Failed to insert device');
      }
      const makeParams = KNOWN_BUILTIN_DEVICES.get(deviceName);
      if (makeParams === undefined) {
        throw sdkRejected(
          `"${deviceName}" is not a known built-in Live device.`,
          'Use a built-in Live device name (e.g. "Reverb", "Simpler"); third-party / VST is not supported.',
        );
      }
      const device = makeBuiltinDevice(deviceName, makeParams);
      chain.devices.splice(index, 0, device);
      return this.#deviceInfo(device);
    });
  }

  async renderTrack(id: TrackId, startBeat: number, endBeat: number): Promise<RenderResult> {
    // A render produces a file; it does not change the Set, so it does NOT open an
    // undo step and is not wrapped in the transaction machinery. It still returns a
    // Promise to mirror the async SDK `renderPreFxAudio`.
    const { track } = this.#resolveTrack(id);
    if (track.kind !== 'audio') {
      throw wrongType(
        id,
        'audio track',
        'renderPreFxAudio renders audio tracks only; this is not an audio track.',
      );
    }
    if (!Number.isFinite(startBeat) || startBeat < 0) {
      throw badInput(`startBeat ${String(startBeat)} must be a finite non-negative number.`);
    }
    if (!Number.isFinite(endBeat) || !(endBeat > startBeat)) {
      throw badInput(
        `endBeat ${String(endBeat)} must be greater than startBeat ${String(startBeat)}.`,
      );
    }
    // Deterministic stand-in for the WAV path the host writes to its temp directory.
    const safeName = track.name.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const path = `/tmp/loophole/render/${safeName}_${String(startBeat)}-${String(endBeat)}.wav`;
    return Promise.resolve({ path, track: track.name });
  }

  recordSelection(input: SelectionRecordInput): StoredSelection {
    return this.#selections.record(input);
  }

  peekSelection(): StoredSelection | null {
    return this.#selections.peek();
  }

  async analyzeTrackLoudness(
    id: TrackId,
    startBeat: number,
    endBeat: number,
  ): Promise<TrackLoudnessInfo> {
    // Same refusals as renderTrack (they run first, so nothing is "rendered" for a MIDI track).
    const render = await this.renderTrack(id, startBeat, endBeat);
    const durationSeconds = Math.min(10, ((endBeat - startBeat) * 60) / this.#song.tempo);
    return measureRenderedTrack(
      render,
      () => Promise.resolve(this.#renderAudio.get(render.track) ?? defaultSine(durationSeconds)),
      (path) => {
        this.#deletedRenders.push(path);
        return Promise.resolve();
      },
    );
  }

  // --- transaction (one call = one undo, with rollback) ---

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#transactionSnapshot !== null) {
      throw badInput(
        'A transaction is already in progress.',
        'Do not nest transaction calls; return Promise.all([...]) instead.',
      );
    }
    // The SDK contract: the callback is SYNCHRONOUS and returns a Promise (typically
    // Promise.all([...])). An `async` callback is the most common misuse (you cannot
    // `await` inside withinTransaction), so reject it before running anything.
    if (isAsyncFunction(fn)) {
      throw badInput(
        'transaction callback must be synchronous (not async).',
        'Make the callback synchronous and return Promise.all([...]) of your mutations.',
      );
    }

    // Snapshot the whole song so any rejection rolls back to one consistent state.
    const snapshot = cloneSong(this.#song);
    const stepsAtStart = this.#undoSteps;
    this.#txGroupedWrites = 0;
    this.#txPropertyWrites = 0;
    this.#transactionSnapshot = snapshot;
    this.#txDepth += 1;

    // Like the adapter, the depth is raised only while the SYNCHRONOUS callback runs and
    // lowered as soon as it returns. A mutation initiated after an await inside the
    // callback therefore runs at depth 0 and counts as its own undo step, which is what
    // happens in Live (it escapes `withinTransaction`). The snapshot is kept until the
    // returned promise settles so a rejection still rolls everything back.
    let result: Promise<T>;
    try {
      const returned = fn();
      if (!isThenable(returned)) {
        throw badInput(
          'transaction callback must return a Promise.',
          'Make the callback synchronous and return Promise.all([...]) of your mutations.',
        );
      }
      result = returned;
    } catch (error) {
      // The callback threw, or returned a non-Promise. Nothing was awaited, but a
      // synchronous callback may already have mutated state, so roll back to keep
      // one call = one undo. The aborted transaction commits no undo step.
      this.#song = cloneSong(snapshot);
      this.#transactionSnapshot = null;
      this.#undoSteps = stepsAtStart;
      throw error;
    } finally {
      this.#txDepth -= 1;
    }

    try {
      const value = await result;
      this.#transactionSnapshot = null;
      // The whole group is ONE user-facing undo step, except that a group holding only
      // track property writes has no grouped write to share a step: each property write
      // already charged its own, so the group adds none (an unverified reading; the
      // proven fact is that name plus mute in one withinTransaction became two steps).
      const onlyPropertyWrites = this.#txPropertyWrites > 0 && this.#txGroupedWrites === 0;
      if (!onlyPropertyWrites) this.#undoSteps += 1;
      return value;
    } catch (error) {
      this.#song = cloneSong(snapshot);
      this.#transactionSnapshot = null;
      // A rolled-back group commits no undo step, including steps its writes charged.
      this.#undoSteps = stepsAtStart;
      throw error;
    }
  }

  /**
   * Run one mutation body. Outside a transaction this IS its own undo step (so it
   * increments {@link FakeLiveBridge.transactionCount} by one); inside a transaction
   * it just runs and the surrounding {@link FakeLiveBridge.transaction} owns the one
   * undo step and the rollback. The async signature mirrors the SDK's
   * Promise-returning mutators even though the fake resolves synchronously.
   */
  /**
   * Charge undo steps for synchronous property writes, standalone or inside a
   * transaction. Proven in Live 12.4.25: track properties cost one step each (name plus
   * mute was two), a clip property call is one step, a mixer call is one step, and a
   * named cue point create is two. Scene name, cue point rename and tempo are single
   * properties, so one step each. Callers pass the step count for the call. A mutation
   * that calls this passes 0 standalone steps to {@link FakeLiveBridge.#mutate}.
   */
  #chargeProperties(written: number): void {
    this.#undoSteps += written;
    if (this.#txDepth > 0) this.#txPropertyWrites += written;
  }

  async #mutate<T>(body: () => T, standaloneSteps = 1): Promise<T> {
    const standalone = this.#txDepth === 0;
    const value = body();
    if (!standalone && standaloneSteps > 0) this.#txGroupedWrites += 1;
    if (standalone) {
      // A standalone mutation is its own undo step (the SDK wraps each sync setter /
      // structural op in its own withinTransaction). A body that charges its own steps
      // passes 0 here.
      this.#undoSteps += standaloneSteps;
    }
    return value;
  }

  // --- DTO builders ---

  #trackRef(track: TrackModel, role: TrackRole): TrackRef {
    return {
      id: this.#referenceFor('track', track),
      name: track.name,
      type: track.kind,
      role,
    };
  }

  /** A track's full mixer as the DTO, with each send naming the return it feeds. */
  #mixerInfo(track: TrackModel, role: TrackRole): TrackMixerInfo {
    const returns = this.#song.returnTracks;
    const feeds = mapSendsToReturns({
      role,
      sendCount: track.mixer.sends.length,
      returnCount: returns.length,
      ownReturnIndex: returns.indexOf(track),
    });
    const sends: MixerSendInfo[] = track.mixer.sends.map((send, sendIndex) => {
      const returnIndex = feeds[sendIndex];
      const target =
        returnIndex === null || returnIndex === undefined ? undefined : returns[returnIndex];
      return {
        ...this.#paramInfo(send),
        sendIndex,
        returnTrackId: target === undefined ? null : this.#referenceFor('track', target),
        returnTrackName: target === undefined ? null : target.name,
      };
    });
    return {
      trackId: this.#referenceFor('track', track),
      name: track.name,
      role,
      volume: this.#paramInfo(track.mixer.volume),
      panning: this.#paramInfo(track.mixer.panning),
      sends,
    };
  }

  #trackInfo(track: TrackModel, role: TrackRole): TrackInfo {
    const mixer: MixerInfo = {
      volume: track.mixer.volume.value,
      panning: track.mixer.panning.value,
      sendCount: track.mixer.sends.length,
    };
    const soloActive = this.#song.tracks.some((t) => t.solo);
    return {
      id: this.#referenceFor('track', track),
      kind: track.kind,
      role,
      name: track.name,
      mute: track.mute,
      solo: track.solo,
      mutedViaSolo: soloActive && !track.solo && !track.mute,
      arm: track.arm,
      clipSlotCount: track.clipSlots.length,
      arrangementClipCount: track.arrangementClips.length,
      deviceCount: track.devices.length,
      mixer,
    };
  }

  #clipInfo(
    location: 'session',
    clip: ClipModel,
    slot: ClipSlotModel,
    sceneIndex: number,
  ): SessionClipInfo;
  #clipInfo(location: 'arrangement', clip: ClipModel): ArrangementClipInfo;
  #clipInfo(
    location: ClipLocation,
    clip: ClipModel,
    slot?: ClipSlotModel,
    sceneIndex?: number,
  ): ClipInfo {
    const base = {
      id: this.#referenceFor('clip', clip),
      isMidi: clip.isMidi,
      kind: clip.isMidi ? ('midi' as const) : ('audio' as const),
      name: clip.name,
      startTime: clip.startTime,
      endTime: clip.startTime + clip.duration,
      duration: clip.duration,
      looping: clip.looping,
      loopStart: clip.loopStart,
      loopEnd: clip.loopEnd,
      endMarker: clip.endMarker,
      startMarker: clip.startMarker ?? 0,
      color: clip.color,
      muted: clip.muted,
    };
    const withFile = clip.isMidi
      ? base
      : {
          ...base,
          warping: clip.warping ?? false,
          warpMode: clip.warpMode ?? ('beats' as const),
          warpMarkerCount: clip.warpMarkers?.length ?? 0,
          ...(clip.filePath === undefined ? {} : { filePath: clip.filePath }),
        };
    if (location === 'session') {
      if (slot === undefined || sceneIndex === undefined) {
        throw badInput('A populated Session clip requires a clip-slot reference and scene index.');
      }
      return {
        ...withFile,
        location: 'session',
        slotId: this.#referenceFor('clip-slot', slot),
        sceneIndex,
      };
    }
    return { ...withFile, location: 'arrangement' };
  }

  /** An empty Session clip slot, reported so the model can see where to create a clip. */
  #emptySlotInfo(slot: ClipSlotModel, sceneIndex: number): ClipInfo {
    const slotId = this.#referenceFor('clip-slot', slot);
    return {
      id: slotId,
      isMidi: false,
      kind: 'empty',
      location: 'session',
      slotId,
      sceneIndex,
      name: '',
      startTime: 0,
      endTime: 0,
      duration: 0,
      looping: false,
      loopStart: 0,
      loopEnd: 0,
      endMarker: 0,
      startMarker: 0,
      color: 0,
      muted: false,
    };
  }

  #paramInfo(param: ParamModel): DeviceParamInfo {
    return {
      id: this.#referenceFor('parameter', param),
      name: param.name,
      min: param.min,
      max: param.max,
      isQuantized: param.isQuantized,
      defaultValue: param.defaultValue,
      value: param.value,
      ...(param.valueItems === undefined ? {} : { valueItems: [...param.valueItems] }),
    };
  }

  #deviceInfo(device: DeviceModel): DeviceInfo {
    return {
      id: this.#referenceFor('device', device),
      name: device.name,
      type: deviceTypeOf(device),
      parameters: device.parameters.map((param) => this.#paramInfo(param)),
      ...(deviceTypeOf(device) === 'simpler' ? { samplePath: device.samplePath ?? null } : {}),
    };
  }

  #sceneInfo(scene: SceneModel): SceneInfo {
    // Shaped like the SDK 1.0.0-beta.1 getters in Live 12.4.25: tempo is -1 for a scene with
    // no tempo of its own, and the signature members are BigInt (-1n when unset). SDK beta.2
    // returns numbers there; BigInt stays here so the converter keeps a test. The core
    // converter is the same one the real adapter uses.
    return sceneInfoFromSdk(
      this.#referenceFor('scene', scene),
      scene.name,
      scene.tempo ?? -1,
      BigInt(scene.signatureNumerator),
      BigInt(scene.signatureDenominator),
    );
  }

  #cuePointInfo(cuePoint: CuePointModel): CuePointInfo {
    return {
      id: this.#referenceFor('cue-point', cuePoint),
      time: cuePoint.time,
      name: cuePoint.name,
    };
  }

  static #emptyTrack(
    kind: TrackKind,
    name: string,
    sendCount: number,
    sceneCount: number,
  ): TrackModel {
    return {
      kind,
      name,
      mute: false,
      solo: false,
      arm: false,
      clipSlots: Array.from({ length: Math.max(1, sceneCount) }, () => ({ clip: null })),
      arrangementClips: [],
      devices: [],
      mixer: makeMixer(0.85, 0.5, sendCount),
    };
  }
}

/**
 * A deep copy of a model object whose every nested object has a fresh private identity,
 * so a duplicate gets its own references and a stale reference to the original never
 * resolves to the copy.
 */
function copyWithFreshIdentity<T>(model: T): T {
  const copy = structuredClone(model);
  const strip = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) {
      value.forEach(strip);
      return;
    }
    const record = value as Record<string, unknown>;
    delete record.identity;
    Object.values(record).forEach(strip);
  };
  strip(copy);
  return copy;
}

/**
 * Make scenes and clip slots agree: a Live Set has one clip slot per scene on every
 * regular track. A fixture that lists fewer slots than scenes gets empty slots, and one
 * that lists more slots than scenes gets numbered scenes, so scene operations can keep
 * the two in step.
 */
function alignScenesAndSlots(song: SongModel): void {
  const target = Math.max(
    song.scenes.length,
    ...song.tracks.map((track) => track.clipSlots.length),
  );
  while (song.scenes.length < target) {
    song.scenes.push({
      name: `Scene ${String(song.scenes.length + 1)}`,
      tempo: null,
      signatureNumerator: 4,
      signatureDenominator: 4,
    });
  }
  for (const track of song.tracks) {
    while (track.clipSlots.length < target) track.clipSlots.push({ clip: null });
  }
}

/**
 * Apply `Track.clearClipsInRange(start, end)` semantics to an arrangement clip list:
 * clips fully inside `[start, end)` are removed, clips that overlap a boundary are
 * TRUNCATED to the part outside the range, and clips fully outside are kept as-is.
 * The geometry fields (`startTime` / `duration` / `loopStart` / `loopEnd` /
 * `endMarker`) are adjusted to the surviving region. Returns a fresh array; clips it
 * keeps unchanged are returned by reference, truncated clips are new objects.
 *
 * A clip that spans the whole range (starts before `start` and ends after `end`) is
 * SPLIT, as Live 12.4.25 does (proven: clearing 4..8 of a 0..16 clip left 0..4 with the
 * old reference and 8..16 as a new clip with a new reference). The head keeps the clip's
 * identity; the tail is a copy with a fresh identity.
 */
function clearRange(clips: readonly ClipModel[], start: number, end: number): ClipModel[] {
  const out: ClipModel[] = [];
  for (const clip of clips) {
    const clipStart = clip.startTime;
    const clipEnd = clip.startTime + clip.duration;
    const fullyOutside = clipEnd <= start || clipStart >= end;
    if (fullyOutside) {
      out.push(clip);
      continue;
    }
    const fullyInside = clipStart >= start && clipEnd <= end;
    if (fullyInside) {
      continue;
    }
    if (clipStart < start && clipEnd > end) {
      // Spans the whole range: split. The head is the original clip (same identity), the
      // tail a new clip starting at `end`.
      out.push({
        ...clip,
        duration: start - clipStart,
        loopEnd: start,
        endMarker: start,
      });
      const { identity: _identity, ...rest } = clip;
      out.push({
        ...rest,
        notes: structuredClone(clip.notes),
        startTime: end,
        duration: clipEnd - end,
        loopStart: end,
        loopEnd: clipEnd,
        endMarker: clipEnd,
      });
      continue;
    }
    // Overlaps one boundary: truncate to the surviving region.
    let newStart = clipStart;
    let newEnd = clipEnd;
    if (clipStart < start) {
      // Keep the head before `start`.
      newEnd = start;
    } else {
      // clipStart is inside the range, so keep the tail after `end`.
      newStart = end;
    }
    const newDuration = newEnd - newStart;
    if (!(newDuration > 0)) {
      continue;
    }
    out.push({
      ...clip,
      startTime: newStart,
      duration: newDuration,
      loopStart: newStart,
      loopEnd: newEnd,
      endMarker: newEnd,
    });
  }
  return out;
}

/** Minimal thenable check used to enforce the sync-callback / Promise-return rule. */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** True for an `async function` (whose body cannot run inside `withinTransaction`). */
function isAsyncFunction(fn: () => unknown): boolean {
  return fn.constructor.name === 'AsyncFunction';
}
