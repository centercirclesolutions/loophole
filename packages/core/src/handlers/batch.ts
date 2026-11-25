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

import type { NoteDTO, TrackPropsPatch } from '../dtos.js';
import { badInput } from '../errors.js';
import type { ClipId, ParamId, TrackId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';
import { assertValidNote } from '../transforms/notes.js';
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
  | { readonly op: 'set_notes'; readonly clipId: ClipId; readonly notes: readonly NoteDTO[] };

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
};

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
  for (const [index, op] of ops.entries()) {
    try {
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
