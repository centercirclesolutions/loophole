/**
 * `runBatch`: apply several known-in-advance edits as ONE undo step.
 *
 * Every op is validated first (shape, ranges, that its references still resolve, and
 * for `set_param` the label or reset resolved to a number), with pure reads only. If
 * any op fails, nothing is written and no undo step is added. Only then are all ops
 * dispatched inside a single {@link LiveBridge.transaction}. The callback is
 * synchronous and returns `Promise.all`, as the SDK's `withinTransaction` requires, so
 * each prepared op must call its bridge method synchronously when run.
 *
 * Only ops whose arguments are fully known up front belong here. A creator (a new
 * clip, track, device) is not allowed: nothing in the batch may depend on an object
 * another op creates.
 *
 * Adding an op is one entry in {@link BATCH_OPS} plus its member in {@link BatchOp}.
 */

import type { ClipPropsPatch, MixerPatch, NoteDTO, TrackPropsPatch } from '../dtos.js';
import { badInput, staleReference } from '../errors.js';
import type { ClipId, ClipSlotId, CuePointId, ParamId, SceneId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertValidNote } from '../transforms/notes.js';
import { assertValidClipProps } from './clip-props.js';
import { mixerRangesOf, validateMixerPatch } from './mixer.js';
import { valueForTarget } from './set-param.js';

/** The ops a batch can contain. Each mirrors the single tool of the same name. */
export type BatchOp =
  | {
      readonly op: 'set_param';
      readonly paramId: ParamId;
      readonly value?: number | undefined;
      readonly label?: string | undefined;
      readonly reset?: boolean | undefined;
    }
  | { readonly op: 'set_tempo'; readonly bpm: number }
  | { readonly op: 'set_track_props'; readonly trackId: TrackId; readonly props: TrackPropsPatch }
  | { readonly op: 'set_notes'; readonly clipId: ClipId; readonly notes: readonly NoteDTO[] }
  | ({ readonly op: 'set_mixer'; readonly trackId: TrackId } & MixerPatch)
  | { readonly op: 'set_clip_props'; readonly clipId: ClipId; readonly props: ClipPropsPatch }
  | { readonly op: 'rename_scene'; readonly sceneId: SceneId; readonly name: string }
  | { readonly op: 'rename_cue_point'; readonly cuePointId: CuePointId; readonly name: string }
  | { readonly op: 'delete_clip'; readonly clipId: ClipId };

/** One op's outcome, in op order. */
export interface BatchOpResult {
  readonly op: BatchOp['op'];
  readonly [key: string]: unknown;
}

/** What a batch returns. */
export interface BatchResult {
  readonly applied: number;
  readonly results: readonly BatchOpResult[];
}

/** An op that passed validation and is ready to be dispatched inside the transaction. */
interface PreparedOp {
  /** Calls the bridge mutation synchronously and resolves to the op's summary. */
  readonly run: () => Promise<BatchOpResult>;
}

type OpOf<K extends BatchOp['op']> = Extract<BatchOp, { op: K }>;

type BatchOpTable = {
  readonly [K in BatchOp['op']]: (bridge: LiveBridge, op: OpOf<K>) => Promise<PreparedOp>;
};

/** The ops whose reference must not repeat inside one batch (the second would hit a deleted object). */
const UNIQUE_TARGET_OPS: readonly BatchOp['op'][] = ['delete_clip'];

/** One entry per op: validate with reads only, then return the dispatcher. */
const BATCH_OPS: BatchOpTable = {
  set_param: async (bridge, op) => {
    const param = await bridge.getParam(op.paramId);
    const value = valueForTarget(param, op);
    return {
      run: () =>
        bridge.setParam(op.paramId, value).then((after) => ({
          op: op.op,
          paramId: after.id,
          name: after.name,
          value: after.value,
        })),
    };
  },
  set_tempo: (bridge, op) => {
    if (!Number.isFinite(op.bpm) || op.bpm < 20 || op.bpm > 999) {
      throw badInput(`Tempo ${String(op.bpm)} is outside 20..999.`);
    }
    return Promise.resolve({
      run: () => bridge.setTempo(op.bpm).then((song) => ({ op: op.op, bpm: song.tempo })),
    });
  },
  set_track_props: (bridge, op) => {
    if (Object.keys(op.props).length === 0) {
      throw badInput('set_track_props needs at least one property.');
    }
    // A read that resolves the track, so a stale reference fails validation.
    bridge.listDevices(op.trackId);
    return Promise.resolve({
      run: () =>
        bridge
          .setTrackProps(op.trackId, op.props)
          .then((track) => ({ op: op.op, trackId: track.id, name: track.name })),
    });
  },
  set_notes: (bridge, op) => {
    for (const note of op.notes) assertValidNote(note);
    // A read that resolves the clip and checks it is a MIDI clip.
    bridge.getNotes(op.clipId);
    return Promise.resolve({
      run: () =>
        bridge
          .setNotes(op.clipId, op.notes)
          .then((result) => ({ op: op.op, clipId: op.clipId, count: result.count })),
    });
  },
  set_mixer: async (bridge, op) => {
    // Read the live ranges and check the whole patch before the transaction opens.
    const patch: MixerPatch = {
      ...(op.volume === undefined ? {} : { volume: op.volume }),
      ...(op.panning === undefined ? {} : { panning: op.panning }),
      ...(op.sends === undefined ? {} : { sends: op.sends }),
    };
    validateMixerPatch(mixerRangesOf(await bridge.getTrackMixer(op.trackId)), patch);
    return {
      run: () =>
        bridge
          .setMixer(op.trackId, patch)
          .then((mixer) => ({ op: op.op, trackId: mixer.trackId, name: mixer.name })),
    };
  },
  set_clip_props: (bridge, op) => {
    assertValidClipProps(op.props);
    // A read that resolves the clip, so a stale or wrong-kind reference fails validation.
    bridge.getClip(op.clipId);
    return Promise.resolve({
      run: () =>
        bridge
          .setClipProps(op.clipId, op.props)
          .then((clip) => ({ op: op.op, clipId: op.clipId, name: clip.name })),
    });
  },
  rename_scene: (bridge, op) => {
    if (typeof op.name !== 'string') throw badInput('A scene name must be a string.');
    if (!bridge.listScenes().some((scene) => scene.id === op.sceneId)) {
      throw staleReference(op.sceneId);
    }
    return Promise.resolve({
      run: () =>
        bridge
          .setSceneName(op.sceneId, op.name)
          .then((scene) => ({ op: op.op, sceneId: scene.id, name: scene.name })),
    });
  },
  rename_cue_point: (bridge, op) => {
    if (typeof op.name !== 'string') throw badInput('A cue point name must be a string.');
    if (!bridge.listCuePoints().some((cue) => cue.id === op.cuePointId)) {
      throw staleReference(op.cuePointId);
    }
    return Promise.resolve({
      run: () =>
        bridge
          .setCuePointName(op.cuePointId, op.name)
          .then((cue) => ({ op: op.op, cuePointId: cue.id, name: cue.name })),
    });
  },
  delete_clip: (bridge, op) => {
    // Read the slot now: the clip reference is stale once the delete has run.
    const before = bridge.getClip(op.clipId);
    const slotId: ClipSlotId | undefined =
      before.location === 'session' ? before.slotId : undefined;
    return Promise.resolve({
      run: () =>
        bridge.deleteClip(op.clipId).then(() => ({
          op: op.op,
          deletedClipId: op.clipId,
          ...(slotId === undefined ? {} : { slotId }),
        })),
    });
  },
};

/** The reference an op targets, for the ops that must not repeat one in a batch. */
function targetOf(op: BatchOp): string | undefined {
  return op.op === 'delete_clip' ? op.clipId : undefined;
}

/** The clip an op writes to, if it writes to one. */
function clipTargetOf(op: BatchOp): ClipId | undefined {
  return op.op === 'set_notes' || op.op === 'set_clip_props' ? op.clipId : undefined;
}

/** Validate one op through its table entry. */
function prepare(bridge: LiveBridge, op: BatchOp): Promise<PreparedOp> {
  const handler = BATCH_OPS[op.op] as (bridge: LiveBridge, op: BatchOp) => Promise<PreparedOp>;
  return handler(bridge, op);
}

/** Prefix an error with the op's zero-based index so the caller knows which op failed. */
function labelError(error: unknown, index: number, op: BatchOp['op']): unknown {
  if (error instanceof Error) {
    error.message = `Batch op index ${String(index)} (zero-based, ${op}): ${error.message}`;
  }
  return error;
}

/**
 * Validate every op, then apply them all in one transaction (one undo step).
 * Rejects with the first validation error, naming the zero-based op index, before any
 * write. An error raised while dispatching (Live refused a write) names the index too,
 * and the batch may then be partly applied.
 */
export async function runBatch(bridge: LiveBridge, ops: readonly BatchOp[]): Promise<BatchResult> {
  if (ops.length === 0) throw badInput('A batch needs at least one op.');
  const prepared: PreparedOp[] = [];
  const seenTargets = new Set<string>();
  // A clip this batch deletes cannot also be written to: the order of Promise.all would
  // decide whether the write finds a stale reference after the other ops already landed.
  const deleted = new Set<ClipId>(
    ops.flatMap((op) => (op.op === 'delete_clip' ? [op.clipId] : [])),
  );
  for (const [index, op] of ops.entries()) {
    try {
      const target = UNIQUE_TARGET_OPS.includes(op.op) ? targetOf(op) : undefined;
      if (target !== undefined) {
        if (seenTargets.has(`${op.op}:${target}`)) {
          throw badInput(`The same reference appears in two ${op.op} ops of this batch.`);
        }
        seenTargets.add(`${op.op}:${target}`);
      }
      const written = clipTargetOf(op);
      if (written !== undefined && deleted.has(written)) {
        throw badInput(`${op.op} targets a clip that another op of this batch deletes.`);
      }
      prepared.push(await prepare(bridge, op));
    } catch (error) {
      throw labelError(error, index, op.op);
    }
  }
  const results = await bridge.transaction(() =>
    Promise.all(
      prepared.map((item, index) =>
        item.run().catch((error: unknown) => {
          throw labelError(error, index, ops[index]!.op);
        }),
      ),
    ),
  );
  return { applied: results.length, results };
}
