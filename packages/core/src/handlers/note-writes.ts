/**
 * Read-back check for note writes, and the rewrite that recovers a write Live dropped.
 *
 * PROVEN in Live 12.4.25b2 (2026-11-29): a `MidiClip.notes` assignment is sometimes not
 * applied. Nothing throws and nothing is logged; the clip keeps the notes it had, for
 * Loophole and for Producer Pal alike, and they do not turn up later. Writing the same
 * notes again landed every time it was checked (11 of 11). The rate varied between runs,
 * from about 1 write in 6 to none in 90.
 *
 * PROVEN in Live 13.0b32 (2026-12-22): the loss needs an earlier notes write to the same
 * clip within about 25 ms, and a read straight after the lost write still shows the new
 * notes. The Ableton adapter therefore holds its write queue for a moment after every
 * notes write (`NOTE_SETTLE_MS`), so `setNotes` resolves once a read can be trusted and
 * the next write is safe. This check stays as the backstop.
 *
 * Live stores note values exactly as written: float velocities, overlapping and duplicate
 * notes of one pitch, notes past the clip end and 1e-9 beat durations all read back
 * unchanged (checked 2026-11-29). So a read-back that differs from the write means the
 * write did not land. `releaseVelocity` and `selected` are not read back, so they are not
 * compared. An absent velocity, muted, probability or velocityDeviation reads back as
 * Live's default (100, false, 1, 0).
 *
 * The check runs after the write's transaction has closed. A rewrite is a write of its
 * own, so each one adds an undo step. It cannot join the original transaction: that
 * transaction holds the write queue until its writes resolve, so a write queued from
 * inside it would wait forever.
 */

import type { NoteDTO } from '../dtos.js';
import { sdkRejected } from '../errors.js';
import type { ClipId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';

/** How many more times a clip whose notes did not land is written before the call fails. */
export const MAX_NOTE_REWRITES = 2;

/** The notes one clip should hold after a write. */
export interface NoteWrite {
  readonly clipId: ClipId;
  readonly notes: readonly NoteDTO[];
}

/** A clip whose notes did not land on the first write and were written again. */
export interface NoteRewrite {
  readonly clipId: ClipId;
  /** Extra writes it took, 1 to {@link MAX_NOTE_REWRITES}. Each is one undo step. */
  readonly extraWrites: number;
}

/** What {@link confirmNoteWrites} found and did. */
export interface NoteWriteCheck {
  /** The clips that were written again; empty when every write landed. */
  readonly rewritten: readonly NoteRewrite[];
  /** The undo steps the rewrites added (the sum of their `extraWrites`). */
  readonly extraUndoSteps: number;
}

/** The check of a call that wrote no notes. */
export const NO_NOTE_REWRITES: NoteWriteCheck = { rewritten: [], extraUndoSteps: 0 };

/**
 * The result fields a handler adds when a rewrite happened: `noteRewrites` and
 * `extraUndoSteps`, or nothing, so a call where every write landed keeps its usual shape.
 */
export function noteRewriteFields(check: NoteWriteCheck): {
  readonly noteRewrites?: readonly NoteRewrite[];
  readonly extraUndoSteps?: number;
} {
  return check.rewritten.length === 0
    ? {}
    : { noteRewrites: check.rewritten, extraUndoSteps: check.extraUndoSteps };
}

/** Velocity Live reads back for a note written without one (12.4.25b2). */
const LIVE_DEFAULT_VELOCITY = 100;
/** Live reads back the doubles it was given; this only absorbs float noise. */
const TOLERANCE = 1e-6;

interface ComparableNote {
  readonly pitch: number;
  readonly startTime: number;
  readonly duration: number;
  readonly velocity: number;
  readonly muted: boolean;
  readonly probability: number;
  readonly velocityDeviation: number;
}

function clamp127(value: number): number {
  return Math.min(127, Math.max(0, value));
}

/** A note as Live reads it back: the bridge's clamps applied and Live's defaults filled in. */
function comparable(note: NoteDTO): ComparableNote {
  return {
    pitch: clamp127(note.pitch),
    startTime: note.startTime,
    duration: note.duration,
    velocity: clamp127(note.velocity ?? LIVE_DEFAULT_VELOCITY),
    muted: note.muted ?? false,
    probability: note.probability ?? 1,
    velocityDeviation: note.velocityDeviation ?? 0,
  };
}

function byPosition(a: ComparableNote, b: ComparableNote): number {
  return (
    a.startTime - b.startTime ||
    a.pitch - b.pitch ||
    a.duration - b.duration ||
    a.velocity - b.velocity ||
    a.probability - b.probability ||
    a.velocityDeviation - b.velocityDeviation ||
    Number(a.muted) - Number(b.muted)
  );
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= TOLERANCE;
}

/**
 * Whether a clip's read-back notes are the notes that were written, in any order.
 * Compares pitch, start, duration, velocity, muted, probability and velocityDeviation.
 */
export function sameNotes(actual: readonly NoteDTO[], expected: readonly NoteDTO[]): boolean {
  if (actual.length !== expected.length) return false;
  const left = actual.map(comparable).sort(byPosition);
  const right = expected.map(comparable).sort(byPosition);
  return left.every((note, index) => {
    const other = right[index]!;
    return (
      note.pitch === other.pitch &&
      note.muted === other.muted &&
      near(note.startTime, other.startTime) &&
      near(note.duration, other.duration) &&
      near(note.velocity, other.velocity) &&
      near(note.probability, other.probability) &&
      near(note.velocityDeviation, other.velocityDeviation)
    );
  });
}

/**
 * Read every written clip back and write again, by itself, any clip that does not hold
 * the notes it was given, up to {@link MAX_NOTE_REWRITES} more times. Call it after the
 * write's transaction has resolved, never inside one. When one clip is written twice, the
 * later write is the one checked.
 *
 * @returns the clips that needed a rewrite and the undo steps that added.
 * @throws BridgeError `SDK_REJECTED` naming each clip that still did not hold its notes
 *   after the last rewrite. Every other write of the call is in place by then.
 */
export async function confirmNoteWrites(
  bridge: LiveBridge,
  writes: readonly NoteWrite[],
): Promise<NoteWriteCheck> {
  const intended = new Map<ClipId, readonly NoteDTO[]>();
  for (const write of writes) intended.set(write.clipId, write.notes);

  const rewritten: NoteRewrite[] = [];
  const failed: string[] = [];
  for (const [clipId, notes] of intended) {
    let held = bridge.getNotes(clipId);
    let extraWrites = 0;
    while (!sameNotes(held, notes) && extraWrites < MAX_NOTE_REWRITES) {
      extraWrites += 1;
      // One clip at a time, each its own write, so a rewrite never waits on another.
      await bridge.setNotes(clipId, notes);
      held = bridge.getNotes(clipId);
    }
    if (extraWrites > 0) rewritten.push({ clipId, extraWrites });
    if (!sameNotes(held, notes)) {
      failed.push(`${clipId} (holds ${String(held.length)}, ${String(notes.length)} written)`);
    }
  }

  const extraUndoSteps = rewritten.reduce((sum, item) => sum + item.extraWrites, 0);
  if (failed.length > 0) {
    throw sdkRejected(
      `Live did not apply the notes to ${String(failed.length)} clip(s) after ` +
        `${String(1 + MAX_NOTE_REWRITES)} writes each: ${failed.join(', ')}. Every other ` +
        `write of this call is in place, and the rewrites added ${String(extraUndoSteps)} undo step(s).`,
      'Read the clip with live_get_notes, then write the notes again with live_set_notes.',
    );
  }
  return { rewritten, extraUndoSteps };
}
