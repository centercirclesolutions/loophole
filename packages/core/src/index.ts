/**
 * `@othmanadi/loophole-core`: the SDK-free, CI-tested heart shared by the Loophole
 * Bridge (`packages/mcp`) and the Loophole Kit extensions (`packages/extension`).
 *
 * It ships the code seam only: the `LiveBridge` port, its in-memory
 * `FakeLiveBridge`, the serializable DTOs, opaque session references, the typed
 * error model, and the pure note transforms. It imports NEITHER
 * `@modelcontextprotocol/sdk` NOR `@ableton-extensions/sdk`: the MCP server lives in
 * the bridge, and the one SDK-touching adapter lives in the extension. This package
 * is source-only (consumers bundle `src`), private, and never published.
 */

// The seam: port + fake.
export { sdkNumber, sceneInfoFromSdk } from './sdk-numbers.js';
export type { LiveBridge } from './live-bridge.js';
export { FakeLiveBridge } from './fake-live-bridge.js';
export type { FakeChainSpec, FakeRackSpec } from './fake-live-bridge.js';

// Serializable DTOs carried across the MCP wire.
export type {
  ChainMixerInfo,
  ChainTarget,
  SlotTarget,
  TrackTarget,
  ChainSendInfo,
  ChainSummary,
  ClipEntryKind,
  ArrangementClipInfo,
  ClipInfo,
  ClipLocation,
  ClipPropsPatch,
  ClipSlotInfo,
  AudioWarpPatch,
  ClipLoopSettingsDTO,
  CreateAudioClipArgs,
  CreateSessionAudioClipArgs,
  ImportResult,
  SettableWarpMode,
  CreateMidiClipArgs,
  CuePointInfo,
  DeviceInfo,
  DeviceParamInfo,
  DeviceSummary,
  DeviceTarget,
  DeviceType,
  EnvironmentInfo,
  GridInfo,
  ListDevicesOptions,
  MixerInfo,
  MixerPatch,
  MixerSendInfo,
  NoteDTO,
  PopulatedClipInfo,
  RenderResult,
  TrackLoudnessInfo,
  ScaleInfo,
  SceneInfo,
  SetNotesResult,
  SongOverview,
  TakeLaneInfo,
  TrackDetail,
  TrackInfo,
  TrackDeviceParamInfo,
  TrackKind,
  TrackMatch,
  TrackMixerInfo,
  TrackPropsPatch,
  TrackQuery,
  TrackRef,
  TrackRole,
  WarpMarkerInfo,
  WarpModeName,
} from './dtos.js';

// Transform input/output types: the serializable shapes consumed and produced by
// the five pure extension transforms.
export type {
  Fix,
  FixKind,
  HumanizeOpts,
  Issue,
  IssueId,
  IssueKind,
  LoudnessResult,
  MixerParam,
  Placement,
  PlanResult,
  Scale,
  SceneDTO,
  Section,
  SessionClipDTO,
  SessionDTO,
  SetClipDTO,
  SetDTO,
  SetTrackDTO,
  SnapMode,
  TimeSig,
} from './dtos.js';

// Opaque session references (handles and positional locators never cross this boundary).
export type {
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

// The bounded registry contains no Node or SDK dependency.
export {
  isSessionReferenceOfKind,
  makeSessionReference,
  parseSessionReference,
  SessionReferenceCollisionError,
  SessionReferenceExhaustedError,
  SessionReferenceParseError,
  SessionReferenceRegistry,
  tryParseSessionReference,
} from './references.js';
export type {
  ClipReference,
  ClipSlotReference,
  CuePointReference,
  ChainReference,
  DeviceReference,
  ParameterReference,
  ParsedSessionReference,
  SceneReference,
  SessionReference,
  SessionReferenceKind,
  SessionReferenceLookup,
  SessionReferenceRegistryOptions,
  SessionReferenceTokenFactory,
  TakeLaneReference,
  TrackReference,
} from './references.js';

// Typed error model + recovery hints.
export {
  badInput,
  BridgeError,
  isBridgeError,
  isBridgeErrorOfCode,
  sdkRejected,
  staleReference,
  unsupported,
  withArticle,
  wrongType,
} from './errors.js';
export type { BridgeErrorCode } from './errors.js';

export {
  mapSendsToReturns,
  nameWarpMode,
  sortCuePointsByTime,
  type SendLayout,
} from './transforms/live-order.js';

// Pure domain transforms.
export {
  assertValidNote,
  assertValidNotes,
  clampPitch,
  clampVelocity,
  humanizeTiming,
  mapClipNotes,
  MAX_PITCH,
  MAX_VELOCITY,
  MIN_PITCH,
  MIN_VELOCITY,
  transposeNotes,
} from './transforms/notes.js';

// Pure extension transforms: the SDK-free heart of each of the five
// extensions. Plain data in, plain data out; the handlers below wrap these.

// Scale Lock.
export {
  assertValidReceivingNote,
  chainWindowRange,
  MAX_CHAIN_DEPTH,
  mayExpandChains,
} from './transforms/chains.js';
export {
  assertAudioFilePath,
  assertValidAudioClipArgs,
  assertValidAudioWarpPatch,
  assertValidLoopSettings,
  AUDIO_EXTENSIONS,
  MIN_LOOP_BEATS,
  pathBasename,
  pathExtension,
  SETTABLE_WARP_MODES,
} from './transforms/audio.js';
export { snapToScale } from './transforms/scale.js';
export type { SnapResult } from './transforms/scale.js';

// Humanize / Groove Sculptor. `humanize` takes an INJECTED rng for determinism.
export {
  assertValidHumanizeOpts,
  gridInfoFrom,
  humanize,
  MAX_HUMANIZED_VELOCITY,
  MIN_HUMANIZED_VELOCITY,
} from './transforms/groove.js';

// Gain Stage Doctor loudness math.
export {
  analyzeLoudness,
  dbToParamValue,
  FADER_KNEE_VALUE,
  FADER_MAX_DB,
  isMeasuredVolumeRange,
  paramValueToDb,
  SILENCE_FLOOR_DB,
  suggestTrimDb,
} from './transforms/loudness.js';

// Session-to-Song Builder arrangement planner.
export { beatsPerBar, planArrangement } from './transforms/arrangement.js';

// Set Janitor hygiene rules.
export { DEFAULT_CLIP_PALETTE, detectIssues, planFixes } from './transforms/janitor.js';

// Command handlers: the thin read-map-write glue between the LiveBridge port and the
// pure transforms above. They stay SDK-free, so the same handlers run against
// FakeLiveBridge in tests and the real adapter in the extension host.

// Song structure.
export {
  assertValidSceneIndex,
  runCreateScene,
  runCreateTrack,
  runDuplicateDevice,
  runDuplicateScene,
  runDuplicateTrack,
  runInsertChainDevice,
  runInsertDevice,
} from './handlers/structure.js';
export type { Placed } from './handlers/structure.js';

// Mixer.
export { mixerRangesOf, validateMixerPatch } from './handlers/mixer.js';
export type { MixerRanges } from './handlers/mixer.js';

// Clip properties.
export { assertValidClipProps, MAX_CLIP_COLOR, runSetClipProps } from './handlers/clip-props.js';

// Arrangement tools.
export {
  runClearArrangementRange,
  runCreateArrangementMidiClip,
  runDeleteClip,
} from './handlers/arrangement.js';
export type { ClearRangeResult, DeleteClipResult } from './handlers/arrangement.js';

// Audio tools.
export { runCreateArrangementAudioClip, runCreateSessionAudioClip } from './handlers/audio.js';
export type { AudioClipCreation, ImportOutcome } from './handlers/audio.js';

// Drum setup: a kit with devices, parameter values and pad levels in one call.
export { MAX_SETUP_DEVICES, MAX_SETUP_PARAMS, runBuildDrumSetup } from './handlers/drum-setup.js';
export type {
  BuildDrumSetupArgs,
  DrumSetupResult,
  SetupDeviceResult,
  SetupDeviceSpec,
  SetupNotWritten,
  SetupPadResult,
  SetupPadSpec,
  SetupParamSpec,
  SetupValueResult,
} from './handlers/drum-setup.js';

// Drum kit building.
export { assertValidDrumPads, MAX_DRUM_PADS, runBuildDrumKit } from './handlers/drum-kit.js';
export type {
  BuildDrumKitArgs,
  BuiltPad,
  DrumKitResult,
  DrumPadSpec,
} from './handlers/drum-kit.js';

// Sample loading.
export { isInstrumentDevice, isInstrumentName } from './transforms/instruments.js';
export { runLoadSample } from './handlers/samples.js';
export type { LoadSampleArgs, LoadSampleResult } from './handlers/samples.js';

// Scale Lock.
export { runBatch } from './handlers/batch.js';
export type { BatchOp, BatchOpResult, BatchResult } from './handlers/batch.js';
export {
  assertOneParamTarget,
  valueForTarget,
  labelToValue,
  resolveParamValue,
  runSetParam,
} from './handlers/set-param.js';
export type { ParamTarget } from './handlers/set-param.js';
export { runScaleLock } from './handlers/scale-lock.js';
export type { ScaleLockArgs, ScaleLockResult } from './handlers/scale-lock.js';

// Humanize / Groove Sculptor. `runHumanize` threads an INJECTED rng through.
export { runHumanize } from './handlers/humanize.js';
export type { HumanizeArgs, HumanizeResult } from './handlers/humanize.js';

// Edits on a selection: variations in empty slots, and a part doubled on a new track.
export { selectedMidiClips } from './handlers/selected-clips.js';
export type { SelectedMidiClips } from './handlers/selected-clips.js';
export { MAX_VARIATIONS, runDoublePart, runMakeVariations } from './handlers/clip-copies.js';
export type {
  DoublePartArgs,
  DoublePartResult,
  MakeVariationsArgs,
  VariationResult,
} from './handlers/clip-copies.js';
export { shiftOctaves, VARIATION_KINDS, varyNotes } from './transforms/variation.js';
export type { VariationKind, VariationOpts } from './transforms/variation.js';

// Read-back check for note writes (Live sometimes drops one without an error).
export {
  MAX_NOTE_REWRITES,
  NO_NOTE_REWRITES,
  confirmNoteWrites,
  noteRewriteFields,
  sameNotes,
} from './handlers/note-writes.js';
export type { NoteRewrite, NoteWrite, NoteWriteCheck } from './handlers/note-writes.js';

// Gain Stage Doctor. Analysis is read-only; applying a reviewed plan is explicit.
export { analyzeGainStageDoctor, applyGainStageDoctor } from './handlers/gain-stage-doctor.js';
export type {
  DecodeWav,
  GainStageDoctorArgs,
  GainStageAnalysis,
  GainStageApplyResult,
  GainStageMeasurement,
  GainStageProposal,
  GainStageProposedTrim,
  GainStageSilence,
} from './handlers/gain-stage-doctor.js';

// Track loudness measurement shared by the adapter and the fake bridge.
export { measureRenderedTrack } from './handlers/track-loudness.js';
export type { DecodeAudioFile, DecodedAudio, RemoveFile } from './handlers/track-loudness.js';

// Progress dialog around slow work.
export { NO_PROGRESS, ProgressRunner } from './progress.js';
export type { ProgressControl, ShowProgressDialog } from './progress.js';

// Take lane clip creation.
export { runCreateTakeLaneAudioClip, runCreateTakeLaneMidiClip } from './handlers/take-lanes.js';

// The "Send to Loophole" selection hand-off.
export { SelectionStore } from './selection-store.js';
export type {
  SelectionLane,
  SelectionMenuScope,
  SelectionRecordInput,
  StoredSelection,
} from './selection-store.js';
export { EMPTY_SELECTION_MESSAGE, resolveLastSelection } from './handlers/last-selection.js';
export type {
  LastSelectionEmpty,
  LastSelectionResult,
  SelectedClip,
  SelectedDevice,
  SelectedSample,
  SelectedScene,
  SelectedSlot,
  SelectedTrack,
} from './handlers/last-selection.js';

// Session-to-Song Builder.
export { previewSessionToSong, runSessionToSong } from './handlers/session-to-song.js';
export type {
  SessionToSongArgs,
  SessionToSongPreview,
  SessionToSongResult,
  SessionToSongSection,
} from './handlers/session-to-song.js';

// Set Janitor.
export { readSetForJanitor, runSetJanitor } from './handlers/set-janitor.js';
export type { SetJanitorArgs, SetJanitorResult } from './handlers/set-janitor.js';

// Set report.
export { readSetReport } from './handlers/set-report.js';
export type {
  SetReport,
  SetReportClip,
  SetReportDevice,
  SetReportTrack,
} from './handlers/set-report.js';
